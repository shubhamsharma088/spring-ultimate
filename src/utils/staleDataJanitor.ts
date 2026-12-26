import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { logger } from './logger';

export interface StaleCleanupOptions {
  /** Override base temp directory (defaults to `os.tmpdir()`). Useful for deterministic tests. */
  tmpRoot?: string;
  /** Current timestamp in ms (defaults to `Date.now()`). */
  nowMs?: number;
  /** Active JVM log tap agent source hash to preserve inside `spring-ultimate-agent/`. */
  activeAgentHash?: string;
  /** File paths currently open/active in this window that must never be deleted. */
  preservePaths?: Iterable<string>;
  /** Max age for transient dumps & artifacts (default: 24 hours). */
  artifactMaxAgeMs?: number;
  /** Max age for orphaned log taps, run logs & JFR recordings (default: 12 hours). */
  ephemeralMaxAgeMs?: number;
  /** Max age for per-workspace session mirror logs (default: 7 days). */
  sessionMaxAgeMs?: number;
}

export interface StaleCleanupStats {
  filesRemoved: number;
  dirsRemoved: number;
  bytesFreed: number;
}

const DEFAULT_ARTIFACT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EPHEMERAL_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const DEFAULT_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function normalizePathSet(paths?: Iterable<string>): Set<string> {
  const set = new Set<string>();
  if (!paths) return set;
  for (const p of paths) {
    if (p) set.add(path.resolve(p));
  }
  return set;
}

async function safeRemoveFile(
  filePath: string,
  size: number,
  stats: StaleCleanupStats
): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
    stats.filesRemoved++;
    stats.bytesFreed += size;
  } catch {
    // File may already be deleted or locked by another active window
  }
}

async function computeDirSizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dirPath, ent.name);
      if (ent.isDirectory()) {
        total += await computeDirSizeBytes(full);
      } else {
        try {
          const st = await fs.promises.stat(full);
          total += st.size;
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return total;
}

async function pruneDirectoryByAgeAndCount(
  dirPath: string,
  opts: {
    nowMs: number;
    maxAgeMs: number;
    maxCount: number;
    preserve: Set<string>;
    nameFilter?: (name: string) => boolean;
  },
  stats: StaleCleanupStats
): Promise<void> {
  let names: string[];
  try {
    names = await fs.promises.readdir(dirPath);
  } catch {
    return;
  }

  const candidates: Array<{ full: string; mtimeMs: number; size: number }> = [];
  for (const name of names) {
    if (opts.nameFilter && !opts.nameFilter(name)) continue;
    const full = path.resolve(dirPath, name);
    if (opts.preserve.has(full)) continue;
    try {
      const st = await fs.promises.stat(full);
      if (!st.isFile()) continue;
      candidates.push({ full, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // ignore races
    }
  }

  // Sort newest first so count pruning keeps the most recent files
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const cutoff = opts.nowMs - opts.maxAgeMs;

  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i];
    if (i >= opts.maxCount || entry.mtimeMs < cutoff) {
      await safeRemoveFile(entry.full, entry.size, stats);
    }
  }
}

/**
 * Sweeps stale temporary artifacts, orphaned log taps, old thread/histogram/JFR dumps,
 * obsolete JVM agent build hashes, orphaned terminal run logs, and expired workspace
 * session mirror files so the extension never accumulates unbounded disk data over time.
 */
export async function sweepStaleTempData(
  options: StaleCleanupOptions = {}
): Promise<StaleCleanupStats> {
  const tmpRoot = options.tmpRoot ?? os.tmpdir();
  const nowMs = options.nowMs ?? Date.now();
  const preserve = normalizePathSet(options.preservePaths);
  const artifactMaxAgeMs = options.artifactMaxAgeMs ?? DEFAULT_ARTIFACT_MAX_AGE_MS;
  const ephemeralMaxAgeMs = options.ephemeralMaxAgeMs ?? DEFAULT_EPHEMERAL_MAX_AGE_MS;
  const sessionMaxAgeMs = options.sessionMaxAgeMs ?? DEFAULT_SESSION_MAX_AGE_MS;
  const stats: StaleCleanupStats = { filesRemoved: 0, dirsRemoved: 0, bytesFreed: 0 };

  try {
    // 1. Temp artifacts (jcmd outputs, histograms, Actuator JSON, diffs, exported logs)
    await pruneDirectoryByAgeAndCount(
      path.join(tmpRoot, 'spring-ultimate-tmp'),
      { nowMs, maxAgeMs: artifactMaxAgeMs, maxCount: 24, preserve },
      stats
    );

    // 2. Thread dumps
    await pruneDirectoryByAgeAndCount(
      path.join(tmpRoot, 'spring-ultimate-dumps'),
      { nowMs, maxAgeMs: artifactMaxAgeMs, maxCount: 12, preserve },
      stats
    );

    // 3. Orphaned live JVM log tap files
    await pruneDirectoryByAgeAndCount(
      path.join(tmpRoot, 'spring-ultimate-logtaps'),
      {
        nowMs,
        maxAgeMs: ephemeralMaxAgeMs,
        maxCount: 8,
        preserve,
        nameFilter: (n) => n.startsWith('spring-ultimate-logtap-'),
      },
      stats
    );

    // 4. Expired workspace session mirror logs (keep active window + up to 20 recent files < 7d)
    await pruneDirectoryByAgeAndCount(
      path.join(tmpRoot, 'spring-ultimate-sessions'),
      { nowMs, maxAgeMs: sessionMaxAgeMs, maxCount: 20, preserve },
      stats
    );

    // 5. Obsolete JVM Log Tap agent build hash directories (keep only activeAgentHash)
    const agentRoot = path.join(tmpRoot, 'spring-ultimate-agent');
    try {
      const agentDirs = await fs.promises.readdir(agentRoot, { withFileTypes: true });
      for (const ent of agentDirs) {
        if (!ent.isDirectory()) continue;
        if (options.activeAgentHash && ent.name === options.activeAgentHash) continue;
        const full = path.join(agentRoot, ent.name);
        try {
          const bytes = await computeDirSizeBytes(full);
          await fs.promises.rm(full, { recursive: true, force: true });
          stats.dirsRemoved++;
          stats.bytesFreed += bytes;
        } catch {
          // ignore
        }
      }
    } catch {
      // agent root does not exist yet
    }

    // 6. Orphaned root tmpdir files from crashed sessions (run logs & JFR pinning recordings)
    await pruneDirectoryByAgeAndCount(
      tmpRoot,
      {
        nowMs,
        maxAgeMs: ephemeralMaxAgeMs,
        maxCount: 8,
        preserve,
        nameFilter: (n) =>
          (n.startsWith('spring-ultimate-run-') && n.endsWith('.log')) ||
          (n.startsWith('spring-ultimate-pin-') && n.endsWith('.jfr')),
      },
      stats
    );
  } catch (err) {
    logger.debug('staleDataJanitor', 'Stale temp data sweep encountered an error', err);
  }

  return stats;
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
