import { execFileAsync } from '../utils/exec';
import { writeTempArtifact } from '../utils/tempFileStore';
import { fetchMetricDetail } from './actuatorClient';
import { fetchLiveMemoryPulse, LiveMemoryPulse } from './memoryInspector';
import {
  describeMissingLocalJvmError,
  discoverWorkspaceSpringJvms,
  LocalPortOwnershipResult,
  verifyActuatorMatchesWorkspace,
  verifyLocalPortOwnership,
  WorkspaceJvmIdentity,
} from '../runtime/workspaceJvmMatcher';
import { parseJcmdCommandOutput, ParsedJcmdOutput } from './jcmdOutputParser';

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

function parseJvmByteSizeToMb(rawVal: string): number | undefined {
  const m = rawVal.trim().match(/^(\d+)([kKmMgG]?)$/);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = m[2].toLowerCase();
  if (unit === 'g') return Math.round(n * 1024);
  if (unit === 'm') return Math.round(n);
  if (unit === 'k') return Math.max(1, Math.round(n / 1024));
  return Math.round(n / (1024 * 1024));
}

function parseJvmStackSizeToKb(rawVal: string): number | undefined {
  const m = rawVal.trim().match(/^(\d+)([kKmMgG]?)$/);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  const unit = m[2].toLowerCase();
  if (unit === 'g') return Math.round(n * 1024 * 1024);
  if (unit === 'm') return Math.round(n * 1024);
  if (unit === 'k' || unit === '') return Math.round(n);
  return undefined;
}

export function parseVmFlagsOutput(
  raw: string,
  extraJvmArgs: string[] = []
): {
  flags: JvmFlagEntry[];
  gcAlgorithm?: string;
  maxHeapFlagMb?: number;
  initialHeapFlagMb?: number;
  threadStackSizeKb?: number;
} {
  const flags: JvmFlagEntry[] = [];
  const seenNames = new Set<string>();
  let gcAlgorithm: string | undefined;
  let maxHeapFlagMb: number | undefined;
  let initialHeapFlagMb: number | undefined;
  let threadStackSizeKb: number | undefined;

  const recordFlag = (rawTok: string, name: string, value: string): void => {
    const dedupKey = name.toLowerCase();
    if (seenNames.has(dedupKey)) return;
    seenNames.add(dedupKey);
    flags.push({ raw: rawTok, name, value, category: classifyVmFlag(name) });

    if (value === 'true') {
      if (name === 'UseG1GC') gcAlgorithm = 'G1GC';
      else if (name === 'UseZGC') gcAlgorithm = 'ZGC';
      else if (name === 'UseShenandoahGC') gcAlgorithm = 'ShenandoahGC';
      else if (name === 'UseParallelGC') gcAlgorithm = 'ParallelGC';
      else if (name === 'UseSerialGC') gcAlgorithm = 'SerialGC';
    }
    if (name === 'MaxHeapSize' && /^\d+$/.test(value)) {
      maxHeapFlagMb = Math.round(Number(value) / (1024 * 1024));
    } else if (name === 'Xmx') {
      maxHeapFlagMb = maxHeapFlagMb ?? parseJvmByteSizeToMb(value);
    }
    if (name === 'InitialHeapSize' && /^\d+$/.test(value)) {
      initialHeapFlagMb = Math.round(Number(value) / (1024 * 1024));
    } else if (name === 'Xms') {
      initialHeapFlagMb = initialHeapFlagMb ?? parseJvmByteSizeToMb(value);
    }
    if (name === 'ThreadStackSize' && /^\d+$/.test(value)) {
      const parsed = Number(value);
      if (parsed > 0) threadStackSizeKb = parsed;
    } else if (name === 'Xss') {
      threadStackSizeKb = threadStackSizeKb ?? parseJvmStackSizeToKb(value);
    }
  };

  const ingestFlagToken = (tok: string): void => {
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
      if (name) recordFlag(tok, name, value);
    } else if (/^-Xm[xs]\d+[kKmMgG]?$/.test(tok)) {
      recordFlag(tok, tok.slice(1, 4), tok.slice(4));
    } else if (/^-Xss\d+[kKmMgG]?$/.test(tok)) {
      recordFlag(tok, 'Xss', tok.slice(4));
    } else if (tok.startsWith('-X') && tok.length > 2) {
      recordFlag(tok, tok, '');
    }
  };

  // 1. Parse standard `VM.flags` space-separated tokens (`-XX:...`, `-Xmx...`, `-X...`)
  const lines = raw.split(/\r?\n/).filter((l) => !/^\d+:$/.test(l.trim()));
  const tokenStream = lines
    .join(' ')
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.startsWith('-XX:') || tok.startsWith('-Xm') || tok.startsWith('-X'));

  for (const tok of tokenStream) {
    ingestFlagToken(tok);
  }

  // 2. Fallback: parse tabular `VM.flags -all` lines (`bool UseG1GC = true {product} {ergonomic}`)
  if (flags.length === 0) {
    const tabularRe =
      /^\s*(?:bool|int|intx|uint|uintx|uint64_t|size_t|double|ccstr|ccstrlist)\s+([A-Za-z0-9_]+)\s*:?=\s*(.*?)\s+\{[^}]+\}\s+\{([^}]+)\}\s*$/;
    for (const line of lines) {
      const m = line.match(tabularRe);
      if (!m) continue;
      const [, name, valRaw, origin] = m;
      const originLower = origin.toLowerCase();
      // Keep non-default active flags (command line, ergonomic, manageable, attach, environment, config)
      if (originLower === 'default') continue;
      const value = valRaw.trim();
      const rawFlag =
        value === 'true'
          ? `-XX:+${name}`
          : value === 'false'
            ? `-XX:-${name}`
            : `-XX:${name}=${value}`;
      recordFlag(rawFlag, name, value);
    }
  }

  // 3. Merge explicit `-XX:` / `-X` flags from `VM.command_line` / process args if missing
  for (const arg of extraJvmArgs) {
    if (arg.startsWith('-XX:') || arg.startsWith('-X')) {
      ingestFlagToken(arg);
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
    const rawVal = t
      .slice(eq + 1)
      .trim()
      .replace(/\\:/g, ':')
      .replace(/\\=/g, '=')
      .replace(/\\\\/g, '\\');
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

    // JDK 21–25 G1GC: garbage-first heap total reserved 4194304K, committed 262144K, used 98432K [0x...]
    const g1Jdk21M = t.match(
      /^([a-zA-Z0-9 _-]+?)\s+total\s+reserved\s+(\d+)([KMG]B?),?\s+committed\s+(\d+)([KMG]B?),?\s+used\s+(\d+)([KMG]B?)/i
    );
    if (g1Jdk21M) {
      regions.push({
        name: g1Jdk21M[1].trim(),
        maxKb: parseSizeToKb(g1Jdk21M[2], g1Jdk21M[3]),
        committedKb: parseSizeToKb(g1Jdk21M[4], g1Jdk21M[5]),
        usedKb: parseSizeToKb(g1Jdk21M[6], g1Jdk21M[7]),
        rawLine: t,
      });
      continue;
    }

    // JDK 8–17 G1GC / Parallel / Serial: garbage-first heap total 262144K, used 98432K [0x..., 0x...)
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

    // Metaspace / class space across JDK 8–25+ (JDK 8–15 includes `capacity <N>K,` between used and committed)
    const metaM = t.match(
      /^(Metaspace|class space|compressed class space)\s+used\s+(\d+)([KMG]B?)(?:,?\s+capacity\s+\d+[KMG]B?)?,?\s+committed\s+(\d+)([KMG]B?)(?:,?\s+reserved\s+(\d+)([KMG]B?))?/i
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

    // ZGC / Shenandoah: ZHeap used 120M, capacity 256M, max capacity 2048M
    const zM = t.match(
      /^(ZHeap|Shenandoah|ZGC[^,]*)\s+used\s+(\d+)([KMG]B?),?\s+capacity\s+(\d+)([KMG]B?)(?:,?\s+max capacity\s+(\d+)([KMG]B?))?/i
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
  // Matches both segmented (`CodeHeap 'non-profiled nmethods':`) and non-segmented (`CodeCache:`)
  const re =
    /(?:CodeHeap\s+'([^']+)'|(CodeCache)):\s+size=(\d+)([KMG]B?)\s+used=(\d+)([KMG]B?)\s+max_used=(\d+)([KMG]B?)\s+free=(\d+)([KMG]B?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const name = m[1] || m[2];
    const sizeKb = parseSizeToKb(m[3], m[4]);
    const usedKb = parseSizeToKb(m[5], m[6]);
    const maxUsedKb = parseSizeToKb(m[7], m[8]);
    const freeKb = parseSizeToKb(m[9], m[10]);
    pools.push({
      name,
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
    if (!t || t.startsWith('ClassLoader') || t.startsWith('+') || /^\d+:$/.test(t)) continue;
    const totM = t.match(/^Total\s*=\s*\d+\s+(\d+)/i);
    if (totM) {
      totalClasses = Number(totM[1]);
      continue;
    }
    // Supports JDK 8 (6 cols: ClassLoader Parent Classes ChunkSz BlockSz Type)
    // and JDK 11–25+ (7 cols: ClassLoader Parent CLD* Classes ChunkSz BlockSz Type), with `0x...`, `<none>`, or `-`
    const ptr = '(?:0x[0-9a-f]+|<[^>]+>|-)';
    const m = t.match(
      new RegExp(`^${ptr}\\s+(${ptr})\\s+(?:${ptr}\\s+)?(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(.+)$`, 'i')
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
  const totM = raw.match(/Total:\s+reserved=(\d+)([KMG]B?),\s+committed=(\d+)([KMG]B?)/i);
  if (totM) {
    totalReservedKb = parseSizeToKb(totM[1], totM[2]);
    totalCommittedKb = parseSizeToKb(totM[3], totM[4]);
  }
  const categories: JvmNativeMemoryCategory[] = [];
  const catRe = /^-\s+([A-Za-z0-9 _-]+?)\s+\(reserved=(\d+)([KMG]B?),\s+committed=(\d+)([KMG]B?)/gm;
  let m: RegExpExecArray | null;
  while ((m = catRe.exec(raw)) !== null) {
    categories.push({
      category: m[1].trim(),
      reservedKb: parseSizeToKb(m[2], m[3]),
      committedKb: parseSizeToKb(m[4], m[5]),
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

interface ActuatorEnvPayload {
  propertySources?: Array<{ name: string; properties?: Record<string, { value?: unknown }> }>;
}

async function fetchActuatorEnvAndSystemProperties(
  actuatorBaseUrl: string,
  authHeader?: string
): Promise<{ env?: ActuatorEnvPayload; sysProps: JvmSysPropEntry[] }> {
  if (!actuatorBaseUrl) return { sysProps: [] };
  const base = actuatorBaseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (authHeader) headers.Authorization = authHeader;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(`${base}/env`, { headers, signal: controller.signal });
    if (!res.ok) return { sysProps: [] };
    const data = (await res.json()) as ActuatorEnvPayload;
    const sysSrc = (data.propertySources ?? []).find((s) => s.name === 'systemProperties');
    if (!sysSrc?.properties) return { env: data, sysProps: [] };
    const out: JvmSysPropEntry[] = [];
    for (const [key, entry] of Object.entries(sysSrc.properties)) {
      const redacted = SENSITIVE_PROP_RE.test(key);
      out.push({
        key,
        value: redacted ? '•••••••• (redacted)' : String(entry?.value ?? ''),
        redacted,
      });
    }
    return { env: data, sysProps: out.sort((a, b) => a.key.localeCompare(b.key)) };
  } catch {
    return { sysProps: [] };
  } finally {
    clearTimeout(timer);
  }
}

export interface JvmSnapshotOptions {
  /**
   * 'full' (default) runs all jcmd & Actuator queries.
   * 'pulse' reuses immutable per-PID metadata from `previousSnapshot` and only refreshes
   * dynamic live metrics so multi-second live watch loops stay lightweight.
   */
  mode?: 'full' | 'pulse';
  previousSnapshot?: LiveJvmSnapshot;
  /** In pulse mode, refresh GC.heap_info and (if enabled) Native Memory summary. */
  includeHeapRegions?: boolean;
  /** In pulse mode, refresh Compiler.codecache (and classloader stats when Actuator is absent). */
  includeRuntimeStats?: boolean;
}

/**
 * Fetches a comprehensive live JVM snapshot combining workspace-isolated `jcmd` diagnostics
 * and workspace-verified Spring Boot Actuator JVM metrics.
 */
export async function fetchLiveJvmSnapshot(
  actuatorBaseUrl: string,
  authHeader: string | undefined,
  workspaceIdentity: WorkspaceJvmIdentity,
  preferredPid?: string,
  options?: JvmSnapshotOptions
): Promise<LiveJvmSnapshot> {
  const fetchedAt = new Date().toLocaleTimeString();
  const isPulse = options?.mode === 'pulse';
  const prev = options?.previousSnapshot;

  const effectiveIdentity: WorkspaceJvmIdentity =
    actuatorBaseUrl && !workspaceIdentity.actuatorUrl
      ? { ...workspaceIdentity, actuatorUrl: actuatorBaseUrl }
      : workspaceIdentity;

  // Strictly verify local port ownership BEFORE touching Actuator so apps running in other IDEs/windows are never scraped
  const [jvms, portCheck] = await Promise.all([
    discoverWorkspaceSpringJvms(effectiveIdentity, preferredPid).catch(() => []),
    actuatorBaseUrl
      ? verifyLocalPortOwnership(actuatorBaseUrl, effectiveIdentity, preferredPid).catch(
          (): LocalPortOwnershipResult => ({
            isLocalhost: true,
            ownedByWorkspace: false,
            reason: 'Port ownership verification failed',
          })
        )
      : Promise.resolve<LocalPortOwnershipResult>({
          isLocalhost: false,
          ownedByWorkspace: false,
          reason: 'No Actuator URL configured',
        }),
  ]);

  const chosen = (preferredPid ? jvms.find((j) => j.pid === preferredPid) : undefined) ?? jvms[0];
  // Never mix Actuator metrics from a different PID into a workspace JVM's snapshot
  const actuatorPidMismatch = Boolean(
    chosen && portCheck.listeningPid && portCheck.listeningPid !== chosen.pid
  );
  const allowActuator = Boolean(actuatorBaseUrl && portCheck.ownedByWorkspace && !actuatorPidMismatch);

  const [memoryPulse, actuatorExtras] = allowActuator
    ? await Promise.all([
        fetchLiveMemoryPulse(actuatorBaseUrl, authHeader).catch(() => undefined),
        fetchActuatorJvmExtras(actuatorBaseUrl, authHeader).catch(
          (): ActuatorJvmExtras => ({ bufferPools: [], memoryPools: [] })
        ),
      ])
    : [undefined, { bufferPools: [], memoryPools: [] } as ActuatorJvmExtras];

  const hasActuator = Boolean(memoryPulse?.online);

  if (!chosen) {
    if (hasActuator && memoryPulse) {
      const canReuseActuatorMeta =
        isPulse && prev?.online && prev.source === 'actuator' && prev.systemProperties.length > 0;
      let actSysProps: JvmSysPropEntry[];
      if (canReuseActuatorMeta) {
        actSysProps = prev.systemProperties;
      } else {
        const { env, sysProps } = await fetchActuatorEnvAndSystemProperties(
          actuatorBaseUrl,
          authHeader
        );
        // Secondary identity verification via /actuator/env (catches Windows / container / non-lsof foreign apps)
        if (env) {
          const matchCheck = verifyActuatorMatchesWorkspace({ online: true, env }, workspaceIdentity);
          if (!matchCheck.matches) {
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
              error: `Ignored Actuator at ${actuatorBaseUrl}: ${matchCheck.reason}. Start this workspace's Spring Boot app to inspect its JVM.`,
            };
          }
        }
        actSysProps = sysProps;
      }
      const jdkVersion = canReuseActuatorMeta
        ? prev.jdkVersion
        : actSysProps.find((p) => p.key === 'java.version')?.value;
      const vmName = canReuseActuatorMeta
        ? prev.vmName
        : actSysProps.find((p) => p.key === 'java.vm.name')?.value;
      const vmVendor = canReuseActuatorMeta
        ? prev.vmVendor
        : actSysProps.find((p) => p.key === 'java.vm.vendor')?.value;
      return {
        online: true,
        fetchedAt,
        source: 'actuator',
        jdkVersion,
        vmName,
        vmVendor,
        uptimeSec: memoryPulse.uptimeSec,
        jvmArgs: [],
        classPathCount: 0,
        flags: [],
        systemProperties: actSysProps,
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
      error: !portCheck.ownedByWorkspace && portCheck.isLocalhost
        ? `No running JVM detected for this workspace (${portCheck.reason}). Start this workspace's Spring Boot app to inspect its JVM.`
        : 'No running JVM detected for this workspace window. Start your Spring Boot app to inspect live Heap, GC, VM Flags, ClassLoaders, JIT CodeCache, and System Properties.',
    };
  }

  const runSafeJcmd = (args: string[], timeoutMs = 6000): Promise<string> =>
    execFileAsync('jcmd', [chosen.pid, ...args], {
      timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    }).catch(() => '');

  // Lightweight pulse mode: reuse immutable per-PID metadata and only re-query changing telemetry
  if (isPulse && prev?.online && prev.pid === chosen.pid) {
    const needUptime = !hasActuator || memoryPulse?.uptimeSec === undefined;
    const needHeap = !hasActuator || Boolean(options?.includeHeapRegions);
    const needNmt = Boolean(options?.includeHeapRegions && prev.nativeMemory.enabled);
    const needCodeCache = Boolean(options?.includeRuntimeStats);
    const needClassLoaders = Boolean(options?.includeRuntimeStats && !hasActuator);

    const [uptimeOut, heapOut, codeCacheOut, nmtOut, clOut] = await Promise.all([
      needUptime ? runSafeJcmd(['VM.uptime'], 4000) : Promise.resolve(''),
      needHeap ? runSafeJcmd(['GC.heap_info'], 4500) : Promise.resolve(''),
      needCodeCache ? runSafeJcmd(['Compiler.codecache'], 4500) : Promise.resolve(''),
      needNmt ? runSafeJcmd(['VM.native_memory', 'summary'], 4500) : Promise.resolve(''),
      needClassLoaders ? runSafeJcmd(['VM.classloader_stats'], 5500) : Promise.resolve(''),
    ]);

    const uptimeSec =
      memoryPulse?.uptimeSec ??
      (uptimeOut ? parseVmUptimeOutput(uptimeOut) : undefined) ??
      prev.uptimeSec;
    const heapRegions = heapOut ? parseHeapInfoOutput(heapOut) : prev.heapRegions;
    const codeCache = codeCacheOut ? parseCodeCacheOutput(codeCacheOut) : prev.codeCache;
    const nativeMemory = nmtOut ? parseNativeMemoryOutput(nmtOut) : prev.nativeMemory;
    const clStats = clOut ? parseClassLoaderStatsOutput(clOut) : undefined;

    return {
      ...prev,
      online: true,
      fetchedAt,
      source: hasActuator ? 'jcmd+actuator' : 'jcmd',
      uptimeSec,
      memoryPulse: hasActuator ? memoryPulse : undefined,
      memoryPools: hasActuator ? actuatorExtras.memoryPools : prev.memoryPools,
      heapRegions,
      rawHeapInfo: heapOut.trim() || prev.rawHeapInfo,
      codeCache,
      classLoaders: clStats ? clStats.loaders : prev.classLoaders,
      totalLoadedClasses:
        clStats?.totalClasses ?? actuatorExtras.loadedClasses ?? prev.totalLoadedClasses,
      unloadedClasses: actuatorExtras.unloadedClasses ?? prev.unloadedClasses,
      liveThreadCount: actuatorExtras.liveThreads ?? prev.liveThreadCount,
      daemonThreadCount: actuatorExtras.daemonThreads ?? prev.daemonThreadCount,
      peakThreadCount: actuatorExtras.peakThreads ?? prev.peakThreadCount,
      bufferPools: hasActuator ? actuatorExtras.bufferPools : prev.bufferPools,
      nativeMemory,
      availableJvms: jvms.map((j) => ({ pid: j.pid, cmd: j.cmd, matchReason: j.matchReason })),
    };
  }

  // Run jcmd in small batches of 3 (instead of 9 concurrent attaches) to avoid HotSpot Attach Listener contention/timeouts
  const [verOut, uptimeOut, cmdLineOut] = await Promise.all([
    runSafeJcmd(['VM.version']),
    runSafeJcmd(['VM.uptime']),
    runSafeJcmd(['VM.command_line']),
  ]);
  const [flagsOutPrimary, propsOut, heapOut] = await Promise.all([
    runSafeJcmd(['VM.flags']),
    runSafeJcmd(['VM.system_properties']),
    runSafeJcmd(['GC.heap_info']),
  ]);
  const [codeCacheOut, clOut, nmtOut] = await Promise.all([
    runSafeJcmd(['Compiler.codecache']),
    runSafeJcmd(['VM.classloader_stats'], 6500),
    runSafeJcmd(['VM.native_memory', 'summary']),
  ]);

  const ver = parseVmVersionOutput(verOut);
  const uptimeSec = parseVmUptimeOutput(uptimeOut) ?? memoryPulse?.uptimeSec;
  const cmdLine = parseVmCommandLineOutput(cmdLineOut);

  // If VM.flags returned nothing (e.g. transient attach timeout), retry with `VM.flags -all` and also merge `ps` args
  let flagsOut = flagsOutPrimary;
  if (!flagsOut.trim() || parseVmFlagsOutput(flagsOut).flags.length === 0) {
    const allFlagsOut = await runSafeJcmd(['VM.flags', '-all'], 7000);
    if (allFlagsOut.trim()) flagsOut = allFlagsOut;
  }
  const extraArgs = [...cmdLine.jvmArgs];
  if (extraArgs.length === 0 && process.platform !== 'win32') {
    const psLine = await execFileAsync('ps', ['-p', chosen.pid, '-o', 'args='], 2000).catch(() => '');
    if (psLine.trim()) {
      for (const tok of psLine.trim().split(/\s+/)) {
        if (tok.startsWith('-XX:') || tok.startsWith('-X')) extraArgs.push(tok);
      }
    }
  }
  const parsedFlags = parseVmFlagsOutput(flagsOut, extraArgs);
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
  parsed?: ParsedJcmdOutput;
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
      error: await describeMissingLocalJvmError(workspaceIdentity, `jcmd ${spec.label}`),
    };
  }
  const pid = (preferredPid ? jvms.find((j) => j.pid === preferredPid)?.pid : undefined) ?? jvms[0].pid;
  try {
    const out = await execFileAsync('jcmd', [pid, ...spec.args], {
      timeoutMs: 20000,
      maxBuffer: 32 * 1024 * 1024,
    });
    const filePath = writeTempArtifact(`jcmd-${commandId.replace(/[^a-zA-Z0-9]+/g, '-')}-pid${pid}`, 'txt', out);
    const parsed = parseJcmdCommandOutput(commandId, out, {
      parseHeapInfoOutput,
      parseClassLoaderStatsOutput,
      parseCodeCacheOutput,
      parseNativeMemoryOutput,
      parseVmFlagsOutput,
      decodeJvmClassName,
    });
    return {
      ok: true,
      commandId,
      pid,
      capturedAt,
      output: out.length > 60_000 ? out.slice(0, 60_000) + '\n\n…(truncated — open full file to view all)' : out,
      parsed,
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
    return { ok: false, message: await describeMissingLocalJvmError(workspaceIdentity, 'GC.run') };
  }
  const pid = (preferredPid ? jvms.find((j) => j.pid === preferredPid)?.pid : undefined) ?? jvms[0].pid;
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
