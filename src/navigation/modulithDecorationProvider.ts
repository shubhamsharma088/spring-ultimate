import * as vscode from 'vscode';
import * as path from 'path';
import { SpringIndex } from '../index/springIndex';

/**
 * Highlights Spring Modulith exposed API classes (`API`) vs. encapsulated `.internal` classes (`INT`)
 * directly in the VS Code File Explorer (#1070). Zero overhead when Modulith is not active.
 */
export class SpringModulithDecorationProvider implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly _onDidChangeFileDecorations = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  public readonly onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;
  private readonly disposables: vscode.Disposable[] = [this._onDidChangeFileDecorations];

  constructor(private readonly index: SpringIndex) {
    this.disposables.push(
      index.onDidChange(() => {
        this._onDidChangeFileDecorations.fire(undefined);
      })
    );
  }

  public provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (!/\.(java|kt)$/.test(uri.fsPath)) return undefined;
    if (/[/\\]src[/\\]test[/\\]/i.test(uri.fsPath)) return undefined;
    if (path.basename(uri.fsPath).replace(/\.(java|kt)$/, '') === 'package-info') return undefined;
    if (!this.index.isFeatureActive('modulith')) return undefined;

    const audit = this.index.getModulithAudit();
    if (audit.modules.length === 0) return undefined;

    const parsed = this.index.getAllJavaFiles().find((f) => f.uri.toString() === uri.toString());
    if (!parsed || !parsed.packageName) return undefined;

    let owner: (typeof audit.modules)[number] | undefined;
    for (const m of audit.modules) {
      if (parsed.packageName === m.basePackage || parsed.packageName.startsWith(`${m.basePackage}.`)) {
        if (!owner || m.basePackage.length > owner.basePackage.length) {
          owner = m;
        }
      }
    }
    if (!owner) return undefined;

    const isInternal =
      parsed.packageName === `${owner.basePackage}.internal` ||
      parsed.packageName.startsWith(`${owner.basePackage}.internal.`);

    if (isInternal) {
      return {
        badge: 'IN',
        tooltip: `Spring Modulith Internal — encapsulated inside module '${owner.moduleName}' (${owner.basePackage}.internal)`,
        color: new vscode.ThemeColor('descriptionForeground'),
      };
    }

    return {
      badge: 'EX',
      tooltip: `Spring Modulith Exposed API — public type of module '${owner.moduleName}' (${owner.basePackage})`,
      color: new vscode.ThemeColor('charts.green'),
    };
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
