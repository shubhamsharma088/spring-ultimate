import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const TEMP_ARTIFACTS_DIR = path.join(os.tmpdir(), 'spring-ultimate-tmp');
const MAX_TEMP_ARTIFACTS = 24;

export function sanitizeTempSegment(raw: string): string {
  return raw
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'artifact';
}

function formatStamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function pruneTempArtifacts(): void {
  try {
    if (!fs.existsSync(TEMP_ARTIFACTS_DIR)) return;
    const entries = fs
      .readdirSync(TEMP_ARTIFACTS_DIR)
      .map((name) => {
        const full = path.join(TEMP_ARTIFACTS_DIR, name);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const stale of entries.slice(MAX_TEMP_ARTIFACTS)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // ignore cleanup failure
      }
    }
  } catch {
    // ignore cleanup failure
  }
}

export function writeTempArtifact(prefix: string, ext: string, content: string): string {
  fs.mkdirSync(TEMP_ARTIFACTS_DIR, { recursive: true });
  const cleanExt = ext.replace(/^\.+/, '') || 'txt';
  const fileName = `${sanitizeTempSegment(prefix)}-${formatStamp()}.${cleanExt}`;
  const fullPath = path.join(TEMP_ARTIFACTS_DIR, fileName);
  fs.writeFileSync(fullPath, content, 'utf8');
  pruneTempArtifacts();
  return fullPath;
}
