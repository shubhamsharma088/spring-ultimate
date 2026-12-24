import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SpringIndex } from '../index/springIndex';
import {
  detectSpringRuntimeSignal,
  ParsedLogEntry,
  SpringLogStreamParser,
  SpringRuntimeSignal,
  stripAnsi,
} from '../logs/logParser';
import { fetchActuatorSnapshot } from '../actuator/actuatorClient';

export type RuntimeSourceKind =
  | 'sidebar'
  | 'terminal'
  | 'debug'
  | 'actuator'
  | 'loki'
  | 'docker'
  | 'file'
  | 'editor'
  | 'external'
  | 'idle';

export type RuntimeStatus = 'starting' | 'running' | 'failed' | 'stopped' | 'idle';

export interface RuntimeSessionInfo {
  sessionId: number;
  attached: boolean;
  source: RuntimeSourceKind;
  sourceLabel: string;
  detail: string;
  status: RuntimeStatus;
  pid?: number;
  port?: number;
  scheme?: 'http' | 'https';
  contextPath?: string;
  actuatorBasePath?: string;
  activeProfiles?: string[];
  startupTimeSec?: number;
  javaVersion?: string;
  appClass?: string;
  startedAt?: number;
  terminalName?: string;
  canStopProcess: boolean;
  canDetach: boolean;
  telemetryOnly?: boolean;
  logCount: number;
  errorCount: number;
  warnCount: number;
}

export interface LogChunkEvent {
  added: ParsedLogEntry[];
  updatedLast?: ParsedLogEntry;
}

interface ManagedTerminalMeta {
  appKey: string;
  appLabel: string;
  profile: string;
  cmd: string;
  tmpLogFile?: string;
}

const MAX_BUFFERED_LOGS = 2000;
const SNIFF_LINE_LIMIT = 60;

const NON_APP_COMMAND_PREFIXES = new Set([
  'cd',
  'ls',
  'll',
  'la',
  'pwd',
  'git',
  'cat',
  'head',
  'tail',
  'grep',
  'rg',
  'find',
  'fd',
  'echo',
  'printf',
  'mkdir',
  'rm',
  'rmdir',
  'cp',
  'mv',
  'touch',
  'chmod',
  'chown',
  'ln',
  'wc',
  'sort',
  'uniq',
  'awk',
  'sed',
  'cut',
  'tr',
  'diff',
  'vim',
  'nvim',
  'vi',
  'nano',
  'emacs',
  'less',
  'more',
  'man',
  'ssh',
  'scp',
  'rsync',
  'curl',
  'wget',
  'http',
  'top',
  'htop',
  'btop',
  'ps',
  'kill',
  'pkill',
  'killall',
  'clear',
  'cls',
  'reset',
  'exit',
  'history',
  'export',
  'unset',
  'alias',
  'which',
  'whereis',
  'type',
  'brew',
  'apt',
  'apt-get',
  'yum',
  'dnf',
  'pacman',
  'code',
  'cursor',
  'open',
  'xdg-open',
  'jcmd',
  'jps',
  'lsof',
  'netstat',
  'ss',
  'ping',
  'dig',
  'nslookup',
  'ifconfig',
  'ip',
  'df',
  'du',
  'free',
  'uname',
  'whoami',
  'id',
  'date',
  'cal',
  'env',
  'printenv',
  'set',
  'npm',
  'npx',
  'yarn',
  'pnpm',
  'bun',
  'node',
  'python',
  'python3',
  'pip',
  'pip3',
  'go',
  'cargo',
  'rustc',
]);

function normalizeTerminalLine(raw: string): string {
  // Handle carriage-return progress overwrites (e.g. Maven download bars) by keeping final visible segment
  const cleaned = stripAnsi(raw);
  if (cleaned.includes('\r')) {
    const parts = cleaned.split('\r').filter((p) => p.length > 0);
    return parts.length > 0 ? parts[parts.length - 1] : '';
  }
  return cleaned;
}

function execFileAsync(cmd: string, args: string[], timeoutMs = 3500): Promise<string> {
  return new Promise((resolve, reject) => {
    cp.execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr?.trim() || err.message));
      else resolve(stdout);
    });
  });
}

export class SpringRuntimeSessionManager implements vscode.Disposable {
  private readonly _onDidIngestLogs = new vscode.EventEmitter<LogChunkEvent>();
  public readonly onDidIngestLogs = this._onDidIngestLogs.event;

  private readonly _onDidResetLogs = new vscode.EventEmitter<void>();
  public readonly onDidResetLogs = this._onDidResetLogs.event;

  private readonly _onDidSessionChange = new vscode.EventEmitter<RuntimeSessionInfo>();
  public readonly onDidSessionChange = this._onDidSessionChange.event;

  private readonly _onDidAppBecomeReady = new vscode.EventEmitter<RuntimeSessionInfo>();
  public readonly onDidAppBecomeReady = this._onDidAppBecomeReady.event;

  private readonly disposables: vscode.Disposable[] = [
    this._onDidIngestLogs,
    this._onDidResetLogs,
    this._onDidSessionChange,
    this._onDidAppBecomeReady,
  ];

  private parser: SpringLogStreamParser;
  private logEntries: ParsedLogEntry[] = [];
  private sessionSeq = 0;

  // Current active session state
  private session: RuntimeSessionInfo = {
    sessionId: 0,
    attached: false,
    source: 'idle',
    sourceLabel: 'Idle',
    detail: 'Listening for Spring Boot in any terminal, sidebar, or debugger — start your app or click Attach.',
    status: 'idle',
    canStopProcess: false,
    canDetach: false,
    logCount: 0,
    errorCount: 0,
    warnCount: 0,
  };

  // Active stream handles (at most one active stream feeds logEntries at a time)
  private activeStreamToken = 0;
  private activeTerminal: vscode.Terminal | undefined;
  private activeExecution: vscode.TerminalShellExecution | undefined;
  private activeDebugSessionId: string | undefined;
  private activeChildProc: cp.ChildProcess | undefined;
  private activePollTimer: NodeJS.Timeout | undefined;
  private activeFileWatcher: fs.FSWatcher | undefined;
  private activeFilePollTimer: NodeJS.Timeout | undefined;
  private tailedFileOffset = 0;
  private lastActuatorLen = 0;
  private lastLokiNs = 0;

  // Managed sidebar terminals & deduplication
  private readonly managedTerminals = new Map<vscode.Terminal, ManagedTerminalMeta>();
  private readonly managedTerminalsByKey = new Map<string, vscode.Terminal>();
  private readonly trackedExecutions = new WeakSet<vscode.TerminalShellExecution>();
  private readonly tempLogFiles = new Set<string>();

  constructor(private readonly index: SpringIndex) {
    this.parser = new SpringLogStreamParser(this.detectAppPrefixes());

    this.disposables.push(
      index.onDidChange(() => {
        // Refresh app prefixes for subsequent sessions while keeping active buffer intact
      }),
      vscode.window.onDidCloseTerminal((term) => this.handleTerminalClosed(term))
    );

    this.registerTerminalShellListeners();
    this.registerDebugAdapterTracker();
  }

  // ==================== PUBLIC GETTERS ====================

  public getSession(): RuntimeSessionInfo {
    return { ...this.session };
  }

  public getBufferedLogs(): ParsedLogEntry[] {
    return this.logEntries;
  }

  public getPreferredPid(): string | undefined {
    if (!this.session.pid) return undefined;
    if (this.session.status === 'stopped' || this.session.status === 'failed') return undefined;
    return String(this.session.pid);
  }

  public isRunningOrStarting(): boolean {
    return this.session.status === 'running' || this.session.status === 'starting';
  }

  public getActiveTerminal(): vscode.Terminal | undefined {
    return this.activeTerminal;
  }

  public focusActiveTerminal(): void {
    if (this.activeTerminal) {
      this.activeTerminal.show(false);
      return;
    }
    const firstManaged = this.managedTerminals.keys().next().value;
    if (firstManaged) {
      firstManaged.show(false);
      return;
    }
    vscode.window.showInformationMessage('No active Spring Boot terminal is currently attached.');
  }

  // ==================== TERMINAL SHELL INTEGRATION AUTO-ATTACH ====================

  private isAutoAttachEnabled(): boolean {
    return vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('autoAttachTerminals', true);
  }

  private registerTerminalShellListeners(): void {
    const winAny = vscode.window as unknown as Record<string, unknown>;
    if (typeof winAny.onDidStartTerminalShellExecution === 'function') {
      const startDisp = vscode.window.onDidStartTerminalShellExecution((event) => {
        this.handleShellExecutionStart(event);
      });
      this.disposables.push(startDisp);
    }

    if (typeof winAny.onDidEndTerminalShellExecution === 'function') {
      const endDisp = vscode.window.onDidEndTerminalShellExecution((event) => {
        if (this.activeExecution && event.execution === this.activeExecution) {
          const code = event.exitCode;
          const label =
            code === undefined
              ? 'Process ended'
              : code === 0
                ? 'Process exited cleanly (code 0)'
                : `Process exited (code ${code})`;
          this.markStopped(label);
        }
      });
      this.disposables.push(endDisp);
    }
  }

  private isLikelySpringCommand(cmd: string): boolean {
    if (!cmd) return false;
    const trimmed = cmd.trim();
    const lower = trimmed.toLowerCase();

    // Exclude build-only / test-only Maven & Gradle tasks so they don't hijack a running app
    if (
      /\b(?:mvnw?|gradlew?)\b/.test(lower) &&
      !/\b(?:spring-boot:run|bootrun|boottestrun|quarkus:dev|micronaut:run)\b/i.test(lower)
    ) {
      return false;
    }

    if (/\bspring-boot:run\b/i.test(lower)) return true;
    if (/\bbootrun\b/i.test(lower) || /\bboottestrun\b/i.test(lower)) return true;
    if (/(?:^|[\s/\\])spring\s+run\b/i.test(lower)) return true;
    if (/(?:^|[\s/\\])java(?:\.exe)?\b/.test(lower)) {
      if (/\s-(?:jar|cp|classpath|m|--module-path)\b/i.test(trimmed)) return true;
      if (/\s@\S+\.argfile\b/i.test(trimmed)) return true;
      if (/-Dspring\b|org\.springframework/i.test(trimmed)) return true;
      if (/application\b|spring/i.test(lower)) return true;
    }

    // Match any indexed @SpringBootApplication class name directly in command line
    for (const app of this.index.getSpringBootApps()) {
      if (app.className && trimmed.includes(app.className)) {
        return true;
      }
    }

    return false;
  }

  private isNonAppShellCommand(cmd: string): boolean {
    const trimmed = cmd.trim();
    if (!trimmed) return false; // Empty command line (low confidence) -> sniff output
    const firstToken = trimmed.split(/\s+/)[0]?.replace(/^.*\//, '').toLowerCase() ?? '';
    if (NON_APP_COMMAND_PREFIXES.has(firstToken)) return true;
    if (/^(?:\.?\/)?(?:mvnw?|gradlew?)\s+(?:clean|test|compile|verify|package|install|check|build|dependencies|help)\b/i.test(trimmed)) {
      return true;
    }
    if (/^docker(?:\s+compose|-compose)\s+(?:ps|down|stop|rm|pull|build|images|exec)\b/i.test(trimmed)) {
      return true;
    }
    return false;
  }

  private handleShellExecutionStart(event: vscode.TerminalShellExecutionStartEvent): void {
    if (this.trackedExecutions.has(event.execution)) {
      return;
    }

    const managed = this.managedTerminals.get(event.terminal);
    if (managed) {
      this.trackedExecutions.add(event.execution);
      const label = `Sidebar: ${managed.appLabel}`;
      this.attachToShellExecution(event.terminal, event.execution, 'sidebar', label, managed.cmd);
      return;
    }

    if (!this.isAutoAttachEnabled()) return;

    const cmd = event.execution.commandLine?.value?.trim() ?? '';
    if (this.isLikelySpringCommand(cmd)) {
      this.trackedExecutions.add(event.execution);
      const shortCmd = cmd.length > 64 ? cmd.slice(0, 61) + '...' : cmd;
      const label = `Terminal (${event.terminal.name}): ${shortCmd}`;
      this.attachToShellExecution(event.terminal, event.execution, 'terminal', label, cmd);
      return;
    }

    if (!this.isNonAppShellCommand(cmd)) {
      // Custom script / alias / low-confidence command line: silently sniff first N lines for Spring Boot output
      this.trackedExecutions.add(event.execution);
      void this.sniffShellExecutionForSpring(event.terminal, event.execution, cmd);
    }
  }

  private attachToShellExecution(
    terminal: vscode.Terminal,
    execution: vscode.TerminalShellExecution,
    source: 'sidebar' | 'terminal',
    sourceLabel: string,
    cmd: string,
    preBufferedLines: string[] = []
  ): void {
    this.stopNonTerminalResources();
    this.activeTerminal = terminal;
    this.activeExecution = execution;
    this.activeDebugSessionId = undefined;
    const token = ++this.activeStreamToken;

    this.resetLogsInternal();
    this.startNewSession({
      source,
      sourceLabel,
      detail: `Attached to ${sourceLabel}`,
      status: 'starting',
      terminalName: terminal.name,
      canStopProcess: true,
      canDetach: true,
    });

    if (preBufferedLines.length > 0) {
      this.ingestRawLines(preBufferedLines);
    }

    void this.consumeAsyncTextStream(execution.read(), token, () => {
      if (this.activeStreamToken === token && this.session.status !== 'stopped') {
        this.markStopped(`Stream ended (${sourceLabel})`);
      }
    });

    void cmd;
  }

  private async sniffShellExecutionForSpring(
    terminal: vscode.Terminal,
    execution: vscode.TerminalShellExecution,
    cmd: string
  ): Promise<void> {
    let stream: AsyncIterable<string>;
    try {
      stream = execution.read();
    } catch {
      return;
    }

    const buffered: string[] = [];
    let partial = '';
    let seenLines = 0;
    let promotedToken: number | undefined;

    try {
      for await (const chunk of stream) {
        if (promotedToken !== undefined) {
          if (this.activeStreamToken !== promotedToken) {
            return; // Detached or superseded
          }
          partial += chunk;
          const parts = partial.split('\n');
          partial = parts.pop() ?? '';
          const cleaned = parts.map(normalizeTerminalLine).filter((l) => l.trim().length > 0);
          if (cleaned.length > 0) this.ingestRawLines(cleaned);
          continue;
        }

        partial += chunk;
        const parts = partial.split('\n');
        partial = parts.pop() ?? '';

        for (const raw of parts) {
          const line = normalizeTerminalLine(raw);
          if (!line.trim()) continue;
          buffered.push(line);
          seenLines++;

          const sig = detectSpringRuntimeSignal(line);
          if (sig?.isSpringSignature) {
            // Promote! Attach seamlessly with all lines from the beginning
            this.stopNonTerminalResources();
            this.activeTerminal = terminal;
            this.activeExecution = execution;
            this.activeDebugSessionId = undefined;
            promotedToken = ++this.activeStreamToken;

            const shortCmd = cmd ? (cmd.length > 52 ? cmd.slice(0, 49) + '...' : cmd) : 'Spring Boot';
            const label = `Terminal (${terminal.name}): ${shortCmd}`;
            this.resetLogsInternal();
            this.startNewSession({
              source: 'terminal',
              sourceLabel: label,
              detail: `Auto-attached to ${label}`,
              status: 'starting',
              terminalName: terminal.name,
              canStopProcess: true,
              canDetach: true,
            });
            this.ingestRawLines(buffered);
            break;
          }

          if (seenLines >= SNIFF_LINE_LIMIT) {
            return; // Not a Spring Boot process — stop sniffing silently
          }
        }
      }

      if (promotedToken !== undefined && this.activeStreamToken === promotedToken) {
        if (partial.trim()) {
          this.ingestRawLines([normalizeTerminalLine(partial)]);
        }
        if (this.session.status !== 'stopped') {
          this.markStopped(`Process ended (${this.session.sourceLabel})`);
        }
      }
    } catch {
      // Stream aborted or terminal disposed
    }
  }

  private async consumeAsyncTextStream(
    stream: AsyncIterable<string>,
    token: number,
    onDone: () => void
  ): Promise<void> {
    let partial = '';
    try {
      for await (const chunk of stream) {
        if (this.activeStreamToken !== token) return;
        partial += chunk;
        const parts = partial.split('\n');
        partial = parts.pop() ?? '';
        const cleaned = parts.map(normalizeTerminalLine).filter((l) => l.trim().length > 0);
        if (cleaned.length > 0) {
          this.ingestRawLines(cleaned);
        }
      }
      if (this.activeStreamToken === token && partial.trim()) {
        this.ingestRawLines([normalizeTerminalLine(partial)]);
      }
    } catch {
      // Ignore stream close errors
    } finally {
      if (this.activeStreamToken === token) {
        onDone();
      }
    }
  }

  // ==================== SIDEBAR MANAGED TERMINAL LAUNCH ====================

  public async launchManagedSpringTerminal(opts: {
    appKey: string;
    appLabel: string;
    terminalName: string;
    cwd: string;
    cmd: string;
    profile: string;
  }): Promise<vscode.Terminal> {
    const existing = this.managedTerminalsByKey.get(opts.appKey);
    if (existing) {
      this.cleanupManagedTerminal(existing);
      existing.dispose();
    }

    const term = vscode.window.createTerminal({
      name: opts.terminalName,
      cwd: opts.cwd,
      env: {
        SPRING_OUTPUT_ANSI_ENABLED: 'ALWAYS',
      },
    });

    const meta: ManagedTerminalMeta = {
      appKey: opts.appKey,
      appLabel: opts.appLabel,
      profile: opts.profile,
      cmd: opts.cmd,
    };
    this.managedTerminals.set(term, meta);
    this.managedTerminalsByKey.set(opts.appKey, term);
    term.show(true);

    // Wait briefly for VS Code shell integration so we can run cleanly with native stream capture
    const shellInt = await this.waitForShellIntegration(term, 1500);
    if (shellInt) {
      try {
        const exec = shellInt.executeCommand(opts.cmd);
        this.trackedExecutions.add(exec);
        this.attachToShellExecution(
          term,
          exec,
          'sidebar',
          `Sidebar: ${opts.appLabel} (${opts.profile})`,
          opts.cmd
        );
        return term;
      } catch {
        // Fall through to tee fallback below
      }
    }

    // Fallback when shell integration is disabled or unavailable in this IDE/shell
    if (process.platform !== 'win32') {
      const tmpLog = path.join(os.tmpdir(), `spring-ultimate-run-${process.pid}-${Date.now()}.log`);
      try {
        fs.writeFileSync(tmpLog, '', 'utf8');
        meta.tmpLogFile = tmpLog;
        this.tempLogFiles.add(tmpLog);
        const escapedLog = tmpLog.replace(/"/g, '\\"');
        term.sendText(`(${opts.cmd}) 2>&1 | tee "${escapedLog}"`, true);
        this.startFileTailing(tmpLog, {
          source: 'sidebar',
          sourceLabel: `Sidebar: ${opts.appLabel} (${opts.profile})`,
          terminal: term,
          status: 'starting',
        });
        return term;
      } catch {
        // Fall through to plain sendText
      }
    }

    term.sendText(opts.cmd, true);
    this.stopNonTerminalResources();
    this.activeTerminal = term;
    this.activeExecution = undefined;
    this.startNewSession({
      source: 'sidebar',
      sourceLabel: `Sidebar: ${opts.appLabel} (${opts.profile})`,
      detail: `Started in terminal (shell integration unavailable — probing Actuator)`,
      status: 'starting',
      terminalName: term.name,
      canStopProcess: true,
      canDetach: true,
    });
    // Probe Actuator once app has had a few seconds to boot
    setTimeout(() => void this.probeActuatorForFallback(), 4000);
    return term;
  }

  private waitForShellIntegration(
    term: vscode.Terminal,
    timeoutMs: number
  ): Promise<vscode.TerminalShellIntegration | undefined> {
    if (term.shellIntegration) {
      return Promise.resolve(term.shellIntegration);
    }
    const winAny = vscode.window as unknown as Record<string, unknown>;
    if (typeof winAny.onDidChangeTerminalShellIntegration !== 'function') {
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (si?: vscode.TerminalShellIntegration) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        disp.dispose();
        resolve(si);
      };
      const disp = vscode.window.onDidChangeTerminalShellIntegration((ev) => {
        if (ev.terminal === term && ev.shellIntegration) {
          finish(ev.shellIntegration);
        }
      });
      const timer = setTimeout(() => finish(term.shellIntegration), timeoutMs);
    });
  }

  public stopManagedOrAttachedApp(appKey?: string): boolean {
    if (appKey) {
      const managed = this.managedTerminalsByKey.get(appKey);
      if (managed) {
        this.cleanupManagedTerminal(managed);
        managed.dispose();
        this.markStopped('Stopped Spring Boot app');
        return true;
      }
    }

    if (this.activeTerminal) {
      if (this.managedTerminals.has(this.activeTerminal)) {
        const term = this.activeTerminal;
        this.cleanupManagedTerminal(term);
        term.dispose();
        this.markStopped('Stopped Spring Boot app');
        return true;
      }
      // User's own terminal: send Ctrl+C politely rather than killing their shell tab
      this.activeTerminal.sendText('\x03', false);
      this.markStopped('Sent Ctrl+C to attached terminal');
      return true;
    }

    if (this.managedTerminalsByKey.size > 0) {
      const first = this.managedTerminalsByKey.values().next().value;
      if (first) {
        this.cleanupManagedTerminal(first);
        first.dispose();
        this.markStopped('Stopped Spring Boot app');
        return true;
      }
    }

    return false;
  }

  private handleTerminalClosed(term: vscode.Terminal): void {
    this.cleanupManagedTerminal(term);
    if (this.activeTerminal === term) {
      this.activeTerminal = undefined;
      this.activeExecution = undefined;
      this.stopNonTerminalResources();
      if (this.session.status === 'starting' || this.session.status === 'running') {
        this.markStopped('Terminal closed');
      }
    }
  }

  private cleanupManagedTerminal(term: vscode.Terminal): void {
    const meta = this.managedTerminals.get(term);
    if (!meta) return;
    this.managedTerminals.delete(term);
    if (this.managedTerminalsByKey.get(meta.appKey) === term) {
      this.managedTerminalsByKey.delete(meta.appKey);
    }
    if (meta.tmpLogFile) {
      this.safeUnlink(meta.tmpLogFile);
      this.tempLogFiles.delete(meta.tmpLogFile);
    }
  }

  // ==================== JAVA DEBUGGER AUTO-ATTACH ====================

  private registerDebugAdapterTracker(): void {
    try {
      const disp = vscode.debug.registerDebugAdapterTrackerFactory('*', {
        createDebugAdapterTracker: (debugSession) => {
          const typeLower = (debugSession.type || '').toLowerCase();
          const nameLower = (debugSession.name || '').toLowerCase();
          const isJvm =
            typeLower === 'java' ||
            typeLower.includes('spring') ||
            nameLower.includes('spring') ||
            nameLower.includes('application');
          if (!isJvm) return undefined;

          // If the Java debugger runs inside VS Code's integratedTerminal, shell integration handles stdout
          const consoleMode = String((debugSession.configuration as Record<string, unknown>)?.console ?? '');
          if (consoleMode === 'integratedTerminal') return undefined;

          let partial = '';
          let attachedToThisDebug = false;
          let myToken = 0;

          return {
            onDidSendMessage: (msg: { type?: string; event?: string; body?: { category?: string; output?: string } }) => {
              if (!this.isAutoAttachEnabled()) return;
              if (msg?.type !== 'event' || msg.event !== 'output') return;
              const cat = msg.body?.category ?? 'console';
              if (cat !== 'stdout' && cat !== 'stderr' && cat !== 'console') return;
              const output = msg.body?.output;
              if (!output) return;

              if (!attachedToThisDebug) {
                attachedToThisDebug = true;
                this.stopNonTerminalResources();
                this.activeTerminal = undefined;
                this.activeExecution = undefined;
                this.activeDebugSessionId = debugSession.id;
                myToken = ++this.activeStreamToken;
                this.resetLogsInternal();
                this.startNewSession({
                  source: 'debug',
                  sourceLabel: `Java Debug: ${debugSession.name}`,
                  detail: `Attached to Debug Session (${debugSession.name})`,
                  status: 'starting',
                  canStopProcess: false,
                  canDetach: true,
                });
              }

              if (this.activeStreamToken !== myToken) return;
              partial += output;
              const lines = partial.split('\n');
              partial = lines.pop() ?? '';
              const cleaned = lines.map(normalizeTerminalLine).filter((l) => l.trim().length > 0);
              if (cleaned.length > 0) this.ingestRawLines(cleaned);
            },
            onWillStopSession: () => {
              if (attachedToThisDebug && this.activeDebugSessionId === debugSession.id) {
                if (partial.trim()) this.ingestRawLines([normalizeTerminalLine(partial)]);
                this.activeDebugSessionId = undefined;
                this.markStopped(`Debug session ended (${debugSession.name})`);
              }
            },
          };
        },
      });
      this.disposables.push(disp);
    } catch {
      // Gracefully skip if debug API is unavailable
    }
  }

  // ==================== OTHER LOG SOURCES (DOCKER / LOKI / ACTUATOR / FILE / EDITOR) ====================

  public startDockerServiceLogs(composeFile: string, serviceName: string): void {
    this.stopAllStreams();
    this.resetLogsInternal();
    const cwd = path.dirname(composeFile);
    const file = path.basename(composeFile);
    const token = ++this.activeStreamToken;

    this.startNewSession({
      source: 'docker',
      sourceLabel: `Docker: ${serviceName}`,
      detail: `Streaming docker compose logs: ${serviceName}`,
      status: 'running',
      canStopProcess: false,
      canDetach: true,
    });

    const proc = cp.spawn('docker', ['compose', '-f', file, 'logs', '-f', '--tail=200', serviceName], { cwd });
    this.activeChildProc = proc;

    let buf = '';
    const onData = (d: Buffer) => {
      if (this.activeStreamToken !== token) return;
      buf += d.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      this.ingestRawLines(lines.map(normalizeTerminalLine));
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.on('close', (code) => {
      if (this.activeStreamToken === token) {
        if (buf.trim()) this.ingestRawLines([normalizeTerminalLine(buf)]);
        this.markStopped(`Docker logs stopped (code ${code ?? 0})`);
      }
      if (this.activeChildProc === proc) this.activeChildProc = undefined;
    });
  }

  public startLokiPolling(lokiBase: string, query: string, pid?: number): void {
    this.stopAllStreams();
    this.resetLogsInternal();
    const token = ++this.activeStreamToken;
    this.lastLokiNs = (Date.now() - 15 * 60 * 1000) * 1_000_000;

    this.startNewSession({
      source: 'loki',
      sourceLabel: `Loki (${lokiBase})`,
      detail: `Polling Loki (${lokiBase}) • ${query}`,
      status: 'running',
      pid,
      canStopProcess: false,
      canDetach: true,
    });

    const poll = async () => {
      if (this.activeStreamToken !== token) return;
      try {
        const endNs = Date.now() * 1_000_000;
        const url = `${lokiBase}/loki/api/v1/query_range?query=${encodeURIComponent(query)}&start=${this.lastLokiNs}&end=${endNs}&limit=300&direction=forward`;
        const res = await fetch(url);
        if (!res.ok) {
          this.updateDetail(`Loki HTTP ${res.status} (${lokiBase})`);
          return;
        }
        const json = (await res.json()) as {
          data?: { result?: Array<{ stream?: Record<string, string>; values?: Array<[string, string]> }> };
        };
        const rawLines: string[] = [];
        let maxTs = this.lastLokiNs;

        for (const streamObj of json.data?.result ?? []) {
          const labels = streamObj.stream ?? {};
          for (const [tsStr, line] of streamObj.values ?? []) {
            const tsNum = Number(tsStr);
            if (tsNum > maxTs) maxTs = tsNum;
            const timeStr = new Date(Math.floor(tsNum / 1_000_000)).toLocaleTimeString('en-GB', { hour12: false });
            const lvl = (labels.level || 'INFO').toUpperCase();
            if (line.trimStart().startsWith('{') || /^\d{2}:\d{2}:\d{2}/.test(line)) {
              rawLines.push(line);
            } else {
              rawLines.push(`${timeStr}.000 ${lvl} ${line}`);
            }
          }
        }
        if (maxTs > this.lastLokiNs) this.lastLokiNs = maxTs + 1;
        if (rawLines.length > 0 && this.activeStreamToken === token) {
          this.ingestRawLines(rawLines);
        }
      } catch (err) {
        this.updateDetail(`Loki unreachable: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    void poll();
    this.activePollTimer = setInterval(() => void poll(), 2000);
  }

  public startActuatorLogfilePolling(pid?: number): void {
    this.stopAllStreams();
    this.resetLogsInternal();
    const token = ++this.activeStreamToken;
    this.lastActuatorLen = 0;
    const url = `${this.index.getActuatorBaseUrl()}/logfile`;

    this.startNewSession({
      source: 'actuator',
      sourceLabel: 'Actuator /logfile',
      detail: `Polling ${url}`,
      status: 'running',
      pid,
      canStopProcess: false,
      canDetach: true,
    });

    const poll = async () => {
      if (this.activeStreamToken !== token) return;
      try {
        const auth = this.index.getActuatorAuthHeader();
        const res = await fetch(url, auth ? { headers: { Authorization: auth } } : undefined);
        if (!res.ok) {
          this.updateDetail(`/actuator/logfile HTTP ${res.status} (configure logging.file.name & expose 'logfile')`);
          return;
        }
        const text = await res.text();
        if (text.length < this.lastActuatorLen) this.lastActuatorLen = 0;
        if (text.length > this.lastActuatorLen && this.activeStreamToken === token) {
          const delta = text.slice(this.lastActuatorLen);
          this.lastActuatorLen = text.length;
          this.ingestRawLines(delta.split(/\r?\n/));
        }
      } catch (err) {
        this.updateDetail(`Actuator unreachable: ${err instanceof Error ? err.message : String(err)}`);
      }
    };

    void poll();
    this.activePollTimer = setInterval(() => void poll(), 2000);
  }

  public startActuatorHttpExchangesPolling(pid?: number, cmd?: string): void {
    this.stopAllStreams();
    this.resetLogsInternal();
    const token = ++this.activeStreamToken;
    const url = `${this.index.getActuatorBaseUrl()}/httpexchanges`;
    const seenKeys = new Set<string>();

    this.startNewSession({
      source: 'actuator',
      sourceLabel: pid ? `Actuator HTTP (PID ${pid})` : 'Actuator /httpexchanges',
      detail: `Streaming live HTTP requests from ${url} (set logging.file.name or restart in attached terminal for full app stdout)`,
      status: 'running',
      pid,
      appClass: cmd ? cmd.split(/\s+/)[0]?.split('.').pop() : undefined,
      canStopProcess: false,
      canDetach: true,
    });

    const poll = async () => {
      if (this.activeStreamToken !== token) return;
      try {
        const auth = this.index.getActuatorAuthHeader();
        const res = await fetch(url, auth ? { headers: { Authorization: auth } } : undefined);
        if (!res.ok) return;
        const json = (await res.json()) as {
          exchanges?: Array<{
            timestamp?: string;
            request?: { method?: string; uri?: string };
            response?: { status?: number };
            timeTaken?: string;
          }>;
        };
        const items = Array.isArray(json.exchanges) ? [...json.exchanges].reverse() : [];
        const newLines: string[] = [];
        for (const ex of items) {
          const ts = ex.timestamp || '';
          const method = ex.request?.method || 'GET';
          const uri = ex.request?.uri || '/';
          const status = ex.response?.status ?? 0;
          const key = `${ts}|${method}|${uri}|${status}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          const timeStr = ts ? new Date(ts).toLocaleTimeString('en-GB', { hour12: false }) : new Date().toLocaleTimeString('en-GB', { hour12: false });
          const lvl = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
          const dur = ex.timeTaken ? ` (${ex.timeTaken})` : '';
          newLines.push(`${timeStr}.000 ${lvl} ${pid ?? 0} --- [http] o.s.b.a.w.e.HttpExchanges : ${method} ${uri} -> ${status}${dur}`);
        }
        if (newLines.length > 0 && this.activeStreamToken === token) {
          this.ingestRawLines(newLines);
        }
      } catch {
        // ignore transient poll failure
      }
    };

    void poll();
    this.activePollTimer = setInterval(() => void poll(), 2000);
  }

  public startFileTailing(
    filePath: string,
    opts?: {
      source?: RuntimeSourceKind;
      sourceLabel?: string;
      terminal?: vscode.Terminal;
      status?: RuntimeStatus;
      pid?: number;
    }
  ): void {
    this.stopNonTerminalResources();
    this.activeTerminal = opts?.terminal;
    this.activeExecution = undefined;
    this.activeDebugSessionId = undefined;
    const token = ++this.activeStreamToken;
    this.resetLogsInternal();
    this.tailedFileOffset = 0;

    const label = opts?.sourceLabel ?? `File: ${path.basename(filePath)}`;
    this.startNewSession({
      source: opts?.source ?? 'file',
      sourceLabel: label,
      detail: opts?.terminal ? `Attached to ${label}` : `Tailing ${filePath}`,
      status: opts?.status ?? 'running',
      pid: opts?.pid,
      terminalName: opts?.terminal?.name,
      canStopProcess: Boolean(opts?.terminal),
      canDetach: true,
    });

    let partial = '';
    const readDelta = () => {
      if (this.activeStreamToken !== token) return;
      try {
        const stat = fs.statSync(filePath);
        if (stat.size < this.tailedFileOffset) this.tailedFileOffset = 0;
        if (stat.size > this.tailedFileOffset) {
          const fd = fs.openSync(filePath, 'r');
          const len = stat.size - this.tailedFileOffset;
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, this.tailedFileOffset);
          fs.closeSync(fd);
          this.tailedFileOffset = stat.size;

          partial += buf.toString('utf8');
          const lines = partial.split('\n');
          partial = lines.pop() ?? '';
          const cleaned = lines.map(normalizeTerminalLine).filter((l) => l.trim().length > 0);
          if (cleaned.length > 0) this.ingestRawLines(cleaned);
        }
      } catch {
        // Ignore transient rotation / creation race
      }
    };

    readDelta();
    try {
      this.activeFileWatcher = fs.watch(filePath, () => readDelta());
    } catch {
      // Poll fallback handles files that don't exist yet or don't emit fs.watch reliably
    }
    this.activeFilePollTimer = setInterval(readDelta, 500);
  }

  public async pickAndTailLogFile(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      filters: { Logs: ['log', 'txt', 'out', 'json'], All: ['*'] },
      openLabel: 'Tail Log File',
    });
    if (!uris || uris.length === 0) return;
    this.startFileTailing(uris[0].fsPath);
  }

  public loadFromText(text: string, label: string): void {
    this.stopAllStreams();
    this.resetLogsInternal();
    this.startNewSession({
      source: 'editor',
      sourceLabel: label,
      detail: `Loaded ${label}`,
      status: 'stopped',
      canStopProcess: false,
      canDetach: false,
    });
    this.ingestRawLines(text.split(/\r?\n/));
  }

  // ==================== EXTERNAL / ALREADY-RUNNING APP ATTACH ====================

  private async isBaseUrlListening(): Promise<boolean> {
    const baseUrl = this.index.getBaseUrl();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1400);
    try {
      await fetch(baseUrl, { method: 'HEAD', signal: ctrl.signal });
      clearTimeout(timer);
      return true;
    } catch (err) {
      clearTimeout(timer);
      // Any HTTP response succeeds above; fetch only throws on network/refused/abort
      void err;
      return false;
    }
  }

  /**
   * Smart Start-or-Attach check: verifies whether the Spring Boot app is already
   * running (either already attached, reachable over HTTP/Actuator, or present as a
   * matching local Spring JVM via jcmd). If running, attaches to the best live log &
   * telemetry source and returns { attached: true }; otherwise returns { attached: false }
   * so the caller can start the application.
   */
  public async detectAndAttachIfRunning(): Promise<{
    attached: boolean;
    alreadyAttached?: boolean;
    session: RuntimeSessionInfo;
  }> {
    // 1. Already attached to a live terminal, sidebar, or debug session
    if (
      this.session.attached &&
      this.isRunningOrStarting() &&
      (this.session.source === 'sidebar' ||
        this.session.source === 'terminal' ||
        this.session.source === 'debug')
    ) {
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, alreadyAttached: true, session: this.getSession() };
    }

    // 2. Actively probe whether the app is actually UP right now (Actuator, HTTP port, local JVM)
    const actuatorUrl = this.index.getActuatorBaseUrl();
    const auth = this.index.getActuatorAuthHeader();
    const [snap, httpUp, jvms] = await Promise.all([
      fetchActuatorSnapshot(actuatorUrl, auth),
      this.isBaseUrlListening(),
      this.discoverLocalSpringJvms(),
    ]);

    const appIsUp = snap.online || httpUp || jvms.length > 0;
    if (!appIsUp) {
      return { attached: false, session: this.getSession() };
    }

    // If we were already attached to a live external/actuator/loki/file stream and app is still up, keep it
    if (this.session.attached && this.isRunningOrStarting()) {
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, alreadyAttached: true, session: this.getSession() };
    }

    // Sync active profile from /actuator/env if available
    const envProfile = snap.env?.activeProfiles?.[0];
    if (envProfile && envProfile !== this.index.getActiveProfile()) {
      this.index.setActiveProfile(envProfile);
    }

    const matchedJvm = jvms[0];
    const detectedPid = matchedJvm ? Number(matchedJvm.pid) : undefined;

    // 3. Pick best live log + telemetry attachment for the already-running app
    if (snap.online && snap.availableEndpoints.includes('logfile')) {
      this.startActuatorLogfilePolling(detectedPid);
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, session: this.getSession() };
    }

    if (matchedJvm?.logFile) {
      this.startFileTailing(matchedJvm.logFile, {
        source: 'external',
        sourceLabel: `PID ${matchedJvm.pid} (${path.basename(matchedJvm.logFile)})`,
        pid: detectedPid,
      });
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, session: this.getSession() };
    }

    const diskLogFile = this.resolveConfiguredLogFilePath(snap.env);
    if (diskLogFile) {
      this.startFileTailing(diskLogFile, {
        source: 'file',
        sourceLabel: `Log file: ${path.basename(diskLogFile)}`,
        pid: detectedPid,
      });
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, session: this.getSession() };
    }

    const loki = await this.probeReachableLoki();
    if (loki) {
      this.startLokiPolling(loki.base, loki.query, detectedPid);
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, session: this.getSession() };
    }

    if (snap.online && snap.availableEndpoints.includes('httpexchanges')) {
      this.startActuatorHttpExchangesPolling(detectedPid, matchedJvm?.cmd);
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, session: this.getSession() };
    }

    if (matchedJvm) {
      this.attachExternalTelemetryOnly(matchedJvm.pid, matchedJvm.cmd, snap.online);
      return { attached: true, session: this.getSession() };
    }

    // App responded on HTTP / Actuator even without jcmd or logfile
    const portMatch = this.index.getBaseUrl().match(/:(\d+)(?:\/|$)/);
    this.startNewSession({
      source: 'external',
      sourceLabel: `Running App (${this.index.getBaseUrl()})`,
      detail: snap.online
        ? `Attached to running app (${actuatorUrl}) • Telemetry live, but external terminal stdout is OS-isolated — restart in attached terminal or set logging.file.name to stream logs.`
        : `Attached to running app (${this.index.getBaseUrl()}) • HTTP reachable (external terminal stdout is OS-isolated).`,
      status: 'running',
      canStopProcess: false,
      canDetach: true,
      telemetryOnly: true,
    });
    if (portMatch) {
      this.session.port = Number(portMatch[1]);
      this.emitSessionChange();
    }
    this._onDidAppBecomeReady.fire(this.getSession());
    return { attached: true, session: this.getSession() };
  }

  public async tryAutoAttachExternal(): Promise<boolean> {
    if (this.session.attached && this.isRunningOrStarting()) {
      return true;
    }

    // 1. Check if Actuator is online
    const actuatorUrl = this.index.getActuatorBaseUrl();
    const auth = this.index.getActuatorAuthHeader();
    const snap = await fetchActuatorSnapshot(actuatorUrl, auth);

    if (snap.online) {
      // Sync live profile from /actuator/env if available
      const envProfile = snap.env?.activeProfiles?.[0];
      if (envProfile && envProfile !== this.index.getActiveProfile()) {
        this.index.setActiveProfile(envProfile);
      }

      // 1a. Best option: /actuator/logfile is exposed
      if (snap.availableEndpoints.includes('logfile')) {
        this.startActuatorLogfilePolling();
        return true;
      }

      // 1b. Check if logging.file.name or logging.file.path exists on disk (Actuator env, config, logback, or logs/)
      const diskLogFile = this.resolveConfiguredLogFilePath(snap.env);
      if (diskLogFile) {
        this.startFileTailing(diskLogFile, {
          source: 'file',
          sourceLabel: `Log file: ${path.basename(diskLogFile)}`,
        });
        return true;
      }

      // 1c. Check if Loki is configured & reachable
      const loki = await this.probeReachableLoki();
      if (loki) {
        this.startLokiPolling(loki.base, loki.query);
        return true;
      }

      // 1d. Check local Spring JVM via jcmd -l (+ open log files / redirected stdout via lsof)
      const jvms = await this.discoverLocalSpringJvms();
      if (jvms.length > 0) {
        const chosen = jvms[0];
        if (chosen.logFile) {
          this.startFileTailing(chosen.logFile, {
            source: 'external',
            sourceLabel: `PID ${chosen.pid} (${path.basename(chosen.logFile)})`,
            pid: Number(chosen.pid),
          });
          return true;
        }
        if (snap.availableEndpoints.includes('httpexchanges')) {
          this.startActuatorHttpExchangesPolling(Number(chosen.pid), chosen.cmd);
          return true;
        }
        this.attachExternalTelemetryOnly(chosen.pid, chosen.cmd, true);
        return true;
      }

      if (snap.availableEndpoints.includes('httpexchanges')) {
        this.startActuatorHttpExchangesPolling();
        return true;
      }

      // Actuator is up even without a log file/Loki
      this.startNewSession({
        source: 'external',
        sourceLabel: `External App (${this.index.getBaseUrl()})`,
        detail: `Connected to Actuator (${actuatorUrl}) • External terminal stdout is OS-isolated — restart in attached terminal or configure logging.file.name.`,
        status: 'running',
        canStopProcess: false,
        canDetach: true,
        telemetryOnly: true,
      });
      this._onDidAppBecomeReady.fire(this.getSession());
      return true;
    }

    // 2. Even if Actuator is offline/not exposed, check local JVM open log files & configured log file on disk
    const jvms = await this.discoverLocalSpringJvms();
    if (jvms.length > 0 && jvms[0].logFile) {
      this.startFileTailing(jvms[0].logFile, {
        source: 'external',
        sourceLabel: `PID ${jvms[0].pid} (${path.basename(jvms[0].logFile)})`,
        pid: Number(jvms[0].pid),
      });
      return true;
    }

    const diskLogFile = this.resolveConfiguredLogFilePath();
    if (diskLogFile) {
      this.startFileTailing(diskLogFile);
      return true;
    }

    if (jvms.length > 0) {
      this.attachExternalTelemetryOnly(jvms[0].pid, jvms[0].cmd, false);
      return true;
    }

    return false;
  }

  public async showAttachPicker(): Promise<void> {
    const picks: Array<{
      label: string;
      description?: string;
      detail?: string;
      action: () => Promise<void> | void;
    }> = [];

    // 1. Discover local Spring JVMs + Actuator + Loki + log files in parallel
    const [jvms, snap, loki] = await Promise.all([
      this.discoverLocalSpringJvms(),
      fetchActuatorSnapshot(this.index.getActuatorBaseUrl(), this.index.getActuatorAuthHeader()),
      this.probeReachableLoki(),
    ]);

    // Actuator /logfile
    if (snap.online && snap.availableEndpoints.includes('logfile')) {
      picks.push({
        label: '$(radio-tower) Actuator /logfile (Live)',
        description: `${this.index.getActuatorBaseUrl()}/logfile`,
        detail: 'Stream live logs directly from the running Spring Boot Actuator endpoint',
        action: () => this.startActuatorLogfilePolling(),
      });
    }

    const diskLogFile = this.resolveConfiguredLogFilePath(snap.env);

    // Local Spring JVMs discovered via jcmd -l (automatically chains into best available log stream!)
    for (const jvm of jvms) {
      const hasActuatorLog = snap.online && snap.availableEndpoints.includes('logfile');
      const hasHttpEx = snap.online && snap.availableEndpoints.includes('httpexchanges');
      const streamHint = jvm.logFile
        ? `Tailing ${path.basename(jvm.logFile)}`
        : hasActuatorLog
          ? 'Streaming via Actuator /logfile'
          : diskLogFile
            ? `Tailing ${path.basename(diskLogFile)}`
            : loki
              ? 'Streaming via Loki'
              : hasHttpEx
                ? 'Streaming Actuator /httpexchanges'
                : 'Telemetry / jcmd (stdout requires attached terminal or logging.file.name)';
      picks.push({
        label: `$(vm-running) Attach Local JVM — PID ${jvm.pid}`,
        description: streamHint,
        detail: jvm.cmd || `PID ${jvm.pid}`,
        action: () => {
          const pidNum = Number(jvm.pid);
          if (jvm.logFile) {
            this.startFileTailing(jvm.logFile, {
              source: 'external',
              sourceLabel: `PID ${jvm.pid} (${path.basename(jvm.logFile)})`,
              pid: pidNum,
            });
          } else if (hasActuatorLog) {
            this.startActuatorLogfilePolling(pidNum);
          } else if (diskLogFile) {
            this.startFileTailing(diskLogFile, {
              source: 'file',
              sourceLabel: `PID ${jvm.pid} (${path.basename(diskLogFile)})`,
              pid: pidNum,
            });
          } else if (loki) {
            this.startLokiPolling(loki.base, loki.query, pidNum);
          } else if (hasHttpEx) {
            this.startActuatorHttpExchangesPolling(pidNum, jvm.cmd);
          } else {
            this.attachExternalTelemetryOnly(jvm.pid, jvm.cmd, snap.online);
          }
        },
      });
    }

    // Configured logging.file.name on disk
    if (diskLogFile) {
      picks.push({
        label: `$(file-text) Tail Configured Log File (${path.basename(diskLogFile)})`,
        description: diskLogFile,
        detail: 'Resolved from logging.file.name / logging.file.path or workspace logs',
        action: () => this.startFileTailing(diskLogFile),
      });
    }

    // Loki if reachable
    if (loki) {
      picks.push({
        label: '$(output) Attach Loki Live Stream',
        description: loki.base,
        detail: `Query: ${loki.query}`,
        action: () => this.startLokiPolling(loki.base, loki.query),
      });
    }

    // Docker Compose services
    for (const cf of this.index.getComposeFiles()) {
      for (const svc of cf.services) {
        picks.push({
          label: `$(layers) Docker Compose Logs: ${svc.name}`,
          description: path.basename(cf.uri.fsPath),
          action: () => this.startDockerServiceLogs(cf.uri.fsPath, svc.name),
        });
      }
    }

    // Browse local file
    picks.push({
      label: '$(folder-opened) Tail Any Local Log File...',
      description: 'Pick a .log / .out / .txt file from disk',
      action: () => this.pickAndTailLogFile(),
    });

    // Launch via Sidebar if no terminal is running
    picks.push({
      label: '$(play) Start Spring Boot in Integrated Terminal (Auto-Attached)',
      description: `Profile: ${this.index.getActiveProfile()}`,
      detail: 'Starts app in a VS Code terminal and streams all stdout/stderr + Actuator automatically',
      action: async () => {
        await vscode.commands.executeCommand('springUltimate.runSpringApp');
      },
    });

    const chosen = await vscode.window.showQuickPick(picks, {
      placeHolder:
        'Attach Spring Ultimate to a running app or log source (integrated terminals auto-attach automatically)',
    });
    if (chosen) {
      await chosen.action();
    }
  }

  private attachExternalTelemetryOnly(pid: string, cmd: string, actuatorOnline: boolean): void {
    this.stopAllStreams();
    this.startNewSession({
      source: 'external',
      sourceLabel: `External JVM (PID ${pid})`,
      detail: actuatorOnline
        ? `Attached to PID ${pid} (Actuator + jcmd active). External terminal stdout isn't readable by OS — restart in attached terminal or set logging.file.name for logs.`
        : `Attached to PID ${pid} (jcmd active). External terminal stdout isn't readable by OS — restart in attached terminal or set logging.file.name for logs.`,
      status: 'running',
      pid: Number(pid),
      appClass: cmd.split(/\s+/)[0]?.split('.').pop(),
      canStopProcess: false,
      canDetach: true,
      telemetryOnly: true,
    });
    this._onDidAppBecomeReady.fire(this.getSession());
  }

  /**
   * Cleanly stops a currently attached external/managed Spring Boot process so it can
   * be restarted inside an auto-attached VS Code terminal with full live stdout streaming.
   */
  public async stopForAttachedRestart(): Promise<void> {
    if (this.stopManagedOrAttachedApp()) {
      await new Promise((r) => setTimeout(r, 900));
      return;
    }
    const pid = this.session.pid;
    if (!pid || pid <= 1 || pid === process.pid) return;
    try {
      process.kill(pid, 'SIGTERM');
      const deadline = Date.now() + 2800;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 200));
        try {
          process.kill(pid, 0);
        } catch {
          break; // process exited
        }
      }
    } catch {
      // process already exited or permission denied
    }
    this.detach();
  }

  private async probeActuatorForFallback(): Promise<void> {
    if (this.session.status === 'running' || this.session.status === 'stopped') return;
    const snap = await fetchActuatorSnapshot(
      this.index.getActuatorBaseUrl(),
      this.index.getActuatorAuthHeader()
    );
    if (snap.online) {
      this.session.status = 'running';
      this.emitSessionChange();
      this._onDidAppBecomeReady.fire(this.getSession());
    }
  }

  private resolveConfiguredLogFilePath(actuatorEnv?: {
    propertySources?: Array<{ name: string; properties?: Record<string, unknown> }>;
  }): string | undefined {
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const fromActuator = (key: string): string | undefined => {
      for (const ps of actuatorEnv?.propertySources ?? []) {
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
      this.index.resolveProperty('logging.file.name');
    if (fileName) {
      const candidate = path.isAbsolute(fileName) ? fileName : wsRoot ? path.join(wsRoot, fileName) : fileName;
      if (fs.existsSync(candidate)) return candidate;
    }

    const filePath =
      fromActuator('logging.file.path') ||
      fromActuator('LOGGING_FILE_PATH') ||
      this.index.resolveProperty('logging.file.path');
    if (filePath) {
      const dir = path.isAbsolute(filePath) ? filePath : wsRoot ? path.join(wsRoot, filePath) : filePath;
      const springLog = path.join(dir, 'spring.log');
      if (fs.existsSync(springLog)) return springLog;
    }

    if (!wsRoot) return undefined;

    // Check logback-spring.xml / logback.xml <file>...</file>
    for (const rel of ['src/main/resources/logback-spring.xml', 'src/main/resources/logback.xml']) {
      const xmlPath = path.join(wsRoot, rel);
      if (!fs.existsSync(xmlPath)) continue;
      try {
        const xml = fs.readFileSync(xmlPath, 'utf8');
        const m = xml.match(/<file>\s*([^<${}\s]+)\s*<\/file>/i);
        if (m) {
          const candidate = path.isAbsolute(m[1]) ? m[1] : path.join(wsRoot, m[1]);
          if (fs.existsSync(candidate)) return candidate;
        }
      } catch {
        // ignore read error
      }
    }

    // Check recent log file in common workspace log directories (modified in last 12h)
    const now = Date.now();
    const candidateDirs = [path.join(wsRoot, 'logs'), path.join(wsRoot, 'log'), wsRoot];
    let newest: { file: string; mtime: number } | undefined;
    for (const dir of candidateDirs) {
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

  private async probeReachableLoki(): Promise<{ base: string; query: string } | undefined> {
    const lokiProp = this.index.getLeafProperties().find((p) => /loki.*url/i.test(p.key));
    const lokiCompose = this.index
      .getComposeFiles()
      .flatMap((cf) => cf.services)
      .find((s) => /loki/i.test(s.name) || /loki/i.test(s.image ?? ''));
    const lokiRaw =
      (lokiProp ? this.index.resolveProperty(lokiProp.key) : undefined) ||
      (lokiCompose ? `http://localhost:${lokiCompose.hostPorts[0] || 3100}` : '');
    if (!lokiRaw) return undefined;

    const base = lokiRaw.replace(/\/loki\/api\/v1\/push.*$/, '').replace(/\/+$/, '');
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const res = await fetch(`${base}/ready`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return undefined;
      const appName = this.index.resolveProperty('spring.application.name') || '';
      const query = appName ? `{app="${appName}"}` : '{app=~".+"}';
      return { base, query };
    } catch {
      return undefined;
    }
  }

  private async discoverLocalSpringJvms(): Promise<Array<{ pid: string; cmd: string; logFile?: string }>> {
    let listOut = '';
    try {
      listOut = await execFileAsync('jcmd', ['-l'], 2500);
    } catch {
      return [];
    }

    const hints = [
      this.index.resolveProperty('spring.application.name') || '',
      ...this.index.getSpringBootApps().map((a) => a.className),
    ]
      .map((h) => h.toLowerCase())
      .filter(Boolean);

    const candidates = listOut
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const sp = l.indexOf(' ');
        const pid = sp > 0 ? l.slice(0, sp) : l;
        const cmd = sp > 0 ? l.slice(sp + 1).trim() : '';
        const lc = cmd.toLowerCase();
        let score = 0;
        for (const h of hints) if (lc.includes(h)) score += 10;
        if (lc.includes('application')) score += 4;
        if (lc.includes('spring')) score += 3;
        if (
          lc.includes('plexus') ||
          lc.includes('gradle') ||
          lc.includes('language-server') ||
          lc.includes('jdt.ls') ||
          lc.includes('equinox')
        ) {
          score -= 10;
        }
        return { pid, cmd, score };
      })
      .filter((p) => /^\d+$/.test(p.pid) && !p.cmd.includes('jdk.jcmd') && !p.cmd.includes('JCmd') && p.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    const results: Array<{ pid: string; cmd: string; logFile?: string }> = [];
    for (const c of candidates) {
      let logFile: string | undefined;
      if (process.platform !== 'win32') {
        try {
          const lsofOut = await execFileAsync('lsof', ['-F', 'ftna', '-p', c.pid], 1800);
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
              // 1. Redirected stdout/stderr (fd 1 or 2) is the exact live log stream!
              if (curFd === '1' || curFd === '2') {
                logFile = val;
                break;
              }
              // 2. Open writable .log/.out file (skip hs_err / gc logs if possible)
              const writable = curAccess === 'w' || curAccess === 'u';
              if (writable && /\.(?:log|out)$/i.test(val) && !/hs_err|replay_pid/i.test(val)) {
                if (!/gc\.log/i.test(val)) {
                  logFile = val;
                  break;
                }
                fallbackLog = fallbackLog ?? val;
              }
            }
          }
          if (!logFile && fallbackLog) logFile = fallbackLog;
        } catch {
          // lsof unavailable or permission denied
        }
      }
      results.push({ pid: c.pid, cmd: c.cmd, logFile });
    }
    return results;
  }

  // ==================== STREAM LIFECYCLE & SIGNAL PROCESSING ====================

  public clearLogs(): void {
    this.resetLogsInternal();
    this.session.logCount = 0;
    this.session.errorCount = 0;
    this.session.warnCount = 0;
    this.emitSessionChange();
  }

  public detach(): void {
    this.stopAllStreams();
    this.session = {
      ...this.session,
      attached: false,
      canDetach: false,
      detail:
        this.session.source === 'terminal' || this.session.source === 'sidebar'
          ? `Detached from ${this.session.sourceLabel} (terminal kept running)`
          : 'Detached / stopped log stream',
    };
    this.emitSessionChange();
  }

  private stopNonTerminalResources(): void {
    if (this.activeChildProc) {
      this.activeChildProc.kill();
      this.activeChildProc = undefined;
    }
    if (this.activePollTimer) {
      clearInterval(this.activePollTimer);
      this.activePollTimer = undefined;
    }
    if (this.activeFileWatcher) {
      this.activeFileWatcher.close();
      this.activeFileWatcher = undefined;
    }
    if (this.activeFilePollTimer) {
      clearInterval(this.activeFilePollTimer);
      this.activeFilePollTimer = undefined;
    }
  }

  private stopAllStreams(): void {
    this.activeStreamToken++;
    this.activeExecution = undefined;
    this.activeDebugSessionId = undefined;
    this.stopNonTerminalResources();
  }

  private resetLogsInternal(): void {
    this.logEntries = [];
    this.parser = new SpringLogStreamParser(this.detectAppPrefixes());
    this._onDidResetLogs.fire();
  }

  private startNewSession(partial: {
    source: RuntimeSourceKind;
    sourceLabel: string;
    detail: string;
    status: RuntimeStatus;
    pid?: number;
    appClass?: string;
    terminalName?: string;
    canStopProcess: boolean;
    canDetach: boolean;
    telemetryOnly?: boolean;
  }): void {
    this.session = {
      sessionId: ++this.sessionSeq,
      attached: partial.status !== 'idle',
      source: partial.source,
      sourceLabel: partial.sourceLabel,
      detail: partial.detail,
      status: partial.status,
      pid: partial.pid,
      appClass: partial.appClass,
      terminalName: partial.terminalName,
      startedAt: Date.now(),
      canStopProcess: partial.canStopProcess,
      canDetach: partial.canDetach,
      telemetryOnly: partial.telemetryOnly,
      logCount: this.logEntries.length,
      errorCount: 0,
      warnCount: 0,
    };
    this.emitSessionChange();
  }

  private markStopped(detail: string): void {
    this.activeExecution = undefined;
    this.stopNonTerminalResources();
    this.session = {
      ...this.session,
      attached: false,
      status: 'stopped',
      detail,
      canStopProcess: false,
      canDetach: false,
    };
    // Clear auto-detected base URL override once app stops so static config takes over cleanly
    this.index.setDetectedBaseUrl(undefined);
    this.emitSessionChange();
  }

  private updateDetail(detail: string): void {
    if (this.session.detail === detail) return;
    this.session = { ...this.session, detail };
    this.emitSessionChange();
  }

  private ingestRawLines(rawLines: string[]): void {
    if (rawLines.length === 0) return;

    // 1. Inspect lines for Spring Boot lifecycle signals (PID, port, profile, started, failed, shutdown)
    let sessionDirty = false;
    let becameReady = false;
    for (const raw of rawLines) {
      const sig = detectSpringRuntimeSignal(raw);
      if (sig) {
        const res = this.applyRuntimeSignal(sig);
        if (res.changed) sessionDirty = true;
        if (res.becameReady) becameReady = true;
      }
    }

    // 2. Parse into structured log entries & append to ring buffer
    const { added, updatedLast } = this.parser.parseLines(rawLines);
    if (added.length > 0) {
      for (const e of added) {
        if (e.level === 'ERROR') this.session.errorCount++;
        else if (e.level === 'WARN') this.session.warnCount++;
      }
      this.logEntries.push(...added);
      if (this.logEntries.length > MAX_BUFFERED_LOGS) {
        this.logEntries = this.logEntries.slice(-MAX_BUFFERED_LOGS);
      }
      this.session.logCount = this.logEntries.length;
      sessionDirty = true;
    }

    if (added.length > 0 || updatedLast) {
      this._onDidIngestLogs.fire({ added, updatedLast });
    }
    if (sessionDirty) {
      this.emitSessionChange();
    }
    if (becameReady) {
      this._onDidAppBecomeReady.fire(this.getSession());
    }
  }

  private applyRuntimeSignal(sig: SpringRuntimeSignal): { changed: boolean; becameReady: boolean } {
    let changed = false;
    let becameReady = false;

    if (sig.appClass && this.session.appClass !== sig.appClass) {
      this.session.appClass = sig.appClass;
      changed = true;
    }
    if (sig.javaVersion && this.session.javaVersion !== sig.javaVersion) {
      this.session.javaVersion = sig.javaVersion;
      changed = true;
    }
    if (sig.pid && this.session.pid !== sig.pid) {
      this.session.pid = sig.pid;
      changed = true;
    }
    if (sig.activeProfiles && sig.activeProfiles.length > 0) {
      this.session.activeProfiles = sig.activeProfiles;
      const primaryProfile = sig.activeProfiles[0];
      if (primaryProfile && primaryProfile !== this.index.getActiveProfile()) {
        this.index.setActiveProfile(primaryProfile);
      }
      changed = true;
    }
    if (sig.port) {
      this.session.port = sig.port;
      this.session.scheme = sig.scheme ?? 'http';
      if (sig.contextPath !== undefined) {
        this.session.contextPath = sig.contextPath;
      }
      const ctx = (this.session.contextPath || '').replace(/\/+$/, '');
      const normalizedCtx = ctx && !ctx.startsWith('/') ? `/${ctx}` : ctx;
      this.index.setDetectedBaseUrl(`${this.session.scheme}://localhost:${sig.port}${normalizedCtx}`);
      changed = true;
    }
    if (sig.actuatorBasePath && this.session.actuatorBasePath !== sig.actuatorBasePath) {
      this.session.actuatorBasePath = sig.actuatorBasePath;
      changed = true;
    }
    if (sig.startedInSec !== undefined) {
      this.session.startupTimeSec = sig.startedInSec;
      const wasRunning = this.session.status === 'running';
      this.session.status = 'running';
      this.session.detail = this.buildRichStatusDetail();
      changed = true;
      if (!wasRunning) becameReady = true;
    }
    if (sig.failedToStart && this.session.status !== 'failed') {
      this.session.status = 'failed';
      this.session.detail = `Application failed to start (${this.session.sourceLabel})`;
      changed = true;
    }
    if (sig.shuttingDown && this.session.status === 'running') {
      this.session.detail = `Shutting down (${this.session.sourceLabel})...`;
      changed = true;
    }
    if (changed && this.session.status !== 'failed' && !sig.shuttingDown) {
      this.session.detail = this.buildRichStatusDetail();
    }

    return { changed, becameReady };
  }

  private buildRichStatusDetail(): string {
    const parts: string[] = [`Attached (${this.session.sourceLabel})`];
    if (this.session.port) {
      const ctx = (this.session.contextPath || '').replace(/\/+$/, '');
      parts.push(`:${this.session.port}${ctx}`);
    }
    if (this.session.pid) parts.push(`PID ${this.session.pid}`);
    if (this.session.activeProfiles && this.session.activeProfiles.length > 0) {
      parts.push(`profile: ${this.session.activeProfiles.join(',')}`);
    }
    if (this.session.startupTimeSec !== undefined) {
      parts.push(`UP in ${this.session.startupTimeSec}s`);
    } else if (this.session.status === 'starting') {
      parts.push('starting...');
    }
    return parts.join(' • ');
  }

  private emitSessionChange(): void {
    this._onDidSessionChange.fire(this.getSession());
  }

  private detectAppPrefixes(): string[] {
    const prefixes = new Set<string>();
    for (const b of this.index.getBeans()) {
      if (b.packageName) {
        const parts = b.packageName.split('.');
        prefixes.add(parts.slice(0, Math.min(3, parts.length)).join('.') + '.');
      }
    }
    return [...prefixes];
  }

  private safeUnlink(filePath: string): void {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }

  public dispose(): void {
    this.stopAllStreams();
    for (const f of this.tempLogFiles) {
      this.safeUnlink(f);
    }
    this.tempLogFiles.clear();
    this.disposables.forEach((d) => d.dispose());
  }
}
