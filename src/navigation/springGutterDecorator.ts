import * as vscode from 'vscode';
import * as path from 'path';
import { SpringIndex } from '../index/springIndex';

function cmdLink(command: string, args: unknown[]): string {
  return `command:${command}?${encodeURIComponent(JSON.stringify(args))}`;
}

export class SpringGutterDecorator implements vscode.Disposable {
  private readonly endpointDecoration: vscode.TextEditorDecorationType;
  private readonly beanDefDecoration: vscode.TextEditorDecorationType;
  private readonly beanInjectDecoration: vscode.TextEditorDecorationType;
  private readonly propertyDecoration: vscode.TextEditorDecorationType;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(extensionUri: vscode.Uri, private readonly index: SpringIndex) {
    this.endpointDecoration = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.file(path.join(extensionUri.fsPath, 'media', 'gutter-endpoint.svg')),
      gutterIconSize: '80%',
    });
    this.beanDefDecoration = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.file(path.join(extensionUri.fsPath, 'media', 'gutter-bean.svg')),
      gutterIconSize: '80%',
    });
    this.beanInjectDecoration = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.file(path.join(extensionUri.fsPath, 'media', 'gutter-bean-inject.svg')),
      gutterIconSize: '80%',
    });
    this.propertyDecoration = vscode.window.createTextEditorDecorationType({
      gutterIconPath: vscode.Uri.file(path.join(extensionUri.fsPath, 'media', 'gutter-property.svg')),
      gutterIconSize: '80%',
    });

    this.disposables.push(
      this.endpointDecoration,
      this.beanDefDecoration,
      this.beanInjectDecoration,
      this.propertyDecoration,
      index.onDidChange(() => this.updateAllVisibleEditors()),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) this.updateEditor(editor);
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.updateAllVisibleEditors()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('springUltimate.showGutterIcons')) {
          this.updateAllVisibleEditors();
        }
      })
    );
  }

  public updateAllVisibleEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.updateEditor(editor);
    }
  }

  public updateEditor(editor: vscode.TextEditor): void {
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('showGutterIcons', true);

    if (!enabled) {
      editor.setDecorations(this.endpointDecoration, []);
      editor.setDecorations(this.beanDefDecoration, []);
      editor.setDecorations(this.beanInjectDecoration, []);
      editor.setDecorations(this.propertyDecoration, []);
      return;
    }

    const doc = editor.document;
    const isJvm = doc.languageId === 'java' || doc.languageId === 'kotlin';
    const isCfg = !isJvm && this.index.isSpringConfigFile(doc.uri);
    if (!isJvm && !isCfg) {
      return;
    }

    const endpointRanges: vscode.DecorationOptions[] = [];
    const beanDefRanges: vscode.DecorationOptions[] = [];
    const beanInjectRanges: vscode.DecorationOptions[] = [];
    const propRanges: vscode.DecorationOptions[] = [];

    if (isJvm) {
      const seenInjectLines = new Set<number>();

      for (const ep of this.index.getEndpointsForFile(doc.uri)) {
        if (ep.line < doc.lineCount) {
          const md = new vscode.MarkdownString(undefined, true);
          md.isTrusted = true;
          md.appendMarkdown(
            `**Spring Endpoint:** \`${ep.httpMethod} ${ep.path}\`\n\n` +
              `[$(play) Run](${cmdLink('springUltimate.openHttpRunner', [ep])})  |  ` +
              `[$(zap) Burst](${cmdLink('springUltimate.openBurstRunner', [ep])})  |  ` +
              `[$(copy) cURL](${cmdLink('springUltimate.copyCurl', [ep])})`
          );
          endpointRanges.push({ range: new vscode.Range(ep.line, 0, ep.line, 0), hoverMessage: md });
        }
      }

      for (const b of this.index.getBeansForFile(doc.uri)) {
        if (b.line < doc.lineCount) {
          const consumers = this.index.getInjectionsOfBean(b);
          const deps = this.index.getDependenciesOfBean(b);
          const md = new vscode.MarkdownString(undefined, true);
          md.isTrusted = true;
          md.appendMarkdown(`**Spring Bean** \`@${b.stereotype}\` \`${b.typeName}\`\n\n`);
          const links: string[] = [];
          if (consumers.length > 0) {
            links.push(`[$(arrow-left) Injected into (${consumers.length})](${cmdLink('springUltimate.showBeanConsumers', [b])})`);
          }
          if (deps.length > 0) {
            links.push(`[$(arrow-right) Depends on (${deps.length})](${cmdLink('springUltimate.showBeanDependencies', [b])})`);
          }
          links.push(`[$(type-hierarchy) Bean Graph](${cmdLink('springUltimate.openBeanGraph', [b.typeName])})`);
          md.appendMarkdown(links.join('  |  '));
          beanDefRanges.push({ range: new vscode.Range(b.line, 0, b.line, 0), hoverMessage: md });
        }
      }

      for (const inj of this.index.getInjectionsForFile(doc.uri)) {
        if (inj.line < doc.lineCount && !seenInjectLines.has(inj.line)) {
          seenInjectLines.add(inj.line);
          const targets = this.index.getBeanByTypeOrName(inj.targetType, inj.qualifier);
          const md = new vscode.MarkdownString(undefined, true);
          md.isTrusted = true;
          md.appendMarkdown(`**Injected Bean** \`${inj.targetType}\`\n\n`);
          for (const t of targets) {
            md.appendMarkdown(
              `[$(arrow-right) Jump to @${t.stereotype} ${t.typeName}:${t.line + 1}](${cmdLink('springUltimate.jumpToLocation', [t.uri.toString(), t.line, t.col])})\n\n`
            );
          }
          beanInjectRanges.push({ range: new vscode.Range(inj.line, 0, inj.line, 0), hoverMessage: md });
        }
      }

      for (const pu of this.index.getPropertyUsagesForFile(doc.uri)) {
        if (pu.line < doc.lineCount) {
          const defs =
            pu.kind === 'configProperties'
              ? this.index.getPropertiesByPrefix(pu.key)
              : this.index.getPropertyDefinitions(pu.key);
          const md = new vscode.MarkdownString(undefined, true);
          md.isTrusted = true;
          md.appendMarkdown(`**Spring Property** \`${pu.key}\`\n\n`);
          for (const d of defs.slice(0, 5)) {
            md.appendMarkdown(
              `[$(go-to-file) ${d.fileName}:${d.line + 1}](${cmdLink('springUltimate.jumpToLocation', [d.uri.toString(), d.line, d.startCol])}) = \`${d.rawValue}\`\n\n`
            );
          }
          propRanges.push({ range: new vscode.Range(pu.line, 0, pu.line, 0), hoverMessage: md });
        }
      }
    } else if (isCfg) {
      for (const p of this.index.getPropertiesForFile(doc.uri)) {
        const usages = this.index.getPropertyUsages(p.key);
        if (p.line < doc.lineCount && usages.length > 0) {
          const md = new vscode.MarkdownString(undefined, true);
          md.isTrusted = true;
          md.appendMarkdown(`**Referenced in Java (${usages.length})**\n\n`);
          for (const u of usages.slice(0, 6)) {
            md.appendMarkdown(
              `[$(go-to-file) ${u.enclosingClass}:${u.line + 1}](${cmdLink('springUltimate.jumpToLocation', [u.uri.toString(), u.line, u.startCol])})\n\n`
            );
          }
          propRanges.push({ range: new vscode.Range(p.line, 0, p.line, 0), hoverMessage: md });
        }
      }
    }

    editor.setDecorations(this.endpointDecoration, endpointRanges);
    editor.setDecorations(this.beanDefDecoration, beanDefRanges);
    editor.setDecorations(this.beanInjectDecoration, beanInjectRanges);
    editor.setDecorations(this.propertyDecoration, propRanges);
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
