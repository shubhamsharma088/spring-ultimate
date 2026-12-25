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
import { ActuatorSnapshot, fetchActuatorSnapshot } from '../actuator/actuatorClient';
import {
  DiscoveredWorkspaceJvm,
  discoverWorkspaceSpringJvms,
  getListeningPortForPid,
  getWorkspaceSessionPaths,
  isPathWithinWorkspace,
  LocalPortOwnershipResult,
  verifyActuatorMatchesWorkspace,
  verifyLocalPortOwnership,
  WorkspaceJvmIdentity,
} from './workspaceJvmMatcher';
import { isPathInModule, matchJvmToModule } from '../index/moduleScopeHelper';
import { attachJvmLogTap, detachJvmLogTap, JvmLogTapHandle } from './jvmLogTap';
import { resolveConfiguredLogFilePathAsync } from './logDiscovery';
import { probeReachableLoki as probeLokiTarget } from './lokiClient';
import { logger } from '../utils/logger';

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
  private activeLogTap: JvmLogTapHandle | undefined;
  private tailedFileOffset = 0;
  private lastActuatorLen = 0;
  private lastLokiNs = 0;
  private sessionLogPath: string | undefined;
  private sessionMetaPath: string | undefined;
  private sessionModuleDir: string | undefined;
  private preferredJvmPidOverride: string | undefined;
  private readonly savedServiceBuffers = new Map<
    string,
    { logs: ParsedLogEntry[]; session: RuntimeSessionInfo }
  >();
  private sessionLogBytes = 0;
  private sessionWriteQueue: Promise<void> = Promise.resolve();

  // Managed sidebar terminals & deduplication
  private readonly managedTerminals = new Map<vscode.Terminal, ManagedTerminalMeta>();
  private readonly managedTerminalsByKey = new Map<string, vscode.Terminal>();
  private readonly trackedExecutions = new WeakSet<vscode.TerminalShellExecution>();
  private readonly tempLogFiles = new Set<string>();

  constructor(private readonly index: SpringIndex) {
    this.parser = new SpringLogStreamParser(this.detectAppPrefixes());
    this.initSessionMirrorPaths();

    this.disposables.push(
      index.onDidChange(() => {
        // Refresh app prefixes for subsequent sessions while keeping active buffer intact
      }),
      vscode.window.onDidCloseTerminal((term) => this.handleTerminalClosed(term))
    );

    this.registerTerminalShellListeners();
    this.registerDebugAdapterTracker();
  }

  private initSessionMirrorPaths(): void {
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!wsRoot) return;
    const paths = getWorkspaceSessionPaths(wsRoot);
    this.sessionLogPath = paths.logFile;
    this.sessionMetaPath = paths.metaFile;
  }

  public getWorkspaceIdentity(ignoreActiveModule = false): WorkspaceJvmIdentity {
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const activeMod = ignoreActiveModule ? undefined : this.index.getActiveModuleDir();
    // When a specific project/service module is selected, scope primary roots to that module
    // while keeping parentWorkspaceRoots so `mvn -pl <mod> spring-boot:run` from repo root still verifies cleanly.
    const roots = activeMod ? [activeMod] : workspaceRoots;
    const apps = this.index.getSpringBootApps();
    const appNames = new Set<string>();
    const propName = this.index.resolveProperty('spring.application.name');
    if (propName) appNames.add(propName);
    const appPackages = new Set<string>();
    for (const b of this.index.getBeans()) {
      if (b.packageName) {
        const parts = b.packageName.split('.');
        appPackages.add(parts.slice(0, Math.min(3, parts.length)).join('.'));
      }
    }
    return {
      workspaceRoots: roots,
      parentWorkspaceRoots: activeMod ? workspaceRoots : undefined,
      actuatorUrl: this.index.getActuatorBaseUrl(),
      appFqns: apps.map((a) => a.fqn).filter(Boolean),
      appClassNames: apps.map((a) => a.className).filter(Boolean),
      appNames: [...appNames],
      appPackages: [...appPackages],
    };
  }

  /**
   * Verifies that the configured localhost URL (HTTP or Actuator) actually belongs to THIS window's workspace
   * and not an unrelated Spring Boot app started in another window or external directory.
   */
  public async verifyTargetBelongsToWorkspace(
    url: string,
    actuatorSnap?: {
      online: boolean;
      env?: { propertySources?: Array<{ name: string; properties?: Record<string, unknown> }> };
      beans?: Array<{ name: string; type: string }>;
    }
  ): Promise<{ ok: boolean; portCheck: LocalPortOwnershipResult; reason?: string }> {
    const identity = this.getWorkspaceIdentity();
    const portCheck = await verifyLocalPortOwnership(url, identity, this.getPreferredPid());
    if (!portCheck.ownedByWorkspace) {
      return { ok: false, portCheck, reason: portCheck.reason };
    }
    if (actuatorSnap?.online) {
      const actCheck = verifyActuatorMatchesWorkspace(actuatorSnap, identity);
      if (!actCheck.matches) {
        return { ok: false, portCheck, reason: actCheck.reason };
      }
    }
    return { ok: true, portCheck };
  }

  private isExecutionInThisWorkspace(cwdUri: vscode.Uri | undefined): boolean {
    if (!cwdUri?.fsPath) return true; // Unknown cwd -> verify via output banner signal
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    if (roots.length === 0) return true;
    return isPathWithinWorkspace(cwdUri.fsPath, roots);
  }

  private doesSignalBelongToWorkspace(sig: SpringRuntimeSignal): boolean {
    const identity = this.getWorkspaceIdentity();
    if (identity.workspaceRoots.length === 0) return true;
    if (sig.workingDir && !isPathWithinWorkspace(sig.workingDir, identity.workspaceRoots)) {
      if (!sig.classPathDir || !isPathWithinWorkspace(sig.classPathDir, identity.workspaceRoots)) {
        return false;
      }
    }
    if (sig.classPathDir && !sig.workingDir && !isPathWithinWorkspace(sig.classPathDir, identity.workspaceRoots)) {
      return false;
    }
    if (
      sig.appClass &&
      identity.appClassNames.length > 0 &&
      !sig.workingDir &&
      !sig.classPathDir
    ) {
      const simple = sig.appClass.split('.').pop() || sig.appClass;
      const matchesApp =
        identity.appFqns.includes(sig.appClass) ||
        identity.appClassNames.includes(simple);
      if (!matchesApp) return false;
    }
    return true;
  }

  // ==================== PUBLIC GETTERS ====================

  public getSession(): RuntimeSessionInfo {
    return { ...this.session };
  }

  public getBufferedLogs(): ParsedLogEntry[] {
    return this.logEntries;
  }

  public getPreferredPid(): string | undefined {
    if (this.preferredJvmPidOverride) return this.preferredJvmPidOverride;
    if (!this.session.pid) return undefined;
    if (this.session.status === 'stopped' || this.session.status === 'failed') return undefined;
    const activeMod = this.index.getActiveModuleDir();
    if (activeMod && this.sessionModuleDir && !isPathInModule(this.sessionModuleDir, activeMod)) {
      return undefined;
    }
    return String(this.session.pid);
  }

  /**
   * Switches active inspection (Logs, Live Actuator, JVM Inspector, Memory, Threads)
   * to a specific project/module and/or running JVM PID while preserving each service's buffered logs.
   */
  public async switchToService(moduleDir?: string, targetPid?: string): Promise<void> {
    const nextMod = moduleDir || undefined;
    this.preferredJvmPidOverride = targetPid?.trim() || undefined;

    if (this.index.getActiveModuleDir() !== nextMod) {
      this.index.setActiveModuleDir(nextMod);
    }

    const samePid = Boolean(targetPid && this.session.pid && String(this.session.pid) === targetPid);
    const sameMod = Boolean(!targetPid && nextMod && this.sessionModuleDir && isPathInModule(this.sessionModuleDir, nextMod));
    if (!samePid && !sameMod) {
      const prevKey =
        this.sessionModuleDir || (this.session.pid ? `pid:${this.session.pid}` : undefined);
      if (prevKey && this.logEntries.length > 0) {
        this.savedServiceBuffers.set(prevKey, {
          logs: [...this.logEntries],
          session: { ...this.session },
        });
      }

      this.stopAllStreams();
      this.resetLogsInternal();
      this.sessionModuleDir = nextMod;

      const nextKey = nextMod || (targetPid ? `pid:${targetPid}` : undefined);
      const restored = nextKey ? this.savedServiceBuffers.get(nextKey) : undefined;
      if (restored) {
        this.logEntries = [...restored.logs];
        this.session = {
          ...restored.session,
          sessionId: ++this.sessionSeq,
          attached: false,
          pid: targetPid ? Number(targetPid) : restored.session.pid,
          logCount: this.logEntries.length,
        };
        if (this.logEntries.length > 0) {
          this._onDidIngestLogs.fire({ added: [...this.logEntries] });
        }
      } else {
        this.session = {
          sessionId: ++this.sessionSeq,
          attached: false,
          source: 'idle',
          sourceLabel: 'Idle',
          detail: nextMod
            ? `Scoped to ${this.index.getActiveModuleLabel() || path.basename(nextMod)} — probing running JVM…`
            : 'Probing workspace JVMs…',
          status: 'idle',
          pid: targetPid ? Number(targetPid) : undefined,
          canStopProcess: false,
          canDetach: false,
          logCount: 0,
          errorCount: 0,
          warnCount: 0,
        };
      }
      this.emitSessionChange();
    }

    if (targetPid) {
      const livePort = await getListeningPortForPid(targetPid);
      if (livePort) {
        this.index.setDetectedBaseUrl(`http://localhost:${livePort}`);
      }
    }

    await this.detectAndAttachIfRunning(targetPid);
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

    // Enforce window/workspace isolation: ignore commands started in a directory outside this window's workspace
    if (!this.isExecutionInThisWorkspace(event.execution.cwd)) {
      return;
    }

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
            // Verify this Spring Boot app belongs to THIS window's workspace before auto-attaching
            if (!this.doesSignalBelongToWorkspace(sig)) {
              return;
            }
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
    const tmpLog = path.join(os.tmpdir(), `spring-ultimate-run-${process.pid}-${Date.now()}.log`);
    try {
      fs.writeFileSync(tmpLog, '', 'utf8');
      meta.tmpLogFile = tmpLog;
      this.tempLogFiles.add(tmpLog);
      if (process.platform !== 'win32') {
        const escapedLog = tmpLog.replace(/"/g, '\\"');
        term.sendText(`(${opts.cmd}) 2>&1 | tee "${escapedLog}"`, true);
      } else {
        const escapedLog = tmpLog.replace(/'/g, "''");
        term.sendText(`& { ${opts.cmd} } 2>&1 | Tee-Object -FilePath '${escapedLog}'`, true);
      }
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

          // Enforce workspace isolation: ignore debug sessions belonging to a folder outside this window
          const wsRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
          const dbgFolder = debugSession.workspaceFolder?.uri.fsPath;
          const dbgCwd = typeof (debugSession.configuration as Record<string, unknown>)?.cwd === 'string'
            ? String((debugSession.configuration as Record<string, unknown>).cwd)
            : undefined;
          if (wsRoots.length > 0) {
            if (dbgFolder && !isPathWithinWorkspace(dbgFolder, wsRoots)) return undefined;
            if (dbgCwd && !isPathWithinWorkspace(dbgCwd, wsRoots)) return undefined;
          }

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
    let reading = false;
    const readDelta = async () => {
      if (this.activeStreamToken !== token || reading) return;
      reading = true;
      try {
        const stat = await fs.promises.stat(filePath);
        if (stat.size < this.tailedFileOffset) this.tailedFileOffset = 0;
        if (stat.size > this.tailedFileOffset) {
          const len = stat.size - this.tailedFileOffset;
          const handle = await fs.promises.open(filePath, 'r');
          try {
            const buf = Buffer.alloc(len);
            await handle.read(buf, 0, len, this.tailedFileOffset);
            this.tailedFileOffset = stat.size;

            partial += buf.toString('utf8');
            const lines = partial.split('\n');
            partial = lines.pop() ?? '';
            const cleaned = lines.map(normalizeTerminalLine).filter((l) => l.trim().length > 0);
            if (cleaned.length > 0 && this.activeStreamToken === token) {
              this.ingestRawLines(cleaned);
            }
          } finally {
            await handle.close();
          }
        }
      } catch {
        // Ignore transient rotation / creation race
      } finally {
        reading = false;
      }
    };

    void readDelta();
    try {
      this.activeFileWatcher = fs.watch(filePath, () => void readDelta());
    } catch {
      // Poll fallback handles files that don't exist yet or don't emit fs.watch reliably
    }
    this.activeFilePollTimer = setInterval(() => void readDelta(), 500);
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
   * Smart Start-or-Attach check: verifies whether THIS workspace's Spring Boot app is already
   * running (either already attached in this window, or verified to belong to this workspace).
   * Never attaches to unrelated Spring Boot apps started in other windows or directories!
   * When attaching without Loki or logging.file.name, automatically enables the Live JVM Log Tap.
   */
  public async detectAndAttachIfRunning(preferredPid?: string): Promise<{
    attached: boolean;
    alreadyAttached?: boolean;
    foreignAppWarning?: string;
    session: RuntimeSessionInfo;
  }> {
    const effectivePid = preferredPid ?? this.getPreferredPid();
    const activeMod = this.index.getActiveModuleDir();
    const matchesActiveScope =
      (!preferredPid || String(this.session.pid ?? '') === preferredPid) &&
      (!activeMod || !this.sessionModuleDir || isPathInModule(this.sessionModuleDir, activeMod));

    // 1. Already attached to a live terminal, sidebar, or debug session matching this target
    if (
      matchesActiveScope &&
      this.session.attached &&
      this.isRunningOrStarting() &&
      (this.session.source === 'sidebar' ||
        this.session.source === 'terminal' ||
        this.session.source === 'debug')
    ) {
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, alreadyAttached: true, session: this.getSession() };
    }

    // 2. Discover workspace-verified JVMs first so we can resolve the chosen JVM's live listening port
    const jvms = await discoverWorkspaceSpringJvms(this.getWorkspaceIdentity(), effectivePid);
    const matchedJvm = (effectivePid ? jvms.find((j) => j.pid === effectivePid) : undefined) ?? jvms[0];
    if (matchedJvm) {
      const livePort = await getListeningPortForPid(matchedJvm.pid);
      if (livePort) {
        const currentDetected = this.index.getDetectedBaseUrl();
        const desiredUrl = `http://localhost:${livePort}`;
        if (!currentDetected || preferredPid || currentDetected !== desiredUrl) {
          this.index.setDetectedBaseUrl(desiredUrl);
        }
      }
    }

    const baseUrl = this.index.getBaseUrl();
    const actuatorUrl = this.index.getActuatorBaseUrl();
    const auth = this.index.getActuatorAuthHeader();

    const [basePortCheck, actuatorPortCheck] = await Promise.all([
      this.verifyTargetBelongsToWorkspace(baseUrl),
      actuatorUrl !== baseUrl
        ? this.verifyTargetBelongsToWorkspace(actuatorUrl)
        : Promise.resolve(undefined),
    ]);

    const effectiveActuatorPortOk = actuatorPortCheck ? actuatorPortCheck.ok : basePortCheck.ok;

    const offlineSnap = (fetchedAt = ''): ActuatorSnapshot => ({
      online: false,
      baseUrl: actuatorUrl,
      fetchedAt,
      availableEndpoints: [],
    });

    // Only probe Actuator / HTTP if the port is NOT owned by a foreign app outside this window!
    const [rawSnap, rawHttpUp] = await Promise.all([
      effectiveActuatorPortOk ? fetchActuatorSnapshot(actuatorUrl, auth) : Promise.resolve(offlineSnap()),
      basePortCheck.ok ? this.isBaseUrlListening() : Promise.resolve(false),
    ]);

    // Secondary check: verify Actuator /env & /beans match THIS workspace
    let snap: ActuatorSnapshot = rawSnap;
    let foreignWarning: string | undefined;
    if (!basePortCheck.ok) {
      foreignWarning = basePortCheck.reason;
    } else if (actuatorPortCheck && !actuatorPortCheck.ok) {
      foreignWarning = actuatorPortCheck.reason;
    } else if (rawSnap.online) {
      const actCheck = await this.verifyTargetBelongsToWorkspace(actuatorUrl, rawSnap);
      if (!actCheck.ok) {
        snap = offlineSnap(rawSnap.fetchedAt);
        foreignWarning = actCheck.reason;
      }
    }

    const httpUp = rawHttpUp && !foreignWarning;
    const appIsUp = snap.online || httpUp || jvms.length > 0;
    if (!appIsUp) {
      return { attached: false, foreignAppWarning: foreignWarning, session: this.getSession() };
    }

    // If we were already attached to a live workspace stream matching this scope (and not telemetry-only), keep it
    if (matchesActiveScope && this.session.attached && this.isRunningOrStarting() && !this.session.telemetryOnly) {
      this._onDidAppBecomeReady.fire(this.getSession());
      return { attached: true, alreadyAttached: true, session: this.getSession() };
    }

    // Sync active profile from /actuator/env if available
    const envProfile = snap.env?.activeProfiles?.[0];
    if (envProfile && envProfile !== this.index.getActiveProfile()) {
      this.index.setActiveProfile(envProfile);
    }

    const detectedPid = matchedJvm
      ? Number(matchedJvm.pid)
      : basePortCheck.portCheck.listeningPid
        ? Number(basePortCheck.portCheck.listeningPid)
        : undefined;

    this.sessionModuleDir =
      this.index.getActiveModuleDir() ??
      (matchedJvm ? matchJvmToModule(matchedJvm, this.index.getAvailableModules())?.dir : undefined);

    await this.attachBestLogSourceForWorkspaceApp({
      snap,
      matchedJvm,
      detectedPid,
      actuatorUrl,
      baseUrl,
    });
    return { attached: true, session: this.getSession() };
  }

  /**
   * Attaches to the best available Loki-free log stream for a verified workspace Spring Boot app:
   * 1. Actuator /logfile (if exposed)
   * 2. Process open log file / redirected stdout (lsof / VM.system_properties)
   * 3. Workspace configured log file (logging.file.name, logback*.xml, log4j2*.xml, logs/*.log)
   * 4. Live JVM Log Tap (dynamic Logback/Log4j2/stdout tap via JDK Attach API — zero Loki, zero restart!)
   * 5. Actuator /httpexchanges (if available)
   * 6. Optional Loki (ONLY if explicitly configured in this workspace with a non-wildcard app name)
   * 7. Telemetry-only fallback (with one-click Live Log Tap / Restart in Attached Terminal)
   */
  private async attachBestLogSourceForWorkspaceApp(opts: {
    snap: {
      online: boolean;
      availableEndpoints: string[];
      env?: { activeProfiles?: string[]; propertySources?: Array<{ name: string; properties?: Record<string, unknown> }> };
    };
    matchedJvm?: DiscoveredWorkspaceJvm;
    detectedPid?: number;
    actuatorUrl: string;
    baseUrl: string;
  }): Promise<void> {
    const { snap, matchedJvm, detectedPid, actuatorUrl, baseUrl } = opts;

    if (snap.online && snap.availableEndpoints.includes('logfile')) {
      this.startActuatorLogfilePolling(detectedPid);
      this._onDidAppBecomeReady.fire(this.getSession());
      return;
    }

    if (matchedJvm?.logFile) {
      this.startFileTailing(matchedJvm.logFile, {
        source: 'external',
        sourceLabel: `PID ${matchedJvm.pid} (${path.basename(matchedJvm.logFile)})`,
        pid: detectedPid,
      });
      this._onDidAppBecomeReady.fire(this.getSession());
      return;
    }

    const diskLogFile = await this.resolveConfiguredLogFilePath(snap.env);
    if (diskLogFile) {
      this.startFileTailing(diskLogFile, {
        source: 'file',
        sourceLabel: `Log file: ${path.basename(diskLogFile)}`,
        pid: detectedPid,
      });
      this._onDidAppBecomeReady.fire(this.getSession());
      return;
    }

    // Live JVM Log Tap: streams logs directly from the attached JVM without Loki or logging.file.name!
    const tapPid = matchedJvm?.pid || (detectedPid ? String(detectedPid) : undefined);
    if (tapPid) {
      const tapped = await this.startLiveJvmLogTap(tapPid, matchedJvm?.cmd);
      if (tapped) {
        this._onDidAppBecomeReady.fire(this.getSession());
        return;
      }
    }

    if (snap.online && snap.availableEndpoints.includes('httpexchanges')) {
      this.startActuatorHttpExchangesPolling(detectedPid, matchedJvm?.cmd);
      this._onDidAppBecomeReady.fire(this.getSession());
      return;
    }

    const loki = await this.probeReachableLoki();
    if (loki) {
      this.startLokiPolling(loki.base, loki.query, detectedPid);
      this._onDidAppBecomeReady.fire(this.getSession());
      return;
    }

    if (matchedJvm) {
      this.attachExternalTelemetryOnly(matchedJvm.pid, matchedJvm.cmd, snap.online);
      return;
    }

    // App responded on HTTP / Actuator even without local PID
    const portMatch = baseUrl.match(/:(\d+)(?:\/|$)/);
    this.startNewSession({
      source: 'external',
      sourceLabel: `Running App (${baseUrl})`,
      detail: snap.online
        ? `Attached to workspace app (${actuatorUrl}) • Telemetry live. Start in an attached terminal or expose /actuator/logfile for full stdout.`
        : `Attached to workspace app (${baseUrl}) • HTTP reachable.`,
      status: 'running',
      pid: detectedPid,
      canStopProcess: false,
      canDetach: true,
      telemetryOnly: true,
    });
    if (portMatch) {
      this.session.port = Number(portMatch[1]);
      this.emitSessionChange();
    }
    this._onDidAppBecomeReady.fire(this.getSession());
  }

  /**
   * Dynamically attaches the Loki-free JVM Log Tap agent to a verified workspace PID
   * and tails its live output stream into Log Explorer + workspace session log file.
   */
  public async startLiveJvmLogTap(pid: string, cmd?: string): Promise<boolean> {
    const res = await attachJvmLogTap(pid);
    if (!res.ok) {
      return false;
    }
    const handle = res.handle;
    this.startFileTailing(handle.logFile, {
      source: 'external',
      sourceLabel: `Attached PID ${pid} (${handle.mode} live tap)`,
      status: 'running',
      pid: Number(pid),
    });
    // Track handle AFTER startFileTailing (which calls stopNonTerminalResources)
    this.activeLogTap = handle;
    if (cmd) {
      this.session.appClass = cmd.split(/\s+/)[0]?.split('.').pop();
    }
    this.session.detail = `Attached to workspace PID ${pid} via live ${handle.mode} log tap (no Loki required) — streaming new log events in real time`;
    this.emitSessionChange();
    return true;
  }

  public async enableLiveLogTapForCurrentSession(): Promise<{ ok: boolean; error?: string }> {
    const pid = this.session.pid ? String(this.session.pid) : (await this.discoverLocalSpringJvms())[0]?.pid;
    if (!pid) {
      return {
        ok: false,
        error: 'No running Spring Boot JVM found for this workspace window.',
      };
    }
    const ok = await this.startLiveJvmLogTap(pid, this.session.appClass);
    if (!ok) {
      return {
        ok: false,
        error: `Could not attach live log tap to PID ${pid}. Ensure JDK (javac/java/jar) is on PATH and dynamic agent loading is permitted.`,
      };
    }
    return { ok: true };
  }

  public async tryAutoAttachExternal(): Promise<boolean> {
    if (this.session.attached && this.isRunningOrStarting()) {
      return true;
    }

    // Strict window isolation: ONLY auto-attach if a running app is verified to belong to THIS workspace!
    const result = await this.detectAndAttachIfRunning();
    if (result.attached) {
      return true;
    }

    if (result.foreignAppWarning) {
      this.updateDetail(
        `Idle • ${result.foreignAppWarning} (this window is isolated to its own workspace)`
      );
      return false;
    }

    // If no app is running right now, check if there is a recent log file inside THIS workspace to view
    const diskLogFile = await this.resolveConfiguredLogFilePath();
    if (diskLogFile) {
      this.startFileTailing(diskLogFile);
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

    const actuatorUrl = this.index.getActuatorBaseUrl();

    // 1. Discover ONLY THIS workspace's Spring JVMs + verify Actuator ownership + Loki in parallel.
    // When scoped to a module with no running JVM, also surface other running JVMs from the same workspace so the user can attach & switch.
    const [scopedJvms, allWorkspaceJvms, portCheck, loki] = await Promise.all([
      this.discoverLocalSpringJvms(),
      this.index.getActiveModuleDir()
        ? discoverWorkspaceSpringJvms(this.getWorkspaceIdentity(true), this.getPreferredPid())
        : Promise.resolve<DiscoveredWorkspaceJvm[]>([]),
      this.verifyTargetBelongsToWorkspace(actuatorUrl),
      this.probeReachableLoki(),
    ]);
    const jvms = scopedJvms.length > 0 ? scopedJvms : allWorkspaceJvms;

    let snap = portCheck.ok
      ? await fetchActuatorSnapshot(actuatorUrl, this.index.getActuatorAuthHeader())
      : { online: false, baseUrl: actuatorUrl, fetchedAt: '', availableEndpoints: [] as string[], env: undefined };

    if (snap.online) {
      const actCheck = await this.verifyTargetBelongsToWorkspace(actuatorUrl, snap);
      if (!actCheck.ok) {
        snap = { online: false, baseUrl: actuatorUrl, fetchedAt: snap.fetchedAt, availableEndpoints: [], env: undefined };
      }
    }

    // Actuator /logfile
    if (snap.online && snap.availableEndpoints.includes('logfile')) {
      picks.push({
        label: '$(radio-tower) Actuator /logfile (Live)',
        description: `${actuatorUrl}/logfile`,
        detail: 'Stream live logs directly from this workspace app Actuator endpoint (no Loki needed)',
        action: () => this.startActuatorLogfilePolling(),
      });
    }

    const diskLogFile = await this.resolveConfiguredLogFilePath(snap.env);

    // Local Spring JVMs strictly verified to belong to THIS window's workspace
    for (const jvm of jvms) {
      const hasActuatorLog = snap.online && snap.availableEndpoints.includes('logfile');
      const streamHint = jvm.logFile
        ? `Tailing ${path.basename(jvm.logFile)}`
        : hasActuatorLog
          ? 'Streaming via Actuator /logfile'
          : diskLogFile
            ? `Tailing ${path.basename(diskLogFile)}`
            : 'Live JVM Log Tap (Logback/Log4j2/stdout — no Loki required)';
      picks.push({
        label: `$(vm-running) Attach Workspace JVM — PID ${jvm.pid}`,
        description: streamHint,
        detail: `${jvm.cmd || `PID ${jvm.pid}`} • matched via ${jvm.matchReason}`,
        action: async () => {
          this.preferredJvmPidOverride = jvm.pid;
          const matchedMod = matchJvmToModule(jvm, this.index.getAvailableModules());
          if (matchedMod && this.index.getActiveModuleDir() && !isPathInModule(matchedMod.dir, this.index.getActiveModuleDir())) {
            this.index.setActiveModuleDir(matchedMod.dir);
          }
          this.sessionModuleDir = this.index.getActiveModuleDir() ?? matchedMod?.dir;

          const livePort = await getListeningPortForPid(jvm.pid);
          if (livePort) {
            this.index.setDetectedBaseUrl(`http://localhost:${livePort}`);
          }

          const targetBaseUrl = this.index.getBaseUrl();
          const targetActuatorUrl = this.index.getActuatorBaseUrl();
          let targetSnap = snap;
          if (targetActuatorUrl !== actuatorUrl || !targetSnap.online) {
            const targetPortCheck = await this.verifyTargetBelongsToWorkspace(targetActuatorUrl);
            if (targetPortCheck.ok) {
              const fetched = await fetchActuatorSnapshot(targetActuatorUrl, this.index.getActuatorAuthHeader());
              if (fetched.online) {
                const actOk = await this.verifyTargetBelongsToWorkspace(targetActuatorUrl, fetched);
                targetSnap = actOk.ok
                  ? fetched
                  : { online: false, baseUrl: targetActuatorUrl, fetchedAt: fetched.fetchedAt, availableEndpoints: [], env: undefined };
              }
            }
          }

          await this.attachBestLogSourceForWorkspaceApp({
            snap: targetSnap,
            matchedJvm: jvm,
            detectedPid: Number(jvm.pid),
            actuatorUrl: targetActuatorUrl,
            baseUrl: targetBaseUrl,
          });
        },
      });
    }

    // Configured logging.file.name on disk (within this workspace)
    if (diskLogFile) {
      picks.push({
        label: `$(file-text) Tail Workspace Log File (${path.basename(diskLogFile)})`,
        description: diskLogFile,
        detail: 'Resolved from logging.file.name / logging.file.path / logback / workspace logs',
        action: () => this.startFileTailing(diskLogFile),
      });
    }

    // Loki ONLY if configured & reachable for this workspace app
    if (loki) {
      picks.push({
        label: '$(output) Attach Loki Live Stream (Optional)',
        description: loki.base,
        detail: `Query: ${loki.query}`,
        action: () => this.startLokiPolling(loki.base, loki.query),
      });
    }

    // Docker Compose services defined in THIS workspace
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

    // Launch via Sidebar
    picks.push({
      label: '$(play) Start Spring Boot in Integrated Terminal (Auto-Attached)',
      description: `Profile: ${this.index.getActiveProfile()}`,
      detail: 'Starts this workspace app in a VS Code terminal and streams all stdout/stderr automatically',
      action: async () => {
        await vscode.commands.executeCommand('springUltimate.runSpringApp');
      },
    });

    const chosen = await vscode.window.showQuickPick(picks, {
      placeHolder:
        jvms.length > 0
          ? 'Attach to this window’s running Spring Boot app or log source (scoped to this workspace)'
          : 'No running Spring Boot JVM detected for this workspace — pick a log source or start the app',
    });
    if (chosen) {
      await chosen.action();
    }
  }

  private attachExternalTelemetryOnly(pid: string, cmd: string, actuatorOnline: boolean): void {
    this.stopAllStreams();
    this.startNewSession({
      source: 'external',
      sourceLabel: `Workspace JVM (PID ${pid})`,
      detail: actuatorOnline
        ? `Attached to workspace PID ${pid} (Actuator + jcmd active). Click "Enable Live Log Tap" or restart in attached terminal to stream logs.`
        : `Attached to workspace PID ${pid} (jcmd active). Click "Enable Live Log Tap" or restart in attached terminal to stream logs.`,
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
    const actuatorUrl = this.index.getActuatorBaseUrl();
    const check = await this.verifyTargetBelongsToWorkspace(actuatorUrl);
    if (!check.ok) return;
    const snap = await fetchActuatorSnapshot(actuatorUrl, this.index.getActuatorAuthHeader());
    if (snap.online) {
      const actCheck = await this.verifyTargetBelongsToWorkspace(actuatorUrl, snap);
      if (!actCheck.ok) return;
      this.session.status = 'running';
      this.emitSessionChange();
      this._onDidAppBecomeReady.fire(this.getSession());
    }
  }

  private async resolveConfiguredLogFilePath(actuatorEnv?: {
    propertySources?: Array<{ name: string; properties?: Record<string, unknown> }>;
  }): Promise<string | undefined> {
    return resolveConfiguredLogFilePathAsync({
      workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
      resolveProperty: (k) => this.index.resolveProperty(k),
      actuatorEnv,
    });
  }

  private async probeReachableLoki(): Promise<{ base: string; query: string } | undefined> {
    return probeLokiTarget(this.index);
  }

  private async discoverLocalSpringJvms(): Promise<DiscoveredWorkspaceJvm[]> {
    return discoverWorkspaceSpringJvms(this.getWorkspaceIdentity(), this.getPreferredPid());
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
    if (this.activeLogTap) {
      const handle = this.activeLogTap;
      this.activeLogTap = undefined;
      void detachJvmLogTap(handle);
    }
  }

  private stopAllStreams(): void {
    this.activeStreamToken++;
    this.activeExecution = undefined;
    this.activeDebugSessionId = undefined;
    this.stopNonTerminalResources();
  }

  private enqueueSessionWrite(task: () => Promise<void>): void {
    this.sessionWriteQueue = this.sessionWriteQueue
      .then(task)
      .catch((err) => {
        logger.debug('runtimeManager', 'Session mirror write failed', err);
      });
  }

  private resetLogsInternal(): void {
    this.logEntries = [];
    this.parser = new SpringLogStreamParser(this.detectAppPrefixes());
    this.sessionLogBytes = 0;
    const logPath = this.sessionLogPath;
    if (logPath) {
      this.enqueueSessionWrite(async () => {
        await fs.promises.mkdir(path.dirname(logPath), { recursive: true });
        await fs.promises.writeFile(logPath, '', 'utf8');
      });
    }
    this._onDidResetLogs.fire();
  }

  private mirrorLinesToWorkspaceSessionFile(lines: string[]): void {
    const logPath = this.sessionLogPath;
    if (!logPath || lines.length === 0) return;
    const payload = lines.join('\n') + '\n';
    const bytes = Buffer.byteLength(payload, 'utf8');
    // Rotate/truncate at 8 MB so session mirror stays bounded
    const shouldTruncate = this.sessionLogBytes + bytes > 8 * 1024 * 1024;
    this.sessionLogBytes = shouldTruncate ? bytes : this.sessionLogBytes + bytes;
    this.enqueueSessionWrite(async () => {
      await fs.promises.mkdir(path.dirname(logPath), { recursive: true });
      if (shouldTruncate) {
        await fs.promises.writeFile(logPath, payload, 'utf8');
      } else {
        await fs.promises.appendFile(logPath, payload, 'utf8');
      }
    });
  }

  private writeWorkspaceSessionMeta(): void {
    const metaPath = this.sessionMetaPath;
    if (!metaPath) return;
    const snapshot = JSON.stringify({
      updatedAt: Date.now(),
      source: this.session.source,
      sourceLabel: this.session.sourceLabel,
      status: this.session.status,
      pid: this.session.pid,
      port: this.session.port,
      appClass: this.session.appClass,
      logFile: this.sessionLogPath,
      logCount: this.session.logCount,
    });
    this.enqueueSessionWrite(async () => {
      await fs.promises.mkdir(path.dirname(metaPath), { recursive: true });
      await fs.promises.writeFile(metaPath, snapshot, 'utf8');
    });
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
    const filteredLines = rawLines.filter((l) => !l.startsWith('# SPRING_ULTIMATE_TAP_MODE='));
    if (filteredLines.length === 0) return;

    // 1. Inspect lines for Spring Boot lifecycle signals (PID, port, profile, started, failed, shutdown)
    let sessionDirty = false;
    let becameReady = false;
    for (const raw of filteredLines) {
      const sig = detectSpringRuntimeSignal(raw);
      if (sig) {
        // If a terminal command ended up starting a Spring Boot app from a DIFFERENT workspace, immediately detach!
        if (
          this.session.source === 'terminal' &&
          (sig.workingDir || sig.classPathDir) &&
          !this.doesSignalBelongToWorkspace(sig)
        ) {
          this.stopAllStreams();
          this.resetLogsInternal();
          this.session = {
            ...this.session,
            attached: false,
            source: 'idle',
            sourceLabel: 'Idle',
            status: 'idle',
            canStopProcess: false,
            canDetach: false,
            detail: `Ignored Spring Boot app started outside this window (${sig.workingDir || sig.classPathDir}).`,
          };
          this.emitSessionChange();
          return;
        }
        const res = this.applyRuntimeSignal(sig);
        if (res.changed) sessionDirty = true;
        if (res.becameReady) becameReady = true;
      }
    }

    // Mirror raw lines into the workspace-scoped live session file so MCP & extension always have Loki-free logs
    this.mirrorLinesToWorkspaceSessionFile(filteredLines);

    // 2. Parse into structured log entries & append to ring buffer
    const { added, updatedLast } = this.parser.parseLines(filteredLines);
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
    this.writeWorkspaceSessionMeta();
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
