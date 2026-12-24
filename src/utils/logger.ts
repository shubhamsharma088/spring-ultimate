import type * as vscode from 'vscode';

export type LogSeverity = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogSeverity, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const MAX_RECENT_ENTRIES = 250;

class ExtensionLogger {
  private channel: vscode.OutputChannel | undefined;
  private minLevel: LogSeverity = 'info';
  private readonly recent: string[] = [];

  public init(channel: vscode.OutputChannel, level: LogSeverity = 'info'): void {
    this.channel = channel;
    this.minLevel = level;
  }

  public setLevel(level: LogSeverity): void {
    this.minLevel = level;
  }

  public getLevel(): LogSeverity {
    return this.minLevel;
  }

  public show(preserveFocus = true): void {
    this.channel?.show(preserveFocus);
  }

  public getRecentLogs(): string[] {
    return [...this.recent];
  }

  public debug(scope: string, message: string, detail?: unknown): void {
    this.write('debug', scope, message, detail);
  }

  public info(scope: string, message: string, detail?: unknown): void {
    this.write('info', scope, message, detail);
  }

  public warn(scope: string, message: string, detail?: unknown): void {
    this.write('warn', scope, message, detail);
  }

  public error(scope: string, message: string, detail?: unknown): void {
    this.write('error', scope, message, detail);
  }

  private write(level: LogSeverity, scope: string, message: string, detail?: unknown): void {
    const ts = new Date().toISOString();
    const suffix =
      detail === undefined
        ? ''
        : ` — ${detail instanceof Error ? detail.message : typeof detail === 'string' ? detail : safeStringify(detail)}`;
    const line = `[${ts}] [${level.toUpperCase()}] [${scope}] ${message}${suffix}`;

    this.recent.push(line);
    if (this.recent.length > MAX_RECENT_ENTRIES) {
      this.recent.splice(0, this.recent.length - MAX_RECENT_ENTRIES);
    }

    if (LEVEL_RANK[level] < LEVEL_RANK[this.minLevel]) return;
    this.channel?.appendLine(line);
  }
}

function safeStringify(val: unknown): string {
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export const logger = new ExtensionLogger();
