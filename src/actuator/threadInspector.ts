import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fetchMetricDetail, fetchThreadDump } from './actuatorClient';
import { execFileAsync } from '../utils/exec';
import {
  describeMissingLocalJvmError,
  discoverWorkspaceSpringJvms,
  WorkspaceJvmIdentity,
} from '../runtime/workspaceJvmMatcher';

export type ThreadActivityKind =
  | 'active-cpu'
  | 'io-wait'
  | 'lock-wait'
  | 'db-pool-wait'
  | 'idle-worker'
  | 'sleeping'
  | 'jvm-daemon';

export interface ThreadActivityBucket {
  kind: ThreadActivityKind;
  label: string;
  count: number;
  pct: number;
  summary: string;
}

export interface ThreadDiagnosticFinding {
  severity: 'critical' | 'warn' | 'ok';
  title: string;
  detail: string;
  actionFilterState?: string;
  actionFilterActivity?: ThreadActivityKind;
  actionSearch?: string;
  jumpFrame?: string;
}

export interface ThreadBlockerSummary {
  ownerThread: string;
  blockedCount: number;
  lockName: string;
  appFrame?: string;
}

export interface LiveThreadSample {
  id: number;
  name: string;
  state: string;
  activity: ThreadActivityKind;
  activityLabel: string;
  daemon: boolean;
  lockName?: string;
  lockOwnerName?: string;
  topFrame?: string;
  appFrame?: string;
  stackLines?: string[];
}

export interface ThreadStackHotspot {
  frame: string;
  count: number;
  state: string;
  isAppFrame: boolean;
}

export interface LiveThreadPoolGroup {
  poolName: string;
  category: 'http' | 'carrier' | 'executor' | 'scheduler' | 'database' | 'jvm';
  total: number;
  runnable: number;
  waiting: number;
  timedWaiting: number;
  blocked: number;
  threads: LiveThreadSample[];
}

export interface LockContentionEdge {
  blockedThread: string;
  ownerThread: string;
  lockName: string;
  appFrame?: string;
}

export interface LiveThreadRadar {
  online: boolean;
  fetchedAt: string;
  source?: 'actuator' | 'jcmd' | 'file';
  dumpFilePath?: string;
  pid?: string;
  error?: string;
  totalThreads: number;
  stateTotals: Record<string, number>;
  pools: LiveThreadPoolGroup[];
  contention: LockContentionEdge[];
  deadlocks: string[][];
  hotStacks?: ThreadStackHotspot[];
  activities?: ThreadActivityBucket[];
  diagnostics?: ThreadDiagnosticFinding[];
  topBlockers?: ThreadBlockerSummary[];
  httpPoolUtilization?: { active: number; idle: number; total: number; busyPct: number };
  metrics: Record<string, number>;
}

export interface JfrContentionEvent {
  kind: 'VirtualThreadPinned' | 'JavaMonitorEnter';
  durationMs: number;
  threadName: string;
  monitorClass?: string;
  topFrame: string;
  appFrame?: string;
}

export interface JfrPinningReport {
  ok: boolean;
  capturedAt: string;
  durationSec: number;
  pid?: string;
  processName?: string;
  pinnedCount: number;
  monitorContentionCount: number;
  events: JfrContentionEvent[];
  error?: string;
}

export interface VirtualThreadContainerSummary {
  name: string;
  parent?: string;
  owner?: string;
  threadCount: number;
  sampleThreads: Array<{
    tid: string;
    name: string;
    topFrame: string;
    appFrame?: string;
  }>;
}

export interface JcmdVirtualThreadDump {
  ok: boolean;
  capturedAt: string;
  pid?: string;
  processName?: string;
  jvmVersion?: string;
  totalThreads?: number;
  containerCount?: number;
  dumpFilePath?: string;
  containers: VirtualThreadContainerSummary[];
  error?: string;
}

const TEMP_DUMPS_DIR = path.join(os.tmpdir(), 'spring-ultimate-dumps');
const MAX_TEMP_DUMPS = 12;

function sanitizeFileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'spring-app';
}

function formatTimestampForFile(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function pruneOldTempDumps(): void {
  try {
    if (!fs.existsSync(TEMP_DUMPS_DIR)) return;
    const entries = fs
      .readdirSync(TEMP_DUMPS_DIR)
      .map((name) => {
        const full = path.join(TEMP_DUMPS_DIR, name);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(MAX_TEMP_DUMPS)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore cleanup issues
  }
}

export function writeTempDumpFile(prefix: string, ext: 'json' | 'txt', content: string): string {
  fs.mkdirSync(TEMP_DUMPS_DIR, { recursive: true });
  const fileName = `${sanitizeFileSegment(prefix)}-${formatTimestampForFile()}.${ext}`;
  const fullPath = path.join(TEMP_DUMPS_DIR, fileName);
  fs.writeFileSync(fullPath, content, 'utf8');
  pruneOldTempDumps();
  return fullPath;
}

interface NormalizedRawThread {
  id: number;
  name: string;
  state: string;
  daemon: boolean;
  lockName?: string;
  lockOwnerName?: string;
  stackLines: string[];
}

const ACTIVITY_META: Record<ThreadActivityKind, { label: string; summary: string; rank: number }> = {
  'lock-wait': { label: 'Lock Contention', summary: 'Blocked on synchronized monitors or ReentrantLock/Semaphore', rank: 0 },
  'db-pool-wait': { label: 'DB Pool Wait', summary: 'Waiting to acquire a database connection (HikariCP/JDBC pool)', rank: 1 },
  'active-cpu': { label: 'Active CPU / App', summary: 'Running Java/Spring application code on CPU', rank: 2 },
  'io-wait': { label: 'Network / Socket I/O', summary: 'RUNNABLE threads waiting on socket, HTTP, DB, or epoll I/O', rank: 3 },
  sleeping: { label: 'Sleeping / Timers', summary: 'Thread.sleep, retry backoff, or scheduled delay wait', rank: 4 },
  'idle-worker': { label: 'Idle Pool Workers', summary: 'Healthy parked workers ready to accept new requests/tasks', rank: 5 },
  'jvm-daemon': { label: 'JVM / GC Daemons', summary: 'Internal JVM reference, finalizer, signal, and runtime threads', rank: 6 },
};

/**
 * Classifies a thread's semantic activity from its JVM state, pool category, and stack frames
 * so engineers immediately see WHY threads are in RUNNABLE / WAITING / TIMED_WAITING / BLOCKED.
 */
export function classifyThreadActivity(
  state: string,
  poolCategory: LiveThreadPoolGroup['category'],
  stackLines: string[],
  hasAppFrame: boolean
): ThreadActivityKind {
  const joined = stackLines.slice(0, 12).join('\n');
  const top = stackLines[0] || '';

  if (state === 'BLOCKED') {
    return 'lock-wait';
  }

  if (
    /HikariPool\.getConnection|ConcurrentBag\.borrow|BasicDataSource\.getConnection|DataSourceUtils\.doGetConnection/i.test(
      joined
    )
  ) {
    return 'db-pool-wait';
  }

  if (
    (state === 'WAITING' || state === 'TIMED_WAITING') &&
    /AbstractQueuedSynchronizer|ReentrantLock|ReentrantReadWriteLock|Semaphore\.acquire|StampedLock/i.test(
      joined
    ) &&
    !/ThreadPoolExecutor\.getTask|LinkedBlockingQueue\.take|SynchronousQueue|DelayQueue|ScheduledThreadPoolExecutor/i.test(
      joined
    )
  ) {
    return 'lock-wait';
  }

  if (poolCategory === 'jvm' && !hasAppFrame) {
    return 'jvm-daemon';
  }

  if (state === 'RUNNABLE') {
    if (
      /socketRead|socketWrite|socketAccept|SocketInputStream|SocketOutputStream|EPoll\.wait|KQueue\.poll|Net\.poll|SelectorImpl\.doSelect|FileDispatcher|NativeSocket|NioEndpoint\$Poller|epollWait|kevent/i.test(
        joined
      ) ||
      (/java\.net\.|sun\.nio\.ch\.|io\.netty\.channel\.epoll|io\.netty\.channel\.kqueue/i.test(top) &&
        !hasAppFrame)
    ) {
      return 'io-wait';
    }
    if (
      /jdbc|postgresql|mysql|oracle\.jdbc|mariadb|SocketChannelImpl\.read|SSLSocketImpl\.read/i.test(
        joined
      )
    ) {
      return 'io-wait';
    }
    return 'active-cpu';
  }

  if (
    /ThreadPoolExecutor\.getTask|ForkJoinPool\.awaitWork|TaskQueue\.take|ScheduledThreadPoolExecutor\$DelayedWorkQueue|BlockingQueue\.take|SynchronousQueue|Poller\.run|Acceptor\.run/i.test(
      joined
    )
  ) {
    return 'idle-worker';
  }

  if (state === 'TIMED_WAITING') {
    if (/Thread\.sleep|TimeUnit\.sleep|DelayQueue|TimerThread|ScheduledExecutor|HouseKeeper/i.test(joined)) {
      return 'sleeping';
    }
    if (!hasAppFrame && (poolCategory === 'http' || poolCategory === 'executor' || poolCategory === 'carrier')) {
      return 'idle-worker';
    }
    return 'sleeping';
  }

  if (state === 'WAITING') {
    if (!hasAppFrame && (poolCategory === 'http' || poolCategory === 'executor' || poolCategory === 'carrier' || poolCategory === 'scheduler')) {
      return 'idle-worker';
    }
  }

  return hasAppFrame ? 'sleeping' : 'jvm-daemon';
}

function buildRadarFromNormalizedThreads(
  threads: NormalizedRawThread[],
  opts: {
    fetchedAt: string;
    source: 'actuator' | 'jcmd' | 'file';
    appPackages: string[];
    metrics?: Record<string, number>;
    dumpFilePath?: string;
    pid?: string;
  }
): LiveThreadRadar {
  const stateTotals: Record<string, number> = {
    RUNNABLE: 0,
    WAITING: 0,
    TIMED_WAITING: 0,
    BLOCKED: 0,
  };
  const activityCounts = new Map<ThreadActivityKind, number>();
  const groups = new Map<string, LiveThreadPoolGroup>();
  const contention: LockContentionEdge[] = [];
  const hotspotMap = new Map<string, ThreadStackHotspot>();
  let httpTotal = 0;
  let httpIdle = 0;
  let carrierBlocked = 0;

  for (const t of threads) {
    const state = t.state || 'UNKNOWN';
    stateTotals[state] = (stateTotals[state] ?? 0) + 1;

    const topFrame = t.stackLines[0];
    const appFrame = t.stackLines.find((fr) => opts.appPackages.some((pkg) => pkg && fr.includes(pkg)));
    const { poolName, category } = classifyPool(t.name);
    const activity = classifyThreadActivity(state, category, t.stackLines, Boolean(appFrame));
    activityCounts.set(activity, (activityCounts.get(activity) ?? 0) + 1);

    if (category === 'http') {
      httpTotal++;
      if (activity === 'idle-worker') httpIdle++;
    }
    if (category === 'carrier' && (state === 'BLOCKED' || activity === 'lock-wait')) {
      carrierBlocked++;
    }

    const hotspotKeyFrame = appFrame || topFrame;
    if (hotspotKeyFrame) {
      const hKey = `${hotspotKeyFrame}||${state}`;
      const existing = hotspotMap.get(hKey);
      if (existing) existing.count++;
      else {
        hotspotMap.set(hKey, {
          frame: hotspotKeyFrame,
          count: 1,
          state,
          isAppFrame: Boolean(appFrame),
        });
      }
    }

    if (state === 'BLOCKED' && t.lockOwnerName) {
      contention.push({
        blockedThread: t.name,
        ownerThread: t.lockOwnerName,
        lockName: t.lockName || 'monitor',
        appFrame: appFrame || topFrame,
      });
    }

    let grp = groups.get(poolName);
    if (!grp) {
      grp = {
        poolName,
        category,
        total: 0,
        runnable: 0,
        waiting: 0,
        timedWaiting: 0,
        blocked: 0,
        threads: [],
      };
      groups.set(poolName, grp);
    }

    grp.total++;
    if (state === 'RUNNABLE') grp.runnable++;
    else if (state === 'WAITING') grp.waiting++;
    else if (state === 'TIMED_WAITING') grp.timedWaiting++;
    else if (state === 'BLOCKED') grp.blocked++;

    if (grp.threads.length < 40) {
      grp.threads.push({
        id: t.id,
        name: t.name,
        state,
        activity,
        activityLabel: ACTIVITY_META[activity].label,
        daemon: t.daemon,
        lockName: t.lockName,
        lockOwnerName: t.lockOwnerName,
        topFrame,
        appFrame,
        stackLines: t.stackLines.slice(0, 35),
      });
    }
  }

  const catRank: Record<LiveThreadPoolGroup['category'], number> = {
    http: 0,
    carrier: 1,
    executor: 2,
    scheduler: 3,
    database: 4,
    jvm: 5,
  };
  const pools = [...groups.values()].sort(
    (a, b) => b.blocked - a.blocked || catRank[a.category] - catRank[b.category] || b.total - a.total
  );

  // Detect deadlock cycles in blockedThread -> ownerThread graph
  const deadlocks: string[][] = [];
  if (contention.length > 0) {
    const nextMap = new Map<string, string>();
    for (const c of contention) nextMap.set(c.blockedThread, c.ownerThread);
    const visited = new Set<string>();
    for (const start of nextMap.keys()) {
      if (visited.has(start)) continue;
      const chain: string[] = [];
      const inChain = new Map<string, number>();
      let cur: string | undefined = start;
      while (cur && !visited.has(cur)) {
        if (inChain.has(cur)) {
          deadlocks.push([...chain.slice(inChain.get(cur)!), cur]);
          break;
        }
        inChain.set(cur, chain.length);
        chain.push(cur);
        cur = nextMap.get(cur);
      }
      for (const n of chain) visited.add(n);
    }
  }

  // Group top blocker owner threads
  const blockerMap = new Map<string, ThreadBlockerSummary>();
  for (const edge of contention) {
    const cur = blockerMap.get(edge.ownerThread);
    if (cur) {
      cur.blockedCount++;
    } else {
      blockerMap.set(edge.ownerThread, {
        ownerThread: edge.ownerThread,
        blockedCount: 1,
        lockName: edge.lockName,
        appFrame: edge.appFrame,
      });
    }
  }
  const topBlockers = [...blockerMap.values()].sort((a, b) => b.blockedCount - a.blockedCount).slice(0, 5);

  const totalCount = Math.max(1, threads.length);
  const activities: ThreadActivityBucket[] = ([...activityCounts.entries()] as Array<[ThreadActivityKind, number]>)
    .map(([kind, count]) => ({
      kind,
      label: ACTIVITY_META[kind].label,
      count,
      pct: Math.round((count / totalCount) * 100),
      summary: ACTIVITY_META[kind].summary,
    }))
    .sort((a, b) => ACTIVITY_META[a.kind].rank - ACTIVITY_META[b.kind].rank);

  const httpPoolUtilization =
    httpTotal > 0
      ? {
          active: httpTotal - httpIdle,
          idle: httpIdle,
          total: httpTotal,
          busyPct: Math.round(((httpTotal - httpIdle) / httpTotal) * 100),
        }
      : undefined;

  // Build actionable diagnostics so users don't have to interpret raw counts manually
  const diagnostics: ThreadDiagnosticFinding[] = [];
  if (deadlocks.length > 0) {
    diagnostics.push({
      severity: 'critical',
      title: `Deadlock cycle detected (${deadlocks.length})`,
      detail: deadlocks.map((c) => c.join(' → ')).join(' | '),
      actionFilterState: 'BLOCKED',
    });
  }
  const dbWaitCount = activityCounts.get('db-pool-wait') ?? 0;
  if (dbWaitCount > 0) {
    diagnostics.push({
      severity: dbWaitCount >= 3 ? 'critical' : 'warn',
      title: `${dbWaitCount} thread${dbWaitCount === 1 ? '' : 's'} waiting for DB connections`,
      detail: 'Threads are stalled inside HikariPool/DataSource getConnection() — check slow queries, connection leaks, or spring.datasource.hikari.maximum-pool-size.',
      actionFilterActivity: 'db-pool-wait',
    });
  }
  const lockWaitCount = activityCounts.get('lock-wait') ?? 0;
  if (topBlockers.length > 0) {
    const topB = topBlockers[0];
    diagnostics.push({
      severity: topB.blockedCount >= 3 ? 'critical' : 'warn',
      title: `"${topB.ownerThread}" is blocking ${topB.blockedCount} thread${topB.blockedCount === 1 ? '' : 's'}`,
      detail: `Holding monitor ${topB.lockName.split('.').pop() || topB.lockName}. Inspect this owner thread to relieve contention.`,
      actionSearch: topB.ownerThread,
      jumpFrame: topB.appFrame,
    });
  } else if (lockWaitCount > 0) {
    diagnostics.push({
      severity: lockWaitCount >= 3 ? 'warn' : 'ok',
      title: `${lockWaitCount} thread${lockWaitCount === 1 ? '' : 's'} queued on ReentrantLock / AQS`,
      detail: 'Hidden lock contention: these threads appear as WAITING (not BLOCKED) in raw JVM dumps.',
      actionFilterActivity: 'lock-wait',
    });
  }
  if (carrierBlocked > 0) {
    diagnostics.push({
      severity: 'warn',
      title: `${carrierBlocked} Virtual Thread carrier${carrierBlocked === 1 ? '' : 's'} under lock contention`,
      detail: 'Run a 6s JFR Pinning Trace to confirm if synchronized blocks are pinning JDK 21+ carrier threads.',
      actionFilterActivity: 'lock-wait',
    });
  }
  if (httpPoolUtilization && httpPoolUtilization.busyPct >= 75 && httpPoolUtilization.total >= 4) {
    const ioCnt = activityCounts.get('io-wait') ?? 0;
    const cpuCnt = activityCounts.get('active-cpu') ?? 0;
    diagnostics.push({
      severity: httpPoolUtilization.busyPct >= 90 ? 'critical' : 'warn',
      title: `HTTP worker pool ${httpPoolUtilization.busyPct}% saturated (${httpPoolUtilization.active}/${httpPoolUtilization.total} busy)`,
      detail:
        ioCnt >= cpuCnt
          ? `Mostly I/O-bound (${ioCnt} threads waiting on downstream network/DB I/O). Consider Virtual Threads or async clients.`
          : `Mostly CPU-bound (${cpuCnt} threads active in app code). Inspect Top Stack Hotspots below.`,
      actionFilterActivity: ioCnt >= cpuCnt ? 'io-wait' : 'active-cpu',
    });
  }
  if (diagnostics.length === 0) {
    const activeApp = activityCounts.get('active-cpu') ?? 0;
    const ioCnt = activityCounts.get('io-wait') ?? 0;
    const idleCnt = activityCounts.get('idle-worker') ?? 0;
    diagnostics.push({
      severity: 'ok',
      title: 'Thread pools look healthy — no contention or deadlocks',
      detail: `${activeApp} active CPU, ${ioCnt} network/DB I/O, ${idleCnt} idle pool workers ready for traffic.`,
    });
  }

  const hotStacks = [...hotspotMap.values()]
    .sort((a, b) => Number(b.isAppFrame) - Number(a.isAppFrame) || b.count - a.count)
    .slice(0, 8);

  return {
    online: true,
    fetchedAt: opts.fetchedAt,
    source: opts.source,
    dumpFilePath: opts.dumpFilePath,
    pid: opts.pid,
    totalThreads: threads.length,
    stateTotals,
    pools,
    contention,
    deadlocks,
    hotStacks,
    activities,
    diagnostics,
    topBlockers,
    httpPoolUtilization,
    metrics: opts.metrics ?? {},
  };
}

function normalizeActuatorThreads(rawThreads: Array<Record<string, unknown>>): NormalizedRawThread[] {
  return rawThreads.map((t) => {
    const stack = Array.isArray(t.stackTrace) ? (t.stackTrace as Array<Record<string, unknown>>) : [];
    const stackLines = stack.map(
      (f) => `${String(f.className ?? '')}.${String(f.methodName ?? '')}:${String(f.lineNumber ?? '?')}`
    );
    return {
      id: Number(t.threadId ?? 0),
      name: String(t.threadName ?? 'unknown'),
      state: String(t.threadState ?? 'UNKNOWN'),
      daemon: Boolean(t.daemon),
      lockName: typeof t.lockName === 'string' ? t.lockName : undefined,
      lockOwnerName: typeof t.lockOwnerName === 'string' ? t.lockOwnerName : undefined,
      stackLines,
    };
  });
}

export function parseJcmdThreadPrint(rawText: string): NormalizedRawThread[] {
  const blocks = rawText.split(/\r?\n(?=")/);
  const parsed: Array<NormalizedRawThread & { waitingLockAddr?: string; heldLockAddrs: string[] }> = [];
  const lockOwners = new Map<string, string>();
  let fallbackId = 1;

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const header = lines[0]?.trim();
    if (!header || !header.startsWith('"')) continue;
    const hm = header.match(/^"([^"]+)"\s*(?:#(\d+))?/);
    if (!hm) continue;
    const name = hm[1];
    const id = hm[2] ? Number(hm[2]) : fallbackId++;
    const daemon = /\bdaemon\b/.test(header);
    let state = 'RUNNABLE';
    let lockName: string | undefined;
    let waitingLockAddr: string | undefined;
    const heldLockAddrs: string[] = [];
    const stackLines: string[] = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const stM = line.match(/^java\.lang\.Thread\.State:\s*([A-Z_]+)/);
      if (stM) {
        state = stM[1];
        continue;
      }
      const atM = line.match(/^at\s+([\w.$<>/-]+)\(([^:)]+)(?::(\d+))?\)/);
      if (atM) {
        const lineNum = atM[3] || (atM[2] === 'Native Method' ? 'native' : '?');
        stackLines.push(`${atM[1]}:${lineNum}`);
        continue;
      }
      const waitM = line.match(/^-\s+(?:waiting to lock|parking to wait for|waiting on)\s+<([^>]+)>\s+\(a\s+([^)]+)\)/);
      if (waitM) {
        waitingLockAddr = waitM[1];
        lockName = waitM[2];
        continue;
      }
      const lockM = line.match(/^-\s+locked\s+<([^>]+)>\s+\(a\s+([^)]+)\)/);
      if (lockM) {
        heldLockAddrs.push(lockM[1]);
        lockOwners.set(lockM[1], name);
      }
    }

    parsed.push({ id, name, state, daemon, lockName, waitingLockAddr, heldLockAddrs, stackLines });
  }

  return parsed.map((t) => ({
    id: t.id,
    name: t.name,
    state: t.state,
    daemon: t.daemon,
    lockName: t.lockName,
    lockOwnerName: t.waitingLockAddr ? lockOwners.get(t.waitingLockAddr) : undefined,
    stackLines: t.stackLines,
  }));
}

async function fetchLiveThreadMetrics(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<Record<string, number>> {
  const wantedMetrics = [
    'jvm.threads.live',
    'jvm.threads.peak',
    'jvm.threads.daemon',
    'tomcat.threads.busy',
    'tomcat.threads.current',
    'tomcat.threads.config.max',
    'executor.active',
    'executor.queued',
    'executor.pool.size',
    'hikaricp.connections.active',
    'hikaricp.connections.pending',
  ];
  const metricIndex = await fetchMetricDetail(actuatorBaseUrl, '', authHeader);
  const availableSet = Array.isArray(metricIndex?.names)
    ? new Set((metricIndex.names as unknown[]).map(String))
    : undefined;
  const toFetch = availableSet
    ? wantedMetrics.filter((m) => availableSet.has(m))
    : wantedMetrics.slice(0, 6);

  const metricResults = await Promise.all(
    toFetch.map(async (m) => [m, extractMetricValue(await fetchMetricDetail(actuatorBaseUrl, m, authHeader))] as const)
  );
  const metrics: Record<string, number> = {};
  for (const [k, v] of metricResults) {
    if (v !== undefined) metrics[k] = v;
  }
  return metrics;
}

function classifyPool(threadName: string): {
  poolName: string;
  category: LiveThreadPoolGroup['category'];
} {
  if (/^ForkJoinPool-\d+-worker-\d+/.test(threadName)) {
    const prefix = threadName.replace(/-worker-\d+$/, '');
    return { poolName: `${prefix} (VT Carriers / FJP)`, category: 'carrier' };
  }
  if (/^ForkJoinPool\.commonPool-worker-\d+/.test(threadName)) {
    return { poolName: 'ForkJoinPool.commonPool', category: 'carrier' };
  }
  if (/^(?:http-nio-|tomcat-handler-|Catalina-utility-|Acceptor|Poller)/i.test(threadName)) {
    const m = threadName.match(/^([a-zA-Z0-9._-]+?)(?:-\d+)?$/);
    const base = threadName.startsWith('http-nio-')
      ? 'Tomcat http-nio'
      : threadName.startsWith('tomcat-handler')
        ? 'Tomcat Handler'
        : m?.[1] || 'Tomcat';
    return { poolName: base, category: 'http' };
  }
  if (/^(?:scheduling-|task-scheduler|spring-scheduler)/i.test(threadName)) {
    return { poolName: 'Spring Task Scheduler', category: 'scheduler' };
  }
  if (/^HikariPool-/i.test(threadName)) {
    return { poolName: 'HikariCP Pool', category: 'database' };
  }
  if (
    /^(?:Reference Handler|Finalizer|Signal Dispatcher|Common-Cleaner|Notification Thread|Attach Listener|C1 CompilerThread|C2 CompilerThread|Sweeper|G1 |GC |DestroyJavaVM|RMI |JMX |VirtualThread-unparker|ReadPoller|WritePoller|MasterPoller)/i.test(
      threadName
    )
  ) {
    return { poolName: 'JVM System & Pollers', category: 'jvm' };
  }

  // Group custom named worker pools by stripping trailing -<num> or #<num>
  const stripped = threadName.replace(/[-_#\s]+\d+$/, '').trim();
  return { poolName: stripped || threadName, category: 'executor' };
}

function extractMetricValue(data: Record<string, unknown> | undefined): number | undefined {
  if (!data || !Array.isArray(data.measurements)) return undefined;
  const first = data.measurements[0] as { value?: number } | undefined;
  return typeof first?.value === 'number' ? first.value : undefined;
}

export async function fetchLiveThreadRadar(
  actuatorBaseUrl: string,
  authHeader?: string,
  appPackages: string[] = []
): Promise<LiveThreadRadar> {
  const fetchedAt = new Date().toLocaleTimeString();
  const dump = await fetchThreadDump(actuatorBaseUrl, authHeader);
  if (!dump || !Array.isArray(dump.threads)) {
    return {
      online: false,
      fetchedAt,
      error: 'Actuator /threaddump unavailable — click "Capture Thread Dump" to fall back to local jcmd Thread.print or expose management.endpoints.web.exposure.include=threaddump.',
      totalThreads: 0,
      stateTotals: {},
      pools: [],
      contention: [],
      deadlocks: [],
      metrics: {},
    };
  }

  const normalized = normalizeActuatorThreads(dump.threads as Array<Record<string, unknown>>);
  const metrics = await fetchLiveThreadMetrics(actuatorBaseUrl, authHeader);
  return buildRadarFromNormalizedThreads(normalized, {
    fetchedAt,
    source: 'actuator',
    appPackages,
    metrics,
  });
}

export async function captureThreadDumpToTempFile(opts: {
  actuatorBaseUrl: string;
  authHeader?: string;
  appHints: string[];
  appPackages: string[];
  appName?: string;
  preferredPid?: string;
  workspaceIdentity?: WorkspaceJvmIdentity;
}): Promise<LiveThreadRadar> {
  const fetchedAt = new Date().toLocaleTimeString();
  const appSlug = sanitizeFileSegment(opts.appName || opts.appHints[0] || 'spring-app');

  // 1. Primary: Spring Boot Actuator /threaddump (rich JSON + live pool metrics)
  const dump = await fetchThreadDump(opts.actuatorBaseUrl, opts.authHeader);
  if (dump && Array.isArray(dump.threads)) {
    const dumpFilePath = writeTempDumpFile(`threaddump-${appSlug}`, 'json', JSON.stringify(dump, null, 2));
    const normalized = normalizeActuatorThreads(dump.threads as Array<Record<string, unknown>>);
    const metrics = await fetchLiveThreadMetrics(opts.actuatorBaseUrl, opts.authHeader);
    return buildRadarFromNormalizedThreads(normalized, {
      fetchedAt,
      source: 'actuator',
      appPackages: opts.appPackages,
      metrics,
      dumpFilePath,
    });
  }

  // 2. Automatic Fallback: local workspace JVM jcmd <pid> Thread.print -l (works without Actuator!)
  const found = await findLocalSpringPid(opts.appHints, opts.preferredPid, opts.workspaceIdentity);
  if (!found.ok) {
    return {
      online: false,
      fetchedAt,
      error: `Actuator /threaddump not reachable at ${opts.actuatorBaseUrl} and jcmd fallback failed: ${found.error}`,
      totalThreads: 0,
      stateTotals: {},
      pools: [],
      contention: [],
      deadlocks: [],
      metrics: {},
    };
  }

  try {
    const rawText = await execFileAsync('jcmd', [found.pid, 'Thread.print', '-l'], {
      timeoutMs: 15000,
      maxBuffer: 24 * 1024 * 1024,
    });
    const normalized = parseJcmdThreadPrint(rawText);
    if (normalized.length === 0) {
      const snippet = rawText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(' — ');
      return {
        online: false,
        fetchedAt,
        error: snippet
          ? `jcmd Thread.print returned no threads for PID ${found.pid}: ${snippet}`
          : `jcmd Thread.print returned empty output for PID ${found.pid}.`,
        totalThreads: 0,
        stateTotals: {},
        pools: [],
        contention: [],
        deadlocks: [],
        metrics: {},
      };
    }
    const dumpFilePath = writeTempDumpFile(`threaddump-${appSlug}-pid${found.pid}`, 'txt', rawText);
    return buildRadarFromNormalizedThreads(normalized, {
      fetchedAt,
      source: 'jcmd',
      appPackages: opts.appPackages,
      dumpFilePath,
      pid: found.pid,
    });
  } catch (err) {
    return {
      online: false,
      fetchedAt,
      error: `jcmd Thread.print failed on PID ${found.pid}: ${err instanceof Error ? err.message : String(err)}`,
      totalThreads: 0,
      stateTotals: {},
      pools: [],
      contention: [],
      deadlocks: [],
      metrics: {},
    };
  }
}

export function parseThreadDumpFile(filePath: string, appPackages: string[] = []): LiveThreadRadar {
  const fetchedAt = new Date().toLocaleTimeString();
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const trimmed = raw.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      // Format A: Spring Boot Actuator /threaddump JSON
      if (Array.isArray(parsed.threads)) {
        const normalized = normalizeActuatorThreads(parsed.threads as Array<Record<string, unknown>>);
        return buildRadarFromNormalizedThreads(normalized, {
          fetchedAt,
          source: 'file',
          appPackages,
          dumpFilePath: filePath,
        });
      }
      // Format B: JDK 21+ jcmd Thread.dump_to_file -format=json
      const td = parsed.threadDump as {
        threadContainers?: Array<{
          threads?: Array<{ tid?: string; name?: string; stack?: string[] }>;
        }>;
      } | undefined;
      if (td && Array.isArray(td.threadContainers)) {
        const normalized: NormalizedRawThread[] = [];
        for (const c of td.threadContainers) {
          for (const th of c.threads ?? []) {
            const stack = Array.isArray(th.stack) ? th.stack : [];
            const top = stack[0] || '';
            const state = /park|wait|sleep|poll/i.test(top) ? 'WAITING' : 'RUNNABLE';
            normalized.push({
              id: Number(th.tid ?? 0),
              name: String(th.name || `virtual-#${th.tid ?? '?'}`),
              state,
              daemon: true,
              stackLines: stack,
            });
          }
        }
        return buildRadarFromNormalizedThreads(normalized, {
          fetchedAt,
          source: 'file',
          appPackages,
          dumpFilePath: filePath,
        });
      }
    }

    // Format C: jcmd Thread.print / jstack text dump
    const normalized = parseJcmdThreadPrint(raw);
    if (normalized.length === 0) {
      return {
        online: false,
        fetchedAt,
        source: 'file',
        dumpFilePath: filePath,
        error: `No JVM threads could be parsed from ${path.basename(filePath)}. Supports Actuator /threaddump JSON, JDK 21+ Thread.dump_to_file JSON, and jstack / jcmd Thread.print text.`,
        totalThreads: 0,
        stateTotals: {},
        pools: [],
        contention: [],
        deadlocks: [],
        metrics: {},
      };
    }
    return buildRadarFromNormalizedThreads(normalized, {
      fetchedAt,
      source: 'file',
      appPackages,
      dumpFilePath: filePath,
    });
  } catch (err) {
    return {
      online: false,
      fetchedAt,
      source: 'file',
      dumpFilePath: filePath,
      error: `Failed to read thread dump file: ${err instanceof Error ? err.message : String(err)}`,
      totalThreads: 0,
      stateTotals: {},
      pools: [],
      contention: [],
      deadlocks: [],
      metrics: {},
    };
  }
}

async function findLocalSpringPid(
  appHints: string[],
  preferredPid?: string,
  workspaceIdentity?: WorkspaceJvmIdentity
): Promise<{ ok: true; pid: string; cmd: string } | { ok: false; error: string }> {
  // Strict workspace-scoped JVM discovery when workspace identity is available
  if (workspaceIdentity && workspaceIdentity.workspaceRoots.length > 0) {
    const jvms = await discoverWorkspaceSpringJvms(workspaceIdentity, preferredPid);
    if (jvms.length > 0) {
      const picked = (preferredPid ? jvms.find((j) => j.pid === preferredPid) : undefined) ?? jvms[0];
      return { ok: true, pid: picked.pid, cmd: picked.cmd };
    }
    return {
      ok: false,
      error: await describeMissingLocalJvmError(workspaceIdentity, 'local jcmd thread/JFR diagnostics'),
    };
  }

  let listOut: string;
  try {
    listOut = await execFileAsync('jcmd', ['-l'], 3000);
  } catch (err) {
    return {
      ok: false,
      error: `jcmd not found or unavailable (${err instanceof Error ? err.message : String(err)}). Ensure a JDK bin directory (with jcmd) is on PATH.`,
    };
  }

  const candidates = listOut
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const sp = l.indexOf(' ');
      return {
        pid: sp > 0 ? l.slice(0, sp) : l,
        cmd: sp > 0 ? l.slice(sp + 1).trim() : '',
      };
    })
    .filter((p) => /^\d+$/.test(p.pid) && !p.cmd.includes('jdk.jcmd') && !p.cmd.includes('JCmd'));

  if (preferredPid) {
    const exact = candidates.find((c) => c.pid === preferredPid);
    if (exact) {
      return { ok: true, pid: exact.pid, cmd: exact.cmd || `PID ${exact.pid}` };
    }
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      error: 'No local JVM processes found via jcmd -l. Start your Spring Boot app locally first.',
    };
  }

  const lowerHints = appHints.map((h) => h.toLowerCase()).filter(Boolean);
  const scored = candidates
    .map((c) => {
      const lc = c.cmd.toLowerCase();
      let score = 0;
      for (const h of lowerHints) {
        if (lc.includes(h)) score += 10;
      }
      if (lc.includes('plexus') || lc.includes('gradle') || lc.includes('language-server') || lc.includes('jdt.ls')) {
        score -= 8;
      }
      return { ...c, score };
    })
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return {
      ok: false,
      error: 'No matching local Spring Boot JVM found for this workspace.',
    };
  }
  return { ok: true, pid: scored[0].pid, cmd: scored[0].cmd };
}

export async function captureJcmdVirtualThreadDump(
  appHints: string[],
  appPackages: string[] = [],
  preferredPid?: string,
  workspaceIdentity?: WorkspaceJvmIdentity
): Promise<JcmdVirtualThreadDump> {
  const capturedAt = new Date().toLocaleTimeString();
  const found = await findLocalSpringPid(appHints, preferredPid, workspaceIdentity);
  if (!found.ok) {
    return { ok: false, capturedAt, containers: [], error: found.error };
  }
  const chosen = { pid: found.pid, cmd: found.cmd };
  fs.mkdirSync(TEMP_DUMPS_DIR, { recursive: true });
  const tmpFile = path.join(TEMP_DUMPS_DIR, `vtdump-pid${chosen.pid}-${formatTimestampForFile()}.json`);

  try {
    await execFileAsync('jcmd', [chosen.pid, 'Thread.dump_to_file', '-format=json', '-overwrite', tmpFile], {
      timeoutMs: 15000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const raw = fs.readFileSync(tmpFile, 'utf8');
    pruneOldTempDumps();
    const parsed = JSON.parse(raw) as {
      threadDump?: {
        runtimeVersion?: string;
        threadContainers?: Array<{
          container?: string;
          parent?: string | null;
          owner?: string | null;
          threadCount?: string | number;
          threads?: Array<{ tid?: string; name?: string; stack?: string[] }>;
        }>;
      };
    };

    const td = parsed.threadDump;
    const rawContainers = td?.threadContainers ?? [];
    let totalThreads = 0;

    const containers: VirtualThreadContainerSummary[] = rawContainers.map((c) => {
      const threads = Array.isArray(c.threads) ? c.threads : [];
      const count = Number(c.threadCount ?? threads.length);
      totalThreads += threads.length;
      const sampleThreads = threads.slice(0, 12).map((th) => {
        const stack = Array.isArray(th.stack) ? th.stack : [];
        const appFrame = stack.find((fr) => appPackages.some((pkg) => pkg && fr.includes(pkg)));
        return {
          tid: String(th.tid ?? ''),
          name: String(th.name || '(unnamed virtual thread)'),
          topFrame: stack[0] || '(parked / native)',
          appFrame,
        };
      });
      return {
        name: String(c.container ?? '<root>'),
        parent: c.parent ? String(c.parent) : undefined,
        owner: c.owner ? String(c.owner) : undefined,
        threadCount: count,
        sampleThreads,
      };
    });

    return {
      ok: true,
      capturedAt,
      pid: chosen.pid,
      processName: chosen.cmd || `PID ${chosen.pid}`,
      jvmVersion: td?.runtimeVersion,
      totalThreads,
      containerCount: containers.length,
      dumpFilePath: tmpFile,
      containers,
    };
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
    return {
      ok: false,
      capturedAt,
      pid: chosen.pid,
      processName: chosen.cmd,
      containers: [],
      error: `Thread.dump_to_file failed on PID ${chosen.pid} (${err instanceof Error ? err.message : String(err)}). Requires JDK 21+.`,
    };
  }
}

function parseJfrDurationMs(val: unknown): number {
  if (typeof val === 'number') return Number((val / 1_000_000).toFixed(2));
  if (typeof val === 'string') {
    const m = val.match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
    if (m) {
      const h = Number(m[1] || 0);
      const min = Number(m[2] || 0);
      const sec = Number(m[3] || 0);
      return Number(((h * 3600 + min * 60 + sec) * 1000).toFixed(2));
    }
    const n = Number(val);
    if (!Number.isNaN(n)) return Number(n.toFixed(2));
  }
  return 0;
}

export async function captureJfrPinningTrace(
  appHints: string[],
  durationSec = 6,
  appPackages: string[] = [],
  preferredPid?: string,
  workspaceIdentity?: WorkspaceJvmIdentity
): Promise<JfrPinningReport> {
  const capturedAt = new Date().toLocaleTimeString();
  const clamped = Math.max(2, Math.min(20, Math.round(durationSec)));
  const found = await findLocalSpringPid(appHints, preferredPid, workspaceIdentity);
  if (!found.ok) {
    return {
      ok: false,
      capturedAt,
      durationSec: clamped,
      pinnedCount: 0,
      monitorContentionCount: 0,
      events: [],
      error: found.error,
    };
  }

  const tmpJfr = path.join(os.tmpdir(), `spring-ultimate-pin-${process.pid}-${Date.now()}.jfr`);
  const recName = `spring-ult-pin-${Date.now()}`;

  try {
    await execFileAsync(
      'jcmd',
      [found.pid, 'JFR.start', `name=${recName}`, 'settings=profile', `duration=${clamped}s`, `filename=${tmpJfr}`],
      5000
    );
    await new Promise((r) => setTimeout(r, (clamped + 1) * 1000));

    const jsonOut = await execFileAsync(
      'jfr',
      ['print', '--json', '--events', 'jdk.VirtualThreadPinned,jdk.JavaMonitorEnter', tmpJfr],
      { timeoutMs: 15000, maxBuffer: 32 * 1024 * 1024 }
    );
    const parsed = JSON.parse(jsonOut) as {
      recording?: {
        events?: Array<{
          type?: string;
          values?: Record<string, unknown>;
        }>;
      };
    };

    const rawEvents = parsed.recording?.events ?? [];
    let pinnedCount = 0;
    let monitorContentionCount = 0;
    const events: JfrContentionEvent[] = [];

    for (const ev of rawEvents) {
      const kind =
        ev.type === 'jdk.VirtualThreadPinned'
          ? 'VirtualThreadPinned'
          : ev.type === 'jdk.JavaMonitorEnter'
            ? 'JavaMonitorEnter'
            : undefined;
      if (!kind) continue;
      if (kind === 'VirtualThreadPinned') pinnedCount++;
      else monitorContentionCount++;

      const vals = ev.values ?? {};
      const durationMs = parseJfrDurationMs(vals.duration);
      const threadObj = vals.eventThread as { javaName?: string; osName?: string } | undefined;
      const threadName = String(threadObj?.javaName || threadObj?.osName || 'thread');
      const monitorObj = vals.monitorClass as { name?: string } | undefined;
      const monitorClass = monitorObj?.name ? String(monitorObj.name).replace(/\//g, '.') : undefined;

      const stackObj = vals.stackTrace as
        | { frames?: Array<{ method?: { type?: { name?: string }; name?: string }; lineNumber?: number }> }
        | undefined;
      const frames = (stackObj?.frames ?? []).map((f) => {
        const cls = String(f.method?.type?.name ?? '').replace(/\//g, '.');
        const meth = String(f.method?.name ?? '');
        const ln = f.lineNumber ?? '?';
        return `${cls}.${meth}:${ln}`;
      });
      const topFrame = frames[0] || '(native / JVM)';
      const appFrame = frames.find((fr) => appPackages.some((pkg) => pkg && fr.startsWith(pkg)));

      events.push({
        kind,
        durationMs,
        threadName,
        monitorClass,
        topFrame,
        appFrame,
      });
    }

    events.sort((a, b) => b.durationMs - a.durationMs);
    return {
      ok: true,
      capturedAt,
      durationSec: clamped,
      pid: found.pid,
      processName: found.cmd || `PID ${found.pid}`,
      pinnedCount,
      monitorContentionCount,
      events: events.slice(0, 40),
    };
  } catch (err) {
    return {
      ok: false,
      capturedAt,
      durationSec: clamped,
      pid: found.pid,
      processName: found.cmd,
      pinnedCount: 0,
      monitorContentionCount: 0,
      events: [],
      error: `JFR capture failed on PID ${found.pid} (${err instanceof Error ? err.message : String(err)}). Ensure JDK 'jcmd' and 'jfr' are on PATH (JDK 11+ for monitor contention, JDK 21+ for virtual thread pinning).`,
    };
  } finally {
    try {
      if (fs.existsSync(tmpJfr)) fs.unlinkSync(tmpJfr);
    } catch {
      // ignore
    }
  }
}

export function formatLiveThreadAiContext(
  radar?: LiveThreadRadar,
  jcmd?: JcmdVirtualThreadDump,
  jfr?: JfrPinningReport
): string {
  const lines: string[] = [];
  if (radar && radar.online) {
    const st = radar.stateTotals;
    lines.push(
      `Live Threads (${radar.fetchedAt}): total=${radar.totalThreads} [RUN=${st.RUNNABLE || 0}, WAIT=${st.WAITING || 0}, TIMED=${st.TIMED_WAITING || 0}, BLK=${st.BLOCKED || 0}]`
    );
    if (radar.activities && radar.activities.length) {
      lines.push(
        `Activity Breakdown: ${radar.activities.map((a) => `${a.label}=${a.count} (${a.pct}%)`).join(' | ')}`
      );
    }
    if (radar.httpPoolUtilization) {
      const h = radar.httpPoolUtilization;
      lines.push(`HTTP Pool Utilization: ${h.active}/${h.total} busy (${h.busyPct}%)`);
    }
    if (radar.diagnostics && radar.diagnostics.length) {
      lines.push('Diagnostics:');
      for (const d of radar.diagnostics) {
        lines.push(`- [${d.severity.toUpperCase()}] ${d.title}: ${d.detail}`);
      }
    }
    const metricPairs = Object.entries(radar.metrics).map(([k, v]) => `${k}=${v}`);
    if (metricPairs.length) lines.push(`Metrics: ${metricPairs.join(', ')}`);
    const topPools = radar.pools
      .slice(0, 8)
      .map((p) => `${p.poolName}(${p.total}: R=${p.runnable},W=${p.waiting},TW=${p.timedWaiting}${p.blocked ? `,BLK=${p.blocked}` : ''})`);
    if (topPools.length) lines.push(`Pools: ${topPools.join(' | ')}`);
    if (radar.deadlocks.length) {
      lines.push(`DEADLOCKS: ${radar.deadlocks.map((d) => d.join(' -> ')).join(' ; ')}`);
    }
    if (radar.contention.length) {
      lines.push('Lock Contention:');
      for (const c of radar.contention.slice(0, 8)) {
        lines.push(`- ${c.blockedThread} blocked on ${c.lockName} held by ${c.ownerThread}${c.appFrame ? ` @ ${c.appFrame}` : ''}`);
      }
    }
  }
  if (jcmd && jcmd.ok) {
    lines.push(
      `Virtual Thread Tree (jcmd PID ${jcmd.pid}, JDK ${jcmd.jvmVersion || '?'}): ${jcmd.containerCount} containers, ${jcmd.totalThreads} threads`
    );
    for (const c of jcmd.containers.slice(0, 8)) {
      lines.push(`- ${c.name}: ${c.threadCount} threads${c.parent ? ` (parent: ${c.parent})` : ''}`);
    }
  }
  if (jfr && jfr.ok) {
    lines.push(
      `JFR Pinning/Contention (${jfr.durationSec}s, PID ${jfr.pid}): VirtualThreadPinned=${jfr.pinnedCount}, JavaMonitorEnter=${jfr.monitorContentionCount}`
    );
    for (const e of jfr.events.slice(0, 10)) {
      lines.push(
        `- [${e.kind}] ${e.durationMs}ms thread=${e.threadName}${e.monitorClass ? ` monitor=${e.monitorClass}` : ''} @ ${e.appFrame || e.topFrame}`
      );
    }
  }
  return lines.join('\n');
}
