import type { SpringBeanDef, SpringBeanInjection } from './javaParser';

export interface BeanDependencyEdge {
  from: string;
  to: string;
  field: string;
}

export interface BeanDependencyGraph {
  nodes: SpringBeanDef[];
  edges: BeanDependencyEdge[];
  cycles: string[][];
}

/**
 * Pure bean dependency graph & DFS cycle builder extracted from SpringIndex
 * so graph construction and cycle detection are independently unit-testable.
 */
export function buildBeanDependencyGraph(
  nodes: SpringBeanDef[],
  injections: SpringBeanInjection[],
  resolveTargets: (targetType: string, qualifier?: string) => SpringBeanDef[]
): BeanDependencyGraph {
  const nodeNames = new Set(nodes.map((n) => n.typeName));
  const adj = new Map<string, Set<string>>();
  const edges: BeanDependencyEdge[] = [];
  const edgeDedup = new Set<string>();

  for (const inj of injections) {
    if (!nodeNames.has(inj.enclosingClass)) continue;
    const targets = resolveTargets(inj.targetType, inj.qualifier);
    for (const target of targets) {
      if (target.typeName === inj.enclosingClass) continue;
      const edgeKey = `${inj.enclosingClass}->${target.typeName}`;
      if (edgeDedup.has(edgeKey)) continue;
      edgeDedup.add(edgeKey);
      edges.push({ from: inj.enclosingClass, to: target.typeName, field: inj.fieldOrParamName });
      const set = adj.get(inj.enclosingClass) ?? new Set<string>();
      set.add(target.typeName);
      adj.set(inj.enclosingClass, set);
    }
  }

  // Detect cycles via DFS
  const cycles: string[][] = [];
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];

  const dfs = (u: string) => {
    visited.add(u);
    onStack.add(u);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      if (!visited.has(v)) {
        dfs(v);
      } else if (onStack.has(v)) {
        const idx = stack.indexOf(v);
        if (idx >= 0) {
          cycles.push([...stack.slice(idx), v]);
        }
      }
    }
    stack.pop();
    onStack.delete(u);
  };

  for (const n of nodes) {
    if (!visited.has(n.typeName)) {
      dfs(n.typeName);
    }
  }

  return { nodes, edges, cycles };
}
