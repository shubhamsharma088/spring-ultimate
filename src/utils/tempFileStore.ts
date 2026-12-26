import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { logger } from './logger';

export const TEMP_ARTIFACTS_DIR = path.join(os.tmpdir(), 'spring-ultimate-tmp');
const MAX_TEMP_ARTIFACTS = 24;
const MAX_TEMP_ARTIFACT_AGE_MS = 24 * 60 * 60 * 1000;

export function sanitizeTempSegment(raw: string): string {
  return (
    raw
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'artifact'
  );
}

function formatStamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

async function pruneTempArtifactsAsync(): Promise<void> {
  try {
    const names = await fs.promises.readdir(TEMP_ARTIFACTS_DIR);
    if (names.length === 0) return;
    const cutoff = Date.now() - MAX_TEMP_ARTIFACT_AGE_MS;
    const entries = await Promise.all(
      names.map(async (name) => {
        const full = path.join(TEMP_ARTIFACTS_DIR, name);
        try {
          const stat = await fs.promises.stat(full);
          return { full, mtimeMs: stat.mtimeMs };
        } catch {
          return undefined;
        }
      })
    );
    const sorted = entries
      .filter((e): e is { full: string; mtimeMs: number } => Boolean(e))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < sorted.length; i++) {
      if (i >= MAX_TEMP_ARTIFACTS || sorted[i].mtimeMs < cutoff) {
        await fs.promises.unlink(sorted[i].full).catch(() => undefined);
      }
    }
  } catch (err) {
    logger.debug('tempFileStore', 'Temp artifact prune failed', err);
  }
}

export function writeTempArtifact(prefix: string, ext: string, content: string): string {
  fs.mkdirSync(TEMP_ARTIFACTS_DIR, { recursive: true });
  const cleanExt = ext.replace(/^\.+/, '') || 'txt';
  const fileName = `${sanitizeTempSegment(prefix)}-${formatStamp()}.${cleanExt}`;
  const fullPath = path.join(TEMP_ARTIFACTS_DIR, fileName);
  fs.writeFileSync(fullPath, content, 'utf8');
  void pruneTempArtifactsAsync();
  return fullPath;
}
