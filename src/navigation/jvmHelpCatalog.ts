import jvmHelpCatalogData from './data/jvmHelpCatalog.json';
export type HelpTopicCategory =
  | 'jvmFlag'
  | 'javaKeyword'
  | 'kotlinKeyword'
  | 'threadState'
  | 'jvmMemory'
  | 'javaGenerics'
  | 'javaApi'
  | 'jpaHibernate'
  | 'springInternals';

export interface HelpTopicEntry {
  id: string;
  category: HelpTopicCategory;
  token: string;
  title: string;
  summary: string;
  tip?: string;
  pitfall?: string;
  example?: string;
}

export const HELP_CATEGORY_LABELS: Record<HelpTopicCategory, string> = {
  jvmFlag: 'JVM Flags',
  javaKeyword: 'Java Keywords',
  kotlinKeyword: 'Kotlin Keywords',
  threadState: 'JVM Thread States',
  jvmMemory: 'JVM Memory Areas',
  javaGenerics: 'Java Generics',
  javaApi: 'Java Concurrency & Core APIs',
  jpaHibernate: 'JPA & Hibernate Internals',
  springInternals: 'Spring Internals',
};

interface RawJvmHelpCatalogData {
  JVM_FLAGS: Array<Omit<HelpTopicEntry, 'id' | 'category'> & { aliases?: string[] }>;
  JAVA_KEYWORDS: Array<Omit<HelpTopicEntry, 'id' | 'category'>>;
  KOTLIN_KEYWORDS: Array<Omit<HelpTopicEntry, 'id' | 'category'>>;
  THREAD_STATES: Array<Omit<HelpTopicEntry, 'id' | 'category'>>;
  JVM_MEMORY_AREAS: Array<Omit<HelpTopicEntry, 'id' | 'category'>>;
}

const {
  JVM_FLAGS,
  JAVA_KEYWORDS,
  KOTLIN_KEYWORDS,
  THREAD_STATES,
  JVM_MEMORY_AREAS,
} = jvmHelpCatalogData as RawJvmHelpCatalogData;

export const ALL_HELP_TOPICS: HelpTopicEntry[] = [
  ...JVM_FLAGS.map((f) => ({
    id: `jvmFlag:${f.token}`,
    category: 'jvmFlag' as const,
    token: f.token,
    title: f.title,
    summary: f.summary,
    tip: f.tip,
    pitfall: f.pitfall,
    example: f.example,
  })),
  ...JAVA_KEYWORDS.map((k) => ({
    id: `javaKeyword:${k.token}`,
    category: 'javaKeyword' as const,
    token: k.token,
    title: k.title,
    summary: k.summary,
    tip: k.tip,
    pitfall: k.pitfall,
    example: k.example,
  })),
  ...KOTLIN_KEYWORDS.map((k) => ({
    id: `kotlinKeyword:${k.token}`,
    category: 'kotlinKeyword' as const,
    token: k.token,
    title: k.title,
    summary: k.summary,
    tip: k.tip,
    pitfall: k.pitfall,
    example: k.example,
  })),
  ...THREAD_STATES.map((s) => ({
    id: `threadState:${s.token}`,
    category: 'threadState' as const,
    token: s.token,
    title: s.title,
    summary: s.summary,
    tip: s.tip,
    pitfall: s.pitfall,
    example: s.example,
  })),
  ...JVM_MEMORY_AREAS.map((m) => ({
    id: `jvmMemory:${m.token}`,
    category: 'jvmMemory' as const,
    token: m.token,
    title: m.title,
    summary: m.summary,
    tip: m.tip,
    pitfall: m.pitfall,
    example: m.example,
  })),
];

const JVM_FLAG_LOOKUP = new Map<string, HelpTopicEntry>();
for (const raw of JVM_FLAGS) {
  const entry = ALL_HELP_TOPICS.find((t) => t.id === `jvmFlag:${raw.token}`)!;
  JVM_FLAG_LOOKUP.set(raw.token.toLowerCase(), entry);
  for (const alias of raw.aliases ?? []) {
    JVM_FLAG_LOOKUP.set(alias.toLowerCase(), entry);
  }
}

const JAVA_KW_LOOKUP = new Map<string, HelpTopicEntry>(
  ALL_HELP_TOPICS.filter((t) => t.category === 'javaKeyword').map((t) => [t.token, t])
);

const KOTLIN_KW_LOOKUP = new Map<string, HelpTopicEntry>(
  ALL_HELP_TOPICS.filter((t) => t.category === 'kotlinKeyword').map((t) => [t.token, t])
);

const THREAD_STATE_LOOKUP = new Map<string, HelpTopicEntry>(
  ALL_HELP_TOPICS.filter((t) => t.category === 'threadState').map((t) => [t.token.toUpperCase(), t])
);

export function getHelpTopicById(id: string): HelpTopicEntry | undefined {
  return ALL_HELP_TOPICS.find((t) => t.id === id);
}

export function lookupThreadStateHelp(state: string): HelpTopicEntry | undefined {
  return THREAD_STATE_LOOKUP.get(state.trim().toUpperCase());
}

/**
 * Returns a serializable lookup map of JVM Thread.State names -> HelpTopicEntry for the webview.
 */
export function buildWebviewThreadStateHelpMap(): Record<string, HelpTopicEntry> {
  const out: Record<string, HelpTopicEntry> = {};
  for (const [k, v] of THREAD_STATE_LOOKUP.entries()) {
    out[k] = v;
  }
  return out;
}

export function buildWebviewJvmMemoryHelpMap(): Record<string, HelpTopicEntry> {
  const out: Record<string, HelpTopicEntry> = {};
  for (const t of ALL_HELP_TOPICS) {
    if (t.category === 'jvmMemory') out[t.token] = t;
  }
  return out;
}

/**
 * Looks up educational help for any JVM flag syntax:
 * `-Xmx512m`, `-XX:+UseG1GC`, `-XX:-UseCompressedOops`, `-XX:MaxRAMPercentage=75.0`, `-Djdk.tracePinnedThreads=short`, or bare `MaxHeapSize`.
 */
export function lookupJvmFlagHelp(rawFlag: string): HelpTopicEntry | undefined {
  const cleaned = rawFlag.trim();
  if (!cleaned) return undefined;

  // -Xmx512m / -Xms256m / -Xss512k
  const xmM = cleaned.match(/^-?(Xm[xs]|Xss)(?:[0-9]+[kKmMgG]?)?$/);
  if (xmM) {
    return JVM_FLAG_LOOKUP.get(xmM[1].toLowerCase());
  }

  // -XX:+Flag / -XX:-Flag / -XX:Flag=value
  const xxM = cleaned.match(/^(?:-XX:)?[+-]?([A-Za-z0-9_]+)(?:=.*)?$/);
  if (xxM) {
    const found = JVM_FLAG_LOOKUP.get(xxM[1].toLowerCase());
    if (found) return found;
  }

  // -Djdk.tracePinnedThreads=...
  if (/jdk\.tracePinnedThreads/i.test(cleaned)) {
    return JVM_FLAG_LOOKUP.get('tracepinnedthreads');
  }

  return undefined;
}

/**
 * Returns a serializable lookup map of normalized JVM flag keys -> HelpTopicEntry for the JVM webview panel.
 */
export function buildWebviewJvmFlagHelpMap(): Record<string, HelpTopicEntry> {
  const out: Record<string, HelpTopicEntry> = {};
  for (const [k, v] of JVM_FLAG_LOOKUP.entries()) {
    out[k] = v;
  }
  return out;
}

function isInsideSingleLineCommentOrString(line: string, col: number): boolean {
  // Leading Javadoc / block-comment continuation line (e.g. ` * Returns the final value`)
  if (/^\s*\*(?:\s|$|\/)/.test(line)) {
    return true;
  }
  let inDouble = false;
  let inSingle = false;
  let inBlock = false;
  const limit = Math.min(col, line.length);
  for (let i = 0; i < limit; i++) {
    const ch = line[i];
    if (inBlock) {
      if (ch === '*' && line[i + 1] === '/') {
        inBlock = false;
        i++;
      }
      continue;
    }
    if (ch === '\\' && (inDouble || inSingle)) {
      i++;
      continue;
    }
    if (!inDouble && !inSingle) {
      if (ch === '/' && line[i + 1] === '/') return true;
      if (ch === '/' && line[i + 1] === '*') {
        inBlock = true;
        i++;
        continue;
      }
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
  }
  return inDouble || inSingle || inBlock;
}

export function isPositionInsideCommentOrString(
  lines: string[],
  targetLine: number,
  targetCol: number
): boolean {
  return isInsideDocumentCommentOrString(lines, targetLine, targetCol);
}

function isInsideDocumentCommentOrString(
  lines: string[],
  targetLine: number,
  targetCol: number
): boolean {
  let inBlockComment = false;
  let inTextBlock = false;

  for (let lineIdx = 0; lineIdx <= targetLine && lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const limit = lineIdx === targetLine ? Math.min(targetCol, line.length) : line.length;
    let inDouble = false;
    let inSingle = false;

    for (let i = 0; i < limit; i++) {
      const ch = line[i];

      if (inBlockComment) {
        if (ch === '*' && line[i + 1] === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }

      if (inTextBlock) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '"' && line[i + 1] === '"' && line[i + 2] === '"') {
          inTextBlock = false;
          i += 2;
        }
        continue;
      }

      if (inDouble || inSingle) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (inDouble && ch === '"') inDouble = false;
        else if (inSingle && ch === "'") inSingle = false;
        continue;
      }

      if (ch === '/' && line[i + 1] === '/') {
        if (lineIdx === targetLine) return true;
        break;
      }
      if (ch === '/' && line[i + 1] === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === '"' && line[i + 1] === '"' && line[i + 2] === '"') {
        inTextBlock = true;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      }
    }

    if (lineIdx === targetLine) {
      return inBlockComment || inTextBlock || inDouble || inSingle;
    }
  }

  return false;
}

function extractBalancedParenExpr(source: string, openParenIdx: number): string | undefined {
  if (source[openParenIdx] !== '(') return undefined;
  let depth = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = openParenIdx; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\' && (inDouble || inSingle)) {
      i++;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (inDouble || inSingle) continue;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return source
          .slice(openParenIdx + 1, i)
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
  }
  return undefined;
}

export interface HelpMatchContext {
  documentLines?: string[];
  lineIndex?: number;
}

function getSurroundingLinesText(
  lineText: string,
  endCol: number,
  context?: HelpMatchContext
): { before: string; after: string } {
  const beforeOnLine = lineText.slice(0, endCol);
  const afterOnLine = lineText.slice(endCol);
  if (!context?.documentLines || context.lineIndex === undefined) {
    return { before: beforeOnLine, after: afterOnLine };
  }
  const prevLine = context.lineIndex > 0 ? context.documentLines[context.lineIndex - 1] : '';
  const nextLine =
    context.lineIndex + 1 < context.documentLines.length
      ? context.documentLines[context.lineIndex + 1]
      : '';
  return {
    before: `${prevLine}\n${beforeOnLine}`,
    after: `${afterOnLine}\n${nextLine}`,
  };
}

function isJavaContextualKeywordValid(
  word: string,
  lineText: string,
  start: number,
  end: number,
  context?: HelpMatchContext
): boolean {
  const before = lineText.slice(0, start);
  const after = lineText.slice(end);
  const afterTrimmed = after.trimStart();

  if (word === 'when') {
    const prevLine =
      context?.documentLines && context.lineIndex && context.lineIndex > 0
        ? context.documentLines[context.lineIndex - 1]
        : '';
    return /\bcase\b/.test(before) || /\bcase\b/.test(prevLine);
  }
  if (word === 'permits') {
    const prevLine =
      context?.documentLines && context.lineIndex && context.lineIndex > 0
        ? context.documentLines[context.lineIndex - 1]
        : '';
    return /\b(?:class|interface|sealed|extends|implements)\b/.test(`${prevLine} ${before}`);
  }
  if (word === 'record') {
    // Must declare a record type: `record Name(...)` or `record Name<T>(...)`
    return /^[A-Za-z_$][A-Za-z0-9_$]*\s*(?:<|\()/.test(afterTrimmed);
  }
  if (word === 'var') {
    // Must declare a local variable: `var name` (not `var =`, `var)`, `var;`, `var.`)
    return /^[A-Za-z_$][A-Za-z0-9_$]*\b/.test(afterTrimmed);
  }
  if (word === 'yield') {
    // Exclude method call `yield()` or assignment `yield =`
    return !/^(?:\(|=|;|,|\)|\.)/.test(afterTrimmed) && afterTrimmed.length > 0;
  }
  return true;
}

function resolveJavaKeywordContext(
  base: HelpTopicEntry,
  lineText: string,
  start: number,
  end: number,
  context?: HelpMatchContext
): HelpTopicEntry {
  const beforeOnLine = lineText.slice(0, start);
  const afterOnLine = lineText.slice(end);
  const afterTrimmed = afterOnLine.trimStart();

  if (base.token === 'synchronized') {
    const { after } = getSurroundingLinesText(lineText, end, context);
    const afterFullTrimmed = after.trimStart();
    if (afterFullTrimmed.startsWith('(')) {
      const expr = extractBalancedParenExpr(afterFullTrimmed, 0);
      if (expr) {
        if (expr === 'this' || /^[A-Za-z_$][A-Za-z0-9_$]*\.this$/.test(expr)) {
          return {
            ...base,
            title: `synchronized (${expr}) — Instance Monitor Lock`,
            summary: `Acquires the monitor lock on \`${expr}\` (the current object instance) for this block, providing mutual exclusion and happens-before memory visibility.`,
            tip: 'Prefer a `private final Object lock = new Object();` field over locking on `this` so external callers holding a reference to this instance cannot accidentally contend on the same monitor.',
            pitfall: 'On JDK 21–23 Virtual Threads, blocking I/O inside `synchronized` pins the carrier OS thread (fixed in JDK 24 via JEP 491). Prefer `ReentrantLock` around blocking I/O on JDK 21–23.',
          };
        }
        if (/\.class$/.test(expr)) {
          return {
            ...base,
            title: `synchronized (${expr}) — Class-Level Monitor Lock`,
            summary: `Acquires the class-level monitor lock on \`${expr}\`, shared across all instances in the same ClassLoader.`,
            tip: 'Use a `private static final Object LOCK = new Object();` field for class-wide locking without exposing the public `Class` monitor to unrelated code.',
            pitfall: 'Serializes all instances globally and pins JDK 21–23 Virtual Thread carriers on blocking I/O (fixed in JDK 24 via JEP 491).',
          };
        }
        return {
          ...base,
          title: `synchronized (${expr}) — Object Monitor Lock`,
          summary: `Acquires the monitor lock on the lock object \`${expr}\` (NOT on \`this\` or the enclosing class), providing mutual exclusion and happens-before memory visibility across threads sharing that object.`,
          tip: `Keep \`${expr}\` declared \`private final\` and never reassign it — reassigning a lock field breaks mutual exclusion. Never lock on \`String\` literals, boxed primitives (\`Integer\`), or value-based classes.`,
          pitfall: 'On JDK 21–23 Virtual Threads, blocking I/O inside `synchronized` pins the carrier OS thread (fixed in JDK 24 via JEP 491). Prefer `ReentrantLock` around blocking I/O on JDK 21–23.',
        };
      }
    }

    // Method modifier form: check whether `static` is part of the same method header
    const prevLine =
      context?.documentLines && context.lineIndex && context.lineIndex > 0
        ? context.documentLines[context.lineIndex - 1]
        : '';
    const prevModHeader = /^\s*(?:(?:public|protected|private|static|final|strictfp|native|abstract)\s+)*$/.test(
      prevLine
    )
      ? prevLine
      : '';
    const methodModsBefore = `${prevModHeader} ${beforeOnLine}`;
    const methodModsAfter = afterOnLine.split(/[({;=]/)[0] ?? '';
    const isStaticMethod = /\bstatic\b/.test(methodModsBefore) || /^\s*(?:(?:public|protected|private|final|strictfp|native)\s+)*static\b/.test(methodModsAfter);

    if (isStaticMethod) {
      return {
        ...base,
        title: 'static synchronized — Class-Level Monitor Lock',
        summary: 'Acquires the class-level monitor lock on the enclosing `Class` object for the entire method body, serializing calls across all instances in the ClassLoader.',
        tip: 'To narrow lock scope and avoid exposing the public `Class` monitor, use `synchronized (STATIC_LOCK)` with a `private static final Object` field.',
        pitfall: 'Contends with every other `static synchronized` method on this class, and pins JDK 21–23 Virtual Thread carriers on blocking I/O (fixed in JDK 24 via JEP 491).',
      };
    }

    return {
      ...base,
      title: 'synchronized — Instance Method Monitor Lock',
      summary: 'Acquires the monitor lock on `this` (the current object instance) for the entire method body, providing mutual exclusion and happens-before memory visibility.',
      tip: 'To narrow lock scope or prevent external callers from contending on `this`, use a `synchronized (lock)` block with a `private final Object` field.',
      pitfall: 'Contends with every other instance `synchronized` method on `this`, and pins JDK 21–23 Virtual Thread carriers on blocking I/O (fixed in JDK 24 via JEP 491).',
    };
  }

  if (base.token === 'static') {
    if (/\bimport\s+$/.test(beforeOnLine)) {
      return {
        ...base,
        title: 'import static (Static Member Import)',
        summary: 'Imports static methods, fields, or enum constants so they can be referenced directly without qualifying with the class name.',
        tip: 'Great for JUnit assertions (`assertEquals`), Mockito (`when`, `verify`), and `Collectors` — prefer explicit imports over `.*` in large files.',
        pitfall: undefined,
      };
    }
    if (afterTrimmed.startsWith('{')) {
      return {
        ...base,
        title: 'static { ... } (Static Initializer Block)',
        summary: 'Executes once when the JVM initializes the class (in declaration order with static field initializers), before any instance is created or static method runs.',
        tip: undefined,
        pitfall: 'An uncaught exception inside a static initializer throws `ExceptionInInitializerError` and permanently marks the class unusable in that ClassLoader.',
      };
    }
    if (/^(?:(?:final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\b/.test(afterTrimmed)) {
      return {
        ...base,
        title: 'static (Static Nested Type)',
        summary: 'Declares a nested class/interface/enum/record that does NOT hold an implicit reference to an enclosing outer-class instance.',
        tip: 'Prefer `static class` over non-static inner classes whenever outer instance fields are not needed — it avoids accidental outer-object memory leaks.',
        pitfall: undefined,
      };
    }
  }

  if (base.token === 'final') {
    if (/^(?:(?:sealed|non-sealed|strictfp)\s+)*(?:class|record)\b/.test(afterTrimmed)) {
      return {
        ...base,
        title: 'final class (Non-Subclassable Class)',
        summary: 'Prevents any other class from extending this class.',
        tip: 'Useful for immutable value types and security-sensitive classes.',
        pitfall: 'Avoid `final` on Spring `@Service`, `@Configuration`, or `@Transactional` classes because CGLIB proxies must subclass them at runtime.',
      };
    }
    const beforeAssign = afterOnLine.split(/[=;]/)[0] ?? '';
    if (
      !/\b(?:class|record|interface|enum)\b/.test(afterOnLine) &&
      /[A-Za-z0-9_>\]]\s+[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(beforeAssign) &&
      !beforeOnLine.includes('(')
    ) {
      return {
        ...base,
        title: 'final method (Non-Overridable Method)',
        summary: 'Prevents subclasses from overriding this method.',
        tip: undefined,
        pitfall: 'Spring AOP (`@Transactional`, `@Async`, `@Cacheable`) cannot intercept `final` methods via CGLIB proxies — the annotation will silently not run.',
      };
    }
    return {
      ...base,
      title: 'final (Single-Assignment Variable / Field)',
      summary: 'Ensures the variable, parameter, or field is assigned only once. For `final` fields, the Java Memory Model also guarantees safe publication after construction completes.',
      tip: 'In Spring beans, `private final` fields enable clean constructor DI and safe publication across threads.',
      pitfall: '`final` freezes the **reference**, not the object’s internal contents — a `final List<String>` can still be mutated unless wrapped in `List.of()` / `List.copyOf()`.',
    };
  }

  if (base.token === 'default') {
    if (/^(?::|->)/.test(afterTrimmed)) {
      return {
        ...base,
        title: 'default (Switch Fallback Branch)',
        summary: 'Fallback branch in a `switch` statement or expression executed when no `case` matches.',
        tip: 'When switching over a `sealed` hierarchy or complete `enum` in Java 21+, omitting `default` lets the compiler flag missing cases if a new subtype is added later.',
      };
    }
    if (/\)\s*$/.test(beforeOnLine)) {
      return {
        ...base,
        title: 'default (Annotation Attribute Default Value)',
        summary: 'Specifies a compile-time constant default value for an `@interface` annotation attribute so callers can omit it.',
      };
    }
    return {
      ...base,
      title: 'default (Interface Default Method)',
      summary: 'Provides a concrete method implementation directly inside an `interface` without breaking existing implementing classes.',
      pitfall: 'If a class implements two interfaces with conflicting `default` methods of the same signature, it must explicitly override the method to disambiguate.',
    };
  }

  if (base.token === 'try') {
    if (afterTrimmed.startsWith('(')) {
      return {
        ...base,
        title: 'try-with-resources (Automatic Resource Cleanup)',
        summary: 'Automatically closes every declared `AutoCloseable` resource in reverse declaration order when the block exits — even if an exception is thrown.',
        tip: 'If both the body and `close()` throw, the body exception is propagated and the close exception is attached via `getSuppressed()`.',
      };
    }
  }

  if (base.token === 'this') {
    if (afterTrimmed.startsWith('(')) {
      return {
        ...base,
        title: 'this(...) (Constructor Chaining)',
        summary: 'Delegates initialization to another overloaded constructor in the same class.',
        pitfall: undefined,
      };
    }
  }

  if (base.token === 'super') {
    if (afterTrimmed.startsWith('(')) {
      return {
        ...base,
        title: 'super(...) (Superclass Constructor Call)',
        summary: 'Invokes a constructor of the immediate superclass (the compiler inserts `super()` implicitly when omitted).',
      };
    }
    if (afterTrimmed.startsWith('.')) {
      return {
        ...base,
        title: 'super (Superclass Member Reference)',
        summary: 'Accesses an overridden method or hidden field from the immediate superclass (or `InterfaceName.super.method()` for a specific interface default method).',
      };
    }
  }

  return base;
}

/**
 * Detects a JVM flag (in any file) or a Java/Kotlin reserved keyword under `charPos` on `lineText`.
 */
export function matchHelpTopicAtPosition(
  lineText: string,
  charPos: number,
  languageId: string,
  context?: HelpMatchContext
): { topic: HelpTopicEntry; startCol: number; endCol: number } | undefined {
  if (charPos < 0 || charPos > lineText.length) return undefined;

  // 1. Check JVM flags anywhere on the line (Dockerfiles, pom.xml, gradle, compose, scripts, Java/Kotlin)
  const flagRe = /(?:-(?:XX:[+-]?[A-Za-z0-9_]+(?:=[^\s"',;)]+)?|Xm[xs][0-9]+[kKmMgG]?|Xss[0-9]+[kKmMgG]?|Djdk\.tracePinnedThreads(?:=[^\s"',;)]+)?))/g;
  let m: RegExpExecArray | null;
  while ((m = flagRe.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (charPos >= start && charPos <= end) {
      const topic = lookupJvmFlagHelp(m[0]);
      if (topic) return { topic, startCol: start, endCol: end };
    }
  }

  // 2. Check JVM Thread.State tokens (in Java/Kotlin code like Thread.State.BLOCKED AND in opened thread dump/log files)
  const stateRe = /\b(RUNNABLE|TIMED_WAITING|WAITING|BLOCKED|TERMINATED)\b/g;
  let sm: RegExpExecArray | null;
  while ((sm = stateRe.exec(lineText)) !== null) {
    const start = sm.index;
    const end = start + sm[0].length;
    if (charPos >= start && charPos <= end) {
      const topic = THREAD_STATE_LOOKUP.get(sm[1]);
      if (topic) return { topic, startCol: start, endCol: end };
    }
  }

  // 3. Check Java / Kotlin reserved keywords (only in Java/Kotlin files and outside strings/comments)
  if (languageId !== 'java' && languageId !== 'kotlin') return undefined;
  const inCommentOrString =
    context?.documentLines && context.lineIndex !== undefined
      ? isInsideDocumentCommentOrString(context.documentLines, context.lineIndex, charPos)
      : isInsideSingleLineCommentOrString(lineText, charPos);
  if (inCommentOrString) return undefined;

  // Expand identifier token (`[A-Za-z0-9_]`), then special-case Java's hyphenated `non-sealed`
  const isIdentChar = (c: string | undefined) => Boolean(c && /[A-Za-z0-9_]/.test(c));
  let start = charPos;
  let end = charPos;
  if (languageId === 'java' && lineText[charPos] === '-') {
    if (
      lineText.slice(charPos - 3, charPos) === 'non' &&
      !isIdentChar(lineText[charPos - 4]) &&
      lineText.slice(charPos + 1, charPos + 7) === 'sealed' &&
      !isIdentChar(lineText[charPos + 7])
    ) {
      start = charPos - 3;
      end = charPos + 7;
    } else {
      return undefined;
    }
  } else {
    while (start > 0 && isIdentChar(lineText[start - 1])) start--;
    while (end < lineText.length && isIdentChar(lineText[end])) end++;
    if (start === end) return undefined;

    if (languageId === 'java') {
      const baseWord = lineText.slice(start, end);
      if (
        baseWord === 'non' &&
        lineText.slice(end, end + 7) === '-sealed' &&
        !isIdentChar(lineText[end + 7])
      ) {
        end += 7;
      } else if (
        baseWord === 'sealed' &&
        start >= 4 &&
        lineText.slice(start - 4, start) === 'non-' &&
        !isIdentChar(lineText[start - 5])
      ) {
        start -= 4;
      }
    }
  }

  // Ignore annotations (@Service) and member access (.class / foo.var)
  if (start > 0 && (lineText[start - 1] === '@' || lineText[start - 1] === '.')) {
    return undefined;
  }

  const word = lineText.slice(start, end);
  const rawTopic = languageId === 'kotlin' ? KOTLIN_KW_LOOKUP.get(word) : JAVA_KW_LOOKUP.get(word);
  if (!rawTopic) return undefined;

  if (languageId === 'java') {
    if (!isJavaContextualKeywordValid(word, lineText, start, end, context)) {
      return undefined;
    }
    const topic = resolveJavaKeywordContext(rawTopic, lineText, start, end, context);
    return { topic, startCol: start, endCol: end };
  }

  return { topic: rawTopic, startCol: start, endCol: end };
}
