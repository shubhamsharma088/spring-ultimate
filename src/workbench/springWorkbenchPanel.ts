import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SpringIndex } from '../index/springIndex';
import { SpringEndpoint } from '../index/javaParser';
import { evictActuatorCache, fetchActuatorSnapshot, fetchResilienceBrief, setLiveLogLevel } from '../actuator/actuatorClient';
import {
  captureJcmdVirtualThreadDump,
  captureJfrPinningTrace,
  captureThreadDumpToTempFile,
  fetchLiveThreadRadar,
  LiveThreadRadar,
  parseThreadDumpFile,
} from '../actuator/threadInspector';
import { captureClassHistogram, fetchLiveMemoryPulse } from '../actuator/memoryInspector';
import { diffThreadDumpSnapshots, DiffableThread } from '../actuator/threadDiff';
import { fetchActuatorStartupBreakdown } from '../actuator/startupInspector';
import {
  fetchLiveJvmSnapshot,
  LiveJvmSnapshot,
  runJvmDiagnosticCommand,
  triggerJvmGc,
} from '../actuator/jvmInspector';
import { SpringRuntimeSessionManager } from '../runtime/springRuntimeManager';
import { analyzeStackTrace } from '../logs/stackTraceAnalyzer';
import { writeTempArtifact } from '../utils/tempFileStore';
import {
  buildGraphData,
  buildHttpPayload,
  buildLogInitMeta,
  buildVisualizerState,
  defaultEnvStore,
  interpolateTemplate,
  percentile,
} from './workbenchData';
import { buildLocalInterviewPayload, INTERVIEW_ENABLED } from 'virtual:local-interview';
import {
  ENV_KEY,
  EnvStore,
  HISTORY_KEY,
  HistoryEntry,
  HttpPayload,
  INTERVIEW_MASTERED_KEY,
  RequestHeader,
  RunnerMode,
  VisualizerTab,
  WorkbenchRoute,
  WorkbenchSection,
} from './workbenchTypes';
import { buildWorkbenchHtml } from './workbenchHtml';
import { parseWebviewMessage } from './workbenchProtocol';
import {
  buildWebviewJvmFlagHelpMap,
  buildWebviewJvmMemoryHelpMap,
  buildWebviewThreadStateHelpMap,
} from '../navigation/jvmHelpCatalog';
import { TooltipDismissStore } from '../navigation/jvmHelpTooltipProvider';
import { logger } from '../utils/logger';
import { confirmMutatingAction, confirmTargetUrlIfRemote } from '../utils/vscodeSecurity';

export const WORKBENCH_VIEW_ID = 'springUltimate.workbenchView';

type WorkbenchHost =
  | { kind: 'panel'; view: vscode.WebviewView }
  | { kind: 'editor'; panel: vscode.WebviewPanel };

export class SpringWorkbenchPanel {
  private static viewInstance: SpringWorkbenchPanel | undefined;
  private static editorInstance: SpringWorkbenchPanel | undefined;
  private static pendingViewRoute: WorkbenchRoute | undefined;
  private static pendingViewActions: Array<(inst: SpringWorkbenchPanel) => void | Promise<void>> = [];
  private static runtimeManager: SpringRuntimeSessionManager | undefined;
  private static tooltipStore: TooltipDismissStore | undefined;
  private readonly host: WorkbenchHost;
  private readonly disposables: vscode.Disposable[] = [];

  private activeSection: WorkbenchSection = 'arch';
  private activeSub: string | undefined;
  private focusBean: string | undefined;
  private selectedJvmPid: string | undefined;
  private pendingRoute: WorkbenchRoute | undefined;
  private pendingThreadRadar: LiveThreadRadar | undefined;
  private pendingActuatorInspect:
    | { title: string; data: unknown; filePath: string; capturedAt: string }
    | undefined;
  private readonly pendingReadyActions: Array<() => void | Promise<void>> = [];
  private webviewReady = false;
  private dirty = false;

  // Live Watch state (host-driven, auto-pauses when hidden or on static views)
  private liveWatchEnabled = true;
  private liveWatchIntervalMs = 3000;
  private watchTimer: NodeJS.Timeout | undefined;
  private watchInFlight = false;
  private lastWatchOnline = true;
  private lastJvmSnapshot: LiveJvmSnapshot | undefined;
  private disposed = false;

  // HTTP / SSE state
  private sseAbort: AbortController | undefined;

  private get panel(): { readonly webview: vscode.Webview; readonly visible: boolean } {
    return this.host.kind === 'panel' ? this.host.view : this.host.panel;
  }

  public static setRuntimeManager(runtime: SpringRuntimeSessionManager): void {
    SpringWorkbenchPanel.runtimeManager = runtime;
  }

  public static setTooltipStore(store: TooltipDismissStore): void {
    SpringWorkbenchPanel.tooltipStore = store;
  }

  public static registerViewProvider(
    context: vscode.ExtensionContext,
    index: SpringIndex
  ): vscode.Disposable {
    const provider: vscode.WebviewViewProvider = {
      resolveWebviewView(webviewView: vscode.WebviewView): void {
        webviewView.webview.options = {
          enableScripts: true,
          localResourceRoots: [context.extensionUri],
        };
        const initialRoute = SpringWorkbenchPanel.pendingViewRoute ?? {
          section: 'arch',
          sub: 'graph',
        };
        SpringWorkbenchPanel.pendingViewRoute = undefined;
        if (SpringWorkbenchPanel.viewInstance) {
          SpringWorkbenchPanel.viewInstance.dispose();
        }
        const inst = new SpringWorkbenchPanel(
          { kind: 'panel', view: webviewView },
          context,
          index,
          initialRoute
        );
        SpringWorkbenchPanel.viewInstance = inst;
        const queued = SpringWorkbenchPanel.pendingViewActions.splice(0);
        for (const fn of queued) {
          inst.runWhenReady(() => fn(inst));
        }
      },
    };
    return vscode.window.registerWebviewViewProvider(WORKBENCH_VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    });
  }

  private static getOpenMode(): 'panel' | 'active' | 'beside' | 'newWindow' {
    const raw = vscode.workspace
      .getConfiguration('springUltimate')
      .get<string>('workbenchOpenMode', 'panel');
    if (raw === 'active' || raw === 'beside' || raw === 'newWindow') return raw;
    return 'panel';
  }

  private static getActiveInstance(): SpringWorkbenchPanel | undefined {
    if (SpringWorkbenchPanel.getOpenMode() === 'panel') {
      return SpringWorkbenchPanel.viewInstance ?? SpringWorkbenchPanel.editorInstance;
    }
    return SpringWorkbenchPanel.editorInstance ?? SpringWorkbenchPanel.viewInstance;
  }

  private static openEditorPanel(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    route: WorkbenchRoute,
    openMode: 'active' | 'beside' | 'newWindow' = 'active'
  ): SpringWorkbenchPanel {
    if (SpringWorkbenchPanel.editorInstance) {
      const inst = SpringWorkbenchPanel.editorInstance;
      inst.reveal();
      inst.applyRoute(route);
      if (openMode === 'newWindow') {
        void inst.moveToFloatingWindow();
      }
      return inst;
    }

    const targetColumn =
      openMode === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active;

    const panel = vscode.window.createWebviewPanel(
      'springUltimateWorkbench',
      'Spring Ultimate Workbench',
      targetColumn,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri],
      }
    );
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'tab-visualizer.svg');

    const inst = new SpringWorkbenchPanel({ kind: 'editor', panel }, context, index, route);
    SpringWorkbenchPanel.editorInstance = inst;
    if (openMode === 'newWindow') {
      void inst.moveToFloatingWindow();
    }
    return inst;
  }

  public static open(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    route: WorkbenchRoute = { section: 'arch', sub: 'graph' }
  ): SpringWorkbenchPanel | undefined {
    const openMode = SpringWorkbenchPanel.getOpenMode();
    if (openMode === 'panel') {
      if (SpringWorkbenchPanel.viewInstance) {
        const inst = SpringWorkbenchPanel.viewInstance;
        inst.reveal();
        inst.applyRoute(route);
        return inst;
      }
      SpringWorkbenchPanel.pendingViewRoute = route;
      void vscode.commands.executeCommand(`${WORKBENCH_VIEW_ID}.focus`);
      return undefined;
    }

    return SpringWorkbenchPanel.openEditorPanel(context, index, route, openMode);
  }

  private static openAndRun(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    route: WorkbenchRoute,
    action: (inst: SpringWorkbenchPanel) => void | Promise<void>
  ): void {
    const inst = SpringWorkbenchPanel.open(context, index, route);
    if (inst) {
      inst.runWhenReady(() => action(inst));
    } else {
      if (SpringWorkbenchPanel.pendingViewActions.length >= 8) {
        SpringWorkbenchPanel.pendingViewActions.shift();
      }
      SpringWorkbenchPanel.pendingViewActions.push(action);
    }
  }

  public static openVisualizer(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    tab: VisualizerTab = 'architecture'
  ): void {
    const route = SpringWorkbenchPanel.mapVisualizerTab(tab);
    SpringWorkbenchPanel.open(context, index, route);
  }

  public static openBeanGraph(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    focusBean?: string
  ): void {
    SpringWorkbenchPanel.open(context, index, {
      section: 'arch',
      sub: 'graph',
      focusBean,
    });
  }

  public static openJavaPanel(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    sub: 'overview' | 'memory' | 'flags' | 'runtime' | 'jcmd' = 'overview'
  ): void {
    SpringWorkbenchPanel.open(context, index, {
      section: 'java',
      sub,
    });
  }

  public static openStartupBreakdown(context: vscode.ExtensionContext, index: SpringIndex): void {
    SpringWorkbenchPanel.openAndRun(
      context,
      index,
      { section: 'java', sub: 'overview' },
      (inst) => inst.refreshStartupBreakdown()
    );
  }

  public static captureClassHistogram(context: vscode.ExtensionContext, index: SpringIndex): void {
    SpringWorkbenchPanel.openAndRun(
      context,
      index,
      { section: 'java', sub: 'memory' },
      (inst) => inst.pushClassHistogram()
    );
  }

  public static async captureAndVisualizeThreadDump(
    context: vscode.ExtensionContext,
    index: SpringIndex
  ): Promise<void> {
    const inst = SpringWorkbenchPanel.open(context, index, {
      section: 'concurrency',
      sub: 'live',
    });
    if (inst) {
      await inst.captureThreadDump(true);
    } else {
      SpringWorkbenchPanel.pendingViewActions.push((resolved) => resolved.captureThreadDump(true));
    }
  }

  public static inspectActuatorPayload(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    title: string,
    data: unknown
  ): void {
    const filePath = writeTempArtifact(title || 'actuator', 'json', JSON.stringify(data, null, 2));
    const payload = {
      title: title || path.basename(filePath),
      data,
      filePath,
      capturedAt: new Date().toLocaleTimeString(),
    };
    SpringWorkbenchPanel.openAndRun(
      context,
      index,
      { section: 'concurrency', sub: 'health' },
      (inst) => {
        if (inst.webviewReady) {
          void inst.panel.webview.postMessage({ type: 'actuatorInspect', payload });
        } else {
          inst.pendingActuatorInspect = payload;
        }
      }
    );
  }

  public static openHttp(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    endpoint?: SpringEndpoint,
    mode?: RunnerMode,
    preferDrawer = false
  ): void {
    const resolvedMode: RunnerMode =
      mode ??
      (endpoint?.produces && /EVENT_STREAM|text\/event-stream/i.test(endpoint.produces) ? 'sse' : 'single');

    const activeInst = SpringWorkbenchPanel.getActiveInstance();
    if (preferDrawer && activeInst && activeInst.activeSection !== 'http') {
      activeInst.reveal();
      activeInst.applyRoute({
        section: activeInst.activeSection,
        endpoint,
        httpMode: resolvedMode,
        openDrawer: 'http',
      });
      return;
    }

    SpringWorkbenchPanel.open(context, index, {
      section: 'http',
      sub: resolvedMode,
      endpoint,
      httpMode: resolvedMode,
    });
  }

  public static openLogs(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    preferDock = false
  ): void {
    const activeInst = SpringWorkbenchPanel.getActiveInstance();
    if (preferDock && activeInst && activeInst.activeSection !== 'logs') {
      activeInst.reveal();
      activeInst.applyRoute({
        section: activeInst.activeSection,
        openDrawer: 'logs',
      });
      return;
    }

    SpringWorkbenchPanel.open(context, index, { section: 'logs', sub: 'stream' });
  }

  public static openDependencies(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    focusLibId?: string
  ): void {
    SpringWorkbenchPanel.open(context, index, {
      section: 'magic',
      sub: 'deps',
      focusLibId,
    });
  }

  public static openStackDetective(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    rawStackTrace?: string
  ): void {
    SpringWorkbenchPanel.open(context, index, {
      section: 'logs',
      sub: 'detective',
      rawStackTrace,
    });
  }

  public static openInterviewPrep(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    sub: 'workspace' | 'bank' | 'lifecycle' | 'jvmlab' = 'workspace'
  ): void {
    if (!INTERVIEW_ENABLED) {
      SpringWorkbenchPanel.open(context, index, { section: 'arch', sub: 'graph' });
      return;
    }
    SpringWorkbenchPanel.open(context, index, {
      section: 'interview',
      sub,
    });
  }

  public static async popOut(
    context: vscode.ExtensionContext,
    index: SpringIndex,
    route?: WorkbenchRoute
  ): Promise<void> {
    const activeInst = SpringWorkbenchPanel.getActiveInstance();
    const resolvedRoute =
      route ?? { section: activeInst?.activeSection ?? 'arch', sub: 'graph' };
    const inst = SpringWorkbenchPanel.openEditorPanel(context, index, resolvedRoute, 'active');
    await inst.moveToFloatingWindow();
  }

  private static mapVisualizerTab(tab: VisualizerTab): WorkbenchRoute {
    if (tab === 'java') return { section: 'java', sub: 'overview' };
    if (tab === 'request') return { section: 'arch', sub: 'request' };
    if (tab === 'ioc') return { section: 'magic', sub: 'ioc' };
    if (tab === 'magic') return { section: 'magic', sub: 'conditions' };
    if (tab === 'dependencies') return { section: 'magic', sub: 'deps' };
    if (tab === 'stack') return { section: 'logs', sub: 'detective' };
    if (tab === 'concurrency') return { section: 'concurrency', sub: 'topology' };
    if (tab === 'live') return { section: 'concurrency', sub: 'health' };
    if (tab === 'memory') return { section: 'concurrency', sub: 'memory' };
    if (tab === 'interview' && INTERVIEW_ENABLED) return { section: 'interview', sub: 'workspace' };
    return { section: 'arch', sub: 'map' };
  }

  private constructor(
    host: WorkbenchHost,
    private readonly context: vscode.ExtensionContext,
    private readonly index: SpringIndex,
    initialRoute: WorkbenchRoute
  ) {
    this.host = host;
    this.activeSection = initialRoute.section;
    this.activeSub = initialRoute.sub;
    this.focusBean = initialRoute.focusBean;
    this.pendingRoute = initialRoute;

    const cfg = vscode.workspace.getConfiguration('springUltimate');
    this.liveWatchEnabled = cfg.get<boolean>('liveWatchEnabled', true);
    this.liveWatchIntervalMs = Math.max(
      1000,
      Math.min(30000, Math.round(cfg.get<number>('autoRefreshIntervalMs', 3000)))
    );

    const initialHttp = buildHttpPayload(
      context,
      index,
      initialRoute.endpoint,
      initialRoute.httpMode ?? 'single',
      initialRoute.graphqlQuery
    );
    const styleUri = this.panel.webview
      .asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview.css'))
      .toString();
    const scriptUri = this.panel.webview
      .asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview.js'))
      .toString();
    this.panel.webview.html = buildWorkbenchHtml(
      initialHttp,
      {
        section: initialRoute.section,
        sub: initialRoute.sub,
      },
      {
        cspSource: this.panel.webview.cspSource,
        styleUri,
        scriptUri,
      },
      INTERVIEW_ENABLED
    );

    const rt = SpringWorkbenchPanel.runtimeManager;
    const onVisibilityChanged = () => {
      if (this.panel.visible && this.dirty && this.webviewReady) {
        this.dirty = false;
        void this.pushWorkspaceData();
      }
      this.syncLiveWatch(this.panel.visible);
    };
    this.disposables.push(
      index.onDidChange(() => {
        if (this.panel.visible && this.webviewReady) {
          void this.pushWorkspaceData();
        } else {
          this.dirty = true;
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('springUltimate.liveWatchEnabled') ||
          e.affectsConfiguration('springUltimate.autoRefreshIntervalMs')
        ) {
          const nextCfg = vscode.workspace.getConfiguration('springUltimate');
          this.liveWatchEnabled = nextCfg.get<boolean>('liveWatchEnabled', true);
          this.liveWatchIntervalMs = Math.max(
            1000,
            Math.min(30000, Math.round(nextCfg.get<number>('autoRefreshIntervalMs', 3000)))
          );
          this.syncLiveWatch(false);
        }
      }),
      this.host.kind === 'panel'
        ? this.host.view.onDidChangeVisibility(onVisibilityChanged)
        : this.host.panel.onDidChangeViewState(onVisibilityChanged),
      this.host.kind === 'panel'
        ? this.host.view.onDidDispose(() => this.dispose())
        : this.host.panel.onDidDispose(() => this.dispose()),
      this.panel.webview.onDidReceiveMessage((raw: unknown) => {
        const validated = parseWebviewMessage(raw);
        if (!validated) {
          logger.warn('workbenchPanel', 'Rejected malformed or unknown webview message', raw);
          return;
        }
        void this.handleMessage(validated);
      })
    );

    const ts = SpringWorkbenchPanel.tooltipStore;
    if (ts) {
      this.disposables.push(
        ts.onDidChange(() => {
          if (this.webviewReady) this.pushTooltipPrefs();
        })
      );
    }

    if (rt) {
      this.disposables.push(
        rt.onDidIngestLogs((chunk) => {
          if (!this.webviewReady) return;
          void this.panel.webview.postMessage({
            type: 'logChunk',
            added: chunk.added,
            updatedLast: chunk.updatedLast,
          });
        }),
        rt.onDidResetLogs(() => {
          if (!this.webviewReady) return;
          void this.panel.webview.postMessage({ type: 'logCleared' });
        }),
        rt.onDidSessionChange((session) => {
          if (!this.webviewReady) return;
          void this.panel.webview.postMessage({ type: 'logSession', session });
        }),
        rt.onDidAppBecomeReady(() => {
          if (!this.webviewReady) return;
          this.lastWatchOnline = true;
          this.lastJvmSnapshot = undefined;
          void Promise.all([this.pushLiveSnapshot(), this.pushMemoryPulse()]);
          if (this.activeSection === 'java') {
            void this.pushJvmSnapshot('full');
          }
          if (this.activeSection === 'concurrency') {
            void this.pushThreadRadar();
          }
          this.syncLiveWatch(false);
        })
      );
    }
  }

  private reveal(): void {
    if (this.host.kind === 'panel') {
      this.host.view.show(false);
      if (!this.host.view.visible) {
        void vscode.commands.executeCommand(`${WORKBENCH_VIEW_ID}.focus`);
      }
    } else {
      this.host.panel.reveal(undefined, false);
    }
  }

  private runWhenReady(fn: () => void | Promise<void>): void {
    if (this.webviewReady) {
      void fn();
    } else {
      this.pendingReadyActions.push(fn);
    }
  }

  private async moveToFloatingWindow(): Promise<void> {
    if (this.host.kind === 'panel') {
      const editor = SpringWorkbenchPanel.openEditorPanel(
        this.context,
        this.index,
        { section: this.activeSection, focusBean: this.focusBean },
        'active'
      );
      await editor.moveToFloatingWindow();
      return;
    }
    this.host.panel.reveal(undefined, false);
    try {
      await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow');
    } catch {
      vscode.window.showInformationMessage(
        'This IDE build does not support floating editor windows—drag the tab out or use Split Editor instead.'
      );
    }
  }

  private applyRoute(route: WorkbenchRoute): void {
    this.activeSection = route.section;
    if (route.sub !== undefined) {
      this.activeSub = route.sub;
    }
    if (route.focusBean !== undefined) {
      this.focusBean = route.focusBean;
    }

    if (!this.webviewReady) {
      this.pendingRoute = route;
      return;
    }

    let httpPayload: HttpPayload | undefined;
    if (route.endpoint || route.graphqlQuery || route.section === 'http' || route.openDrawer === 'http') {
      httpPayload = buildHttpPayload(
        this.context,
        this.index,
        route.endpoint,
        route.httpMode ?? (route.sub as RunnerMode | undefined) ?? 'single',
        route.graphqlQuery
      );
    }

    if (route.focusBean !== undefined) {
      void this.panel.webview.postMessage(buildGraphData(this.index, this.focusBean));
    }

    void this.panel.webview.postMessage({
      type: 'navigateRoute',
      section: route.section,
      sub: route.sub,
      focusBean: route.focusBean,
      focusLibId: route.focusLibId,
      rawStackTrace: route.rawStackTrace,
      openDrawer: route.openDrawer,
      httpPayload,
    });

    if (route.rawStackTrace) {
      const analysis = analyzeStackTrace(
        route.rawStackTrace,
        this.getAppPackagePrefixes(),
        this.index.getWebPipelineModel().exceptionHandlers
      );
      void this.panel.webview.postMessage({ type: 'stackAnalysis', analysis });
    }

    if (route.section === 'java') {
      void this.pushJvmSnapshot();
    }

    if (route.section === 'concurrency') {
      if (route.sub === 'health' || route.sub === 'memory') {
        void Promise.all([this.pushLiveSnapshot(), this.pushMemoryPulse()]);
      } else if (route.sub === 'live') {
        void this.pushThreadRadar();
      }
    }

    if (route.section === 'logs' || route.openDrawer === 'logs') {
      const rt = SpringWorkbenchPanel.runtimeManager;
      if (rt && rt.getSession().status === 'idle') {
        void rt.tryAutoAttachExternal();
      }
    }

    this.syncLiveWatch(false);
  }

  private async pushWorkspaceData(): Promise<void> {
    void this.panel.webview.postMessage(buildVisualizerState(this.index));
    void this.panel.webview.postMessage(buildGraphData(this.index, this.focusBean));
    void this.panel.webview.postMessage(buildLogInitMeta(this.index));
    if (INTERVIEW_ENABLED) {
      const masteredIds = this.context.globalState.get<string[]>(INTERVIEW_MASTERED_KEY, []);
      const interviewPayload = buildLocalInterviewPayload(this.index, masteredIds);
      if (interviewPayload) {
        void this.panel.webview.postMessage(interviewPayload);
      }
    }
  }

  private getAppPackagePrefixes(): string[] {
    const pkgs = new Set<string>();
    for (const b of this.index.getBeans()) {
      const parts = b.packageName.split('.');
      if (parts.length >= 2) pkgs.add(parts.slice(0, 2).join('.'));
      else if (b.packageName) pkgs.add(b.packageName);
    }
    return [...pkgs];
  }

  private getAppHints(): string[] {
    return [
      this.index.resolveProperty('spring.application.name') || '',
      ...this.index.getSpringBootApps().map((a) => a.className),
    ].filter(Boolean);
  }

  private getActiveEnvVars(): Record<string, string> {
    const store = this.context.workspaceState.get<EnvStore>(ENV_KEY) ?? defaultEnvStore(this.index.getBaseUrl());
    return store.envs[store.active] ?? { baseUrl: this.index.getBaseUrl() };
  }

  private resolveInputs(url: string, headers: RequestHeader[], body: string) {
    const vars = this.getActiveEnvVars();
    return {
      url: interpolateTemplate(url, vars),
      headers: headers.map((h) => ({
        key: interpolateTemplate(h.key, vars),
        value: interpolateTemplate(h.value, vars),
      })),
      body: interpolateTemplate(body, vars),
    };
  }

  private async recordHistory(entry: HistoryEntry): Promise<HistoryEntry[]> {
    const MAX_HISTORY_BODY_CHARS = 16_384;
    const boundedEntry: HistoryEntry = {
      ...entry,
      headers: (entry.headers || []).slice(0, 32),
      body:
        entry.body && entry.body.length > MAX_HISTORY_BODY_CHARS
          ? entry.body.slice(0, MAX_HISTORY_BODY_CHARS) + '\n…(truncated in history)'
          : entry.body,
    };
    const current = this.context.workspaceState.get<HistoryEntry[]>(HISTORY_KEY, []);
    const pinned = current.filter((h) => h.pinned);
    const unpinned = current.filter((h) => !h.pinned);
    const next = [boundedEntry, ...pinned, ...unpinned].slice(0, 40);
    await this.context.workspaceState.update(HISTORY_KEY, next);
    return next;
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    const type = String(msg.type ?? '');

    if (type === 'ready') {
      this.webviewReady = true;
      this.pushTooltipPrefs();
      await this.pushWorkspaceData();
      this.hydrateLogsFromRuntime();
      if (this.pendingRoute) {
        const route = this.pendingRoute;
        this.pendingRoute = undefined;
        this.applyRoute(route);
      }
      if (this.pendingThreadRadar) {
        const radar = this.pendingThreadRadar;
        this.pendingThreadRadar = undefined;
        void this.panel.webview.postMessage({ type: 'threadRadar', radar });
      }
      if (this.activeSection === 'java') {
        void this.pushJvmSnapshot();
      }
      if (this.pendingActuatorInspect) {
        const payload = this.pendingActuatorInspect;
        this.pendingActuatorInspect = undefined;
        void this.panel.webview.postMessage({ type: 'actuatorInspect', payload });
      }
      if (this.pendingReadyActions.length > 0) {
        const actions = this.pendingReadyActions.splice(0);
        for (const fn of actions) {
          void fn();
        }
      }
      this.syncLiveWatch(false);
      return;
    }

    if (type === 'refresh') {
      await this.pushWorkspaceData();
      if (this.activeSection === 'java') {
        await this.pushJvmSnapshot('full');
      }
      if (this.activeSection === 'concurrency') {
        await Promise.all([this.pushLiveSnapshot(), this.pushMemoryPulse()]);
      }
      return;
    }

    if (type === 'setLiveWatch') {
      if (typeof msg.enabled === 'boolean') {
        this.liveWatchEnabled = msg.enabled;
      }
      if (typeof msg.intervalMs === 'number' && Number.isFinite(msg.intervalMs)) {
        this.liveWatchIntervalMs = Math.max(1000, Math.min(30000, Math.round(msg.intervalMs)));
      }
      this.syncLiveWatch(this.liveWatchEnabled);
      return;
    }

    if (type === 'sectionChanged' && typeof msg.section === 'string') {
      const prevSection = this.activeSection;
      this.activeSection = msg.section as WorkbenchSection;
      if (typeof msg.sub === 'string') {
        this.activeSub = msg.sub;
      }
      if (this.activeSection === 'java') {
        const needFull = prevSection !== 'java' || !this.lastJvmSnapshot?.online;
        await this.pushJvmSnapshot(needFull ? 'full' : 'pulse', {
          includeHeapRegions: this.activeSub === 'memory',
          includeRuntimeStats: this.activeSub === 'runtime',
        });
      } else if (this.activeSection === 'concurrency') {
        if (msg.sub === 'health' || msg.sub === 'memory') {
          await Promise.all([this.pushLiveSnapshot(), this.pushMemoryPulse()]);
        } else if (msg.sub === 'live') {
          await this.pushThreadRadar();
        }
      } else if (this.activeSection === 'logs') {
        const rt = SpringWorkbenchPanel.runtimeManager;
        if (rt && rt.getSession().status === 'idle') {
          void rt.tryAutoAttachExternal();
        }
      }
      this.syncLiveWatch(false);
      return;
    }

    if (type === 'popOut') {
      await this.moveToFloatingWindow();
      return;
    }

    if (type === 'toggleMaximize') {
      try {
        await vscode.commands.executeCommand(
          this.host.kind === 'panel'
            ? 'workbench.action.toggleMaximizedPanel'
            : 'workbench.action.toggleMaximizeEditorGroup'
        );
      } catch {
        // fallback no-op on older builds
      }
      return;
    }

    // ---- Navigation & Shared Clipboard ----
    if (type === 'jump' && typeof msg.uri === 'string') {
      await vscode.commands.executeCommand(
        'springUltimate.jumpToLocation',
        msg.uri,
        Number(msg.line ?? 0),
        Number(msg.col ?? 0)
      );
      return;
    }

    if (type === 'openBeanClass' && typeof msg.fqn === 'string') {
      await vscode.commands.executeCommand(
        'springUltimate.openBeanClass',
        msg.fqn,
        typeof msg.typeName === 'string' ? msg.typeName : undefined
      );
      return;
    }

    if (type === 'jumpFrame' && typeof msg.frame === 'string') {
      await this.jumpToStackFrame(msg.frame);
      return;
    }

    if (type === 'jumpToFrame') {
      await this.jumpToJavaSource(
        typeof msg.fileName === 'string' ? msg.fileName : undefined,
        typeof msg.className === 'string' ? msg.className : undefined,
        Number(msg.line ?? 1)
      );
      return;
    }

    if (type === 'switchProfile') {
      await vscode.commands.executeCommand('springUltimate.switchProfile');
      return;
    }

    if (type === 'selectJvmPid' && typeof msg.pid === 'string') {
      const targetPid = msg.pid.trim() || undefined;
      this.selectedJvmPid = targetPid;
      this.lastJvmSnapshot = undefined;
      const rt = SpringWorkbenchPanel.runtimeManager;
      if (rt && targetPid) {
        await rt.selectJvmPid(targetPid);
        await this.pushWorkspaceData();
        this.hydrateLogsFromRuntime();
        await Promise.all([this.pushJvmSnapshot('full'), this.pushLiveSnapshot(), this.pushMemoryPulse()]);
      } else {
        await this.pushJvmSnapshot('full');
      }
      return;
    }

    if (type === 'configureFeatures') {
      await vscode.commands.executeCommand('springUltimate.configureFeatures');
      return;
    }

    if (type === 'toggleInterviewMastered' && typeof msg.questionId === 'string') {
      const current = new Set(this.context.globalState.get<string[]>(INTERVIEW_MASTERED_KEY, []));
      if (current.has(msg.questionId)) current.delete(msg.questionId);
      else current.add(msg.questionId);
      const next = [...current];
      await this.context.globalState.update(INTERVIEW_MASTERED_KEY, next);
      void this.panel.webview.postMessage({ type: 'interviewMasteredUpdate', masteredIds: next });
      return;
    }

    if (type === 'resetInterviewProgress') {
      await this.context.globalState.update(INTERVIEW_MASTERED_KEY, []);
      void this.panel.webview.postMessage({ type: 'interviewMasteredUpdate', masteredIds: [] });
      return;
    }

    if (type === 'evictCache') {
      const cacheName = typeof msg.cacheName === 'string' && msg.cacheName ? msg.cacheName : undefined;
      const actuatorUrl = this.index.getActuatorBaseUrl();
      const hostCheck = await confirmTargetUrlIfRemote(actuatorUrl, 'evict Actuator cache');
      if (!hostCheck.allowed) return;
      const confirmed = await confirmMutatingAction(
        cacheName
          ? `Evict Spring cache '${cacheName}' on ${actuatorUrl}?`
          : `Evict ALL Spring caches on ${actuatorUrl}?`
      );
      if (!confirmed) return;
      const res = await evictActuatorCache(
        actuatorUrl,
        cacheName,
        this.index.getActuatorAuthHeader()
      );
      if (res.ok) {
        vscode.window.showInformationMessage(
          cacheName ? `Evicted Spring cache '${cacheName}'.` : 'Evicted all Spring caches.'
        );
        await this.pushLiveSnapshot();
      } else {
        vscode.window.showWarningMessage(`Failed to evict cache: ${res.error}`);
      }
      return;
    }

    if (type === 'runTest' && typeof msg.className === 'string') {
      await vscode.commands.executeCommand(
        'springUltimate.runTest',
        msg.className,
        typeof msg.methodName === 'string' ? msg.methodName : undefined,
        Boolean(msg.debug)
      );
      return;
    }

    if (type === 'openGraphQl' && typeof msg.operationName === 'string') {
      const opType = msg.kind === 'Mutation' ? 'mutation' : 'query';
      const payload = buildHttpPayload(
        this.context,
        this.index,
        undefined,
        'single',
        `${opType} {\n  ${msg.operationName} {\n    id\n  }\n}`
      );
      void this.panel.webview.postMessage({
        type: 'openQuickHttp',
        payload,
        mode: 'single',
      });
      return;
    }

    if (type === 'runSpringApp') {
      await vscode.commands.executeCommand('springUltimate.runSpringApp');
      return;
    }

    if (type === 'copyAiContext' && typeof msg.text === 'string') {
      await vscode.env.clipboard.writeText(msg.text);
      const estTokens = Math.max(1, Math.round(msg.text.length / 4));
      vscode.window.showInformationMessage(
        `Copied AI Context (~${estTokens} tokens) — ready to paste into agent chat.`
      );
      return;
    }

    if (type === 'copyMermaid' && typeof msg.mermaid === 'string') {
      await vscode.env.clipboard.writeText(msg.mermaid);
      vscode.window.showInformationMessage('Copied Bean Dependency Graph as Mermaid flowchart.');
      return;
    }

    if (type === 'copyText' && typeof msg.text === 'string') {
      await vscode.env.clipboard.writeText(msg.text);
      const label = typeof msg.label === 'string' && msg.label.trim() ? msg.label.trim() : 'Text';
      vscode.window.showInformationMessage(`Copied ${label} to clipboard.`);
      return;
    }

    if (type === 'clearFocus') {
      this.focusBean = undefined;
      void this.panel.webview.postMessage(buildGraphData(this.index, undefined));
      return;
    }

    // ---- Endpoint -> Quick HTTP Drawer OR Full HTTP Tab ----
    if (type === 'openEndpointInDrawer' && typeof msg.endpointId === 'string') {
      const ep = this.index.getEndpoints().find((e) => e.id === msg.endpointId);
      if (ep) {
        const mode: RunnerMode =
          msg.mode === 'burst' || msg.mode === 'sse'
            ? msg.mode
            : ep.produces && /EVENT_STREAM|text\/event-stream/i.test(ep.produces)
              ? 'sse'
              : 'single';
        const payload = buildHttpPayload(this.context, this.index, ep, mode);
        void this.panel.webview.postMessage({
          type: 'openQuickHttp',
          payload,
          mode,
        });
      }
      return;
    }

    // ---- Live Runtime / Threads / Memory ----
    if (type === 'refreshLive') {
      await Promise.all([this.pushLiveSnapshot(), this.pushMemoryPulse()]);
      return;
    }
    if (type === 'refreshMemory') {
      await this.pushMemoryPulse();
      return;
    }
    if (type === 'refreshJvm') {
      await this.pushJvmSnapshot('full');
      return;
    }
    if (type === 'runJvmCommand' && typeof msg.commandId === 'string') {
      const rt = SpringWorkbenchPanel.runtimeManager;
      const identity = rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity();
      const result = await runJvmDiagnosticCommand(
        msg.commandId,
        identity,
        this.selectedJvmPid ?? rt?.getPreferredPid()
      );
      void this.panel.webview.postMessage({ type: 'jvmCommandResult', result });
      return;
    }
    if (type === 'triggerJvmGc') {
      const confirmed = await confirmMutatingAction(
        'Trigger a full Garbage Collection (jcmd GC.run) on the running workspace JVM?'
      );
      if (!confirmed) return;
      const rt = SpringWorkbenchPanel.runtimeManager;
      const identity = rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity();
      const res = await triggerJvmGc(identity, this.selectedJvmPid ?? rt?.getPreferredPid());
      if (res.ok) {
        void vscode.window.showInformationMessage(res.message);
        await this.pushJvmSnapshot();
      } else {
        void vscode.window.showWarningMessage(res.message);
      }
      return;
    }
    if (type === 'dismissTooltip' && typeof msg.topicId === 'string') {
      await vscode.commands.executeCommand('springUltimate.dismissTooltip', msg.topicId);
      return;
    }
    if (type === 'manageTooltips') {
      await vscode.commands.executeCommand('springUltimate.manageTooltips');
      return;
    }
    if (type === 'captureHistogram') {
      await this.pushClassHistogram();
      return;
    }
    if (type === 'refreshThreads') {
      await this.pushThreadRadar();
      return;
    }
    if (type === 'diffThreadSnapshots') {
      const delayMs = Math.max(500, Math.min(5000, Math.floor(Number(msg.delayMs) || 5000)));
      await this.runThreadSnapshotDiff(delayMs);
      return;
    }
    if (type === 'refreshStartup') {
      await this.refreshStartupBreakdown();
      return;
    }
    if (type === 'exportOpenApi') {
      await vscode.commands.executeCommand('springUltimate.exportOpenApi');
      return;
    }
    if (type === 'exportHttpCollection') {
      await vscode.commands.executeCommand('springUltimate.exportHttpCollection');
      return;
    }
    if (type === 'captureThreadDump') {
      await this.captureThreadDump(true);
      return;
    }
    if (type === 'openDumpFile') {
      if (typeof msg.filePath === 'string' && msg.filePath) {
        await this.openTempDumpInEditor(msg.filePath);
      } else {
        await this.pickAndVisualizeDumpFile();
      }
      return;
    }
    if (type === 'captureJcmdVt') {
      await this.pushJcmdVirtualThreadDump();
      return;
    }
    if (type === 'captureJfrPinning') {
      await this.pushJfrPinningTrace(Number(msg.durationSec ?? 6));
      return;
    }

    // ---- HTTP / Burst / SSE / History ----
    if (type === 'saveEnvStore' && msg.envStore) {
      await this.context.workspaceState.update(ENV_KEY, msg.envStore as EnvStore);
      return;
    }

    if (type === 'togglePinHistory' && typeof msg.id === 'string') {
      const current = this.context.workspaceState.get<HistoryEntry[]>(HISTORY_KEY, []);
      const next = current.map((h) => (h.id === msg.id ? { ...h, pinned: !h.pinned } : h));
      await this.context.workspaceState.update(HISTORY_KEY, next);
      void this.panel.webview.postMessage({ type: 'historyUpdated', history: next });
      return;
    }

    if (type === 'deleteHistory' && typeof msg.id === 'string') {
      const current = this.context.workspaceState.get<HistoryEntry[]>(HISTORY_KEY, []);
      const next = current.filter((h) => h.id !== msg.id);
      await this.context.workspaceState.update(HISTORY_KEY, next);
      void this.panel.webview.postMessage({ type: 'historyUpdated', history: next });
      return;
    }

    if (type === 'clearHistory') {
      const current = this.context.workspaceState.get<HistoryEntry[]>(HISTORY_KEY, []);
      const pinnedOnly = current.filter((h) => h.pinned);
      await this.context.workspaceState.update(HISTORY_KEY, pinnedOnly);
      void this.panel.webview.postMessage({ type: 'historyUpdated', history: pinnedOnly });
      return;
    }

    if (type === 'copyCurl') {
      const method = String(msg.method || 'GET');
      const r = this.resolveInputs(
        String(msg.url || ''),
        (msg.headers as RequestHeader[]) || [],
        String(msg.body || '')
      );
      const parts = [`curl -i -X ${method} '${r.url}'`];
      for (const h of r.headers) {
        if (h.key.trim()) parts.push(`-H '${h.key.trim()}: ${h.value}'`);
      }
      if (r.body.trim() && !['GET', 'HEAD'].includes(method)) {
        parts.push(`-d '${r.body.replace(/'/g, "'\\''")}'`);
      }
      await vscode.env.clipboard.writeText(parts.join(' \\\n  '));
      vscode.window.showInformationMessage('Copied cURL command to clipboard.');
      return;
    }

    if (type === 'exportHttp') {
      const method = String(msg.method || 'GET');
      const r = this.resolveInputs(
        String(msg.url || ''),
        (msg.headers as RequestHeader[]) || [],
        String(msg.body || '')
      );
      const lines = [`### Spring Ultimate Exported Request`, `${method} ${r.url}`];
      for (const h of r.headers) {
        if (h.key.trim()) lines.push(`${h.key.trim()}: ${h.value}`);
      }
      if (r.body.trim() && !['GET', 'HEAD'].includes(method)) {
        lines.push('', r.body);
      }
      const urlSlug = r.url.replace(/^https?:\/\/[^/]+/i, '').replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 32) || 'endpoint';
      const filePath = writeTempArtifact(`request-${method}-${urlSlug}`, 'http', lines.join('\n') + '\n');
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
      return;
    }

    if (type === 'diffResponses') {
      const formatMaybeJson = (raw: string) => {
        try {
          return JSON.stringify(JSON.parse(raw), null, 2) + '\n';
        } catch {
          return raw;
        }
      };
      const leftPath = writeTempArtifact('diff-baseline', 'json', formatMaybeJson(String(msg.baseline || '')));
      const rightPath = writeTempArtifact('diff-current', 'json', formatMaybeJson(String(msg.current || '')));
      await vscode.commands.executeCommand(
        'vscode.diff',
        vscode.Uri.file(leftPath),
        vscode.Uri.file(rightPath),
        `Spring Ultimate Diff: ${String(msg.label || 'Baseline vs Latest')}`
      );
      return;
    }

    if (type === 'runSingle') {
      const method = String(msg.method || 'GET');
      const rawUrl = String(msg.url || '');
      const rawHeaders = (msg.headers as RequestHeader[]) || [];
      const rawBody = String(msg.body || '');
      const r = this.resolveInputs(rawUrl, rawHeaders, rawBody);
      const hostCheck = await confirmTargetUrlIfRemote(r.url, `send ${method} request`);
      if (!hostCheck.allowed) {
        if (hostCheck.error) {
          void vscode.window.showWarningMessage(`Blocked HTTP request: ${hostCheck.error}`);
        }
        return;
      }
      const result = await this.executeHttp(method, r.url, r.headers, r.body);
      const history = await this.recordHistory({
        id: crypto.randomUUID(),
        label: String(msg.label || rawUrl),
        method,
        url: rawUrl,
        headers: rawHeaders,
        body: rawBody,
        status: result.status,
        durationMs: result.durationMs,
        timestamp: new Date().toLocaleTimeString(),
      });
      void this.panel.webview.postMessage({
        type: msg.target === 'drawer' ? 'drawerSingleResult' : 'singleResult',
        result,
        history,
      });
      return;
    }

    if (type === 'stopSse') {
      this.stopSseStream();
      return;
    }

    if (type === 'startSse') {
      this.stopSseStream();
      const r = this.resolveInputs(String(msg.url || ''), (msg.headers as RequestHeader[]) || [], '');
      const hostCheck = await confirmTargetUrlIfRemote(r.url, 'open SSE stream');
      if (!hostCheck.allowed) return;
      void this.runSseStream(r.url, r.headers);
      return;
    }

    if (type === 'copyAiBurst' && typeof msg.text === 'string') {
      await vscode.env.clipboard.writeText(msg.text);
      const estTokens = Math.max(1, Math.round(msg.text.length / 4));
      vscode.window.showInformationMessage(
        `Copied Burst + Thread Diff AI Context (~${estTokens} tokens) — ready for agent chat.`
      );
      return;
    }

    if (type === 'runBurst') {
      await this.handleRunBurst(msg);
      return;
    }

    // ---- Logs Explorer (routed through central SpringRuntimeSessionManager) ----
    const rt = SpringWorkbenchPanel.runtimeManager;
    if (type === 'logClear') {
      rt?.clearLogs();
      return;
    }
    if (type === 'logStop') {
      rt?.detach();
      return;
    }
    if (type === 'attachRunningApp') {
      await vscode.commands.executeCommand('springUltimate.attachRunningApp');
      if (rt) {
        const nextPid = rt.getPreferredPid();
        if (nextPid) this.selectedJvmPid = nextPid;
        await this.pushWorkspaceData();
        this.hydrateLogsFromRuntime();
        void Promise.all([this.pushJvmSnapshot(), this.pushLiveSnapshot(), this.pushMemoryPulse()]);
      }
      return;
    }
    if (type === 'focusSpringTerminal') {
      rt?.focusActiveTerminal();
      return;
    }
    if (type === 'startSpringAppLogs') {
      await vscode.commands.executeCommand('springUltimate.runSpringApp');
      return;
    }
    if (type === 'restartInAttachedTerminal') {
      await vscode.commands.executeCommand('springUltimate.restartInAttachedTerminal');
      return;
    }
    if (type === 'enableLiveLogTap') {
      if (rt) {
        const res = await rt.enableLiveLogTapForCurrentSession();
        if (!res.ok) {
          vscode.window.showWarningMessage(res.error || 'Could not enable live log tap.');
        } else {
          vscode.window.showInformationMessage('Attached live JVM log tap (streaming without Loki).');
        }
      }
      return;
    }
    if (type === 'startLoki') {
      const lokiBase = String(msg.lokiBase || 'http://localhost:3100').replace(/\/+$/, '');
      const query = String(msg.query || '{app=~".+"}');
      rt?.startLokiPolling(lokiBase, query);
      return;
    }
    if (type === 'startActuatorLogfile') {
      rt?.startActuatorLogfilePolling();
      return;
    }
    if (type === 'openLogFile') {
      await rt?.pickAndTailLogFile();
      return;
    }
    if (type === 'loadActiveEditorLogs') {
      const ed = vscode.window.activeTextEditor;
      if (!ed) {
        vscode.window.showWarningMessage('No active editor open to parse logs from.');
        return;
      }
      rt?.loadFromText(ed.document.getText(), path.basename(ed.document.uri.fsPath));
      return;
    }
    if (type === 'startDockerService') {
      const composePath = String(msg.composeFile || '');
      const serviceName = String(msg.serviceName || '');
      if (composePath && serviceName) {
        rt?.startDockerServiceLogs(composePath, serviceName);
      }
      return;
    }
    if (type === 'setLoggerLevel' && typeof msg.logger === 'string' && typeof msg.level === 'string') {
      const actuatorUrl = this.index.getActuatorBaseUrl();
      const hostCheck = await confirmTargetUrlIfRemote(actuatorUrl, `set log level for ${msg.logger}`);
      if (!hostCheck.allowed) return;
      const res = await setLiveLogLevel(
        actuatorUrl,
        msg.logger,
        msg.level,
        this.index.getActuatorAuthHeader()
      );
      if (res.ok) {
        vscode.window.showInformationMessage(`Live logger '${msg.logger}' set to ${msg.level}.`);
      } else {
        vscode.window.showWarningMessage(
          `Could not update logger '${msg.logger}' (${res.error}). Expose 'loggers' in Actuator to enable live tuning.`
        );
      }
      return;
    }
    if (type === 'exportLogs' && typeof msg.text === 'string') {
      const appSlug = this.getAppHints()[0] || 'spring';
      const filePath = writeTempArtifact(`logs-${appSlug}`, 'log', msg.text);
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
      return;
    }
    if (type === 'analyzeStackTrace' && typeof msg.raw === 'string') {
      const analysis = analyzeStackTrace(
        msg.raw,
        this.getAppPackagePrefixes(),
        this.index.getWebPipelineModel().exceptionHandlers
      );
      void this.panel.webview.postMessage({ type: 'stackAnalysis', analysis });
      return;
    }
    if (type === 'openDependencyCard' && typeof msg.libId === 'string') {
      this.applyRoute({ section: 'magic', sub: 'deps', focusLibId: msg.libId });
    }
  }

  // ==================== RUNTIME / ACTUATOR HELPERS ====================
  private buildFallbackWorkspaceIdentity() {
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const apps = this.index.getSpringBootApps();
    const appName = this.index.resolveProperty('spring.application.name');
    return {
      workspaceRoots,
      actuatorUrl: this.index.getActuatorBaseUrl(),
      appFqns: apps.map((a) => a.fqn).filter(Boolean),
      appClassNames: apps.map((a) => a.className).filter(Boolean),
      appNames: appName ? [appName] : [],
      appPackages: this.getAppPackagePrefixes(),
    };
  }

  private pushTooltipPrefs(): void {
    const store = SpringWorkbenchPanel.tooltipStore;
    void this.panel.webview.postMessage({
      type: 'tooltipPrefs',
      prefs: store
        ? store.getSnapshot()
        : { enabled: true, dismissedIds: [], dismissedCategories: [] },
      flagHelp: buildWebviewJvmFlagHelpMap(),
      threadStateHelp: buildWebviewThreadStateHelpMap(),
      memoryAreaHelp: buildWebviewJvmMemoryHelpMap(),
    });
  }

  private getWatchTarget():
    | 'jvm-overview'
    | 'jvm-memory'
    | 'jvm-runtime'
    | 'health'
    | 'memory'
    | 'threads'
    | undefined {
    if (this.activeSection === 'java') {
      const sub = this.activeSub || 'overview';
      if (sub === 'memory') return 'jvm-memory';
      if (sub === 'runtime') return 'jvm-runtime';
      if (sub === 'flags' || sub === 'jcmd') return undefined;
      return 'jvm-overview';
    }
    if (this.activeSection === 'concurrency') {
      if (this.activeSub === 'health') return 'health';
      if (this.activeSub === 'memory') return 'memory';
      if (this.activeSub === 'live') return 'threads';
    }
    return undefined;
  }

  private clearWatchTimer(): void {
    if (this.watchTimer) {
      clearTimeout(this.watchTimer);
      this.watchTimer = undefined;
    }
  }

  private syncLiveWatch(triggerImmediate = false): void {
    this.clearWatchTimer();
    const target = this.getWatchTarget();
    const shouldRun =
      !this.disposed &&
      this.webviewReady &&
      this.panel.visible &&
      this.liveWatchEnabled &&
      Boolean(target);

    if (this.webviewReady && !this.disposed) {
      void this.panel.webview.postMessage({
        type: 'liveWatchState',
        enabled: this.liveWatchEnabled,
        intervalMs: this.liveWatchIntervalMs,
        active: shouldRun,
        target: target ?? null,
      });
    }

    if (!shouldRun) return;

    if (triggerImmediate) {
      void this.runWatchTick();
    } else {
      this.scheduleNextWatchTick();
    }
  }

  private scheduleNextWatchTick(): void {
    this.clearWatchTimer();
    if (
      this.disposed ||
      !this.webviewReady ||
      !this.panel.visible ||
      !this.liveWatchEnabled ||
      !this.getWatchTarget()
    ) {
      return;
    }
    const delay = this.lastWatchOnline
      ? this.liveWatchIntervalMs
      : Math.max(this.liveWatchIntervalMs, 5000);
    this.watchTimer = setTimeout(() => {
      this.watchTimer = undefined;
      void this.runWatchTick();
    }, delay);
  }

  private async runWatchTick(): Promise<void> {
    if (
      this.disposed ||
      this.watchInFlight ||
      !this.webviewReady ||
      !this.panel.visible ||
      !this.liveWatchEnabled
    ) {
      return;
    }
    const target = this.getWatchTarget();
    if (!target) return;

    this.watchInFlight = true;
    try {
      if (target === 'jvm-overview') {
        await this.pushJvmSnapshot('pulse', { includeHeapRegions: false, includeRuntimeStats: false });
      } else if (target === 'jvm-memory') {
        await this.pushJvmSnapshot('pulse', { includeHeapRegions: true, includeRuntimeStats: false });
      } else if (target === 'jvm-runtime') {
        await this.pushJvmSnapshot('pulse', { includeHeapRegions: false, includeRuntimeStats: true });
      } else if (target === 'health') {
        await this.pushLiveSnapshot(true);
      } else if (target === 'memory') {
        await this.pushMemoryPulse(true);
      } else if (target === 'threads') {
        await this.pushThreadRadar(true);
      }
    } catch (err) {
      logger.debug('workbenchPanel', 'Live watch tick failed', err);
    } finally {
      this.watchInFlight = false;
      this.scheduleNextWatchTick();
    }
  }

  private async pushJvmSnapshot(
    mode: 'full' | 'pulse' = 'full',
    opts?: { includeHeapRegions?: boolean; includeRuntimeStats?: boolean }
  ): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const identity = rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity();
    const snapshot = await fetchLiveJvmSnapshot(
      this.index.getActuatorBaseUrl(),
      this.index.getActuatorAuthHeader(),
      identity,
      this.selectedJvmPid ?? rt?.getPreferredPid(),
      mode === 'pulse'
        ? {
            mode: 'pulse',
            previousSnapshot: this.lastJvmSnapshot,
            includeHeapRegions: opts?.includeHeapRegions,
            includeRuntimeStats: opts?.includeRuntimeStats,
          }
        : undefined
    );
    this.lastJvmSnapshot = snapshot;
    this.lastWatchOnline = snapshot.online;
    if (!this.disposed) {
      void this.panel.webview.postMessage({ type: 'jvmSnapshot', snapshot, isWatch: mode === 'pulse' });
    }
  }

  public async refreshStartupBreakdown(): Promise<void> {
    const actuatorUrl = this.index.getActuatorBaseUrl();
    const rt = SpringWorkbenchPanel.runtimeManager;
    if (rt) {
      const portCheck = await rt.verifyTargetBelongsToWorkspace(actuatorUrl);
      if (!portCheck.ok) {
        void this.panel.webview.postMessage({
          type: 'startupBreakdown',
          report: {
            online: false,
            totalDurationMs: 0,
            eventCount: 0,
            slowestBeans: [],
            slowestAll: [],
            error: portCheck.reason,
          },
        });
        return;
      }
    }
    const report = await fetchActuatorStartupBreakdown(
      actuatorUrl,
      this.index.getActuatorAuthHeader()
    );
    void this.panel.webview.postMessage({ type: 'startupBreakdown', report });
  }

  private async runThreadSnapshotDiff(delayMs: number): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const actuatorUrl = this.index.getActuatorBaseUrl();
    if (rt) {
      const portCheck = await rt.verifyTargetBelongsToWorkspace(actuatorUrl);
      if (!portCheck.ok) {
        void this.panel.webview.postMessage({
          type: 'threadDiffResult',
          error: portCheck.reason || 'Actuator port belongs to a process outside this workspace.',
        });
        return;
      }
    }
    const auth = this.index.getActuatorAuthHeader();
    const appPkgs = this.getAppPackagePrefixes();
    const toDiffable = (radar: LiveThreadRadar): DiffableThread[] =>
      radar.pools.flatMap((pool) =>
        pool.threads.map((t) => ({
          id: t.id,
          name: t.name,
          state: t.state,
          lockName: t.lockName,
          lockOwnerName: t.lockOwnerName,
          topFrame: t.topFrame,
          stackPreview: t.stackLines,
        }))
      );

    const snapA = await fetchLiveThreadRadar(actuatorUrl, auth, appPkgs);
    if (!snapA.online) {
      void this.panel.webview.postMessage({
        type: 'threadDiffResult',
        error: snapA.error || 'Actuator /threaddump is offline — start the Spring Boot app first.',
      });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const snapB = await fetchLiveThreadRadar(actuatorUrl, auth, appPkgs);
    if (!snapB.online) {
      void this.panel.webview.postMessage({
        type: 'threadDiffResult',
        error: snapB.error || 'Lost connection to Actuator /threaddump on snapshot B.',
      });
      return;
    }

    const diff = diffThreadDumpSnapshots(
      { capturedAt: snapA.fetchedAt, threads: toDiffable(snapA) },
      { capturedAt: snapB.fetchedAt, threads: toDiffable(snapB) },
      Math.max(1, Math.round(delayMs / 1000))
    );
    void this.panel.webview.postMessage({ type: 'threadDiffResult', diff });
  }

  private async pushLiveSnapshot(isWatch = false): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const actuatorUrl = this.index.getActuatorBaseUrl();
    if (rt) {
      const portCheck = await rt.verifyTargetBelongsToWorkspace(actuatorUrl);
      if (!portCheck.ok) {
        this.lastWatchOnline = false;
        this.index.setLiveRuntimeBeans(undefined);
        void this.panel.webview.postMessage({
          type: 'liveSnapshot',
          isWatch,
          snap: {
            online: false,
            baseUrl: actuatorUrl,
            fetchedAt: new Date().toLocaleTimeString(),
            error: portCheck.reason,
            availableEndpoints: [],
          },
        });
        return;
      }
    }
    const snap = await fetchActuatorSnapshot(
      actuatorUrl,
      this.index.getActuatorAuthHeader(),
      {
        includeExtended: this.index.getFeatureFlags().extendedActuator !== 'off',
        includeResilience4j: this.index.isFeatureActive('resilience4j'),
      }
    );
    if (snap.online && rt) {
      const actCheck = await rt.verifyTargetBelongsToWorkspace(actuatorUrl, snap);
      if (!actCheck.ok) {
        this.lastWatchOnline = false;
        this.index.setLiveRuntimeBeans(undefined);
        void this.panel.webview.postMessage({
          type: 'liveSnapshot',
          isWatch,
          snap: {
            online: false,
            baseUrl: actuatorUrl,
            fetchedAt: snap.fetchedAt,
            error: actCheck.reason,
            availableEndpoints: [],
          },
        });
        return;
      }
    }
    this.lastWatchOnline = snap.online;
    if (snap.online && snap.beans) {
      this.index.setLiveRuntimeBeans(snap.beans);
    }
    void this.panel.webview.postMessage({ type: 'liveSnapshot', snap, isWatch });
  }

  private async pushMemoryPulse(isWatch = false): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const actuatorUrl = this.index.getActuatorBaseUrl();
    if (rt) {
      const portCheck = await rt.verifyTargetBelongsToWorkspace(actuatorUrl);
      if (!portCheck.ok) {
        this.lastWatchOnline = false;
        void this.panel.webview.postMessage({
          type: 'memoryPulse',
          isWatch,
          pulse: {
            online: false,
            fetchedAt: new Date().toLocaleTimeString(),
            heapUsedMb: 0,
            heapMaxMb: 0,
            heapCommittedMb: 0,
            heapPct: 0,
            nonHeapUsedMb: 0,
            error: portCheck.reason,
          },
        });
        return;
      }
    }
    const pulse = await fetchLiveMemoryPulse(
      actuatorUrl,
      this.index.getActuatorAuthHeader()
    );
    this.lastWatchOnline = pulse.online;
    void this.panel.webview.postMessage({ type: 'memoryPulse', pulse, isWatch });
  }

  private async pushClassHistogram(): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const identity = rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity();
    try {
      const report = await captureClassHistogram(
        this.getAppHints(),
        this.selectedJvmPid ?? rt?.getPreferredPid(),
        identity
      );
      void this.panel.webview.postMessage({ type: 'classHistogram', report });
    } catch (err) {
      void this.panel.webview.postMessage({
        type: 'classHistogram',
        report: {
          ok: false,
          capturedAt: new Date().toLocaleTimeString(),
          entries: [],
          error: `GC.class_histogram failed (${err instanceof Error ? err.message : String(err)}).`,
        },
      });
    }
  }

  private async pushThreadRadar(isWatch = false): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const actuatorUrl = this.index.getActuatorBaseUrl();
    if (rt) {
      const portCheck = await rt.verifyTargetBelongsToWorkspace(actuatorUrl);
      if (!portCheck.ok) {
        this.lastWatchOnline = false;
        const offlineRadar: LiveThreadRadar = {
          online: false,
          fetchedAt: new Date().toLocaleTimeString(),
          error: portCheck.reason,
          totalThreads: 0,
          stateTotals: {},
          pools: [],
          contention: [],
          deadlocks: [],
          metrics: {},
        };
        if (this.webviewReady) void this.panel.webview.postMessage({ type: 'threadRadar', radar: offlineRadar, isWatch });
        else this.pendingThreadRadar = offlineRadar;
        return;
      }
    }
    const radar = await fetchLiveThreadRadar(
      actuatorUrl,
      this.index.getActuatorAuthHeader(),
      this.getAppPackagePrefixes()
    );
    this.lastWatchOnline = radar.online;
    if (this.webviewReady) {
      void this.panel.webview.postMessage({ type: 'threadRadar', radar, isWatch });
    } else {
      this.pendingThreadRadar = radar;
    }
  }

  public async captureThreadDump(showToast = true): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const actuatorUrl = this.index.getActuatorBaseUrl();
    const portCheck = rt ? await rt.verifyTargetBelongsToWorkspace(actuatorUrl) : { ok: true };
    const radar = await captureThreadDumpToTempFile({
      actuatorBaseUrl: portCheck.ok ? actuatorUrl : 'http://127.0.0.1:0/disabled-foreign-port',
      authHeader: this.index.getActuatorAuthHeader(),
      appHints: this.getAppHints(),
      appPackages: this.getAppPackagePrefixes(),
      appName: this.getAppHints()[0],
      preferredPid: this.selectedJvmPid ?? rt?.getPreferredPid(),
      workspaceIdentity: rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity(),
    });
    if (this.webviewReady) {
      void this.panel.webview.postMessage({ type: 'threadRadar', radar });
    } else {
      this.pendingThreadRadar = radar;
    }
    if (!showToast) return;
    if (!radar.online) {
      vscode.window.showWarningMessage(radar.error || 'Could not capture thread dump.');
      return;
    }
    if (radar.dumpFilePath) {
      const fileName = path.basename(radar.dumpFilePath);
      const action = await vscode.window.showInformationMessage(
        `Captured ${radar.totalThreads} threads to temp file ${fileName}.`,
        'Open Temp File'
      );
      if (action === 'Open Temp File') {
        await this.openTempDumpInEditor(radar.dumpFilePath);
      }
    }
  }

  private async openTempDumpInEditor(filePath: string): Promise<void> {
    if (!fs.existsSync(filePath)) {
      vscode.window.showWarningMessage(`Thread dump temp file not found: ${filePath}`);
      return;
    }
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
  }

  private async pickAndVisualizeDumpFile(): Promise<void> {
    const dumpsDir = path.join(os.tmpdir(), 'spring-ultimate-dumps');
    const defaultUri = fs.existsSync(dumpsDir)
      ? vscode.Uri.file(dumpsDir)
      : vscode.workspace.workspaceFolders?.[0]?.uri;
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri,
      openLabel: 'Visualize Thread Dump',
      filters: {
        'Thread Dumps': ['json', 'txt', 'tdump', 'log'],
        'All Files': ['*'],
      },
    });
    if (!picked || picked.length === 0) return;
    const radar = parseThreadDumpFile(picked[0].fsPath, this.getAppPackagePrefixes());
    if (this.webviewReady) {
      void this.panel.webview.postMessage({ type: 'threadRadar', radar });
    } else {
      this.pendingThreadRadar = radar;
    }
  }

  private async pushJcmdVirtualThreadDump(): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const identity = rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity();
    try {
      const dump = await captureJcmdVirtualThreadDump(
        this.getAppHints(),
        this.getAppPackagePrefixes(),
        this.selectedJvmPid ?? rt?.getPreferredPid(),
        identity
      );
      void this.panel.webview.postMessage({ type: 'jcmdVtDump', dump });
    } catch (err) {
      void this.panel.webview.postMessage({
        type: 'jcmdVtDump',
        dump: {
          ok: false,
          capturedAt: new Date().toLocaleTimeString(),
          containers: [],
          error: `jcmd virtual thread dump failed (${err instanceof Error ? err.message : String(err)}).`,
        },
      });
    }
  }

  private async pushJfrPinningTrace(durationSec: number): Promise<void> {
    const rt = SpringWorkbenchPanel.runtimeManager;
    const identity = rt ? rt.getWorkspaceIdentity() : this.buildFallbackWorkspaceIdentity();
    try {
      const report = await captureJfrPinningTrace(
        this.getAppHints(),
        durationSec,
        this.getAppPackagePrefixes(),
        this.selectedJvmPid ?? rt?.getPreferredPid(),
        identity
      );
      void this.panel.webview.postMessage({ type: 'jfrPinningReport', report });
    } catch (err) {
      void this.panel.webview.postMessage({
        type: 'jfrPinningReport',
        report: {
          ok: false,
          capturedAt: new Date().toLocaleTimeString(),
          durationSec,
          pinnedCount: 0,
          monitorContentionCount: 0,
          events: [],
          error: `JFR pinning trace failed (${err instanceof Error ? err.message : String(err)}).`,
        },
      });
    }
  }

  private async jumpToStackFrame(frame: string): Promise<void> {
    const m = frame.match(/^([\w.$]+)\.\w+:(\d+)$/);
    if (!m) return;
    const fqn = m[1].split('$')[0];
    const simpleName = fqn.split('.').pop() || fqn;
    const line = Math.max(0, Number(m[2]) - 1);
    const bean = this.index.getBeans().find((b) => b.fqn === fqn || b.typeName === simpleName);
    if (bean) {
      await vscode.commands.executeCommand('springUltimate.jumpToLocation', bean.uri.toString(), line, 0);
      return;
    }
    const files = await vscode.workspace.findFiles(`**/${simpleName}.{java,kt}`, '**/target/**', 3);
    if (files[0]) {
      await vscode.commands.executeCommand('springUltimate.jumpToLocation', files[0].toString(), line, 0);
    }
  }

  // ==================== HTTP / BURST / SSE HELPERS ====================
  private async handleRunBurst(msg: Record<string, unknown>): Promise<void> {
    const method = String(msg.method || 'GET');
    const r = this.resolveInputs(
      String(msg.url || ''),
      (msg.headers as RequestHeader[]) || [],
      String(msg.body || '')
    );
    const hostCheck = await confirmTargetUrlIfRemote(r.url, `run ${method} burst test`);
    if (!hostCheck.allowed) {
      if (hostCheck.error) {
        void vscode.window.showWarningMessage(`Blocked burst test: ${hostCheck.error}`);
      }
      return;
    }
    const total = Math.max(1, Math.min(500, Math.floor(Number(msg.totalRequests || 20))));
    const concurrency = Math.max(1, Math.min(50, Math.floor(Number(msg.concurrency || 5))));
    const delayMs = Math.max(0, Math.min(5000, Math.floor(Number(msg.delayMs || 0))));
    const correlateActuator = Boolean(msg.correlateActuator) && this.index.isFeatureActive('resilience4j');
    const captureThreads = Boolean(msg.captureThreads);

    const actuatorBase = this.index.getActuatorBaseUrl();
    const actuatorAuth = this.index.getActuatorAuthHeader();
    const appPackages = this.getAppPackagePrefixes();
    const timeline: Array<{ phase: string; elapsedMs: number; snapshot: Record<string, string> }> = [];
    const summarizeThreadSnap = (phase: string, elapsedMs: number, radar: LiveThreadRadar) => ({
      phase,
      elapsedMs,
      totalThreads: radar.totalThreads,
      runnable: radar.stateTotals.RUNNABLE || 0,
      waiting: radar.stateTotals.WAITING || 0,
      timedWaiting: radar.stateTotals.TIMED_WAITING || 0,
      blocked: radar.stateTotals.BLOCKED || 0,
      contention: radar.contention.slice(0, 5),
      deadlockCount: radar.deadlocks.length,
      metrics: radar.metrics,
    });
    const threadSnapshots: Array<ReturnType<typeof summarizeThreadSnap>> = [];
    const wallStart = performance.now();

    if (correlateActuator) {
      const before = await fetchResilienceBrief(actuatorBase, actuatorAuth);
      if (Object.keys(before).length > 0) timeline.push({ phase: 'before', elapsedMs: 0, snapshot: before });
    }
    if (captureThreads) {
      const beforeT = await fetchLiveThreadRadar(actuatorBase, actuatorAuth, appPackages);
      if (beforeT.online) threadSnapshots.push(summarizeThreadSnap('before', 0, beforeT));
    }

    let pollTimer: NodeJS.Timeout | undefined;
    if (correlateActuator) {
      pollTimer = setInterval(async () => {
        const mid = await fetchResilienceBrief(actuatorBase, actuatorAuth);
        if (Object.keys(mid).length > 0) {
          timeline.push({ phase: 'during', elapsedMs: Math.round(performance.now() - wallStart), snapshot: mid });
        }
      }, 450);
    }

    let midThreadTimer: NodeJS.Timeout | undefined;
    let midThreadPromise: Promise<void> | undefined;
    if (captureThreads) {
      midThreadTimer = setTimeout(() => {
        midThreadPromise = fetchLiveThreadRadar(actuatorBase, actuatorAuth, appPackages).then((midT) => {
          if (midT.online) {
            threadSnapshots.push(summarizeThreadSnap('mid-burst', Math.round(performance.now() - wallStart), midT));
          }
        });
      }, 180);
    }

    const results: Array<{
      index: number;
      status: number;
      ok: boolean;
      durationMs: number;
      error?: string;
      snippet?: string;
    }> = [];

    let nextIdx = 0;
    const worker = async () => {
      while (true) {
        const current = nextIdx++;
        if (current >= total) break;
        const res = await this.executeHttp(method, r.url, r.headers, r.body);
        results.push({
          index: current + 1,
          status: res.status,
          ok: res.ok,
          durationMs: res.durationMs,
          error: res.error,
          snippet: res.body.slice(0, 140),
        });
        if (delayMs > 0 && current + concurrency < total) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
    if (pollTimer) clearInterval(pollTimer);
    if (midThreadTimer) clearTimeout(midThreadTimer);
    if (midThreadPromise) await midThreadPromise;
    const wallMs = Math.max(1, Math.round(performance.now() - wallStart));

    if (correlateActuator) {
      const after = await fetchResilienceBrief(actuatorBase, actuatorAuth);
      if (Object.keys(after).length > 0) timeline.push({ phase: 'after', elapsedMs: wallMs, snapshot: after });
    }
    if (captureThreads) {
      const afterT = await fetchLiveThreadRadar(actuatorBase, actuatorAuth, appPackages);
      if (afterT.online) threadSnapshots.push(summarizeThreadSnap('after', wallMs, afterT));
    }

    results.sort((a, b) => a.index - b.index);
    const durations = results.map((x) => x.durationMs).sort((a, b) => a - b);
    const sum = durations.reduce((acc, v) => acc + v, 0);
    const statusCounts: Record<string, number> = {};
    let okCount = 0;
    for (const item of results) {
      if (item.ok) okCount++;
      const bucket = item.error ? 'ERR' : String(item.status);
      statusCounts[bucket] = (statusCounts[bucket] ?? 0) + 1;
    }

    void this.panel.webview.postMessage({
      type: 'burstResult',
      summary: {
        method,
        url: r.url,
        total,
        concurrency,
        okCount,
        failCount: total - okCount,
        wallMs,
        rps: Number(((total / wallMs) * 1000).toFixed(1)),
        minMs: durations[0] ?? 0,
        avgMs: durations.length ? Math.round(sum / durations.length) : 0,
        p50Ms: percentile(durations, 50),
        p95Ms: percentile(durations, 95),
        p99Ms: percentile(durations, 99),
        maxMs: durations[durations.length - 1] ?? 0,
        statusCounts,
        samples: results.slice(0, 100),
        timeline,
        threadSnapshots,
      },
    });
  }

  private stopSseStream(): void {
    if (this.sseAbort) {
      this.sseAbort.abort();
      this.sseAbort = undefined;
      void this.panel.webview.postMessage({ type: 'sseStatus', connected: false, message: 'Disconnected' });
    }
  }

  private async runSseStream(url: string, headersList: RequestHeader[]): Promise<void> {
    const controller = new AbortController();
    this.sseAbort = controller;
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    for (const h of headersList) {
      if (h.key.trim()) headers[h.key.trim()] = h.value;
    }

    try {
      void this.panel.webview.postMessage({ type: 'sseStatus', connected: true, message: `Connecting to ${url}...` });
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok || !res.body) {
        void this.panel.webview.postMessage({
          type: 'sseStatus',
          connected: false,
          message: `Stream failed: HTTP ${res.status} ${res.statusText}`,
        });
        return;
      }

      void this.panel.webview.postMessage({
        type: 'sseStatus',
        connected: true,
        message: `Connected (${res.status}) — streaming events`,
      });

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const rawBlock = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of rawBlock.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            void this.panel.webview.postMessage({
              type: 'sseEvent',
              event: { time: new Date().toLocaleTimeString(), eventName, data: dataLines.join('\n') },
            });
          }
        }
      }

      void this.panel.webview.postMessage({ type: 'sseStatus', connected: false, message: 'Stream closed by server' });
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : String(err);
        void this.panel.webview.postMessage({ type: 'sseStatus', connected: false, message: `Error: ${message}` });
      }
    } finally {
      if (this.sseAbort === controller) this.sseAbort = undefined;
    }
  }

  private async executeHttp(
    method: string,
    url: string,
    headersList: RequestHeader[],
    body: string
  ) {
    const start = performance.now();
    const headers: Record<string, string> = {};
    for (const h of headersList) {
      if (h.key.trim()) headers[h.key.trim()] = h.value;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000);
      const init: RequestInit = { method, headers, signal: controller.signal };
      if (!['GET', 'HEAD'].includes(method.toUpperCase()) && body.length > 0) {
        init.body = body;
      }

      const response = await fetch(url, init);
      clearTimeout(timeout);
      const text = await response.text();
      const durationMs = Math.round(performance.now() - start);
      const respHeaders: Record<string, string> = {};
      response.headers.forEach((v, k) => { respHeaders[k] = v; });

      let formattedBody = text;
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
        try { formattedBody = JSON.stringify(JSON.parse(text), null, 2); } catch { /* raw */ }
      }

      return {
        ok: response.ok,
        status: response.status,
        statusText: response.statusText,
        durationMs,
        sizeBytes: Buffer.byteLength(text, 'utf8'),
        headers: respHeaders,
        body: formattedBody,
      };
    } catch (err) {
      const durationMs = Math.round(performance.now() - start);
      return {
        ok: false,
        status: 0,
        statusText: 'Connection Error',
        durationMs,
        sizeBytes: 0,
        headers: {} as Record<string, string>,
        body: '',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // ==================== LOG EXPLORER HELPERS ====================
  private hydrateLogsFromRuntime(): void {
    const rt = SpringWorkbenchPanel.runtimeManager;
    if (!rt) return;
    void this.panel.webview.postMessage({
      type: 'logHydrate',
      entries: rt.getBufferedLogs(),
      session: rt.getSession(),
    });
  }

  private async jumpToJavaSource(fileName?: string, className?: string, line = 1): Promise<void> {
    const simpleName = fileName?.replace(/\.java$/i, '') || className?.split('.').pop()?.split('$')[0];
    if (!simpleName) return;

    const bean = this.index.getBeans().find((b) => b.typeName === simpleName || b.fqn === className);
    if (bean) {
      await vscode.commands.executeCommand('springUltimate.jumpToLocation', bean.uri, Math.max(0, line - 1), 0);
      return;
    }

    const found = await vscode.workspace.findFiles(`**/${simpleName}.java`, '**/node_modules/**', 3);
    if (found.length > 0) {
      await vscode.commands.executeCommand('springUltimate.jumpToLocation', found[0], Math.max(0, line - 1), 0);
    } else {
      vscode.window.showInformationMessage(`Could not locate ${simpleName}.java in workspace.`);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearWatchTimer();
    this.stopSseStream();
    if (this.host.kind === 'panel') {
      if (SpringWorkbenchPanel.viewInstance === this) {
        SpringWorkbenchPanel.viewInstance = undefined;
      }
    } else if (SpringWorkbenchPanel.editorInstance === this) {
      SpringWorkbenchPanel.editorInstance = undefined;
    }
    this.disposables.forEach((d) => d.dispose());
  }
}
