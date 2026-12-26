import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { SpringRuntimeSessionManager } from '../runtime/springRuntimeManager';
import { fetchLiveJvmSnapshot, LiveJvmSnapshot } from '../actuator/jvmInspector';
import { WorkspaceJvmIdentity } from '../runtime/workspaceJvmMatcher';
import { TreeExpandState } from './treeExpandHelper';

export class JavaExplorerNode extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly childrenFn?: () => JavaExplorerNode[]
  ) {
    super(label, collapsibleState);
  }
}

function formatKbShort(kb: number | undefined): string {
  if (kb === undefined) return '—';
  if (kb >= 1024 * 1024) return `${(kb / (1024 * 1024)).toFixed(2)} GB`;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${kb} KB`;
}

function formatUptimeShort(sec: number | undefined): string {
  if (sec === undefined) return '—';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${r}s`;
  return `${r}s`;
}

export class JavaExplorerTreeProvider implements vscode.TreeDataProvider<JavaExplorerNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<JavaExplorerNode | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];
  private lastSnapshot: LiveJvmSnapshot | undefined;
  private fetching = false;
  private autoRefreshEnabled: boolean;
  private visible = false;
  private autoRefreshTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  private readonly expandState = new TreeExpandState('springUltimate.javaExplorer.allExpanded', false);

  constructor(
    private readonly index: SpringIndex,
    private readonly runtime?: SpringRuntimeSessionManager
  ) {
    this.autoRefreshEnabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('liveWatchEnabled', true);
    this.syncWatchContext();

    this.disposables.push(
      index.onDidChange(() => {
        if (!this.lastSnapshot?.online) {
          this._onDidChangeTreeData.fire();
        }
      }),
      index.onDidChangeEndpointConfig(() => {
        void this.refreshLive('full');
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('springUltimate.liveWatchEnabled') ||
          e.affectsConfiguration('springUltimate.autoRefreshIntervalMs')
        ) {
          this.autoRefreshEnabled = vscode.workspace
            .getConfiguration('springUltimate')
            .get<boolean>('liveWatchEnabled', true);
          this.syncWatchContext();
          this.syncWatchTimer(false);
          this._onDidChangeTreeData.fire();
        }
      })
    );
    if (runtime) {
      this.disposables.push(
        runtime.onDidAppBecomeReady(() => {
          void this.refreshLive('full');
        }),
        runtime.onDidSessionChange((sess) => {
          if (sess.status === 'running' || sess.status === 'stopped') {
            void this.refreshLive('full');
          }
        })
      );
    }
  }

  private syncWatchContext(): void {
    void vscode.commands.executeCommand(
      'setContext',
      'springUltimate.javaExplorer.watching',
      this.autoRefreshEnabled
    );
  }

  private clearWatchTimer(): void {
    if (this.autoRefreshTimer) {
      clearTimeout(this.autoRefreshTimer);
      this.autoRefreshTimer = undefined;
    }
  }

  private getWatchDelayMs(): number {
    const configured = Math.max(
      1000,
      vscode.workspace
        .getConfiguration('springUltimate')
        .get<number>('autoRefreshIntervalMs', 3000)
    );
    return this.lastSnapshot?.online ? configured : Math.max(configured, 5000);
  }

  private syncWatchTimer(triggerImmediate: boolean): void {
    this.clearWatchTimer();
    if (this.disposed || !this.visible || !this.autoRefreshEnabled) return;
    if (triggerImmediate) {
      void this.runWatchTick();
      return;
    }
    this.autoRefreshTimer = setTimeout(() => {
      this.autoRefreshTimer = undefined;
      void this.runWatchTick();
    }, this.getWatchDelayMs());
  }

  private async runWatchTick(): Promise<void> {
    if (this.disposed || !this.visible || !this.autoRefreshEnabled) return;
    await this.refreshLive(this.lastSnapshot?.online ? 'pulse' : 'full');
    this.syncWatchTimer(false);
  }

  public isAutoRefreshEnabled(): boolean {
    return this.autoRefreshEnabled;
  }

  public toggleAutoRefresh(): boolean {
    this.autoRefreshEnabled = !this.autoRefreshEnabled;
    this.syncWatchContext();
    this.syncWatchTimer(this.autoRefreshEnabled);
    this._onDidChangeTreeData.fire();
    return this.autoRefreshEnabled;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncWatchTimer(visible && this.autoRefreshEnabled);
  }

  public dispose(): void {
    this.disposed = true;
    this.clearWatchTimer();
    this.disposables.forEach((d) => d.dispose());
    this._onDidChangeTreeData.dispose();
  }

  public refresh(): void {
    void this.refreshLive('full');
  }

  private buildWorkspaceIdentity(): WorkspaceJvmIdentity {
    if (this.runtime) return this.runtime.getWorkspaceIdentity();
    const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const apps = this.index.getSpringBootApps();
    const appName = this.index.resolveProperty('spring.application.name');
    const pkgs = new Set<string>();
    for (const b of this.index.getBeans()) {
      if (b.packageName) {
        pkgs.add(b.packageName.split('.').slice(0, 2).join('.'));
      }
    }
    return {
      workspaceRoots,
      actuatorUrl: this.index.getActuatorBaseUrl(),
      appFqns: apps.map((a) => a.fqn).filter(Boolean),
      appClassNames: apps.map((a) => a.className).filter(Boolean),
      appNames: appName ? [appName] : [],
      appPackages: [...pkgs],
    };
  }

  public async refreshLive(mode: 'full' | 'pulse' = 'full'): Promise<void> {
    if (this.fetching) return;
    this.fetching = true;
    try {
      this.lastSnapshot = await fetchLiveJvmSnapshot(
        this.index.getActuatorBaseUrl(),
        this.index.getActuatorAuthHeader(),
        this.buildWorkspaceIdentity(),
        this.runtime?.getPreferredPid(),
        mode === 'pulse'
          ? {
              mode: 'pulse',
              previousSnapshot: this.lastSnapshot,
              includeHeapRegions: true,
              includeRuntimeStats: false,
            }
          : undefined
      );
    } finally {
      this.fetching = false;
      this._onDidChangeTreeData.fire();
    }
  }

  public expandAll(): void {
    this.expandState.expandAll();
    this._onDidChangeTreeData.fire();
  }

  public collapseAll(): void {
    this.expandState.collapseAll();
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: JavaExplorerNode): vscode.TreeItem {
    return this.expandState.apply(element);
  }

  public async getChildren(element?: JavaExplorerNode): Promise<JavaExplorerNode[]> {
    if (element?.childrenFn) {
      return element.childrenFn();
    }

    if (!this.lastSnapshot && !this.fetching) {
      await this.refreshLive();
    }

    const snap = this.lastSnapshot;
    const nodes: JavaExplorerNode[] = [];

    if (!snap || !snap.online) {
      const statusNode = new JavaExplorerNode(
        'JVM Offline — Open JVM Inspector',
        vscode.TreeItemCollapsibleState.None
      );
      statusNode.description = 'No running workspace JVM';
      statusNode.iconPath = new vscode.ThemeIcon('vm-outline', new vscode.ThemeColor('charts.orange'));
      statusNode.command = {
        command: 'springUltimate.openJavaPanel',
        title: 'Open JVM Inspector Panel',
        arguments: ['overview'],
      };
      nodes.push(statusNode);

      const startNode = new JavaExplorerNode('Start Spring Boot App', vscode.TreeItemCollapsibleState.None);
      startNode.iconPath = new vscode.ThemeIcon('play', new vscode.ThemeColor('charts.green'));
      startNode.command = {
        command: 'springUltimate.runSpringApp',
        title: 'Start Spring Boot App',
      };
      nodes.push(startNode);
      return nodes;
    }

    // 1. Live JVM Overview root button
    const openPanel = new JavaExplorerNode(
      `JVM PID ${snap.pid ?? 'Live'} • JDK ${snap.jdkVersion ?? '?'}`,
      vscode.TreeItemCollapsibleState.None
    );
    openPanel.description = `${this.autoRefreshEnabled ? '● LIVE • ' : ''}${snap.gcAlgorithm ?? 'GC'} • up ${formatUptimeShort(snap.uptimeSec)} • ${snap.fetchedAt}`;
    openPanel.tooltip = [snap.vmName, snap.vmVendor, snap.javaCommand].filter(Boolean).join('\n');
    openPanel.iconPath = new vscode.ThemeIcon('vm-running', new vscode.ThemeColor('charts.green'));
    openPanel.command = {
      command: 'springUltimate.openJavaPanel',
      title: 'Open JVM Inspector Panel',
      arguments: ['overview'],
    };
    nodes.push(openPanel);

    // 2. Heap, GC & Memory
    const mp = snap.memoryPulse;
    const heapDesc = mp
      ? `${mp.heapUsedMb}/${mp.heapMaxMb} MB (${mp.heapPct}%)`
      : snap.maxHeapFlagMb
        ? `-Xmx ${snap.maxHeapFlagMb} MB`
        : `${snap.heapRegions.length} regions`;
    const memNode = new JavaExplorerNode(
      'Heap, GC & Native Memory',
      snap.heapRegions.length > 0 || mp ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
      () => {
        const items: JavaExplorerNode[] = [];
        if (mp) {
          const hItem = new JavaExplorerNode(`Heap: ${mp.heapUsedMb} / ${mp.heapMaxMb} MB (${mp.heapPct}%)`, vscode.TreeItemCollapsibleState.None);
          hItem.description = `committed ${mp.heapCommittedMb} MB`;
          hItem.iconPath = new vscode.ThemeIcon('database', new vscode.ThemeColor(mp.heapPct >= 85 ? 'charts.red' : 'charts.green'));
          hItem.command = { command: 'springUltimate.openJavaPanel', title: 'Open Heap & GC', arguments: ['memory'] };
          items.push(hItem);

          if (mp.gcPauseCount !== undefined) {
            const gcItem = new JavaExplorerNode(`GC Pauses: ${mp.gcPauseCount}`, vscode.TreeItemCollapsibleState.None);
            gcItem.description = `max ${mp.gcPauseMaxMs ?? 0}ms • total ${mp.gcPauseTotalSec ?? 0}s`;
            gcItem.iconPath = new vscode.ThemeIcon('pulse');
            gcItem.command = { command: 'springUltimate.openJavaPanel', title: 'Open Heap & GC', arguments: ['memory'] };
            items.push(gcItem);
          }
        }
        for (const r of snap.heapRegions) {
          const rn = new JavaExplorerNode(r.name, vscode.TreeItemCollapsibleState.None);
          rn.description = `used ${formatKbShort(r.usedKb)}${r.committedKb ? ` / ${formatKbShort(r.committedKb)}` : ''}`;
          rn.iconPath = new vscode.ThemeIcon('layers');
          rn.command = { command: 'springUltimate.openJavaPanel', title: 'Open Heap & GC', arguments: ['memory'] };
          items.push(rn);
        }
        return items;
      }
    );
    memNode.id = 'jvm:mem';
    memNode.description = heapDesc;
    memNode.iconPath = new vscode.ThemeIcon('graph', new vscode.ThemeColor('charts.purple'));
    nodes.push(memNode);

    // 3. Threads & CPU
    const threadNode = new JavaExplorerNode(
      'Threads & CPU',
      vscode.TreeItemCollapsibleState.None
    );
    const tParts: string[] = [];
    if (snap.liveThreadCount !== undefined) tParts.push(`${snap.liveThreadCount} live`);
    if (mp?.processCpuPct !== undefined) tParts.push(`CPU ${mp.processCpuPct}%`);
    threadNode.description = tParts.join(' • ') || 'Inspect live threads';
    threadNode.iconPath = new vscode.ThemeIcon('flame', new vscode.ThemeColor('charts.orange'));
    threadNode.command = {
      command: 'springUltimate.openConcurrencyVisualizer',
      title: 'Open Live Thread Radar',
    };
    nodes.push(threadNode);

    // 4. Flags & System Properties
    const flagsNode = new JavaExplorerNode(
      `Flags & System Props (${snap.flags.length})`,
      snap.flags.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      () =>
        snap.flags
          .filter((f) => f.category === 'gc' || f.category === 'memory' || f.category === 'threads')
          .slice(0, 15)
          .map((f) => {
            const fn = new JavaExplorerNode(f.name, vscode.TreeItemCollapsibleState.None);
            fn.description = f.value || f.category;
            fn.iconPath = new vscode.ThemeIcon('settings-gear');
            fn.command = { command: 'springUltimate.openJavaPanel', title: 'Open JVM Flags', arguments: ['flags'] };
            return fn;
          })
    );
    flagsNode.id = 'jvm:flags';
    flagsNode.description = `${snap.systemProperties.length} sys props`;
    flagsNode.iconPath = new vscode.ThemeIcon('sliders', new vscode.ThemeColor('charts.blue'));
    nodes.push(flagsNode);

    // 5. ClassLoaders & JIT CodeCache
    const rtNode = new JavaExplorerNode(
      'ClassLoaders & JIT CodeCache',
      snap.codeCache.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
      () =>
        snap.codeCache.map((p) => {
          const cn = new JavaExplorerNode(p.name, vscode.TreeItemCollapsibleState.None);
          cn.description = `${formatKbShort(p.usedKb)} / ${formatKbShort(p.sizeKb)} (${p.usedPct}%)`;
          cn.iconPath = new vscode.ThemeIcon('zap');
          cn.command = { command: 'springUltimate.openJavaPanel', title: 'Open ClassLoaders & JIT', arguments: ['runtime'] };
          return cn;
        })
    );
    rtNode.id = 'jvm:runtime';
    rtNode.description =
      snap.totalLoadedClasses !== undefined
        ? `${snap.totalLoadedClasses.toLocaleString()} classes`
        : `${snap.classLoaders.length} loaders`;
    rtNode.iconPath = new vscode.ThemeIcon('symbol-class', new vscode.ThemeColor('charts.blue'));
    nodes.push(rtNode);

    // 6. jcmd Console shortcut
    const jcmdNode = new JavaExplorerNode('jcmd Diagnostic Console', vscode.TreeItemCollapsibleState.None);
    jcmdNode.description = 'VM.info, Heap, Metaspace, Threads';
    jcmdNode.iconPath = new vscode.ThemeIcon('terminal');
    jcmdNode.command = {
      command: 'springUltimate.openJavaPanel',
      title: 'Open jcmd Diagnostic Console',
      arguments: ['jcmd'],
    };
    nodes.push(jcmdNode);

    return nodes;
  }
}
