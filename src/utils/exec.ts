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

const JDK_TOOLS = new Set(['jcmd', 'jfr', 'jstack', 'jps', 'java']);
const SYSTEM_SBIN_TOOLS = new Set(['lsof']);
const resolvedToolCache = new Map<string, string>();

export function clearResolvedToolCache(): void {
  resolvedToolCache.clear();
}

/**
 * Resolves JDK CLI binaries (`jcmd`, `jfr`, `jstack`, `jps`, `java`) and system tools
 * (`lsof` in `/usr/sbin`) when VS Code is launched from a GUI environment whose PATH
 * omits SDKMAN / Homebrew / JAVA_HOME / `/usr/sbin`.
 */
export function resolveJdkTool(cmd: string): string {
  if (!JDK_TOOLS.has(cmd) && !SYSTEM_SBIN_TOOLS.has(cmd)) return cmd;
  const cached = resolvedToolCache.get(cmd);
  if (cached) return cached;

  if (SYSTEM_SBIN_TOOLS.has(cmd)) {
    if (process.platform !== 'win32') {
      const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
      for (const dir of [...pathDirs, '/usr/sbin', '/sbin', '/usr/bin']) {
        const p = path.join(dir, cmd);
        try {
          if (fs.existsSync(p)) {
            resolvedToolCache.set(cmd, p);
            return p;
          }
        } catch {
          // ignore
        }
      }
    }
    return cmd;
  }

  const binName = process.platform === 'win32' ? `${cmd}.exe` : cmd;
  const candidates: string[] = [];

  if (process.env.JAVA_HOME) {
    candidates.push(path.join(process.env.JAVA_HOME, 'bin', binName));
  }
  const home = os.homedir();
  candidates.push(
    path.join(home, '.sdkman', 'candidates', 'java', 'current', 'bin', binName),
    path.join(home, '.asdf', 'shims', binName),
    path.join(home, '.jenv', 'shims', binName),
    path.join('/opt/homebrew/opt/openjdk/bin', binName),
    path.join('/usr/local/opt/openjdk/bin', binName)
  );

  // Also check PATH entries first if present
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const p = path.join(dir, binName);
    try {
      if (fs.existsSync(p)) {
        resolvedToolCache.set(cmd, p);
        return p;
      }
    } catch {
      // ignore
    }
  }

  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        resolvedToolCache.set(cmd, c);
        return c;
      }
    } catch {
      // ignore
    }
  }

  // macOS `/Library/Java/JavaVirtualMachines/*/Contents/Home/bin/<tool>`
  if (process.platform === 'darwin') {
    try {
      const jvmDir = '/Library/Java/JavaVirtualMachines';
      if (fs.existsSync(jvmDir)) {
        for (const entry of fs.readdirSync(jvmDir)) {
          const p = path.join(jvmDir, entry, 'Contents', 'Home', 'bin', binName);
          if (fs.existsSync(p)) {
            resolvedToolCache.set(cmd, p);
            return p;
          }
        }
      }
    } catch {
      // ignore
    }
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
