import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { SpringBeanDef } from '../index/javaParser';
import { AutoCreatedBeanDef, BeanFilterMode } from '../index/autoBeansCatalog';
import { buildMiniBeanGraphDataUri } from './miniBeanGraphSvg';
import { TreeExpandState } from './treeExpandHelper';

export type { BeanFilterMode };

class BeanSectionNode extends vscode.TreeItem {
  constructor(
    label: string,
    description: string,
    icon: string | vscode.ThemeIcon,
    public readonly childrenFn: () => vscode.TreeItem[],
    collapsibleState = vscode.TreeItemCollapsibleState.Collapsed,
    public readonly beanDef?: SpringBeanDef,
    public readonly autoBeanDef?: AutoCreatedBeanDef
  ) {
    super(label, collapsibleState);
    this.description = description;
    this.iconPath = typeof icon === 'string' ? new vscode.ThemeIcon(icon) : icon;
  }
}

function iconForStereotype(stereo: string): vscode.ThemeIcon {
  switch (stereo) {
    case 'RestController':
    case 'Controller':
      return new vscode.ThemeIcon('globe', new vscode.ThemeColor('charts.blue'));
    case 'Service':
      return new vscode.ThemeIcon('symbol-interface', new vscode.ThemeColor('charts.green'));
    case 'Repository':
      return new vscode.ThemeIcon('database', new vscode.ThemeColor('charts.purple'));
    case 'Component':
      return new vscode.ThemeIcon('symbol-object', new vscode.ThemeColor('charts.purple'));
    case 'Configuration':
    case 'Bean':
      return new vscode.ThemeIcon('tools', new vscode.ThemeColor('charts.orange'));
    default:
      return new vscode.ThemeIcon('symbol-class', new vscode.ThemeColor('charts.green'));
  }
}

const AUTO_CATEGORY_LABELS: Record<AutoCreatedBeanDef['category'], string> = {
  core: 'Core Infrastructure',
  web: 'Web & Serialization',
  data: 'Data, JDBC & Cache',
  observability: 'Actuator & Micrometer',
  security: 'Security',
  messaging: 'Messaging & Streams',
  resilience: 'Resilience4j',
  ai: 'Spring AI',
  other: 'Other Auto-Configured',
};

export class BeansTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly indexSub: vscode.Disposable;

  private filterMode: BeanFilterMode = 'all';
  private searchQuery = '';
  private readonly expandState = new TreeExpandState('springUltimate.beans.allExpanded', false);

  constructor(private readonly index: SpringIndex) {
    this.indexSub = index.onDidChange(() => this._onDidChangeTreeData.fire());
  }

  public dispose(): void {
    this.indexSub.dispose();
    this._onDidChangeTreeData.dispose();
  }

  public getFilterMode(): BeanFilterMode {
    return this.filterMode;
  }

  public setFilterMode(mode: BeanFilterMode): void {
    this.filterMode = mode;
    this._onDidChangeTreeData.fire();
  }

  public getSearchQuery(): string {
    return this.searchQuery;
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim();
    this._onDidChangeTreeData.fire();
  }

  public expandAll(): void {
    this.expandState.expandAll();
    this._onDidChangeTreeData.fire();
  }

  public collapseAll(): void {
    this.expandState.collapseAll();
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return this.expandState.apply(element);
  }

  /** Lazily generates the tiny 1-hop SVG Bean Graph preview only while the user hovers a bean. */
  public resolveTreeItem(item: vscode.TreeItem, element: vscode.TreeItem): vscode.TreeItem {
    if (element instanceof BeanSectionNode && element.beanDef) {
      const b = element.beanDef;
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      md.appendMarkdown(`**User-Created Bean** \`@${b.stereotype}\` — \`${b.typeName}\` _(${b.beanName})_\n\n`);
      md.appendMarkdown(`![Mini Bean Graph](${buildMiniBeanGraphDataUri(this.index, b)})\n\n`);
      const graphArgs = encodeURIComponent(JSON.stringify([b.typeName]));
      md.appendMarkdown(`[$(type-hierarchy) Open Full Bean Graph](command:springUltimate.openBeanGraph?${graphArgs})`);
      item.tooltip = md;
    } else if (element instanceof BeanSectionNode && element.autoBeanDef) {
      const ab = element.autoBeanDef;
      const consumers = this.index.getConsumersOfAutoBean(ab);
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      md.appendMarkdown(`**Auto-Created Bean (Spring Boot)** — \`${ab.typeName}\` _(${ab.beanName})_\n\n`);
      md.appendMarkdown(`- **FQN:** \`${ab.fqn}\`\n`);
      md.appendMarkdown(`- **Source:** ${ab.source === 'actuator-live' ? 'Live Actuator `/actuator/beans`' : `Inferred from \`${ab.starterHint}\``}\n`);
      md.appendMarkdown(`- **Auto-Config / Package:** \`${ab.autoConfigClass}\`\n`);
      md.appendMarkdown(`- **Scope:** \`${ab.scope}\`\n`);
      if (ab.description) md.appendMarkdown(`\n${ab.description}\n`);
      if (consumers.length > 0) {
        md.appendMarkdown(
          `\n**Injected into workspace (${consumers.length}):** ${consumers
            .slice(0, 8)
            .map((c) => `\`${c.enclosingClass}.${c.fieldOrParamName}\``)
            .join(', ')}\n`
        );
      }
      item.tooltip = md;
    }
    return item;
  }

  private matchesSearch(haystack: string): boolean {
    if (!this.searchQuery) return true;
    return haystack.toLowerCase().includes(this.searchQuery.toLowerCase());
  }

  private renderAutoBeanNode(ab: AutoCreatedBeanDef, scopeKey: string): BeanSectionNode {
    const consumers = this.index.getConsumersOfAutoBean(ab);
    const descParts: string[] = [ab.beanName];
    if (consumers.length > 0) descParts.push(`in:${consumers.length}`);
    descParts.push(ab.source === 'actuator-live' ? 'live' : 'auto');

    const node = new BeanSectionNode(
      ab.typeName,
      descParts.join(' • '),
      new vscode.ThemeIcon(
        consumers.length > 0 ? 'sparkle' : 'circle-outline',
        new vscode.ThemeColor('charts.blue')
      ),
      () =>
        consumers.map((c) => {
          const item = new vscode.TreeItem(c.enclosingClass, vscode.TreeItemCollapsibleState.None);
          item.description = `${c.fieldOrParamName} (L${c.line + 1})`;
          item.iconPath = new vscode.ThemeIcon('symbol-reference');
          item.command = {
            command: 'springUltimate.jumpToLocation',
            title: 'Jump to Consumer',
            arguments: [c.uri, c.line, c.startCol],
          };
          return item;
        }),
      consumers.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
      undefined,
      ab
    );
    node.id = `auto:${scopeKey}:${ab.fqn}:${ab.beanName}`;

    node.command = {
      command: 'springUltimate.openBeanClass',
      title: `Open ${ab.typeName} Class`,
      arguments: [ab.fqn, ab.typeName, ab],
    };
    return node;
  }

  public getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element instanceof BeanSectionNode) {
      return element.childrenFn();
    }

    const items: vscode.TreeItem[] = [];

    // Filter active banner (identical pattern to PropertiesTreeProvider)
    if (this.searchQuery || this.filterMode !== 'all') {
      const modeLabel =
        this.filterMode === 'user'
          ? 'User-Created only'
          : this.filterMode === 'auto'
            ? 'Auto-Created only'
            : '';
      const searchLabel = this.searchQuery ? `search: "${this.searchQuery}"` : '';
      const banner = new vscode.TreeItem(
        `Filter active (${[searchLabel, modeLabel].filter(Boolean).join(', ')})`,
        vscode.TreeItemCollapsibleState.None
      );
      banner.description = 'Click to clear';
      banner.iconPath = new vscode.ThemeIcon('clear-all', new vscode.ThemeColor('charts.orange'));
      banner.command = {
        command: 'springUltimate.clearBeanFilter',
        title: 'Clear Bean Filter',
      };
      items.push(banner);
    }

    // 1. User-Created Beans (hidden when filterMode === 'auto')
    if (this.filterMode !== 'auto') {
      const userBeans = this.index
        .getBeans()
        .filter((b) => this.matchesSearch(`${b.typeName} ${b.beanName} ${b.stereotype} ${b.fqn}`));

      const byStereotype = new Map<string, typeof userBeans>();
      for (const b of userBeans) {
        const list = byStereotype.get(b.stereotype) ?? [];
        list.push(b);
        byStereotype.set(b.stereotype, list);
      }

      for (const [stereo, list] of byStereotype.entries()) {
        const stereoNode = new BeanSectionNode(
            `@${stereo}`,
            `${list.length} user`,
            iconForStereotype(stereo),
            () =>
              list.map((b, bIdx) => {
                const beanUniqueKey = `${b.uri.toString()}:${b.line}:${b.col}:${b.beanName}:${bIdx}`;
                const consumers = this.index.getInjectionsOfBean(b);
                const deps = this.index.getDependenciesOfBean(b);
                const hasLinks = consumers.length > 0 || deps.length > 0;

                const descParts: string[] = [];
                if (consumers.length > 0) descParts.push(`in:${consumers.length}`);
                if (deps.length > 0) descParts.push(`out:${deps.length}`);

                const beanNode = new BeanSectionNode(
                  b.typeName,
                  descParts.length > 0 ? `${b.beanName} • ${descParts.join('  ')}` : b.beanName,
                  iconForStereotype(b.stereotype),
                  () => {
                    const children: vscode.TreeItem[] = [];
                    if (consumers.length > 0) {
                      const inNode = new BeanSectionNode(
                          `Injected Into (${consumers.length})`,
                          'consumers',
                          new vscode.ThemeIcon('arrow-left', new vscode.ThemeColor('charts.blue')),
                          () =>
                            consumers.map((c) => {
                              const item = new vscode.TreeItem(
                                c.enclosingClass,
                                vscode.TreeItemCollapsibleState.None
                              );
                              item.description = `${c.fieldOrParamName} (L${c.line + 1})`;
                              item.iconPath = new vscode.ThemeIcon('symbol-reference');
                              item.command = {
                                command: 'springUltimate.jumpToLocation',
                                title: 'Jump to Consumer',
                                arguments: [c.uri, c.line, c.startCol],
                              };
                              return item;
                            }),
                          vscode.TreeItemCollapsibleState.Expanded
                        );
                      inNode.id = `bean:${beanUniqueKey}:in`;
                      children.push(inNode);
                    }
                    if (deps.length > 0) {
                      const outNode = new BeanSectionNode(
                          `Depends On (${deps.length})`,
                          'injected beans',
                          new vscode.ThemeIcon('arrow-right', new vscode.ThemeColor('charts.green')),
                          () =>
                            deps.flatMap((d) =>
                              d.targets.map((t) => {
                                const item = new vscode.TreeItem(
                                  t.typeName,
                                  vscode.TreeItemCollapsibleState.None
                                );
                                item.description = `@${t.stereotype} • ${d.injection.fieldOrParamName}`;
                                item.iconPath = new vscode.ThemeIcon('symbol-interface');
                                item.command = {
                                  command: 'springUltimate.jumpToLocation',
                                  title: 'Jump to Dependency Bean',
                                  arguments: [t.uri, t.line, t.col],
                                };
                                return item;
                              })
                            ),
                          vscode.TreeItemCollapsibleState.Expanded
                        );
                      outNode.id = `bean:${beanUniqueKey}:out`;
                      children.push(outNode);
                    }
                    return children;
                  },
                  hasLinks
                    ? vscode.TreeItemCollapsibleState.Collapsed
                    : vscode.TreeItemCollapsibleState.None,
                  b
                );
                beanNode.id = `bean:${beanUniqueKey}`;
                beanNode.command = {
                  command: 'springUltimate.jumpToLocation',
                  title: 'Jump to Bean',
                  arguments: [b.uri, b.line, b.col],
                };
                return beanNode;
              }),
            vscode.TreeItemCollapsibleState.Expanded
          );
        stereoNode.id = `stereo:${stereo}`;
        items.push(stereoNode);
      }
    }

    // 2. Auto-Created (Spring Boot) Beans (hidden when filterMode === 'user')
    if (this.filterMode !== 'user') {
      const autoBeans = this.index
        .getAutoCreatedBeans()
        .filter((ab) =>
          this.matchesSearch(
            `${ab.typeName} ${ab.beanName} ${ab.fqn} ${ab.autoConfigClass} ${ab.starterHint} ${ab.category}`
          )
        );

      if (autoBeans.length > 0) {
        const isLive = this.index.hasLiveRuntimeBeans();
        const injectedAuto = autoBeans.filter((ab) => this.index.getConsumersOfAutoBean(ab).length > 0);
        const byCat = new Map<AutoCreatedBeanDef['category'], AutoCreatedBeanDef[]>();
        for (const ab of autoBeans) {
          const list = byCat.get(ab.category) ?? [];
          list.push(ab);
          byCat.set(ab.category, list);
        }

        const autoRoot = new BeanSectionNode(
          'Auto-Created (Spring Boot)',
          `${autoBeans.length}${injectedAuto.length > 0 ? ` • ${injectedAuto.length} injected` : ''} • ${
            isLive ? 'live Actuator' : 'inferred'
          }`,
          new vscode.ThemeIcon('sparkle', new vscode.ThemeColor('charts.blue')),
          () => {
            const groups: vscode.TreeItem[] = [];
            if (injectedAuto.length > 0 && !this.searchQuery) {
              const injGroup = new BeanSectionNode(
                'Injected Into Your Code',
                `${injectedAuto.length}`,
                new vscode.ThemeIcon('plug', new vscode.ThemeColor('charts.green')),
                () => injectedAuto.map((ab, idx) => this.renderAutoBeanNode(ab, `inj:${idx}`)),
                vscode.TreeItemCollapsibleState.Expanded
              );
              injGroup.id = 'autoGroup:injected';
              groups.push(injGroup);
            }
            for (const [cat, list] of byCat.entries()) {
              const catGroup = new BeanSectionNode(
                AUTO_CATEGORY_LABELS[cat] || cat,
                `${list.length}`,
                new vscode.ThemeIcon('package', new vscode.ThemeColor('charts.blue')),
                () => list.slice(0, 120).map((ab, idx) => this.renderAutoBeanNode(ab, `cat:${cat}:${idx}`)),
                this.searchQuery || this.filterMode === 'auto'
                  ? vscode.TreeItemCollapsibleState.Expanded
                  : vscode.TreeItemCollapsibleState.Collapsed
              );
              catGroup.id = `autoGroup:cat:${cat}`;
              groups.push(catGroup);
            }
            return groups;
          },
          this.searchQuery || this.filterMode === 'auto'
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.Collapsed
        );
        autoRoot.id = 'autoGroup:root';
        items.push(autoRoot);
      }
    }

    if (items.length === 0 || (items.length === 1 && (this.searchQuery || this.filterMode !== 'all'))) {
      const empty = new vscode.TreeItem('No matching Spring beans', vscode.TreeItemCollapsibleState.None);
      empty.iconPath = new vscode.ThemeIcon('info');
      items.push(empty);
    }

    return items;
  }
}
