import * as cp from 'child_process';

export interface ExecFileOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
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

  return new Promise((resolve, reject) => {
    cp.execFile(
      cmd,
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
