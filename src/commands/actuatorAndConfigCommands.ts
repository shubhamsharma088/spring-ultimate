import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { ActuatorNode, ActuatorTreeProvider } from '../actuator/actuatorTreeProvider';
import { evictActuatorCache, setLiveLogLevel } from '../actuator/actuatorClient';
import { FEATURE_CATALOG, FeatureFlagMode } from '../config/featureFlags';
import { SpringDiagnosticsManager } from '../diagnostics/springDiagnostics';
import { SpringRuntimeSessionManager } from '../runtime/springRuntimeManager';
import { SpringWorkbenchPanel } from '../workbench/springWorkbenchPanel';
import { validateHttpUrl } from '../utils/urlSecurity';
import { confirmMutatingAction, confirmTargetUrlIfRemote } from '../utils/vscodeSecurity';

export interface ActuatorAndConfigDeps {
  context: vscode.ExtensionContext;
  index: SpringIndex;
  runtime: SpringRuntimeSessionManager;
  actuatorTree: ActuatorTreeProvider;
  diagnosticsManager: SpringDiagnosticsManager;
}

export function registerActuatorAndConfigCommands(deps: ActuatorAndConfigDeps): vscode.Disposable[] {
  const { context, index, runtime, actuatorTree, diagnosticsManager } = deps;

  return [
    vscode.commands.registerCommand('springUltimate.setBaseUrl', async () => {
      const current = index.getBaseUrl();
      const input = await vscode.window.showInputBox({
        prompt: 'Spring Boot Base URL (leave empty to auto-detect from application.yml)',
        value: current,
        placeHolder: 'http://localhost:8080',
        validateInput: (val) => {
          const trimmed = val.trim();
          if (!trimmed) return undefined;
          const res = validateHttpUrl(trimmed);
          return res.valid ? undefined : res.error;
        },
      });
      if (input === undefined) return;
      const trimmed = input.trim();
      if (trimmed) {
        const confirm = await confirmTargetUrlIfRemote(trimmed, 'connect Actuator and HTTP Workbench');
        if (!confirm.allowed) return;
      }
      index.setRuntimeBaseUrl(trimmed);
      await actuatorTree.refresh();
      void vscode.window.showInformationMessage(`Spring Ultimate Base URL: ${index.getBaseUrl()}`);
    }),

    vscode.commands.registerCommand('springUltimate.setActuatorAuth', async () => {
      const input = await vscode.window.showInputBox({
        prompt:
          'Authorization header for secured Actuator endpoints (e.g. "Bearer <token>" or "Basic <base64>"). Leave empty to clear.',
        password: true,
        placeHolder: 'Bearer eyJhbGciOi...',
      });
      if (input === undefined) return;
      const trimmed = input.trim();
      if (trimmed) {
        await context.secrets.store('springUltimate.actuatorAuthHeader', trimmed);
        index.setRuntimeActuatorAuthHeader(trimmed);
        void vscode.window.showInformationMessage(
          'Saved Actuator Authorization header securely in IDE SecretStorage.'
        );
      } else {
        await context.secrets.delete('springUltimate.actuatorAuthHeader');
        index.setRuntimeActuatorAuthHeader(undefined);
        void vscode.window.showInformationMessage('Cleared Actuator Authorization header.');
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
      void vscode.window.showInformationMessage(
        `Spring Ultimate active profile set to '${index.getActiveProfile()}'.`
      );
    }),

    vscode.commands.registerCommand('springUltimate.selectModule', async () => {
      const modules = index.getAvailableModules();
      const current = index.getActiveModuleDir();
      const picks = [
        {
          label: '$(folder) All Modules (Workspace Default)',
          description: !current ? '(active)' : undefined,
          dir: undefined as string | undefined,
        },
        ...modules.map((m) => ({
          label: `$(package) ${m.name}`,
          description: `${m.appClass ? m.appClass + ' ' : ''}${current === m.dir ? '(active)' : ''}`.trim(),
          dir: m.dir as string | undefined,
        })),
      ];
      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder:
          'Select active Spring Maven/Gradle module (scopes port, Actuator URL, properties & Run)',
      });
      if (!chosen) return;
      await runtime.switchToService(chosen.dir);
      diagnosticsManager.refresh();
      await actuatorTree.refresh();
      void vscode.window.showInformationMessage(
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
        placeHolder:
          'Spring Ultimate Feature Flags — features in AUTO mode stay idle until detected in your project',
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
            description:
              chosen.currentMode === 'auto'
                ? '(current) Enable only when detected in workspace'
                : 'Enable only when detected in workspace',
            mode: 'auto' as FeatureFlagMode,
          },
          {
            label: 'off',
            description:
              chosen.currentMode === 'off'
                ? '(current) Completely disable parsing, diagnostics & UI'
                : 'Completely disable parsing, diagnostics & UI',
            mode: 'off' as FeatureFlagMode,
          },
          {
            label: 'on',
            description:
              chosen.currentMode === 'on' ? '(current) Always keep enabled' : 'Always keep enabled',
            mode: 'on' as FeatureFlagMode,
          },
        ],
        { placeHolder: `Set mode for ${meta.label}` }
      );
      if (!modePick) return;

      const cfg = vscode.workspace.getConfiguration('springUltimate');
      await cfg.update(meta.settingKey, modePick.mode, vscode.ConfigurationTarget.Workspace);
      void vscode.window.showInformationMessage(`Spring Ultimate: '${meta.label}' set to '${modePick.mode}'.`);
    }),

    vscode.commands.registerCommand(
      'springUltimate.evictActuatorCache',
      async (cacheOrNode?: string | ActuatorNode) => {
        const cacheName =
          typeof cacheOrNode === 'string'
            ? cacheOrNode
            : cacheOrNode instanceof ActuatorNode
              ? cacheOrNode.cacheName
              : undefined;
        const actuatorUrl = index.getActuatorBaseUrl();
        const urlOk = await confirmTargetUrlIfRemote(actuatorUrl, 'evict Actuator cache');
        if (!urlOk.allowed) return;
        const confirmed = await confirmMutatingAction(
          cacheName
            ? `Evict Spring cache '${cacheName}' on ${actuatorUrl}?`
            : `Evict ALL Spring caches on ${actuatorUrl}?`
        );
        if (!confirmed) return;

        const res = await evictActuatorCache(actuatorUrl, cacheName, index.getActuatorAuthHeader());
        if (res.ok) {
          void vscode.window.showInformationMessage(
            cacheName ? `Evicted Spring cache '${cacheName}'.` : 'Evicted all Spring caches.'
          );
          await actuatorTree.refresh();
        } else {
          void vscode.window.showErrorMessage(
            `Failed to evict cache${cacheName ? ` '${cacheName}'` : ''}: ${res.error}. Ensure 'caches' is exposed in Actuator.`
          );
        }
      }
    ),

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

        const actuatorUrl = index.getActuatorBaseUrl();
        const urlOk = await confirmTargetUrlIfRemote(actuatorUrl, `change live log level for ${loggerName}`);
        if (!urlOk.allowed) return;

        const targetLevel = picked.label.startsWith('RESET') ? null : picked.label;
        const res = await setLiveLogLevel(
          actuatorUrl,
          loggerName,
          targetLevel,
          index.getActuatorAuthHeader()
        );
        if (res.ok) {
          void vscode.window.showInformationMessage(
            `Updated live logger '${loggerName}' -> ${targetLevel ?? 'INHERITED'}.`
          );
          await actuatorTree.refresh();
        } else {
          void vscode.window.showErrorMessage(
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
  ];
}
