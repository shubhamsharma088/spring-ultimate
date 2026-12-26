import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { writeTempArtifact } from '../utils/tempFileStore';
import { SpringRuntimeSessionManager } from '../runtime/springRuntimeManager';
import { TreeExpandState } from '../navigation/treeExpandHelper';
import {
  ActuatorSnapshot,
  fetchActuatorSnapshot,
  fetchMetricDetail,
  fetchThreadDump,
} from './actuatorClient';

export class ActuatorNode extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly childrenFn?: () => ActuatorNode[] | Promise<ActuatorNode[]>,
    public readonly inspectPayload?: { title: string; data: unknown },
    public readonly loggerName?: string,
    public readonly cacheName?: string
  ) {
    super(label, collapsibleState);
    if (cacheName) {
      this.contextValue = 'actuatorCache';
    } else if (loggerName) {
      this.contextValue = 'actuatorLogger';
    } else if (inspectPayload) {
      this.contextValue = 'actuatorInspectable';
    }
  }
}

export class ActuatorTreeProvider implements vscode.TreeDataProvider<ActuatorNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<ActuatorNode | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private snapshot: ActuatorSnapshot | undefined;
  private foreignAppWarning: string | undefined;
  private autoRefreshEnabled: boolean;
  private visible = false;
  private autoRefreshTimer: NodeJS.Timeout | undefined;
  private isRefreshing = false;
  private disposed = false;
  private lastRuntimeStatus = 'idle';
  private readonly expandState = new TreeExpandState('springUltimate.actuator.allExpanded', true);
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly index: SpringIndex,
    private readonly runtime?: SpringRuntimeSessionManager
  ) {
    this.autoRefreshEnabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('liveWatchEnabled', true);
    this.syncWatchContext();

    // Only re-probe Actuator when base URL / port config actually changes — never on Java edits
    this.disposables.push(
      index.onDidChangeEndpointConfig(() => {
        void this.refresh();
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
          void this.refresh();
          // Follow-up probe in case Actuator finishes binding a moment after Tomcat log line
          setTimeout(() => void this.refresh(), 1200);
        }),
        runtime.onDidSessionChange((sess) => {
          if (sess.status !== this.lastRuntimeStatus) {
            const prev = this.lastRuntimeStatus;
            this.lastRuntimeStatus = sess.status;
            if (sess.status === 'stopped' && (prev === 'running' || prev === 'starting')) {
              setTimeout(() => void this.refresh(), 600);
            }
          }
        })
      );
    }
  }

  private syncWatchContext(): void {
    void vscode.commands.executeCommand(
      'setContext',
      'springUltimate.actuator.watching',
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
    const interval = Math.max(
      1000,
      vscode.workspace
        .getConfiguration('springUltimate')
        .get<number>('autoRefreshIntervalMs', 3000)
    );
    return this.snapshot?.online ? interval : Math.max(interval, 5000);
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
    await this.refresh();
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

  public async refresh(): Promise<void> {
    if (this.isRefreshing) return;
    this.isRefreshing = true;
    try {
      const actuatorUrl = this.index.getActuatorBaseUrl();
      this.foreignAppWarning = undefined;

      // Enforce strict window isolation: verify localhost port isn't owned by another app started elsewhere
      if (this.runtime) {
        const portCheck = await this.runtime.verifyTargetBelongsToWorkspace(actuatorUrl);
        if (!portCheck.ok) {
          this.foreignAppWarning = portCheck.reason;
          this.snapshot = {
            online: false,
            baseUrl: actuatorUrl,
            fetchedAt: new Date().toLocaleTimeString(),
            error: portCheck.reason,
            availableEndpoints: [],
          };
          this.index.setLiveRuntimeBeans(undefined);
          this._onDidChangeTreeData.fire();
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

      // Secondary check: verify Actuator /env & /beans belong to this workspace
      if (snap.online && this.runtime) {
        const actCheck = await this.runtime.verifyTargetBelongsToWorkspace(actuatorUrl, snap);
        if (!actCheck.ok) {
          this.foreignAppWarning = actCheck.reason;
          this.snapshot = {
            online: false,
            baseUrl: actuatorUrl,
            fetchedAt: snap.fetchedAt,
            error: actCheck.reason,
            availableEndpoints: [],
          };
          this.index.setLiveRuntimeBeans(undefined);
          this._onDidChangeTreeData.fire();
          return;
        }
      }

      this.snapshot = snap;
      this.index.setLiveRuntimeBeans(this.snapshot.online ? this.snapshot.beans : undefined);
      this._onDidChangeTreeData.fire();
    } finally {
      this.isRefreshing = false;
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

  public getTreeItem(element: ActuatorNode): vscode.TreeItem {
    return this.expandState.apply(element, element.contextValue === 'actuatorMetric');
  }

  public async getChildren(element?: ActuatorNode): Promise<ActuatorNode[]> {
    if (element) {
      return element.childrenFn ? await element.childrenFn() : [];
    }

    if (!this.snapshot) {
      await this.refresh();
    }

    const snap = this.snapshot;
    if (!snap || !snap.online) {
      const offline = new ActuatorNode(
        this.foreignAppWarning
          ? `Other app on ${this.index.getActuatorBaseUrl()} (ignored)`
          : `App offline (${this.index.getActuatorBaseUrl()})`,
        vscode.TreeItemCollapsibleState.None
      );
      offline.description = this.foreignAppWarning
        ? 'Isolated to this window — start this app or change port'
        : 'Start Spring Boot or Set Base URL';
      offline.tooltip = this.foreignAppWarning || 'Start this workspace’s Spring Boot app to inspect live Actuator data.';
      offline.iconPath = new vscode.ThemeIcon('debug-disconnect', new vscode.ThemeColor('charts.orange'));
      offline.command = {
        command: 'springUltimate.refreshActuator',
        title: 'Retry Connection',
      };
      return [offline];
    }

    const nodes: ActuatorNode[] = [];

    // Status header
    const statusText = String(snap.health?.status ?? 'ONLINE');
    const statusNode = new ActuatorNode(
      `Status: ${statusText}`,
      vscode.TreeItemCollapsibleState.None,
      undefined,
      { title: 'actuator-health.json', data: snap.health ?? { status: statusText } }
    );
    statusNode.description = `${this.isAutoRefreshEnabled() ? '● LIVE • ' : ''}${snap.fetchedAt}`;
    statusNode.iconPath = new vscode.ThemeIcon(
      statusText === 'UP' ? 'pass-filled' : 'error',
      new vscode.ThemeColor(statusText === 'UP' ? 'charts.green' : 'charts.red')
    );
    nodes.push(statusNode);

    // Health components
    if (snap.health) {
      const components = (snap.health.components as Record<string, Record<string, unknown>> | undefined) ?? {};
      const compEntries = Object.entries(components);
      const healthNode = new ActuatorNode(
        'Health',
        compEntries.length > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
        () =>
          compEntries.map(([name, val]) => {
            const st = String(val.status ?? 'UNKNOWN');
            const item = new ActuatorNode(name, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `health-${name}.json`,
              data: val,
            });
            item.description = st;
            item.iconPath = new vscode.ThemeIcon(
              st === 'UP' ? 'check' : 'warning',
              new vscode.ThemeColor(st === 'UP' ? 'charts.green' : 'charts.red')
            );
            item.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect',
              arguments: [item],
            };
            return item;
          }),
        { title: 'actuator-health.json', data: snap.health }
      );
      healthNode.id = 'act:health';
      healthNode.description = statusText;
      healthNode.iconPath = new vscode.ThemeIcon('heart');
      nodes.push(healthNode);
    }

    // Resilience4j Section — only show when Resilience4j is on the classpath AND has live instances
    const resilienceChildren = this.index.isFeatureActive('resilience4j')
      ? this.buildResilienceChildren(snap)
      : [];
    if (resilienceChildren.length > 0) {
      const r4jNode = new ActuatorNode(
        'Resilience4j Live State',
        vscode.TreeItemCollapsibleState.Expanded,
        () => resilienceChildren
      );
      r4jNode.id = 'act:r4j';
      r4jNode.iconPath = new vscode.ThemeIcon('shield', new vscode.ThemeColor('charts.blue'));
      nodes.push(r4jNode);
    }

    // Live Loggers (click to change level live without restart!)
    if (snap.loggers && snap.loggers.length > 0) {
      const configuredOrRoot = snap.loggers.filter(
        (l) => l.name === 'ROOT' || l.configuredLevel !== null
      );
      const displayLoggers = configuredOrRoot.length > 0 ? configuredOrRoot : snap.loggers.slice(0, 60);
      const loggersNode = new ActuatorNode(
        `Live Loggers (${configuredOrRoot.length} configured / ${snap.loggers.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          displayLoggers.map((l) => {
            const item = new ActuatorNode(
              l.name,
              vscode.TreeItemCollapsibleState.None,
              undefined,
              { title: `logger-${l.name}.json`, data: l },
              l.name
            );
            item.description = l.configuredLevel
              ? `${l.effectiveLevel} (configured)`
              : l.effectiveLevel;
            item.tooltip = `Click to change live log level for ${l.name} without restarting Spring Boot`;
            item.iconPath = new vscode.ThemeIcon(
              'output',
              new vscode.ThemeColor(
                l.effectiveLevel === 'DEBUG' || l.effectiveLevel === 'TRACE'
                  ? 'charts.blue'
                  : l.effectiveLevel === 'WARN'
                  ? 'charts.yellow'
                  : l.effectiveLevel === 'ERROR'
                  ? 'charts.red'
                  : 'charts.green'
              )
            );
            item.command = {
              command: 'springUltimate.setLiveLogLevel',
              title: 'Set Live Log Level',
              arguments: [l.name, l.effectiveLevel],
            };
            return item;
          })
      );
      loggersNode.id = 'act:loggers';
      loggersNode.iconPath = new vscode.ThemeIcon('list-filter');
      nodes.push(loggersNode);
    }

    // Live Thread Dump
    if (snap.hasThreadDump) {
      const tdNode = new ActuatorNode(
        'Capture Live Thread Dump',
        vscode.TreeItemCollapsibleState.None
      );
      tdNode.description = '/actuator/threaddump';
      tdNode.iconPath = new vscode.ThemeIcon('debug-stackframe');
      tdNode.command = {
        command: 'springUltimate.captureThreadDump',
        title: 'Capture Thread Dump',
      };
      nodes.push(tdNode);
    }

    // Metrics
    if (snap.metricNames && snap.metricNames.length > 0) {
      const metricsNode = new ActuatorNode(
        `Metrics (${snap.metricNames.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () => {
          const sorted = [...(snap.metricNames ?? [])].sort();
          return sorted.map((name) => {
            const mNode = new ActuatorNode(name, vscode.TreeItemCollapsibleState.Collapsed, async () => {
              const detail = await fetchMetricDetail(snap.baseUrl, name, this.index.getActuatorAuthHeader());
              if (!detail) return [];
              const measurements =
                (detail.measurements as Array<{ statistic: string; value: number }> | undefined) ?? [];
              return measurements.map((m) => {
                const leaf = new ActuatorNode(
                  `${m.statistic}: ${m.value}`,
                  vscode.TreeItemCollapsibleState.None,
                  undefined,
                  { title: `metric-${name}.json`, data: detail }
                );
                leaf.iconPath = new vscode.ThemeIcon('dashboard');
                leaf.command = {
                  command: 'springUltimate.inspectActuatorJson',
                  title: 'Inspect Metric JSON',
                  arguments: [leaf],
                };
                return leaf;
              });
            });
            mNode.contextValue = 'actuatorMetric';
            mNode.iconPath = new vscode.ThemeIcon('graph');
            return mNode;
          });
        }
      );
      metricsNode.id = 'act:metrics';
      metricsNode.iconPath = new vscode.ThemeIcon('pulse');
      nodes.push(metricsNode);
    }

    // Live Beans (grouped into User-Created Workspace vs Auto-Created Spring Boot)
    if (snap.beans && snap.beans.length > 0) {
      const workspaceBeans = this.index.getBeans();
      const wsFqnMap = new Map(workspaceBeans.map((b) => [b.fqn, b]));
      const wsTypeMap = new Map(workspaceBeans.map((b) => [b.typeName, b]));
      const findWsBean = (liveType: string) => {
        const clean = liveType.replace(/\$\$SpringCGLIB\$\$.*$/, '');
        return wsFqnMap.get(clean) ?? wsTypeMap.get(clean.split('.').pop() || clean);
      };
      const projectBeans = snap.beans.filter((b) => Boolean(findWsBean(b.type)));
      const autoBeans = snap.beans.filter((b) => !findWsBean(b.type));

      const mkBeanItem = (b: { name: string; type: string; scope?: string; context: string }) => {
        const wsBean = findWsBean(b.type);
        const simpleType = b.type.replace(/\$\$SpringCGLIB\$\$.*$/, '').split('.').pop() || b.type;
        const item = new ActuatorNode(b.name, vscode.TreeItemCollapsibleState.None, undefined, {
          title: `bean-${b.name}.json`,
          data: b,
        });
        item.description = wsBean ? `${simpleType} (user)` : `${simpleType} (auto)`;
        item.iconPath = new vscode.ThemeIcon(
          wsBean ? 'symbol-interface' : 'sparkle',
          new vscode.ThemeColor(wsBean ? 'charts.green' : 'charts.blue')
        );
        if (wsBean) {
          item.command = {
            command: 'springUltimate.jumpToLocation',
            title: 'Jump to Bean Source',
            arguments: [wsBean.uri, wsBean.line, wsBean.col],
          };
        } else {
          item.command = {
            command: 'springUltimate.openBeanClass',
            title: 'Open Bean Class Definition',
            arguments: [b.type.replace(/\$\$SpringCGLIB\$\$.*$/, ''), simpleType],
          };
        }
        return item;
      };

      const beansNode = new ActuatorNode(
        `Live Beans (${snap.beans.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () => {
          const groups: ActuatorNode[] = [];
          if (projectBeans.length > 0) {
            const uGroup = new ActuatorNode(
              `User-Created (${projectBeans.length})`,
              vscode.TreeItemCollapsibleState.Expanded,
              () => projectBeans.map(mkBeanItem),
              { title: 'actuator-user-beans.json', data: projectBeans }
            );
            uGroup.id = 'act:beans:user';
            uGroup.iconPath = new vscode.ThemeIcon('symbol-interface', new vscode.ThemeColor('charts.green'));
            groups.push(uGroup);
          }
          if (autoBeans.length > 0) {
            const aGroup = new ActuatorNode(
              `Auto-Created / Spring Boot (${autoBeans.length})`,
              vscode.TreeItemCollapsibleState.Collapsed,
              () => autoBeans.slice(0, 200).map(mkBeanItem),
              { title: 'actuator-auto-beans.json', data: autoBeans }
            );
            aGroup.id = 'act:beans:auto';
            aGroup.iconPath = new vscode.ThemeIcon('sparkle', new vscode.ThemeColor('charts.blue'));
            groups.push(aGroup);
          }
          return groups;
        },
        { title: 'actuator-beans.json', data: snap.beans }
      );
      beansNode.id = 'act:beans';
      beansNode.description = `${projectBeans.length} user • ${autoBeans.length} auto`;
      beansNode.iconPath = new vscode.ThemeIcon('symbol-namespace');
      nodes.push(beansNode);
    }

    // Environment
    if (snap.env) {
      const profiles = snap.env.activeProfiles?.join(', ') || 'default';
      const envNode = new ActuatorNode(
        'Environment',
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          (snap.env?.propertySources ?? []).map((ps) => {
            const count = ps.properties ? Object.keys(ps.properties).length : 0;
            const item = new ActuatorNode(ps.name, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `env-${ps.name}.json`,
              data: ps,
            });
            item.description = `${count} props`;
            item.iconPath = new vscode.ThemeIcon('settings-gear');
            item.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect Property Source',
              arguments: [item],
            };
            return item;
          }),
        { title: 'actuator-env.json', data: snap.env }
      );
      envNode.id = 'act:env';
      envNode.description = `profiles: ${profiles}`;
      envNode.iconPath = new vscode.ThemeIcon('symbol-property');
      nodes.push(envNode);
    }

    // Live Caches (with one-click Evict!)
    if (snap.caches && snap.caches.length > 0) {
      const cachesNode = new ActuatorNode(
        `Caches (${snap.caches.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          snap.caches!.map((c) => {
            const item = new ActuatorNode(
              c.name,
              vscode.TreeItemCollapsibleState.None,
              undefined,
              { title: `cache-${c.name}.json`, data: c },
              undefined,
              c.name
            );
            item.description = `${c.cacheManager}${c.target ? ` • ${c.target.split('.').pop()}` : ''}`;
            item.tooltip = `Click to evict cache '${c.name}' (DELETE /actuator/caches/${c.name})`;
            item.iconPath = new vscode.ThemeIcon('database', new vscode.ThemeColor('charts.purple'));
            item.command = {
              command: 'springUltimate.evictActuatorCache',
              title: 'Evict Cache',
              arguments: [c.name],
            };
            return item;
          }),
        { title: 'actuator-caches.json', data: snap.caches }
      );
      cachesNode.id = 'act:caches';
      cachesNode.iconPath = new vscode.ThemeIcon('layers');
      nodes.push(cachesNode);
    }

    // Live Auto-Configuration Conditions
    if (snap.conditions && snap.conditions.length > 0) {
      const posCount = snap.conditions.filter((c) => c.matched).length;
      const negCount = snap.conditions.length - posCount;
      const condNode = new ActuatorNode(
        `Conditions (${posCount} matched / ${negCount} skipped)`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          snap.conditions!.slice(0, 120).map((c) => {
            const shortName = c.name.split('.').pop() || c.name;
            const item = new ActuatorNode(shortName, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `condition-${shortName}.json`,
              data: c,
            });
            item.description = c.matched ? 'MATCHED' : 'SKIPPED';
            item.iconPath = new vscode.ThemeIcon(
              c.matched ? 'check' : 'circle-slash',
              new vscode.ThemeColor(c.matched ? 'charts.green' : 'charts.orange')
            );
            item.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect Condition',
              arguments: [item],
            };
            return item;
          }),
        { title: 'actuator-conditions.json', data: snap.conditions }
      );
      condNode.id = 'act:conditions';
      condNode.iconPath = new vscode.ThemeIcon('checklist');
      nodes.push(condNode);
    }

    // Live Scheduled Tasks
    if (snap.scheduledTasks && snap.scheduledTasks.length > 0) {
      const schedNode = new ActuatorNode(
        `Scheduled Tasks (${snap.scheduledTasks.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          snap.scheduledTasks!.map((t) => {
            const shortTarget = t.target.split('.').slice(-2).join('.');
            const item = new ActuatorNode(shortTarget, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `scheduled-${shortTarget}.json`,
              data: t,
            });
            item.description = `${t.kind}${t.expression ? ` ${t.expression}` : t.intervalMs ? ` ${t.intervalMs}ms` : ''}${t.nextExecution ? ` • next ${t.nextExecution}` : ''}`;
            item.iconPath = new vscode.ThemeIcon('watch', new vscode.ThemeColor('charts.orange'));
            item.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect Scheduled Task',
              arguments: [item],
            };
            return item;
          }),
        { title: 'actuator-scheduledtasks.json', data: snap.scheduledTasks }
      );
      schedNode.id = 'act:scheduled';
      schedNode.iconPath = new vscode.ThemeIcon('watch');
      nodes.push(schedNode);
    }

    // Live Flyway / Liquibase Migrations
    if (snap.migrations && snap.migrations.length > 0) {
      const migNode = new ActuatorNode(
        `Schema Migrations (${snap.migrations.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          snap.migrations!.map((m) => {
            const item = new ActuatorNode(`${m.id} ${m.description}`, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `migration-${m.id}.json`,
              data: m,
            });
            item.description = `${m.tool} • ${m.state}${m.executionTimeMs !== undefined ? ` (${m.executionTimeMs}ms)` : ''}`;
            item.iconPath = new vscode.ThemeIcon(
              /SUCCESS|EXECUTED|APPLIED/i.test(m.state) ? 'pass' : 'warning',
              new vscode.ThemeColor(/SUCCESS|EXECUTED|APPLIED/i.test(m.state) ? 'charts.green' : 'charts.orange')
            );
            item.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect Migration',
              arguments: [item],
            };
            return item;
          }),
        { title: 'actuator-migrations.json', data: snap.migrations }
      );
      migNode.id = 'act:migrations';
      migNode.iconPath = new vscode.ThemeIcon('database');
      nodes.push(migNode);
    }

    // Live HTTP Exchanges
    if (snap.httpExchanges && snap.httpExchanges.length > 0) {
      const exNode = new ActuatorNode(
        `HTTP Exchanges (${snap.httpExchanges.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          snap.httpExchanges!.slice(0, 40).map((ex) => {
            const item = new ActuatorNode(`${ex.method} ${ex.uri}`, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `httpexchange.json`,
              data: ex,
            });
            item.description = `${ex.status}${ex.timeTakenMs !== undefined ? ` • ${ex.timeTakenMs}ms` : ''}`;
            item.iconPath = new vscode.ThemeIcon(
              'globe',
              new vscode.ThemeColor(ex.status >= 500 ? 'charts.red' : ex.status >= 400 ? 'charts.orange' : 'charts.green')
            );
            item.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect HTTP Exchange',
              arguments: [item],
            };
            return item;
          }),
        { title: 'actuator-httpexchanges.json', data: snap.httpExchanges }
      );
      exNode.id = 'act:httpexchanges';
      exNode.iconPath = new vscode.ThemeIcon('history');
      nodes.push(exNode);
    }

    return nodes;
  }

  public async openThreadDumpDocument(): Promise<void> {
    const dump = await fetchThreadDump(
      this.index.getActuatorBaseUrl(),
      this.index.getActuatorAuthHeader()
    );
    if (!dump) {
      vscode.window.showWarningMessage(
        `Could not fetch /threaddump from ${this.index.getActuatorBaseUrl()}. Ensure 'threaddump' is exposed in management.endpoints.web.exposure.include.`
      );
      return;
    }
    const threads = (dump.threads as Array<{ threadName?: string; threadState?: string }> | undefined) ?? [];
    const counts: Record<string, number> = {};
    for (const t of threads) {
      const s = t.threadState ?? 'UNKNOWN';
      counts[s] = (counts[s] ?? 0) + 1;
    }
    const summary = Object.entries(counts)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    vscode.window.showInformationMessage(`Captured ${threads.length} threads (${summary})`);
    const filePath = writeTempArtifact('actuator-threaddump', 'json', JSON.stringify(dump, null, 2));
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
  }

  private buildResilienceChildren(snap: ActuatorSnapshot): ActuatorNode[] {
    const groups: ActuatorNode[] = [];

    const addGroup = (
      title: string,
      iconName: string,
      entries: Record<string, Record<string, unknown>> | undefined,
      formatter: (val: Record<string, unknown>) => { desc: string; color?: string }
    ) => {
      if (!entries) return;
      const items = Object.entries(entries);
      if (items.length === 0) return;
      const group = new ActuatorNode(
        `${title} (${items.length})`,
        vscode.TreeItemCollapsibleState.Expanded,
        () =>
          items.map(([name, val]) => {
            const { desc, color } = val.registered
              ? { desc: 'registered', color: 'charts.blue' }
              : formatter(val);
            const node = new ActuatorNode(name, vscode.TreeItemCollapsibleState.None, undefined, {
              title: `r4j-${name}.json`,
              data: val,
            });
            node.description = desc;
            node.iconPath = new vscode.ThemeIcon(
              iconName,
              color ? new vscode.ThemeColor(color) : undefined
            );
            node.command = {
              command: 'springUltimate.inspectActuatorJson',
              title: 'Inspect Resilience4j Component',
              arguments: [node],
            };
            return node;
          }),
        { title: `r4j-${title.toLowerCase().replace(/\s+/g, '-')}.json`, data: entries }
      );
      group.id = `act:r4j:${title.toLowerCase().replace(/\s+/g, '-')}`;
      group.iconPath = new vscode.ThemeIcon(iconName);
      groups.push(group);
    };

    addGroup('Circuit Breakers', 'circuit-board', snap.circuitBreakers, (v) => {
      const state = String(v.state ?? 'UNKNOWN');
      const rate = v.failureRate !== undefined ? ` • fail ${v.failureRate}` : '';
      const color =
        state === 'CLOSED'
          ? 'charts.green'
          : state === 'HALF_OPEN'
          ? 'charts.yellow'
          : 'charts.red';
      return { desc: `${state}${rate}`, color };
    });

    addGroup('Retries', 'sync', snap.retries, (v) => ({
      desc: `ok:${v.numberOfSuccessfulCallsWithoutRetryAttempt ?? 0} retryOk:${v.numberOfSuccessfulCallsWithRetryAttempt ?? 0} fail:${v.numberOfFailedCallsWithRetryAttempt ?? 0}`,
      color: 'charts.blue',
    }));

    addGroup('Rate Limiters', 'dashboard', snap.rateLimiters, (v) => ({
      desc: `avail:${v.availablePermissions ?? '?'} waiting:${v.numberOfWaitingThreads ?? 0}`,
      color: 'charts.purple',
    }));

    addGroup('Bulkheads', 'split-horizontal', snap.bulkheads, (v) => ({
      desc: `avail:${v.availableConcurrentCalls ?? '?'} / ${v.maxAllowedConcurrentCalls ?? '?'}`,
      color: 'charts.orange',
    }));

    addGroup('Time Limiters', 'watch', snap.timeLimiters, (v) => ({
      desc: JSON.stringify(v).slice(0, 60),
    }));

    return groups;
  }

  public dispose(): void {
    this.disposed = true;
    this.clearWatchTimer();
    this.disposables.forEach((d) => d.dispose());
    this._onDidChangeTreeData.dispose();
  }
}
