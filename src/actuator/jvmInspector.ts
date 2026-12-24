import { execFileAsync } from '../utils/exec';
import { writeTempArtifact } from '../utils/tempFileStore';
import { fetchMetricDetail } from './actuatorClient';
import { fetchLiveMemoryPulse, LiveMemoryPulse } from './memoryInspector';
import {
  discoverWorkspaceSpringJvms,
  WorkspaceJvmIdentity,
} from '../runtime/workspaceJvmMatcher';

export interface JvmFlagEntry {
  raw: string;
  name: string;
  value: string;
  category: 'gc' | 'memory' | 'jit' | 'threads' | 'diagnostics' | 'other';
}

export interface JvmSysPropEntry {
  key: string;
  value: string;
  redacted: boolean;
}

export interface JvmHeapRegionInfo {
  name: string;
  usedKb?: number;
  committedKb?: number;
  maxKb?: number;
  rawLine: string;
}

export interface JvmCodeCachePool {
  name: string;
  sizeKb: number;
  usedKb: number;
  maxUsedKb: number;
  freeKb: number;
  usedPct: number;
}

export interface JvmClassLoaderEntry {
  classLoader: string;
  parent: string;
  classes: number;
  chunkKb: number;
  blockKb: number;
}

export interface JvmNativeMemoryCategory {
  category: string;
  reservedKb: number;
  committedKb: number;
}

export interface JvmNativeMemorySummary {
  enabled: boolean;
  totalReservedKb?: number;
  totalCommittedKb?: number;
  categories: JvmNativeMemoryCategory[];
  note?: string;
}

export interface JvmBufferPoolMetric {
  id: string;
  usedMb: number;
  capacityMb?: number;
  count?: number;
}

export interface JvmMemoryPoolMetric {
  id: string;
  area: 'heap' | 'nonheap';
  usedMb: number;
  committedMb?: number;
  maxMb?: number;
  usedPct?: number;
}

export interface LiveJvmSnapshot {
  online: boolean;
  fetchedAt: string;
  source: 'jcmd+actuator' | 'jcmd' | 'actuator' | 'offline';
  pid?: string;
  processName?: string;
  matchReason?: string;
  jdkVersion?: string;
  vmName?: string;
  vmVendor?: string;
  uptimeSec?: number;
  gcAlgorithm?: string;
  maxHeapFlagMb?: number;
  initialHeapFlagMb?: number;
  threadStackSizeKb?: number;
  javaCommand?: string;
  jvmArgs: string[];
  classPathCount: number;
  flags: JvmFlagEntry[];
  systemProperties: JvmSysPropEntry[];
  memoryPulse?: LiveMemoryPulse;
  memoryPools: JvmMemoryPoolMetric[];
  heapRegions: JvmHeapRegionInfo[];
  rawHeapInfo?: string;
  codeCache: JvmCodeCachePool[];
  classLoaders: JvmClassLoaderEntry[];
  totalLoadedClasses?: number;
  unloadedClasses?: number;
  liveThreadCount?: number;
  daemonThreadCount?: number;
  peakThreadCount?: number;
  bufferPools: JvmBufferPoolMetric[];
  nativeMemory: JvmNativeMemorySummary;
  availableJvms: Array<{ pid: string; cmd: string; matchReason: string }>;
  error?: string;
}

export const ALLOWED_JCMD_COMMANDS: ReadonlyArray<{
  id: string;
  label: string;
  args: string[];
  description: string;
}> = [
  { id: 'GC.heap_info', label: 'GC.heap_info', args: ['GC.heap_info'], description: 'Live heap regions, Metaspace, and compressed class space' },
  { id: 'VM.info', label: 'VM.info', args: ['VM.info'], description: 'Full JVM, OS, CPU, container cgroup limits, and memory summary' },
  { id: 'VM.metaspace', label: 'VM.metaspace', args: ['VM.metaspace'], description: 'Detailed Metaspace arena & chunk usage' },
  { id: 'VM.classloader_stats', label: 'VM.classloader_stats', args: ['VM.classloader_stats'], description: 'All loaded ClassLoaders and class counts' },
  { id: 'Compiler.codecache', label: 'Compiler.codecache', args: ['Compiler.codecache'], description: 'JIT CodeCache segmented memory pools' },
  { id: 'Compiler.queue', label: 'Compiler.queue', args: ['Compiler.queue'], description: 'Pending C1/C2 JIT compilation queue' },
  { id: 'VM.native_memory', label: 'VM.native_memory summary', args: ['VM.native_memory', 'summary'], description: 'Native Memory Tracking (NMT) summary' },
  { id: 'VM.flags', label: 'VM.flags -all', args: ['VM.flags', '-all'], description: 'All ergonomic and user-configured JVM flags' },
  { id: 'Thread.print', label: 'Thread.print -l', args: ['Thread.print', '-l'], description: 'Full JVM thread dump including ownable synchronizers' },
  { id: 'GC.class_histogram', label: 'GC.class_histogram', args: ['GC.class_histogram'], description: 'Live heap object histogram by class' },
];

const SENSITIVE_PROP_RE =
  /(?:password|passwd|secret|token|api[_.-]?key|auth|credential|private[_.-]?key|cookie|jwt|access[_.-]?key)/i;

/**
 * Decodes JVM internal class descriptors (e.g. `[B` -> `byte[]`, `[Ljava.lang.String;` -> `java.lang.String[]`).
 */
export function decodeJvmClassName(raw: string): string {
  const s = raw.trim();
  let dims = 0;
  let i = 0;
  while (i < s.length && s[i] === '[') {
    dims++;
    i++;
  }
  if (dims === 0) return s;
  const rest = s.slice(i);
  const suffix = '[]'.repeat(dims);
  const primMap: Record<string, string> = {
    B: 'byte',
    C: 'char',
    D: 'double',
    F: 'float',
    I: 'int',
    J: 'long',
    S: 'short',
    Z: 'boolean',
  };
  if (rest.length === 1 && primMap[rest]) {
    return primMap[rest] + suffix;
  }
  if (rest.startsWith('L') && rest.endsWith(';')) {
    return rest.slice(1, -1) + suffix;
  }
  return s;
}

export function parseVmVersionOutput(raw: string): {
  jdkVersion?: string;
  vmName?: string;
  vmVendor?: string;
} {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\d+:$/.test(l));
  let vmName: string | undefined;
  let jdkVersion: string | undefined;
  let vmVendor: string | undefined;

  for (const line of lines) {
    if (!vmName && /VM|HotSpot|OpenJDK|Graal|Zulu|Corretto|Temurin|J9/i.test(line)) {
      vmName = line;
    }
    const verM = line.match(/\bJDK\s+([\w.+_-]+)/i) || line.match(/version\s+([\d._+a-zA-Z-]+)/i);
    if (verM && !jdkVersion) {
      jdkVersion = verM[1];
    }
    if (!vmVendor && /\(([^)]+)\)/.test(line)) {
      const m = line.match(/\(([^)]+)\)/);
      if (m?.[1]) vmVendor = m[1];
    }
  }
  return { jdkVersion, vmName, vmVendor };
}

export function parseVmUptimeOutput(raw: string): number | undefined {
  const m = raw.match(/([\d.]+)\s*s\b/);
  return m ? Math.round(Number(m[1])) : undefined;
}

export function parseVmCommandLineOutput(raw: string): {
  jvmArgs: string[];
  javaCommand?: string;
  classPathCount: number;
} {
  let jvmArgs: string[] = [];
  let javaCommand: string | undefined;
  let classPathCount = 0;

  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('jvm_args:')) {
      const rest = t.slice('jvm_args:'.length).trim();
      jvmArgs = rest ? rest.split(/\s+/).filter(Boolean) : [];
    } else if (t.startsWith('java_command:')) {
      javaCommand = t.slice('java_command:'.length).trim();
    } else if (t.startsWith('java_class_path')) {
      const idx = t.indexOf(':');
      const cpVal = idx >= 0 ? t.slice(idx + 1).trim() : '';
      if (cpVal && cpVal !== '(initial)') {
        const sep = cpVal.includes(';') && !cpVal.includes(':') ? ';' : ':';
        classPathCount = cpVal.split(sep).filter(Boolean).length;
      }
    }
  }
  return { jvmArgs, javaCommand, classPathCount };
}

function classifyVmFlag(name: string): JvmFlagEntry['category'] {
  const lower = name.toLowerCase();
  if (/gc|g1|zgc|shenandoah|survivor|tenuring|metaspace|heap|newsize|newratio|maxram|minram|initialram/.test(lower)) {
    if (/gc|g1|zgc|shenandoah|survivor|tenuring|pause/.test(lower)) return 'gc';
    return 'memory';
  }
  if (/heap|ram|memory|compressedoops|directmemory|nmt/.test(lower)) return 'memory';
  if (/compile|codecache|tiered|inline|c1|c2|jit|intrinsic/.test(lower)) return 'jit';
  if (/thread|stack|loom|virtual|parallel|conc|lock|bias/.test(lower)) return 'threads';
  if (/flight|jfr|trace|log|dump|diagnostic|debug|print|unlock|native/.test(lower)) return 'diagnostics';
  return 'other';
}

export function parseVmFlagsOutput(raw: string): {
  flags: JvmFlagEntry[];
  gcAlgorithm?: string;
  maxHeapFlagMb?: number;
  initialHeapFlagMb?: number;
  threadStackSizeKb?: number;
} {
  const tokens = raw
    .split(/\r?\n/)
    .filter((l) => !/^\d+:$/.test(l.trim()))
    .join(' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.startsWith('-XX:') || tok.startsWith('-Xm') || tok.startsWith('-X'));

  const flags: JvmFlagEntry[] = [];
  let gcAlgorithm: string | undefined;
  let maxHeapFlagMb: number | undefined;
  let initialHeapFlagMb: number | undefined;
  let threadStackSizeKb: number | undefined;

  for (const tok of tokens) {
    if (tok.startsWith('-XX:')) {
      const body = tok.slice(4);
      let name = body;
      let value = 'true';
      if (body.startsWith('+')) {
        name = body.slice(1);
        value = 'true';
      } else if (body.startsWith('-')) {
        name = body.slice(1);
        value = 'false';
      } else if (body.includes('=')) {
        const eq = body.indexOf('=');
        name = body.slice(0, eq);
        value = body.slice(eq + 1);
      }
      flags.push({ raw: tok, name, value, category: classifyVmFlag(name) });

      if (value === 'true') {
        if (name === 'UseG1GC') gcAlgorithm = 'G1GC';
        else if (name === 'UseZGC') gcAlgorithm = 'ZGC';
        else if (name === 'UseShenandoahGC') gcAlgorithm = 'ShenandoahGC';
        else if (name === 'UseParallelGC') gcAlgorithm = 'ParallelGC';
        else if (name === 'UseSerialGC') gcAlgorithm = 'SerialGC';
      }
      if (name === 'MaxHeapSize' && /^\d+$/.test(value)) {
        maxHeapFlagMb = Math.round(Number(value) / (1024 * 1024));
      }
      if (name === 'InitialHeapSize' && /^\d+$/.test(value)) {
        initialHeapFlagMb = Math.round(Number(value) / (1024 * 1024));
      }
      if (name === 'ThreadStackSize' && /^\d+$/.test(value)) {
        const parsed = Number(value);
        if (parsed > 0) threadStackSizeKb = parsed;
      }
    } else {
      flags.push({ raw: tok, name: tok, value: '', category: classifyVmFlag(tok) });
    }
  }

  return { flags, gcAlgorithm, maxHeapFlagMb, initialHeapFlagMb, threadStackSizeKb };
}

export function parseSystemPropertiesOutput(raw: string): JvmSysPropEntry[] {
  const out: JvmSysPropEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || /^\d+:$/.test(t)) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const key = t.slice(0, eq).trim();
    const rawVal = t.slice(eq + 1).trim();
    const redacted = SENSITIVE_PROP_RE.test(key);
    out.push({
      key,
      value: redacted ? '•••••••• (redacted)' : rawVal,
      redacted,
    });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

function parseSizeToKb(numStr: string, unit: string): number {
  const n = Number(numStr);
  if (!Number.isFinite(n)) return 0;
  const u = unit.toUpperCase();
  if (u === 'G' || u === 'GB') return Math.round(n * 1024 * 1024);
  if (u === 'M' || u === 'MB') return Math.round(n * 1024);
  if (u === 'K' || u === 'KB') return Math.round(n);
  return Math.round(n / 1024);
}

export function parseHeapInfoOutput(raw: string): JvmHeapRegionInfo[] {
  const regions: JvmHeapRegionInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^\d+:$/.test(t)) continue;

    // Example: garbage-first heap total 262144K, used 98432K [0x..., 0x...)
    const g1M = t.match(/^([a-zA-Z0-9 _-]+?)\s+total\s+(\d+)([KMG]B?),?\s+used\s+(\d+)([KMG]B?)/i);
    if (g1M) {
      regions.push({
        name: g1M[1].trim(),
        committedKb: parseSizeToKb(g1M[2], g1M[3]),
        usedKb: parseSizeToKb(g1M[4], g1M[5]),
        rawLine: t,
      });
      continue;
    }

    // Example: Metaspace used 64120K, committed 65024K, reserved 1114112K
    const metaM = t.match(
      /^(Metaspace|class space|compressed class space)\s+used\s+(\d+)([KMG]B?),?\s+committed\s+(\d+)([KMG]B?)(?:,?\s+reserved\s+(\d+)([KMG]B?))?/i
    );
    if (metaM) {
      regions.push({
        name: metaM[1].trim(),
        usedKb: parseSizeToKb(metaM[2], metaM[3]),
        committedKb: parseSizeToKb(metaM[4], metaM[5]),
        maxKb: metaM[6] ? parseSizeToKb(metaM[6], metaM[7]) : undefined,
        rawLine: t,
      });
      continue;
    }

    // Example: ZHeap used 120M, capacity 256M, max capacity 2048M
    const zM = t.match(
      /^(ZHeap|Shenandoah)\s+used\s+(\d+)([KMG]B?),?\s+capacity\s+(\d+)([KMG]B?)(?:,?\s+max capacity\s+(\d+)([KMG]B?))?/i
    );
    if (zM) {
      regions.push({
        name: zM[1].trim(),
        usedKb: parseSizeToKb(zM[2], zM[3]),
        committedKb: parseSizeToKb(zM[4], zM[5]),
        maxKb: zM[6] ? parseSizeToKb(zM[6], zM[7]) : undefined,
        rawLine: t,
      });
    }
  }
  return regions;
}

export function parseCodeCacheOutput(raw: string): JvmCodeCachePool[] {
  const pools: JvmCodeCachePool[] = [];
  // Example: CodeHeap 'non-profiled nmethods': size=120032Kb used=6421Kb max_used=6421Kb free=113610Kb
  const re =
    /CodeHeap\s+'([^']+)':\s+size=(\d+)Kb\s+used=(\d+)Kb\s+max_used=(\d+)Kb\s+free=(\d+)Kb/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const sizeKb = Number(m[2]);
    const usedKb = Number(m[3]);
    const maxUsedKb = Number(m[4]);
    const freeKb = Number(m[5]);
    pools.push({
      name: m[1],
      sizeKb,
      usedKb,
      maxUsedKb,
      freeKb,
      usedPct: sizeKb > 0 ? Math.min(100, Number(((usedKb / sizeKb) * 100).toFixed(1))) : 0,
    });
  }
  return pools;
}

export function parseClassLoaderStatsOutput(raw: string): {
  loaders: JvmClassLoaderEntry[];
  totalClasses?: number;
} {
  const loaders: JvmClassLoaderEntry[] = [];
  let totalClasses: number | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('ClassLoader') || /^\d+:$/.test(t)) continue;
    const totM = t.match(/^Total\s*=\s*\d+\s+(\d+)/i);
    if (totM) {
      totalClasses = Number(totM[1]);
      continue;
    }
    // Format: 0x0000... 0x0000... 0x0000...  12345  67890123  56789012  org.springframework.boot.loader.launch.LaunchedClassLoader
    const m = t.match(
      /^0x[0-9a-f]+\s+(0x[0-9a-f]+)\s+0x[0-9a-f]+\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/i
    );
    if (m) {
      loaders.push({
        parent: m[1],
        classes: Number(m[2]),
        chunkKb: Math.round(Number(m[3]) / 1024),
        blockKb: Math.round(Number(m[4]) / 1024),
        classLoader: m[5].trim(),
      });
    }
  }
  loaders.sort((a, b) => b.classes - a.classes);
  return { loaders: loaders.slice(0, 40), totalClasses };
}

export function parseNativeMemoryOutput(raw: string): JvmNativeMemorySummary {
  if (/Native memory tracking is not enabled/i.test(raw)) {
    return {
      enabled: false,
      categories: [],
      note: 'Native Memory Tracking is disabled. Start your JVM with -XX:NativeMemoryTracking=summary to inspect native RSS breakdown.',
    };
  }
  let totalReservedKb: number | undefined;
  let totalCommittedKb: number | undefined;
  const totM = raw.match(/Total:\s+reserved=(\d+)KB,\s+committed=(\d+)KB/i);
  if (totM) {
    totalReservedKb = Number(totM[1]);
    totalCommittedKb = Number(totM[2]);
  }
  const categories: JvmNativeMemoryCategory[] = [];
  const catRe = /^-\s+([A-Za-z0-9 _-]+?)\s+\(reserved=(\d+)KB,\s+committed=(\d+)KB\)/gm;
  let m: RegExpExecArray | null;
  while ((m = catRe.exec(raw)) !== null) {
    categories.push({
      category: m[1].trim(),
      reservedKb: Number(m[2]),
      committedKb: Number(m[3]),
    });
  }
  categories.sort((a, b) => b.committedKb - a.committedKb);
  return {
    enabled: categories.length > 0 || totalCommittedKb !== undefined,
    totalReservedKb,
    totalCommittedKb,
    categories,
  };
}

function getMetricValue(data: Record<string, unknown> | undefined): number | undefined {
  if (!data || !Array.isArray(data.measurements)) return undefined;
  const first = (data.measurements as Array<{ value?: number }>)[0];
  return typeof first?.value === 'number' ? first.value : undefined;
}

function bytesToMb(bytes: number | undefined): number | undefined {
  if (bytes === undefined || bytes < 0) return undefined;
  return Number((bytes / (1024 * 1024)).toFixed(1));
}

async function fetchTaggedActuatorMetric(
  baseUrl: string,
  metric: string,
  tag: string,
  authHeader?: string
): Promise<Record<string, unknown> | undefined> {
  const base = baseUrl.replace(/\/+$/, '');
  const url = `${base}/metrics/${encodeURIComponent(metric)}?tag=${encodeURIComponent(tag)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.spring-boot.actuator.v3+json, application/json',
    };
    if (authHeader) headers.Authorization = authHeader;
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) return undefined;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function classifyMemoryPoolArea(poolId: string): 'heap' | 'nonheap' {
  const lower = poolId.toLowerCase();
  if (/metaspace|code\s*cache|codeheap|compressed class/.test(lower)) {
    return 'nonheap';
  }
  return 'heap';
}

interface ActuatorJvmExtras {
  liveThreads?: number;
  daemonThreads?: number;
  peakThreads?: number;
  loadedClasses?: number;
  unloadedClasses?: number;
  bufferPools: JvmBufferPoolMetric[];
  memoryPools: JvmMemoryPoolMetric[];
}

async function fetchActuatorJvmExtras(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<ActuatorJvmExtras> {
  const [live, daemon, peak, loaded, unloaded, bufMem, bufCount, memUsedRoot] = await Promise.all([
    fetchMetricDetail(actuatorBaseUrl, 'jvm.threads.live', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.threads.daemon', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.threads.peak', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.classes.loaded', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.classes.unloaded', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.buffer.memory.used', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.buffer.count', authHeader),
    fetchMetricDetail(actuatorBaseUrl, 'jvm.memory.used', authHeader),
  ]);

  const bufferPools: JvmBufferPoolMetric[] = [];
  const bufUsedBytes = getMetricValue(bufMem);
  const bufCnt = getMetricValue(bufCount);
  if (bufUsedBytes !== undefined) {
    bufferPools.push({
      id: 'NIO Buffers (Direct + Mapped)',
      usedMb: Number((bufUsedBytes / (1024 * 1024)).toFixed(2)),
      count: bufCnt !== undefined ? Math.round(bufCnt) : undefined,
    });
  }

  // Discover individual JVM memory pool IDs (G1 Eden/Survivor/Old Gen, Metaspace, CodeHeap, etc.)
  const memoryPools: JvmMemoryPoolMetric[] = [];
  const availTags = Array.isArray(memUsedRoot?.availableTags)
    ? (memUsedRoot.availableTags as Array<{ tag?: string; values?: string[] }>)
    : [];
  const idTag = availTags.find((t) => t.tag === 'id');
  const poolIds = (idTag?.values ?? []).slice(0, 12);
  if (poolIds.length > 0) {
    const poolResults = await Promise.all(
      poolIds.map(async (id) => {
        const [uRes, cRes, mRes] = await Promise.all([
          fetchTaggedActuatorMetric(actuatorBaseUrl, 'jvm.memory.used', `id:${id}`, authHeader),
          fetchTaggedActuatorMetric(actuatorBaseUrl, 'jvm.memory.committed', `id:${id}`, authHeader),
          fetchTaggedActuatorMetric(actuatorBaseUrl, 'jvm.memory.max', `id:${id}`, authHeader),
        ]);
        const usedMb = bytesToMb(getMetricValue(uRes));
        if (usedMb === undefined) return undefined;
        const committedMb = bytesToMb(getMetricValue(cRes));
        const maxMb = bytesToMb(getMetricValue(mRes));
        const denom = maxMb && maxMb > 0 ? maxMb : committedMb && committedMb > 0 ? committedMb : undefined;
        const usedPct = denom ? Math.min(100, Math.round((usedMb / denom) * 100)) : undefined;
        return {
          id,
          area: classifyMemoryPoolArea(id),
          usedMb,
          committedMb,
          maxMb,
          usedPct,
        } satisfies JvmMemoryPoolMetric;
      })
    );
    for (const p of poolResults) {
      if (p) memoryPools.push(p);
    }
  }

  return {
    liveThreads: getMetricValue(live) !== undefined ? Math.round(getMetricValue(live)!) : undefined,
    daemonThreads: getMetricValue(daemon) !== undefined ? Math.round(getMetricValue(daemon)!) : undefined,
    peakThreads: getMetricValue(peak) !== undefined ? Math.round(getMetricValue(peak)!) : undefined,
    loadedClasses: getMetricValue(loaded) !== undefined ? Math.round(getMetricValue(loaded)!) : undefined,
    unloadedClasses: getMetricValue(unloaded) !== undefined ? Math.round(getMetricValue(unloaded)!) : undefined,
    bufferPools,
    memoryPools,
  };
}

/**
 * Fetches a comprehensive live JVM snapshot combining workspace-isolated `jcmd` diagnostics
 * and Spring Boot Actuator JVM metrics.
 */
export async function fetchLiveJvmSnapshot(
  actuatorBaseUrl: string,
  authHeader: string | undefined,
  workspaceIdentity: WorkspaceJvmIdentity,
  preferredPid?: string
): Promise<LiveJvmSnapshot> {
  const fetchedAt = new Date().toLocaleTimeString();

  const [jvms, memoryPulse, actuatorExtras] = await Promise.all([
    discoverWorkspaceSpringJvms(workspaceIdentity, preferredPid).catch(() => []),
    fetchLiveMemoryPulse(actuatorBaseUrl, authHeader).catch(() => undefined),
    fetchActuatorJvmExtras(actuatorBaseUrl, authHeader).catch(
      (): ActuatorJvmExtras => ({ bufferPools: [], memoryPools: [] })
    ),
  ]);

  const chosen = jvms[0];
  const hasActuator = Boolean(memoryPulse?.online);

  if (!chosen) {
    if (hasActuator && memoryPulse) {
      return {
        online: true,
        fetchedAt,
        source: 'actuator',
        uptimeSec: memoryPulse.uptimeSec,
        jvmArgs: [],
        classPathCount: 0,
        flags: [],
        systemProperties: [],
        memoryPulse,
        memoryPools: actuatorExtras.memoryPools,
        heapRegions: [],
        codeCache: [],
        classLoaders: [],
        totalLoadedClasses: actuatorExtras.loadedClasses,
        unloadedClasses: actuatorExtras.unloadedClasses,
        liveThreadCount: actuatorExtras.liveThreads,
        daemonThreadCount: actuatorExtras.daemonThreads,
        peakThreadCount: actuatorExtras.peakThreads,
        bufferPools: actuatorExtras.bufferPools,
        nativeMemory: { enabled: false, categories: [], note: 'Local jcmd PID not found; showing Actuator JVM telemetry.' },
        availableJvms: [],
      };
    }

    return {
      online: false,
      fetchedAt,
      source: 'offline',
      jvmArgs: [],
      classPathCount: 0,
      flags: [],
      systemProperties: [],
      memoryPools: [],
      heapRegions: [],
      codeCache: [],
      classLoaders: [],
      bufferPools: [],
      nativeMemory: { enabled: false, categories: [] },
      availableJvms: [],
      error:
        'No running JVM detected for this workspace window. Start your Spring Boot app to inspect live Heap, GC, VM Flags, ClassLoaders, JIT CodeCache, and System Properties.',
    };
  }

  const runSafeJcmd = (args: string[], timeoutMs = 3500): Promise<string> =>
    execFileAsync('jcmd', [chosen.pid, ...args], timeoutMs).catch(() => '');

  const [verOut, uptimeOut, cmdLineOut, flagsOut, propsOut, heapOut, codeCacheOut, clOut, nmtOut] =
    await Promise.all([
      runSafeJcmd(['VM.version']),
      runSafeJcmd(['VM.uptime']),
      runSafeJcmd(['VM.command_line']),
      runSafeJcmd(['VM.flags']),
      runSafeJcmd(['VM.system_properties']),
      runSafeJcmd(['GC.heap_info']),
      runSafeJcmd(['Compiler.codecache']),
      runSafeJcmd(['VM.classloader_stats'], 4500),
      runSafeJcmd(['VM.native_memory', 'summary']),
    ]);

  const ver = parseVmVersionOutput(verOut);
  const uptimeSec = parseVmUptimeOutput(uptimeOut) ?? memoryPulse?.uptimeSec;
  const cmdLine = parseVmCommandLineOutput(cmdLineOut);
  const parsedFlags = parseVmFlagsOutput(flagsOut);
  const systemProperties = parseSystemPropertiesOutput(propsOut);
  const heapRegions = parseHeapInfoOutput(heapOut);
  const codeCache = parseCodeCacheOutput(codeCacheOut);
  const clStats = parseClassLoaderStatsOutput(clOut);
  const nativeMemory = parseNativeMemoryOutput(nmtOut);

  const vendorProp = systemProperties.find((p) => p.key === 'java.vm.vendor')?.value;
  const versionProp = systemProperties.find((p) => p.key === 'java.version')?.value;

  return {
    online: true,
    fetchedAt,
    source: hasActuator ? 'jcmd+actuator' : 'jcmd',
    pid: chosen.pid,
    processName: chosen.cmd,
    matchReason: chosen.matchReason,
    jdkVersion: versionProp || ver.jdkVersion,
    vmName: ver.vmName,
    vmVendor: vendorProp || ver.vmVendor,
    uptimeSec,
    gcAlgorithm: parsedFlags.gcAlgorithm,
    maxHeapFlagMb: parsedFlags.maxHeapFlagMb,
    initialHeapFlagMb: parsedFlags.initialHeapFlagMb,
    threadStackSizeKb: parsedFlags.threadStackSizeKb,
    javaCommand: cmdLine.javaCommand,
    jvmArgs: cmdLine.jvmArgs,
    classPathCount: cmdLine.classPathCount,
    flags: parsedFlags.flags,
    systemProperties,
    memoryPulse: hasActuator ? memoryPulse : undefined,
    memoryPools: actuatorExtras.memoryPools,
    heapRegions,
    rawHeapInfo: heapOut.trim() || undefined,
    codeCache,
    classLoaders: clStats.loaders,
    totalLoadedClasses: clStats.totalClasses ?? actuatorExtras.loadedClasses,
    unloadedClasses: actuatorExtras.unloadedClasses,
    liveThreadCount: actuatorExtras.liveThreads,
    daemonThreadCount: actuatorExtras.daemonThreads,
    peakThreadCount: actuatorExtras.peakThreads,
    bufferPools: actuatorExtras.bufferPools,
    nativeMemory,
    availableJvms: jvms.map((j) => ({ pid: j.pid, cmd: j.cmd, matchReason: j.matchReason })),
  };
}

/**
 * Runs an allowlisted read-only `jcmd` diagnostic command against THIS workspace's JVM.
 */
export async function runJvmDiagnosticCommand(
  commandId: string,
  workspaceIdentity: WorkspaceJvmIdentity,
  preferredPid?: string
): Promise<{
  ok: boolean;
  commandId: string;
  pid?: string;
  capturedAt: string;
  output?: string;
  filePath?: string;
  error?: string;
}> {
  const capturedAt = new Date().toLocaleTimeString();
  const spec = ALLOWED_JCMD_COMMANDS.find((c) => c.id === commandId);
  if (!spec) {
    return { ok: false, commandId, capturedAt, error: `Unsupported jcmd command: ${commandId}` };
  }
  const jvms = await discoverWorkspaceSpringJvms(workspaceIdentity, preferredPid);
  if (jvms.length === 0) {
    return {
      ok: false,
      commandId,
      capturedAt,
      error: 'No running JVM found for this workspace window.',
    };
  }
  const pid = jvms[0].pid;
  try {
    const out = await execFileAsync('jcmd', [pid, ...spec.args], {
      timeoutMs: 8000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const filePath = writeTempArtifact(`jcmd-${commandId.replace(/[^a-zA-Z0-9]+/g, '-')}-pid${pid}`, 'txt', out);
    return {
      ok: true,
      commandId,
      pid,
      capturedAt,
      output: out.length > 60_000 ? out.slice(0, 60_000) + '\n\n…(truncated — open full file to view all)' : out,
      filePath,
    };
  } catch (err) {
    return {
      ok: false,
      commandId,
      pid,
      capturedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Triggers a full garbage collection (`jcmd <pid> GC.run`) on THIS workspace's JVM.
 */
export async function triggerJvmGc(
  workspaceIdentity: WorkspaceJvmIdentity,
  preferredPid?: string
): Promise<{ ok: boolean; pid?: string; message: string }> {
  const jvms = await discoverWorkspaceSpringJvms(workspaceIdentity, preferredPid);
  if (jvms.length === 0) {
    return { ok: false, message: 'No running JVM found for this workspace window.' };
  }
  const pid = jvms[0].pid;
  try {
    await execFileAsync('jcmd', [pid, 'GC.run'], 6000);
    return { ok: true, pid, message: `Triggered GC.run on JVM PID ${pid}.` };
  } catch (err) {
    return {
      ok: false,
      pid,
      message: `GC.run failed on PID ${pid}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
