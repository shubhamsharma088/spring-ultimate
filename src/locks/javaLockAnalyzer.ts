/**
 * Pure TypeScript recursive-descent Java AST analyzer for `synchronized` monitor locks.
 * Zero regexes are used for Java parsing — all analysis runs over tokens from `javaLexer.ts`.
 */

import { JavaToken, tokenizeJava } from './javaLexer';
import {
  CorrelatedLockEntry,
  LockMechanism,
  LockRange,
  LockWarning,
  RuntimeLockObservation,
  StaticLockAnalysisResult,
  StaticLockKind,
  StaticLockSite,
} from './types';

const BOXED_PRIMITIVE_TYPES = new Set([
  'Boolean',
  'java.lang.Boolean',
  'Byte',
  'java.lang.Byte',
  'Short',
  'java.lang.Short',
  'Character',
  'java.lang.Character',
  'Integer',
  'java.lang.Integer',
  'Long',
  'java.lang.Long',
  'Float',
  'java.lang.Float',
  'Double',
  'java.lang.Double',
]);

const MODIFIER_KEYWORDS = new Set([
  'public',
  'protected',
  'private',
  'static',
  'final',
  'abstract',
  'synchronized',
  'native',
  'default',
  'strictfp',
  'volatile',
  'transient',
  'sealed',
  'non-sealed',
]);

const TYPE_DECL_KEYWORDS = new Set(['class', 'interface', 'enum', 'record']);

const STATEMENT_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'try',
  'catch',
  'finally',
  'return',
  'throw',
  'break',
  'continue',
  'assert',
  'yield',
  'synchronized',
  'case',
  'default',
]);

const ASSIGN_OPERATORS = new Set([
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '<<=',
  '>>=',
  '>>>=',
]);

type JucTypeCategory =
  | 'reentrant-lock'
  | 'rw-lock'
  | 'stamped-lock'
  | 'semaphore'
  | 'latch-barrier'
  | 'condition';

const JUC_ACQUIRE_METHODS = new Set([
  'lock',
  'lockInterruptibly',
  'tryLock',
  'readLock',
  'writeLock',
  'tryReadLock',
  'tryWriteLock',
  'acquire',
  'acquireUninterruptibly',
  'tryAcquire',
]);

const JUC_OPTIMISTIC_METHODS = new Set(['tryOptimisticRead']);

const JUC_RELEASE_METHODS = new Set([
  'unlock',
  'unlockRead',
  'unlockWrite',
  'tryUnlockRead',
  'tryUnlockWrite',
  'release',
]);

const JUC_WAIT_METHODS = new Set([
  'await',
  'awaitUninterruptibly',
  'awaitNanos',
  'awaitUntil',
  'arriveAndAwaitAdvance',
]);

const JUC_SIGNAL_METHODS = new Set(['signal', 'signalAll']);

function classifyJucType(typeName: string | undefined): JucTypeCategory | undefined {
  if (!typeName) return undefined;
  const base = stripGenericSuffix(typeName);
  const simple = simpleTypeName(base);
  if (simple === 'ReentrantLock' || simple === 'Lock') return 'reentrant-lock';
  if (simple === 'ReentrantReadWriteLock' || simple === 'ReadWriteLock') return 'rw-lock';
  if (simple === 'StampedLock') return 'stamped-lock';
  if (simple === 'Semaphore') return 'semaphore';
  if (simple === 'CountDownLatch' || simple === 'CyclicBarrier' || simple === 'Phaser') return 'latch-barrier';
  if (simple === 'Condition') return 'condition';
  return undefined;
}

function mechanismForJucCategory(cat: JucTypeCategory): LockMechanism {
  switch (cat) {
    case 'reentrant-lock':
      return 'aqs-lock';
    case 'rw-lock':
      return 'read-write-lock';
    case 'stamped-lock':
      return 'stamped-lock';
    case 'semaphore':
    case 'latch-barrier':
      return 'synchronizer';
    case 'condition':
      return 'condition';
  }
}

function kindForJucCall(cat: JucTypeCategory, methodName: string, facet?: 'read' | 'write'): StaticLockKind {
  if (facet === 'read' || methodName === 'readLock' || methodName === 'tryReadLock') return 'read-lock';
  if (facet === 'write' || methodName === 'writeLock' || methodName === 'tryWriteLock') return 'write-lock';
  if (cat === 'stamped-lock') return 'stamped-lock';
  if (cat === 'semaphore') return 'semaphore';
  if (cat === 'latch-barrier') return 'latch-barrier';
  if (cat === 'condition') return 'condition';
  return 'reentrant-lock';
}

function extractDerivedLockInfo(
  initTokens: JavaToken[]
): { parentName: string; facet: 'read' | 'write' | 'condition' } | undefined {
  // Match `rw.readLock()`, `rw.writeLock()`, `lock.newCondition()`, `this.rw.readLock()`
  for (let i = 0; i + 2 < initTokens.length; i++) {
    if (initTokens[i].kind === 'identifier' && initTokens[i + 1].value === '.') {
      const m = initTokens[i + 2].value;
      if (m === 'readLock' && initTokens[i + 3]?.value === '(') {
        return { parentName: initTokens[i].value, facet: 'read' };
      }
      if (m === 'writeLock' && initTokens[i + 3]?.value === '(') {
        return { parentName: initTokens[i].value, facet: 'write' };
      }
      if (m === 'newCondition' && initTokens[i + 3]?.value === '(') {
        return { parentName: initTokens[i].value, facet: 'condition' };
      }
    }
  }
  return undefined;
}

interface ActiveHold {
  key: string;
  label: string;
  range: LockRange;
  kind: StaticLockKind;
  facet?: 'read' | 'write';
  category?: JucTypeCategory | 'intrinsic';
}

interface JucCallRecord {
  site: StaticLockSite;
  action: 'acquire' | 'release' | 'optimistic' | 'wait' | 'signal';
  category: JucTypeCategory;
  varName: string;
  ownerType: string;
  parentVarName?: string;
  facet?: 'read' | 'write';
  methodName: string;
  inFinally: boolean;
  stampVarName?: string;
  activeHoldsSnapshot: ActiveHold[];
  scopeSnapshot: Map<string, VarDecl>[];
  typeStackSnapshot: TypeContext[];
  enclosingType: string;
  methodKey: string;
  resolvedSymbolId?: string;
  resolvedParentSymbolId?: string;
  resolvedDecl?: VarDecl;
}

interface JucReleaseRecord {
  methodKey: string;
  varName: string;
  parentVarName?: string;
  methodName: string;
  stampArgName?: string;
  line: number;
  inFinally: boolean;
  ownerType: string;
  scopeSnapshot: Map<string, VarDecl>[];
  typeStackSnapshot: TypeContext[];
}

interface VarDecl {
  name: string;
  typeName: string;
  isFinal: boolean;
  isStatic: boolean;
  kind: 'field' | 'param' | 'local';
  range: LockRange;
  ownerType: string;
  initializerTokens: JavaToken[];
  hasInitializer: boolean;
  isFreshNewInstance: boolean;
  /** Derived alias (`rw.readLock()`, `rw.writeLock()`, `lock.newCondition()`). */
  derivedFrom?: { parentName: string; facet: 'read' | 'write' | 'condition' };
  /** Number of explicit writes outside declaration initializer. */
  writeCount: number;
  /** True if reassigned outside allowed final initialization context. */
  reassigned: boolean;
  firstReassignRange?: LockRange;
}

interface PendingLockSite {
  site: StaticLockSite;
  exprTokens: JavaToken[];
  scopeSnapshot: Map<string, VarDecl>[];
  typeStackSnapshot: TypeContext[];
  inConstructor: boolean;
  inStaticContext: boolean;
  /** Enclosing synchronized symbolIds at this exact AST node (before pushing self). */
  lockStackSnapshot: Array<{ key: string; label: string; range: LockRange }>;
  /** Active j.u.c holds at this synchronized block (for mixed lock-order inversion detection). */
  activeJucHoldsSnapshot: ActiveHold[];
  ownerTypeContext: TypeContext;
}

interface TypeContext {
  simpleName: string;
  qualifiedName: string;
  isStatic: boolean;
  isAnonymous: boolean;
  fields: Map<string, VarDecl>;
  parent?: TypeContext;
}

interface LockOrderEdge {
  outerKey: string;
  outerLabel: string;
  innerKey: string;
  innerLabel: string;
  outerRange: LockRange;
  innerRange: LockRange;
  enclosingType: string;
  innerSite: StaticLockSite;
}

function tokenRange(tok: JavaToken): LockRange {
  return {
    start: { line: tok.line, character: tok.col },
    end: { line: tok.endLine, character: tok.endCol },
  };
}

function spanRange(start: JavaToken, end: JavaToken): LockRange {
  return {
    start: { line: start.line, character: start.col },
    end: { line: end.endLine, character: end.endCol },
  };
}

function formatTokens(tokens: JavaToken[]): string {
  let out = '';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : undefined;
    if (prev) {
      const noSpaceBefore =
        t.value === '.' ||
        t.value === ',' ||
        t.value === ')' ||
        t.value === ']' ||
        t.value === ';' ||
        t.value === '>' ||
        ((t.value === '(' || t.value === '[') && (prev.kind === 'identifier' || prev.value === ')' || prev.value === ']'));
      const noSpaceAfter = prev.value === '.' || prev.value === '(' || prev.value === '[' || prev.value === '<' || prev.value === '!' || prev.value === '@';
      if (!noSpaceBefore && !noSpaceAfter) {
        out += ' ';
      }
    }
    out += t.value;
  }
  return out.trim();
}

function stripGenericSuffix(typeName: string): string {
  const lt = typeName.indexOf('<');
  const raw = lt >= 0 ? typeName.slice(0, lt) : typeName;
  return raw.trim();
}

function simpleTypeName(qualified: string): string {
  const cleaned = stripGenericSuffix(qualified);
  const dot = cleaned.lastIndexOf('.');
  return dot >= 0 ? cleaned.slice(dot + 1) : cleaned;
}

function isStringType(typeName: string | undefined): boolean {
  if (!typeName) return false;
  const base = stripGenericSuffix(typeName);
  return base === 'String' || base === 'java.lang.String';
}

function isBoxedPrimitiveType(typeName: string | undefined): boolean {
  if (!typeName) return false;
  const base = stripGenericSuffix(typeName);
  return BOXED_PRIMITIVE_TYPES.has(base);
}

function isStringLiteralExpr(tokens: JavaToken[]): boolean {
  if (tokens.length === 1) {
    return tokens[0].kind === 'string' || tokens[0].kind === 'textBlock';
  }
  // String concatenation starting/containing string literal outside parens of a method call
  if (tokens.length >= 3 && tokens.some((t) => t.kind === 'string' || t.kind === 'textBlock')) {
    const hasPlus = tokens.some((t) => t.kind === 'operator' && t.value === '+');
    if (hasPlus && !tokens.some((t) => t.value === '(')) {
      return true;
    }
  }
  return false;
}

function isBoxedLiteralOrFactoryExpr(tokens: JavaToken[]): { isBoxed: boolean; typeName?: string } {
  if (tokens.length === 1) {
    const t = tokens[0];
    if (t.kind === 'boolean') return { isBoxed: true, typeName: 'Boolean' };
    if (t.kind === 'char') return { isBoxed: true, typeName: 'Character' };
    if (t.kind === 'number') {
      const v = t.value;
      const last = v[v.length - 1];
      if (last === 'L' || last === 'l') return { isBoxed: true, typeName: 'Long' };
      if (last === 'F' || last === 'f') return { isBoxed: true, typeName: 'Float' };
      if (last === 'D' || last === 'd') return { isBoxed: true, typeName: 'Double' };
      if (v.includes('.') || v.includes('e') || v.includes('E')) {
        return { isBoxed: true, typeName: 'Double' };
      }
      return { isBoxed: true, typeName: 'Integer' };
    }
  }
  // e.g. Integer.valueOf(1), Boolean.TRUE, Boolean.FALSE, Long.valueOf(...)
  if (tokens.length >= 3 && tokens[0].kind === 'identifier' && tokens[1].value === '.') {
    const cls = tokens[0].value;
    if (BOXED_PRIMITIVE_TYPES.has(cls)) {
      const member = tokens[2].value;
      if (
        member === 'valueOf' ||
        member === 'TRUE' ||
        member === 'FALSE' ||
        member === 'parseInt' ||
        member === 'parseLong'
      ) {
        return { isBoxed: true, typeName: cls };
      }
    }
  }
  // e.g. new Integer(1)
  if (
    tokens.length >= 3 &&
    tokens[0].kind === 'keyword' &&
    tokens[0].value === 'new' &&
    tokens[1].kind === 'identifier' &&
    BOXED_PRIMITIVE_TYPES.has(tokens[1].value)
  ) {
    return { isBoxed: true, typeName: tokens[1].value };
  }
  return { isBoxed: false };
}

function isFreshNewExpr(tokens: JavaToken[]): boolean {
  return tokens.length >= 2 && tokens[0].kind === 'keyword' && tokens[0].value === 'new';
}

function inferTypeFromInitializer(tokens: JavaToken[]): string | undefined {
  if (tokens.length === 0) return undefined;
  if (isStringLiteralExpr(tokens)) return 'String';
  const boxed = isBoxedLiteralOrFactoryExpr(tokens);
  if (boxed.isBoxed) return boxed.typeName;
  if (tokens[0].kind === 'keyword' && tokens[0].value === 'new') {
    let idx = 1;
    let name = '';
    while (idx < tokens.length && (tokens[idx].kind === 'identifier' || tokens[idx].value === '.')) {
      name += tokens[idx].value;
      idx++;
    }
    if (name) return name;
  }
  return undefined;
}

class JavaLockParser {
  private readonly tokens: JavaToken[];
  private pos = 0;
  private packageName?: string;
  private readonly typeStack: TypeContext[] = [];
  private readonly scopeStack: Map<string, VarDecl>[] = [];
  private readonly pendingSites: PendingLockSite[] = [];
  private readonly directSites: StaticLockSite[] = [];
  private readonly lockStack: Array<{ key: string; label: string; range: LockRange }> = [];
  private activeJucHolds: ActiveHold[] = [];
  private readonly jucCalls: JucCallRecord[] = [];
  private readonly jucReleases: JucReleaseRecord[] = [];
  private inFinallyDepth = 0;
  private currentMethodKey = 'static';
  private anonCounter = 0;
  private methodCounter = 0;

  constructor(
    private readonly uri: string,
    source: string
  ) {
    this.tokens = tokenizeJava(source);
  }

  public analyze(): StaticLockAnalysisResult {
    this.parseCompilationUnit();
    return this.finalize();
  }

  private peek(offset = 0): JavaToken {
    const idx = this.pos + offset;
    if (idx < 0) return this.tokens[0];
    if (idx >= this.tokens.length) return this.tokens[this.tokens.length - 1];
    return this.tokens[idx];
  }

  private isEof(): boolean {
    return this.peek().kind === 'eof';
  }

  private advance(): JavaToken {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) {
      this.pos++;
    }
    return tok;
  }

  private matchValue(val: string): boolean {
    if (this.peek().value === val) {
      this.advance();
      return true;
    }
    return false;
  }

  private readBalancedParens(): { tokens: JavaToken[]; open: JavaToken; close: JavaToken } | undefined {
    if (this.peek().value !== '(') return undefined;
    const open = this.advance();
    const inner: JavaToken[] = [];
    let depth = 1;
    while (!this.isEof() && depth > 0) {
      const tok = this.advance();
      if (tok.value === '(') {
        depth++;
        inner.push(tok);
      } else if (tok.value === ')') {
        depth--;
        if (depth > 0) inner.push(tok);
        else return { tokens: inner, open, close: tok };
      } else {
        inner.push(tok);
      }
    }
    return { tokens: inner, open, close: this.peek() };
  }

  private skipBalancedAngleBrackets(): boolean {
    if (this.peek().value !== '<') return false;
    let depth = 0;
    let idx = this.pos;
    while (idx < this.tokens.length) {
      const v = this.tokens[idx].value;
      if (v === '<') {
        depth++;
      } else if (v === '>') {
        depth--;
        if (depth === 0) {
          this.pos = idx + 1;
          return true;
        }
      } else if (v === '>>') {
        depth -= 2;
        if (depth <= 0) {
          this.pos = idx + 1;
          return true;
        }
      } else if (v === '>>>') {
        depth -= 3;
        if (depth <= 0) {
          this.pos = idx + 1;
          return true;
        }
      } else if (v === ';' || v === '{' || v === '}' || v === '(' || v === ')') {
        return false;
      }
      idx++;
    }
    return false;
  }

  private skipAnnotation(): void {
    if (this.peek().kind !== 'annotation') return;
    this.advance(); // '@'
    while (this.peek().kind === 'identifier' || this.peek().value === '.') {
      this.advance();
    }
    if (this.peek().value === '(') {
      this.readBalancedParens();
    }
  }

  private readModifiers(): Set<string> {
    const mods = new Set<string>();
    while (!this.isEof()) {
      if (this.peek().kind === 'annotation') {
        this.skipAnnotation();
        continue;
      }
      if (this.peek().kind === 'keyword' && MODIFIER_KEYWORDS.has(this.peek().value)) {
        mods.add(this.advance().value);
        continue;
      }
      break;
    }
    return mods;
  }

  private currentType(): TypeContext | undefined {
    return this.typeStack.length > 0 ? this.typeStack[this.typeStack.length - 1] : undefined;
  }

  private buildQualifiedName(simpleName: string): string {
    const parent = this.currentType();
    if (parent) {
      return `${parent.qualifiedName}.${simpleName}`;
    }
    return this.packageName ? `${this.packageName}.${simpleName}` : simpleName;
  }

  private parseCompilationUnit(): void {
    while (!this.isEof()) {
      const tok = this.peek();
      if (tok.kind === 'keyword' && tok.value === 'package') {
        this.advance();
        const parts: string[] = [];
        while (!this.isEof() && this.peek().value !== ';') {
          const p = this.advance();
          if (p.kind === 'identifier' || p.kind === 'keyword') {
            parts.push(p.value);
          }
        }
        this.matchValue(';');
        if (parts.length > 0) this.packageName = parts.join('.');
        continue;
      }
      if (tok.kind === 'keyword' && tok.value === 'import') {
        while (!this.isEof() && this.peek().value !== ';') this.advance();
        this.matchValue(';');
        continue;
      }
      if (tok.value === ';') {
        this.advance();
        continue;
      }
      const mods = this.readModifiers();
      if (this.peek().kind === 'keyword' && TYPE_DECL_KEYWORDS.has(this.peek().value)) {
        this.parseTypeDeclaration(mods);
        continue;
      }
      if (this.peek().value === '{') {
        this.parseBlock(undefined, false, false);
        continue;
      }
      this.advance();
    }
  }

  private parseTypeDeclaration(mods: Set<string>): void {
    this.advance(); // class / interface / enum / record
    const nameTok = this.peek();
    const simpleName = nameTok.kind === 'identifier' ? this.advance().value : 'Anonymous';

    // Record header parameters (optional)
    if (this.peek().value === '(') {
      this.readBalancedParens();
    }

    // Advance to opening '{'
    while (!this.isEof() && this.peek().value !== '{' && this.peek().value !== ';') {
      this.advance();
    }
    if (this.peek().value !== '{') {
      this.matchValue(';');
      return;
    }

    const ctx: TypeContext = {
      simpleName,
      qualifiedName: this.buildQualifiedName(simpleName),
      isStatic: mods.has('static') || this.typeStack.length === 0,
      isAnonymous: false,
      fields: new Map(),
      parent: this.currentType(),
    };
    this.typeStack.push(ctx);
    this.parseTypeBody(ctx);
    this.typeStack.pop();
  }

  private parseTypeBody(ctx: TypeContext): void {
    if (!this.matchValue('{')) return;

    while (!this.isEof() && this.peek().value !== '}') {
      if (this.peek().value === ';') {
        this.advance();
        continue;
      }

      const startPos = this.pos;
      const startTok = this.peek();
      const mods = this.readModifiers();

      // Static initializer block: static { ... }
      if (this.peek().value === '{') {
        const isStaticInit = mods.has('static');
        this.parseBlock(undefined, !isStaticInit, isStaticInit);
        continue;
      }

      // Nested type declaration
      if (this.peek().kind === 'keyword' && TYPE_DECL_KEYWORDS.has(this.peek().value)) {
        this.parseTypeDeclaration(mods);
        continue;
      }

      // Optional generic type parameters on method/constructor: <T extends Foo>
      if (this.peek().value === '<') {
        this.skipBalancedAngleBrackets();
      }

      // Constructor declaration: ClassName(...) { ... }
      if (
        this.peek().kind === 'identifier' &&
        this.peek().value === ctx.simpleName &&
        this.peek(1).value === '('
      ) {
        const ctorNameTok = this.advance();
        const paramsParen = this.readBalancedParens();
        while (!this.isEof() && this.peek().value !== '{' && this.peek().value !== ';') {
          this.advance();
        }
        if (this.peek().value === '{') {
          const scope = this.parseParamsToScope(paramsParen?.tokens ?? [], ctx.qualifiedName);
          const prevMethodKey = this.currentMethodKey;
          const prevHolds = this.activeJucHolds;
          this.currentMethodKey = `${ctx.qualifiedName}#ctor@${++this.methodCounter}`;
          this.activeJucHolds = [];
          this.scopeStack.push(scope);
          this.parseBlock(ctorNameTok.value, true, false);
          this.scopeStack.pop();
          this.currentMethodKey = prevMethodKey;
          this.activeJucHolds = prevHolds;
        } else {
          this.matchValue(';');
        }
        continue;
      }

      // Try reading a type followed by member name
      const typeInfo = this.tryReadType();
      if (!typeInfo) {
        if (this.pos === startPos) this.advance();
        continue;
      }

      const nameTok = this.peek();
      if (nameTok.kind !== 'identifier') {
        // Could be enum constant like FOO(arg) or FOO,
        if (this.peek().value === '(') this.readBalancedParens();
        if (this.peek().value === '{') this.parseAnonymousClassBody(typeInfo.name);
        if (this.peek().value === ',') this.advance();
        if (this.pos === startPos) this.advance();
        continue;
      }
      this.advance(); // member name

      // Method declaration: <type> <name>(...) [throws ...] { ... } | ;
      if (this.peek().value === '(') {
        const paramsParen = this.readBalancedParens();
        const headerEnd = paramsParen ? paramsParen.close : nameTok;
        while (
          !this.isEof() &&
          this.peek().value !== '{' &&
          this.peek().value !== ';'
        ) {
          this.advance();
        }
        const isSync = mods.has('synchronized');
        const isStatic = mods.has('static');
        const hasBody = this.peek().value === '{';

        let bodyStart: JavaToken | undefined;
        let pushedLock = false;
        let pendingSiteRef: StaticLockSite | undefined;

        if (isSync) {
          bodyStart = this.peek();
          const symKey = isStatic ? `${ctx.qualifiedName}.class` : `${ctx.qualifiedName}#this`;
          const targetLabel = isStatic ? `${ctx.simpleName}.class` : `this`;
          const warnings: LockWarning[] = isStatic
            ? [
                {
                  code: 'class-lock',
                  severity: 'warning',
                  message: `Static synchronized method locks on \`${ctx.simpleName}.class\`, which is globally visible and can cause contention or unintended aliasing across unrelated callers.`,
                },
              ]
            : [
                {
                  code: 'this-lock',
                  severity: 'warning',
                  message: `Instance synchronized method locks on \`this\` (${ctx.simpleName}). External code holding a reference to this instance can acquire the same monitor.`,
                },
              ];

          const site: StaticLockSite = {
            uri: this.uri,
            range: spanRange(startTok, headerEnd),
            kind: isStatic ? 'static-method' : 'instance-method',
            mechanism: 'intrinsic-monitor',
            operation: 'synchronized',
            targetLabel,
            symbolId: symKey,
            enclosingType: ctx.qualifiedName,
            enclosingMethod: nameTok.value,
            targetType: isStatic ? `Class<${ctx.simpleName}>` : ctx.simpleName,
            scope: isStatic ? 'class' : 'instance',
            isFinalTarget: true,
            resolvedBy: 'ast',
            warnings,
          };
          this.directSites.push(site);
          pendingSiteRef = site;
          this.lockStack.push({ key: symKey, label: targetLabel, range: site.range });
          pushedLock = true;
        }

        if (hasBody) {
          const scope = this.parseParamsToScope(paramsParen?.tokens ?? [], ctx.qualifiedName);
          const prevMethodKey = this.currentMethodKey;
          const prevHolds = this.activeJucHolds;
          this.currentMethodKey = `${ctx.qualifiedName}#${nameTok.value}@${++this.methodCounter}`;
          this.activeJucHolds = [];
          if (pendingSiteRef && pendingSiteRef.symbolId) {
            this.activeJucHolds.push({
              key: pendingSiteRef.symbolId,
              label: pendingSiteRef.targetLabel,
              range: pendingSiteRef.range,
              kind: pendingSiteRef.kind,
              category: 'intrinsic',
            });
          }
          this.scopeStack.push(scope);
          const bodyRange = this.parseBlock(nameTok.value, false, isStatic);
          this.scopeStack.pop();
          this.currentMethodKey = prevMethodKey;
          this.activeJucHolds = prevHolds;
          if (pendingSiteRef && bodyStart) {
            pendingSiteRef.bodyRange = bodyRange;
          }
        } else {
          this.matchValue(';');
        }

        if (pushedLock) {
          this.lockStack.pop();
        }
        continue;
      }

      // Field declaration(s): <mods> <type> name [= expr] [, name2 [= expr2]] ;
      this.parseVariableDeclarators(nameTok, typeInfo.name, mods, 'field', ctx);
    }

    this.matchValue('}');
  }

  private parseAnonymousClassBody(baseType: string): void {
    this.anonCounter++;
    const anonName = `${baseType}$anon${this.anonCounter}`;
    const ctx: TypeContext = {
      simpleName: anonName,
      qualifiedName: this.buildQualifiedName(anonName),
      isStatic: false,
      isAnonymous: true,
      fields: new Map(),
      parent: this.currentType(),
    };
    this.typeStack.push(ctx);
    this.parseTypeBody(ctx);
    this.typeStack.pop();
  }

  private tryReadType(): { name: string } | undefined {
    const startPos = this.pos;
    let tok = this.peek();
    if (tok.kind === 'annotation') {
      this.skipAnnotation();
      tok = this.peek();
    }

    const PRIMITIVES = new Set(['void', 'boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double', 'var']);
    if (tok.kind !== 'identifier' && !(tok.kind === 'keyword' && PRIMITIVES.has(tok.value))) {
      return undefined;
    }

    let name = this.advance().value;
    while (this.peek().value === '.' && this.peek(1).kind === 'identifier') {
      name += this.advance().value; // '.'
      name += this.advance().value; // ident
    }

    if (this.peek().value === '<') {
      this.skipBalancedAngleBrackets();
    }

    while (this.peek().value === '[' && this.peek(1).value === ']') {
      this.advance();
      this.advance();
      name += '[]';
    }

    // Varargs
    if (this.peek().value === '...') {
      this.advance();
      name += '[]';
    }

    // Sanity check: must be followed by identifier (member/var name) or valid continuation
    if (this.pos === startPos) return undefined;
    return { name };
  }

  private parseParamsToScope(paramTokens: JavaToken[], ownerType: string): Map<string, VarDecl> {
    const scope = new Map<string, VarDecl>();
    if (paramTokens.length === 0) return scope;

    // Split top-level by comma
    const chunks: JavaToken[][] = [];
    let current: JavaToken[] = [];
    let angleDepth = 0;
    let parenDepth = 0;
    for (const t of paramTokens) {
      if (t.value === '<') angleDepth++;
      else if (t.value === '>') angleDepth = Math.max(0, angleDepth - 1);
      else if (t.value === '(') parenDepth++;
      else if (t.value === ')') parenDepth = Math.max(0, parenDepth - 1);

      if (t.value === ',' && angleDepth === 0 && parenDepth === 0) {
        if (current.length > 0) chunks.push(current);
        current = [];
      } else {
        current.push(t);
      }
    }
    if (current.length > 0) chunks.push(current);

    for (const chunk of chunks) {
      let idx = 0;
      let isFinal = false;
      while (idx < chunk.length) {
        if (chunk[idx].kind === 'annotation') {
          idx++;
          while (idx < chunk.length && (chunk[idx].kind === 'identifier' || chunk[idx].value === '.')) idx++;
          if (idx < chunk.length && chunk[idx].value === '(') {
            let pd = 1;
            idx++;
            while (idx < chunk.length && pd > 0) {
              if (chunk[idx].value === '(') pd++;
              else if (chunk[idx].value === ')') pd--;
              idx++;
            }
          }
          continue;
        }
        if (chunk[idx].kind === 'keyword' && chunk[idx].value === 'final') {
          isFinal = true;
          idx++;
          continue;
        }
        break;
      }

      if (chunk.length - idx < 2) continue;
      const nameTok = chunk[chunk.length - 1];
      if (nameTok.kind !== 'identifier') continue;
      const typeTokens = chunk.slice(idx, chunk.length - 1);
      const typeName = formatTokens(typeTokens);
      scope.set(nameTok.value, {
        name: nameTok.value,
        typeName,
        isFinal,
        isStatic: false,
        kind: 'param',
        range: tokenRange(nameTok),
        ownerType,
        initializerTokens: [],
        hasInitializer: true,
        isFreshNewInstance: false,
        writeCount: 0,
        reassigned: false,
      });
    }
    return scope;
  }

  private parseVariableDeclarators(
    firstNameTok: JavaToken,
    rawTypeName: string,
    mods: Set<string>,
    kind: 'field' | 'local',
    ownerCtx: TypeContext,
    methodName?: string
  ): void {
    let nameTok: JavaToken | undefined = firstNameTok;

    while (nameTok && !this.isEof()) {
      // Optional C-style array brackets after name: Object lock[]
      let effectiveType = rawTypeName;
      while (this.peek().value === '[' && this.peek(1).value === ']') {
        this.advance();
        this.advance();
        effectiveType += '[]';
      }

      const initTokens: JavaToken[] = [];
      let hasInit = false;
      if (this.matchValue('=')) {
        hasInit = true;
        this.collectExpressionTokens(
          initTokens,
          [',', ';'],
          ownerCtx,
          false,
          mods.has('static'),
          kind === 'local' ? nameTok.value : undefined,
          methodName
        );
      }

      const resolvedType =
        effectiveType === 'var'
          ? inferTypeFromInitializer(initTokens) ?? 'var'
          : effectiveType;

      const decl: VarDecl = {
        name: nameTok.value,
        typeName: resolvedType,
        isFinal: mods.has('final'),
        isStatic: mods.has('static'),
        kind,
        range: tokenRange(nameTok),
        ownerType: ownerCtx.qualifiedName,
        initializerTokens: initTokens,
        hasInitializer: hasInit,
        isFreshNewInstance: isFreshNewExpr(initTokens),
        derivedFrom: extractDerivedLockInfo(initTokens),
        writeCount: 0,
        reassigned: false,
      };

      if (kind === 'field') {
        ownerCtx.fields.set(decl.name, decl);
      } else if (this.scopeStack.length > 0) {
        this.scopeStack[this.scopeStack.length - 1].set(decl.name, decl);
      }

      if (this.matchValue(',')) {
        const next = this.peek();
        if (next.kind === 'identifier') {
          nameTok = this.advance();
          continue;
        }
      }
      this.matchValue(';');
      break;
    }
  }

  private collectExpressionTokens(
    out: JavaToken[],
    stopValues: string[],
    ownerCtx: TypeContext,
    inConstructor = false,
    inStaticContext = false,
    assignedVarName?: string,
    methodName?: string
  ): void {
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    const stopSet = new Set(stopValues);

    while (!this.isEof()) {
      const tok = this.peek();
      if (paren === 0 && bracket === 0 && brace === 0 && stopSet.has(tok.value)) {
        break;
      }
      // Handle anonymous class inside expression: new Runnable() { ... }
      if (tok.value === '{' && out.length > 0 && out[out.length - 1].value === ')') {
        // Check if preceded by `new` somewhere in the recent expression
        let hasNew = false;
        let baseName = 'Object';
        for (let k = out.length - 1; k >= 0; k--) {
          if (out[k].value === 'new') {
            hasNew = true;
            if (k + 1 < out.length && out[k + 1].kind === 'identifier') {
              baseName = out[k + 1].value;
            }
            break;
          }
          if (out[k].value === ';' || out[k].value === ',' || out[k].value === '=') break;
        }
        if (hasNew) {
          this.parseAnonymousClassBody(baseName);
          continue;
        }
      }

      // Track nested lambda block `{ ... }` so statements inside lambdas are scanned for synchronized / assignments
      if (tok.value === '{' && out.length > 0 && out[out.length - 1].value === '->') {
        this.parseBlock(undefined, inConstructor, inStaticContext);
        continue;
      }

      if (tok.value === '(') paren++;
      else if (tok.value === ')') paren = Math.max(0, paren - 1);
      else if (tok.value === '[') bracket++;
      else if (tok.value === ']') bracket = Math.max(0, bracket - 1);
      else if (tok.value === '{') brace++;
      else if (tok.value === '}') brace = Math.max(0, brace - 1);

      out.push(this.advance());
    }

    // Inspect expression tokens for reassignments & j.u.c lock calls
    this.detectReassignmentsInExpression(out, ownerCtx, inConstructor, inStaticContext);
    this.scanExpressionForJucCalls(out, methodName, ownerCtx, assignedVarName);
  }

  private readArgIdentifier(tokens: JavaToken[], openParenIdx: number): string | undefined {
    const next = tokens[openParenIdx + 1];
    if (!next || next.value === ')') return undefined;
    if (next.kind === 'identifier' && tokens[openParenIdx + 2]?.value === ')') {
      return next.value;
    }
    return undefined;
  }

  private scanExpressionForJucCalls(
    tokens: JavaToken[],
    methodName: string | undefined,
    ownerCtx: TypeContext,
    assignedVarName?: string
  ): void {
    if (tokens.length < 4) return;
    // Detect assigned variable name if expression itself is `stamp = stampedLock.writeLock()`
    let effectiveAssigned = assignedVarName;
    if (!effectiveAssigned && tokens.length >= 3 && tokens[0].kind === 'identifier' && tokens[1].value === '=') {
      effectiveAssigned = tokens[0].value;
    }

    for (let i = 0; i + 3 < tokens.length; i++) {
      // Match `<var>.<method>(...)` or `this.<var>.<method>(...)` or `<Class>.<var>.<method>(...)`
      // and chained `<rw>.readLock().lock(...)` / `<rw>.writeLock().unlock(...)`
      if (tokens[i].kind !== 'identifier' || tokens[i + 1].value !== '.' || tokens[i + 2].kind !== 'identifier') {
        continue;
      }
      const varTok = tokens[i];
      const memberTok = tokens[i + 2];
      const afterMember = tokens[i + 3];
      if (afterMember?.value !== '(') continue;

      const decl = this.lookupVariable(varTok.value, this.scopeStack, this.typeStack);
      const jucCat = decl ? classifyJucType(decl.typeName) : undefined;
      if (!decl || !jucCat) continue;

      // Check for chained ReadWriteLock call: `rw.readLock().lock()` / `rw.writeLock().unlock()`
      if (jucCat === 'rw-lock' && (memberTok.value === 'readLock' || memberTok.value === 'writeLock')) {
        // Find matching closing paren
        let pd = 1;
        let closeIdx = i + 4;
        while (closeIdx < tokens.length && pd > 0) {
          if (tokens[closeIdx].value === '(') pd++;
          else if (tokens[closeIdx].value === ')') pd--;
          closeIdx++;
        }
        const closeParenIdx = closeIdx - 1;
        if (tokens[closeIdx]?.value === '.' && tokens[closeIdx + 1]?.kind === 'identifier' && tokens[closeIdx + 2]?.value === '(') {
          const chainedMethod = tokens[closeIdx + 1].value;
          const chainedOpenIdx = closeIdx + 2;
          let cd = 1;
          let chainedEnd = chainedOpenIdx + 1;
          while (chainedEnd < tokens.length && cd > 0) {
            if (tokens[chainedEnd].value === '(') cd++;
            else if (tokens[chainedEnd].value === ')') cd--;
            chainedEnd++;
          }
          const endTok = tokens[Math.max(chainedOpenIdx, chainedEnd - 1)];
          const facet: 'read' | 'write' = memberTok.value === 'readLock' ? 'read' : 'write';
          this.recordJucOperation({
            startTok: varTok,
            endTok,
            decl,
            category: 'rw-lock',
            methodName: chainedMethod,
            facet,
            enclosingMethod: methodName,
            ownerCtx,
            stampArgName: undefined,
            stampVarName: undefined,
          });
          i = chainedEnd - 1;
          continue;
        }
        // Otherwise `rw.readLock()` is just retrieving the Lock view (e.g. `Lock rl = rw.readLock();`)
        if (closeParenIdx > i) {
          i = closeParenIdx;
          continue;
        }
      }

      // Skip `newCondition()` declaration call
      if (memberTok.value === 'newCondition') continue;

      // Find closing paren of the call
      let pd = 1;
      let closeIdx = i + 4;
      while (closeIdx < tokens.length && pd > 0) {
        if (tokens[closeIdx].value === '(') pd++;
        else if (tokens[closeIdx].value === ')') pd--;
        closeIdx++;
      }
      const endTok = tokens[Math.max(i + 3, closeIdx - 1)];
      const stampArgName = this.readArgIdentifier(tokens, i + 3);
      const facet =
        decl.derivedFrom?.facet === 'read' || decl.derivedFrom?.facet === 'write'
          ? decl.derivedFrom.facet
          : undefined;

      this.recordJucOperation({
        startTok: varTok,
        endTok,
        decl,
        category: jucCat,
        methodName: memberTok.value,
        facet,
        enclosingMethod: methodName,
        ownerCtx,
        stampArgName,
        stampVarName: effectiveAssigned,
      });
      i = closeIdx - 1;
    }
  }

  private recordJucOperation(params: {
    startTok: JavaToken;
    endTok: JavaToken;
    decl: VarDecl;
    category: JucTypeCategory;
    methodName: string;
    facet?: 'read' | 'write';
    enclosingMethod?: string;
    ownerCtx: TypeContext;
    stampArgName?: string;
    stampVarName?: string;
  }): void {
    const {
      startTok,
      endTok,
      decl,
      category,
      methodName,
      facet,
      enclosingMethod,
      ownerCtx,
      stampArgName,
      stampVarName,
    } = params;

    const isAcquire = JUC_ACQUIRE_METHODS.has(methodName);
    const isOptimistic = JUC_OPTIMISTIC_METHODS.has(methodName);
    const isRelease = JUC_RELEASE_METHODS.has(methodName);
    const isWait = JUC_WAIT_METHODS.has(methodName);
    const isSignal = JUC_SIGNAL_METHODS.has(methodName);
    if (!isAcquire && !isOptimistic && !isRelease && !isWait && !isSignal) return;

    const parentVarName = decl.derivedFrom?.parentName;
    const line = startTok.line;

    if (isRelease) {
      this.jucReleases.push({
        methodKey: this.currentMethodKey,
        varName: decl.name,
        parentVarName,
        methodName,
        stampArgName,
        line,
        inFinally: this.inFinallyDepth > 0,
        ownerType: ownerCtx.qualifiedName,
        scopeSnapshot: this.scopeStack.map((s) => new Map(s)),
        typeStackSnapshot: [...this.typeStack],
      });
      // Pop matching hold from activeJucHolds so sequential lock/unlock blocks don't look nested
      const holdKey = `${ownerCtx.qualifiedName}#${parentVarName ?? decl.name}`;
      for (let k = this.activeJucHolds.length - 1; k >= 0; k--) {
        if (this.activeJucHolds[k].key === holdKey || this.activeJucHolds[k].label === (parentVarName ?? decl.name)) {
          this.activeJucHolds.splice(k, 1);
          break;
        }
      }
      return;
    }

    const action: JucCallRecord['action'] = isAcquire
      ? 'acquire'
      : isOptimistic
        ? 'optimistic'
        : isWait
          ? 'wait'
          : 'signal';

    const lockKind = kindForJucCall(category, methodName, facet);
    const opLabel =
      category === 'rw-lock' && facet && !parentVarName
        ? `${facet}Lock().${methodName}`
        : methodName;
    const targetLabel = `${decl.name}.${opLabel}()`;

    const site: StaticLockSite = {
      uri: this.uri,
      range: spanRange(startTok, endTok),
      kind: lockKind,
      mechanism: mechanismForJucCategory(category),
      operation: `${opLabel}()`,
      targetLabel,
      enclosingType: ownerCtx.qualifiedName,
      enclosingMethod,
      targetType: decl.typeName,
      scope: decl.isStatic ? 'class' : decl.kind === 'field' ? 'instance' : 'object',
      isFinalTarget: !decl.reassigned,
      declarationUri: this.uri,
      declarationRange: decl.range,
      resolvedBy: 'ast',
      warnings: [],
    };

    const record: JucCallRecord = {
      site,
      action,
      category,
      varName: decl.name,
      ownerType: ownerCtx.qualifiedName,
      parentVarName,
      facet,
      methodName,
      inFinally: this.inFinallyDepth > 0,
      stampVarName: category === 'stamped-lock' && action === 'acquire' ? stampVarName : undefined,
      activeHoldsSnapshot: [...this.activeJucHolds],
      scopeSnapshot: this.scopeStack.map((s) => new Map(s)),
      typeStackSnapshot: [...this.typeStack],
      enclosingType: ownerCtx.qualifiedName,
      methodKey: this.currentMethodKey,
      resolvedDecl: decl,
    };

    this.jucCalls.push(record);

    if (action === 'acquire' && category !== 'latch-barrier' && category !== 'condition') {
      const resolvedKey = `${decl.ownerType}#${parentVarName ?? decl.name}`;
      this.activeJucHolds.push({
        key: resolvedKey,
        label: parentVarName ?? decl.name,
        range: site.range,
        kind: lockKind,
        facet: facet ?? (methodName.includes('read') || methodName.includes('Read') ? 'read' : methodName.includes('write') || methodName.includes('Write') ? 'write' : undefined),
        category,
      });
    }
  }

  private parseBlock(
    methodName: string | undefined,
    inConstructor: boolean,
    inStaticContext: boolean
  ): LockRange | undefined {
    if (this.peek().value !== '{') return undefined;
    const open = this.advance();
    this.scopeStack.push(new Map());

    const ownerCtx = this.currentType();
    while (!this.isEof() && this.peek().value !== '}') {
      const tok = this.peek();

      if (tok.value === ';') {
        this.advance();
        continue;
      }

      // Nested block
      if (tok.value === '{') {
        this.parseBlock(methodName, inConstructor, inStaticContext);
        continue;
      }

      // synchronized (expr) { body }
      if (tok.kind === 'keyword' && tok.value === 'synchronized' && this.peek(1).value === '(') {
        const syncKw = this.advance();
        const parenRes = this.readBalancedParens();
        const headerEnd = parenRes ? parenRes.close : syncKw;
        const headerRange = spanRange(syncKw, headerEnd);
        const exprTokens = parenRes?.tokens ?? [];
        const exprLabel = formatTokens(exprTokens) || '<expr>';

        if (ownerCtx) {
          const site: StaticLockSite = {
            uri: this.uri,
            range: headerRange,
            kind: 'block',
            mechanism: 'intrinsic-monitor',
            operation: 'synchronized',
            targetLabel: exprLabel,
            enclosingType: ownerCtx.qualifiedName,
            enclosingMethod: methodName,
            scope: 'unknown',
            resolvedBy: 'ast',
            warnings: [],
          };

          const lockSnapshot = [...this.lockStack];
          const activeJucHoldsSnapshot = [...this.activeJucHolds];
          const scopeSnapshot = this.scopeStack.map((s) => new Map(s));
          const typeStackSnapshot = [...this.typeStack];

          this.pendingSites.push({
            site,
            exprTokens,
            scopeSnapshot,
            typeStackSnapshot,
            inConstructor,
            inStaticContext,
            lockStackSnapshot: lockSnapshot,
            activeJucHoldsSnapshot,
            ownerTypeContext: ownerCtx,
          });

          // Placeholder key for nesting stack (resolved during finalize!)
          const tempKey = `__PENDING_${this.pendingSites.length - 1}`;
          this.lockStack.push({ key: tempKey, label: exprLabel, range: headerRange });
          this.activeJucHolds.push({
            key: tempKey,
            label: exprLabel,
            range: headerRange,
            kind: 'block',
            category: 'intrinsic',
          });
          const bodyRange = this.parseBlock(methodName, inConstructor, inStaticContext);
          if (bodyRange) site.bodyRange = bodyRange;
          this.activeJucHolds.pop();
          this.lockStack.pop();
        } else {
          this.parseBlock(methodName, inConstructor, inStaticContext);
        }
        continue;
      }

      // Local class declaration inside method
      if (tok.kind === 'keyword' && TYPE_DECL_KEYWORDS.has(tok.value)) {
        this.parseTypeDeclaration(new Set());
        continue;
      }

      // Control statements with optional parens / body
      if (tok.kind === 'keyword' && STATEMENT_KEYWORDS.has(tok.value)) {
        const kw = this.advance().value;
        if (kw === 'for' || kw === 'while' || kw === 'if' || kw === 'switch' || kw === 'catch') {
          if (this.peek().value === '(') {
            const p = this.readBalancedParens();
            if (p && ownerCtx) {
              // Check for-each / try-with-resources / loop condition assignments & tryLock()/tryAcquire()
              this.detectReassignmentsInExpression(p.tokens, ownerCtx, inConstructor, inStaticContext);
              this.scanExpressionForJucCalls(p.tokens, methodName, ownerCtx);
            }
          }
          continue;
        }
        if (kw === 'finally' && this.peek().value === '{') {
          this.inFinallyDepth++;
          this.parseBlock(methodName, inConstructor, inStaticContext);
          this.inFinallyDepth--;
          continue;
        }
        if (kw === 'try' && this.peek().value === '(') {
          this.readBalancedParens();
          continue;
        }
        continue;
      }

      // Local variable declaration (may start with `final` or annotations)
      if (ownerCtx && this.looksLikeLocalVarDecl()) {
        const mods = this.readModifiers();
        const typeInfo = this.tryReadType();
        if (typeInfo && this.peek().kind === 'identifier') {
          const nameTok = this.advance();
          this.parseVariableDeclarators(nameTok, typeInfo.name, mods, 'local', ownerCtx, methodName);
          continue;
        }
      }

      // General expression statement (handles assignments, method calls, anonymous classes, lambdas)
      if (ownerCtx) {
        const exprTokens: JavaToken[] = [];
        this.collectExpressionTokens(
          exprTokens,
          [';', '}'],
          ownerCtx,
          inConstructor,
          inStaticContext,
          undefined,
          methodName
        );
        this.matchValue(';');
      } else {
        this.advance();
      }
    }

    const close = this.peek().value === '}' ? this.advance() : this.peek();
    this.scopeStack.pop();
    return spanRange(open, close);
  }

  private looksLikeLocalVarDecl(): boolean {
    let idx = this.pos;
    let sawFinal = false;

    // Skip annotations
    while (idx < this.tokens.length && this.tokens[idx].kind === 'annotation') {
      idx++;
      while (idx < this.tokens.length && (this.tokens[idx].kind === 'identifier' || this.tokens[idx].value === '.')) idx++;
      if (idx < this.tokens.length && this.tokens[idx].value === '(') {
        let d = 1;
        idx++;
        while (idx < this.tokens.length && d > 0) {
          if (this.tokens[idx].value === '(') d++;
          else if (this.tokens[idx].value === ')') d--;
          idx++;
        }
      }
    }

    if (idx < this.tokens.length && this.tokens[idx].kind === 'keyword' && this.tokens[idx].value === 'final') {
      sawFinal = true;
      idx++;
    }

    if (idx >= this.tokens.length) return false;
    const first = this.tokens[idx];
    const PRIMITIVES = new Set(['boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double', 'var']);
    if (first.kind !== 'identifier' && !(first.kind === 'keyword' && PRIMITIVES.has(first.value))) {
      return false;
    }

    idx++;
    while (idx + 1 < this.tokens.length && this.tokens[idx].value === '.' && this.tokens[idx + 1].kind === 'identifier') {
      idx += 2;
    }
    // Generic args
    if (idx < this.tokens.length && this.tokens[idx].value === '<') {
      let d = 0;
      while (idx < this.tokens.length) {
        const v = this.tokens[idx].value;
        if (v === '<') d++;
        else if (v === '>') {
          d--;
          if (d === 0) {
            idx++;
            break;
          }
        } else if (v === '>>') {
          d -= 2;
          if (d <= 0) {
            idx++;
            break;
          }
        } else if (v === ';' || v === '{' || v === '}' || v === '(' || v === ')') {
          return false;
        }
        idx++;
      }
    }
    // Array brackets
    while (idx + 1 < this.tokens.length && this.tokens[idx].value === '[' && this.tokens[idx + 1].value === ']') {
      idx += 2;
    }

    const next = this.tokens[idx];
    if (!next || next.kind !== 'identifier') return false;
    const after = this.tokens[idx + 1];
    if (!after) return false;
    if (sawFinal) return true;
    return after.value === '=' || after.value === ';' || after.value === ',';
  }

  private lookupVariable(
    name: string,
    scopeChain: Map<string, VarDecl>[],
    typeStack: TypeContext[]
  ): VarDecl | undefined {
    for (let i = scopeChain.length - 1; i >= 0; i--) {
      const found = scopeChain[i].get(name);
      if (found) return found;
    }
    for (let i = typeStack.length - 1; i >= 0; i--) {
      const found = typeStack[i].fields.get(name);
      if (found) return found;
    }
    return undefined;
  }

  private markWrite(
    decl: VarDecl,
    range: LockRange,
    inConstructor: boolean,
    inStaticContext: boolean
  ): void {
    decl.writeCount++;
    const allowedFieldInit =
      decl.kind === 'field' &&
      !decl.hasInitializer &&
      decl.writeCount === 1 &&
      ((decl.isStatic && inStaticContext) || (!decl.isStatic && inConstructor));

    if (!allowedFieldInit) {
      decl.reassigned = true;
      if (!decl.firstReassignRange) {
        decl.firstReassignRange = range;
      }
    }
  }

  private detectReassignmentsInExpression(
    tokens: JavaToken[],
    ownerCtx: TypeContext,
    inConstructor: boolean,
    inStaticContext: boolean
  ): void {
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      // Direct identifier assignment: lock = ...
      if (ASSIGN_OPERATORS.has(t.value) && i > 0) {
        const lhs = tokens[i - 1];
        if (lhs.kind === 'identifier') {
          const prev = i >= 2 ? tokens[i - 2] : undefined;
          // Handle `this.lock = ...` or `ClassName.LOCK = ...`
          if (prev && prev.value === '.') {
            const ownerTok = i >= 3 ? tokens[i - 3] : undefined;
            if (ownerTok?.value === 'this') {
              const f = ownerCtx.fields.get(lhs.value);
              if (f) this.markWrite(f, tokenRange(lhs), inConstructor, inStaticContext);
            } else if (ownerTok?.kind === 'identifier') {
              const matchingCtx = this.findTypeBySimpleName(ownerTok.value, this.typeStack);
              const f = matchingCtx?.fields.get(lhs.value);
              if (f) this.markWrite(f, tokenRange(lhs), inConstructor, inStaticContext);
            }
          } else {
            const decl = this.lookupVariable(lhs.value, this.scopeStack, this.typeStack);
            if (decl) this.markWrite(decl, tokenRange(lhs), inConstructor, inStaticContext);
          }
        }
      }
      // Prefix/postfix ++ / --
      if ((t.value === '++' || t.value === '--')) {
        const target = i > 0 && tokens[i - 1].kind === 'identifier' ? tokens[i - 1] : tokens[i + 1];
        if (target && target.kind === 'identifier') {
          const decl = this.lookupVariable(target.value, this.scopeStack, this.typeStack);
          if (decl) this.markWrite(decl, tokenRange(target), inConstructor, inStaticContext);
        }
      }
    }
  }

  private findTypeBySimpleName(simple: string, stack: TypeContext[]): TypeContext | undefined {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].simpleName === simple) return stack[i];
    }
    return undefined;
  }

  private resolvePendingSite(pending: PendingLockSite): StaticLockSite {
    const { site, exprTokens, scopeSnapshot, typeStackSnapshot, ownerTypeContext } = pending;
    const warnings = site.warnings;

    // 1. `this`
    if (exprTokens.length === 1 && exprTokens[0].value === 'this') {
      site.targetLabel = 'this';
      site.targetType = ownerTypeContext.simpleName;
      site.scope = 'instance';
      site.isFinalTarget = true;
      site.symbolId = `${ownerTypeContext.qualifiedName}#this`;
      warnings.push({
        code: 'this-lock',
        severity: 'warning',
        message: `Synchronizing on \`this\` (${ownerTypeContext.simpleName}) exposes the monitor to external callers. Prefer a \`private final Object lock = new Object()\`.`,
      });
      return site;
    }

    // 2. `Outer.this`
    if (
      exprTokens.length === 3 &&
      exprTokens[0].kind === 'identifier' &&
      exprTokens[1].value === '.' &&
      exprTokens[2].value === 'this'
    ) {
      const outerName = exprTokens[0].value;
      const outerCtx = this.findTypeBySimpleName(outerName, typeStackSnapshot);
      const qualified = outerCtx
        ? outerCtx.qualifiedName
        : this.packageName
          ? `${this.packageName}.${outerName}`
          : outerName;
      site.targetLabel = `${outerName}.this`;
      site.targetType = outerName;
      site.scope = 'instance';
      site.isFinalTarget = true;
      site.symbolId = `${qualified}#this`;
      warnings.push({
        code: 'this-lock',
        severity: 'warning',
        message: `Synchronizing on enclosing instance \`${outerName}.this\` exposes the monitor externally.`,
      });
      return site;
    }

    // 3. `Foo.class` / `pkg.Foo.class`
    if (
      exprTokens.length >= 3 &&
      exprTokens[exprTokens.length - 2].value === '.' &&
      exprTokens[exprTokens.length - 1].value === 'class'
    ) {
      const clsExpr = formatTokens(exprTokens.slice(0, exprTokens.length - 2));
      const fullCls =
        !clsExpr.includes('.') && ownerTypeContext.simpleName === clsExpr
          ? ownerTypeContext.qualifiedName
          : !clsExpr.includes('.') && this.packageName
            ? `${this.packageName}.${clsExpr}`
            : clsExpr;
      site.targetLabel = `${clsExpr}.class`;
      site.targetType = `Class<${simpleTypeName(clsExpr)}>`;
      site.scope = 'class';
      site.isFinalTarget = true;
      site.symbolId = `${fullCls}.class`;
      warnings.push({
        code: 'class-lock',
        severity: 'warning',
        message: `Synchronizing on \`${clsExpr}.class\` acquires a JVM-wide class monitor that external code can also lock.`,
      });
      return site;
    }

    // 4. String literal
    if (isStringLiteralExpr(exprTokens)) {
      site.targetType = 'String';
      site.scope = 'object';
      site.isFinalTarget = true;
      site.symbolId = `String:${site.targetLabel}`;
      warnings.push({
        code: 'string-literal-lock',
        severity: 'error',
        message: `Locking on a String literal (${site.targetLabel}) is dangerous: string interning shares this monitor globally across unrelated classes and libraries.`,
      });
      return site;
    }

    // 5. Boxed primitive literal / valueOf / TRUE / FALSE / new Integer(...)
    const boxed = isBoxedLiteralOrFactoryExpr(exprTokens);
    if (boxed.isBoxed) {
      site.targetType = boxed.typeName;
      site.scope = 'object';
      site.isFinalTarget = true;
      site.symbolId = `${boxed.typeName}:${site.targetLabel}`;
      warnings.push({
        code: 'boxed-primitive-lock',
        severity: 'error',
        message: `Locking on a boxed primitive (${boxed.typeName}) is unsafe: JVM caches small values and Booleans, causing unintended monitor sharing or lock identity changes.`,
      });
      return site;
    }

    // 6. Inline `new Object()`
    if (isFreshNewExpr(exprTokens)) {
      const inferred = inferTypeFromInitializer(exprTokens) ?? 'Object';
      site.targetType = inferred;
      site.scope = 'object';
      site.isFinalTarget = true;
      site.symbolId = `${ownerTypeContext.qualifiedName}#new@${site.range.start.line + 1}`;
      warnings.push({
        code: 'local-variable-lock',
        severity: 'error',
        message: `Locking on a newly allocated \`${site.targetLabel}\` creates a fresh monitor on every entry — provides zero mutual exclusion!`,
      });
      return site;
    }

    // 7. Simple identifier, `this.field`, `Outer.this.field`, or `ClassName.FIELD`
    let resolvedDecl: VarDecl | undefined;
    if (exprTokens.length === 1 && exprTokens[0].kind === 'identifier') {
      resolvedDecl = this.lookupVariable(exprTokens[0].value, scopeSnapshot, typeStackSnapshot);
    } else if (
      exprTokens.length === 3 &&
      exprTokens[0].value === 'this' &&
      exprTokens[1].value === '.' &&
      exprTokens[2].kind === 'identifier'
    ) {
      resolvedDecl = ownerTypeContext.fields.get(exprTokens[2].value);
    } else if (
      exprTokens.length === 5 &&
      exprTokens[0].kind === 'identifier' &&
      exprTokens[1].value === '.' &&
      exprTokens[2].value === 'this' &&
      exprTokens[3].value === '.' &&
      exprTokens[4].kind === 'identifier'
    ) {
      const outer = this.findTypeBySimpleName(exprTokens[0].value, typeStackSnapshot);
      resolvedDecl = outer?.fields.get(exprTokens[4].value);
    } else if (
      exprTokens.length === 3 &&
      exprTokens[0].kind === 'identifier' &&
      exprTokens[1].value === '.' &&
      exprTokens[2].kind === 'identifier'
    ) {
      const clsCtx = this.findTypeBySimpleName(exprTokens[0].value, typeStackSnapshot);
      if (clsCtx) {
        resolvedDecl = clsCtx.fields.get(exprTokens[2].value);
      }
    }

    if (resolvedDecl) {
      site.targetType = resolvedDecl.typeName;
      site.declarationUri = this.uri;
      site.declarationRange = resolvedDecl.range;
      site.scope = resolvedDecl.isStatic ? 'class' : resolvedDecl.kind === 'field' ? 'instance' : 'object';
      site.isFinalTarget = resolvedDecl.isFinal ? !resolvedDecl.reassigned : !resolvedDecl.reassigned;
      site.symbolId =
        resolvedDecl.kind === 'field'
          ? `${resolvedDecl.ownerType}#${resolvedDecl.name}`
          : `${resolvedDecl.ownerType}::${pending.site.enclosingMethod ?? 'block'}#${resolvedDecl.name}`;

      if (resolvedDecl.kind === 'field' && !resolvedDecl.isFinal) {
        warnings.push({
          code: 'non-final-field',
          severity: 'warning',
          message: `Lock field \`${resolvedDecl.name}\` is not declared \`final\`. Reassignment allows threads to lock different monitors concurrently.`,
          relatedRange: resolvedDecl.range,
          relatedMessage: `Declaration of non-final field \`${resolvedDecl.name}\``,
        });
      }

      if (resolvedDecl.reassigned) {
        warnings.push({
          code: 'reassigned-lock',
          severity: 'error',
          message: `Lock target \`${resolvedDecl.name}\` is reassigned after initialization — threads can synchronize on different objects.`,
          relatedRange: resolvedDecl.firstReassignRange ?? resolvedDecl.range,
          relatedMessage: `Reassignment of \`${resolvedDecl.name}\``,
        });
      }

      if (isStringType(resolvedDecl.typeName)) {
        warnings.push({
          code: 'string-literal-lock',
          severity: 'error',
          message: `Lock target \`${resolvedDecl.name}\` has type \`String\`. Interned or shared String instances can cause global lock aliasing.`,
          relatedRange: resolvedDecl.range,
          relatedMessage: `String declaration`,
        });
      }

      if (isBoxedPrimitiveType(resolvedDecl.typeName)) {
        warnings.push({
          code: 'boxed-primitive-lock',
          severity: 'error',
          message: `Lock target \`${resolvedDecl.name}\` is a boxed primitive (\`${resolvedDecl.typeName}\`). Cached instances cause aliasing and arithmetic/reassignment changes monitor identity.`,
          relatedRange: resolvedDecl.range,
          relatedMessage: `Boxed primitive declaration`,
        });
      }

      if (resolvedDecl.kind === 'local' && resolvedDecl.isFreshNewInstance) {
        warnings.push({
          code: 'local-variable-lock',
          severity: 'error',
          message: `Local variable \`${resolvedDecl.name}\` is initialized with a new object per invocation — each thread locks its own private monitor.`,
          relatedRange: resolvedDecl.range,
          relatedMessage: `Local lock allocation`,
        });
      }

      return site;
    }

    // 8. Unresolved complex/external expression
    site.scope = 'unknown';
    site.isFinalTarget = undefined;
    site.symbolId = `${ownerTypeContext.qualifiedName}#expr:${site.targetLabel}`;
    warnings.push({
      code: 'unresolved-expression',
      severity: 'info',
      message: `Could not statically resolve lock expression \`${site.targetLabel}\` within this file (may be inherited, external, or computed at runtime). Enable Java LSP for cross-file resolution.`,
    });
    return site;
  }

  private finalize(): StaticLockAnalysisResult {
    // Resolve all pending synchronized block sites (now that all fields/reassignments are collected!)
    const resolvedByPendingIdx = new Map<number, StaticLockSite>();
    for (let i = 0; i < this.pendingSites.length; i++) {
      const resolved = this.resolvePendingSite(this.pendingSites[i]);
      resolvedByPendingIdx.set(i, resolved);
    }

    // Helper to map placeholder keys in lockStackSnapshot to final symbolIds
    const mapKey = (rawKey: string): string => {
      if (rawKey.startsWith('__PENDING_')) {
        const idx = Number(rawKey.slice('__PENDING_'.length));
        const s = resolvedByPendingIdx.get(idx);
        return s?.symbolId ?? rawKey;
      }
      return rawKey;
    };

    // Collect lock-ordering edges across nested synchronized blocks AND active j.u.c holds
    const edges: LockOrderEdge[] = [];
    for (let i = 0; i < this.pendingSites.length; i++) {
      const pending = this.pendingSites[i];
      const innerSite = resolvedByPendingIdx.get(i)!;
      const innerKey = innerSite.symbolId;
      if (!innerKey) continue;

      const seenOuter = new Set<string>();
      for (const outer of pending.lockStackSnapshot) {
        const outerKey = mapKey(outer.key);
        if (!outerKey || outerKey === innerKey || seenOuter.has(outerKey)) continue;
        seenOuter.add(outerKey);
        edges.push({
          outerKey,
          outerLabel: outer.label,
          innerKey,
          innerLabel: innerSite.targetLabel,
          outerRange: outer.range,
          innerRange: innerSite.range,
          enclosingType: innerSite.enclosingType,
          innerSite,
        });
      }
      for (const hold of pending.activeJucHoldsSnapshot) {
        const outerKey = mapKey(hold.key);
        if (!outerKey || outerKey === innerKey || seenOuter.has(outerKey)) continue;
        seenOuter.add(outerKey);
        edges.push({
          outerKey,
          outerLabel: hold.label,
          innerKey,
          innerLabel: innerSite.targetLabel,
          outerRange: hold.range,
          innerRange: innerSite.range,
          enclosingType: innerSite.enclosingType,
          innerSite,
        });
      }
    }

    // Resolve and validate all java.util.concurrent lock / synchronizer sites
    const jucSites: StaticLockSite[] = [];
    for (const rec of this.jucCalls) {
      const decl = rec.resolvedDecl;
      const parentDecl = rec.parentVarName
        ? this.lookupVariable(rec.parentVarName, rec.scopeSnapshot, rec.typeStackSnapshot)
        : undefined;
      const effectiveDecl = parentDecl ?? decl;
      const baseSymbolId = effectiveDecl
        ? `${effectiveDecl.ownerType}#${effectiveDecl.name}`
        : `${rec.ownerType}#${rec.parentVarName ?? rec.varName}`;
      rec.resolvedSymbolId = baseSymbolId;
      rec.site.symbolId = baseSymbolId;

      if (effectiveDecl) {
        rec.site.declarationUri = this.uri;
        rec.site.declarationRange = effectiveDecl.range;
        rec.site.isFinalTarget = !effectiveDecl.reassigned;
        if (effectiveDecl.kind === 'field' && !effectiveDecl.isFinal) {
          rec.site.warnings.push({
            code: 'non-final-field',
            severity: 'warning',
            message: `Lock field \`${effectiveDecl.name}\` is not declared \`final\`. Reassignment allows threads to acquire different locks concurrently.`,
            relatedRange: effectiveDecl.range,
            relatedMessage: `Declaration of non-final field \`${effectiveDecl.name}\``,
          });
        }
        if (effectiveDecl.reassigned) {
          rec.site.warnings.push({
            code: 'reassigned-lock',
            severity: 'error',
            message: `Lock target \`${effectiveDecl.name}\` is reassigned after initialization — mutual exclusion is broken.`,
            relatedRange: effectiveDecl.firstReassignRange ?? effectiveDecl.range,
            relatedMessage: `Reassignment of \`${effectiveDecl.name}\``,
          });
        }
        if (effectiveDecl.kind === 'local' && effectiveDecl.isFreshNewInstance) {
          rec.site.warnings.push({
            code: 'local-variable-lock',
            severity: 'error',
            message: `Local lock \`${effectiveDecl.name}\` is freshly allocated per invocation — provides zero mutual exclusion across threads.`,
            relatedRange: effectiveDecl.range,
            relatedMessage: `Local allocation`,
          });
        }
      }

      // Check StampedLock / ReentrantLock / RWLock / Semaphore finally-release pairing
      if (rec.action === 'acquire' && rec.category !== 'latch-barrier' && rec.category !== 'condition') {
        const expectedSymbol = baseSymbolId;
        const matchingFinally = this.jucReleases.find((rel) => {
          if (rel.methodKey !== rec.methodKey) return false;
          if (!rel.inFinally) return false;
          if (rel.line < rec.site.range.start.line) return false;
          const relDecl = rel.parentVarName
            ? this.lookupVariable(rel.parentVarName, rel.scopeSnapshot, rel.typeStackSnapshot)
            : this.lookupVariable(rel.varName, rel.scopeSnapshot, rel.typeStackSnapshot);
          const relSymbol = relDecl
            ? `${relDecl.ownerType}#${relDecl.name}`
            : `${rel.ownerType}#${rel.parentVarName ?? rel.varName}`;
          if (relSymbol !== expectedSymbol) return false;
          if (rec.category === 'stamped-lock') {
            if (
              rel.methodName !== 'unlock' &&
              rel.methodName !== 'unlockRead' &&
              rel.methodName !== 'unlockWrite' &&
              rel.methodName !== 'tryUnlockRead' &&
              rel.methodName !== 'tryUnlockWrite'
            ) {
              return false;
            }
            if (rec.stampVarName && rel.stampArgName && rel.stampArgName !== rec.stampVarName) {
              return false;
            }
          }
          return true;
        });

        if (!matchingFinally) {
          if (rec.category === 'stamped-lock') {
            rec.site.warnings.push({
              code: 'missing-stamp-unlock',
              severity: 'warning',
              message: `StampedLock acquisition \`${rec.site.targetLabel}\` has no matching \`unlockRead(stamp)\`/\`unlockWrite(stamp)\`/\`unlock(stamp)\` in a \`finally\` block.`,
            });
          } else {
            const releaseName = rec.category === 'semaphore' ? 'release()' : 'unlock()';
            rec.site.warnings.push({
              code: 'missing-unlock-finally',
              severity: 'warning',
              message: `\`${rec.site.targetLabel}\` has no matching \`${releaseName}\` in a \`finally\` block — an exception can permanently leak this lock/permit.`,
            });
          }
        }
      }

      // Check ReentrantReadWriteLock upgrade deadlock (readLock -> writeLock on same lock)
      const effectiveFacet =
        rec.facet ??
        (rec.methodName === 'readLock' || rec.methodName === 'tryReadLock'
          ? 'read'
          : rec.methodName === 'writeLock' || rec.methodName === 'tryWriteLock'
            ? 'write'
            : undefined);

      if (rec.action === 'acquire' && rec.category === 'rw-lock' && effectiveFacet === 'write') {
        const heldRead = rec.activeHoldsSnapshot.find(
          (h) => mapKey(h.key) === baseSymbolId && h.facet === 'read'
        );
        if (heldRead) {
          rec.site.warnings.push({
            code: 'rw-lock-upgrade',
            severity: 'error',
            message: `Deadlock: acquiring write lock on \`${rec.parentVarName ?? rec.varName}\` while holding its read lock (line ${heldRead.range.start.line + 1}). \`ReentrantReadWriteLock\` cannot upgrade read → write.`,
            relatedRange: heldRead.range,
            relatedMessage: 'Held readLock()',
          });
        }
      }

      // Check StampedLock non-reentrancy deadlock
      if (rec.action === 'acquire' && rec.category === 'stamped-lock') {
        const heldSame = rec.activeHoldsSnapshot.find((h) => mapKey(h.key) === baseSymbolId);
        if (heldSame) {
          rec.site.warnings.push({
            code: 'non-reentrant-lock',
            severity: 'error',
            message: `Deadlock: \`StampedLock\` is NOT reentrant — re-acquiring \`${rec.varName}\` while already held (line ${heldSame.range.start.line + 1}) will deadlock.`,
            relatedRange: heldSame.range,
            relatedMessage: 'Already held StampedLock acquisition',
          });
        }
      }

      // Check Condition.await()/signal()/signalAll() held under its owning Lock
      if (rec.category === 'condition' && (rec.action === 'wait' || rec.action === 'signal')) {
        if (rec.parentVarName && parentDecl) {
          const parentSym = `${parentDecl.ownerType}#${parentDecl.name}`;
          const holdsParent = rec.activeHoldsSnapshot.some((h) => mapKey(h.key) === parentSym);
          if (!holdsParent) {
            rec.site.warnings.push({
              code: 'condition-outside-lock',
              severity: 'error',
              message: `\`${rec.site.targetLabel}\` called without holding its paired lock \`${parentDecl.name}\` — throws \`IllegalMonitorStateException\` at runtime.`,
              relatedRange: parentDecl.range,
              relatedMessage: `Paired lock \`${parentDecl.name}\``,
            });
          }
        } else if (rec.activeHoldsSnapshot.length === 0) {
          rec.site.warnings.push({
            code: 'condition-outside-lock',
            severity: 'warning',
            message: `\`${rec.site.targetLabel}\` appears to be called without any lock held in this method — verify the owning lock is held by the caller.`,
          });
        }
      }

      // Push edges for mixed lock-order inversion detection
      if (rec.action === 'acquire' && rec.category !== 'latch-barrier' && rec.category !== 'condition') {
        const seenOuter = new Set<string>();
        for (const hold of rec.activeHoldsSnapshot) {
          const outerKey = mapKey(hold.key);
          if (!outerKey || outerKey === baseSymbolId || seenOuter.has(outerKey)) continue;
          seenOuter.add(outerKey);
          edges.push({
            outerKey,
            outerLabel: hold.label,
            innerKey: baseSymbolId,
            innerLabel: rec.parentVarName ?? rec.varName,
            outerRange: hold.range,
            innerRange: rec.site.range,
            enclosingType: rec.enclosingType,
            innerSite: rec.site,
          });
        }
      }

      jucSites.push(rec.site);
    }

    // Detect inconsistent lock ordering (A -> B and B -> A in the same enclosing type)
    const inversions: StaticLockAnalysisResult['inversions'] = [];
    const seenPairs = new Set<string>();
    for (let i = 0; i < edges.length; i++) {
      const e1 = edges[i];
      for (let j = i + 1; j < edges.length; j++) {
        const e2 = edges[j];
        if (e1.enclosingType !== e2.enclosingType) continue;
        if (e1.outerKey === e2.innerKey && e1.innerKey === e2.outerKey) {
          const pairKey = [e1.outerKey, e1.innerKey].sort().join('<>') + '@' + e1.enclosingType;
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            inversions.push({
              firstOrder: [e1.outerLabel, e1.innerLabel],
              secondOrder: [e2.outerLabel, e2.innerLabel],
              firstRange: e1.innerRange,
              secondRange: e2.innerRange,
              enclosingType: e1.enclosingType,
            });
          }

          e1.innerSite.warnings.push({
            code: 'lock-order-inversion',
            severity: 'error',
            message: `Potential deadlock: acquires \`${e1.outerLabel}\` → \`${e1.innerLabel}\`, inconsistent with \`${e2.outerLabel}\` → \`${e2.innerLabel}\` at line ${e2.innerRange.start.line + 1}.`,
            relatedRange: e2.innerRange,
            relatedMessage: `Opposite lock order (${e2.outerLabel} → ${e2.innerLabel})`,
          });

          e2.innerSite.warnings.push({
            code: 'lock-order-inversion',
            severity: 'error',
            message: `Potential deadlock: acquires \`${e2.outerLabel}\` → \`${e2.innerLabel}\`, inconsistent with \`${e1.outerLabel}\` → \`${e1.innerLabel}\` at line ${e1.innerRange.start.line + 1}.`,
            relatedRange: e1.innerRange,
            relatedMessage: `Opposite lock order (${e1.outerLabel} → ${e1.innerLabel})`,
          });
        }
      }
    }

    const allSites: StaticLockSite[] = [
      ...this.directSites,
      ...resolvedByPendingIdx.values(),
      ...jucSites,
    ].sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);

    return {
      uri: this.uri,
      packageName: this.packageName,
      sites: allSites,
      inversions,
    };
  }
}

export function analyzeJavaLocks(uri: string, source: string): StaticLockAnalysisResult {
  const parser = new JavaLockParser(uri, source);
  return parser.analyze();
}

function classNamesMatch(siteType: string, runtimeClass: string): boolean {
  if (!siteType || !runtimeClass) return false;
  const normSite = siteType.replace(/\$/g, '.');
  const normRt = runtimeClass.replace(/\$/g, '.');
  if (normSite === normRt) return true;
  const siteSimple = normSite.includes('.') ? normSite.slice(normSite.lastIndexOf('.') + 1) : normSite;
  const rtSimple = normRt.includes('.') ? normRt.slice(normRt.lastIndexOf('.') + 1) : normRt;
  return siteSimple === rtSimple;
}

/**
 * Correlates static compile-time lock sites with observed runtime monitor records
 * WITHOUT ever mutating or conflating the two representations.
 * Gracefully handles stale/mismatched line numbers by matching enclosing ranges
 * and flagging `isStaleLineMatch: true`.
 */
export function correlateLocks(
  staticSites: StaticLockSite[],
  runtimeObservations: RuntimeLockObservation[]
): CorrelatedLockEntry[] {
  const matchedRuntimeIndices = new Set<number>();
  const entries: CorrelatedLockEntry[] = [];

  for (const site of staticSites) {
    const matched: RuntimeLockObservation[] = [];
    let stale = false;

    const headerLine1 = site.range.start.line + 1;
    const bodyStart1 = (site.bodyRange?.start.line ?? site.range.start.line) + 1;
    const bodyEnd1 = (site.bodyRange?.end.line ?? site.range.end.line) + 1;

    for (let i = 0; i < runtimeObservations.length; i++) {
      const obs = runtimeObservations[i];
      if (!classNamesMatch(site.enclosingType, obs.className)) continue;

      if (obs.lineNumber === headerLine1 || (obs.lineNumber >= bodyStart1 && obs.lineNumber <= bodyEnd1)) {
        matched.push(obs);
        matchedRuntimeIndices.add(i);
      } else if (
        obs.methodName &&
        site.enclosingMethod &&
        obs.methodName === site.enclosingMethod &&
        obs.lineNumber > 0
      ) {
        // Same class + same method, shifted line number -> stale match
        matched.push(obs);
        matchedRuntimeIndices.add(i);
        stale = true;
      }
    }

    entries.push({
      staticSite: site,
      runtimeObservations: matched,
      isStaleLineMatch: stale,
    });
  }

  // Retain unmatched runtime observations for this file's classes so stale dumps still surface!
  for (let i = 0; i < runtimeObservations.length; i++) {
    if (matchedRuntimeIndices.has(i)) continue;
    const obs = runtimeObservations[i];
    if (staticSites.some((s) => classNamesMatch(s.enclosingType, obs.className))) {
      entries.push({
        staticSite: undefined,
        runtimeObservations: [obs],
        isStaleLineMatch: true,
      });
    }
  }

  return entries;
}
