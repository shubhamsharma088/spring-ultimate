import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileAsync } from '../utils/exec';

export { execFileAsync };

export interface WorkspaceJvmIdentity {
  workspaceRoots: string[];
  appFqns: string[];
  appClassNames: string[];
  appNames: string[];
  appPackages: string[];
}

export interface DiscoveredWorkspaceJvm {
  pid: string;
  cmd: string;
  cwd?: string;
  logFile?: string;
  matchReason: string;
  score: number;
}

export interface LocalPortOwnershipResult {
  isLocalhost: boolean;
  port?: number;
  listeningPid?: string;
  ownedByWorkspace: boolean;
  foreignCmd?: string;
  foreignCwd?: string;
  reason: string;
}

function normalizeRealPath(p: string): string {
  const cleaned = p.trim();
  if (!cleaned) return '';
  try {
    return fs.realpathSync.native(cleaned).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  } catch {
    return path.resolve(cleaned).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }
}

export function isPathWithinWorkspace(targetPath: string | undefined, workspaceRoots: string[]): boolean {
  if (!targetPath || workspaceRoots.length === 0) return false;
  const normTarget = normalizeRealPath(targetPath);
  if (!normTarget) return false;
  for (const root of workspaceRoots) {
    const normRoot = normalizeRealPath(root);
    if (!normRoot) continue;
    if (normTarget === normRoot || normTarget.startsWith(normRoot + '/')) {
      return true;
    }
  }
  return false;
}

export function getWorkspaceSessionPaths(workspaceRoot: string | undefined): {
  dir: string;
  logFile: string;
  metaFile: string;
  hash: string;
} {
  const key = normalizeRealPath(workspaceRoot || process.cwd()) || 'default';
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  const dir = path.join(os.tmpdir(), 'spring-ultimate-sessions');
  return {
    dir,
    logFile: path.join(dir, `${hash}.log`),
    metaFile: path.join(dir, `${hash}.json`),
    hash,
  };
}

export function isLocalhostUrl(urlStr: string): { isLocal: boolean; port?: number } {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    const isLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0';
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return { isLocal, port: Number.isFinite(port) ? port : undefined };
  } catch {
    return { isLocal: false };
  }
}

async function getProcessCwd(pid: string): Promise<string | undefined> {
  if (process.platform === 'linux') {
    try {
      return fs.readlinkSync(`/proc/${pid}/cwd`);
    } catch {
      // fall through
    }
  }
  if (process.platform !== 'win32') {
    try {
      const out = await execFileAsync('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn'], 1800);
      for (const line of out.split(/\r?\n/)) {
        if (line.startsWith('n') && line.length > 1) {
          return line.slice(1).trim();
        }
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

async function getProcessArgs(pid: string): Promise<string> {
  if (process.platform === 'win32') return '';
  try {
    return (await execFileAsync('ps', ['-p', pid, '-o', 'args='], 1800)).trim();
  } catch {
    return '';
  }
}

async function getJvmSystemPropertiesBrief(pid: string): Promise<{
  userDir?: string;
  classPath?: string;
  javaCommand?: string;
  logFileName?: string;
  logFilePath?: string;
}> {
  try {
    const out = await execFileAsync('jcmd', [pid, 'VM.system_properties'], 2200);
    const pick = (key: string): string | undefined => {
      const re = new RegExp(`^${key.replace(/\./g, '\\.')}=(.+)$`, 'm');
      const m = out.match(re);
      return m ? m[1].replace(/\\:/g, ':').replace(/\\\\/g, '\\').trim() : undefined;
    };
    return {
      userDir: pick('user.dir'),
      classPath: pick('java.class.path'),
      javaCommand: pick('sun.java.command'),
      logFileName: pick('logging.file.name') || pick('LOG_FILE'),
      logFilePath: pick('logging.file.path') || pick('LOG_PATH'),
    };
  } catch {
    return {};
  }
}

async function findOpenLogFileForPid(pid: string, sysProps?: { logFileName?: string; logFilePath?: string; userDir?: string }): Promise<string | undefined> {
  // 1. Explicit JVM system properties (-Dlogging.file.name / -Dlogging.file.path)
  if (sysProps?.logFileName) {
    const base = sysProps.userDir || '';
    const candidate = path.isAbsolute(sysProps.logFileName)
      ? sysProps.logFileName
      : base
        ? path.join(base, sysProps.logFileName)
        : sysProps.logFileName;
    if (fs.existsSync(candidate)) return candidate;
  }
  if (sysProps?.logFilePath) {
    const base = sysProps.userDir || '';
    const dir = path.isAbsolute(sysProps.logFilePath)
      ? sysProps.logFilePath
      : base
        ? path.join(base, sysProps.logFilePath)
        : sysProps.logFilePath;
    const springLog = path.join(dir, 'spring.log');
    if (fs.existsSync(springLog)) return springLog;
  }

  // 2. Open writable log files or redirected stdout/stderr via lsof
  if (process.platform === 'win32') return undefined;
  try {
    const lsofOut = await execFileAsync('lsof', ['-F', 'ftna', '-p', pid], 1800);
    let curFd = '';
    let curType = '';
    let curAccess = '';
    let fallbackLog: string | undefined;
    for (const line of lsofOut.split(/\r?\n/)) {
      if (!line) continue;
      const tag = line[0];
      const val = line.slice(1).trim();
      if (tag === 'f') {
        curFd = val;
        curType = '';
        curAccess = '';
      } else if (tag === 't') {
        curType = val;
      } else if (tag === 'a') {
        curAccess = val;
      } else if (tag === 'n') {
        if (curType !== 'REG' || val.startsWith('/dev/') || !fs.existsSync(val)) continue;
        // Skip our own temp tap files when probing pre-existing app log files
        if (val.includes('spring-ultimate-logtap-')) continue;
        if (curFd === '1' || curFd === '2') {
          return val;
        }
        const writable = curAccess === 'w' || curAccess === 'u';
        if (writable && /\.(?:log|out)$/i.test(val) && !/hs_err|replay_pid/i.test(val)) {
          if (!/gc\.log/i.test(val)) {
            return val;
          }
          fallbackLog = fallbackLog ?? val;
        }
      }
    }
    return fallbackLog;
  } catch {
    return undefined;
  }
}

function isBuildOrToolingJvm(cmdLower: string): boolean {
  return (
    cmdLower.includes('jdk.jcmd') ||
    cmdLower.includes('jcmd') ||
    cmdLower.includes('plexus') ||
    cmdLower.includes('gradlewrappermain') ||
    cmdLower.includes('gradledaemon') ||
    cmdLower.includes('maven.wrapper') ||
    cmdLower.includes('com.intellij.') ||
    cmdLower.includes('jetbrains.kotlin.daemon') ||
    cmdLower.includes('language-server') ||
    cmdLower.includes('jdt.ls') ||
    cmdLower.includes('equinox') ||
    cmdLower.includes('springultimateattachcli') ||
    cmdLower.includes('surefirebooter') ||
    cmdLower.includes('failsafe')
  );
}

/**
 * Strictly discovers ONLY local Spring Boot JVMs verified to belong to THIS VS Code window's workspace.
 * Never returns JVMs running from other projects/directories!
 */
export async function discoverWorkspaceSpringJvms(
  identity: WorkspaceJvmIdentity,
  preferredPid?: string
): Promise<DiscoveredWorkspaceJvm[]> {
  if (identity.workspaceRoots.length === 0) return [];

  let listOut: string;
  try {
    listOut = await execFileAsync('jcmd', ['-l'], 2500);
  } catch {
    return [];
  }

  const rawProcs = listOut
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const sp = l.indexOf(' ');
      return {
        pid: sp > 0 ? l.slice(0, sp) : l,
        cmd: sp > 0 ? l.slice(sp + 1).trim() : '',
      };
    })
    .filter((p) => /^\d+$/.test(p.pid) && !isBuildOrToolingJvm(p.cmd.toLowerCase()));

  if (rawProcs.length === 0) return [];

  const normRoots = identity.workspaceRoots.map(normalizeRealPath).filter(Boolean);
  const fqnLower = identity.appFqns.map((f) => f.toLowerCase()).filter(Boolean);
  const classLower = identity.appClassNames.map((c) => c.toLowerCase()).filter(Boolean);
  const nameLower = identity.appNames.map((n) => n.toLowerCase()).filter(Boolean);

  const verified: DiscoveredWorkspaceJvm[] = [];

  for (const proc of rawProcs) {
    const cmdLower = proc.cmd.toLowerCase();
    const isPreferred = Boolean(preferredPid && proc.pid === preferredPid);

    const [cwd, fullArgs] = await Promise.all([getProcessCwd(proc.pid), getProcessArgs(proc.pid)]);
    const argsNorm = fullArgs.replace(/\\/g, '/').toLowerCase();

    let effectiveCwd = cwd;
    let sysProps: Awaited<ReturnType<typeof getJvmSystemPropertiesBrief>> | undefined;

    let cwdMatches = isPathWithinWorkspace(effectiveCwd, identity.workspaceRoots);
    let pathInArgsMatches = normRoots.some(
      (root) =>
        argsNorm.includes(root + '/') ||
        argsNorm.includes(root + ' ') ||
        argsNorm.includes(root + ':') ||
        argsNorm.includes(root + '"') ||
        argsNorm.endsWith(root)
    );
    const exactFqnMatches = fqnLower.some((fqn) => cmdLower.includes(fqn) || argsNorm.includes(fqn));

    // If neither cwd nor ps args confirmed it yet, check jcmd VM.system_properties ONLY if it's preferred or matches an app FQN/class
    if (!cwdMatches && !pathInArgsMatches && (isPreferred || exactFqnMatches || classLower.some((c) => cmdLower.includes(c)))) {
      sysProps = await getJvmSystemPropertiesBrief(proc.pid);
      if (sysProps.userDir) {
        effectiveCwd = effectiveCwd || sysProps.userDir;
        cwdMatches = isPathWithinWorkspace(sysProps.userDir, identity.workspaceRoots);
      }
      if (sysProps.classPath) {
        const cpNorm = sysProps.classPath.replace(/\\/g, '/').toLowerCase();
        if (normRoots.some((root) => cpNorm.includes(root + '/'))) {
          pathInArgsMatches = true;
        }
      }
    }

    // HARD ISOLATION GATE:
    // If we know the process's cwd and it is NOT inside this workspace AND its classpath/args are NOT inside this workspace, REJECT!
    if (!cwdMatches && !pathInArgsMatches) {
      // Only allow an exact FQN match if cwd is completely unknown (e.g. Windows without lsof)
      if (!exactFqnMatches || Boolean(effectiveCwd)) {
        continue;
      }
    }

    // Verify it actually looks like this workspace's Spring app (not an unrelated Java CLI in the same folder)
    let score = 0;
    const reasons: string[] = [];
    if (isPreferred) {
      score += 50;
      reasons.push('active session PID');
    }
    if (exactFqnMatches) {
      score += 30;
      reasons.push('exact main class FQN');
    }
    if (cwdMatches) {
      score += 20;
      reasons.push('workspace cwd');
    }
    if (pathInArgsMatches) {
      score += 15;
      reasons.push('workspace classpath/jar');
    }
    if (classLower.some((c) => cmdLower.includes(c) || argsNorm.includes(c))) {
      score += 12;
      reasons.push('app class match');
    }
    if (nameLower.some((n) => n.length >= 3 && (cmdLower.includes(n) || argsNorm.includes(n)))) {
      score += 8;
      reasons.push('app name match');
    }
    if (cmdLower.includes('spring') || argsNorm.includes('spring-boot') || argsNorm.includes('org.springframework')) {
      score += 5;
      reasons.push('Spring Boot runtime');
    }

    // Require workspace proof AND at least some Spring/app evidence (or preferredPid)
    const hasSpringEvidence =
      isPreferred ||
      exactFqnMatches ||
      classLower.some((c) => cmdLower.includes(c) || argsNorm.includes(c)) ||
      cmdLower.includes('spring') ||
      cmdLower.includes('application') ||
      argsNorm.includes('spring-boot') ||
      argsNorm.includes('org.springframework');

    if (!hasSpringEvidence) continue;

    if (!sysProps) {
      sysProps = await getJvmSystemPropertiesBrief(proc.pid);
    }
    const logFile = await findOpenLogFileForPid(proc.pid, sysProps);
    verified.push({
      pid: proc.pid,
      cmd: proc.cmd || sysProps.javaCommand || `PID ${proc.pid}`,
      cwd: effectiveCwd,
      logFile,
      matchReason: reasons.join(', '),
      score,
    });
  }

  return verified.sort((a, b) => b.score - a.score).slice(0, 5);
}

/**
 * Checks who owns a local TCP listening port (for localhost URLs).
 * Prevents Window A from silently connecting to a different Spring Boot app started elsewhere on :8080.
 */
export async function verifyLocalPortOwnership(
  urlStr: string,
  identity: WorkspaceJvmIdentity,
  knownWorkspacePid?: string
): Promise<LocalPortOwnershipResult> {
  const { isLocal, port } = isLocalhostUrl(urlStr);
  if (!isLocal || !port) {
    return {
      isLocalhost: false,
      ownedByWorkspace: true,
      reason: 'Remote / non-localhost URL',
    };
  }

  if (process.platform === 'win32') {
    return {
      isLocalhost: true,
      port,
      ownedByWorkspace: true,
      reason: 'Windows port-owner check deferred to Actuator identity check',
    };
  }

  let pid: string | undefined;
  try {
    const out = await execFileAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], 1800);
    for (const line of out.split(/\r?\n/)) {
      if (line.startsWith('p') && /^\d+$/.test(line.slice(1).trim())) {
        pid = line.slice(1).trim();
        break;
      }
    }
  } catch {
    // Port might not be listening or lsof unavailable
    return {
      isLocalhost: true,
      port,
      ownedByWorkspace: true,
      reason: 'No local listener PID resolved via lsof',
    };
  }

  if (!pid) {
    return {
      isLocalhost: true,
      port,
      ownedByWorkspace: true,
      reason: 'No listening process found on port',
    };
  }

  if (knownWorkspacePid && pid === knownWorkspacePid) {
    return {
      isLocalhost: true,
      port,
      listeningPid: pid,
      ownedByWorkspace: true,
      reason: `Port ${port} owned by attached workspace PID ${pid}`,
    };
  }

  const [cwd, fullArgs] = await Promise.all([getProcessCwd(pid), getProcessArgs(pid)]);
  const argsNorm = fullArgs.replace(/\\/g, '/').toLowerCase();
  const normRoots = identity.workspaceRoots.map(normalizeRealPath).filter(Boolean);

  if (isPathWithinWorkspace(cwd, identity.workspaceRoots)) {
    return {
      isLocalhost: true,
      port,
      listeningPid: pid,
      ownedByWorkspace: true,
      reason: `Port ${port} owned by workspace PID ${pid}`,
    };
  }

  if (
    normRoots.some(
      (root) =>
        argsNorm.includes(root + '/') ||
        argsNorm.includes(root + ' ') ||
        argsNorm.includes(root + ':') ||
        argsNorm.includes(root + '"')
    )
  ) {
    return {
      isLocalhost: true,
      port,
      listeningPid: pid,
      ownedByWorkspace: true,
      reason: `Port ${port} owned by workspace classpath PID ${pid}`,
    };
  }

  // Double-check via jcmd VM.system_properties in case it's a JVM launched from a parent dir with workspace classpath
  if (/\bjava\b/i.test(fullArgs)) {
    const sp = await getJvmSystemPropertiesBrief(pid);
    const cpNorm = (sp.classPath || '').replace(/\\/g, '/').toLowerCase();
    if (
      isPathWithinWorkspace(sp.userDir, identity.workspaceRoots) ||
      normRoots.some((root) => cpNorm.includes(root + '/'))
    ) {
      return {
        isLocalhost: true,
        port,
        listeningPid: pid,
        ownedByWorkspace: true,
        reason: `Port ${port} owned by workspace JVM PID ${pid}`,
      };
    }
    return {
      isLocalhost: true,
      port,
      listeningPid: pid,
      ownedByWorkspace: false,
      foreignPid: pid,
      foreignCmd: sp.javaCommand || fullArgs.slice(0, 120),
      foreignCwd: sp.userDir || cwd,
      reason: `Port ${port} is used by another JVM (PID ${pid}${sp.userDir ? ` in ${sp.userDir}` : ''}) outside this window`,
    } as LocalPortOwnershipResult & { foreignPid?: string };
  }

  // Non-Java process (e.g. Docker port-forward / nginx / ssh tunnel) — allow Actuator identity check to decide
  if (/docker|com\.docker|colima|orbstack|lima|vpnkit|ssh/i.test(fullArgs)) {
    return {
      isLocalhost: true,
      port,
      listeningPid: pid,
      ownedByWorkspace: true,
      reason: `Port ${port} forwarded by container runtime (${path.basename(fullArgs.split(/\s+/)[0] || 'docker')})`,
    };
  }

  return {
    isLocalhost: true,
    port,
    listeningPid: pid,
    ownedByWorkspace: false,
    foreignCmd: fullArgs.slice(0, 120),
    foreignCwd: cwd,
    reason: `Port ${port} is used by another process (PID ${pid}${cwd ? ` in ${cwd}` : ''}) outside this window`,
  };
}

/**
 * Secondary verification using Actuator /env and /beans payloads so even across containers or on Windows,
 * we don't accidentally attach to an unrelated Spring Boot app running on the same default port.
 */
export function verifyActuatorMatchesWorkspace(
  snap: {
    online: boolean;
    env?: { propertySources?: Array<{ name: string; properties?: Record<string, unknown> }> };
    beans?: Array<{ name: string; type: string }>;
  },
  identity: WorkspaceJvmIdentity
): { matches: boolean; reason?: string } {
  if (!snap.online) return { matches: true };

  // 1. Check user.dir from /actuator/env systemProperties
  const extractProp = (key: string): string | undefined => {
    for (const ps of snap.env?.propertySources ?? []) {
      const raw = ps.properties?.[key];
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
      if (raw && typeof raw === 'object' && 'value' in raw) {
        const v = (raw as { value?: unknown }).value;
        if (typeof v === 'string' && v.trim()) return v.trim();
      }
    }
    return undefined;
  };

  const remoteUserDir = extractProp('user.dir');
  if (remoteUserDir && identity.workspaceRoots.length > 0) {
    // Only reject if remoteUserDir is clearly a host path (not a container path like /app or /workspace)
    const looksLikeContainerPath = /^\/(?:app|workspace|usr|opt|srv|code)(?:\/|$)/i.test(remoteUserDir);
    if (!looksLikeContainerPath && !isPathWithinWorkspace(remoteUserDir, identity.workspaceRoots)) {
      return {
        matches: false,
        reason: `Actuator reports user.dir='${remoteUserDir}' which is outside this workspace`,
      };
    }
  }

  // 2. Check spring.application.name if both sides define it
  const remoteAppName = extractProp('spring.application.name');
  if (
    remoteAppName &&
    identity.appNames.length > 0 &&
    !identity.appNames.some((n) => n.toLowerCase() === remoteAppName.toLowerCase())
  ) {
    return {
      matches: false,
      reason: `Actuator reports spring.application.name='${remoteAppName}' (this workspace expects ${identity.appNames.join(' / ')})`,
    };
  }

  // 3. Check /actuator/beans against workspace packages / @SpringBootApplication FQNs
  if (snap.beans && snap.beans.length > 0 && identity.appFqns.length > 0) {
    const beanTypes = snap.beans.map((b) => b.type.replace(/\$\$SpringCGLIB\$\$.*$/, ''));
    const hasAppFqn = identity.appFqns.some((fqn) => beanTypes.includes(fqn));
    const hasAppPkg = identity.appPackages.some((pkg) => pkg && beanTypes.some((t) => t.startsWith(pkg + '.')));
    if (!hasAppFqn && !hasAppPkg) {
      return {
        matches: false,
        reason: `Actuator beans do not match any @SpringBootApplication class or package in this workspace`,
      };
    }
  }

  return { matches: true };
}
