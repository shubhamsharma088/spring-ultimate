import * as fs from 'fs';
import * as path from 'path';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export interface UrlValidationResult {
  valid: boolean;
  isLoopback: boolean;
  normalizedUrl?: string;
  host?: string;
  error?: string;
}

/**
 * Validates that a target URL uses HTTP(S) and determines whether its host is loopback.
 */
export function validateHttpUrl(rawUrl: string): UrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, isLoopback: false, error: 'URL must not be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, isLoopback: false, error: `Invalid URL: "${trimmed}"` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      isLoopback: false,
      error: `Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`,
    };
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost') || host.startsWith('127.');
  return {
    valid: true,
    isLoopback,
    normalizedUrl: parsed.toString(),
    host,
  };
}

/**
 * Resolves a user-supplied file path and enforces that it stays strictly inside `workspaceRoot`
 * (preventing path traversal via `..` or symlinks escaping the workspace).
 */
export function resolvePathWithinWorkspace(
  workspaceRoot: string,
  candidatePath: string
): { ok: true; resolvedPath: string } | { ok: false; error: string } {
  if (!candidatePath || !candidatePath.trim()) {
    return { ok: false, error: 'File path must not be empty.' };
  }
  const rootResolved = safeRealPath(workspaceRoot);
  const absCandidate = path.isAbsolute(candidatePath)
    ? path.resolve(candidatePath)
    : path.resolve(workspaceRoot, candidatePath);
  const targetResolved = safeRealPath(absCandidate);

  const rel = path.relative(rootResolved, targetResolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return {
      ok: false,
      error: `Access denied: "${candidatePath}" resolves outside the workspace root.`,
    };
  }
  return { ok: true, resolvedPath: absCandidate };
}

function safeRealPath(p: string): string {
  const abs = path.resolve(p);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    // Walk up to the nearest existing ancestor so symlinked roots (e.g. /var -> /private/var on macOS) match
    const tail: string[] = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(fs.realpathSync.native(cur), ...tail);
      } catch {
        // keep walking up
      }
    }
  }
}
