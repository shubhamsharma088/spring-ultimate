import * as vscode from 'vscode';

export type TreeExpandMode = 'default' | 'expanded' | 'collapsed';

/**
 * Shared expand/collapse-all controller for sidebar `TreeDataProvider` views.
 * Assigning an epoch-scoped `item.id` ensures VS Code immediately applies the
 * toggled state even to branches the user previously expanded or collapsed manually.
 */
export class TreeExpandState {
  private mode: TreeExpandMode = 'default';
  private epoch = 0;
  private allExpanded: boolean;

  constructor(
    private readonly contextKey: string,
    initiallyExpanded: boolean
  ) {
    this.allExpanded = initiallyExpanded;
    void vscode.commands.executeCommand('setContext', this.contextKey, this.allExpanded);
  }

  public isAllExpanded(): boolean {
    return this.allExpanded;
  }

  public getMode(): TreeExpandMode {
    return this.mode;
  }

  public expandAll(): void {
    this.mode = 'expanded';
    this.epoch++;
    this.allExpanded = true;
    void vscode.commands.executeCommand('setContext', this.contextKey, true);
  }

  public collapseAll(): void {
    this.mode = 'collapsed';
    this.epoch++;
    this.allExpanded = false;
    void vscode.commands.executeCommand('setContext', this.contextKey, false);
  }

  public toggle(): boolean {
    if (this.allExpanded) {
      this.collapseAll();
    } else {
      this.expandAll();
    }
    return this.allExpanded;
  }

  /**
   * Applies the active expand/collapse-all override to a collapsible `TreeItem`
   * without mutating leaf items or items explicitly flagged `skipExpandAll`.
   */
  public apply<T extends vscode.TreeItem>(item: T, skipExpandAll = false): T {
    if (item.collapsibleState === vscode.TreeItemCollapsibleState.None) {
      return item;
    }
    if (this.mode === 'default') {
      return item;
    }

    const baseId = item.id ?? `${item.contextValue ?? 'node'}:${typeof item.label === 'string' ? item.label : (item.label?.label ?? '')}`;
    const cleanBase = baseId.includes('#exp') ? baseId.slice(0, baseId.lastIndexOf('#exp')) : baseId;
    item.id = `${cleanBase}#exp${this.epoch}`;

    if (this.mode === 'collapsed') {
      item.collapsibleState = vscode.TreeItemCollapsibleState.Collapsed;
    } else if (this.mode === 'expanded' && !skipExpandAll) {
      item.collapsibleState = vscode.TreeItemCollapsibleState.Expanded;
    }
    return item;
  }
}
