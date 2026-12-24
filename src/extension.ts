import * as vscode from 'vscode';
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
import { ActuatorNode, ActuatorTreeProvider } from './actuator/actuatorTreeProvider';
import { evictActuatorCache, setLiveLogLevel } from './actuator/actuatorClient';
import type { GraphQlOperationDef } from './index/graphqlParser';
import { FEATURE_CATALOG, FeatureFlagMode } from './config/featureFlags';
import { SpringGutterDecorator } from './navigation/springGutterDecorator';
import { SpringDefinitionProvider } from './navigation/springDefinitionProvider';
import { SpringHoverProvider } from './navigation/springHoverProvider';
import { BeansTreeProvider, BeanFilterMode } from './navigation/beansTreeProvider';
import { openActualBeanClass } from './navigation/openClassNavigator';
import type { AutoCreatedBeanDef } from './index/autoBeansCatalog';
import { PropertiesTreeProvider, PropertyCopyFormat, PropertyFilterMode } from './navigation/propertiesTreeProvider';
import { SpringInlayHintsProvider } from './navigation/springInlayHintsProvider';
import { SpringCompletionProvider } from './navigation/springCompletionProvider';
import {
  SpringConfigDocumentHighlightProvider,
  SpringConfigDocumentSymbolProvider,
} from './navigation/springConfigLanguageProviders';
import { SpringModulithDecorationProvider } from './navigation/modulithDecorationProvider';
import {
  AdvisableMethodDef,
  AopAdviceDef,
  SpringAopCodeLensProvider,
} from './navigation/springAopNavigator';
import { SpringQueryDocumentHighlightProvider } from './navigation/springQueryNavigator';
import {
  addPropertyToConfigFile,
  SpringCodeActionProvider,
  SpringDiagnosticsManager,
} from './diagnostics/springDiagnostics';
import { SpringBootVersionChecker } from './diagnostics/springVersionChecker';
import { ServicesTreeProvider, ServiceTreeNode } from './services/servicesTreeProvider';
import { SpringRuntimeSessionManager, RuntimeSessionInfo } from './runtime/springRuntimeManager';
import { SpringWorkbenchPanel } from './workbench/springWorkbenchPanel';
import { writeTempArtifact } from './utils/tempFileStore';
import { VisualizerTab } from './workbench/workbenchTypes';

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

function extractEndpoint(arg: unknown): SpringEndpoint | undefined {
  if (!arg) return undefined;
  if (arg instanceof EndpointTreeItem) return arg.endpoint;
  if (typeof arg === 'object' && 'httpMethod' in arg && 'path' in arg) {
    return arg as SpringEndpoint;
  }
  return undefined;
}

async function writeMergedMcpJson(
  target: vscode.Uri,
  rootKey: 'servers' | 'mcpServers',
  entry: Record<string, unknown>
): Promise<void> {
  let existing: Record<string, unknown> = {};
  try {
    const raw = await vscode.workspace.fs.readFile(target);
    const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    // File does not exist or is invalid JSON; start fresh
  }
  const prevBucket =
    existing[rootKey] && typeof existing[rootKey] === 'object' && !Array.isArray(existing[rootKey])
      ? (existing[rootKey] as Record<string, unknown>)
      : {};
  const merged = {
    ...existing,
    [rootKey]: {
      ...prevBucket,
      'spring-ultimate': entry,
    },
  };
  await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(merged, null, 2) + '\n', 'utf8'));
}

function tryRegisterNativeMcpProvider(context: vscode.ExtensionContext): void {
  try {
    const lmAny = (vscode as unknown as { lm?: Record<string, unknown> }).lm;
    const McpStdioCtor = (
      vscode as unknown as {
        McpStdioServerDefinition?: new (
          label: string,
          command: string,
          args?: string[],
          env?: Record<string, string | number | null>,
          version?: string
        ) => unknown;
      }
    ).McpStdioServerDefinition;
    if (lmAny && typeof lmAny.registerMcpServerDefinitionProvider === 'function' && McpStdioCtor) {
      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      const didChange = new vscode.EventEmitter<void>();
      const disposable = (
        lmAny.registerMcpServerDefinitionProvider as (
          id: string,
          provider: {
            onDidChangeMcpServerDefinitions?: vscode.Event<void>;
            provideMcpServerDefinitions: () => unknown[];
          }
        ) => vscode.Disposable
      )('springUltimate.mcp', {
        onDidChangeMcpServerDefinitions: didChange.event,
        provideMcpServerDefinitions: () => {
          const enabled = vscode.workspace
            .getConfiguration('springUltimate')
            .get<boolean>('autoConfigureMcp', true);
          if (!enabled) return [];
          const wsPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
          return [
            new McpStdioCtor(
              'Spring Ultimate MCP',
              process.execPath,
              [mcpScript, '--workspace', wsPath],
              { ELECTRON_RUN_AS_NODE: '1' },
              '1.0.0'
            ),
          ];
        },
      });
      context.subscriptions.push(
        didChange,
        disposable,
        vscode.workspace.onDidChangeWorkspaceFolders(() => didChange.fire()),
        vscode.workspace.onDidChangeConfiguration((e) => {
          if (e.affectsConfiguration('springUltimate.autoConfigureMcp')) {
            didChange.fire();
          }
        })
      );
    }
  } catch {
    // Gracefully skip on VS Code forks/versions without vscode.lm MCP registration API
  }
}

async function tryOfferCursorMcpAutoConfig(context: vscode.ExtensionContext): Promise<void> {
  try {
    if (!vscode.env.appName.toLowerCase().includes('cursor')) return;
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('autoConfigureMcp', true);
    if (!enabled) return;
    if (context.globalState.get<boolean>('springUltimate.cursorMcpPromptDismissed', false)) return;
    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    if (!wsFolder) return;

    const cursorMcpUri = vscode.Uri.joinPath(wsFolder.uri, '.cursor', 'mcp.json');
    try {
      const raw = await vscode.workspace.fs.readFile(cursorMcpUri);
      const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as {
        mcpServers?: Record<string, unknown>;
      };
      if (parsed?.mcpServers?.['spring-ultimate']) return;
    } catch {
      // Not configured yet
    }

    const choice = await vscode.window.showInformationMessage(
      'Spring Ultimate detected Cursor. Auto-configure the 19-tool Spring MCP server in .cursor/mcp.json?',
      'Configure .cursor/mcp.json',
      "Don't Ask Again"
    );
    if (choice === 'Configure .cursor/mcp.json') {
      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      await writeMergedMcpJson(cursorMcpUri, 'mcpServers', {
        command: 'node',
        args: [mcpScript, '--workspace', wsFolder.uri.fsPath],
      });
      vscode.window.showInformationMessage('Configured Spring Ultimate MCP server in .cursor/mcp.json.');
    } else if (choice === "Don't Ask Again") {
      await context.globalState.update('springUltimate.cursorMcpPromptDismissed', true);
    }
  } catch {
    // Non-blocking best-effort helper
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const index = new SpringIndex();
  const runtime = new SpringRuntimeSessionManager(index);
  SpringWorkbenchPanel.setRuntimeManager(runtime);

  const endpointsTree = new EndpointsTreeProvider(index);
  const actuatorTree = new ActuatorTreeProvider(index, runtime);
  const servicesTree = new ServicesTreeProvider(index, runtime);
  const beansTree = new BeansTreeProvider(index);
  const propertiesTree = new PropertiesTreeProvider(index);
  const codeLensProvider = new EndpointCodeLensProvider(index);
  const beanCodeLensProvider = new BeanCodeLensProvider(index);
  const aopCodeLensProvider = new SpringAopCodeLensProvider(index);
  const queryHighlightProvider = new SpringQueryDocumentHighlightProvider();
  const gutterDecorator = new SpringGutterDecorator(context.extensionUri, index);
  const defProvider = new SpringDefinitionProvider(index);
  const hoverProvider = new SpringHoverProvider(index);
  const inlayHintsProvider = new SpringInlayHintsProvider(index);
  const completionProvider = new SpringCompletionProvider(index);
  const configSymbolProvider = new SpringConfigDocumentSymbolProvider(index);
  const configHighlightProvider = new SpringConfigDocumentHighlightProvider(index);
  const modulithDecorationProvider = new SpringModulithDecorationProvider(index);
  const diagnosticsManager = new SpringDiagnosticsManager(index);
  const versionChecker = new SpringBootVersionChecker(context, index);
  const codeActionProvider = new SpringCodeActionProvider(index);

  // Status bar active Spring profile switcher
  const profileStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 90);
  profileStatusBar.command = 'springUltimate.switchProfile';
  profileStatusBar.tooltip = 'Spring Ultimate: Click to switch active Spring profile';
  const updateProfileBar = () => {
    const modLabel = index.getActiveModuleLabel();
    profileStatusBar.text = `$(layers) Spring: ${index.getActiveProfile()}${modLabel ? ` • ${modLabel}` : ''}`;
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

  context.subscriptions.push(
    index,
    runtime,
    actuatorTree,
    gutterDecorator,
    modulithDecorationProvider,
    diagnosticsManager,
    versionChecker,
    beanCodeLensProvider,
    aopCodeLensProvider,
    inlayHintsProvider,
    profileStatusBar,
    runtimeStatusBar,
    index.onDidChange(updateProfileBar),
    runtime.onDidSessionChange(updateRuntimeBar),
    vscode.window.registerTreeDataProvider('springUltimate.endpoints', endpointsTree),
    vscode.window.registerTreeDataProvider('springUltimate.actuator', actuatorTree),
    vscode.window.registerTreeDataProvider('springUltimate.services', servicesTree),
    vscode.window.registerTreeDataProvider('springUltimate.beans', beansTree),
    vscode.window.registerTreeDataProvider('springUltimate.properties', propertiesTree),
    vscode.window.registerFileDecorationProvider(modulithDecorationProvider),
    vscode.languages.registerCodeLensProvider(JVM_LANGUAGES, codeLensProvider),
    vscode.languages.registerCodeLensProvider(JVM_LANGUAGES, beanCodeLensProvider),
    vscode.languages.registerCodeLensProvider(JVM_LANGUAGES, aopCodeLensProvider),
    vscode.languages.registerDefinitionProvider(SPRING_LANGUAGES, defProvider),
    vscode.languages.registerReferenceProvider(SPRING_LANGUAGES, defProvider),
    vscode.languages.registerHoverProvider(SPRING_LANGUAGES, hoverProvider),
    vscode.languages.registerInlayHintsProvider(SPRING_LANGUAGES, inlayHintsProvider),
    vscode.languages.registerCompletionItemProvider(SPRING_LANGUAGES, completionProvider, '.', ':', ' ', '{', '"', '@', '#'),
    vscode.languages.registerDocumentSymbolProvider(CONFIG_LANGUAGES, configSymbolProvider),
    vscode.languages.registerDocumentHighlightProvider(CONFIG_LANGUAGES, configHighlightProvider),
    vscode.languages.registerDocumentHighlightProvider(JVM_LANGUAGES, queryHighlightProvider),
    vscode.languages.registerCodeActionsProvider(
      { language: 'java', scheme: 'file' },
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

  // Commands (all UI commands route into the single unified SpringWorkbenchPanel)
  context.subscriptions.push(
    vscode.commands.registerCommand('springUltimate.openWorkbench', () => {
      SpringWorkbenchPanel.open(context, index, { section: 'arch', sub: 'graph' });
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
      const ep = extractEndpoint(arg);
      if (!ep) {
        vscode.window.showWarningMessage('Select a Spring endpoint to copy as cURL.');
        return;
      }
      const curl = buildCurlCommand(index, ep);
      await vscode.env.clipboard.writeText(curl);
      vscode.window.showInformationMessage(`Copied cURL for ${ep.httpMethod} ${ep.path}`);
    }),

    vscode.commands.registerCommand('springUltimate.refreshIndex', async () => {
      await index.rebuild();
      gutterDecorator.updateAllVisibleEditors();
      diagnosticsManager.refresh();
      versionChecker.refresh();
      vscode.window.setStatusBarMessage('Spring Ultimate: Workspace index refreshed', 2500);
    }),

    vscode.commands.registerCommand('springUltimate.refreshActuator', async () => {
      await actuatorTree.refresh();
    }),

    vscode.commands.registerCommand('springUltimate.toggleActuatorAutoRefresh', () => {
      const enabled = actuatorTree.toggleAutoRefresh();
      vscode.window.showInformationMessage(
        enabled ? 'Spring Actuator auto-refresh enabled.' : 'Spring Actuator auto-refresh paused.'
      );
    }),

    vscode.commands.registerCommand('springUltimate.setBaseUrl', async () => {
      const current = index.getBaseUrl();
      const input = await vscode.window.showInputBox({
        prompt: 'Spring Boot Base URL (leave empty to auto-detect from application.yml)',
        value: current,
        placeHolder: 'http://localhost:8080',
      });
      if (input === undefined) return;
      index.setRuntimeBaseUrl(input);
      await actuatorTree.refresh();
      vscode.window.showInformationMessage(`Spring Ultimate Base URL: ${index.getBaseUrl()}`);
    }),

    vscode.commands.registerCommand('springUltimate.setActuatorAuth', async () => {
      const input = await vscode.window.showInputBox({
        prompt: 'Authorization header for secured Actuator endpoints (e.g. "Bearer <token>" or "Basic <base64>"). Leave empty to clear.',
        password: true,
        placeHolder: 'Bearer eyJhbGciOi...',
      });
      if (input === undefined) return;
      const trimmed = input.trim();
      if (trimmed) {
        await context.secrets.store('springUltimate.actuatorAuthHeader', trimmed);
        index.setRuntimeActuatorAuthHeader(trimmed);
        vscode.window.showInformationMessage('Saved Actuator Authorization header securely in IDE SecretStorage.');
      } else {
        await context.secrets.delete('springUltimate.actuatorAuthHeader');
        index.setRuntimeActuatorAuthHeader(undefined);
        vscode.window.showInformationMessage('Cleared Actuator Authorization header.');
      }
      await actuatorTree.refresh();
    }),

    vscode.commands.registerCommand('springUltimate.switchProfile', async () => {
      const profiles = index.getAvailableProfiles();
      const picks = [
        ...profiles.map((p) => ({
          label: p,
          description: p === index.getActiveProfile() ? '(active)' : undefined,
        })),
        { label: '$(add) Custom profile...', description: 'Enter a profile name manually' },
      ];
      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Select active Spring profile (updates hovers, inlay hints, and Spring Boot run)',
      });
      if (!chosen) return;
      let target = chosen.label;
      if (target.startsWith('$(add)')) {
        const custom = await vscode.window.showInputBox({
          prompt: 'Enter Spring profile name',
          placeHolder: 'dev, local, json, prod',
        });
        if (!custom) return;
        target = custom.trim();
      }
      index.setActiveProfile(target);
      diagnosticsManager.refresh();
      vscode.window.showInformationMessage(`Spring Ultimate active profile set to '${index.getActiveProfile()}'.`);
    }),

    vscode.commands.registerCommand('springUltimate.selectModule', async () => {
      const modules = index.getAvailableModules();
      const current = index.getActiveModuleDir();
      const picks = [
        { label: '$(folder) All Modules (Workspace Default)', description: !current ? '(active)' : undefined, dir: undefined as string | undefined },
        ...modules.map((m) => ({
          label: `$(package) ${m.name}`,
          description: `${m.appClass ? m.appClass + ' ' : ''}${current === m.dir ? '(active)' : ''}`.trim(),
          dir: m.dir as string | undefined,
        })),
      ];
      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Select active Spring Maven/Gradle module (scopes port, Actuator URL, properties & Run)',
      });
      if (!chosen) return;
      index.setActiveModuleDir(chosen.dir);
      diagnosticsManager.refresh();
      await actuatorTree.refresh();
      vscode.window.showInformationMessage(
        chosen.dir
          ? `Spring Ultimate active module set to '${index.getActiveModuleLabel()}' (${index.getBaseUrl()}).`
          : `Spring Ultimate scoped to workspace default (${index.getBaseUrl()}).`
      );
    }),

    vscode.commands.registerCommand('springUltimate.configureFeatures', async () => {
      const statusList = index.getFeatureStatus();
      const picks = [
        ...statusList.map((f) => {
          const badge =
            f.mode === 'off'
              ? 'OFF (disabled)'
              : f.mode === 'on'
                ? 'ON (forced)'
                : f.detected
                  ? 'AUTO • DETECTED'
                  : 'AUTO • IDLE';
          return {
            label: `${f.active ? '$(pass-filled)' : '$(circle-outline)'} ${f.label}`,
            description: badge,
            detail: f.description,
            featureKey: f.key,
            currentMode: f.mode,
          };
        }),
        {
          label: '$(settings-gear) Open All Spring Ultimate Feature Settings in UI…',
          description: 'settings.json / VS Code Settings',
          detail: 'Edit springUltimate.features.* directly in Settings',
          featureKey: undefined,
          currentMode: undefined,
        },
      ];

      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Spring Ultimate Feature Flags — features in AUTO mode stay idle until detected in your project',
      });
      if (!chosen) return;
      if (!chosen.featureKey) {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'springUltimate.features');
        return;
      }

      const meta = FEATURE_CATALOG.find((m) => m.key === chosen.featureKey);
      if (!meta) return;

      const modePick = await vscode.window.showQuickPick(
        [
          {
            label: 'auto',
            description: chosen.currentMode === 'auto' ? '(current) Enable only when detected in workspace' : 'Enable only when detected in workspace',
            mode: 'auto' as FeatureFlagMode,
          },
          {
            label: 'off',
            description: chosen.currentMode === 'off' ? '(current) Completely disable parsing, diagnostics & UI' : 'Completely disable parsing, diagnostics & UI',
            mode: 'off' as FeatureFlagMode,
          },
          {
            label: 'on',
            description: chosen.currentMode === 'on' ? '(current) Always keep enabled' : 'Always keep enabled',
            mode: 'on' as FeatureFlagMode,
          },
        ],
        { placeHolder: `Set mode for ${meta.label}` }
      );
      if (!modePick) return;

      const cfg = vscode.workspace.getConfiguration('springUltimate');
      await cfg.update(meta.settingKey, modePick.mode, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Spring Ultimate: '${meta.label}' set to '${modePick.mode}'.`);
    }),

    vscode.commands.registerCommand('springUltimate.evictActuatorCache', async (cacheOrNode?: string | ActuatorNode) => {
      const cacheName =
        typeof cacheOrNode === 'string'
          ? cacheOrNode
          : cacheOrNode instanceof ActuatorNode
            ? cacheOrNode.cacheName
            : undefined;
      const res = await evictActuatorCache(
        index.getActuatorBaseUrl(),
        cacheName,
        index.getActuatorAuthHeader()
      );
      if (res.ok) {
        vscode.window.showInformationMessage(
          cacheName ? `Evicted Spring cache '${cacheName}'.` : 'Evicted all Spring caches.'
        );
        await actuatorTree.refresh();
      } else {
        vscode.window.showErrorMessage(
          `Failed to evict cache${cacheName ? ` '${cacheName}'` : ''}: ${res.error}. Ensure 'caches' is exposed in Actuator.`
        );
      }
    }),

    vscode.commands.registerCommand('springUltimate.openGraphQlRunner', (op?: GraphQlOperationDef) => {
      const opType = op?.kind === 'Mutation' ? 'mutation' : 'query';
      const opName = op?.operationName || 'hello';
      const syntheticEp: SpringEndpoint = {
        id: `GQL:${opName}`,
        httpMethod: 'POST',
        path: '/graphql',
        controllerClass: op?.enclosingClass || 'GraphQL',
        methodName: op?.methodName || opName,
        uri: op?.uri ?? vscode.Uri.file('graphql'),
        line: op?.line ?? 0,
        methodLine: op?.line ?? 0,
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

    vscode.commands.registerCommand('springUltimate.runTest', (className: string, methodName?: string, debug = false) => {
      const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!wsRoot || !className) return;
      const fs = require('fs') as typeof import('fs');
      const hasMvn = fs.existsSync(path.join(wsRoot, 'pom.xml'));
      const testArg = methodName ? `${className}#${methodName}` : className;
      let cmd: string;
      if (hasMvn) {
        const mvnBin = fs.existsSync(path.join(wsRoot, 'mvnw')) ? './mvnw' : 'mvn';
        cmd = `${mvnBin} test -Dtest=${testArg}${debug ? ' -Dmaven.surefire.debug' : ''}`;
      } else {
        const gradleBin = fs.existsSync(path.join(wsRoot, 'gradlew')) ? './gradlew' : 'gradle';
        const gTarget = methodName ? `${className}.${methodName}` : className;
        cmd = `${gradleBin} test --tests "${gTarget}"${debug ? ' --debug-jvm' : ''}`;
      }
      const term = vscode.window.createTerminal({ name: `Spring Test: ${testArg}`, cwd: wsRoot });
      term.show(true);
      term.sendText(cmd, true);
    }),

    vscode.commands.registerCommand(
      'springUltimate.setLiveLogLevel',
      async (loggerOrNode?: string | ActuatorNode, currentLevel?: string) => {
        let loggerName: string | undefined;
        if (typeof loggerOrNode === 'string') {
          loggerName = loggerOrNode;
        } else if (loggerOrNode instanceof ActuatorNode && loggerOrNode.loggerName) {
          loggerName = loggerOrNode.loggerName;
        } else {
          loggerName = await vscode.window.showInputBox({
            prompt: 'Logger name (e.g. ROOT or com.example.app)',
            value: 'ROOT',
          });
        }
        if (!loggerName) return;

        const levels = ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'OFF', 'RESET (inherit)'];
        const picked = await vscode.window.showQuickPick(
          levels.map((l) => ({
            label: l,
            description: l === currentLevel ? '(current)' : undefined,
          })),
          { placeHolder: `Set live log level for ${loggerName} (no restart needed)` }
        );
        if (!picked) return;

        const targetLevel = picked.label.startsWith('RESET') ? null : picked.label;
        const res = await setLiveLogLevel(
          index.getActuatorBaseUrl(),
          loggerName,
          targetLevel,
          index.getActuatorAuthHeader()
        );
        if (res.ok) {
          vscode.window.showInformationMessage(
            `Updated live logger '${loggerName}' -> ${targetLevel ?? 'INHERITED'}.`
          );
          await actuatorTree.refresh();
        } else {
          vscode.window.showErrorMessage(
            `Failed to update logger '${loggerName}': ${res.error}. Ensure 'loggers' is exposed in management.endpoints.web.exposure.include.`
          );
        }
      }
    ),

    vscode.commands.registerCommand('springUltimate.captureThreadDump', async () => {
      await SpringWorkbenchPanel.captureAndVisualizeThreadDump(context, index);
    }),

    vscode.commands.registerCommand('springUltimate.inspectActuatorJson', (node?: ActuatorNode) => {
      if (!node?.inspectPayload) return;
      SpringWorkbenchPanel.inspectActuatorPayload(
        context,
        index,
        node.inspectPayload.title,
        node.inspectPayload.data
      );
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
      if (bean) await pickBeanConsumers(index, bean);
    }),

    vscode.commands.registerCommand('springUltimate.showBeanDependencies', async (bean?: SpringBeanDef) => {
      if (bean) await pickBeanDependencies(index, bean);
    }),

    vscode.commands.registerCommand('springUltimate.showPropertyUsages', async (propKey?: string) => {
      if (!propKey) return;
      const usages = index.getPropertyUsages(propKey);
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
          { placeHolder: `Usages of '${propKey}'...` }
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
    }),

    vscode.commands.registerCommand('springUltimate.openExternalUrl', async (url?: string) => {
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
    }),

    vscode.commands.registerCommand('springUltimate.addMissingProperty', async (key: string, cfgUri: vscode.Uri) => {
      await addPropertyToConfigFile(key, cfgUri);
    }),

    vscode.commands.registerCommand('springUltimate.searchBeans', async () => {
      const input = await vscode.window.showInputBox({
        prompt: 'Search Spring Beans Tree (name, type, stereotype, or auto-config — leave empty to clear)',
        value: beansTree.getSearchQuery(),
        placeHolder: 'e.g. Controller, Service, MeterRegistry, ObjectMapper, DataSource',
      });
      if (input === undefined) return;
      beansTree.setSearchQuery(input);
      await vscode.commands.executeCommand('springUltimate.beans.focus');
    }),

    vscode.commands.registerCommand('springUltimate.filterBeanMode', async () => {
      const current = beansTree.getFilterMode();
      const picks: Array<{ label: string; description: string; mode: BeanFilterMode }> = [
        {
          label: 'All (User-Created + Auto-Created)',
          description: current === 'all' ? '(active)' : 'Show workspace beans alongside Spring Boot auto-created beans',
          mode: 'all',
        },
        {
          label: 'User-Created Only (Hide Auto-Created)',
          description: current === 'user' ? '(active)' : 'Only beans declared in your workspace source code',
          mode: 'user',
        },
        {
          label: 'Auto-Created Only (Hide User-Created)',
          description: current === 'auto' ? '(active)' : 'Only Spring Boot auto-configured / framework beans',
          mode: 'auto',
        },
      ];
      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Filter Spring Beans Tree by origin...',
      });
      if (chosen) {
        beansTree.setFilterMode(chosen.mode);
      }
    }),

    vscode.commands.registerCommand('springUltimate.clearBeanFilter', () => {
      beansTree.setSearchQuery('');
      beansTree.setFilterMode('all');
    }),

    vscode.commands.registerCommand('springUltimate.searchProperties', async () => {
      const input = await vscode.window.showInputBox({
        prompt: 'Search Spring Properties Tree (key, value, description, or filename — leave empty to clear)',
        value: propertiesTree.getSearchQuery(),
        placeHolder: 'e.g. server.port, datasource, tomcat, threads, actuator, logging',
      });
      if (input === undefined) return;
      propertiesTree.setSearchQuery(input);
      await vscode.commands.executeCommand('springUltimate.properties.focus');
    }),

    vscode.commands.registerCommand('springUltimate.filterPropertyMode', async () => {
      const current = propertiesTree.getFilterMode();
      const picks: Array<{ label: string; description: string; mode: PropertyFilterMode }> = [
        { label: 'All (Supplied + Spring Defaults)', description: current === 'all' ? '(active)' : 'Show YAML values alongside active Spring defaults', mode: 'all' },
        { label: 'Supplied in Config Only', description: current === 'supplied' ? '(active)' : 'Only keys defined in application*.yml / .properties', mode: 'supplied' },
        { label: 'Overridden Defaults Only', description: current === 'overridden' ? '(active)' : 'Spring Boot defaults explicitly customized in your config', mode: 'overridden' },
        { label: 'Spring Defaults Only', description: current === 'defaults' ? '(active)' : 'Implicit Spring Boot defaults not set in your config', mode: 'defaults' },
      ];
      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Filter Spring Properties Tree by source...',
      });
      if (chosen) {
        propertiesTree.setFilterMode(chosen.mode);
      }
    }),

    vscode.commands.registerCommand('springUltimate.clearPropertyFilter', () => {
      propertiesTree.setSearchQuery('');
      propertiesTree.setFilterMode('all');
    }),

    vscode.commands.registerCommand('springUltimate.copyProperties', async (node?: vscode.TreeItem) => {
      const preview = propertiesTree.formatVisibleProperties('properties', node);
      if (preview.count === 0) {
        vscode.window.showWarningMessage('No Spring properties are currently shown in the view.');
        return;
      }

      const picks: Array<{ label: string; description: string; format: PropertyCopyFormat }> = [
        {
          label: '$(file-code) YAML format',
          description: `Nested YAML for ${preview.count} propert${preview.count === 1 ? 'y' : 'ies'} (${preview.scopeLabel})`,
          format: 'yaml',
        },
        {
          label: '$(list-flat) .properties format (key=value)',
          description: 'Flat sorted key=value lines',
          format: 'properties',
        },
        {
          label: '$(comment-discussion) Annotated Summary (Supplied vs. Default)',
          description: 'Includes config filename and Spring default values — ideal for AI chat / PRs',
          format: 'context',
        },
      ];

      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: `Copy ${preview.count} Spring propert${preview.count === 1 ? 'y' : 'ies'} (${preview.scopeLabel}) as...`,
      });
      if (!chosen) return;

      const formatted = propertiesTree.formatVisibleProperties(chosen.format, node);
      await vscode.env.clipboard.writeText(formatted.text);
      vscode.window.showInformationMessage(
        `Copied ${formatted.count} Spring propert${formatted.count === 1 ? 'y' : 'ies'} (${formatted.scopeLabel}) as ${chosen.format.toUpperCase()}.`
      );
    }),

    vscode.commands.registerCommand(
      'springUltimate.overrideDefaultProperty',
      async (propKey: string, defaultVal?: string) => {
        const cfgUri = index.getPrimaryConfigFileUri();
        if (!cfgUri) {
          vscode.window.showWarningMessage('No application.yml or application.properties found in workspace.');
          return;
        }
        const value = await vscode.window.showInputBox({
          prompt: `Override Spring default '${propKey}' in ${path.basename(cfgUri.fsPath)}`,
          value: defaultVal ?? '',
          placeHolder: 'Enter new value',
        });
        if (value === undefined) return;

        const doc = await vscode.workspace.openTextDocument(cfgUri);
        const edit = new vscode.WorkspaceEdit();
        const isProperties = cfgUri.fsPath.toLowerCase().endsWith('.properties');
        const snippet = isProperties
          ? `\n${propKey}=${value}\n`
          : `\n${propKey
              .split('.')
              .map((seg, idx, arr) => `${'  '.repeat(idx)}${seg}:${idx === arr.length - 1 ? ` ${value}` : ''}`)
              .join('\n')}\n`;
        const endLine = Math.max(0, doc.lineCount - 1);
        edit.insert(cfgUri, new vscode.Position(endLine, doc.lineAt(endLine).text.length), snippet);
        await vscode.workspace.applyEdit(edit);
        const editor = await vscode.window.showTextDocument(doc);
        const last = Math.max(0, doc.lineCount - 2);
        editor.revealRange(new vscode.Range(last, 0, last, 0));
      }
    ),

    vscode.commands.registerCommand('springUltimate.copyMcpConfig', async () => {
      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      const wsPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
      const mcpConfig = {
        mcpServers: {
          'spring-ultimate': {
            command: 'node',
            args: [mcpScript, '--workspace', wsPath],
          },
        },
      };
      const jsonText = JSON.stringify(mcpConfig, null, 2);
      await vscode.env.clipboard.writeText(jsonText);

      const action = await vscode.window.showInformationMessage(
        'Copied Spring Ultimate MCP server config (19 tools) to clipboard (works in VS Code, Antigravity, Cursor, Windsurf).',
        'Write .vscode/mcp.json',
        'Write .cursor/mcp.json',
        'Preview Config'
      );

      if (action === 'Write .vscode/mcp.json') {
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (!wsFolder) return;
        const target = vscode.Uri.joinPath(wsFolder.uri, '.vscode', 'mcp.json');
        await writeMergedMcpJson(target, 'servers', {
          type: 'stdio',
          command: 'node',
          args: [mcpScript, '--workspace', '${workspaceFolder}'],
        });
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
      } else if (action === 'Write .cursor/mcp.json') {
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (!wsFolder) return;
        const target = vscode.Uri.joinPath(wsFolder.uri, '.cursor', 'mcp.json');
        await writeMergedMcpJson(target, 'mcpServers', {
          command: 'node',
          args: [mcpScript, '--workspace', wsFolder.uri.fsPath],
        });
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
      } else if (action === 'Preview Config') {
        const filePath = writeTempArtifact('spring-ultimate-mcp-config', 'json', jsonText + '\n');
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
        await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
      }
    }),

    vscode.commands.registerCommand(
      'springUltimate.openBeanClass',
      async (fqn: string, typeName?: string, autoBean?: AutoCreatedBeanDef) => {
        await openActualBeanClass(index, fqn, typeName, autoBean);
      }
    ),

    vscode.commands.registerCommand(
      'springUltimate.jumpToLocation',
      async (uriOrStr: vscode.Uri | string, line: number, col = 0) => {
        const uri = typeof uriOrStr === 'string' ? vscode.Uri.parse(uriOrStr) : uriOrStr;
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc, { preview: false });
        const pos = new vscode.Position(Math.max(0, line), Math.max(0, col));
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      }
    ),

    vscode.commands.registerCommand(
      'springUltimate.pickAopTargets',
      async (advice?: AopAdviceDef, targets?: AdvisableMethodDef[]) => {
        if (!targets || targets.length === 0) return;
        const picked = await vscode.window.showQuickPick(
          targets.map((t) => ({
            label: `$(symbol-method) ${t.className}.${t.methodName}()`,
            description: t.fqn,
            detail: `Line ${t.line + 1}`,
            target: t,
          })),
          {
            placeHolder: advice
              ? `Methods advised by @${advice.adviceKind} ${advice.aspectClass}.${advice.methodName}()`
              : 'Jump to advised target method...',
          }
        );
        if (picked) {
          await vscode.commands.executeCommand(
            'springUltimate.jumpToLocation',
            picked.target.uri,
            picked.target.line,
            picked.target.col
          );
        }
      }
    ),

    vscode.commands.registerCommand('springUltimate.pickAopAdvices', async (advices?: AopAdviceDef[]) => {
      if (!advices || advices.length === 0) return;
      const picked = await vscode.window.showQuickPick(
        advices.map((a) => ({
          label: `$(layers) @${a.adviceKind} ${a.aspectClass}.${a.methodName}()`,
          description: a.expression,
          detail: `Line ${a.line + 1}`,
          advice: a,
        })),
        { placeHolder: 'Jump to advising Spring AOP aspect...' }
      );
      if (picked) {
        await vscode.commands.executeCommand(
          'springUltimate.jumpToLocation',
          picked.advice.uri,
          picked.advice.line,
          picked.advice.col
        );
      }
    }),

    vscode.commands.registerCommand('springUltimate.goToEndpoint', async () => {
      const endpoints = index.getEndpoints();
      if (endpoints.length === 0) {
        vscode.window.showInformationMessage('No Spring endpoints found in workspace.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        endpoints.map((ep) => ({
          label: `${ep.httpMethod}  ${ep.path}`,
          description: `${ep.controllerClass}.${ep.methodName}()`,
          endpoint: ep,
        })),
        { placeHolder: 'Jump to Spring Endpoint...' }
      );
      if (picked) {
        await vscode.commands.executeCommand(
          'springUltimate.jumpToLocation',
          picked.endpoint.uri,
          picked.endpoint.line,
          0
        );
      }
    }),

    vscode.commands.registerCommand('springUltimate.goToBean', async () => {
      const userBeans = index.getBeans();
      const autoBeans = index.getAutoCreatedBeans();
      if (userBeans.length === 0 && autoBeans.length === 0) {
        vscode.window.showInformationMessage('No Spring beans found in workspace.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        [
          ...userBeans.map((b) => ({
            label: `$(symbol-interface) ${b.typeName}`,
            description: `User • @${b.stereotype} • ${b.beanName}`,
            detail: b.fqn,
            kindTag: 'user' as const,
            bean: b,
            autoBean: undefined,
          })),
          ...autoBeans.map((ab) => ({
            label: `$(sparkle) ${ab.typeName}`,
            description: `Auto-Created • ${ab.beanName} • ${ab.starterHint}`,
            detail: ab.fqn,
            kindTag: 'auto' as const,
            bean: undefined,
            autoBean: ab,
          })),
        ],
        { placeHolder: 'Jump to Spring Bean (User-Created & Auto-Created)...' }
      );
      if (!picked) return;
      if (picked.kindTag === 'user' && picked.bean) {
        await vscode.commands.executeCommand(
          'springUltimate.jumpToLocation',
          picked.bean.uri,
          picked.bean.line,
          picked.bean.col
        );
      } else if (picked.kindTag === 'auto' && picked.autoBean) {
        await openActualBeanClass(index, picked.autoBean.fqn, picked.autoBean.typeName, picked.autoBean);
      }
    }),

    vscode.commands.registerCommand('springUltimate.goToProperty', async () => {
      const props = index.getLeafProperties();
      if (props.length === 0) {
        vscode.window.showInformationMessage('No Spring properties found in workspace.');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        props.map((p) => ({
          label: p.key,
          description: index.resolveProperty(p.key) ?? p.rawValue,
          detail: `${p.fileName}:${p.line + 1} (profile: ${p.profile})`,
          prop: p,
        })),
        { placeHolder: 'Jump to Spring Property...' }
      );
      if (picked) {
        await vscode.commands.executeCommand(
          'springUltimate.jumpToLocation',
          picked.prop.uri,
          picked.prop.line,
          picked.prop.startCol
        );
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
