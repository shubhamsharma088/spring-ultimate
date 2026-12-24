import * as fs from 'fs';
import * as path from 'path';
import { logger } from '../utils/logger';

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export interface LogDiscoveryContext {
  workspaceRoot?: string;
  resolveProperty: (key: string) => string | undefined;
  actuatorEnv?: {
    propertySources?: Array<{ name: string; properties?: Record<string, unknown> }>;
  };
}

/**
 * Asynchronously discovers the most likely active Spring Boot log file inside the workspace
 * using Actuator /env, application properties, logback/log4j2 XML configs, and recent workspace *.log files.
 */
export async function resolveConfiguredLogFilePathAsync(
  ctx: LogDiscoveryContext
): Promise<string | undefined> {
  const wsRoot = ctx.workspaceRoot;

  const fromActuator = (key: string): string | undefined => {
    for (const ps of ctx.actuatorEnv?.propertySources ?? []) {
      const rawVal = ps.properties?.[key];
      if (typeof rawVal === 'string' && rawVal.trim()) return rawVal.trim();
      if (rawVal && typeof rawVal === 'object' && 'value' in rawVal) {
        const v = (rawVal as { value?: unknown }).value;
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
    }
    return undefined;
  };

  const fileName =
    fromActuator('logging.file.name') ||
    fromActuator('LOGGING_FILE_NAME') ||
    ctx.resolveProperty('logging.file.name');
  if (fileName) {
    const candidate = path.isAbsolute(fileName)
      ? fileName
      : wsRoot
        ? path.join(wsRoot, fileName)
        : fileName;
    if (await fileExists(candidate)) return candidate;
  }

  const filePath =
    fromActuator('logging.file.path') ||
    fromActuator('LOGGING_FILE_PATH') ||
    ctx.resolveProperty('logging.file.path');
  if (filePath) {
    const dir = path.isAbsolute(filePath)
      ? filePath
      : wsRoot
        ? path.join(wsRoot, filePath)
        : filePath;
    const springLog = path.join(dir, 'spring.log');
    if (await fileExists(springLog)) return springLog;
  }

  if (!wsRoot) return undefined;

  const logXmlCandidates = [
    'src/main/resources/logback-spring.xml',
    'src/main/resources/logback.xml',
    'src/main/resources/log4j2-spring.xml',
    'src/main/resources/log4j2.xml',
  ];

  for (const rel of logXmlCandidates) {
    const xmlPath = path.join(wsRoot, rel);
    if (!(await fileExists(xmlPath))) continue;
    try {
      const xml = await fs.promises.readFile(xmlPath, 'utf8');
      const props = new Map<string, string>();
      for (const pm of xml.matchAll(/<property\s+[^>]*name="([^"]+)"[^>]*value="([^"]+)"/gi)) {
        props.set(pm[1], pm[2]);
      }
      const resolveXmlVars = (raw: string) =>
        raw.replace(/\$\{([^}:]+)(?::-(.*?))?\}/g, (_m, k: string, defVal?: string) => {
          if (k === 'user.dir') return wsRoot;
          return props.get(k) ?? ctx.resolveProperty(k) ?? defVal ?? '';
        });

      const tagMatch = xml.match(/<file>\s*([^<]+?)\s*<\/file>/i);
      const attrMatch = xml.match(/\bfileName="([^"]+)"/i);
      const rawTarget = tagMatch?.[1] || attrMatch?.[1];
      if (rawTarget) {
        const resolved = resolveXmlVars(rawTarget.trim());
        if (resolved && !resolved.includes('${')) {
          const candidate = path.isAbsolute(resolved) ? resolved : path.join(wsRoot, resolved);
          if (await fileExists(candidate)) return candidate;
        }
      }
    } catch (err) {
      logger.debug('logDiscovery', `Failed reading ${rel}`, err);
    }
  }

  const now = Date.now();
  const candidateDirs = [path.join(wsRoot, 'logs'), path.join(wsRoot, 'log'), wsRoot];
  let newest: { file: string; mtime: number } | undefined;

  for (const dir of candidateDirs) {
    if (!(await fileExists(dir))) continue;
    try {
      const entries = await fs.promises.readdir(dir);
      for (const entry of entries) {
        if (!/\.(?:log|out)$/i.test(entry)) continue;
        const full = path.join(dir, entry);
        try {
          const stat = await fs.promises.stat(full);
          if (!stat.isFile() || now - stat.mtimeMs > 12 * 60 * 60 * 1000) continue;
          if (!newest || stat.mtimeMs > newest.mtime) newest = { file: full, mtime: stat.mtimeMs };
        } catch {
          // ignore transient file disappearing
        }
      }
    } catch (err) {
      logger.debug('logDiscovery', `Failed scanning directory ${dir}`, err);
    }
  }
  return newest?.file;
}
