import * as crypto from 'crypto';

export const DEFAULT_INDEX_EXCLUDES = [
  '**/node_modules/**',
  '**/target/**',
  '**/build/**',
  '**/.git/**',
  '**/dist/**',
  '**/out/**',
  '**/bin/**',
  '**/.gradle/**',
  '**/.idea/**',
];

export const DEFAULT_MAX_INDEX_FILES = 5000;

export interface IndexTimings {
  startedAt: number;
  buildFilesMs: number;
  discoverMs: number;
  coreParseMs: number;
  uiScanMs: number;
  totalMs: number;
  filesIndexed: number;
  filesSkippedUnchanged: number;
  cancelled: boolean;
}

export function normalizeExcludePatterns(patterns: readonly string[] | undefined): string[] {
  const list = (patterns ?? [])
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return list.length > 0 ? list : [...DEFAULT_INDEX_EXCLUDES];
}

export function buildExcludeGlob(patterns: readonly string[]): string {
  const norm = normalizeExcludePatterns(patterns);
  return norm.length === 1 ? norm[0] : `{${norm.join(',')}}`;
}

/**
 * Extracts directory segment names from standard glob patterns like `** /target/**`
 * for fast O(k) path filtering on watcher events without heavy regex compilation.
 */
export function buildIgnoreSegments(patterns: readonly string[]): string[] {
  const segs: string[] = [];
  for (const raw of normalizeExcludePatterns(patterns)) {
    const m = raw.match(/^(?:\*\*\/)?([^/*?{}]+)(?:\/\*\*)?$/);
    if (m?.[1]) {
      segs.push(`/${m[1]}/`);
    }
  }
  return segs;
}

export function shouldIgnorePath(fsPath: string, ignoreSegments: readonly string[]): boolean {
  const norm = fsPath.replace(/\\/g, '/');
  for (const seg of ignoreSegments) {
    if (norm.includes(seg)) return true;
  }
  return false;
}

export function hashContent(content: string): string {
  return crypto.createHash('sha1').update(content).digest('base64url');
}

export interface CancellationLike {
  readonly isCancellationRequested: boolean;
}

/**
 * Processes items in bounded chunks, yielding back to the Node event loop between chunks
 * so the VS Code extension host stays responsive on large workspaces.
 */
export async function processInChunks<T>(
  items: readonly T[],
  chunkSize: number,
  worker: (item: T) => Promise<void>,
  token?: CancellationLike,
  onProgress?: (completed: number, total: number) => void
): Promise<boolean> {
  const total = items.length;
  const step = Math.max(1, chunkSize);
  for (let i = 0; i < total; i += step) {
    if (token?.isCancellationRequested) {
      return false;
    }
    const slice = items.slice(i, i + step);
    await Promise.all(slice.map((item) => worker(item)));
    onProgress?.(Math.min(i + slice.length, total), total);
    if (i + step < total) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return !token?.isCancellationRequested;
}
