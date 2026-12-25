import rawApiTopicsData from './data/javaInterviewApiCatalog.json';
/**
 * High-signal Java Core, Concurrency, Collections, Virtual Threads, and JPA/Hibernate
 * API hover catalog & inline interview-trap detector.
 * Pure TypeScript (zero vscode dependency) for fast unit testing.
 */

import type { HelpMatchContext, HelpTopicCategory, HelpTopicEntry } from './jvmHelpCatalog';
import { isPositionInsideCommentOrString } from './jvmHelpCatalog';

interface RawApiTopic {
  token: string;
  category: Extract<HelpTopicCategory, 'javaApi' | 'jpaHibernate'>;
  aliases?: string[];
  title: string;
  summary: string;
  tip?: string;
  pitfall?: string;
  example?: string;
}

const RAW_API_TOPICS = rawApiTopicsData as RawApiTopic[];

export const ALL_INTERVIEW_API_TOPICS: HelpTopicEntry[] = RAW_API_TOPICS.map((r) => ({
  id: `${r.category}:${r.token}`,
  category: r.category,
  token: r.token,
  title: r.title,
  summary: r.summary,
  tip: r.tip,
  pitfall: r.pitfall,
  example: r.example,
}));

const API_LOOKUP = new Map<string, HelpTopicEntry>();
for (const raw of RAW_API_TOPICS) {
  const entry = ALL_INTERVIEW_API_TOPICS.find((t) => t.id === `${raw.category}:${raw.token}`)!;
  API_LOOKUP.set(raw.token, entry);
  for (const alias of raw.aliases ?? []) {
    API_LOOKUP.set(alias, entry);
  }
}

// Dynamic inline trap topics (still use stable IDs so users can dismiss them individually!)
export const TRAP_TOPICS: Record<string, HelpTopicEntry> = {
  stringOrBoxedEq: {
    id: 'javaApi:equalityTrap',
    category: 'javaApi',
    token: '==',
    title: '== Reference Equality Trap (String Pool & Integer Cache)',
    summary:
      '`==` compares **object references** (memory addresses), NOT logical content! `Integer.valueOf()` caches `-128..127` (so `127 == 127` is `true`, while `128 == 128` is `false`!), and `new String("a") != "a"` despite identical text.',
    tip: 'Use `Objects.equals(a, b)` or `.equals(...)` for `String`, `Integer`, `Long`, `BigDecimal`, and value objects.',
    pitfall: 'Classic Java interview trick: `Integer a = 128, b = 128; a == b` evaluates to `false`!',
  },
  parallelStream: {
    id: 'javaApi:parallelStream',
    category: 'javaApi',
    token: 'parallelStream',
    title: 'parallelStream() (Shared ForkJoinPool.commonPool Trap)',
    summary:
      'Splits stream elements across the JVM-wide `ForkJoinPool.commonPool()` (sized to `availableProcessors() - 1`).',
    pitfall:
      'NEVER perform blocking HTTP, JDBC, or file I/O inside `parallelStream()` — it starves the shared `commonPool` used by every other `parallelStream()` and default `CompletableFuture` in the entire Spring Boot JVM!',
  },
  streamToList: {
    id: 'javaApi:streamToList',
    category: 'javaApi',
    token: 'toList',
    title: 'Stream.toList() vs Collectors.toList()',
    summary:
      'Java 16+ `Stream.toList()` returns an **unmodifiable** list (permits `null` elements, throws `UnsupportedOperationException` on `add`/`sort`). `Collectors.toList()` returns a mutable `ArrayList` (contract does not guarantee mutability). `List.copyOf()` / `Collectors.toUnmodifiableList()` reject `null` elements.',
  },
  completableFutureAsync: {
    id: 'javaApi:completableFutureAsync',
    category: 'javaApi',
    token: 'supplyAsync',
    title: 'CompletableFuture.*Async() Executor Trap',
    summary:
      'Without a second `Executor` argument, `supplyAsync`/`runAsync`/`thenApplyAsync` executes on `ForkJoinPool.commonPool()`.',
    tip: 'Pass a dedicated Spring `TaskExecutor` or `Executors.newVirtualThreadPerTaskExecutor()` for any blocking I/O work.',
  },
  executorsUnbounded: {
    id: 'javaApi:executorsFactory',
    category: 'javaApi',
    token: 'Executors',
    title: 'Executors Factory — Unbounded Queue / Thread Pool Trap',
    summary:
      '`newFixedThreadPool` / `newSingleThreadExecutor` use an unbounded `LinkedBlockingQueue` (OOM risk); `newCachedThreadPool` creates unbounded OS threads. `newVirtualThreadPerTaskExecutor()` spawns one lightweight Virtual Thread per task (never pool virtual threads!).',
    tip: 'For platform threads in Spring Boot, configure bounded `ThreadPoolTaskExecutor` with a rejection policy (`CallerRunsPolicy`).',
  },
  hashCodeEquals: {
    id: 'javaApi:hashCodeEquals',
    category: 'javaApi',
    token: 'hashCode',
    title: 'equals() / hashCode() Contract (HashMap & Set Correctness)',
    summary:
      'If `a.equals(b)` is `true`, then `a.hashCode() == b.hashCode()` MUST hold (the converse is not required — collisions are allowed).',
    pitfall:
      'Overriding `equals()` without `hashCode()` breaks `HashMap`/`HashSet` lookups. On JPA `@Entity`, never include mutable `@GeneratedValue` IDs or lazy associations in `equals`/`hashCode` if entities enter a `Set` before persisting.',
  },
  jpaSaveMethod: {
    id: 'jpaHibernate:jpaEntityMethods',
    category: 'jpaHibernate',
    token: 'EntityManager',
    title: 'JPA Entity Lifecycle: save() vs saveAndFlush() vs getReferenceById()',
    summary:
      '`save()` calls `persist()` (new/Transient) or `merge()` (Detached) — it is redundant on already-Managed entities due to Dirty Checking. `saveAndFlush()` forces immediate SQL execution. `getReferenceById()` returns a lazy proxy without hitting the DB unless a non-ID field is read.',
    tip: 'Use `getReferenceById(parentId)` when setting a foreign key on a new child entity to avoid an unnecessary `SELECT` query!',
  },
  osivConfig: {
    id: 'jpaHibernate:openInView',
    category: 'jpaHibernate',
    token: 'open-in-view',
    title: 'spring.jpa.open-in-view (OSIV — Connection Pool Exhaustion Trap!)',
    summary:
      'Spring Boot enables **Open Session In View (OSIV)** by default (`true`), keeping the Hibernate `EntityManager` and JDBC connection bound across the ENTIRE HTTP request (including controller & Jackson JSON serialization!).',
    tip: 'Set `spring.jpa.open-in-view: false` in production and fetch required data explicitly in `@Transactional(readOnly = true)` service methods via DTO projections or `@EntityGraph`.',
    pitfall:
      'With OSIV enabled, slow network clients or downstream HTTP calls inside controllers hold HikariCP database connections hostage and trigger hidden N+1 lazy queries during JSON serialization!',
  },
};

export const ALL_EXTRA_TRAP_TOPICS: HelpTopicEntry[] = Object.values(TRAP_TOPICS);

/**
 * Matches JDK Concurrency / Collections / Virtual Thread / JPA APIs and inline interview traps
 * at `(lineText, charPos)`.
 */
export function matchInterviewApiOrTrapAtPosition(
  lineText: string,
  charPos: number,
  languageId: string,
  context?: HelpMatchContext
): { topic: HelpTopicEntry; startCol: number; endCol: number } | undefined {
  if (charPos < 0 || charPos > lineText.length) return undefined;

  // 1. YAML / Properties: spring.jpa.open-in-view trap
  if (languageId === 'yaml' || languageId === 'properties') {
    const osivRe = /\b(?:spring\.jpa\.)?open-in-view\b/g;
    let m: RegExpExecArray | null;
    while ((m = osivRe.exec(lineText)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (charPos >= start && charPos <= end) {
        return { topic: TRAP_TOPICS.osivConfig, startCol: start, endCol: end };
      }
    }
    return undefined;
  }

  if (languageId !== 'java' && languageId !== 'kotlin') return undefined;

  // Skip comments & string literals
  if (context?.documentLines && context.lineIndex !== undefined) {
    if (isPositionInsideCommentOrString(context.documentLines, context.lineIndex, charPos)) {
      return undefined;
    }
  } else {
    // Lightweight single-line comment/string check
    if (/^\s*\*(?:\s|$|\/)/.test(lineText)) return undefined;
    let inD = false;
    let inS = false;
    for (let i = 0; i < Math.min(charPos, lineText.length); i++) {
      const ch = lineText[i];
      if (ch === '\\' && (inD || inS)) { i++; continue; }
      if (!inD && !inS && ch === '/' && lineText[i + 1] === '/') return undefined;
      if (ch === '"' && !inS) inD = !inD;
      else if (ch === "'" && !inD) inS = !inS;
    }
    if (inD || inS) return undefined;
  }

  // 2. Check `==` operator on String literal or likely boxed comparison
  const eqRe = /(?<![=!<>])==(?!=)/g;
  let eqM: RegExpExecArray | null;
  while ((eqM = eqRe.exec(lineText)) !== null) {
    const start = eqM.index;
    const end = start + 2;
    if (charPos >= start && charPos <= end) {
      const before = lineText.slice(0, start);
      const after = lineText.slice(end);
      // Only trigger when comparing against a String literal or boxed Integer/Long/String type on line
      if (
        /"[^"]*"\s*$/.test(before) ||
        /^\s*"[^"]*"/.test(after) ||
        /\b(?:String|Integer|Long|Short|Byte|BigDecimal)\b/.test(lineText)
      ) {
        return { topic: TRAP_TOPICS.stringOrBoxedEq, startCol: start, endCol: end };
      }
    }
  }

  // 3. Expand word at charPos
  const isIdent = (c: string | undefined) => Boolean(c && /[A-Za-z0-9_]/.test(c));
  let start = charPos;
  let end = charPos;
  while (start > 0 && isIdent(lineText[start - 1])) start--;
  while (end < lineText.length && isIdent(lineText[end])) end++;
  if (start === end) return undefined;

  const word = lineText.slice(start, end);
  const before = lineText.slice(0, start);
  const after = lineText.slice(end);

  // 3a. Specific method-level interview traps
  if (word === 'parallelStream' && /^\s*\(/.test(after)) {
    return { topic: TRAP_TOPICS.parallelStream, startCol: start, endCol: end };
  }
  if (word === 'toList' && /\.\s*$/.test(before) && /^\s*\(/.test(after)) {
    return { topic: TRAP_TOPICS.streamToList, startCol: start, endCol: end };
  }
  if (
    (word === 'supplyAsync' || word === 'runAsync' || word === 'thenApplyAsync') &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.completableFutureAsync, startCol: start, endCol: end };
  }
  if (
    (word === 'newFixedThreadPool' ||
      word === 'newCachedThreadPool' ||
      word === 'newSingleThreadExecutor' ||
      word === 'newVirtualThreadPerTaskExecutor') &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.executorsUnbounded, startCol: start, endCol: end };
  }
  if (
    (word === 'hashCode' || word === 'equals') &&
    /\b(?:public\s+)?(?:int\s+|boolean\s+)$/.test(before) &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.hashCodeEquals, startCol: start, endCol: end };
  }
  if (
    (word === 'saveAndFlush' || word === 'getReferenceById' || word === 'getById') &&
    /\.\s*$/.test(before) &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.jpaSaveMethod, startCol: start, endCol: end };
  }

  // 3b. Direct API / JPA annotation lookup (allow `@EntityGraph`, `@Version`, `@OneToMany`, `@Lock`, `@BatchSize`, `@PersistenceContext`)
  const topic = API_LOOKUP.get(word);
  if (topic) {
    // Don't trigger on lowercase method/property names after `.` unless it's an uppercase type or annotation
    if (start > 0 && lineText[start - 1] === '.' && !/^[A-Z]/.test(word)) {
      return undefined;
    }
    return { topic, startCol: start, endCol: end };
  }

  return undefined;
}
