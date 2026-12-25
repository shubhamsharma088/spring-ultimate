/**
 * 2-Snapshot Thread Dump Diff ("Stuck Thread Detector").
 * Compares Snapshot A vs Snapshot B (e.g. captured 5s apart) to isolate threads
 * stuck on the exact same stack frame & lock monitor vs transient healthy activity.
 */

export interface DiffableThread {
  id: number | string;
  name: string;
  state: string;
  lockName?: string;
  lockOwnerName?: string;
  topFrame?: string;
  stackPreview?: string[];
}

export interface StuckThreadEntry {
  name: string;
  state: string;
  topFrame: string;
  lockName?: string;
  lockOwnerName?: string;
  reason: string;
  severity: 'critical' | 'warning';
}

export interface ThreadStateTransition {
  name: string;
  fromState: string;
  toState: string;
  topFrame?: string;
}

export interface ThreadDumpDiffReport {
  capturedAtA: string;
  capturedAtB: string;
  intervalSec: number;
  totalA: number;
  totalB: number;
  stuckThreads: StuckThreadEntry[];
  newlyBlocked: DiffableThread[];
  resolvedBlocked: DiffableThread[];
  transitions: ThreadStateTransition[];
}

const IDLE_POOL_FRAME_RE =
  /(?:ThreadPoolExecutor\.getTask|ForkJoinPool\.awaitWork|ForkJoinPool\.scan|ScheduledThreadPoolExecutor|Poller\.run|Acceptor\.run|NioEndpoint|EPoll\.wait|KQueue\.poll|ReferenceHandler|Finalizer|Signal Dispatcher|Attach Listener|HouseKeeper|TimerThread|Unsafe\.park)/i;

const BLOCKING_IO_FRAME_RE =
  /(?:socketRead0|socketConnect|SocketInputStream|SocketChannelImpl|NioSocketImpl|JDBC|PreparedStatement|HikariPool\.getConnection|HttpClient|RestTemplate|OkHttp|Netty)/i;

function normalizeTopFrame(t: DiffableThread): string {
  if (t.topFrame) return t.topFrame.trim();
  return (t.stackPreview?.[0] ?? '').trim();
}

function sameStackSignature(a: DiffableThread, b: DiffableThread): boolean {
  const fA = normalizeTopFrame(a);
  const fB = normalizeTopFrame(b);
  if (!fA || !fB || fA !== fB) return false;
  const sA = a.stackPreview ?? [];
  const sB = b.stackPreview ?? [];
  if (sA.length >= 2 && sB.length >= 2) {
    return sA[0] === sB[0] && sA[1] === sB[1];
  }
  return true;
}

/**
 * Compares two thread dump snapshots and identifies genuinely stuck threads,
 * newly blocked threads, resolved contentions, and state transitions.
 */
export function diffThreadDumpSnapshots(
  snapA: { capturedAt: string; threads: DiffableThread[] },
  snapB: { capturedAt: string; threads: DiffableThread[] },
  intervalSec = 5
): ThreadDumpDiffReport {
  const byNameA = new Map<string, DiffableThread>();
  for (const t of snapA.threads) byNameA.set(t.name, t);

  const byNameB = new Map<string, DiffableThread>();
  for (const t of snapB.threads) byNameB.set(t.name, t);

  const stuckThreads: StuckThreadEntry[] = [];
  const newlyBlocked: DiffableThread[] = [];
  const resolvedBlocked: DiffableThread[] = [];
  const transitions: ThreadStateTransition[] = [];

  for (const b of snapB.threads) {
    const a = byNameA.get(b.name);
    if (!a) {
      if (b.state === 'BLOCKED') newlyBlocked.push(b);
      continue;
    }

    if (a.state !== b.state) {
      transitions.push({
        name: b.name,
        fromState: a.state,
        toState: b.state,
        topFrame: normalizeTopFrame(b) || undefined,
      });
      if (b.state === 'BLOCKED') newlyBlocked.push(b);
      continue;
    }

    // Same state in both snapshots — check if stuck on the same non-idle frame
    const topFrame = normalizeTopFrame(b);
    if (!topFrame || !sameStackSignature(a, b)) continue;
    if (b.state !== 'BLOCKED' && IDLE_POOL_FRAME_RE.test(topFrame)) continue;

    if (b.state === 'BLOCKED') {
      stuckThreads.push({
        name: b.name,
        state: b.state,
        topFrame,
        lockName: b.lockName,
        lockOwnerName: b.lockOwnerName,
        severity: 'critical',
        reason: `Stuck BLOCKED on same monitor${b.lockOwnerName ? ` (held by ${b.lockOwnerName})` : ''} across ${intervalSec}s`,
      });
    } else if (b.state === 'RUNNABLE') {
      const isIo = BLOCKING_IO_FRAME_RE.test(topFrame);
      stuckThreads.push({
        name: b.name,
        state: b.state,
        topFrame,
        severity: isIo ? 'warning' : 'critical',
        reason: isIo
          ? `Stuck in blocking network/DB I/O at same frame across ${intervalSec}s`
          : `Stuck burning CPU (possible tight/infinite loop) at same frame across ${intervalSec}s`,
      });
    } else if (
      (b.state === 'WAITING' || b.state === 'TIMED_WAITING') &&
      /(?:ReentrantLock|AbstractQueuedSynchronizer|HikariPool|Semaphore|CountDownLatch|Thread\.sleep)/i.test(
        (b.stackPreview ?? [topFrame]).join(' ')
      )
    ) {
      stuckThreads.push({
        name: b.name,
        state: b.state,
        topFrame,
        lockName: b.lockName,
        severity: 'warning',
        reason: `Stuck waiting on lock/pool/sleep at same frame across ${intervalSec}s`,
      });
    }
  }

  for (const a of snapA.threads) {
    if (a.state === 'BLOCKED') {
      const b = byNameB.get(a.name);
      if (!b || b.state !== 'BLOCKED') resolvedBlocked.push(a);
    }
  }

  stuckThreads.sort((x, y) => (x.severity === y.severity ? 0 : x.severity === 'critical' ? -1 : 1));

  return {
    capturedAtA: snapA.capturedAt,
    capturedAtB: snapB.capturedAt,
    intervalSec,
    totalA: snapA.threads.length,
    totalB: snapB.threads.length,
    stuckThreads,
    newlyBlocked,
    resolvedBlocked,
    transitions: transitions.slice(0, 40),
  };
}
