import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  commands: {
    executeCommand: vi.fn().mockResolvedValue(undefined),
  },
  TreeItemCollapsibleState: {
    None: 0,
    Collapsed: 1,
    Expanded: 2,
  },
}));

import * as vscode from 'vscode';
import { TreeExpandState } from '../src/navigation/treeExpandHelper';

describe('TreeExpandState', () => {
  it('toggles mode and updates epoch-scoped IDs while preserving unique base IDs', () => {
    const state = new TreeExpandState('springUltimate.beans.allExpanded', false);
    expect(state.isAllExpanded()).toBe(false);
    expect(state.getMode()).toBe('default');

    const itemA = {
      id: 'auto:inj:0:com.fasterxml.jackson.databind.ObjectMapper:jacksonObjectMapper',
      label: 'ObjectMapper',
      collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
    } as vscode.TreeItem;

    const itemB = {
      id: 'auto:cat:web:0:com.fasterxml.jackson.databind.ObjectMapper:jacksonObjectMapper',
      label: 'ObjectMapper',
      collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
    } as vscode.TreeItem;

    // Default mode leaves items untouched
    state.apply(itemA);
    state.apply(itemB);
    expect(itemA.id).not.toBe(itemB.id);
    expect(itemA.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);

    // Expand all expands both and keeps distinct IDs
    state.expandAll();
    expect(state.isAllExpanded()).toBe(true);
    state.apply(itemA);
    state.apply(itemB);
    expect(itemA.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
    expect(itemB.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Expanded);
    expect(itemA.id).not.toBe(itemB.id);
    expect(itemA.id?.endsWith('#exp1')).toBe(true);

    // Calling apply twice is idempotent
    const firstId = itemA.id;
    state.apply(itemA);
    expect(itemA.id).toBe(firstId);

    // Collapse all collapses and increments epoch cleanly without stacking #exp suffixes
    state.collapseAll();
    expect(state.isAllExpanded()).toBe(false);
    state.apply(itemA);
    expect(itemA.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
    expect(itemA.id?.endsWith('#exp2')).toBe(true);
    expect(itemA.id?.split('#exp')).toHaveLength(2);
  });

  it('skips leaf items and respects skipExpandAll for lazy nodes', () => {
    const state = new TreeExpandState('springUltimate.actuator.allExpanded', true);
    state.expandAll();

    const leaf = {
      label: 'leaf',
      collapsibleState: vscode.TreeItemCollapsibleState.None,
    } as vscode.TreeItem;
    state.apply(leaf);
    expect(leaf.id).toBeUndefined();
    expect(leaf.collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);

    const lazyMetric = {
      label: 'jvm.memory.used',
      contextValue: 'actuatorMetric',
      collapsibleState: vscode.TreeItemCollapsibleState.Collapsed,
    } as vscode.TreeItem;
    state.apply(lazyMetric, true);
    expect(lazyMetric.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
    expect(lazyMetric.id?.endsWith('#exp1')).toBe(true);
  });
});
