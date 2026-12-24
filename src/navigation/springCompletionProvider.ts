import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';

export class SpringCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.CompletionItem[] | undefined {
    if (!this.index.isSpringConfigFile(document.uri)) {
      return undefined;
    }

    const metadata = this.index.getAllPropertyMetadata();
    if (metadata.length === 0) return undefined;

    const lineText = document.lineAt(position.line).text;
    const prefixBeforeCursor = lineText.slice(0, position.character);

    // Properties file: complete full dot-delimited keys before '=' or ':'
    if (document.uri.fsPath.toLowerCase().endsWith('.properties')) {
      if (/[=:]/.test(prefixBeforeCursor)) {
        return undefined;
      }
      const typed = prefixBeforeCursor.trim();
      return metadata
        .filter((m) => !typed || m.name.startsWith(typed))
        .map((m) => {
          const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Property);
          item.detail = m.type ?? 'Spring Property';
          item.documentation = this.formatDoc(m);
          item.insertText = `${m.name}=${m.defaultValue !== undefined ? String(m.defaultValue) : ''}`;
          if (m.deprecation) {
            item.tags = [vscode.CompletionItemTag.Deprecated];
          }
          return item;
        });
    }

    // YAML file: determine parent key path from indentation
    if (prefixBeforeCursor.includes(':')) {
      // Completing a value for boolean / known enum properties
      const keyPath = this.resolveYamlParentPath(document, position.line, true);
      const matched = metadata.find((m) => m.name === keyPath);
      if (matched?.type?.toLowerCase().includes('boolean')) {
        return ['true', 'false'].map((v) => {
          const item = new vscode.CompletionItem(v, vscode.CompletionItemKind.Value);
          item.detail = matched.name;
          return item;
        });
      }
      return undefined;
    }

    const parentPath = this.resolveYamlParentPath(document, position.line, false);
    const seenSegments = new Set<string>();
    const items: vscode.CompletionItem[] = [];

    for (const m of metadata) {
      if (parentPath) {
        if (!m.name.startsWith(`${parentPath}.`)) continue;
      }
      const remainder = parentPath ? m.name.slice(parentPath.length + 1) : m.name;
      const dotIdx = remainder.indexOf('.');
      const isLeaf = dotIdx === -1;
      const segment = isLeaf ? remainder : remainder.slice(0, dotIdx);

      if (!segment || seenSegments.has(segment)) continue;
      seenSegments.add(segment);

      const item = new vscode.CompletionItem(
        segment,
        isLeaf ? vscode.CompletionItemKind.Property : vscode.CompletionItemKind.Module
      );
      item.detail = isLeaf ? `${m.type ?? 'property'} (${m.source})` : `${parentPath ? parentPath + '.' : ''}${segment}.*`;
      if (isLeaf) {
        item.documentation = this.formatDoc(m);
        const defVal = m.defaultValue !== undefined ? ` ${String(m.defaultValue)}` : ' ';
        item.insertText = `${segment}:${defVal}`;
        if (m.deprecation) {
          item.tags = [vscode.CompletionItemTag.Deprecated];
        }
      } else {
        item.insertText = new vscode.SnippetString(`${segment}:\n  $0`);
      }
      items.push(item);
    }

    return items;
  }

  private resolveYamlParentPath(
    document: vscode.TextDocument,
    lineIdx: number,
    includeCurrentKey: boolean
  ): string {
    const currentRaw = document.lineAt(lineIdx).text;
    const currentIndent = currentRaw.search(/\S/);
    const effectiveIndent = currentIndent === -1 ? currentRaw.length : currentIndent;
    const segments: string[] = [];

    if (includeCurrentKey) {
      const m = currentRaw.match(/^\s*([^:#\s][^:#]*?)\s*:/);
      if (m) segments.unshift(m[1].trim().replace(/^["']|["']$/g, ''));
    }

    let targetIndent = effectiveIndent;
    for (let l = lineIdx - 1; l >= 0; l--) {
      const line = document.lineAt(l).text;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed === '---') break;
      const indent = line.search(/\S/);
      if (indent < targetIndent) {
        const keyMatch = line.match(/^\s*([^:#\s][^:#]*?)\s*:/);
        if (keyMatch) {
          segments.unshift(keyMatch[1].trim().replace(/^["']|["']$/g, ''));
          targetIndent = indent;
          if (targetIndent === 0) break;
        }
      }
    }

    return segments.join('.');
  }

  private formatDoc(m: { name: string; description?: string; defaultValue?: unknown; deprecation?: { reason?: string; replacement?: string } }): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**\`${m.name}\`**\n\n`);
    if (m.description) md.appendMarkdown(`${m.description}\n\n`);
    if (m.defaultValue !== undefined) md.appendMarkdown(`Default: \`${String(m.defaultValue)}\`\n`);
    if (m.deprecation) {
      md.appendMarkdown(
        `\n⚠️ **Deprecated**${m.deprecation.reason ? `: ${m.deprecation.reason}` : ''}${
          m.deprecation.replacement ? ` — use \`${m.deprecation.replacement}\`` : ''
        }`
      );
    }
    return md;
  }
}
