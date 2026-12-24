import * as vscode from 'vscode';
import * as path from 'path';
import { SpringIndex } from '../index/springIndex';
import { BeansTreeProvider, BeanFilterMode } from '../navigation/beansTreeProvider';
import {
  PropertiesTreeProvider,
  PropertyCopyFormat,
  PropertyFilterMode,
} from '../navigation/propertiesTreeProvider';
import { openActualBeanClass } from '../navigation/openClassNavigator';
import type { AutoCreatedBeanDef } from '../index/autoBeansCatalog';
import { AdvisableMethodDef, AopAdviceDef } from '../navigation/springAopNavigator';
import { addPropertyToConfigFile } from '../diagnostics/springDiagnostics';
import { validateHttpUrl } from '../utils/urlSecurity';

export interface NavigationCommandDeps {
  index: SpringIndex;
  beansTree: BeansTreeProvider;
  propertiesTree: PropertiesTreeProvider;
}

export function registerNavigationCommands(deps: NavigationCommandDeps): vscode.Disposable[] {
  const { index, beansTree, propertiesTree } = deps;

  return [
    vscode.commands.registerCommand('springUltimate.openExternalUrl', async (url?: string) => {
      if (!url) return;
      const check = validateHttpUrl(url);
      if (!check.valid) {
        void vscode.window.showWarningMessage(`Blocked invalid external URL: ${check.error}`);
        return;
      }
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }),

    vscode.commands.registerCommand(
      'springUltimate.addMissingProperty',
      async (key: string, cfgUri: vscode.Uri) => {
        await addPropertyToConfigFile(key, cfgUri);
      }
    ),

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
          description:
            current === 'all'
              ? '(active)'
              : 'Show workspace beans alongside Spring Boot auto-created beans',
          mode: 'all',
        },
        {
          label: 'User-Created Only (Hide Auto-Created)',
          description:
            current === 'user' ? '(active)' : 'Only beans declared in your workspace source code',
          mode: 'user',
        },
        {
          label: 'Auto-Created Only (Hide User-Created)',
          description:
            current === 'auto' ? '(active)' : 'Only Spring Boot auto-configured / framework beans',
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
        {
          label: 'All (Supplied + Spring Defaults)',
          description: current === 'all' ? '(active)' : 'Show YAML values alongside active Spring defaults',
          mode: 'all',
        },
        {
          label: 'Supplied in Config Only',
          description:
            current === 'supplied' ? '(active)' : 'Only keys defined in application*.yml / .properties',
          mode: 'supplied',
        },
        {
          label: 'Overridden Defaults Only',
          description:
            current === 'overridden'
              ? '(active)'
              : 'Spring Boot defaults explicitly customized in your config',
          mode: 'overridden',
        },
        {
          label: 'Spring Defaults Only',
          description:
            current === 'defaults' ? '(active)' : 'Implicit Spring Boot defaults not set in your config',
          mode: 'defaults',
        },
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
        void vscode.window.showWarningMessage('No Spring properties are currently shown in the view.');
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
      void vscode.window.showInformationMessage(
        `Copied ${formatted.count} Spring propert${formatted.count === 1 ? 'y' : 'ies'} (${formatted.scopeLabel}) as ${chosen.format.toUpperCase()}.`
      );
    }),

    vscode.commands.registerCommand(
      'springUltimate.overrideDefaultProperty',
      async (propKey: string, defaultVal?: string) => {
        const cfgUri = index.getPrimaryConfigFileUri();
        if (!cfgUri) {
          void vscode.window.showWarningMessage(
            'No application.yml or application.properties found in workspace.'
          );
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
        void vscode.window.showInformationMessage('No Spring endpoints found in workspace.');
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
        void vscode.window.showInformationMessage('No Spring beans found in workspace.');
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
        void vscode.window.showInformationMessage('No Spring properties found in workspace.');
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
    }),
  ];
}
