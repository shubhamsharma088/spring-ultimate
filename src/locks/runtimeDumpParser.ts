/**
 * Pure parsers for runtime JVM monitor data (`jstack` / `jcmd Thread.print -l` and JFR JSON).
 * Zero `vscode` imports. Gracefully handles empty, partial, or malformed dumps without crashing.
 */

import { RuntimeLockMechanism, RuntimeLockObservation } from './types';

interface ParsedFrame {
  className: string;
  methodName: string;
  lineNumber: number;
}

function parseStackFrame(line: string): ParsedFrame | undefined {
  // Format: at com.acme.OrderService.process(OrderService.java:42)
  const trimmed = line.trim();
  if (!trimmed.startsWith('at ')) return undefined;
  const open = trimmed.indexOf('(');
  const close = trimmed.lastIndexOf(')');
  if (open < 0 || close < open) return undefined;

  const target = trimmed.slice(3, open).trim();
  const lastDot = target.lastIndexOf('.');
  if (lastDot <= 0) return undefined;
  const className = target.slice(0, lastDot);
  const methodName = target.slice(lastDot + 1);

  const location = trimmed.slice(open + 1, close);
  const colon = location.lastIndexOf(':');
  let lineNumber = -1;
  if (colon >= 0) {
    const num = Number.parseInt(location.slice(colon + 1), 10);
    if (Number.isFinite(num) && num > 0) lineNumber = num;
  }

  return { className, methodName, lineNumber };
}

function normalizeMonitorId(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function canReportOwner(objectType: string): boolean {
  const lower = objectType.toLowerCase();
  if (
    lower.includes('stampedlock') ||
    lower.includes('semaphore') ||
    lower.includes('countdownlatch') ||
    lower.includes('cyclicbarrier') ||
    lower.includes('phaser') ||
    lower.includes('conditionobject')
  ) {
    return false;
  }
  return true;
}

/**
 * Parses `jstack` or `jcmd <pid> Thread.print -l` text output into `RuntimeLockObservation[]`.
 * Handles both intrinsic monitors (`locked` / `waiting to lock`) AND `java.util.concurrent`
 * synchronizers (`parking to wait for` and `Locked ownable synchronizers:`).
 */
export function parseJstackLockDump(rawText: string, observedAt = Date.now()): RuntimeLockObservation[] {
  if (!rawText || !rawText.trim()) return [];

  const lines = rawText.split(/\r?\n/);

  interface LockEventRecord {
    monitorId: string;
    objectType: string;
    threadName: string;
    frame?: ParsedFrame;
    mechanism: RuntimeLockMechanism;
    eventKind: string;
  }

  const lockedRecords: LockEventRecord[] = [];
  const waitingRecords: LockEventRecord[] = [];

  let currentThread: string | undefined;
  let lastFrame: ParsedFrame | undefined;
  let pendingFirstFrameForThread: ParsedFrame | undefined;
  let inOwnableSection = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      inOwnableSection = false;
      continue;
    }

    // Thread header: "http-nio-8080-exec-1" #24 ...
    if (trimmed.startsWith('"')) {
      const endQuote = trimmed.indexOf('"', 1);
      if (endQuote > 1) {
        currentThread = trimmed.slice(1, endQuote);
        lastFrame = undefined;
        pendingFirstFrameForThread = undefined;
        inOwnableSection = false;
        continue;
      }
    }

    if (!currentThread) continue;

    // Ownable synchronizers section header (printed by `jstack -l` / `jcmd Thread.print -l`)
    if (trimmed.startsWith('Locked ownable synchronizers:')) {
      inOwnableSection = true;
      continue;
    }

    if (inOwnableSection) {
      if (trimmed.startsWith('- None')) {
        inOwnableSection = false;
        continue;
      }
      if (trimmed.startsWith('- <')) {
        const lt = trimmed.indexOf('<');
        const gt = trimmed.indexOf('>', lt + 1);
        if (lt >= 0 && gt > lt) {
          const monitorId = normalizeMonitorId(trimmed.slice(lt, gt + 1));
          let objectType = 'java.util.concurrent.locks.AbstractOwnableSynchronizer';
          const typeStart = trimmed.indexOf('(a ', gt);
          if (typeStart >= 0) {
            const typeEnd = trimmed.indexOf(')', typeStart + 3);
            if (typeEnd > typeStart) {
              objectType = trimmed.slice(typeStart + 3, typeEnd).trim();
            }
          }
          lockedRecords.push({
            monitorId,
            objectType,
            threadName: currentThread,
            frame: pendingFirstFrameForThread ?? lastFrame,
            mechanism: 'ownable-synchronizer',
            eventKind: 'locked ownable synchronizer',
          });
        }
        continue;
      }
      inOwnableSection = false;
    }

    // Stack frame line
    const frame = parseStackFrame(trimmed);
    if (frame) {
      lastFrame = frame;
      if (!pendingFirstFrameForThread) pendingFirstFrameForThread = frame;
      continue;
    }

    // Lock annotation lines:
    //   - locked <0x000000076b2c1234> (a java.lang.Object)
    //   - waiting to lock <0x000000076b2c1234> (a java.lang.Object)
    //   - waiting on <0x000000076b2c1234> (a java.lang.Object)
    //   - parking to wait for <0x000000076b2c1234> (a java.util.concurrent.locks.ReentrantLock$NonfairSync)
    if (!trimmed.startsWith('- ')) continue;

    const isLocked = trimmed.startsWith('- locked <');
    const isWaitingToLock = trimmed.startsWith('- waiting to lock <');
    const isWaitingOn = trimmed.startsWith('- waiting on <');
    const isParking = trimmed.startsWith('- parking to wait for');
    if (!isLocked && !isWaitingToLock && !isWaitingOn && !isParking) continue;

    const lt = trimmed.indexOf('<');
    const gt = trimmed.indexOf('>', lt + 1);
    if (lt < 0 || gt < 0) continue;
    const monitorId = normalizeMonitorId(trimmed.slice(lt, gt + 1));

    let objectType = 'java.lang.Object';
    const typePrefix = '(a ';
    const typeStart = trimmed.indexOf(typePrefix, gt);
    if (typeStart >= 0) {
      const typeEnd = trimmed.indexOf(')', typeStart + typePrefix.length);
      if (typeEnd > typeStart) {
        objectType = trimmed.slice(typeStart + typePrefix.length, typeEnd).trim();
      }
    }

    const record: LockEventRecord = {
      monitorId,
      objectType,
      threadName: currentThread,
      frame: isParking ? pendingFirstFrameForThread ?? lastFrame : lastFrame ?? pendingFirstFrameForThread,
      mechanism: isParking ? 'park' : 'monitor',
      eventKind: isLocked
        ? 'locked'
        : isWaitingToLock
          ? 'waiting to lock'
          : isWaitingOn
            ? 'waiting on'
            : 'parking to wait for',
    };

    if (isLocked) lockedRecords.push(record);
    else waitingRecords.push(record);
  }

  // Index owners by monitorId
  const ownerByMonitor = new Map<string, LockEventRecord>();
  for (const rec of lockedRecords) {
    if (!ownerByMonitor.has(rec.monitorId)) {
      ownerByMonitor.set(rec.monitorId, rec);
    }
  }

  // Aggregate observations keyed by monitorId + className + lineNumber
  const agg = new Map<string, RuntimeLockObservation>();

  const getOrCreate = (
    monitorId: string,
    objectType: string,
    mechanism: RuntimeLockMechanism,
    eventKind: string,
    frame: ParsedFrame | undefined,
    ownerThread?: string
  ): RuntimeLockObservation => {
    const className = frame?.className ?? objectType;
    const lineNumber = frame?.lineNumber ?? -1;
    const key = `${monitorId}|${className}|${lineNumber}`;
    let existing = agg.get(key);
    const ownerKnown = Boolean(ownerThread) || (mechanism !== 'park' && canReportOwner(objectType));
    if (!existing) {
      existing = {
        source: 'jstack',
        mechanism,
        monitorId,
        objectType,
        ownerThread,
        ownerKnown,
        blockedThreads: [],
        className,
        lineNumber,
        methodName: frame?.methodName,
        contentionCount: 0,
        eventKind,
        observedAt,
      };
      agg.set(key, existing);
    } else if (!existing.ownerThread && ownerThread) {
      existing.ownerThread = ownerThread;
      existing.ownerKnown = true;
    }
    return existing;
  };

  for (const rec of lockedRecords) {
    // Only emit standalone owner record if there are waiters OR it's an intrinsic monitor
    const hasWaiters = waitingRecords.some((w) => w.monitorId === rec.monitorId);
    if (rec.mechanism === 'monitor' || hasWaiters || rec.frame) {
      getOrCreate(rec.monitorId, rec.objectType, rec.mechanism, rec.eventKind, rec.frame, rec.threadName);
    }
  }

  for (const wait of waitingRecords) {
    const owner = ownerByMonitor.get(wait.monitorId);
    const obs = getOrCreate(
      wait.monitorId,
      wait.objectType,
      wait.mechanism,
      wait.eventKind,
      wait.frame,
      owner?.threadName
    );
    if (!obs.blockedThreads.includes(wait.threadName)) {
      obs.blockedThreads.push(wait.threadName);
    }
    obs.contentionCount = (obs.contentionCount ?? 0) + 1;

    // Also attach blocked thread to the owner's observation record if it's on a different frame
    if (owner) {
      const ownerObs = getOrCreate(
        owner.monitorId,
        owner.objectType,
        owner.mechanism,
        owner.eventKind,
        owner.frame,
        owner.threadName
      );
      if (ownerObs !== obs && !ownerObs.blockedThreads.includes(wait.threadName)) {
        ownerObs.blockedThreads.push(wait.threadName);
      }
      if (ownerObs !== obs) {
        ownerObs.contentionCount = (ownerObs.contentionCount ?? 0) + 1;
      }
    }
  }

  return [...agg.values()].sort(
    (a, b) => (b.blockedThreads.length - a.blockedThreads.length) || ((b.contentionCount ?? 0) - (a.contentionCount ?? 0))
  );
}

function parseJfrDurationMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Number((val / 1_000_000).toFixed(2));
  }
  if (typeof val === 'string') {
    const s = val.trim();
    if (s.startsWith('PT') || s.startsWith('pt')) {
      let rest = s.slice(2).toUpperCase();
      let totalSec = 0;
      const hIdx = rest.indexOf('H');
      if (hIdx >= 0) {
        totalSec += Number.parseFloat(rest.slice(0, hIdx)) || 0;
        rest = rest.slice(hIdx + 1);
      }
      const mIdx = rest.indexOf('M');
      if (mIdx >= 0) {
        totalSec += (Number.parseFloat(rest.slice(0, mIdx)) || 0) * 60;
        rest = rest.slice(mIdx + 1);
      }
      const sIdx = rest.indexOf('S');
      if (sIdx >= 0) {
        totalSec += Number.parseFloat(rest.slice(0, sIdx)) || 0;
      }
      return Number((totalSec * 1000).toFixed(2));
    }
    const n = Number.parseFloat(s);
    if (Number.isFinite(n)) return Number(n.toFixed(2));
  }
  return 0;
}

function normalizeJvmClassName(raw: string): string {
  return raw.replace(/\//g, '.').trim();
}

/**
 * Parses JSON output from
 * `jfr print --json --events jdk.JavaMonitorEnter,jdk.JavaMonitorWait,jdk.ThreadPark <file>`
 * into aggregated `RuntimeLockObservation[]`. Handles both `{ recording: { events: [...] } }` and bare arrays.
 */
export function parseJfrJsonLockEvents(
  rawJson: string,
  observedAt = Date.now()
): RuntimeLockObservation[] {
  if (!rawJson || !rawJson.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  let events: Array<{ type?: string; values?: Record<string, unknown> }> = [];
  if (Array.isArray(parsed)) {
    events = parsed as Array<{ type?: string; values?: Record<string, unknown> }>;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as { recording?: { events?: unknown }; events?: unknown };
    if (Array.isArray(obj.recording?.events)) {
      events = obj.recording.events as Array<{ type?: string; values?: Record<string, unknown> }>;
    } else if (Array.isArray(obj.events)) {
      events = obj.events as Array<{ type?: string; values?: Record<string, unknown> }>;
    }
  }

  const agg = new Map<string, RuntimeLockObservation>();

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const type = ev.type;
    const isPark = type === 'jdk.ThreadPark';
    if (type !== 'jdk.JavaMonitorEnter' && type !== 'jdk.JavaMonitorWait' && !isPark) continue;

    const vals = ev.values ?? {};
    const monitorObj = (isPark ? vals.parkedClass : vals.monitorClass) as { name?: string } | undefined;
    const objectType = monitorObj?.name ? normalizeJvmClassName(monitorObj.name) : 'java.lang.Object';

    const addressRaw = vals.address;
    const monitorId =
      typeof addressRaw === 'number' && Number.isFinite(addressRaw) && addressRaw > 0
        ? `0x${addressRaw.toString(16)}`
        : typeof addressRaw === 'string' && addressRaw.trim()
          ? normalizeMonitorId(addressRaw)
          : `jfr:${objectType}`;

    const threadObj = vals.eventThread as { javaName?: string; osName?: string } | undefined;
    const eventThread = threadObj?.javaName || threadObj?.osName;

    const prevOwnerObj = vals.previousOwner as { javaName?: string; osName?: string } | undefined;
    const ownerThread = isPark ? undefined : prevOwnerObj?.javaName || prevOwnerObj?.osName;

    const durationMs = parseJfrDurationMs(vals.duration);

    const stackObj = vals.stackTrace as
      | { frames?: Array<{ method?: { type?: { name?: string }; name?: string }; lineNumber?: number }> }
      | undefined;
    // Prefer the first non-JDK frame for ThreadPark so it maps back to user code calling lock()/acquire()/await()
    const rawFrames = stackObj?.frames ?? [];
    const frame = isPark
      ? rawFrames.find((f) => {
          const cls = normalizeJvmClassName(String(f.method?.type?.name ?? ''));
          return (
            cls &&
            !cls.startsWith('jdk.internal.') &&
            !cls.startsWith('java.util.concurrent.locks.') &&
            !cls.startsWith('java.util.concurrent.Semaphore') &&
            !cls.startsWith('java.util.concurrent.CountDownLatch') &&
            !cls.startsWith('java.util.concurrent.CyclicBarrier') &&
            !cls.startsWith('java.util.concurrent.Phaser')
          );
        }) ?? rawFrames[0]
      : rawFrames[0];

    const className = frame?.method?.type?.name
      ? normalizeJvmClassName(frame.method.type.name)
      : objectType;
    const methodName = frame?.method?.name ? String(frame.method.name) : undefined;
    const lineNumber =
      typeof frame?.lineNumber === 'number' && frame.lineNumber > 0
        ? frame.lineNumber
        : -1;

    const key = `${monitorId}|${className}|${lineNumber}|${type}`;
    let entry = agg.get(key);
    if (!entry) {
      entry = {
        source: 'jfr',
        mechanism: isPark ? 'park' : 'monitor',
        monitorId,
        objectType,
        ownerThread: ownerThread || undefined,
        ownerKnown: !isPark && Boolean(ownerThread),
        blockedThreads: [],
        className,
        lineNumber,
        methodName,
        contentionCount: 0,
        totalWaitMs: 0,
        eventKind: type,
        observedAt,
      };
      agg.set(key, entry);
    }

    entry.contentionCount = (entry.contentionCount ?? 0) + 1;
    entry.totalWaitMs = Number(((entry.totalWaitMs ?? 0) + durationMs).toFixed(2));
    if (!entry.ownerThread && ownerThread) {
      entry.ownerThread = ownerThread;
      entry.ownerKnown = true;
    }
    if (eventThread && !entry.blockedThreads.includes(eventThread)) {
      entry.blockedThreads.push(eventThread);
    }
  }

  return [...agg.values()].sort(
    (a, b) => (b.contentionCount ?? 0) - (a.contentionCount ?? 0) || ((b.totalWaitMs ?? 0) - (a.totalWaitMs ?? 0))
  );
}
