import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileAsync } from '../utils/exec';

export { execFileAsync };

export interface WorkspaceJvmIdentity {
  workspaceRoots: string[];
  /**
   * Optional parent workspace folders when `workspaceRoots` is narrowed to a single
   * submodule/service (e.g. `mvn -pl service-a spring-boot:run` launched with `cwd` at repo root).
   */
  parentWorkspaceRoots?: string[];
  /**
   * Optional configured/detected Actuator base URL used as a verified local-port PID fallback
   * when `jcmd -l` omits a running local JVM or lacks Spring keywords on its command line.
   */
  actuatorUrl?: string;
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

/**
 * Parses `netstat -ano -p tcp` output on Windows to find the PID listening on `targetPort`.
 */
export function parseWindowsNetstatListeningPid(raw: string, targetPort: number): string | undefined {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!/^TCP\s+/i.test(trimmed) || !/\bLISTENING\b/i.test(trimmed)) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 5) continue;
    const portM = cols[1].match(/:(\d+)$/);
    if (portM && Number(portM[1]) === targetPort && /^\d+$/.test(cols[4])) {
      return cols[4];
    }
  }
  return undefined;
}

/**
 * Parses `netstat -ano -p tcp` output on Windows to find all TCP listening ports owned by `targetPid`.
 */
export function parseWindowsNetstatPortsForPid(raw: string, targetPid: string): number[] {
  const ports: number[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!/^TCP\s+/i.test(trimmed) || !/\bLISTENING\b/i.test(trimmed)) continue;
    const cols = trimmed.split(/\s+/);
    if (cols.length < 5 || cols[4] !== targetPid) continue;
    const portM = cols[1].match(/:(\d+)$/);
    if (portM) {
      const port = Number(portM[1]);
      if (Number.isFinite(port) && port > 0 && port < 65536 && !ports.includes(port)) {
        ports.push(port);
      }
    }
  }
  return ports;
}

async function getProcessArgs(pid: string): Promise<string> {
  if (!/^\d+$/.test(pid)) return '';
  if (process.platform === 'win32') {
    try {
      return (
        await execFileAsync(
          'powershell',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
          ],
          2200
        )
      ).trim();
    } catch {
      return '';
    }
  }
  try {
    return (await execFileAsync('ps', ['-p', pid, '-o', 'args='], 1800)).trim();
  } catch {
    return '';
  }
}

/**
 * Discovers the local TCP listening port of a running JVM PID across macOS, Linux, and Windows.
 */
export async function getListeningPortForPid(pid: string): Promise<number | undefined> {
  if (!pid || !/^\d+$/.test(pid)) return undefined;
  let ports: number[] = [];
  if (process.platform === 'win32') {
    try {
      const out = await execFileAsync('netstat', ['-ano', '-p', 'tcp'], 2000);
      ports = parseWindowsNetstatPortsForPid(out, pid);
    } catch {
      return undefined;
    }
  } else {
    try {
      const out = await execFileAsync(
        'lsof',
        ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN', '-Fn'],
        1800
      );
      for (const line of out.split(/\r?\n/)) {
        if (!line.startsWith('n')) continue;
        const m = line.match(/:(\d+)\s*$/);
        if (m) {
          const port = Number(m[1]);
          if (Number.isFinite(port) && port > 0 && port < 65536) ports.push(port);
        }
      }
    } catch {
      return undefined;
    }
  }
  if (ports.length === 0) return undefined;
  const httpLike = ports.find((p) => (p >= 8000 && p <= 9999) || p === 80 || p === 443 || (p >= 3000 && p <= 4999));
  return httpLike ?? ports[0];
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
  if (cmdLower.includes('spring-boot:run') || cmdLower.includes('bootrun')) {
    return false;
  }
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
    listOut = '';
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
    const classOrNameMatches =
      classLower.some((c) => cmdLower.includes(c) || argsNorm.includes(c)) ||
      nameLower.some((n) => n.length >= 3 && (cmdLower.includes(n) || argsNorm.includes(n)));
    const parentCwdMatches =
      Boolean(identity.parentWorkspaceRoots?.length) &&
      isPathWithinWorkspace(effectiveCwd, identity.parentWorkspaceRoots!);

    // If neither cwd nor ps args confirmed it yet, check jcmd VM.system_properties when preferred,
    // matching app FQN/class, or launched from a parent workspace root (multi-module mvn/gradle run)
    if (
      !cwdMatches &&
      !pathInArgsMatches &&
      (isPreferred || exactFqnMatches || classOrNameMatches || parentCwdMatches)
    ) {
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
      if (!pathInArgsMatches && sysProps.javaCommand) {
        const jcLower = sysProps.javaCommand.toLowerCase();
        if (
          fqnLower.some((fqn) => jcLower.includes(fqn)) ||
          ((parentCwdMatches || isPathWithinWorkspace(sysProps.userDir, identity.parentWorkspaceRoots ?? [])) &&
            classLower.some((c) => jcLower.includes(c)))
        ) {
          pathInArgsMatches = true;
        }
      }
    }

    const parentRootWithModuleMatch =
      !cwdMatches &&
      !pathInArgsMatches &&
      (parentCwdMatches || isPathWithinWorkspace(effectiveCwd, identity.parentWorkspaceRoots ?? [])) &&
      (exactFqnMatches || classOrNameMatches);

    // HARD ISOLATION GATE:
    // If we know the process's cwd and it is NOT inside this workspace AND its classpath/args are NOT inside this workspace, REJECT!
    if (!cwdMatches && !pathInArgsMatches && !parentRootWithModuleMatch) {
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

    // Require workspace proof AND at least some Spring/app evidence (or preferredPid).
    // If the process is already proven inside this workspace (e.g. `java -jar target/app.jar` or `@argfile` launcher),
    // inspect VM.system_properties & listening port before rejecting it.
    let hasSpringEvidence =
      isPreferred ||
      exactFqnMatches ||
      classLower.some((c) => cmdLower.includes(c) || argsNorm.includes(c)) ||
      cmdLower.includes('spring') ||
      cmdLower.includes('application') ||
      argsNorm.includes('spring-boot') ||
      argsNorm.includes('org.springframework');

    if (!hasSpringEvidence && (cwdMatches || pathInArgsMatches)) {
      if (!sysProps) {
        sysProps = await getJvmSystemPropertiesBrief(proc.pid);
      }
      const spCp = (sysProps.classPath || '').toLowerCase();
      const spCmd = (sysProps.javaCommand || '').toLowerCase();
      if (
        spCp.includes('spring-boot') ||
        spCp.includes('springframework') ||
        fqnLower.some((f) => spCmd.includes(f)) ||
        classLower.some((c) => spCmd.includes(c)) ||
        nameLower.some((n) => n.length >= 3 && spCmd.includes(n)) ||
        spCmd.includes('spring') ||
        spCmd.includes('application')
      ) {
        hasSpringEvidence = true;
        score += 10;
        reasons.push('Spring classpath/command');
      } else {
        const listeningPort = await getListeningPortForPid(proc.pid);
        if (listeningPort) {
          hasSpringEvidence = true;
          score += 8;
          reasons.push(`listening on :${listeningPort}`);
        }
      }
    }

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

  // Fallback: if Actuator URL is known, check the verified local port listener PID
  // (catches local JVMs omitted by `jcmd -l` due to custom tmpdir / PerfDisableSharedMem / fat-jar names).
  if (identity.actuatorUrl) {
    try {
      const portCheck = await verifyLocalPortOwnership(identity.actuatorUrl, identity, preferredPid);
      const lpid = portCheck.listeningPid;
      if (
        portCheck.isLocalhost &&
        portCheck.ownedByWorkspace &&
        lpid &&
        !verified.some((v) => v.pid === lpid)
      ) {
        const fullArgs = await getProcessArgs(lpid);
        const isContainerProxy = /docker|com\.docker|colima|orbstack|lima|vpnkit|ssh/i.test(fullArgs);
        if (!isContainerProxy) {
          const looksJava = /\bjava(?:\.exe)?\b/i.test(fullArgs);
          const sp = await getJvmSystemPropertiesBrief(lpid);
          const jcmdReachable = Boolean(sp.userDir || sp.javaCommand || sp.classPath);
          if (looksJava || jcmdReachable) {
            const [cwd, logFile] = await Promise.all([
              getProcessCwd(lpid),
              findOpenLogFileForPid(lpid, sp),
            ]);
            verified.push({
              pid: lpid,
              cmd: sp.javaCommand || fullArgs.slice(0, 120) || `PID ${lpid}`,
              cwd: cwd || sp.userDir,
              logFile,
              matchReason: `listening on workspace Actuator port :${portCheck.port ?? '?'}`,
              score: (preferredPid && lpid === preferredPid ? 50 : 0) + 35,
            });
          }
        }
      }
    } catch {
      // ignore fallback probe failure
    }
  }

  return verified.sort((a, b) => b.score - a.score).slice(0, 5);
}

/**
 * Produces an accurate, user-friendly explanation when no local host JVM PID can be attached via `jcmd`
 * (distinguishing Docker/container/remote Actuator targets from an offline local app).
 */
export async function describeMissingLocalJvmError(
  identity: WorkspaceJvmIdentity | undefined,
  actionLabel = 'jcmd diagnostics'
): Promise<string> {
  if (identity?.actuatorUrl) {
    try {
      const portCheck = await verifyLocalPortOwnership(identity.actuatorUrl, identity);
      if (!portCheck.isLocalhost) {
        return `Actuator is connected to a remote host (${identity.actuatorUrl}) — ${actionLabel} requires a local JVM process on this machine.`;
      }
      if (portCheck.ownedByWorkspace && /container runtime/i.test(portCheck.reason)) {
        return `Actuator is connected via ${portCheck.reason} — ${actionLabel} requires a local host JVM process (jcmd cannot attach across container boundaries).`;
      }
    } catch {
      // fall through
    }
  }
  return 'No running local JVM found for this workspace window.';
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

  let pid: string | undefined;
  if (process.platform === 'win32') {
    try {
      const out = await execFileAsync('netstat', ['-ano', '-p', 'tcp'], 2000);
      pid = parseWindowsNetstatListeningPid(out, port);
    } catch {
      return {
        isLocalhost: true,
        port,
        ownedByWorkspace: true,
        reason: 'Windows netstat unavailable; deferred to Actuator identity check',
      };
    }
  } else {
    try {
      const out = await execFileAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'], 1800);
      for (const line of out.split(/\r?\n/)) {
        if (line.startsWith('p') && /^\d+$/.test(line.slice(1).trim())) {
          pid = line.slice(1).trim();
          break;
        }
      }
    } catch {
      return {
        isLocalhost: true,
        port,
        ownedByWorkspace: true,
        reason: 'No local listener PID resolved via lsof',
      };
    }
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
    const jcLower = (sp.javaCommand || '').toLowerCase();
    const fqnMatch = identity.appFqns.some((fqn) => {
      const lower = fqn.toLowerCase();
      return lower && (jcLower.includes(lower) || argsNorm.includes(lower));
    });
    const inParentRoot =
      Boolean(identity.parentWorkspaceRoots?.length) &&
      (isPathWithinWorkspace(sp.userDir, identity.parentWorkspaceRoots!) ||
        isPathWithinWorkspace(cwd, identity.parentWorkspaceRoots!));
    const classOrNameMatch =
      identity.appClassNames.some((c) => {
        const lower = c.toLowerCase();
        return lower && (jcLower.includes(lower) || argsNorm.includes(lower));
      }) ||
      identity.appNames.some((n) => {
        const lower = n.toLowerCase();
        return lower.length >= 3 && (jcLower.includes(lower) || argsNorm.includes(lower));
      });
    const moduleBasenameInCp =
      inParentRoot &&
      normRoots.some((root) => {
        const base = path.basename(root);
        return base.length >= 2 && (cpNorm.includes('/' + base + '/') || cpNorm.includes(base + '/target/') || cpNorm.includes(base + '/build/'));
      });
    if (
      isPathWithinWorkspace(sp.userDir, identity.workspaceRoots) ||
      normRoots.some((root) => cpNorm.includes(root + '/')) ||
      fqnMatch ||
      moduleBasenameInCp ||
      (inParentRoot && classOrNameMatch)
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
    const inActiveRoots = isPathWithinWorkspace(remoteUserDir, identity.workspaceRoots);
    const inParentRoots =
      Boolean(identity.parentWorkspaceRoots?.length) &&
      isPathWithinWorkspace(remoteUserDir, identity.parentWorkspaceRoots!);
    if (!looksLikeContainerPath && !inActiveRoots && !inParentRoots) {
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
