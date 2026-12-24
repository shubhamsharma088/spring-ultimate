import { describe, expect, it } from 'vitest';
import {
  buildExcludeGlob,
  buildIgnoreSegments,
  DEFAULT_INDEX_EXCLUDES,
  hashContent,
  processInChunks,
  shouldIgnorePath,
} from '../src/index/fileScanner';
import { buildBeanDependencyGraph } from '../src/index/graphBuilder';
import type { SpringBeanDef, SpringBeanInjection } from '../src/index/javaParser';
import { mockUri } from './helpers';

describe('fileScanner', () => {
  it('builds exclude globs and matches ignored path segments across platforms', () => {
    const glob = buildExcludeGlob(DEFAULT_INDEX_EXCLUDES);
    expect(glob).toContain('**/out/**');
    expect(glob).toContain('**/.gradle/**');
    expect(glob).not.toContain('spring-ultimate-ext');

    const segs = buildIgnoreSegments(DEFAULT_INDEX_EXCLUDES);
    expect(shouldIgnorePath('/repo/service/target/classes/App.java', segs)).toBe(true);
    expect(shouldIgnorePath('C:\\repo\\app\\.gradle\\cache\\Foo.kt', segs)).toBe(true);
    expect(shouldIgnorePath('/repo/service/src/main/java/App.java', segs)).toBe(false);
  });

  it('produces deterministic content hashes', () => {
    expect(hashContent('class A {}')).toBe(hashContent('class A {}'));
    expect(hashContent('class A {}')).not.toBe(hashContent('class B {}'));
  });

  it('processes items in chunks and honors cancellation', async () => {
    const visited: number[] = [];
    const token = { isCancellationRequested: false };
    const completed = await processInChunks(
      [1, 2, 3, 4, 5, 6],
      2,
      async (n) => {
        visited.push(n);
        if (n === 4) token.isCancellationRequested = true;
      },
      token
    );
    expect(completed).toBe(false);
    expect(visited).toEqual([1, 2, 3, 4]);
  });
});

describe('buildBeanDependencyGraph', () => {
  const mkBean = (name: string): SpringBeanDef => ({
    beanName: name.charAt(0).toLowerCase() + name.slice(1),
    typeName: name,
    packageName: 'com.example',
    fqn: `com.example.${name}`,
    stereotype: 'Service',
    superTypes: [],
    uri: mockUri(`/ws/${name}.java`),
    line: 1,
    col: 1,
  });

  const mkInj = (from: string, to: string): SpringBeanInjection => ({
    fieldOrParamName: to.toLowerCase(),
    targetType: to,
    enclosingClass: from,
    injectionKind: 'constructorParam',
    isAutowiredField: false,
    uri: mockUri(`/ws/${from}.java`),
    line: 5,
    startCol: 1,
    endCol: 10,
  });

  it('constructs edges and detects circular dependencies', () => {
    const nodes = [mkBean('OrderService'), mkBean('PaymentService'), mkBean('AuditService')];
    const injections = [
      mkInj('OrderService', 'PaymentService'),
      mkInj('PaymentService', 'OrderService'),
      mkInj('OrderService', 'AuditService'),
    ];
    const graph = buildBeanDependencyGraph(nodes, injections, (type) =>
      nodes.filter((n) => n.typeName === type)
    );

    expect(graph.edges).toHaveLength(3);
    expect(graph.cycles).toHaveLength(1);
    expect(graph.cycles[0]).toEqual(['OrderService', 'PaymentService', 'OrderService']);
  });
});
