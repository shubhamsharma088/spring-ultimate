import { parseClassHistogramOutput } from './memoryInspector';
import { parseJcmdThreadPrint } from './threadInspector';
import type {
  JvmClassLoaderEntry,
  JvmCodeCachePool,
  JvmFlagEntry,
  JvmHeapRegionInfo,
  JvmNativeMemorySummary,
} from './jvmInspector';

export interface JcmdSummaryPill {
  label: string;
  value: string;
  tone?: 'ok' | 'warn' | 'err' | 'info';
}

export interface JcmdStructuredTable {
  kind: 'table';
  title: string;
  summary: JcmdSummaryPill[];
  columns: string[];
  rows: string[][];
  note?: string;
}

export interface JcmdStructuredCodeCache {
  kind: 'codecache';
  title: string;
  summary: JcmdSummaryPill[];
  pools: JvmCodeCachePool[];
}

export interface JcmdStructuredFlags {
  kind: 'flags';
  title: string;
  summary: JcmdSummaryPill[];
  flags: JvmFlagEntry[];
}

export interface JcmdStructuredThreadItem {
  id: number;
  name: string;
  state: string;
  daemon: boolean;
  lockName?: string;
  lockOwnerName?: string;
  stackLines: string[];
}

export interface JcmdStructuredThreads {
  kind: 'threads';
  title: string;
  summary: JcmdSummaryPill[];
  stateCounts: Record<string, number>;
  blockedCount: number;
  threads: JcmdStructuredThreadItem[];
}

export interface JcmdStructuredSection {
  title: string;
  summary?: string;
  lineCount: number;
  kvPairs: Array<{ key: string; value: string }>;
  body: string;
  defaultOpen?: boolean;
}

export interface JcmdStructuredSections {
  kind: 'sections';
  title: string;
  summary: JcmdSummaryPill[];
  sections: JcmdStructuredSection[];
  note?: string;
}

export type ParsedJcmdOutput =
  | JcmdStructuredTable
  | JcmdStructuredCodeCache
  | JcmdStructuredFlags
  | JcmdStructuredThreads
  | JcmdStructuredSections;

export interface JcmdBaseParsers {
  parseHeapInfoOutput: (raw: string) => JvmHeapRegionInfo[];
  parseClassLoaderStatsOutput: (raw: string) => { loaders: JvmClassLoaderEntry[]; totalClasses?: number };
  parseCodeCacheOutput: (raw: string) => JvmCodeCachePool[];
  parseNativeMemoryOutput: (raw: string) => JvmNativeMemorySummary;
  parseVmFlagsOutput: (raw: string) => { flags: JvmFlagEntry[]; gcAlgorithm?: string; maxHeapFlagMb?: number };
  decodeJvmClassName: (raw: string) => string;
}

function formatKbCompact(kb: number | undefined): string {
  if (kb === undefined || kb === null) return '—';
  if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)} GB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb} KB`;
}

/**
 * Strips the leading `<pid>:` header line emitted by `jcmd`.
 */
function stripPidHeader(raw: string): string {
  const lines = raw.split(/\r?\n/);
  if (lines.length > 0 && /^\s*\d+:\s*$/.test(lines[0])) {
    return lines.slice(1).join('\n');
  }
  return raw;
}

/**
 * Parses HotSpot `VM.info` into collapsible, version-independent sections using its
 * stable `-----  S E C T I O N  -----` banners (works across JDK 8–25 and all OSes).
 */
export function parseVmInfoSections(raw: string): JcmdStructuredSections | undefined {
  const cleaned = stripPidHeader(raw);
  const lines = cleaned.split(/\r?\n/);
  const sections: JcmdStructuredSection[] = [];
  let currentTitle = 'Overview';
  let currentLines: string[] = [];

  const flush = () => {
    const trimmed = currentLines.join('\n').trim();
    if (!trimmed) return;
    const nonEmpty = currentLines.filter((l) => l.trim().length > 0);
    const kvPairs: Array<{ key: string; value: string }> = [];
    for (const l of nonEmpty) {
      const m = l.match(/^\s*([A-Za-z][A-Za-z0-9 _./()-]{1,42})\s*:\s+(.+)$/);
      if (m && kvPairs.length < 24) {
        kvPairs.push({ key: m[1].trim(), value: m[2].trim() });
      }
    }
    sections.push({
      title: currentTitle,
      lineCount: nonEmpty.length,
      kvPairs,
      body: trimmed,
      defaultOpen: /summary|system|process/i.test(currentTitle) && sections.length < 2,
    });
  };

  for (const line of lines) {
    const banner = line.match(/^-{3,}\s+([A-Za-z0-9 ]+?)\s+-{3,}\s*$/);
    if (banner) {
      flush();
      // Normalize spaced-out HotSpot titles like "S U M M A R Y" -> "Summary"
      const rawTitle = banner[1].trim();
      const collapsed = /^(?:[A-Z]\s+){2,}[A-Z]$/.test(rawTitle)
        ? rawTitle.replace(/\s+/g, '')
        : rawTitle;
      currentTitle = collapsed.charAt(0).toUpperCase() + collapsed.slice(1).toLowerCase();
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }
  flush();

  if (sections.length === 0) return undefined;

  const summary: JcmdSummaryPill[] = [
    { label: 'Sections', value: String(sections.length), tone: 'info' },
  ];
  const cpuM = cleaned.match(/CPU:\s*total\s+(\d+)/i);
  if (cpuM) summary.push({ label: 'CPUs', value: cpuM[1], tone: 'info' });
  const memM = cleaned.match(/Memory:\s*[^\n]*physical\s+([0-9]+[KMGkmg]?)/i);
  if (memM) summary.push({ label: 'Physical RAM', value: memM[1], tone: 'info' });
  const cgroupM = cleaned.match(/container\s*\(cgroup\)\s+information:[\s\S]{0,240}?memory_limit_in_bytes:\s*([^\r\n]+)/i);
  if (cgroupM) summary.push({ label: 'Container Limit', value: cgroupM[1].trim(), tone: 'warn' });

  return {
    kind: 'sections',
    title: 'JVM, OS & Container Info (VM.info)',
    summary,
    sections,
  };
}

/**
 * Parses `VM.metaspace` across both JDK 8–11 classic Metaspace and JDK 17–25 Elastic Metaspace (JEP 387).
 */
export function parseMetaspaceSections(raw: string): JcmdStructuredSections | undefined {
  const cleaned = stripPidHeader(raw);
  const lines = cleaned.split(/\r?\n/);
  const summary: JcmdSummaryPill[] = [];

  // Extract headline Usage lines (JDK 17+ "Non-Class:", "Class:", "Both:"; JDK 8-11 "Total Usage - ...")
  for (const line of lines) {
    const elastic = line.match(
      /^\s*(Non-Class|Class|Both):\s+([0-9.]+\s*[KMGTP]?B)\s+capacity,\s+([0-9.]+\s*[KMGTP]?B)\s*\([^)]*\)\s*used/i
    );
    if (elastic) {
      summary.push({
        label: elastic[1],
        value: `${elastic[3]} used / ${elastic[2]} cap`,
        tone: elastic[1] === 'Both' ? 'ok' : 'info',
      });
      continue;
    }
    const classic = line.match(
      /^\s*Total Usage\s*-.*?capacity:\s*([0-9.]+\s*[KMGTP]?B),\s*committed:\s*([0-9.]+\s*[KMGTP]?B),\s*used:\s*([0-9.]+\s*[KMGTP]?B)/i
    );
    if (classic) {
      summary.push({
        label: 'Metaspace',
        value: `${classic[3]} used / ${classic[2]} committed`,
        tone: 'ok',
      });
    }
  }

  const sections: JcmdStructuredSection[] = [];
  let currentTitle = 'Usage & Summary';
  let currentLines: string[] = [];

  const flush = () => {
    const body = currentLines.join('\n').trim();
    if (!body) return;
    const nonEmpty = currentLines.filter((l) => l.trim().length > 0);
    const kvPairs: Array<{ key: string; value: string }> = [];
    for (const l of nonEmpty) {
      const m = l.match(/^\s*([A-Za-z][A-Za-z0-9 _./()-]{1,36}):\s+(.+)$/);
      if (m && kvPairs.length < 20) {
        kvPairs.push({ key: m[1].trim(), value: m[2].trim() });
      }
    }
    sections.push({
      title: currentTitle,
      lineCount: nonEmpty.length,
      kvPairs,
      body,
      defaultOpen: sections.length < 2,
    });
  };

  for (const line of lines) {
    const hdr = line.match(
      /^(Usage|Virtual space|Chunk freelists|MaxMetaspaceSize|CompressedClassSpaceSize|Waste|Internal statistics|Settings|Total Usage)\b([^:]*):?\s*$/i
    );
    if (hdr) {
      flush();
      currentTitle = `${hdr[1]}${hdr[2] || ''}`.trim();
      currentLines = [];
      continue;
    }
    currentLines.push(line);
  }
  flush();

  if (sections.length === 0 && summary.length === 0) return undefined;
  return {
    kind: 'sections',
    title: 'Metaspace Breakdown (VM.metaspace)',
    summary,
    sections,
  };
}

/**
 * Parses `Compiler.queue` into Current compiles + C1/C2 compile queues (handles idle/empty queues cleanly).
 */
export function parseCompilerQueue(raw: string): JcmdStructuredTable | undefined {
  const cleaned = stripPidHeader(raw);
  const lines = cleaned.split(/\r?\n/);
  const rows: string[][] = [];
  let currentQueue = 'Queue';
  let sawQueueHeader = false;
  let emptyQueues = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const hdr = trimmed.match(/^(Current compiles|C1 compile queue|C2 compile queue|[\w ]+compile queue):?$/i);
    if (hdr) {
      currentQueue = hdr[1];
      sawQueueHeader = true;
      continue;
    }
    if (/^Empty$/i.test(trimmed)) {
      emptyQueues++;
      continue;
    }
    // Typical line: "  1423   3       java.lang.String::hashCode (55 bytes)" or "C2: 1423 4 com.acme.Foo::bar (120 bytes)"
    const entryM = trimmed.match(/^(?:(C[12]):\s*)?(\d+)\s+(\d+)\s+([%s!bn\s]*)\s*(\S+.*)$/);
    if (entryM) {
      const queueName = entryM[1] ? `${entryM[1]} compile` : currentQueue;
      const flags = entryM[4].trim();
      rows.push([queueName, entryM[2], `Tier ${entryM[3]}${flags ? ' ' + flags : ''}`, entryM[5].trim()]);
    }
  }

  if (!sawQueueHeader && rows.length === 0) return undefined;

  return {
    kind: 'table',
    title: 'JIT Compilation Queue (Compiler.queue)',
    summary: [
      {
        label: 'Queued / Active',
        value: rows.length === 0 ? 'Idle (0)' : String(rows.length),
        tone: rows.length > 20 ? 'warn' : 'ok',
      },
      ...(emptyQueues > 0 ? [{ label: 'Empty Queues', value: String(emptyQueues), tone: 'info' as const }] : []),
    ],
    columns: ['Queue', 'Compile ID', 'Tier / Flags', 'Method'],
    rows,
    note:
      rows.length === 0
        ? 'JIT compiler queues (C1 & C2) are currently idle — no pending compilations.'
        : undefined,
  };
}

/**
 * Parses any of the 10 curated `jcmd` commands into a structured view model.
 * Returns `undefined` if the JVM/vendor output doesn't match expected structure so the UI
 * automatically falls back to the Raw console view without breaking.
 */
export function parseJcmdCommandOutput(
  commandId: string,
  raw: string,
  parsers: JcmdBaseParsers
): ParsedJcmdOutput | undefined {
  if (!raw || !raw.trim()) return undefined;

  switch (commandId) {
    case 'GC.heap_info': {
      const regions = parsers.parseHeapInfoOutput(raw);
      if (regions.length === 0) return undefined;
      return {
        kind: 'table',
        title: 'Heap & Metaspace Regions (GC.heap_info)',
        summary: [{ label: 'Regions', value: String(regions.length), tone: 'info' }],
        columns: ['Region', 'Used', 'Committed', 'Reserved / Max'],
        rows: regions.map((r) => [
          r.name,
          formatKbCompact(r.usedKb),
          formatKbCompact(r.committedKb),
          formatKbCompact(r.maxKb),
        ]),
      };
    }

    case 'VM.classloader_stats': {
      const stats = parsers.parseClassLoaderStatsOutput(raw);
      if (stats.loaders.length === 0) return undefined;
      return {
        kind: 'table',
        title: 'Loaded ClassLoaders (VM.classloader_stats)',
        summary: [
          { label: 'ClassLoaders', value: String(stats.loaders.length), tone: 'info' },
          ...(stats.totalClasses !== undefined
            ? [{ label: 'Total Classes', value: stats.totalClasses.toLocaleString(), tone: 'ok' as const }]
            : []),
        ],
        columns: ['ClassLoader', 'Parent', 'Classes', 'Chunk', 'Block'],
        rows: stats.loaders.slice(0, 120).map((l) => [
          l.classLoader,
          l.parent,
          l.classes.toLocaleString(),
          formatKbCompact(l.chunkKb),
          formatKbCompact(l.blockKb),
        ]),
      };
    }

    case 'Compiler.codecache': {
      const pools = parsers.parseCodeCacheOutput(raw);
      if (pools.length === 0) return undefined;
      const totalUsedKb = pools.reduce((acc, p) => acc + p.usedKb, 0);
      const totalSizeKb = pools.reduce((acc, p) => acc + p.sizeKb, 0);
      const pct = totalSizeKb > 0 ? ((totalUsedKb / totalSizeKb) * 100).toFixed(1) : '0';
      return {
        kind: 'codecache',
        title: 'JIT CodeCache Pools (Compiler.codecache)',
        summary: [
          { label: 'Pools', value: String(pools.length), tone: 'info' },
          {
            label: 'Total Used',
            value: `${formatKbCompact(totalUsedKb)} / ${formatKbCompact(totalSizeKb)} (${pct}%)`,
            tone: Number(pct) >= 85 ? 'err' : 'ok',
          },
        ],
        pools,
      };
    }

    case 'VM.native_memory': {
      const nmt = parsers.parseNativeMemoryOutput(raw);
      if (!nmt.enabled || nmt.categories.length === 0) {
        return {
          kind: 'table',
          title: 'Native Memory Tracking (VM.native_memory)',
          summary: [{ label: 'NMT', value: 'Disabled', tone: 'warn' }],
          columns: ['Category', 'Committed', 'Reserved'],
          rows: [],
          note:
            nmt.note ||
            'Native Memory Tracking is not enabled. Start your JVM with -XX:NativeMemoryTracking=summary.',
        };
      }
      return {
        kind: 'table',
        title: 'Native Memory Tracking (VM.native_memory summary)',
        summary: [
          { label: 'Total Committed', value: formatKbCompact(nmt.totalCommittedKb), tone: 'ok' },
          { label: 'Total Reserved', value: formatKbCompact(nmt.totalReservedKb), tone: 'info' },
        ],
        columns: ['Category', 'Committed', 'Reserved'],
        rows: nmt.categories.map((c) => [
          c.category,
          formatKbCompact(c.committedKb),
          formatKbCompact(c.reservedKb),
        ]),
      };
    }

    case 'VM.flags': {
      const parsed = parsers.parseVmFlagsOutput(raw);
      if (parsed.flags.length === 0) return undefined;
      const summary: JcmdSummaryPill[] = [
        { label: 'Flags', value: String(parsed.flags.length), tone: 'info' },
      ];
      if (parsed.gcAlgorithm) summary.push({ label: 'GC', value: parsed.gcAlgorithm, tone: 'ok' });
      if (parsed.maxHeapFlagMb) summary.push({ label: '-Xmx', value: `${parsed.maxHeapFlagMb} MB`, tone: 'info' });
      return {
        kind: 'flags',
        title: 'Effective JVM Flags (VM.flags -all)',
        summary,
        flags: parsed.flags,
      };
    }

    case 'GC.class_histogram': {
      const hist = parseClassHistogramOutput(raw, 150);
      if (hist.entries.length === 0) return undefined;
      const totalMb = hist.totalMb || 0;
      return {
        kind: 'table',
        title: 'Live Heap Class Histogram (GC.class_histogram)',
        summary: [
          { label: 'Top Classes Shown', value: String(hist.entries.length), tone: 'info' },
          ...(hist.totalMb !== undefined
            ? [{ label: 'Total Heap Objects', value: `${hist.totalMb} MB`, tone: 'ok' as const }]
            : []),
        ],
        columns: ['#', 'Class', 'Instances', 'Size (MB)', '% of Heap'],
        rows: hist.entries.map((e) => [
          `#${e.rank}`,
          parsers.decodeJvmClassName(e.className),
          e.instances.toLocaleString(),
          `${e.bytesMb} MB`,
          totalMb > 0 ? `${((e.bytesMb / totalMb) * 100).toFixed(1)}%` : '—',
        ]),
      };
    }

    case 'Thread.print': {
      const threads = parseJcmdThreadPrint(raw);
      if (threads.length === 0) return undefined;
      const stateCounts: Record<string, number> = {};
      for (const t of threads) {
        stateCounts[t.state] = (stateCounts[t.state] || 0) + 1;
      }
      const blockedCount = stateCounts.BLOCKED || 0;
      return {
        kind: 'threads',
        title: 'JVM Thread Dump (Thread.print -l)',
        summary: [
          { label: 'Total Threads', value: String(threads.length), tone: 'info' },
          { label: 'RUNNABLE', value: String(stateCounts.RUNNABLE || 0), tone: 'ok' },
          {
            label: 'BLOCKED',
            value: String(blockedCount),
            tone: blockedCount > 0 ? 'err' : 'ok',
          },
          {
            label: 'WAITING / TIMED',
            value: String((stateCounts.WAITING || 0) + (stateCounts.TIMED_WAITING || 0)),
            tone: 'info',
          },
        ],
        stateCounts,
        blockedCount,
        threads: threads.slice(0, 250).map((t) => ({
          id: t.id,
          name: t.name,
          state: t.state,
          daemon: t.daemon,
          lockName: t.lockName,
          lockOwnerName: t.lockOwnerName,
          stackLines: t.stackLines.slice(0, 40),
        })),
      };
    }

    case 'Compiler.queue':
      return parseCompilerQueue(raw);

    case 'VM.info':
      return parseVmInfoSections(raw);

    case 'VM.metaspace':
      return parseMetaspaceSections(raw);

    default:
      return undefined;
  }
}
