import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fetchMetricDetail, fetchThreadDump } from './actuatorClient';

export interface LiveThreadSample {
  id: number;
  name: string;
  state: string;
  daemon: boolean;
  lockName?: string;
  lockOwnerName?: string;
  topFrame?: string;
  appFrame?: string;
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
  error?: string;
  totalThreads: number;
  stateTotals: Record<string, number>;
  pools: LiveThreadPoolGroup[];
  contention: LockContentionEdge[];
  deadlocks: string[][];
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
  containers: VirtualThreadContainerSummary[];
  error?: string;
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
      error: 'Actuator /threaddump unavailable (ensure app is running and management.endpoints.web.exposure.include includes threaddump).',
      totalThreads: 0,
      stateTotals: {},
      pools: [],
      contention: [],
      deadlocks: [],
      metrics: {},
    };
  }

  const rawThreads = dump.threads as Array<Record<string, unknown>>;
  const stateTotals: Record<string, number> = {
    RUNNABLE: 0,
    WAITING: 0,
    TIMED_WAITING: 0,
    BLOCKED: 0,
  };
  const groups = new Map<string, LiveThreadPoolGroup>();
  const contention: LockContentionEdge[] = [];

  for (const t of rawThreads) {
    const name = String(t.threadName ?? 'unknown');
    const state = String(t.threadState ?? 'UNKNOWN');
    stateTotals[state] = (stateTotals[state] ?? 0) + 1;

    const stack = Array.isArray(t.stackTrace) ? (t.stackTrace as Array<Record<string, unknown>>) : [];
    const formatFrame = (f: Record<string, unknown>) =>
      `${String(f.className ?? '')}.${String(f.methodName ?? '')}:${String(f.lineNumber ?? '?')}`;
    const topFrame = stack[0] ? formatFrame(stack[0]) : undefined;
    const appFrameObj = stack.find((f) => {
      const cls = String(f.className ?? '');
      return appPackages.some((pkg) => pkg && cls.startsWith(pkg));
    });
    const appFrame = appFrameObj ? formatFrame(appFrameObj) : undefined;

    const lockName = typeof t.lockName === 'string' ? t.lockName : undefined;
    const lockOwnerName = typeof t.lockOwnerName === 'string' ? t.lockOwnerName : undefined;

    if (state === 'BLOCKED' && lockOwnerName) {
      contention.push({
        blockedThread: name,
        ownerThread: lockOwnerName,
        lockName: lockName || 'monitor',
        appFrame: appFrame || topFrame,
      });
    }

    const { poolName, category } = classifyPool(name);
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

    if (grp.threads.length < 25) {
      grp.threads.push({
        id: Number(t.threadId ?? 0),
        name,
        state,
        daemon: Boolean(t.daemon),
        lockName,
        lockOwnerName,
        topFrame,
        appFrame,
      });
    }
  }

  // Fetch only metrics actually exposed by /actuator/metrics to avoid needless 404 roundtrips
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

  return {
    online: true,
    fetchedAt,
    totalThreads: rawThreads.length,
    stateTotals,
    pools,
    contention,
    deadlocks,
    metrics,
  };
}

function execFileAsync(cmd: string, args: string[], timeoutMs = 4500): Promise<string> {
  return new Promise((resolve, reject) => {
    cp.execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
      } else {
        resolve(stdout);
      }
    });
  });
}

async function findLocalSpringPid(
  appHints: string[],
  preferredPid?: string
): Promise<{ ok: true; pid: string; cmd: string } | { ok: false; error: string }> {
  let listOut = '';
  try {
    listOut = await execFileAsync('jcmd', ['-l'], 3000);
  } catch (err) {
    return {
      ok: false,
      error: `jcmd not found or unavailable (${err instanceof Error ? err.message : String(err)}). Ensure a JDK 21+ bin directory is on PATH.`,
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
      if (lc.includes('application')) score += 4;
      if (lc.includes('spring')) score += 3;
      if (lc.includes('plexus') || lc.includes('gradle') || lc.includes('language-server') || lc.includes('jdt.ls')) {
        score -= 8;
      }
      return { ...c, score };
    })
    .sort((a, b) => b.score - a.score);

  return { ok: true, pid: scored[0].pid, cmd: scored[0].cmd };
}

export async function captureJcmdVirtualThreadDump(
  appHints: string[],
  appPackages: string[] = [],
  preferredPid?: string
): Promise<JcmdVirtualThreadDump> {
  const capturedAt = new Date().toLocaleTimeString();
  const found = await findLocalSpringPid(appHints, preferredPid);
  if (!found.ok) {
    return { ok: false, capturedAt, containers: [], error: found.error };
  }
  const chosen = { pid: found.pid, cmd: found.cmd };
  const tmpFile = path.join(os.tmpdir(), `spring-ultimate-vtdump-${process.pid}-${Date.now()}.json`);

  try {
    await execFileAsync('jcmd', [chosen.pid, 'Thread.dump_to_file', '-format=json', '-overwrite', tmpFile], 6000);
    const raw = fs.readFileSync(tmpFile, 'utf8');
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
      containers,
    };
  } catch (err) {
    return {
      ok: false,
      capturedAt,
      pid: chosen.pid,
      processName: chosen.cmd,
      containers: [],
      error: `Thread.dump_to_file failed on PID ${chosen.pid} (${err instanceof Error ? err.message : String(err)}). Requires JDK 21+.`,
    };
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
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
  preferredPid?: string
): Promise<JfrPinningReport> {
  const capturedAt = new Date().toLocaleTimeString();
  const clamped = Math.max(2, Math.min(20, Math.round(durationSec)));
  const found = await findLocalSpringPid(appHints, preferredPid);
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
      10000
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
      error: `JFR capture failed on PID ${found.pid} (${err instanceof Error ? err.message : String(err)}). Ensure JDK 21+ 'jcmd' and 'jfr' are on PATH.`,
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
