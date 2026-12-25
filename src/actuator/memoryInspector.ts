import { fetchMetricDetail } from './actuatorClient';
import { writeTempArtifact } from '../utils/tempFileStore';
import { execFileAsync } from '../utils/exec';
import {
  describeMissingLocalJvmError,
  discoverWorkspaceSpringJvms,
  WorkspaceJvmIdentity,
} from '../runtime/workspaceJvmMatcher';

export interface LiveMemoryPulse {
  online: boolean;
  fetchedAt: string;
  heapUsedMb: number;
  heapMaxMb: number;
  heapCommittedMb: number;
  heapPct: number;
  nonHeapUsedMb: number;
  gcPauseCount?: number;
  gcPauseTotalSec?: number;
  gcPauseMaxMs?: number;
  processCpuPct?: number;
  systemCpuPct?: number;
  uptimeSec?: number;
  error?: string;
}

export interface ClassHistogramEntry {
  rank: number;
  instances: number;
  bytesMb: number;
  className: string;
}

export interface ClassHistogramReport {
  ok: boolean;
  capturedAt: string;
  pid?: string;
  processName?: string;
  totalMb?: number;
  dumpFilePath?: string;
  entries: ClassHistogramEntry[];
  error?: string;
}

function toMb(bytes: number | undefined): number {
  if (!bytes || bytes < 0) return 0;
  const mb = bytes / (1024 * 1024);
  return mb < 10 ? Number(mb.toFixed(2)) : Number(mb.toFixed(1));
}

function getMeasurement(
  data: Record<string, unknown> | undefined,
  stat?: string
): number | undefined {
  if (!data || !Array.isArray(data.measurements)) return undefined;
  const arr = data.measurements as Array<{ statistic?: string; value?: number }>;
  const item = stat ? arr.find((m) => m.statistic === stat) ?? arr[0] : arr[0];
  return typeof item?.value === 'number' ? item.value : undefined;
}

async function fetchTaggedMetric(
  baseUrl: string,
  metric: string,
  tag: string | undefined,
  authHeader?: string
): Promise<Record<string, unknown> | undefined> {
  const base = baseUrl.replace(/\/+$/, '');
  const url = `${base}/metrics/${encodeURIComponent(metric)}${tag ? `?tag=${encodeURIComponent(tag)}` : ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2200);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.spring-boot.actuator.v3+json, application/json',
    };
    if (authHeader) headers.Authorization = authHeader;
    const res = await fetch(url, { headers, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return undefined;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    clearTimeout(timer);
    return undefined;
  }
}

export async function fetchLiveMemoryPulse(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<LiveMemoryPulse> {
  const fetchedAt = new Date().toLocaleTimeString();
  const metricIndex = await fetchMetricDetail(actuatorBaseUrl, '', authHeader);
  if (!metricIndex || !Array.isArray(metricIndex.names)) {
    return {
      online: false,
      fetchedAt,
      heapUsedMb: 0,
      heapMaxMb: 0,
      heapCommittedMb: 0,
      heapPct: 0,
      nonHeapUsedMb: 0,
      error: 'Actuator /metrics unavailable — start your Spring Boot app to inspect live heap & GC telemetry.',
    };
  }
  const names = new Set((metricIndex.names as unknown[]).map(String));
  const maybe = (name: string, tag?: string) =>
    names.has(name) ? fetchTaggedMetric(actuatorBaseUrl, name, tag, authHeader) : Promise.resolve(undefined);

  const [heapUsed, heapMax, heapCommitted, nonHeapUsed, gcPause, procCpu, sysCpu, uptime] =
    await Promise.all([
      maybe('jvm.memory.used', 'area:heap'),
      maybe('jvm.memory.max', 'area:heap'),
      maybe('jvm.memory.committed', 'area:heap'),
      maybe('jvm.memory.used', 'area:nonheap'),
      maybe('jvm.gc.pause'),
      maybe('process.cpu.usage'),
      maybe('system.cpu.usage'),
      maybe('process.uptime'),
    ]);

  const hu = toMb(getMeasurement(heapUsed));
  const hm = toMb(getMeasurement(heapMax));
  const hc = toMb(getMeasurement(heapCommitted));
  const nhu = toMb(getMeasurement(nonHeapUsed));
  const heapPct = hm > 0 ? Math.min(100, Math.round((hu / hm) * 100)) : 0;

  const pCpu = getMeasurement(procCpu);
  const sCpu = getMeasurement(sysCpu);
  const gcCount = getMeasurement(gcPause, 'COUNT');
  const gcTotal = getMeasurement(gcPause, 'TOTAL_TIME');
  const gcMax = getMeasurement(gcPause, 'MAX');

  return {
    online: true,
    fetchedAt,
    heapUsedMb: hu,
    heapMaxMb: hm,
    heapCommittedMb: hc,
    heapPct,
    nonHeapUsedMb: nhu,
    gcPauseCount: gcCount !== undefined ? Math.round(gcCount) : undefined,
    gcPauseTotalSec: gcTotal !== undefined ? Number(gcTotal.toFixed(3)) : undefined,
    gcPauseMaxMs: gcMax !== undefined ? Number((gcMax * 1000).toFixed(1)) : undefined,
    processCpuPct: pCpu !== undefined ? Number((pCpu * 100).toFixed(1)) : undefined,
    systemCpuPct: sCpu !== undefined ? Number((sCpu * 100).toFixed(1)) : undefined,
    uptimeSec: getMeasurement(uptime) !== undefined ? Math.round(getMeasurement(uptime)!) : undefined,
  };
}

export function parseClassHistogramOutput(
  raw: string,
  maxEntries = 100
): { entries: ClassHistogramEntry[]; totalMb?: number } {
  const entries: ClassHistogramEntry[] = [];
  let totalMb: number | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+):\s+(\d+)\s+(\d+)\s+(\S+)/);
    if (m && entries.length < maxEntries) {
      entries.push({
        rank: Number(m[1]),
        instances: Number(m[2]),
        bytesMb: toMb(Number(m[3])),
        className: m[4],
      });
    }
    const totM = line.match(/^\s*Total\s+\d+\s+(\d+)/);
    if (totM) totalMb = toMb(Number(totM[1]));
  }
  return { entries, totalMb };
}

export async function captureClassHistogram(
  appHints: string[],
  preferredPid?: string,
  workspaceIdentity?: WorkspaceJvmIdentity
): Promise<ClassHistogramReport> {
  const capturedAt = new Date().toLocaleTimeString();

  let chosen: { pid: string; cmd: string } | undefined;
  if (workspaceIdentity && workspaceIdentity.workspaceRoots.length > 0) {
    const jvms = await discoverWorkspaceSpringJvms(workspaceIdentity, preferredPid);
    if (jvms.length === 0) {
      return {
        ok: false,
        capturedAt,
        entries: [],
        error: await describeMissingLocalJvmError(workspaceIdentity, 'GC.class_histogram'),
      };
    }
    const picked = (preferredPid ? jvms.find((j) => j.pid === preferredPid) : undefined) ?? jvms[0];
    chosen = { pid: picked.pid, cmd: picked.cmd };
  } else {
    let listOut: string;
    try {
      listOut = await execFileAsync('jcmd', ['-l'], 3000);
    } catch (err) {
      return {
        ok: false,
        capturedAt,
        entries: [],
        error: `jcmd unavailable (${err instanceof Error ? err.message : String(err)}).`,
      };
    }

    const lowerHints = appHints.map((h) => h.toLowerCase()).filter(Boolean);
    const candidates = listOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const sp = l.indexOf(' ');
        const pid = sp > 0 ? l.slice(0, sp) : l;
        const cmd = sp > 0 ? l.slice(sp + 1).trim() : '';
        const lc = cmd.toLowerCase();
        let score = 0;
        for (const h of lowerHints) if (lc.includes(h)) score += 10;
        if (lc.includes('plexus') || lc.includes('gradle') || lc.includes('jdt.ls')) score -= 8;
        return { pid, cmd, score };
      })
      .filter((p) => /^\d+$/.test(p.pid) && !p.cmd.includes('jdk.jcmd') && !p.cmd.includes('JCmd') && p.score > 0)
      .sort((a, b) => b.score - a.score);

    if (candidates.length === 0) {
      return { ok: false, capturedAt, entries: [], error: 'No matching local Spring Boot JVM found for this workspace.' };
    }
    chosen = (preferredPid ? candidates.find((c) => c.pid === preferredPid) : undefined) ?? candidates[0];
  }
  const execOpts = {
    timeoutMs: 25000,
    maxBuffer: 32 * 1024 * 1024,
  };
  try {
    // Prefer `-all` first to avoid triggering a disruptive full STW GC pause on large heaps;
    // automatically fall back to plain `GC.class_histogram` if `-all` is unsupported or returns no rows.
    let out = '';
    let parsed: { entries: ClassHistogramEntry[]; totalMb?: number } = { entries: [] };
    try {
      out = await execFileAsync('jcmd', [chosen.pid, 'GC.class_histogram', '-all'], execOpts);
      parsed = parseClassHistogramOutput(out);
    } catch {
      // fall through to plain GC.class_histogram
    }
    if (parsed.entries.length === 0) {
      out = await execFileAsync('jcmd', [chosen.pid, 'GC.class_histogram'], execOpts);
      parsed = parseClassHistogramOutput(out);
    }

    if (parsed.entries.length === 0) {
      const snippet = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(' — ');
      return {
        ok: false,
        capturedAt,
        pid: chosen.pid,
        processName: chosen.cmd || `PID ${chosen.pid}`,
        entries: [],
        error: snippet
          ? `jcmd GC.class_histogram returned no classes for PID ${chosen.pid}: ${snippet}`
          : `jcmd GC.class_histogram returned empty output for PID ${chosen.pid}.`,
      };
    }

    const dumpFilePath = writeTempArtifact(`heap-histogram-pid${chosen.pid}`, 'txt', out);
    return {
      ok: true,
      capturedAt,
      pid: chosen.pid,
      processName: chosen.cmd || `PID ${chosen.pid}`,
      totalMb: parsed.totalMb,
      dumpFilePath,
      entries: parsed.entries,
    };
  } catch (err) {
    return {
      ok: false,
      capturedAt,
      pid: chosen.pid,
      processName: chosen.cmd,
      entries: [],
      error: `GC.class_histogram failed for PID ${chosen.pid} (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

export function formatMemoryAiContext(pulse?: LiveMemoryPulse, hist?: ClassHistogramReport): string {
  const lines: string[] = [];
  if (pulse && pulse.online) {
    lines.push(
      `JVM Memory (${pulse.fetchedAt}): Heap=${pulse.heapUsedMb}/${pulse.heapMaxMb} MB (${pulse.heapPct}%, committed=${pulse.heapCommittedMb} MB) | NonHeap=${pulse.nonHeapUsedMb} MB`
    );
    const extras: string[] = [];
    if (pulse.gcPauseCount !== undefined) {
      extras.push(`GC pauses=${pulse.gcPauseCount} (total=${pulse.gcPauseTotalSec ?? 0}s, max=${pulse.gcPauseMaxMs ?? 0}ms)`);
    }
    if (pulse.processCpuPct !== undefined) extras.push(`processCPU=${pulse.processCpuPct}%`);
    if (pulse.uptimeSec !== undefined) extras.push(`uptime=${pulse.uptimeSec}s`);
    if (extras.length) lines.push(extras.join(' | '));
  }
  if (hist && hist.ok) {
    lines.push(`Heap Class Histogram (PID ${hist.pid}, total=${hist.totalMb ?? '?'} MB):`);
    for (const e of hist.entries.slice(0, 10)) {
      lines.push(`- #${e.rank} ${e.className}: ${e.bytesMb} MB (${e.instances.toLocaleString()} instances)`);
    }
  }
  return lines.join('\n');
}
