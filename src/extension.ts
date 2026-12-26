import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { SpringIndex } from './index/springIndex';
import { SpringBeanDef, SpringEndpoint } from './index/javaParser';
import { buildCurlCommand, EndpointCodeLensProvider } from './endpoints/endpointCodeLens';
import {
  BeanCodeLensProvider,
  openInterBeanNavigator,
  pickBeanConsumers,
  pickBeanDependencies,
} from './navigation/beanCodeLens';
import { EndpointsTreeProvider, EndpointTreeItem } from './endpoints/endpointsTreeProvider';
import { ActuatorTreeProvider } from './actuator/actuatorTreeProvider';
import type { GraphQlOperationDef } from './index/graphqlParser';
import { SpringGutterDecorator } from './navigation/springGutterDecorator';
import { SpringDefinitionProvider } from './navigation/springDefinitionProvider';
import { SpringHoverProvider } from './navigation/springHoverProvider';
import { BeansTreeProvider } from './navigation/beansTreeProvider';
import { JavaExplorerTreeProvider } from './navigation/javaExplorerTreeProvider';
import { PropertiesTreeProvider } from './navigation/propertiesTreeProvider';
import { SpringInlayHintsProvider } from './navigation/springInlayHintsProvider';
import { SpringCompletionProvider } from './navigation/springCompletionProvider';
import {
  SpringConfigDocumentHighlightProvider,
  SpringConfigDocumentSymbolProvider,
} from './navigation/springConfigLanguageProviders';
import {
  showEnhancedJvmStructurePicker,
  SpringJvmDocumentSymbolProvider,
} from './navigation/springJvmOutlineProvider';
import {
  JvmHelpTooltipProvider,
  registerTooltipCommands,
  TooltipDismissStore,
} from './navigation/jvmHelpTooltipProvider';
import { SpringModulithDecorationProvider } from './navigation/modulithDecorationProvider';
import { SpringAopCodeLensProvider } from './navigation/springAopNavigator';
import { SpringQueryDocumentHighlightProvider } from './navigation/springQueryNavigator';
import {
  SpringCodeActionProvider,
  SpringDiagnosticsManager,
} from './diagnostics/springDiagnostics';
import { SpringBootVersionChecker } from './diagnostics/springVersionChecker';
import { ServicesTreeProvider, ServiceTreeNode } from './services/servicesTreeProvider';
import { SpringRuntimeSessionManager, RuntimeSessionInfo } from './runtime/springRuntimeManager';
import { AGENT_SOURCE_HASH } from './runtime/jvmLogTap';
import { SpringWorkbenchPanel } from './workbench/springWorkbenchPanel';
import { logger, LogSeverity } from './utils/logger';
import { formatBytesCompact, sweepStaleTempData } from './utils/staleDataJanitor';
import { VisualizerTab } from './workbench/workbenchTypes';
import {
  registerMcpConfigCommands,
  tryOfferCursorMcpAutoConfig,
  tryRegisterNativeMcpProvider,
} from './commands/mcpConfigCommands';
import { registerNavigationCommands } from './commands/navigationCommands';
import { registerActuatorAndConfigCommands } from './commands/actuatorAndConfigCommands';
import { LockController } from './locks/lockController';
import {
  exportEndpointsToHttpCollection,
  exportEndpointsToOpenApiYaml,
} from './endpoints/endpointExporter';
import { INTERVIEW_ENABLED } from 'virtual:local-interview';

const JVM_LANGUAGES: vscode.DocumentSelector = [
  { language: 'java', scheme: 'file' },
  { language: 'kotlin', scheme: 'file' },
];

const SPRING_LANGUAGES: vscode.DocumentSelector = [
  { language: 'java', scheme: 'file' },
  { language: 'kotlin', scheme: 'file' },
  { language: 'yaml', scheme: 'file' },
  { language: 'properties', scheme: 'file' },
];

const CONFIG_LANGUAGES: vscode.DocumentSelector = [
  { language: 'yaml', scheme: 'file' },
  { language: 'properties', scheme: 'file' },
];

const JVM_HELP_LANGUAGES: vscode.DocumentSelector = [
  { language: 'java' },
  { language: 'kotlin' },
  { language: 'xml' },
  { language: 'groovy' },
  { language: 'dockerfile' },
  { pattern: '**/Containerfile*' },
  { pattern: '**/Dockerfile*' },
  { language: 'yaml' },
  { language: 'properties' },
  { language: 'shellscript' },
  { language: 'plaintext' },
  { language: 'log' },
];

function extractEndpoint(arg: unknown): SpringEndpoint | undefined {
  if (!arg) return undefined;
  if (arg instanceof EndpointTreeItem) return arg.endpoint;
  if (typeof arg === 'object' && 'httpMethod' in arg && 'path' in arg) {
    return arg as SpringEndpoint;
  }
  return undefined;
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel('Spring Ultimate');
  const readLogLevel = (): LogSeverity => {
    const raw = vscode.workspace.getConfiguration('springUltimate').get<string>('logLevel', 'info');
    return raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error' ? raw : 'info';
  };
  logger.init(outputChannel, readLogLevel());
  logger.info('extension', 'Activating Spring Ultimate');
  void vscode.commands.executeCommand('setContext', 'springUltimate.hasInterviewLab', INTERVIEW_ENABLED);
  context.subscriptions.push(
    outputChannel,
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('springUltimate.logLevel')) {
        logger.setLevel(readLogLevel());
      }
    }),
    vscode.commands.registerCommand('springUltimate.showLogs', () => {
      logger.show(false);
    }),
    vscode.commands.registerCommand('springUltimate.copyDiagnostics', async () => {
      const extVersion = String((context.extension.packageJSON as { version?: string }).version ?? '1.0.0');
      const diag = [
        `# Spring Ultimate Diagnostics`,
        `- Extension Version: ${extVersion}`,
        `- VS Code Version: ${vscode.version}`,
        `- Node/Platform: ${process.version} (${process.platform}/${process.arch})`,
        `- Indexed Beans: ${index.getBeans().length}`,
        `- Indexed Endpoints: ${index.getEndpoints().length}`,
        `- Active Profile: ${index.getActiveProfile()}`,
        `- Log Level: ${logger.getLevel()}`,
        ``,
        `## Recent Extension Logs`,
        ...logger.getRecentLogs().slice(-80),
      ].join('\n');
      await vscode.env.clipboard.writeText(diag);
      void vscode.window.showInformationMessage('Copied Spring Ultimate diagnostics to clipboard.');
    })
  );

  const index = new SpringIndex();
  const runtime = new SpringRuntimeSessionManager(index);
  const tooltipStore = new TooltipDismissStore(context);
  SpringWorkbenchPanel.setRuntimeManager(runtime);
  SpringWorkbenchPanel.setTooltipStore(tooltipStore);

  // Automatic stale-data janitor: runs non-blocking on activation and every 6 hours
  const runStaleSweep = () =>
    sweepStaleTempData({
      activeAgentHash: AGENT_SOURCE_HASH,
      preservePaths: runtime.getActivePreservePaths(),
    });
  void runStaleSweep().then((stats) => {
    if (stats.filesRemoved > 0 || stats.dirsRemoved > 0) {
      logger.info(
        'staleDataJanitor',
        `Cleaned ${stats.filesRemoved} stale file(s) & ${stats.dirsRemoved} dir(s) (${formatBytesCompact(stats.bytesFreed)})`
      );
    }
  });
  const janitorTimer = setInterval(() => void runStaleSweep(), 6 * 60 * 60 * 1000);
  if (typeof janitorTimer.unref === 'function') janitorTimer.unref();
  context.subscriptions.push(
    new vscode.Disposable(() => clearInterval(janitorTimer)),
    vscode.commands.registerCommand('springUltimate.cleanupStaleData', async () => {
      runtime.clearStaleBuffers();
      const stats = await sweepStaleTempData({
        activeAgentHash: AGENT_SOURCE_HASH,
        preservePaths: runtime.getActivePreservePaths(),
        artifactMaxAgeMs: 0,
        ephemeralMaxAgeMs: 0,
        sessionMaxAgeMs: 24 * 60 * 60 * 1000,
      });
      const totalItems = stats.filesRemoved + stats.dirsRemoved;
      void vscode.window.showInformationMessage(
        totalItems > 0
          ? `Spring Ultimate cleaned ${stats.filesRemoved} file(s) and ${stats.dirsRemoved} obsolete cache dir(s) (${formatBytesCompact(stats.bytesFreed)} freed).`
          : 'Spring Ultimate: No stale temp files or caches to clean.'
      );
    })
  );

  const endpointsTree = new EndpointsTreeProvider(index);
  const actuatorTree = new ActuatorTreeProvider(index, runtime);
  const servicesTree = new ServicesTreeProvider(index, runtime);
  const beansTree = new BeansTreeProvider(index);
  const javaExplorerTree = new JavaExplorerTreeProvider(index, runtime);
  const propertiesTree = new PropertiesTreeProvider(index);
  const codeLensProvider = new EndpointCodeLensProvider(index);
  const beanCodeLensProvider = new BeanCodeLensProvider(index);
  const aopCodeLensProvider = new SpringAopCodeLensProvider(index);
  const queryHighlightProvider = new SpringQueryDocumentHighlightProvider();
  const gutterDecorator = new SpringGutterDecorator(context.extensionUri, index);
  const defProvider = new SpringDefinitionProvider(index);
  const hoverProvider = new SpringHoverProvider(index);
  const jvmHelpHoverProvider = new JvmHelpTooltipProvider(tooltipStore);
  const inlayHintsProvider = new SpringInlayHintsProvider(index);
  const completionProvider = new SpringCompletionProvider(index);
  const configSymbolProvider = new SpringConfigDocumentSymbolProvider(index);
  const jvmOutlineProvider = new SpringJvmDocumentSymbolProvider(index);
  const configHighlightProvider = new SpringConfigDocumentHighlightProvider(index);
  const modulithDecorationProvider = new SpringModulithDecorationProvider(index);
  const diagnosticsManager = new SpringDiagnosticsManager(index);
  const versionChecker = new SpringBootVersionChecker(context, index);
  const codeActionProvider = new SpringCodeActionProvider(index);
  const lockController = new LockController();

  // Status bar active Spring profile switcher
  const profileStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  profileStatusBar.command = 'springUltimate.switchProfile';
  profileStatusBar.tooltip = 'Spring Ultimate: Click to switch active Spring profile';
  const updateProfileBar = () => {
    profileStatusBar.text = `$(layers) Spring: ${index.getActiveProfile()}`;
    profileStatusBar.show();
  };
  updateProfileBar();

  // Status bar live attached runtime & log indicator
  const runtimeStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 89);
  runtimeStatusBar.command = 'springUltimate.openLogExplorer';
  const updateRuntimeBar = (sess: RuntimeSessionInfo) => {
    if (sess.source === 'idle') {
      runtimeStatusBar.hide();
      return;
    }
    const portLabel = sess.port ? ` :${sess.port}` : '';
    const errSuffix = sess.errorCount > 0 ? ` • ${sess.errorCount} ERR` : '';
    if (sess.status === 'starting') {
      runtimeStatusBar.text = `$(loading~spin) Spring starting...`;
      runtimeStatusBar.backgroundColor = undefined;
    } else if (sess.status === 'failed') {
      runtimeStatusBar.text = `$(error) Spring failed${errSuffix}`;
      runtimeStatusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else if (sess.status === 'running' && sess.attached) {
      runtimeStatusBar.text = `$(radio-tower) Spring${portLabel} • ${sess.logCount} logs${errSuffix}`;
      runtimeStatusBar.backgroundColor =
        sess.errorCount > 0 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    } else {
      runtimeStatusBar.text = `$(output) Spring (${sess.status}) • ${sess.logCount} logs${errSuffix}`;
      runtimeStatusBar.backgroundColor = undefined;
    }
    runtimeStatusBar.tooltip = `${sess.detail}\nClick to open Live Log Explorer`;
    runtimeStatusBar.show();
  };
  updateRuntimeBar(runtime.getSession());

  // Load any stored Actuator auth header from SecretStorage
  const storedAuth = await context.secrets.get('springUltimate.actuatorAuthHeader');
  if (storedAuth) {
    index.setRuntimeActuatorAuthHeader(storedAuth);
  }

  const actuatorTreeView = vscode.window.createTreeView('springUltimate.actuator', {
    treeDataProvider: actuatorTree,
  });
  actuatorTree.setVisible(actuatorTreeView.visible);

  const javaExplorerTreeView = vscode.window.createTreeView('springUltimate.javaExplorer', {
    treeDataProvider: javaExplorerTree,
  });
  javaExplorerTree.setVisible(javaExplorerTreeView.visible);

  context.subscriptions.push(
    index,
    runtime,
    tooltipStore,
    ...registerTooltipCommands(tooltipStore),
    actuatorTree,
    endpointsTree,
    servicesTree,
    beansTree,
    javaExplorerTree,
    propertiesTree,
    codeLensProvider,
    gutterDecorator,
    modulithDecorationProvider,
    diagnosticsManager,
    versionChecker,
    lockController,
    beanCodeLensProvider,
    aopCodeLensProvider,
    inlayHintsProvider,
    profileStatusBar,
    runtimeStatusBar,
    index.onDidChange(updateProfileBar),
    runtime.onDidSessionChange(updateRuntimeBar),
    vscode.window.registerTreeDataProvider('springUltimate.endpoints', endpointsTree),
    actuatorTreeView,
    actuatorTreeView.onDidChangeVisibility((e) => actuatorTree.setVisible(e.visible)),
    vscode.window.registerTreeDataProvider('springUltimate.services', servicesTree),
    vscode.window.registerTreeDataProvider('springUltimate.beans', beansTree),
    javaExplorerTreeView,
    javaExplorerTreeView.onDidChangeVisibility((e) => javaExplorerTree.setVisible(e.visible)),
    vscode.window.registerTreeDataProvider('springUltimate.properties', propertiesTree),
    vscode.commands.registerCommand('springUltimate.endpoints.expandAll', () => endpointsTree.expandAll()),
    vscode.commands.registerCommand('springUltimate.endpoints.collapseAll', () => endpointsTree.collapseAll()),
    vscode.commands.registerCommand('springUltimate.actuator.expandAll', () => actuatorTree.expandAll()),
    vscode.commands.registerCommand('springUltimate.actuator.collapseAll', () => actuatorTree.collapseAll()),
    vscode.commands.registerCommand('springUltimate.services.expandAll', () => servicesTree.expandAll()),
    vscode.commands.registerCommand('springUltimate.services.collapseAll', () => servicesTree.collapseAll()),
    vscode.commands.registerCommand('springUltimate.beans.expandAll', () => beansTree.expandAll()),
    vscode.commands.registerCommand('springUltimate.beans.collapseAll', () => beansTree.collapseAll()),
    vscode.commands.registerCommand('springUltimate.javaExplorer.expandAll', () => javaExplorerTree.expandAll()),
    vscode.commands.registerCommand('springUltimate.javaExplorer.collapseAll', () => javaExplorerTree.collapseAll()),
    vscode.commands.registerCommand('springUltimate.properties.expandAll', () => propertiesTree.expandAll()),
    vscode.commands.registerCommand('springUltimate.properties.collapseAll', () => propertiesTree.collapseAll()),
    vscode.window.registerFileDecorationProvider(modulithDecorationProvider),
    vscode.languages.registerCodeLensProvider(JVM_LANGUAGES, codeLensProvider),
    vscode.languages.registerCodeLensProvider(JVM_LANGUAGES, beanCodeLensProvider),
    vscode.languages.registerCodeLensProvider(JVM_LANGUAGES, aopCodeLensProvider),
    vscode.languages.registerDefinitionProvider(SPRING_LANGUAGES, defProvider),
    vscode.languages.registerReferenceProvider(SPRING_LANGUAGES, defProvider),
    vscode.languages.registerHoverProvider(SPRING_LANGUAGES, hoverProvider),
    vscode.languages.registerHoverProvider(JVM_HELP_LANGUAGES, jvmHelpHoverProvider),
    vscode.languages.registerInlayHintsProvider(SPRING_LANGUAGES, inlayHintsProvider),
    vscode.languages.registerCompletionItemProvider(SPRING_LANGUAGES, completionProvider, '.', ':', ' ', '{', '"', '@', '#'),
    vscode.languages.registerDocumentSymbolProvider(CONFIG_LANGUAGES, configSymbolProvider),
    vscode.languages.registerDocumentSymbolProvider(JVM_LANGUAGES, jvmOutlineProvider, {
      label: 'Spring Ultimate',
    }),
    vscode.languages.registerDocumentHighlightProvider(CONFIG_LANGUAGES, configHighlightProvider),
    vscode.languages.registerDocumentHighlightProvider(JVM_LANGUAGES, queryHighlightProvider),
    vscode.languages.registerCodeActionsProvider(
      SPRING_LANGUAGES,
      codeActionProvider,
      { providedCodeActionKinds: SpringCodeActionProvider.providedCodeActionKinds }
    ),
    vscode.languages.registerCodeActionsProvider(
      [
        { scheme: 'file', pattern: '**/pom.xml' },
        { scheme: 'file', pattern: '**/build.gradle' },
        { scheme: 'file', pattern: '**/build.gradle.kts' },
      ],
      versionChecker,
      { providedCodeActionKinds: SpringBootVersionChecker.providedCodeActionKinds }
    )
  );

  // Feature-detected native MCP registration for newer VS Code builds & Cursor prompt
  tryRegisterNativeMcpProvider(context);
  void tryOfferCursorMcpAutoConfig(context);

  // Register bottom-panel WebviewView (alongside Terminal, Output, Problems & Debug Console)
  context.subscriptions.push(SpringWorkbenchPanel.registerViewProvider(context, index));

  // Commands (all UI commands route into the single unified SpringWorkbenchPanel)
  context.subscriptions.push(
    vscode.commands.registerCommand('springUltimate.openWorkbench', () => {
      SpringWorkbenchPanel.open(context, index, { section: 'arch', sub: 'graph' });
    }),

    vscode.commands.registerCommand('springUltimate.openJavaPanel', (sub?: 'overview' | 'memory' | 'flags' | 'runtime' | 'jcmd') => {
      SpringWorkbenchPanel.openJavaPanel(context, index, sub ?? 'overview');
    }),

    vscode.commands.registerCommand('springUltimate.openJcmdConsole', () => {
      SpringWorkbenchPanel.openJavaPanel(context, index, 'jcmd');
    }),

    vscode.commands.registerCommand('springUltimate.openJvmMemory', () => {
      SpringWorkbenchPanel.openJavaPanel(context, index, 'memory');
    }),

    vscode.commands.registerCommand('springUltimate.openJvmFlags', () => {
      SpringWorkbenchPanel.openJavaPanel(context, index, 'flags');
    }),

    vscode.commands.registerCommand('springUltimate.captureClassHistogram', () => {
      SpringWorkbenchPanel.captureClassHistogram(context, index);
    }),

    vscode.commands.registerCommand('springUltimate.openActuatorDashboard', () => {
      SpringWorkbenchPanel.open(context, index, { section: 'concurrency', sub: 'health' });
    }),

    vscode.commands.registerCommand('springUltimate.openRequestLifecycle', () => {
      SpringWorkbenchPanel.open(context, index, { section: 'arch', sub: 'request' });
    }),

    vscode.commands.registerCommand('springUltimate.popOutWorkbench', async () => {
      await SpringWorkbenchPanel.popOut(context, index);
    }),

    vscode.commands.registerCommand('springUltimate.enableLiveLogTap', async () => {
      const res = await runtime.enableLiveLogTapForCurrentSession();
      if (res.ok) {
        SpringWorkbenchPanel.openLogs(context, index);
      } else {
        vscode.window.showWarningMessage(res.error || 'Could not attach live JVM log tap.');
      }
    }),

    vscode.commands.registerCommand('springUltimate.showEnhancedStructure', async () => {
      await showEnhancedJvmStructurePicker(jvmOutlineProvider);
    }),

    vscode.commands.registerCommand('springUltimate.openHttpRunner', (arg?: unknown) => {
      SpringWorkbenchPanel.openHttp(context, index, extractEndpoint(arg));
    }),

    vscode.commands.registerCommand('springUltimate.openBurstRunner', (arg?: unknown) => {
      SpringWorkbenchPanel.openHttp(context, index, extractEndpoint(arg), 'burst');
    }),

    vscode.commands.registerCommand('springUltimate.openSseRunner', (arg?: unknown) => {
      SpringWorkbenchPanel.openHttp(context, index, extractEndpoint(arg), 'sse');
    }),

    vscode.commands.registerCommand('springUltimate.copyCurl', async (arg?: unknown) => {
      let ep = extractEndpoint(arg);
      if (!ep) {
        const endpoints = index.getEndpoints();
        if (endpoints.length === 0) {
          vscode.window.showWarningMessage('No Spring HTTP endpoints indexed in this workspace.');
          return;
        }
        const pick = await vscode.window.showQuickPick(
          endpoints.map((e) => ({
            label: `${e.httpMethod} ${e.path}`,
            description: `${e.controllerClass}.${e.methodName}()`,
            ep: e,
          })),
          { placeHolder: 'Select a Spring endpoint to copy as cURL...' }
        );
        if (!pick) return;
        ep = pick.ep;
      }
      const curl = buildCurlCommand(index, ep);
      await vscode.env.clipboard.writeText(curl);
      vscode.window.showInformationMessage(`Copied cURL for ${ep.httpMethod} ${ep.path}`);
    }),

    vscode.commands.registerCommand('springUltimate.refreshIndex', async () => {
      await index.rebuild();
      javaExplorerTree.refresh();
      gutterDecorator.updateAllVisibleEditors();
      diagnosticsManager.refresh();
      versionChecker.refresh();
      vscode.window.setStatusBarMessage('Spring Ultimate: Workspace index refreshed', 2500);
    }),

    vscode.commands.registerCommand('springUltimate.refreshActuator', async () => {
      await actuatorTree.refresh();
      javaExplorerTree.refresh();
    }),

    vscode.commands.registerCommand('springUltimate.toggleActuatorAutoRefresh', () => {
      const enabled = actuatorTree.toggleAutoRefresh();
      vscode.window.showInformationMessage(
        enabled ? 'Live Actuator watch enabled.' : 'Live Actuator watch paused.'
      );
    }),

    vscode.commands.registerCommand('springUltimate.toggleJvmAutoRefresh', () => {
      const enabled = javaExplorerTree.toggleAutoRefresh();
      vscode.window.showInformationMessage(
        enabled ? 'Live JVM watch enabled.' : 'Live JVM watch paused.'
      );
    }),

    ...registerActuatorAndConfigCommands({ context, index, actuatorTree, diagnosticsManager }),
    ...registerNavigationCommands({ index, beansTree, propertiesTree }),
    ...registerMcpConfigCommands(context),

    vscode.commands.registerCommand('springUltimate.openGraphQlRunner', async (op?: GraphQlOperationDef) => {
      let targetOp = op;
      if (!targetOp) {
        const ops = index.getGraphQlModel().operations;
        if (ops.length > 0) {
          const pick = await vscode.window.showQuickPick(
            [
              ...ops.map((o) => ({
                label: `${o.kind}: ${o.operationName}`,
                description: `${o.enclosingClass}.${o.methodName}()`,
                op: o as GraphQlOperationDef | undefined,
              })),
              { label: '$(edit) Custom GraphQL Query', description: 'Open blank GraphQL runner', op: undefined },
            ],
            { placeHolder: 'Select a GraphQL operation to run...' }
          );
          if (!pick) return;
          targetOp = pick.op;
        }
      }
      const opType = targetOp?.kind === 'Mutation' ? 'mutation' : 'query';
      const opName = targetOp?.operationName || 'hello';
      const syntheticEp: SpringEndpoint = {
        id: `GQL:${opName}`,
        httpMethod: 'POST',
        path: '/graphql',
        controllerClass: targetOp?.enclosingClass || 'GraphQL',
        methodName: targetOp?.methodName || opName,
        uri: targetOp?.uri ?? vscode.Uri.file('graphql'),
        line: targetOp?.line ?? 0,
        methodLine: targetOp?.line ?? 0,
        params: [],
      };
      SpringWorkbenchPanel.open(context, index, {
        section: 'http',
        sub: 'single',
        endpoint: syntheticEp,
        httpMode: 'single',
        graphqlQuery: `${opType} {\n  ${opName} {\n    id\n  }\n}`,
      });
    }),

    vscode.commands.registerCommand('springUltimate.runTest', async (className?: string, methodName?: string, debug = false) => {
      const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!wsRoot) return;
      let targetClass = typeof className === 'string' && className.trim() ? className.trim() : undefined;
      if (!targetClass) {
        const suites = index.getTestContextAudit().suites;
        if (suites.length === 0) {
          const activeDoc = vscode.window.activeTextEditor?.document;
          const activeName = activeDoc ? path.basename(activeDoc.uri.fsPath).replace(/\.(java|kt)$/i, '') : '';
          if (activeName && /Test(s)?$/.test(activeName)) {
            targetClass = activeName;
          } else {
            vscode.window.showInformationMessage('No Spring test classes indexed in this workspace.');
            return;
          }
        } else {
          const pick = await vscode.window.showQuickPick(
            suites.map((s) => ({
              label: s.className,
              description: `@${s.sliceKind} (${s.testMethods.length} test${s.testMethods.length === 1 ? '' : 's'})`,
              className: s.className,
            })),
            { placeHolder: 'Select a Spring test class to run...' }
          );
          if (!pick) return;
          targetClass = pick.className;
        }
      }
      const exists = async (p: string): Promise<boolean> => {
        try {
          await fs.promises.access(p);
          return true;
        } catch {
          return false;
        }
      };
      const hasMvn = await exists(path.join(wsRoot, 'pom.xml'));
      const testArg = methodName ? `${targetClass}#${methodName}` : targetClass;
      let cmd: string;
      if (hasMvn) {
        const mvnBin = (await exists(path.join(wsRoot, 'mvnw'))) ? './mvnw' : 'mvn';
        cmd = `${mvnBin} test -Dtest=${testArg}${debug ? ' -Dmaven.surefire.debug' : ''}`;
      } else {
        const gradleBin = (await exists(path.join(wsRoot, 'gradlew'))) ? './gradlew' : 'gradle';
        const gTarget = methodName ? `${targetClass}.${methodName}` : targetClass;
        cmd = `${gradleBin} test --tests "${gTarget}"${debug ? ' --debug-jvm' : ''}`;
      }
      const term = vscode.window.createTerminal({ name: `Spring Test: ${testArg}`, cwd: wsRoot });
      term.show(true);
      term.sendText(cmd, true);
    }),

    vscode.commands.registerCommand('springUltimate.openBeanGraph', (focusBean?: string) => {
      SpringWorkbenchPanel.openBeanGraph(context, index, typeof focusBean === 'string' ? focusBean : undefined);
    }),

    vscode.commands.registerCommand('springUltimate.popOutBeanGraph', async (focusBean?: string) => {
      await SpringWorkbenchPanel.popOut(context, index, {
        section: 'arch',
        sub: 'graph',
        focusBean: typeof focusBean === 'string' ? focusBean : undefined,
      });
    }),

    vscode.commands.registerCommand('springUltimate.navigateInterBean', async () => {
      await openInterBeanNavigator(index);
    }),

    vscode.commands.registerCommand('springUltimate.gutterAction', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const doc = editor.document;
      const line = editor.selection.active.line;

      if (doc.languageId === 'java' || doc.languageId === 'kotlin') {
        // 1. Endpoint on current line (or method line right below annotation) -> Open HTTP Workbench
        const ep = index
          .getEndpointsForFile(doc.uri)
          .find((e) => e.line === line || e.methodLine === line);
        if (ep) {
          SpringWorkbenchPanel.openHttp(context, index, ep, undefined, true);
          return;
        }

        // 2. Property usage on current line -> Jump to application.yml / .properties
        const pu = index.getPropertyUsagesForFile(doc.uri).find((u) => u.line === line);
        if (pu) {
          const defs =
            pu.kind === 'configProperties'
              ? index.getPropertiesByPrefix(pu.key)
              : index.getPropertyDefinitions(pu.key);
          if (defs.length > 0) {
            await vscode.commands.executeCommand(
              'springUltimate.jumpToLocation',
              defs[0].uri,
              defs[0].line,
              defs[0].startCol
            );
            return;
          }
        }

        // 3. Injected bean on current line -> Jump to target bean definition
        const injs = index.getInjectionsForFile(doc.uri).filter((i) => i.line === line);
        if (injs.length > 0) {
          const col = editor.selection.active.character;
          const chosenInj = injs.find((i) => col >= i.startCol && col <= i.endCol) ?? injs[0];
          const targets = index.getBeanByTypeOrName(chosenInj.targetType, chosenInj.qualifier);
          if (targets.length === 1) {
            await vscode.commands.executeCommand(
              'springUltimate.jumpToLocation',
              targets[0].uri,
              targets[0].line,
              targets[0].col
            );
            return;
          } else if (targets.length > 1) {
            const pick = await vscode.window.showQuickPick(
              targets.map((t) => ({ label: t.typeName, description: `@${t.stereotype}`, bean: t })),
              { placeHolder: `Choose bean for ${chosenInj.targetType}...` }
            );
            if (pick) {
              await vscode.commands.executeCommand(
                'springUltimate.jumpToLocation',
                pick.bean.uri,
                pick.bean.line,
                pick.bean.col
              );
              return;
            }
          }
        }

        // 4. Bean declaration (or anywhere in a bean) -> Open Inter-Bean Navigator
        await openInterBeanNavigator(index);
        return;
      }

      if (index.isSpringConfigFile(doc.uri)) {
        const prop = index.getPropertiesForFile(doc.uri).find((p) => p.line === line);
        if (prop) {
          const usages = index.getPropertyUsages(prop.key);
          if (usages.length === 1) {
            await vscode.commands.executeCommand(
              'springUltimate.jumpToLocation',
              usages[0].uri,
              usages[0].line,
              usages[0].startCol
            );
            return;
          } else if (usages.length > 1) {
            const pick = await vscode.window.showQuickPick(
              usages.map((u) => ({
                label: `${u.enclosingClass}:${u.line + 1}`,
                description: u.kind,
                usage: u,
              })),
              { placeHolder: `Java usages of '${prop.key}'...` }
            );
            if (pick) {
              await vscode.commands.executeCommand(
                'springUltimate.jumpToLocation',
                pick.usage.uri,
                pick.usage.line,
                pick.usage.startCol
              );
            }
          }
        }
      }
    }),

    vscode.commands.registerCommand('springUltimate.showBeanConsumers', async (bean?: SpringBeanDef) => {
      let target = bean;
      if (!target) {
        const beans = index.getBeans();
        if (beans.length === 0) {
          vscode.window.showInformationMessage('No Spring beans indexed in this workspace.');
          return;
        }
        const pick = await vscode.window.showQuickPick(
          beans.map((b) => ({
            label: b.typeName,
            description: `@${b.stereotype} • ${b.packageName}`,
            bean: b,
          })),
          { placeHolder: 'Select a Spring bean to see beans injecting it...' }
        );
        if (!pick) return;
        target = pick.bean;
      }
      await pickBeanConsumers(index, target);
    }),

    vscode.commands.registerCommand('springUltimate.showBeanDependencies', async (bean?: SpringBeanDef) => {
      let target = bean;
      if (!target) {
        const beans = index.getBeans();
        if (beans.length === 0) {
          vscode.window.showInformationMessage('No Spring beans indexed in this workspace.');
          return;
        }
        const pick = await vscode.window.showQuickPick(
          beans.map((b) => ({
            label: b.typeName,
            description: `@${b.stereotype} • ${b.packageName}`,
            bean: b,
          })),
          { placeHolder: 'Select a Spring bean to inspect its injected dependencies...' }
        );
        if (!pick) return;
        target = pick.bean;
      }
      await pickBeanDependencies(index, target);
    }),

    vscode.commands.registerCommand('springUltimate.showPropertyUsages', async (propKey?: string) => {
      let targetKey = typeof propKey === 'string' && propKey.trim() ? propKey.trim() : undefined;
      if (!targetKey) {
        const keys = [...new Set(index.getAllPropertyUsages().map((u) => u.key))].sort();
        if (keys.length === 0) {
          vscode.window.showInformationMessage('No Spring property usages indexed in this workspace.');
          return;
        }
        const pick = await vscode.window.showQuickPick(keys, {
          placeHolder: 'Select a Spring property key to inspect usages...',
        });
        if (!pick) return;
        targetKey = pick;
      }
      const usages = index.getPropertyUsages(targetKey);
      if (usages.length === 1) {
        await vscode.commands.executeCommand(
          'springUltimate.jumpToLocation',
          usages[0].uri,
          usages[0].line,
          usages[0].startCol
        );
        return;
      }
      if (usages.length > 1) {
        const pick = await vscode.window.showQuickPick(
          usages.map((u) => ({
            label: `${u.enclosingClass}:${u.line + 1}`,
            description: u.kind,
            usage: u,
          })),
          { placeHolder: `Usages of '${targetKey}'...` }
        );
        if (pick) {
          await vscode.commands.executeCommand(
            'springUltimate.jumpToLocation',
            pick.usage.uri,
            pick.usage.line,
            pick.usage.startCol
          );
        }
      }
    }),

    vscode.commands.registerCommand('springUltimate.openLogExplorer', () => {
      SpringWorkbenchPanel.openLogs(context, index);
    }),

    vscode.commands.registerCommand('springUltimate.openDependenciesExplorer', (focusLibId?: string) => {
      SpringWorkbenchPanel.openDependencies(context, index, typeof focusLibId === 'string' ? focusLibId : undefined);
    }),

    vscode.commands.registerCommand('springUltimate.openStackDetective', (rawTrace?: string) => {
      SpringWorkbenchPanel.openStackDetective(context, index, typeof rawTrace === 'string' ? rawTrace : undefined);
    }),

    vscode.commands.registerCommand(
      'springUltimate.openVisualizer',
      (tab?: VisualizerTab) => {
        SpringWorkbenchPanel.openVisualizer(context, index, tab ?? 'architecture');
      }
    ),

    vscode.commands.registerCommand('springUltimate.openMagicVisualizer', () => {
      SpringWorkbenchPanel.openVisualizer(context, index, 'magic');
    }),

    vscode.commands.registerCommand('springUltimate.openConcurrencyVisualizer', () => {
      SpringWorkbenchPanel.openVisualizer(context, index, 'concurrency');
    }),

    vscode.commands.registerCommand('springUltimate.openMemoryVisualizer', () => {
      SpringWorkbenchPanel.openVisualizer(context, index, 'memory');
    }),

    vscode.commands.registerCommand('springUltimate.exportOpenApi', async () => {
      const eps = index.getEndpoints();
      const appName =
        index.resolveProperty('spring.application.name') ||
        index.getSpringBootApps()[0]?.className ||
        'Spring Boot API';
      const yaml = exportEndpointsToOpenApiYaml(
        appName,
        index.getBaseUrl(),
        eps.map((ep) => ({
          httpMethod: ep.httpMethod,
          path: ep.path,
          controllerClass: ep.controllerClass,
          methodName: ep.methodName,
          params: ep.params,
          requestBodyType: ep.requestBodyType,
          sampleBody: ep.requestBodyType
            ? (index.generateSampleJsonForType(ep.requestBodyType) as Record<string, unknown>)
            : undefined,
        }))
      );
      const doc = await vscode.workspace.openTextDocument({ content: yaml, language: 'yaml' });
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
    }),

    vscode.commands.registerCommand('springUltimate.exportHttpCollection', async () => {
      const eps = index.getEndpoints();
      const appName =
        index.resolveProperty('spring.application.name') ||
        index.getSpringBootApps()[0]?.className ||
        'Spring Boot API';
      const httpText = exportEndpointsToHttpCollection(
        appName,
        index.getBaseUrl(),
        eps.map((ep) => ({
          httpMethod: ep.httpMethod,
          path: ep.path,
          controllerClass: ep.controllerClass,
          methodName: ep.methodName,
          params: ep.params,
          requestBodyType: ep.requestBodyType,
          sampleBody: ep.requestBodyType
            ? (index.generateSampleJsonForType(ep.requestBodyType) as Record<string, unknown>)
            : undefined,
        }))
      );
      const doc = await vscode.workspace.openTextDocument({ content: httpText, language: 'http' });
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
    }),

    vscode.commands.registerCommand('springUltimate.showProfileDiff', () => {
      SpringWorkbenchPanel.open(context, index, { section: 'magic', sub: 'profileDiff' });
    }),

    vscode.commands.registerCommand('springUltimate.showStartupBreakdown', () => {
      SpringWorkbenchPanel.openStartupBreakdown(context, index);
    }),

    vscode.commands.registerCommand(
      'springUltimate.openInterviewPrep',
      (sub?: 'workspace' | 'bank' | 'lifecycle' | 'jvmlab') => {
        SpringWorkbenchPanel.openInterviewPrep(context, index, sub ?? 'workspace');
      }
    ),

    vscode.commands.registerCommand('springUltimate.runSpringApp', async (node?: ServiceTreeNode) => {
      await servicesTree.runSpringBootApp(node?.payload?.app ?? index.getSpringBootApps()[0]);
    }),

    vscode.commands.registerCommand('springUltimate.stopSpringApp', (node?: ServiceTreeNode) => {
      servicesTree.stopSpringBootApp(node?.payload?.app ?? index.getSpringBootApps()[0]);
    }),

    vscode.commands.registerCommand('springUltimate.attachRunningApp', async () => {
      await runtime.showAttachPicker();
      if (runtime.getSession().source !== 'idle') {
        SpringWorkbenchPanel.openLogs(context, index);
      }
    }),

    vscode.commands.registerCommand('springUltimate.restartInAttachedTerminal', async () => {
      await runtime.stopForAttachedRestart();
      await servicesTree.runSpringBootApp(index.getSpringBootApps()[0], { forceStart: true });
      SpringWorkbenchPanel.openLogs(context, index);
    }),

    vscode.commands.registerCommand('springUltimate.focusSpringTerminal', () => {
      runtime.focusActiveTerminal();
    }),

    vscode.commands.registerCommand('springUltimate.composeUp', (node?: ServiceTreeNode) => {
      const cf = node?.payload?.composeFile ?? index.getComposeFiles()[0];
      if (cf) servicesTree.runComposeCommand(cf, 'up');
    }),

    vscode.commands.registerCommand('springUltimate.composeDown', (node?: ServiceTreeNode) => {
      const cf = node?.payload?.composeFile ?? index.getComposeFiles()[0];
      if (cf) servicesTree.runComposeCommand(cf, 'down');
    }),

    vscode.commands.registerCommand('springUltimate.composeServiceStart', (node?: ServiceTreeNode) => {
      if (node?.payload?.composeFile && node.payload.composeService) {
        servicesTree.runComposeCommand(node.payload.composeFile, 'startService', node.payload.composeService.name);
      }
    }),

    vscode.commands.registerCommand('springUltimate.composeServiceStop', (node?: ServiceTreeNode) => {
      if (node?.payload?.composeFile && node.payload.composeService) {
        servicesTree.runComposeCommand(node.payload.composeFile, 'stopService', node.payload.composeService.name);
      }
    }),

    vscode.commands.registerCommand('springUltimate.composeServiceLogs', (node?: ServiceTreeNode) => {
      if (node?.payload?.composeFile && node.payload.composeService) {
        servicesTree.runComposeCommand(node.payload.composeFile, 'logsService', node.payload.composeService.name);
      }
    })
  );

  // Non-blocking background workspace index so extension activation completes in <5ms
  void index.rebuild().then(() => {
    gutterDecorator.updateAllVisibleEditors();
    diagnosticsManager.refresh();
    versionChecker.refresh();
  });
}

export function deactivate(): void {
  // Cleaned up via context.subscriptions
}
