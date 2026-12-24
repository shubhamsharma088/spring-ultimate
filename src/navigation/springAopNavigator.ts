import * as vscode from 'vscode';
import * as fs from 'fs';
import { SpringIndex } from '../index/springIndex';
import { extractPointcutMethodsFromContent, PointcutMethodDef } from './springCodeHelpers';

export interface AopAdviceDef {
  adviceKind: 'Before' | 'After' | 'Around' | 'AfterReturning' | 'AfterThrowing';
  expression: string;
  aspectClass: string;
  packageName: string;
  methodName: string;
  uri: vscode.Uri;
  line: number;
  col: number;
}

export interface AdvisableMethodDef {
  className: string;
  packageName: string;
  fqn: string;
  beanName: string;
  methodName: string;
  classAnnotations: string[];
  methodAnnotations: string[];
  uri: vscode.Uri;
  line: number;
  col: number;
}

export interface AopLinkIndex {
  advices: AopAdviceDef[];
  adviceToTargets: Map<string, AdvisableMethodDef[]>;
  targetToAdvices: Map<string, AopAdviceDef[]>;
}

const ADVICE_ANN_START_RE = /@(Before|After|Around|AfterReturning|AfterThrowing)\s*\(/;
const SKIP_METHOD_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'synchronized',
  'return',
  'new',
  'throw',
]);

function extractBalancedArgsFromLine(line: string, openParenIdx: number): string | undefined {
  let depth = 0;
  let inStr = false;
  let buf = '';
  for (let i = openParenIdx; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inStr = !inStr;
      if (depth > 0) buf += ch;
      continue;
    }
    if (!inStr) {
      if (ch === '(') {
        if (depth > 0) buf += ch;
        depth++;
        continue;
      }
      if (ch === ')') {
        depth--;
        if (depth === 0) return buf;
        buf += ch;
        continue;
      }
    }
    if (depth > 0) buf += ch;
  }
  return undefined;
}

function extractAdviceExpression(args: string): string | undefined {
  const named = args.match(/\b(?:pointcut|value)\s*=\s*"([^"]*)"/);
  if (named) return named[1];
  const pos = args.match(/"([^"]*)"/);
  return pos?.[1];
}

export function extractAopAdvicesFromContent(uri: vscode.Uri, content: string): AopAdviceDef[] {
  if (!/@(?:Before|After|Around|AfterReturning|AfterThrowing)\b/.test(content)) {
    return [];
  }
  const lines = content.split(/\r?\n/);
  const pkgMatch = content.match(/^\s*package\s+([\w.]+)/m);
  const packageName = pkgMatch?.[1] ?? '';
  let currentClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Aspect';
  const advices: AopAdviceDef[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    const clsM = trimmed.match(/\b(?:class|object)\s+([A-Za-z_]\w*)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
    }

    const advM = ADVICE_ANN_START_RE.exec(trimmed);
    if (!advM) continue;
    const adviceKind = advM[1] as AopAdviceDef['adviceKind'];
    const rawArgs = extractBalancedArgsFromLine(trimmed, advM.index + advM[0].length - 1);
    if (!rawArgs) continue;
    const expression = extractAdviceExpression(rawArgs);
    if (!expression) continue;

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 4); j++) {
      const rawNext = lines[j];
      const nextTrimmed = rawNext.replace(/\/\/.*$/, '').trim();
      if (!nextTrimmed || nextTrimmed.startsWith('@')) continue;
      const mM =
        nextTrimmed.match(/\bfun\s+([A-Za-z_]\w*)\s*\(/) ??
        nextTrimmed.match(/\b([A-Za-z_]\w*)\s*\(/);
      if (mM && !SKIP_METHOD_KEYWORDS.has(mM[1])) {
        advices.push({
          adviceKind,
          expression,
          aspectClass: currentClass,
          packageName,
          methodName: mM[1],
          uri,
          line: i,
          col: Math.max(0, rawNext.indexOf(mM[1])),
        });
      }
      break;
    }
  }
  return advices;
}

export function extractAdvisableMethodsFromContent(uri: vscode.Uri, content: string): AdvisableMethodDef[] {
  if (/[/\\]src[/\\]test[/\\]/i.test(uri.fsPath)) return [];
  if (/@Aspect\b/.test(content)) return [];

  const lines = content.split(/\r?\n/);
  const pkgMatch = content.match(/^\s*package\s+([\w.]+)/m);
  const packageName = pkgMatch?.[1] ?? '';
  let currentClass = '';
  let classAnnotations: string[] = [];
  let pendingAnns: string[] = [];
  let braceDepth = 0;
  const methods: AdvisableMethodDef[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const code = raw.replace(/\/\/.*$/, '');
    const trimmed = code.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('@')) {
      const annMatches = [...trimmed.matchAll(/@(?:[\w.]+\.)?([A-Za-z_]\w*)/g)];
      for (const am of annMatches) pendingAnns.push(am[1]);
    }

    if (braceDepth === 0) {
      const clsM = trimmed.match(/\b(?:class|interface|object)\s+([A-Za-z_]\w*)/);
      if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
        currentClass = clsM[1];
        classAnnotations = [...pendingAnns];
        pendingAnns = [];
      }
    } else if (braceDepth === 1 && currentClass && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const ktM = trimmed.match(
        /^(?:(?:public|internal|protected)\s+)?(?:override\s+)?(?:suspend\s+)?fun\s+([A-Za-z_]\w*)\s*\(/
      );
      const javaM = !/\b(?:private|static)\b/.test(trimmed.split('(')[0])
        ? trimmed.match(
            /^(?:(?:public|protected)\s+)?(?:(?:final|synchronized|default)\s+)*(?:<[^>]+>\s+)?[A-Za-z_][\w.<>,\[\]?\s]*?\s+([A-Za-z_]\w*)\s*\(/
          )
        : null;
      const methodName = ktM?.[1] ?? javaM?.[1];
      if (methodName && methodName !== currentClass && !SKIP_METHOD_KEYWORDS.has(methodName)) {
        const fqn = packageName ? `${packageName}.${currentClass}` : currentClass;
        const beanName = currentClass[0].toLowerCase() + currentClass.slice(1);
        methods.push({
          className: currentClass,
          packageName,
          fqn,
          beanName,
          methodName,
          classAnnotations,
          methodAnnotations: [...pendingAnns],
          uri,
          line: i,
          col: Math.max(0, raw.indexOf(methodName)),
        });
      }
      pendingAnns = [];
    }

    for (const ch of code) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (braceDepth === 0) {
          currentClass = '';
          classAnnotations = [];
          pendingAnns = [];
        }
      }
    }
  }
  return methods;
}

function globToRegex(pattern: string): RegExp {
  // Handle AspectJ `..` (zero or more packages) and `*` (single segment wildcard)
  const escaped = pattern
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\\\.\\\./g, '(?:\\..*|\\.)')
    .replace(/\*/g, '[^.]*');
  return new RegExp(`^${escaped}$`);
}

function simpleName(fqnOrSimple: string): string {
  const s = fqnOrSimple.trim();
  const idx = s.lastIndexOf('.');
  return idx >= 0 ? s.slice(idx + 1) : s;
}

/**
 * Expands named `@Pointcut` references inside an AOP expression (up to depth 3).
 */
function expandPointcutRefs(
  expr: string,
  adviceClass: string,
  pointcuts: PointcutMethodDef[],
  depth = 0
): string {
  if (depth > 3) return expr;
  const DESIGNATORS = new Set([
    'execution',
    'within',
    'this',
    'target',
    'args',
    '@target',
    '@args',
    '@within',
    '@annotation',
    'bean',
  ]);
  return expr.replace(/([A-Za-z_][\w.]*)\s*\(\s*\)/g, (full, token: string) => {
    const dot = token.lastIndexOf('.');
    const methodName = dot >= 0 ? token.slice(dot + 1) : token;
    if (DESIGNATORS.has(methodName)) return full;
    const qual = dot >= 0 ? token.slice(0, dot) : undefined;
    const pc = pointcuts.find((p) => {
      if (p.methodName !== methodName) return false;
      if (qual) return p.fqn === qual || p.className === qual || p.fqn.endsWith(`.${qual}`);
      return p.className === adviceClass;
    }) ?? pointcuts.find((p) => p.methodName === methodName);
    if (!pc) return full;
    return `(${expandPointcutRefs(pc.expression, pc.className, pointcuts, depth + 1)})`;
  });
}

function evalSingleDesignator(clause: string, method: AdvisableMethodDef): boolean | undefined {
  const trimmed = clause.trim();

  // 1. @annotation(com.acme.Audited)
  const annM = trimmed.match(/^@annotation\s*\(\s*([^)]+)\s*\)$/);
  if (annM) {
    const targetAnn = simpleName(annM[1]);
    return method.methodAnnotations.some((a) => a === targetAnn);
  }

  // 2. @within(com.acme.Tracked)
  const withinAnnM = trimmed.match(/^@within\s*\(\s*([^)]+)\s*\)$/);
  if (withinAnnM) {
    const targetAnn = simpleName(withinAnnM[1]);
    return method.classAnnotations.some((a) => a === targetAnn);
  }

  // 3. within(com.acme.service..*)
  const withinM = trimmed.match(/^within\s*\(\s*([^)]+)\s*\)$/);
  if (withinM) {
    const pat = withinM[1].trim().replace(/\+$/, '');
    const re = globToRegex(pat);
    return re.test(method.fqn) || re.test(method.className);
  }

  // 4. bean(orderService) / bean(*Service)
  const beanM = trimmed.match(/^bean\s*\(\s*([^)]+)\s*\)$/);
  if (beanM) {
    const re = globToRegex(beanM[1].trim());
    return re.test(method.beanName) || re.test(method.className);
  }

  // 5. execution([modifiers] ReturnType [pkg.Class.]methodName(args))
  const execM = trimmed.match(/^execution\s*\((.+)\)$/);
  if (execM) {
    const inner = execM[1].trim();
    const parenIdx = inner.indexOf('(');
    if (parenIdx < 0) return false;
    const beforeArgs = inner.slice(0, parenIdx).trim();
    const tokens = beforeArgs.split(/\s+/).filter(Boolean);
    const sigTarget = tokens[tokens.length - 1]; // e.g., com.acme.service..*.* or com.acme.OrderService.create*
    if (!sigTarget) return false;

    const lastDot = sigTarget.lastIndexOf('.');
    if (lastDot < 0) {
      // Method-only wildcard like execution(* create*(..))
      return globToRegex(sigTarget).test(method.methodName);
    }
    const classPat = sigTarget.slice(0, lastDot);
    const methPat = sigTarget.slice(lastDot + 1);
    const methRe = globToRegex(methPat);
    if (!methRe.test(method.methodName)) return false;

    // Normalize `com.acme..*` vs `com.acme.service.OrderService`
    const normalizedClassPat = classPat.endsWith('..*') ? classPat.slice(0, -1) + '*' : classPat;
    const clsRe = globToRegex(normalizedClassPat);
    return clsRe.test(method.fqn) || clsRe.test(method.className);
  }

  return undefined;
}

/**
 * Statically evaluates a Spring AOP pointcut expression against an advisable method.
 */
export function matchPointcutAgainstMethod(
  rawExpression: string,
  adviceClass: string,
  pointcuts: PointcutMethodDef[],
  method: AdvisableMethodDef
): boolean {
  const expanded = expandPointcutRefs(rawExpression, adviceClass, pointcuts).trim();
  if (!expanded) return false;

  // Evaluate `||` branches (OR) and `&&` clauses (AND) with optional `!` negation
  const orBranches = expanded.split(/\s*\|\|\s*/);
  for (const branch of orBranches) {
    const andClauses = branch.split(/\s*&&\s*/);
    let branchMatched = true;
    let evaluatedAny = false;

    for (let clause of andClauses) {
      clause = clause.trim();
      while (clause.startsWith('(') && clause.endsWith(')')) {
        clause = clause.slice(1, -1).trim();
      }
      const negated = clause.startsWith('!');
      if (negated) {
        clause = clause.slice(1).trim();
        while (clause.startsWith('(') && clause.endsWith(')')) {
          clause = clause.slice(1, -1).trim();
        }
      }
      const res = evalSingleDesignator(clause, method);
      if (res === undefined) continue;
      evaluatedAny = true;
      const effective = negated ? !res : res;
      if (!effective) {
        branchMatched = false;
        break;
      }
    }

    if (evaluatedAny && branchMatched) return true;
  }

  return false;
}

export function adviceKey(a: AopAdviceDef): string {
  return `${a.uri.toString()}:${a.line}:${a.methodName}`;
}

export function targetKey(m: AdvisableMethodDef): string {
  return `${m.uri.toString()}:${m.line}:${m.methodName}`;
}

export function computeAopLinks(
  files: Array<{ uri: vscode.Uri; content: string }>
): AopLinkIndex {
  const advices: AopAdviceDef[] = [];
  const pointcuts: PointcutMethodDef[] = [];
  const methods: AdvisableMethodDef[] = [];

  for (const f of files) {
    advices.push(...extractAopAdvicesFromContent(f.uri, f.content));
    pointcuts.push(...extractPointcutMethodsFromContent(f.uri, f.content));
    methods.push(...extractAdvisableMethodsFromContent(f.uri, f.content));
  }

  const adviceToTargets = new Map<string, AdvisableMethodDef[]>();
  const targetToAdvices = new Map<string, AopAdviceDef[]>();

  if (advices.length === 0) {
    return { advices, adviceToTargets, targetToAdvices };
  }

  for (const adv of advices) {
    const aKey = adviceKey(adv);
    const matchedTargets: AdvisableMethodDef[] = [];
    for (const m of methods) {
      if (matchPointcutAgainstMethod(adv.expression, adv.aspectClass, pointcuts, m)) {
        matchedTargets.push(m);
        const tKey = targetKey(m);
        const list = targetToAdvices.get(tKey) ?? [];
        list.push(adv);
        targetToAdvices.set(tKey, list);
      }
    }
    adviceToTargets.set(aKey, matchedTargets);
  }

  return { advices, adviceToTargets, targetToAdvices };
}

/**
 * Bi-directional Spring AOP CodeLens provider:
 * - On `@Before`/`@Around`/`@After` advice methods: shows `Advises N method(s)` with click-to-jump / QuickPick.
 * - On advised target methods: shows `Advised by M aspect(s)` with click-to-jump / QuickPick.
 */
export class SpringAopCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
  private readonly disposables: vscode.Disposable[] = [this._onDidChangeCodeLenses];
  private cachedLinks: AopLinkIndex | undefined;

  constructor(private readonly index: SpringIndex) {
    this.disposables.push(
      index.onDidChange(() => {
        this.cachedLinks = undefined;
        this._onDidChangeCodeLenses.fire();
      })
    );
  }

  private getLinks(): AopLinkIndex {
    if (this.cachedLinks) return this.cachedLinks;
    const files: Array<{ uri: vscode.Uri; content: string }> = [];
    for (const jf of this.index.getAllJavaFiles()) {
      try {
        files.push({ uri: jf.uri, content: fs.readFileSync(jf.uri.fsPath, 'utf8') });
      } catch {
        // ignore unreadable
      }
    }
    this.cachedLinks = computeAopLinks(files);
    return this.cachedLinks;
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('showBeanCodeLens', true);
    if (!enabled) return [];

    const links = this.getLinks();
    if (links.advices.length === 0) return [];

    const docUriStr = document.uri.toString();
    const lenses: vscode.CodeLens[] = [];

    // 1. Advice -> Advised Targets
    for (const adv of links.advices) {
      if (adv.uri.toString() !== docUriStr) continue;
      const targets = links.adviceToTargets.get(adviceKey(adv)) ?? [];
      if (targets.length === 0) continue;
      const range = new vscode.Range(adv.line, 0, adv.line, 0);
      if (targets.length === 1) {
        const t = targets[0];
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(symbol-event) Advises ${t.className}.${t.methodName}()`,
            tooltip: `Jump to advised method ${t.fqn}.${t.methodName}()`,
            command: 'springUltimate.jumpToLocation',
            arguments: [t.uri, t.line, t.col],
          })
        );
      } else {
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(symbol-event) Advises ${targets.length} methods`,
            tooltip: `Navigate to methods advised by @${adv.adviceKind} ${adv.aspectClass}.${adv.methodName}()`,
            command: 'springUltimate.pickAopTargets',
            arguments: [adv, targets],
          })
        );
      }
    }

    // 2. Target Method -> Advising Aspects
    for (const [tKey, advList] of links.targetToAdvices.entries()) {
      if (!tKey.startsWith(`${docUriStr}:`)) continue;
      const lineStr = tKey.slice(docUriStr.length + 1).split(':')[0];
      const lineNum = Number(lineStr);
      if (Number.isNaN(lineNum)) continue;
      const range = new vscode.Range(lineNum, 0, lineNum, 0);
      if (advList.length === 1) {
        const a = advList[0];
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(layers) Advised by @${a.adviceKind} ${a.aspectClass}.${a.methodName}()`,
            tooltip: `Jump to AOP advice in ${a.aspectClass} (line ${a.line + 1})`,
            command: 'springUltimate.jumpToLocation',
            arguments: [a.uri, a.line, a.col],
          })
        );
      } else {
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(layers) Advised by ${advList.length} aspects`,
            tooltip: advList.map((a) => `@${a.adviceKind} ${a.aspectClass}.${a.methodName}()`).join(', '),
            command: 'springUltimate.pickAopAdvices',
            arguments: [advList],
          })
        );
      }
    }

    return lenses;
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
