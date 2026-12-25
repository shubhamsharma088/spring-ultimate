import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { SpringPropertyDef } from '../index/yamlParser';
import { SpringPropertyMetadata } from '../index/metadataLoader';
import { TreeExpandState } from './treeExpandHelper';

export type PropertyFilterMode = 'all' | 'supplied' | 'overridden' | 'defaults';
export type PropertyCopyFormat = 'yaml' | 'properties' | 'context';

interface UnifiedPropertyEntry {
  key: string;
  supplied?: SpringPropertyDef;
  resolvedValue?: string;
  defaultValue?: string;
  metadata?: SpringPropertyMetadata;
  kind: 'overridden' | 'supplied-custom' | 'default-only';
}

interface PropTrieNode {
  segment: string;
  fullPath: string;
  children: Map<string, PropTrieNode>;
  entry?: UnifiedPropertyEntry;
}

class PropBranchNode extends vscode.TreeItem {
  constructor(
    label: string,
    description: string,
    icon: vscode.ThemeIcon,
    public readonly fullPath: string,
    public readonly childrenFn: () => vscode.TreeItem[],
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(label, collapsibleState);
    this.description = description;
    this.iconPath = icon;
    this.contextValue = 'springPropBranch';
  }
}

class PropLeafNode extends vscode.TreeItem {
  constructor(label: string, public readonly entry: UnifiedPropertyEntry) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'springPropLeaf';
  }
}

function formatYamlScalar(val: string): string {
  if (val === '') return '""';
  if (/^(true|false|null|~|-?\d+(?:\.\d+)?)$/i.test(val)) return val;
  if (/[:#{}[\],&*?|>!%@`"'\\]|^\s|\s$/.test(val)) {
    return JSON.stringify(val);
  }
  return val;
}

function effectiveValue(entry: UnifiedPropertyEntry): string {
  return entry.supplied ? (entry.resolvedValue ?? entry.supplied.rawValue) : (entry.defaultValue ?? '');
}

function serializeTrieToYaml(node: PropTrieNode, indent = 0): string[] {
  const lines: string[] = [];
  const pad = '  '.repeat(indent);
  const children = [...node.children.values()].sort((a, b) => a.segment.localeCompare(b.segment));
  for (const ch of children) {
    const hasKids = ch.children.size > 0;
    if (!hasKids && ch.entry) {
      lines.push(`${pad}${ch.segment}: ${formatYamlScalar(effectiveValue(ch.entry))}`);
    } else if (hasKids) {
      lines.push(`${pad}${ch.segment}:`);
      if (ch.entry) {
        lines.push(`${pad}  # value: ${formatYamlScalar(effectiveValue(ch.entry))}`);
      }
      lines.push(...serializeTrieToYaml(ch, indent + 1));
    }
  }
  return lines;
}

function truncate(val: string, max = 42): string {
  return val.length > max ? val.slice(0, max) + '…' : val;
}

function countSubtree(node: PropTrieNode): { supplied: number; defaults: number } {
  let supplied = 0;
  let defaults = 0;
  if (node.entry) {
    if (node.entry.kind === 'default-only') defaults++;
    else supplied++;
  }
  for (const child of node.children.values()) {
    const c = countSubtree(child);
    supplied += c.supplied;
    defaults += c.defaults;
  }
  return { supplied, defaults };
}

/**
 * Compacts unique single-child chains just like YAML key compaction:
 * e.g. `threads -> virtual -> enabled` becomes a single leaf `threads.virtual.enabled`,
 * and `servlet -> multipart -> {max-file-size, max-request-size}` becomes `servlet.multipart`.
 */
function compactUniquePath(node: PropTrieNode): { label: string; target: PropTrieNode } {
  let cur = node;
  let label = node.segment;
  while (!cur.entry && cur.children.size === 1) {
    const onlyChild = cur.children.values().next().value as PropTrieNode;
    label = `${label}.${onlyChild.segment}`;
    cur = onlyChild;
  }
  return { label, target: cur };
}

export class PropertiesTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | void>();
  public readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly indexSub: vscode.Disposable;

  private searchQuery = '';
  private filterMode: PropertyFilterMode = 'all';
  private readonly expandState = new TreeExpandState('springUltimate.properties.allExpanded', false);

  constructor(private readonly index: SpringIndex) {
    this.indexSub = index.onDidChange(() => this._onDidChangeTreeData.fire());
  }

  public dispose(): void {
    this.indexSub.dispose();
    this._onDidChangeTreeData.dispose();
  }

  public getSearchQuery(): string {
    return this.searchQuery;
  }

  public setSearchQuery(query: string): void {
    this.searchQuery = query.trim();
    this._onDidChangeTreeData.fire();
  }

  public getFilterMode(): PropertyFilterMode {
    return this.filterMode;
  }

  public setFilterMode(mode: PropertyFilterMode): void {
    this.filterMode = mode;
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

  private buildUnifiedProperties(): UnifiedPropertyEntry[] {
    const activeProfile = this.index.getActiveProfile();
    const leafProps = this.index.getLeafProperties();
    const metadataList = this.index.getAllPropertyMetadata();
    const metaByKey = new Map(metadataList.map((m) => [m.name, m]));

    const suppliedByKey = new Map<string, SpringPropertyDef>();
    for (const p of leafProps) {
      const existing = suppliedByKey.get(p.key);
      if (
        !existing ||
        (p.profile === activeProfile && existing.profile !== activeProfile) ||
        (p.profile === 'default' && existing.profile !== activeProfile && existing.profile !== 'default')
      ) {
        suppliedByKey.set(p.key, p);
      }
    }

    const unified: UnifiedPropertyEntry[] = [];
    const seenKeys = new Set<string>();

    for (const [key, def] of suppliedByKey.entries()) {
      seenKeys.add(key);
      const meta = metaByKey.get(key);
      const resolved = this.index.resolveProperty(key) ?? def.rawValue;
      const defaultStr = meta?.defaultValue !== undefined ? String(meta.defaultValue) : undefined;
      unified.push({
        key,
        supplied: def,
        resolvedValue: resolved,
        defaultValue: defaultStr,
        metadata: meta,
        kind: defaultStr !== undefined ? 'overridden' : 'supplied-custom',
      });
    }

    for (const meta of metadataList) {
      if (seenKeys.has(meta.name)) continue;
      if (meta.defaultValue === undefined) continue;
      unified.push({
        key: meta.name,
        defaultValue: String(meta.defaultValue),
        metadata: meta,
        kind: 'default-only',
      });
    }

    const q = this.searchQuery.toLowerCase();
    return unified
      .filter((entry) => {
        if (this.filterMode === 'supplied' && entry.kind === 'default-only') return false;
        if (this.filterMode === 'overridden' && entry.kind !== 'overridden') return false;
        if (this.filterMode === 'defaults' && entry.kind !== 'default-only') return false;
        if (!q) return true;
        const hay = `${entry.key} ${entry.resolvedValue ?? ''} ${entry.defaultValue ?? ''} ${
          entry.metadata?.description ?? ''
        } ${entry.supplied?.fileName ?? ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  private buildPropertyTrie(entries: UnifiedPropertyEntry[]): PropTrieNode {
    const root: PropTrieNode = { segment: '', fullPath: '', children: new Map() };
    for (const entry of entries) {
      const segments = entry.key.split('.');
      let cur = root;
      let acc = '';
      for (const seg of segments) {
        acc = acc ? `${acc}.${seg}` : seg;
        let child = cur.children.get(seg);
        if (!child) {
          child = { segment: seg, fullPath: acc, children: new Map() };
          cur.children.set(seg, child);
        }
        cur = child;
      }
      cur.entry = entry;
    }
    return root;
  }

  private renderTrieNode(rawNode: PropTrieNode, expandAll: boolean): vscode.TreeItem {
    const { label, target } = compactUniquePath(rawNode);
    const hasChildren = target.children.size > 0;

    if (!hasChildren && target.entry) {
      return this.renderPropertyLeaf(label, target.entry);
    }

    const counts = countSubtree(target);
    const parts: string[] = [];
    if (counts.supplied > 0) parts.push(`${counts.supplied} supplied`);
    if (counts.defaults > 0) parts.push(`${counts.defaults} default${counts.defaults === 1 ? '' : 's'}`);

    const icon =
      counts.supplied > 0
        ? new vscode.ThemeIcon('symbol-namespace', new vscode.ThemeColor('charts.yellow'))
        : new vscode.ThemeIcon('symbol-namespace', new vscode.ThemeColor('charts.blue'));

    const branch = new PropBranchNode(
      label,
      parts.join(' • '),
      icon,
      target.fullPath,
      () => {
        const items: vscode.TreeItem[] = [];
        if (target.entry) {
          items.push(this.renderPropertyLeaf('(value)', target.entry));
        }
        const sortedChildren = [...target.children.values()].sort((a, b) => {
          const ca = compactUniquePath(a);
          const cb = compactUniquePath(b);
          const aFolder = ca.target.children.size > 0 ? 0 : 1;
          const bFolder = cb.target.children.size > 0 ? 0 : 1;
          return aFolder - bFolder || ca.label.localeCompare(cb.label);
        });
        for (const ch of sortedChildren) {
          items.push(this.renderTrieNode(ch, expandAll));
        }
        return items;
      },
      expandAll ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
    );
    branch.id = `prop:${target.fullPath}`;
    return branch;
  }

  private renderPropertyLeaf(label: string, entry: UnifiedPropertyEntry): vscode.TreeItem {
    const item = new PropLeafNode(label, entry);
    const md = new vscode.MarkdownString();
    md.appendMarkdown(`**\`${entry.key}\`**\n\n`);

    if (entry.supplied) {
      const val = entry.resolvedValue ?? entry.supplied.rawValue;
      const isSameAsDefault = entry.defaultValue !== undefined && val === entry.defaultValue;
      if (entry.kind === 'overridden') {
        item.description = isSameAsDefault
          ? `${truncate(val)} (matches default) • ${entry.supplied.fileName}`
          : `${truncate(val)} (default: ${truncate(entry.defaultValue ?? '', 18)}) • ${entry.supplied.fileName}`;
        item.iconPath = new vscode.ThemeIcon('symbol-property', new vscode.ThemeColor('charts.green'));
        md.appendMarkdown(
          `- **Supplied Value:** \`${val}\` _(${entry.supplied.fileName}:${entry.supplied.line + 1}, profile: ${entry.supplied.profile})_\n`
        );
        md.appendMarkdown(`- **Spring Default:** \`${entry.defaultValue}\`\n`);
      } else {
        item.description = `${truncate(val)} • ${entry.supplied.fileName}`;
        item.iconPath = new vscode.ThemeIcon('key', new vscode.ThemeColor('charts.yellow'));
        md.appendMarkdown(
          `- **Supplied Value:** \`${val}\` _(${entry.supplied.fileName}:${entry.supplied.line + 1}, profile: ${entry.supplied.profile})_\n`
        );
      }
      item.command = {
        command: 'springUltimate.jumpToLocation',
        title: 'Jump to Property in Config',
        arguments: [entry.supplied.uri, entry.supplied.line, entry.supplied.startCol],
      };
    } else {
      const defVal = entry.defaultValue ?? '';
      item.description = `${truncate(defVal)} (Spring default)`;
      item.iconPath = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('charts.blue'));
      md.appendMarkdown(`- **Spring Boot Default:** \`${defVal}\` _(not overridden in application.yml)_\n`);
      md.appendMarkdown(`\n_Click to override this default in your application config._\n`);
      item.command = {
        command: 'springUltimate.overrideDefaultProperty',
        title: 'Override Default in application.yml',
        arguments: [entry.key, defVal],
      };
    }

    if (entry.metadata?.type) {
      md.appendMarkdown(`- **Type:** \`${entry.metadata.type}\`\n`);
    }
    if (entry.metadata?.description) {
      md.appendMarkdown(`\n${entry.metadata.description}\n`);
    }

    const usages = this.index.getPropertyUsages(entry.key);
    if (usages.length > 0) {
      md.appendMarkdown(
        `\n**Referenced in Java:** ${usages.map((u) => `\`${u.enclosingClass}:${u.line + 1}\``).join(', ')}`
      );
    }

    item.tooltip = md;
    return item;
  }

  public formatVisibleProperties(
    format: PropertyCopyFormat,
    scopeNode?: vscode.TreeItem
  ): { text: string; count: number; scopeLabel: string } {
    let entries = this.buildUnifiedProperties();
    let scopeLabel = this.searchQuery || this.filterMode !== 'all' ? 'filtered view' : 'all shown properties';

    if (scopeNode instanceof PropLeafNode) {
      entries = [scopeNode.entry];
      scopeLabel = scopeNode.entry.key;
    } else if (scopeNode instanceof PropBranchNode) {
      const prefix = scopeNode.fullPath;
      entries = entries.filter((e) => e.key === prefix || e.key.startsWith(`${prefix}.`));
      scopeLabel = `${prefix}.*`;
    }

    if (entries.length === 0) {
      return { text: '', count: 0, scopeLabel };
    }

    if (format === 'yaml') {
      const trie = this.buildPropertyTrie(entries);
      return { text: serializeTrieToYaml(trie).join('\n'), count: entries.length, scopeLabel };
    }

    if (format === 'properties') {
      const text = entries.map((e) => `${e.key}=${effectiveValue(e)}`).join('\n');
      return { text, count: entries.length, scopeLabel };
    }

    // Annotated summary (supplied vs Spring default)
    const filterParts: string[] = [`profile=${this.index.getActiveProfile()}`];
    if (this.filterMode !== 'all') filterParts.push(`mode=${this.filterMode}`);
    if (this.searchQuery) filterParts.push(`search="${this.searchQuery}"`);
    const header = `# Spring Properties (${entries.length} • ${scopeLabel} • ${filterParts.join(', ')})`;
    const body = entries.map((e) => {
      const val = effectiveValue(e);
      if (e.kind === 'overridden') {
        return `${e.key} = ${val}  [supplied: ${e.supplied?.fileName}, default: ${e.defaultValue}]`;
      }
      if (e.kind === 'supplied-custom') {
        return `${e.key} = ${val}  [supplied: ${e.supplied?.fileName}]`;
      }
      return `${e.key} = ${val}  [Spring default]`;
    });
    return { text: [header, ...body].join('\n'), count: entries.length, scopeLabel };
  }

  public getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (element instanceof PropBranchNode) {
      return element.childrenFn();
    }

    const items: vscode.TreeItem[] = [];

    if (this.searchQuery || this.filterMode !== 'all') {
      const modeText = this.filterMode !== 'all' ? `mode: ${this.filterMode}` : '';
      const searchText = this.searchQuery ? `search: "${this.searchQuery}"` : '';
      const banner = new vscode.TreeItem(
        `Filter active (${[searchText, modeText].filter(Boolean).join(', ')})`,
        vscode.TreeItemCollapsibleState.None
      );
      banner.description = 'Click to clear';
      banner.iconPath = new vscode.ThemeIcon('clear-all', new vscode.ThemeColor('charts.orange'));
      banner.command = {
        command: 'springUltimate.clearPropertyFilter',
        title: 'Clear Property Filter',
      };
      items.push(banner);
    }

    const props = this.buildUnifiedProperties();
    if (props.length === 0) {
      const empty = new vscode.TreeItem('No matching Spring properties', vscode.TreeItemCollapsibleState.None);
      empty.iconPath = new vscode.ThemeIcon('info');
      items.push(empty);
      return items;
    }

    const trie = this.buildPropertyTrie(props);
    const expandAll = Boolean(this.searchQuery);

    const sortedRoots = [...trie.children.values()].sort((a, b) => {
      const ca = compactUniquePath(a);
      const cb = compactUniquePath(b);
      const aFolder = ca.target.children.size > 0 ? 0 : 1;
      const bFolder = cb.target.children.size > 0 ? 0 : 1;
      return aFolder - bFolder || ca.label.localeCompare(cb.label);
    });

    for (const rootChild of sortedRoots) {
      items.push(this.renderTrieNode(rootChild, expandAll));
    }

    return items;
  }
}
