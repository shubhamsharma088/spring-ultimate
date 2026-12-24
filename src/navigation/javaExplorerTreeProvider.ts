import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { JavaTypeDeep } from '../index/javaCodeAnalyzer';

export class JavaExplorerNode extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    public readonly childrenFn?: () => JavaExplorerNode[]
  ) {
    super(label, collapsibleState);
  }
}

export class JavaExplorerTreeProvider implements vscode.TreeDataProvider<JavaExplorerNode> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<JavaExplorerNode | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly index: SpringIndex) {
    index.onDidChange(() => this._onDidChangeTreeData.fire());
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: JavaExplorerNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: JavaExplorerNode): JavaExplorerNode[] {
    if (element?.childrenFn) {
      return element.childrenFn();
    }

    const jm = this.index.getJavaCodeModel();
    const s = jm.summary;
    if (s.fileCount === 0) {
      const empty = new JavaExplorerNode('No Java files in this window', vscode.TreeItemCollapsibleState.None);
      empty.iconPath = new vscode.ThemeIcon('info');
      return [empty];
    }

    const nodes: JavaExplorerNode[] = [];

    // 1. Open Full Expert Java Panel button
    const openPanel = new JavaExplorerNode(
      `Open Java Inspector Panel (${s.healthScore}/100)`,
      vscode.TreeItemCollapsibleState.None
    );
    openPanel.description = `${s.typeCount} types • ${s.methodCount} methods • CC ${s.avgComplexity}`;
    openPanel.iconPath = new vscode.ThemeIcon(
      'symbol-class',
      new vscode.ThemeColor(s.healthScore >= 80 ? 'charts.green' : s.healthScore >= 60 ? 'charts.orange' : 'charts.red')
    );
    openPanel.command = {
      command: 'springUltimate.openJavaPanel',
      title: 'Open Java Inspector Panel',
    };
    nodes.push(openPanel);

    // 2. Audit Findings summary node
    if (jm.smells.length > 0) {
      const auditNode = new JavaExplorerNode(
        `Java Audit Findings (${jm.smells.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          jm.smells.slice(0, 30).map((sm) => {
            const item = new JavaExplorerNode(sm.title, vscode.TreeItemCollapsibleState.None);
            item.description = `${sm.category} • ${sm.fileName}:${sm.line + 1}`;
            item.tooltip = `${sm.detail}\n\nFix: ${sm.suggestion}`;
            item.iconPath = new vscode.ThemeIcon(
              sm.severity === 'error' ? 'error' : sm.severity === 'warn' ? 'warning' : 'info',
              new vscode.ThemeColor(
                sm.severity === 'error' ? 'charts.red' : sm.severity === 'warn' ? 'charts.orange' : 'charts.blue'
              )
            );
            item.command = {
              command: 'springUltimate.jumpToLocation',
              title: 'Jump to Finding',
              arguments: [sm.uri, sm.line, 0],
            };
            return item;
          })
      );
      auditNode.description = `${s.errorSmells}E / ${s.warnSmells}W / ${s.infoSmells}I`;
      auditNode.iconPath = new vscode.ThemeIcon(
        'shield',
        new vscode.ThemeColor(s.errorSmells > 0 ? 'charts.red' : s.warnSmells > 0 ? 'charts.orange' : 'charts.blue')
      );
      nodes.push(auditNode);
    }

    // 3. Top Complexity Hotspots
    const hotMain = jm.hotMethods.filter((m) => !m.isTest && (m.cyclomaticComplexity >= 5 || m.maxNestingDepth >= 3)).slice(0, 12);
    if (hotMain.length > 0) {
      const hotNode = new JavaExplorerNode(
        `Complexity Hotspots (${hotMain.length})`,
        vscode.TreeItemCollapsibleState.Collapsed,
        () =>
          hotMain.map((m) => {
            const item = new JavaExplorerNode(`${m.className}.${m.methodName}()`, vscode.TreeItemCollapsibleState.None);
            item.description = `CC ${m.cyclomaticComplexity} • depth ${m.maxNestingDepth} • ${m.loc}L`;
            item.iconPath = new vscode.ThemeIcon(
              'flame',
              new vscode.ThemeColor(m.cyclomaticComplexity >= 12 ? 'charts.red' : 'charts.orange')
            );
            item.command = {
              command: 'springUltimate.jumpToLocation',
              title: 'Jump to Method',
              arguments: [m.uri, m.line, 0],
            };
            return item;
          })
      );
      hotNode.iconPath = new vscode.ThemeIcon('flame', new vscode.ThemeColor('charts.orange'));
      nodes.push(hotNode);
    }

    // 4. Packages -> Types -> Methods/Fields
    const byPkg = new Map<string, JavaTypeDeep[]>();
    for (const t of jm.types) {
      const pkg = t.packageName || '(default)';
      const list = byPkg.get(pkg) ?? [];
      list.push(t);
      byPkg.set(pkg, list);
    }

    const pkgGroup = new JavaExplorerNode(
      `Packages (${byPkg.size})`,
      vscode.TreeItemCollapsibleState.Expanded,
      () =>
        [...byPkg.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([pkg, types]) => {
            const pMetric = jm.packages.find((p) => p.packageName === pkg);
            const pNode = new JavaExplorerNode(
              pkg,
              vscode.TreeItemCollapsibleState.Collapsed,
              () =>
                types.map((t) => {
                  const hasMembers = t.methods.length > 0 || t.fields.length > 0;
                  const tNode = new JavaExplorerNode(
                    t.name,
                    hasMembers ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                    () => [
                      ...t.fields.slice(0, 20).map((f) => {
                        const fn = new JavaExplorerNode(`${f.name}: ${f.type}`, vscode.TreeItemCollapsibleState.None);
                        fn.description = f.isFinal ? 'final' : f.isStatic ? 'static' : 'field';
                        fn.iconPath = new vscode.ThemeIcon('symbol-field');
                        fn.command = {
                          command: 'springUltimate.jumpToLocation',
                          title: 'Jump to Field',
                          arguments: [t.uri, f.line, 0],
                        };
                        return fn;
                      }),
                      ...t.methods.slice(0, 30).map((m) => {
                        const mn = new JavaExplorerNode(`${m.name}(${m.paramsSummary})`, vscode.TreeItemCollapsibleState.None);
                        mn.description = `${m.isConstructor ? 'ctor' : m.returnType} • CC ${m.cyclomaticComplexity}`;
                        mn.iconPath = new vscode.ThemeIcon(
                          m.isConstructor ? 'symbol-constructor' : 'symbol-method',
                          m.cyclomaticComplexity >= 12 ? new vscode.ThemeColor('charts.orange') : undefined
                        );
                        mn.command = {
                          command: 'springUltimate.jumpToLocation',
                          title: 'Jump to Method',
                          arguments: [t.uri, m.line, 0],
                        };
                        return mn;
                      }),
                    ]
                  );
                  tNode.description = `${t.kind} • ${t.methods.length}m • WMC ${t.wmc}${t.fanIn > 0 ? ` • in:${t.fanIn}` : ''}`;
                  tNode.iconPath = new vscode.ThemeIcon(
                    t.kind === 'interface'
                      ? 'symbol-interface'
                      : t.kind === 'enum'
                        ? 'symbol-enum'
                        : t.kind === 'record'
                          ? 'symbol-struct'
                          : 'symbol-class',
                    new vscode.ThemeColor(
                      t.kind === 'interface'
                        ? 'charts.blue'
                        : t.kind === 'record'
                          ? 'charts.purple'
                          : t.kind === 'enum'
                            ? 'charts.orange'
                            : 'charts.green'
                    )
                  );
                  tNode.command = {
                    command: 'springUltimate.jumpToLocation',
                    title: 'Open Type',
                    arguments: [t.uri, t.line, 0],
                  };
                  return tNode;
                })
            );
            pNode.description = `${types.length} types${pMetric ? ` • I=${pMetric.instability.toFixed(2)}` : ''}`;
            pNode.iconPath = new vscode.ThemeIcon('symbol-package');
            return pNode;
          })
    );
    pkgGroup.iconPath = new vscode.ThemeIcon('package');
    nodes.push(pkgGroup);

    return nodes;
  }
}
