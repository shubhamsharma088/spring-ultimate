import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { parsePropertiesConfig, parseYamlConfig } from '../index/yamlParser';

function inferSymbolKind(rawValue: string, isParent: boolean): vscode.SymbolKind {
  if (isParent) return vscode.SymbolKind.Namespace;
  const trimmed = rawValue.trim().toLowerCase();
  if (trimmed === 'true' || trimmed === 'false') return vscode.SymbolKind.Boolean;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return vscode.SymbolKind.Number;
  return vscode.SymbolKind.Property;
}

/**
 * Provides native VS Code Outline & Breadcrumb DocumentSymbols for Spring Boot
 * `application*.yml` / `application*.yaml` / `application*.properties` files.
 */
export class SpringConfigDocumentSymbolProvider implements vscode.DocumentSymbolProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] | undefined {
    if (!this.index.isSpringConfigFile(document.uri)) {
      return undefined;
    }

    if (document.uri.fsPath.toLowerCase().endsWith('.properties')) {
      return this.buildPropertiesSymbols(document);
    }
    return this.buildYamlSymbols(document);
  }

  private buildPropertiesSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    const parsed = parsePropertiesConfig(document.uri, document.getText());
    const symbols: vscode.DocumentSymbol[] = [];
    for (const prop of parsed.properties) {
      const lineLen = document.lineAt(prop.line).text.length;
      const fullRange = new vscode.Range(prop.line, 0, prop.line, lineLen);
      const selRange = new vscode.Range(prop.line, prop.startCol, prop.line, Math.min(prop.endCol, lineLen));
      symbols.push(
        new vscode.DocumentSymbol(
          prop.key,
          prop.rawValue,
          inferSymbolKind(prop.rawValue, false),
          fullRange,
          selRange
        )
      );
    }
    return symbols;
  }

  private buildYamlSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    const lines = document.getText().split(/\r?\n/);

    interface YamlSectionDoc {
      startLine: number;
      endLine: number;
      profileLabel?: string;
      roots: vscode.DocumentSymbol[];
    }

    interface StackNode {
      indent: number;
      symbol: vscode.DocumentSymbol;
      fullKey: string;
    }

    const docs: YamlSectionDoc[] = [];
    let currentDoc: YamlSectionDoc = { startLine: 0, endLine: 0, roots: [] };
    let stack: StackNode[] = [];
    let lastContentLine = 0;

    const finalizeStackToIndent = (targetIndent: number, endLine: number): void => {
      while (stack.length > 0 && stack[stack.length - 1].indent >= targetIndent) {
        const popped = stack.pop()!;
        const safeEnd = Math.max(popped.symbol.range.start.line, endLine);
        const endCol = document.lineAt(Math.min(safeEnd, document.lineCount - 1)).text.length;
        popped.symbol.range = new vscode.Range(
          popped.symbol.range.start,
          new vscode.Position(Math.min(safeEnd, document.lineCount - 1), endCol)
        );
      }
    };

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }

      if (trimmed === '---') {
        if (currentDoc.roots.length > 0) {
          finalizeStackToIndent(-1, lastContentLine);
          currentDoc.endLine = Math.max(currentDoc.startLine, lastContentLine);
          docs.push(currentDoc);
        }
        currentDoc = { startLine: i, endLine: i, roots: [] };
        stack = [];
        lastContentLine = i;
        continue;
      }

      lastContentLine = i;
      if (trimmed.startsWith('- ')) {
        continue;
      }

      const keyMatch = rawLine.match(/^(\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^:#\s][^:#]*?)\s*:(?:\s+(.*))?$/);
      if (!keyMatch) {
        continue;
      }

      const indent = keyMatch[1].length;
      const rawKeyToken = keyMatch[2];
      const keySegment = rawKeyToken.replace(/^["']|["']$/g, '').replace(/^\[|\]$/g, '');
      const keyStartCol = indent;
      const keyEndCol = Math.min(rawLine.length, keyStartCol + rawKeyToken.length);
      const rawRest = (keyMatch[3] ?? '').replace(/\s+#.*$/, '').trim();
      const isParent =
        !rawRest || rawRest === '|' || rawRest === '>' || rawRest === '|-' || rawRest === '>-';

      finalizeStackToIndent(indent, Math.max(0, i - 1));

      const fullKey = [...stack.map((s) => s.fullKey.split('.').pop() || ''), keySegment]
        .filter(Boolean)
        .join('.');
      const resolvedFullKey = stack.length > 0 ? `${stack[stack.length - 1].fullKey}.${keySegment}` : keySegment;

      if (
        !isParent &&
        (resolvedFullKey === 'spring.config.activate.on-profile' || resolvedFullKey === 'spring.profiles')
      ) {
        currentDoc.profileLabel = rawRest.replace(/^["']|["']$/g, '');
      }

      const fullRange = new vscode.Range(i, indent, i, rawLine.length);
      const selRange = new vscode.Range(i, keyStartCol, i, keyEndCol);
      const detail = isParent ? '' : rawRest.replace(/^["']|["']$/g, '');
      const sym = new vscode.DocumentSymbol(
        keySegment || fullKey,
        detail,
        inferSymbolKind(detail, isParent),
        fullRange,
        selRange
      );

      if (stack.length > 0) {
        stack[stack.length - 1].symbol.children.push(sym);
      } else {
        currentDoc.roots.push(sym);
      }

      if (isParent) {
        stack.push({ indent, symbol: sym, fullKey: resolvedFullKey });
      }
    }

    finalizeStackToIndent(-1, lastContentLine);
    if (currentDoc.roots.length > 0) {
      currentDoc.endLine = Math.max(currentDoc.startLine, lastContentLine);
      docs.push(currentDoc);
    }

    if (docs.length <= 1) {
      return docs[0]?.roots ?? [];
    }

    // Multi-document YAML: group under per-profile DocumentSymbols
    return docs.map((d, idx) => {
      const startLine = Math.min(d.startLine, document.lineCount - 1);
      const endLine = Math.min(d.endLine, document.lineCount - 1);
      const endCol = document.lineAt(endLine).text.length;
      const startCol = Math.min(document.lineAt(startLine).text.length, 3);
      const label = d.profileLabel ? `profile: ${d.profileLabel}` : `Document ${idx + 1}`;
      const docSym = new vscode.DocumentSymbol(
        label,
        'YAML document',
        vscode.SymbolKind.Module,
        new vscode.Range(startLine, 0, endLine, endCol),
        new vscode.Range(startLine, 0, startLine, startCol)
      );
      docSym.children = d.roots;
      return docSym;
    });
  }
}

/**
 * Highlights all occurrences of a Spring property key (both its definition and
 * `${property.key}` placeholder references) within `application*.yml` / `.properties`.
 */
export class SpringConfigDocumentHighlightProvider implements vscode.DocumentHighlightProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideDocumentHighlights(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.DocumentHighlight[] | undefined {
    if (!this.index.isSpringConfigFile(document.uri)) {
      return undefined;
    }

    const parsed = document.uri.fsPath.toLowerCase().endsWith('.properties')
      ? parsePropertiesConfig(document.uri, document.getText())
      : parseYamlConfig(document.uri, document.getText());

    // 1. Check if cursor is on a ${key} placeholder
    let targetKey: string | undefined;
    const hitPlaceholder = parsed.placeholders.find(
      (p) => p.line === position.line && position.character >= p.startCol && position.character <= p.endCol
    );
    if (hitPlaceholder) {
      targetKey = hitPlaceholder.key;
    } else {
      // 2. Check if cursor is on a property key definition
      const hitProp = parsed.properties.find(
        (p) => p.line === position.line && position.character >= p.startCol && position.character <= p.endCol
      );
      if (hitProp) {
        targetKey = hitProp.key;
      }
    }

    if (!targetKey) {
      return undefined;
    }

    const highlights: vscode.DocumentHighlight[] = [];
    for (const prop of parsed.properties) {
      if (prop.key === targetKey) {
        highlights.push(
          new vscode.DocumentHighlight(
            new vscode.Range(prop.line, prop.startCol, prop.line, prop.endCol),
            vscode.DocumentHighlightKind.Write
          )
        );
      }
    }
    for (const ph of parsed.placeholders) {
      if (ph.key === targetKey) {
        highlights.push(
          new vscode.DocumentHighlight(
            new vscode.Range(ph.line, ph.startCol, ph.line, ph.endCol),
            vscode.DocumentHighlightKind.Read
          )
        );
      }
    }

    return highlights.length > 0 ? highlights : undefined;
  }
}
