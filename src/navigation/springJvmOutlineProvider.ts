import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import {
  extractJvmOutline,
  OutlineNodeKind,
  OutlineSymbolNode,
} from './jvmOutlineParser';

export { extractJvmOutline, OutlineNodeKind, OutlineSymbolNode };

function toVscodeSymbolKind(kind: OutlineNodeKind): vscode.SymbolKind {
  switch (kind) {
    case 'package':
      return vscode.SymbolKind.Package;
    case 'class':
      return vscode.SymbolKind.Class;
    case 'interface':
      return vscode.SymbolKind.Interface;
    case 'record':
      return vscode.SymbolKind.Struct;
    case 'enum':
      return vscode.SymbolKind.Enum;
    case 'enumMember':
      return vscode.SymbolKind.EnumMember;
    case 'annotation':
      return vscode.SymbolKind.Interface;
    case 'object':
      return vscode.SymbolKind.Object;
    case 'constructor':
      return vscode.SymbolKind.Constructor;
    case 'method':
      return vscode.SymbolKind.Method;
    case 'function':
      return vscode.SymbolKind.Function;
    case 'property':
      return vscode.SymbolKind.Property;
    case 'constant':
      return vscode.SymbolKind.Constant;
    case 'field':
    default:
      return vscode.SymbolKind.Field;
  }
}

function toDocumentSymbol(
  node: OutlineSymbolNode,
  doc: vscode.TextDocument
): vscode.DocumentSymbol {
  const safeStartLine = Math.max(0, Math.min(node.line, doc.lineCount - 1));
  const safeEndLine = Math.max(safeStartLine, Math.min(node.endLine, doc.lineCount - 1));
  const startLineLen = doc.lineAt(safeStartLine).text.length;
  const endLineLen = doc.lineAt(safeEndLine).text.length;
  const fullRange = new vscode.Range(safeStartLine, 0, safeEndLine, endLineLen);
  const selStart = Math.max(0, Math.min(node.selectionStartCol, startLineLen));
  const selEnd = Math.max(selStart, Math.min(node.selectionEndCol, startLineLen));
  const selRange = new vscode.Range(safeStartLine, selStart, safeStartLine, selEnd);

  const sym = new vscode.DocumentSymbol(
    node.name,
    node.detail,
    toVscodeSymbolKind(node.kind),
    fullRange,
    selRange
  );
  if (node.deprecated) {
    sym.tags = [vscode.SymbolTag.Deprecated];
  }
  sym.children = node.children.map((c) => toDocumentSymbol(c, doc));
  return sym;
}

/**
 * Enhanced Java & Kotlin DocumentSymbolProvider (powers native VS Code Outline, Breadcrumbs,
 * and Go to Symbol in Editor with Spring Boot, HTTP, @Transactional, @Async, DI, JPA,
 * reactive, and concurrency markers).
 */
export class SpringJvmDocumentSymbolProvider implements vscode.DocumentSymbolProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] | undefined {
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('enhancedOutline', true);
    if (!enabled) return undefined;

    const isKt = document.languageId === 'kotlin' || document.uri.fsPath.endsWith('.kt');
    const isJava = document.languageId === 'java' || document.uri.fsPath.endsWith('.java');
    if (!isKt && !isJava) return undefined;

    const nodes = this.extractForDocument(document);
    return nodes.map((n) => toDocumentSymbol(n, document));
  }

  public extractForDocument(document: vscode.TextDocument): OutlineSymbolNode[] {
    const isKt = document.languageId === 'kotlin' || document.uri.fsPath.endsWith('.kt');
    const beanTypes = new Set<string>([
      ...this.index.getBeans().map((b) => b.typeName),
      ...this.index.getAutoCreatedBeans().flatMap((ab) => [ab.typeName, ...ab.matchTypes]),
    ]);

    return extractJvmOutline(document.getText(), isKt ? 'kotlin' : 'java', {
      resolveProperty: (k) => this.index.resolveProperty(k),
      isKnownSpringBeanType: (t) => beanTypes.has(t),
    });
  }
}

/**
 * IntelliJ Cmd+F12-inspired Enhanced File Structure QuickPick for the active Java/Kotlin file,
 * searchable by HTTP route, Spring/concurrency marker (@Tx, @Async, 💉 DI, 🔒 sync), or member name.
 */
export async function showEnhancedJvmStructurePicker(
  provider: SpringJvmDocumentSymbolProvider
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    void vscode.window.showInformationMessage('Open a Java or Kotlin file to view its enhanced structure.');
    return;
  }
  const doc = editor.document;
  const isJvm =
    doc.languageId === 'java' ||
    doc.languageId === 'kotlin' ||
    doc.uri.fsPath.endsWith('.java') ||
    doc.uri.fsPath.endsWith('.kt');
  if (!isJvm) {
    void vscode.window.showInformationMessage('Enhanced Structure works on Java (.java) and Kotlin (.kt) files.');
    return;
  }

  const roots = provider.extractForDocument(doc);
  const iconForKind = (kind: OutlineNodeKind): string => {
    switch (kind) {
      case 'package': return '$(package)';
      case 'class': return '$(symbol-class)';
      case 'interface': return '$(symbol-interface)';
      case 'record': return '$(symbol-struct)';
      case 'enum': return '$(symbol-enum)';
      case 'enumMember': return '$(symbol-enum-member)';
      case 'object': return '$(symbol-object)';
      case 'constructor': return '$(symbol-constructor)';
      case 'method':
      case 'function': return '$(symbol-method)';
      case 'constant': return '$(symbol-constant)';
      case 'property': return '$(symbol-property)';
      default: return '$(symbol-field)';
    }
  };

  const items: Array<{
    label: string;
    description: string;
    detail?: string;
    line: number;
    col: number;
  }> = [];

  const walk = (nodes: OutlineSymbolNode[], depth: number) => {
    for (const n of nodes) {
      const indent = depth > 0 ? '\u00A0\u00A0'.repeat(depth) : '';
      items.push({
        label: `${indent}${iconForKind(n.kind)} ${n.name}`,
        description: n.detail,
        detail: `Line ${n.line + 1}`,
        line: n.line,
        col: n.selectionStartCol,
      });
      if (n.children.length > 0) walk(n.children, depth + 1);
    }
  };
  walk(roots, 0);

  if (items.length === 0) {
    void vscode.window.showInformationMessage('No symbols found in this file.');
    return;
  }

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: 'Filter structure by method, HTTP route (GET /...), @Tx, @Async, DI, 🔒 sync...',
    matchOnDescription: true,
    matchOnDetail: false,
  });
  if (!picked) return;

  const pos = new vscode.Position(picked.line, picked.col);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
}
