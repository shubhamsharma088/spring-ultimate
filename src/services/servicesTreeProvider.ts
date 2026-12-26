import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { SpringIndex } from '../index/springIndex';
import { ComposeFileDef, ComposeServiceDef } from '../index/composeParser';
import { SpringBootAppDef } from '../index/javaParser';
import { SpringRuntimeSessionManager } from '../runtime/springRuntimeManager';
import {
  buildOciComposeShellCommand,
  resolveOciComposeRuntime,
} from '../runtime/containerRuntime';
import { TreeExpandState } from '../navigation/treeExpandHelper';

function iconForContainerService(name: string, image?: string): vscode.ThemeIcon {
  const hay = `${name} ${image ?? ''}`.toLowerCase();
  if (hay.includes('prometheus')) return new vscode.ThemeIcon('flame', new vscode.ThemeColor('charts.orange'));
  if (hay.includes('grafana')) return new vscode.ThemeIcon('graph', new vscode.ThemeColor('charts.blue'));
  if (hay.includes('loki') || hay.includes('elastic') || hay.includes('fluent')) {
    return new vscode.ThemeIcon('output', new vscode.ThemeColor('charts.green'));
  }
  if (/postgres|mysql|mariadb|mongo|redis|oracle|cassandra|clickhouse/.test(hay)) {
    return new vscode.ThemeIcon('database', new vscode.ThemeColor('charts.purple'));
  }
  if (/kafka|rabbit|nats|pulsar|redpanda/.test(hay)) {
    return new vscode.ThemeIcon('radio-tower', new vscode.ThemeColor('charts.blue'));
  }
  return new vscode.ThemeIcon('vm', new vscode.ThemeColor('charts.blue'));
}

export class ServiceTreeNode extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly childrenFn?: () => ServiceTreeNode[],
    public readonly payload?: {
      kind: 'springApp' | 'composeFile' | 'composeService' | 'portLink' | 'runtimeSession';
      app?: SpringBootAppDef;
      composeFile?: ComposeFileDef;
      composeService?: ComposeServiceDef;
      url?: string;
    }
  ) {
    super(label, collapsibleState);
    if (payload) {
      this.contextValue = payload.kind;
    }
  }
}

export class ServicesTreeProvider implements vscode.TreeDataProvider<ServiceTreeNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<ServiceTreeNode | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly disposables: vscode.Disposable[] = [];

  private readonly activeTerminals = new Map<string, vscode.Terminal>();
  private readonly expandState = new TreeExpandState('springUltimate.services.allExpanded', true);

  constructor(
    private readonly index: SpringIndex,
    private readonly runtime: SpringRuntimeSessionManager
  ) {
    this.disposables.push(
      index.onDidChange(() => this._onDidChangeTreeData.fire()),
      runtime.onDidSessionChange(() => this._onDidChangeTreeData.fire()),
      vscode.window.onDidCloseTerminal((term) => {
        for (const [k, v] of this.activeTerminals.entries()) {
          if (v === term) this.activeTerminals.delete(k);
        }
      })
    );
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this._onDidChangeTreeData.dispose();
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public expandAll(): void {
    this.expandState.expandAll();
    this._onDidChangeTreeData.fire();
  }

  public collapseAll(): void {
    this.expandState.collapseAll();
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: ServiceTreeNode): vscode.TreeItem {
    return this.expandState.apply(element);
  }

  public getChildren(element?: ServiceTreeNode): ServiceTreeNode[] {
    if (element?.childrenFn) {
      return element.childrenFn();
    }

    const nodes: ServiceTreeNode[] = [];
    const sess = this.runtime.getSession();

    // 1. Spring Boot Applications
    const apps = this.index.getSpringBootApps();
    const springGroup = new ServiceTreeNode(
      `Spring Boot Apps (${apps.length})`,
      vscode.TreeItemCollapsibleState.Expanded,
      () =>
        apps.map((app) => {
          const profile = this.index.getActiveProfile();
          const modLabel = app.moduleName ? `${app.moduleName} • ` : '';
          const isMatchedRunning =
            (sess.status === 'running' || sess.status === 'starting') &&
            (!sess.appClass || sess.appClass === app.className || apps.length === 1);

          const item = new ServiceTreeNode(
            app.className,
            vscode.TreeItemCollapsibleState.None,
            undefined,
            { kind: 'springApp', app }
          );

          if (isMatchedRunning) {
            const liveBits: string[] = [];
            liveBits.push(sess.status === 'running' ? '● RUNNING' : '◌ STARTING');
            if (sess.port) liveBits.push(`:${sess.port}`);
            else liveBits.push(this.index.getBaseUrl());
            if (sess.pid) liveBits.push(`PID ${sess.pid}`);
            if (sess.startupTimeSec !== undefined) liveBits.push(`${sess.startupTimeSec}s`);
            if (sess.errorCount > 0) liveBits.push(`${sess.errorCount} ERR`);
            item.description = liveBits.join(' • ');
            item.iconPath = new vscode.ThemeIcon(
              sess.status === 'running' ? 'pass-filled' : 'sync~spin',
              new vscode.ThemeColor(sess.errorCount > 0 ? 'charts.orange' : 'charts.green')
            );
            item.tooltip = `${sess.detail}\nLogs captured: ${sess.logCount} (${sess.errorCount} errors, ${sess.warnCount} warnings)\nClick to jump to ${app.className}`;
          } else {
            item.description = `${modLabel}profile: ${profile} • ${this.index.getBaseUrl()}`;
            item.iconPath = new vscode.ThemeIcon('rocket', new vscode.ThemeColor('charts.green'));
          }

          item.command = {
            command: 'springUltimate.jumpToLocation',
            title: 'Open Application Class',
            arguments: [app.uri, app.line, 0],
          };
          return item;
        })
    );
    springGroup.id = 'svcGroup:springApps';
    springGroup.iconPath = new vscode.ThemeIcon('server-process');
    nodes.push(springGroup);

    // 1b. Live Attached Runtime Session summary node
    if (sess.source !== 'idle') {
      const liveNode = new ServiceTreeNode(
        sess.attached ? `Attached: ${sess.sourceLabel}` : `Last Session: ${sess.sourceLabel}`,
        vscode.TreeItemCollapsibleState.None,
        undefined,
        { kind: 'runtimeSession' }
      );
      const countBits = [`${sess.logCount} logs`];
      if (sess.errorCount > 0) countBits.push(`${sess.errorCount} ERR`);
      if (sess.warnCount > 0) countBits.push(`${sess.warnCount} WARN`);
      liveNode.description = `${sess.status.toUpperCase()} • ${countBits.join(', ')}`;
      liveNode.tooltip = `${sess.detail}\nClick to open Live Log Explorer`;
      liveNode.iconPath = new vscode.ThemeIcon(
        sess.attached ? 'radio-tower' : 'debug-disconnect',
        new vscode.ThemeColor(
          sess.status === 'failed'
            ? 'charts.red'
            : sess.attached
              ? 'charts.green'
              : 'charts.yellow'
        )
      );
      liveNode.command = {
        command: 'springUltimate.openLogExplorer',
        title: 'Open Live Log Explorer',
      };
      nodes.push(liveNode);
    }

    // 2. OCI Compose Services (Podman / containerd / nerdctl / Finch / Docker)
    const composeFiles = this.index.getComposeFiles();
    if (composeFiles.length > 0) {
      for (const cf of composeFiles) {
        const fileName = path.basename(cf.uri.fsPath);
        const cfNode = new ServiceTreeNode(
          `OCI Compose: ${fileName}`,
          vscode.TreeItemCollapsibleState.Expanded,
          () =>
            cf.services.map((svc) => {
              const hasPorts = svc.hostPorts.length > 0;
              const svcNode = new ServiceTreeNode(
                svc.name,
                hasPorts ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                () =>
                  svc.hostPorts.map((port) => {
                    const url = `http://localhost:${port}`;
                    const pNode = new ServiceTreeNode(
                      `Open ${url}`,
                      vscode.TreeItemCollapsibleState.None,
                      undefined,
                      { kind: 'portLink', url }
                    );
                    pNode.iconPath = new vscode.ThemeIcon('link-external');
                    pNode.command = {
                      command: 'springUltimate.openExternalUrl',
                      title: 'Open in Browser',
                      arguments: [url],
                    };
                    return pNode;
                  }),
                { kind: 'composeService', composeFile: cf, composeService: svc }
              );
              svcNode.id = `composeSvc:${cf.uri.toString()}:${svc.name}`;
              svcNode.description = [
                svc.hostPorts.map((p) => `:${p}`).join(', '),
                svc.image,
              ]
                .filter(Boolean)
                .join(' • ');
              svcNode.iconPath = iconForContainerService(svc.name, svc.image);
              return svcNode;
            }),
          { kind: 'composeFile', composeFile: cf }
        );
        cfNode.id = `composeFile:${cf.uri.toString()}`;
        cfNode.description = `${cf.services.length} services`;
        cfNode.iconPath = new vscode.ThemeIcon('layers');
        nodes.push(cfNode);
      }
    }

    return nodes;
  }

  public async runSpringBootApp(
    app?: SpringBootAppDef,
    opts?: { forceStart?: boolean }
  ): Promise<'attached' | 'started' | 'failed'> {
    if (!opts?.forceStart) {
      const check = await this.runtime.detectAndAttachIfRunning();
      if (check.attached) {
        const msg = check.alreadyAttached
          ? `Spring Boot is already running and attached (${check.session.sourceLabel}).`
          : `Spring Boot is already running in this workspace — attached (${check.session.sourceLabel}) instead of starting a duplicate.`;
        void vscode.window.showInformationMessage(msg, 'Open Live Logs').then((choice) => {
          if (choice === 'Open Live Logs') {
            void vscode.commands.executeCommand('springUltimate.openLogExplorer');
          }
        });
        return 'attached';
      }
      if (check.foreignAppWarning) {
        const choice = await vscode.window.showWarningMessage(
          `${check.foreignAppWarning}. This window will NOT attach to it. Start this workspace's app anyway?`,
          'Start Anyway',
          'Cancel'
        );
        if (choice !== 'Start Anyway') {
          return 'failed';
        }
      }
    }

    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!wsRoot) return 'failed';

    const moduleDir = app?.moduleDir && fs.existsSync(app.moduleDir) ? app.moduleDir : wsRoot;
    const isSubmodule = path.resolve(moduleDir) !== path.resolve(wsRoot);
    const relModule = isSubmodule ? path.relative(wsRoot, moduleDir) : '';
    const profile = this.index.getActiveProfile();

    const rootMaven = fs.existsSync(path.join(wsRoot, 'pom.xml'));
    const modMaven = fs.existsSync(path.join(moduleDir, 'pom.xml'));
    const rootGradle =
      fs.existsSync(path.join(wsRoot, 'build.gradle')) ||
      fs.existsSync(path.join(wsRoot, 'build.gradle.kts')) ||
      fs.existsSync(path.join(wsRoot, 'settings.gradle')) ||
      fs.existsSync(path.join(wsRoot, 'settings.gradle.kts'));
    const modGradle =
      fs.existsSync(path.join(moduleDir, 'build.gradle')) ||
      fs.existsSync(path.join(moduleDir, 'build.gradle.kts'));

    let cwd = wsRoot;
    let cmd: string;
    if (rootMaven || modMaven) {
      const mvnBin = fs.existsSync(path.join(wsRoot, 'mvnw'))
        ? './mvnw'
        : fs.existsSync(path.join(moduleDir, 'mvnw'))
        ? './mvnw'
        : 'mvn';
      const profileArg = profile && profile !== 'default' ? ` -Dspring-boot.run.profiles=${profile}` : '';
      if (isSubmodule && rootMaven) {
        cmd = `${mvnBin} -pl "${relModule}" spring-boot:run${profileArg}`;
      } else {
        cwd = moduleDir;
        cmd = `${mvnBin} spring-boot:run${profileArg}`;
      }
    } else if (rootGradle || modGradle) {
      const gradleBin = fs.existsSync(path.join(wsRoot, 'gradlew'))
        ? './gradlew'
        : fs.existsSync(path.join(moduleDir, 'gradlew'))
        ? './gradlew'
        : 'gradle';
      const profileArg = profile && profile !== 'default' ? ` --args='--spring.profiles.active=${profile}'` : '';
      if (isSubmodule && rootGradle) {
        const gradlePath = ':' + relModule.split(path.sep).join(':');
        cmd = `${gradleBin} ${gradlePath}:bootRun${profileArg}`;
      } else {
        cwd = moduleDir;
        cmd = `${gradleBin} bootRun${profileArg}`;
      }
    } else {
      vscode.window.showWarningMessage('Could not detect pom.xml or build.gradle in workspace.');
      return 'failed';
    }

    const appLabel = `${app?.moduleName ? app.moduleName + ' / ' : ''}${app?.className ?? 'App'}`;
    const terminalName = `Spring Boot: ${appLabel} (${profile})`;
    await this.runtime.launchManagedSpringTerminal({
      appKey: `spring:${app?.fqn ?? 'default'}`,
      appLabel,
      terminalName,
      cwd,
      cmd,
      profile,
    });
    return 'started';
  }

  public stopSpringBootApp(app?: SpringBootAppDef): void {
    const key = `spring:${app?.fqn ?? 'default'}`;
    const stopped = this.runtime.stopManagedOrAttachedApp(key);
    if (stopped) {
      vscode.window.showInformationMessage('Stopped Spring Boot application.');
    } else {
      vscode.window.showInformationMessage('No running Spring Boot terminal attached to stop.');
    }
  }

  public runComposeCommand(
    composeFile: ComposeFileDef,
    action: 'up' | 'down' | 'startService' | 'stopService' | 'logsService',
    serviceName?: string
  ): void {
    const cwd = path.dirname(composeFile.uri.fsPath);
    const file = path.basename(composeFile.uri.fsPath);
    const ociRt = resolveOciComposeRuntime();
    let cmd = '';
    let label = `OCI Compose (${file})`;

    if (action === 'up') {
      cmd = buildOciComposeShellCommand(ociRt, file, ['up', '-d']);
    } else if (action === 'down') {
      cmd = buildOciComposeShellCommand(ociRt, file, ['down']);
    } else if (action === 'startService' && serviceName) {
      cmd = buildOciComposeShellCommand(ociRt, file, ['up', '-d', serviceName]);
      label = `Container: ${serviceName}`;
    } else if (action === 'stopService' && serviceName) {
      cmd = buildOciComposeShellCommand(ociRt, file, ['stop', serviceName]);
      label = `Container: ${serviceName}`;
    } else if (action === 'logsService' && serviceName) {
      cmd = buildOciComposeShellCommand(ociRt, file, ['logs', '-f', '--tail=200', serviceName]);
      label = `Logs: ${serviceName}`;
    }

    if (cmd) {
      this.runInTerminal(`compose:${file}:${action}:${serviceName ?? 'all'}`, label, cwd, cmd);
    }
  }

  private runInTerminal(key: string, name: string, cwd: string, cmd: string): void {
    const existing = this.activeTerminals.get(key);
    if (existing) {
      existing.dispose();
    }
    const term = vscode.window.createTerminal({ name, cwd });
    this.activeTerminals.set(key, term);
    term.show(true);
    term.sendText(cmd, true);
  }
}
