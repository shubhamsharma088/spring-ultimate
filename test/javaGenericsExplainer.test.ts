import { describe, expect, it } from 'vitest';
import { explainGenericAtPosition } from '../src/navigation/javaGenericsExplainer';

describe('javaGenericsExplainer', () => {
  it('explains nested generic Map with wildcard bounds and PECS notes', () => {
    const line = 'private Map<String, List<? extends Order>> ordersByCustomer;';
    const col = line.indexOf('List');
    const info = explainGenericAtPosition(line, col);

    expect(info).toBeDefined();
    expect(info?.node.raw).toBe('Map<String, List<? extends Order>>');
    expect(info?.depth).toBeGreaterThanOrEqual(3);
    expect(info?.summary).toContain('Map');
    expect(info?.summary).toContain('Order');
    expect(info?.summary).toContain('subtype');
    expect(info?.treeLines.some((l) => l.includes('Key: String'))).toBe(true);
    expect(info?.treeLines.some((l) => l.includes('Value: List'))).toBe(true);
    expect(info?.treeLines.some((l) => l.includes('? extends'))).toBe(true);
    expect(info?.pecsNotes.some((n) => n.includes('Producer Extends'))).toBe(true);
  });

  it('explains BiFunction with ? super and ? extends wildcards', () => {
    const line = 'BiFunction<? super Input, ? super Context, ? extends Result> fn;';
    const info = explainGenericAtPosition(line, 5);

    expect(info).toBeDefined();
    expect(info?.summary).toContain('BiFunction');
    expect(info?.pecsNotes.some((n) => n.includes('Consumer Super'))).toBe(true);
    expect(info?.pecsNotes.some((n) => n.includes('Producer Extends'))).toBe(true);
    expect(info?.treeLines.some((l) => l.includes('Input 1:'))).toBe(true);
    expect(info?.treeLines.some((l) => l.includes('Return:'))).toBe(true);
  });

  it('explains bounded intersection type parameters', () => {
    const line = 'public <T extends Comparable<? super T> & Serializable> T pick(T a, T b) {';
    const col = line.indexOf('Comparable');
    const info = explainGenericAtPosition(line, col);

    expect(info).toBeDefined();
    expect(info?.node.kind).toBe('bounded-param');
    expect(info?.summary).toContain('type parameter `T`');
    expect(info?.summary).toContain('Comparable');
    expect(info?.summary).toContain('Serializable');
    expect(info?.pecsNotes.some((n) => n.includes('Consumer Super'))).toBe(true);
  });

  it('explains Collector and Spring reactive types', () => {
    const line = 'Collector<Order, ?, Map<String, List<Order>>> c = null;';
    const info = explainGenericAtPosition(line, 2);
    expect(info).toBeDefined();
    expect(info?.summary).toContain('Collector');
    expect(info?.treeLines.some((l) => l.includes('Stream element: Order'))).toBe(true);
    expect(info?.treeLines.some((l) => l.includes('Accumulator: ?'))).toBe(true);
    expect(info?.treeLines.some((l) => l.includes('Final result: Map'))).toBe(true);
    expect(info?.pecsNotes.some((n) => n.includes('Unbounded wildcard'))).toBe(true);

    const monoLine = 'Mono<ResponseEntity<Page<UserDto>>> handle() {';
    const monoInfo = explainGenericAtPosition(monoLine, 1);
    expect(monoInfo).toBeDefined();
    expect(monoInfo?.summary).toContain('Reactive Mono');
    expect(monoInfo?.summary).toContain('HTTP Response');
    expect(monoInfo?.summary).toContain('Spring Data Page');
  });

  it('skips trivial single-arg generics and comparison expressions', () => {
    expect(explainGenericAtPosition('List<String> names;', 2)).toBeUndefined();
    expect(explainGenericAtPosition('if (a < b && c > d) {', 6)).toBeUndefined();
    expect(explainGenericAtPosition('int x = 1;', 2)).toBeUndefined();
  });
});
