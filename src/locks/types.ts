/**
 * Core decoupled data contracts for Java `synchronized` monitor lock analysis.
 *
 * IMPORTANT: Static (compile-time inferred) and Runtime (observed heap monitor)
 * data structures are strictly separated and MUST NOT be conflated in logic or UI.
 * This module has zero `vscode` imports so parsers stay pure and unit-testable.
 */

export interface LockPosition {
  /** 0-based line number. */
  line: number;
  /** 0-based UTF-16 character column. */
  character: number;
}

export interface LockRange {
  start: LockPosition;
  end: LockPosition;
}

export type StaticLockKind =
  | 'instance-method'
  | 'static-method'
  | 'block'
  | 'reentrant-lock'
  | 'read-lock'
  | 'write-lock'
  | 'stamped-lock'
  | 'semaphore'
  | 'latch-barrier'
  | 'condition';

export type LockMechanism =
  | 'intrinsic-monitor'
  | 'aqs-lock'
  | 'read-write-lock'
  | 'stamped-lock'
  | 'synchronizer'
  | 'condition';

export type LockWarningCode =
  | 'non-final-field'
  | 'reassigned-lock'
  | 'string-literal-lock'
  | 'boxed-primitive-lock'
  | 'this-lock'
  | 'class-lock'
  | 'lock-order-inversion'
  | 'local-variable-lock'
  | 'unresolved-expression'
  | 'missing-unlock-finally'
  | 'missing-stamp-unlock'
  | 'rw-lock-upgrade'
  | 'non-reentrant-lock'
  | 'condition-outside-lock';

export type LockWarningSeverity = 'error' | 'warning' | 'info';

export interface LockWarning {
  code: LockWarningCode;
  severity: LockWarningSeverity;
  message: string;
  /** Optional secondary location (e.g. conflicting lock acquisition or reassignment line). */
  relatedRange?: LockRange;
  relatedMessage?: string;
}

export type LockScope = 'instance' | 'class' | 'object' | 'unknown';

export interface StaticLockSite {
  /** Document URI string (e.g. `file:///...`). */
  uri: string;
  /** Range of the `synchronized` header/signature (used for decorations, CodeLens, hover). */
  range: LockRange;
  /** Full body range enclosing the synchronized method or block. */
  bodyRange?: LockRange;
  kind: StaticLockKind;
  /** High-level lock mechanism (intrinsic monitor vs j.u.c lock/synchronizer). */
  mechanism?: LockMechanism;
  /** Specific lock operation when applicable (e.g. `lock()`, `readLock()`, `writeLock()`, `acquire()`, `await()`). */
  operation?: string;
  /** Human-readable inferred lock target label (e.g. `this`, `OrderService.class`, `LOCK_OBJ`). */
  targetLabel: string;
  /**
   * Stable compile-time grouping identifier (e.g. `pkg.OrderService#LOCK_OBJ` or `pkg.OrderService.class`).
   * Sites with the same `symbolId` are grouped visually, though runtime aliasing may still occur.
   */
  symbolId?: string;
  /** Fully-qualified or simple enclosing class name (e.g. `com.acme.Outer.Inner`). */
  enclosingType: string;
  /** Enclosing method name when inside a method/constructor. */
  enclosingMethod?: string;
  /** Resolved Java type of the lock expression (e.g. `java.lang.Object`, `String`). */
  targetType?: string;
  /** Scope classification derived statically. */
  scope: LockScope;
  /** Whether the target is `final` or provably effectively final. */
  isFinalTarget?: boolean;
  /** Location of the lock target's declaration (when resolved in source or via LSP). */
  declarationUri?: string;
  declarationRange?: LockRange;
  /** Whether enriched by Java LSP (e.g. JDT LS) vs pure AST analysis. */
  resolvedBy: 'ast' | 'lsp';
  /** Warnings emitted specifically for this static lock site. */
  warnings: LockWarning[];
}

export type RuntimeLockSource = 'jdwp' | 'jfr' | 'jstack';

export type RuntimeLockMechanism = 'monitor' | 'park' | 'ownable-synchronizer';

export interface RuntimeLockObservation {
  /** Provenance of the observed monitor/synchronizer record. */
  source: RuntimeLockSource;
  /** Intrinsic monitor vs AQS/LockSupport park vs ownable synchronizer. */
  mechanism?: RuntimeLockMechanism;
  /** Observed heap monitor/synchronizer identity (e.g. `0x000000076b2c1234`, JDWP object ID, or class fallback). */
  monitorId: string;
  /** Observed runtime class/type name of the monitor/synchronizer object. */
  objectType: string;
  /** Thread currently holding this monitor/synchronizer, if exposed by the JVM source. */
  ownerThread?: string;
  /** Explicit flag indicating whether the JVM data source can report an owner for this lock type. */
  ownerKnown?: boolean;
  /** Threads observed waiting/BLOCKED/parked to acquire this monitor/synchronizer. */
  blockedThreads: string[];
  /** Fully-qualified or simple class name from the stack frame. */
  className: string;
  /** 1-based JVM stack frame line number. */
  lineNumber: number;
  /** Number of contention/wait events observed (for JFR or aggregated dumps). */
  contentionCount?: number;
  /** Optional method name from the stack frame for fallback matching. */
  methodName?: string;
  /** Optional event duration in milliseconds (primarily JFR). */
  totalWaitMs?: number;
  /** Optional event detail (e.g. `jdk.JavaMonitorEnter` vs `jdk.JavaMonitorWait`). */
  eventKind?: string;
  /** Epoch ms when this observation was captured/imported. */
  observedAt: number;
}

export interface StaticLockAnalysisResult {
  uri: string;
  packageName?: string;
  /** All discovered static `synchronized` sites in this file. */
  sites: StaticLockSite[];
  /** File-level lock-order inversions detected across nested `synchronized` blocks. */
  inversions: Array<{
    firstOrder: [string, string];
    secondOrder: [string, string];
    firstRange: LockRange;
    secondRange: LockRange;
    enclosingType: string;
  }>;
}

export interface CorrelatedLockEntry {
  /** Compile-time inference (absent if runtime frame didn't match any static site). */
  staticSite?: StaticLockSite;
  /** Runtime heap monitor observations mapped to this site/line. */
  runtimeObservations: RuntimeLockObservation[];
  /** True if runtime line number did not match a static site line directly (e.g. stale dump). */
  isStaleLineMatch: boolean;
}

export interface LockSettings {
  staticEnabled: boolean;
  runtimeEnabled: boolean;
  showCodeLens: boolean;
  jfrPath: string;
}
