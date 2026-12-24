import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { SpringBeanDef } from '../index/javaParser';

export class BeanCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly index: SpringIndex) {
    this.disposables.push(
      this._onDidChangeCodeLenses,
      index.onDidChange(() => this._onDidChangeCodeLenses.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('springUltimate.showBeanCodeLens')) {
          this._onDidChangeCodeLenses.fire();
        }
      })
    );
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('showBeanCodeLens', true);
    if (!enabled) {
      return [];
    }

    const beans = this.index.getBeansForFile(document.uri);
    const lenses: vscode.CodeLens[] = [];

    for (const bean of beans) {
      const range = new vscode.Range(bean.line, 0, bean.line, 0);
      const consumers = this.index.getInjectionsOfBean(bean);
      const deps = this.index.getDependenciesOfBean(bean);

      if (consumers.length === 1) {
        const c = consumers[0];
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(arrow-left) Injected into ${c.enclosingClass}`,
            tooltip: `Jump to injection site in ${c.enclosingClass} (line ${c.line + 1})`,
            command: 'springUltimate.jumpToLocation',
            arguments: [c.uri, c.line, c.startCol],
          })
        );
      } else if (consumers.length > 1) {
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(arrow-left) Injected into ${consumers.length} beans`,
            tooltip: `Navigate to consumers: ${consumers.map((c) => c.enclosingClass).join(', ')}`,
            command: 'springUltimate.showBeanConsumers',
            arguments: [bean],
          })
        );
      }

      if (deps.length === 1 && deps[0].targets.length === 1) {
        const target = deps[0].targets[0];
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(arrow-right) Injects ${target.typeName}`,
            tooltip: `Jump to @${target.stereotype} ${target.typeName}`,
            command: 'springUltimate.jumpToLocation',
            arguments: [target.uri, target.line, target.col],
          })
        );
      } else if (deps.length > 0) {
        const depNames = deps.flatMap((d) => d.targets.map((t) => t.typeName));
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(arrow-right) Depends on ${deps.length} bean${deps.length === 1 ? '' : 's'}`,
            tooltip: `Navigate to dependencies: ${depNames.join(', ')}`,
            command: 'springUltimate.showBeanDependencies',
            arguments: [bean],
          })
        );
      }

      if (consumers.length > 0 || deps.length > 0) {
        lenses.push(
          new vscode.CodeLens(range, {
            title: '$(type-hierarchy) Bean Graph',
            tooltip: `Open interactive Bean Dependency Graph focused on ${bean.typeName}`,
            command: 'springUltimate.openBeanGraph',
            arguments: [bean.typeName],
          })
        );
      }

      const tracedEndpoints = this.index.traceEntryPointsForBean(bean.typeName);
      if (tracedEndpoints.length > 0 && bean.stereotype !== 'RestController' && bean.stereotype !== 'Controller') {
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(globe) Reached by ${tracedEndpoints.length} API${tracedEndpoints.length === 1 ? '' : 's'}`,
            tooltip: `Endpoints reaching ${bean.typeName}: ${tracedEndpoints.slice(0, 6).map((e) => `${e.httpMethod} ${e.path}`).join(', ')}`,
            command: 'springUltimate.openVisualizer',
            arguments: ['request'],
          })
        );
      }
    }

    return lenses;
  }
}

export async function pickBeanConsumers(index: SpringIndex, bean: SpringBeanDef): Promise<void> {
  const consumers = index.getInjectionsOfBean(bean);
  if (consumers.length === 0) {
    vscode.window.showInformationMessage(`No workspace beans inject '${bean.typeName}'.`);
    return;
  }
  if (consumers.length === 1) {
    const c = consumers[0];
    await vscode.commands.executeCommand('springUltimate.jumpToLocation', c.uri, c.line, c.startCol);
    return;
  }
  const picked = await vscode.window.showQuickPick(
    consumers.map((c) => ({
      label: `$(arrow-left) ${c.enclosingClass}`,
      description: `field/param: ${c.fieldOrParamName} (${c.injectionKind})`,
      detail: `Line ${c.line + 1}`,
      target: c,
    })),
    { placeHolder: `Beans injecting ${bean.typeName}...` }
  );
  if (picked) {
    await vscode.commands.executeCommand(
      'springUltimate.jumpToLocation',
      picked.target.uri,
      picked.target.line,
      picked.target.startCol
    );
  }
}

export async function pickBeanDependencies(index: SpringIndex, bean: SpringBeanDef): Promise<void> {
  const deps = index.getDependenciesOfBean(bean);
  const targets = deps.flatMap((d) => d.targets.map((t) => ({ field: d.injection.fieldOrParamName, bean: t })));
  if (targets.length === 0) {
    vscode.window.showInformationMessage(`'${bean.typeName}' does not inject any workspace Spring beans.`);
    return;
  }
  if (targets.length === 1) {
    const t = targets[0].bean;
    await vscode.commands.executeCommand('springUltimate.jumpToLocation', t.uri, t.line, t.col);
    return;
  }
  const picked = await vscode.window.showQuickPick(
    targets.map((entry) => ({
      label: `$(arrow-right) ${entry.bean.typeName}`,
      description: `@${entry.bean.stereotype} • injected as '${entry.field}'`,
      detail: entry.bean.fqn,
      target: entry.bean,
    })),
    { placeHolder: `Dependencies injected into ${bean.typeName}...` }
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

export async function openInterBeanNavigator(index: SpringIndex): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || (editor.document.languageId !== 'java' && editor.document.languageId !== 'kotlin')) {
    await vscode.commands.executeCommand('springUltimate.goToBean');
    return;
  }

  const fileBeans = index.getBeansForFile(editor.document.uri);
  if (fileBeans.length === 0) {
    vscode.window.showInformationMessage('Current Java file is not a Spring bean. Opening all beans...');
    await vscode.commands.executeCommand('springUltimate.goToBean');
    return;
  }

  // Pick bean closest to cursor if multiple beans exist in one file (e.g. @Configuration with @Bean methods)
  const cursorLine = editor.selection.active.line;
  const activeBean =
    fileBeans.reduce((best, cur) =>
      Math.abs(cur.line - cursorLine) < Math.abs(best.line - cursorLine) ? cur : best
    );

  const consumers = index.getInjectionsOfBean(activeBean);
  const deps = index.getDependenciesOfBean(activeBean);

  type NavItem = vscode.QuickPickItem & {
    action?: () => Thenable<unknown>;
  };

  const items: NavItem[] = [];

  if (consumers.length > 0) {
    items.push({ label: `Injected Into (${consumers.length})`, kind: vscode.QuickPickItemKind.Separator });
    for (const c of consumers) {
      items.push({
        label: `$(arrow-left) ${c.enclosingClass}`,
        description: `uses '${c.fieldOrParamName}' • line ${c.line + 1}`,
        action: () => vscode.commands.executeCommand('springUltimate.jumpToLocation', c.uri, c.line, c.startCol),
      });
    }
  }

  if (deps.length > 0) {
    items.push({ label: `Depends On (${deps.length})`, kind: vscode.QuickPickItemKind.Separator });
    for (const d of deps) {
      for (const target of d.targets) {
        items.push({
          label: `$(arrow-right) ${target.typeName}`,
          description: `@${target.stereotype} • as '${d.injection.fieldOrParamName}'`,
          detail: target.fqn,
          action: () =>
            vscode.commands.executeCommand('springUltimate.jumpToLocation', target.uri, target.line, target.col),
        });
      }
    }
  }

  items.push({ label: 'Visual', kind: vscode.QuickPickItemKind.Separator });
  items.push({
    label: `$(type-hierarchy) Focus '${activeBean.typeName}' in Bean Dependency Graph`,
    action: () => vscode.commands.executeCommand('springUltimate.openBeanGraph', activeBean.typeName),
  });

  const chosen = await vscode.window.showQuickPick(items, {
    placeHolder: `Inter-Bean Navigation for @${activeBean.stereotype} ${activeBean.typeName}`,
  });
  if (chosen?.action) {
    await chosen.action();
  }
}
