import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface ExecFileOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

const JDK_TOOLS = new Set(['jcmd', 'jfr', 'jstack', 'jps', 'java', 'javac', 'jar']);
const SYSTEM_SBIN_TOOLS = new Set(['lsof']);
const resolvedToolCache = new Map<string, string>();

export function clearResolvedToolCache(): void {
  resolvedToolCache.clear();
}

/**
 * Extracts a numeric major version hint from a JDK directory name (e.g. `temurin-21.jdk` -> 21, `jdk1.8.0_221` -> 8)
 * so newer JDK installations are preferred over older ones when scanning fallback directories.
 */
function parseJdkMajorVersion(name: string): number {
  const legacy = name.match(/(?:^|[^0-9])1\.(\d+)(?:[^0-9]|$)/);
  if (legacy) return Number(legacy[1]);
  const modern = name.match(/(?:^|[^0-9])(\d{2})(?:[^0-9]|$)/);
  if (modern) return Number(modern[1]);
  return 0;
}

/**
 * Resolves JDK CLI binaries (`jcmd`, `jfr`, `jstack`, `jps`, `java`, `javac`, `jar`) and system tools
 * (`lsof` in `/usr/sbin`) when VS Code is launched from a GUI environment whose PATH
 * omits SDKMAN / Homebrew / JAVA_HOME / `/usr/sbin`.
 *
 * On macOS, `/usr/bin/{java,javac,jcmd,...}` are stub trampolines that fail with
 * "Unable to locate a Java Runtime" when no Apple-registered JVM is active, so they are
 * intentionally deferred behind `JAVA_HOME`, non-stub `PATH` entries, SDKMAN, Homebrew,
 * and `/Library/Java/JavaVirtualMachines`.
 */
export function resolveJdkTool(cmd: string): string {
  if (!JDK_TOOLS.has(cmd) && !SYSTEM_SBIN_TOOLS.has(cmd)) return cmd;
  const cached = resolvedToolCache.get(cmd);
  if (cached) return cached;

  const tryCandidate = (p: string): string | undefined => {
    try {
      if (fs.existsSync(p)) {
        resolvedToolCache.set(cmd, p);
        return p;
      }
    } catch {
      // ignore
    }
    return undefined;
  };

  if (SYSTEM_SBIN_TOOLS.has(cmd)) {
    if (process.platform !== 'win32') {
      const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
      for (const dir of [...pathDirs, '/usr/sbin', '/sbin', '/usr/bin']) {
        const hit = tryCandidate(path.join(dir, cmd));
        if (hit) return hit;
      }
    }
    return cmd;
  }

  const binName = process.platform === 'win32' ? `${cmd}.exe` : cmd;

  // 1. Explicit JAVA_HOME always takes precedence over system stubs
  if (process.env.JAVA_HOME) {
    const hit = tryCandidate(path.join(process.env.JAVA_HOME, 'bin', binName));
    if (hit) return hit;
  }

  // 2. Non-stub PATH entries (on macOS, defer `/usr/bin/<jdkTool>` Apple stubs until after real JDKs)
  const deferredStubs: string[] = [];
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const p = path.join(dir, binName);
    if (process.platform === 'darwin' && path.resolve(dir) === '/usr/bin') {
      deferredStubs.push(p);
      continue;
    }
    const hit = tryCandidate(p);
    if (hit) return hit;
  }

  // 3. Common user/package-manager JDK installations (SDKMAN, mise, asdf, jenv, Homebrew)
  const home = os.homedir();
  const candidates: string[] = [
    path.join(home, '.sdkman', 'candidates', 'java', 'current', 'bin', binName),
    path.join(home, '.mise', 'shims', binName),
    path.join(home, '.asdf', 'shims', binName),
    path.join(home, '.jenv', 'shims', binName),
    path.join('/opt/homebrew/opt/openjdk/bin', binName),
    path.join('/usr/local/opt/openjdk/bin', binName),
  ];

  // Versioned Homebrew OpenJDK kegs (e.g. /opt/homebrew/opt/openjdk@21/bin)
  for (const brewOpt of ['/opt/homebrew/opt', '/usr/local/opt']) {
    try {
      if (fs.existsSync(brewOpt)) {
        const kegs = fs
          .readdirSync(brewOpt)
          .filter((e) => /^openjdk@\d+$/.test(e))
          .sort((a, b) => parseJdkMajorVersion(b) - parseJdkMajorVersion(a));
        for (const keg of kegs) {
          candidates.push(path.join(brewOpt, keg, 'bin', binName));
        }
      }
    } catch {
      // ignore
    }
  }

  // Any installed SDKMAN Java candidate if `current` symlink is missing
  try {
    const sdkJavaDir = path.join(home, '.sdkman', 'candidates', 'java');
    if (fs.existsSync(sdkJavaDir)) {
      const vers = fs
        .readdirSync(sdkJavaDir)
        .filter((e) => e !== 'current')
        .sort((a, b) => parseJdkMajorVersion(b) - parseJdkMajorVersion(a));
      for (const v of vers) {
        candidates.push(path.join(sdkJavaDir, v, 'bin', binName));
      }
    }
  } catch {
    // ignore
  }

  for (const c of candidates) {
    const hit = tryCandidate(c);
    if (hit) return hit;
  }

  // 4. macOS `/Library/Java/JavaVirtualMachines/*/Contents/Home/bin/<tool>` (newest major version first)
  if (process.platform === 'darwin') {
    try {
      const jvmDir = '/Library/Java/JavaVirtualMachines';
      if (fs.existsSync(jvmDir)) {
        const entries = fs
          .readdirSync(jvmDir)
          .sort((a, b) => parseJdkMajorVersion(b) - parseJdkMajorVersion(a));
        for (const entry of entries) {
          const hit = tryCandidate(path.join(jvmDir, entry, 'Contents', 'Home', 'bin', binName));
          if (hit) return hit;
        }
      }
    } catch {
      // ignore
    }
  }

  // 5. Last resort: deferred macOS `/usr/bin/<tool>` stub
  for (const stub of deferredStubs) {
    const hit = tryCandidate(stub);
    if (hit) return hit;
  }

  return cmd;
}

/**
 * Safe, non-shell process execution helper shared across runtime and actuator inspectors.
 */
export function execFileAsync(
  cmd: string,
  args: string[],
  timeoutOrOpts: number | ExecFileOptions = 3500
): Promise<string> {
  const opts: ExecFileOptions =
    typeof timeoutOrOpts === 'number' ? { timeoutMs: timeoutOrOpts } : timeoutOrOpts;
  const timeout = opts.timeoutMs ?? 3500;
  const maxBuffer = opts.maxBuffer ?? 4 * 1024 * 1024;
  const resolvedCmd = resolveJdkTool(cmd);

  return new Promise((resolve, reject) => {
    cp.execFile(
      resolvedCmd,
      args,
      { timeout, maxBuffer, cwd: opts.cwd, env: opts.env },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || err.message || String(err)).trim()));
          return;
        }
        resolve(stdout || '');
      }
    );
  });
}
