import * as fs from 'fs';
import * as path from 'path';
import type * as vscode from 'vscode';
import { parseJavaFile, ParsedJavaFile } from '../index/javaParser';
import { parseKotlinFile } from '../index/kotlinParser';
import {
  parsePropertiesConfig,
  parseYamlConfig,
  resolvePlaceholders,
  SpringPropertyDef,
  toCanonicalSpringPropertyKey,
} from '../index/yamlParser';
import { WorkspaceJvmIdentity } from '../runtime/workspaceJvmMatcher';

const fileParseCache = new Map<string, { mtimeMs: number; parsed: ParsedJavaFile }>();
const cfgParseCache = new Map<string, { mtimeMs: number; props: SpringPropertyDef[] }>();
const workspaceScanCache = new Map<
  string,
  { scannedAt: number; result: ReturnType<typeof computeWorkspaceScan> }
>();
const WORKSPACE_SCAN_TTL_MS = 2000;

export function clearMcpScanCache(): void {
  fileParseCache.clear();
  cfgParseCache.clear();
  workspaceScanCache.clear();
}

export const MCP_IGNORE_DIRS = new Set([
  'node_modules',
  'target',
  'build',
  '.git',
  'dist',
  'out',
  'bin',
  '.gradle',
  '.idea',
]);

export function fakeUri(filePath: string): vscode.Uri {
  return { fsPath: filePath, path: filePath, toString: () => `file://${filePath}` } as unknown as vscode.Uri;
}

export function walkFiles(
  dir: string,
  predicate: (filePath: string) => boolean,
  out: string[] = []
): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!MCP_IGNORE_DIRS.has(e.name)) {
        walkFiles(path.join(dir, e.name), predicate, out);
      }
    } else {
      const full = path.join(dir, e.name);
      if (predicate(full)) {
        out.push(full);
      }
    }
  }
  return out;
}

function computeWorkspaceScan(workspaceRoot: string) {
  const sourcePaths = walkFiles(workspaceRoot, (p) => p.endsWith('.java') || p.endsWith('.kt'));
  const cfgPaths = walkFiles(workspaceRoot, (p) =>
    /(?:^|[/\\])(?:application|bootstrap)(?:-[^/\\]+)?\.(?:ya?ml|properties)$/i.test(p)
  );

  const javaFiles: ParsedJavaFile[] = [];
  for (const p of sourcePaths) {
    try {
      const mtimeMs = fs.statSync(p).mtimeMs;
      const hit = fileParseCache.get(p);
      if (hit && hit.mtimeMs === mtimeMs) {
        javaFiles.push(hit.parsed);
        continue;
      }
      const content = fs.readFileSync(p, 'utf8');
      const parsed = p.endsWith('.kt') ? parseKotlinFile(fakeUri(p), content) : parseJavaFile(fakeUri(p), content);
      fileParseCache.set(p, { mtimeMs, parsed });
      javaFiles.push(parsed);
    } catch {
      // ignore unreadable file
    }
  }

  const properties: SpringPropertyDef[] = [];
  for (const p of cfgPaths) {
    try {
      const mtimeMs = fs.statSync(p).mtimeMs;
      const hit = cfgParseCache.get(p);
      if (hit && hit.mtimeMs === mtimeMs) {
        properties.push(...hit.props);
        continue;
      }
      const content = fs.readFileSync(p, 'utf8');
      const parsed = p.toLowerCase().endsWith('.properties')
        ? parsePropertiesConfig(fakeUri(p), content)
        : parseYamlConfig(fakeUri(p), content);
      cfgParseCache.set(p, { mtimeMs, props: parsed.properties });
      properties.push(...parsed.properties);
    } catch {
      // ignore unreadable file
    }
  }

  const resolveProp = (key: string, profile = 'default'): string | undefined => {
    const pick = (k: string): string | undefined => {
      const exact = properties.filter((x) => x.key === k && x.rawValue !== '');
      const defs =
        exact.length > 0
          ? exact
          : properties.filter(
              (x) =>
                x.rawValue !== '' &&
                toCanonicalSpringPropertyKey(x.key) === toCanonicalSpringPropertyKey(k)
            );
      if (defs.length === 0) return undefined;
      return (
        defs.find((x) => x.profile === profile) ??
        defs.find((x) => x.profile === 'default') ??
        defs[0]
      ).rawValue;
    };
    const raw = pick(key);
    return raw !== undefined ? resolvePlaceholders(raw, pick) : undefined;
  };

  const port = resolveProp('server.port') || '8080';
  const ctx = (resolveProp('server.servlet.context-path') || '').replace(/\/+$/, '');
  const baseUrl = `http://localhost:${port}${ctx && !ctx.startsWith('/') ? '/' + ctx : ctx}`;
  const rawActPath = resolveProp('management.endpoints.web.base-path') || '/actuator';
  const actPath = rawActPath.startsWith('/')
    ? rawActPath.replace(/\/+$/, '')
    : '/' + rawActPath.replace(/\/+$/, '');
  const mgmtPort = resolveProp('management.server.port');
  const actuatorUrl = mgmtPort ? `http://localhost:${mgmtPort}${actPath}` : `${baseUrl}${actPath}`;

  return { javaFiles, properties, resolveProp, baseUrl, actuatorUrl };
}

export function scanWorkspace(workspaceRoot: string) {
  const key = path.resolve(workspaceRoot);
  const now = Date.now();
  const cached = workspaceScanCache.get(key);
  if (cached && now - cached.scannedAt < WORKSPACE_SCAN_TTL_MS) {
    return cached.result;
  }
  const result = computeWorkspaceScan(key);
  workspaceScanCache.set(key, { scannedAt: now, result });
  return result;
}

export function buildMcpWorkspaceIdentity(
  workspaceRoot: string,
  javaFiles: ParsedJavaFile[],
  resolveProp: (key: string, profile?: string) => string | undefined
): WorkspaceJvmIdentity {
  const apps = javaFiles.flatMap((f) => f.springBootApps);
  const appName = resolveProp('spring.application.name');
  const pkgs = [
    ...new Set(
      javaFiles
        .map((f) => f.packageName.split('.').slice(0, 3).join('.'))
        .filter(Boolean)
    ),
  ];
  return {
    workspaceRoots: [workspaceRoot],
    appFqns: apps.map((a) => a.fqn).filter(Boolean),
    appClassNames: apps.map((a) => a.className).filter(Boolean),
    appNames: appName ? [appName] : [],
    appPackages: pkgs,
  };
}

export function findWorkspaceLogFile(
  workspaceRoot: string,
  resolveProp: (key: string, profile?: string) => string | undefined
): string | undefined {
  const fileName = resolveProp('logging.file.name');
  if (fileName) {
    const candidate = path.isAbsolute(fileName) ? fileName : path.join(workspaceRoot, fileName);
    if (fs.existsSync(candidate)) return candidate;
  }
  const filePath = resolveProp('logging.file.path');
  if (filePath) {
    const dir = path.isAbsolute(filePath) ? filePath : path.join(workspaceRoot, filePath);
    const springLog = path.join(dir, 'spring.log');
    if (fs.existsSync(springLog)) return springLog;
  }
  const now = Date.now();
  let newest: { file: string; mtime: number } | undefined;
  for (const dir of [path.join(workspaceRoot, 'logs'), path.join(workspaceRoot, 'log'), workspaceRoot]) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (!/\.(?:log|out)$/i.test(entry)) continue;
        const full = path.join(dir, entry);
        const stat = fs.statSync(full);
        if (!stat.isFile() || now - stat.mtimeMs > 12 * 60 * 60 * 1000) continue;
        if (!newest || stat.mtimeMs > newest.mtime) newest = { file: full, mtime: stat.mtimeMs };
      }
    } catch {
      // ignore
    }
  }
  return newest?.file;
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}
