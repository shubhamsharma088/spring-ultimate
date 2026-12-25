import { describe, expect, it } from 'vitest';
import { explainGenericAtPosition, explainGenericInDocument } from '../src/navigation/javaGenericsExplainer';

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

  it('explains common single-arg generics, diamond operator, method type params, type witnesses, and annotations', () => {
    const listInfo = explainGenericAtPosition('List<String> names;', 2);
    expect(listInfo).toBeDefined();
    expect(listInfo?.rawDisplay).toBe('List<String>');
    expect(listInfo?.summary).toContain('List');
    expect(listInfo?.summary).toContain('String');

    const optInfo = explainGenericAtPosition('Optional<Order> order = Optional.empty();', 3);
    expect(optInfo).toBeDefined();
    expect(optInfo?.summary).toContain('Optional');
    expect(optInfo?.summary).toContain('Order');

    const diamondLine = 'Map<String, Integer> counts = new HashMap<>();';
    const diamondInfo = explainGenericAtPosition(diamondLine, diamondLine.indexOf('HashMap') + 3);
    expect(diamondInfo).toBeDefined();
    expect(diamondInfo?.rawDisplay).toBe('HashMap<>');
    expect(diamondInfo?.summary).toContain('diamond operator');
    expect(diamondInfo?.pecsNotes.some((n) => n.includes('Diamond Operator'))).toBe(true);

    const methodGenLine = 'public <T> List<T> wrap(T item) {';
    const tpInfo = explainGenericAtPosition(methodGenLine, methodGenLine.indexOf('<T>') + 1);
    expect(tpInfo).toBeDefined();
    expect(tpInfo?.node.kind).toBe('type-param-list');
    expect(tpInfo?.summary).toContain('`T`');

    const multiTpLine = 'public static <K, V extends Number> Map<K, V> merge(Map<K, V> a) {';
    const multiTp = explainGenericAtPosition(multiTpLine, multiTpLine.indexOf('Number'));
    expect(multiTp).toBeDefined();
    expect(multiTp?.node.kind).toBe('type-param-list');
    expect(multiTp?.summary).toContain('2 generic type parameters');

    const witnessLine = 'var empty = Collections.<String>emptyList();';
    const witnessInfo = explainGenericAtPosition(witnessLine, witnessLine.indexOf('<String>') + 2);
    expect(witnessInfo).toBeDefined();
    expect(witnessInfo?.node.kind).toBe('type-witness');
    expect(witnessInfo?.summary).toContain('type witness');

    const annotatedLine = 'Map<@NotBlank String, @Nullable List<@Valid Order>> grouped;';
    const annotatedInfo = explainGenericAtPosition(annotatedLine, annotatedLine.indexOf('List') + 1);
    expect(annotatedInfo).toBeDefined();
    expect(annotatedInfo?.summary).toContain('Map');
    expect(annotatedInfo?.summary).toContain('Order');
  });

  it('does not misparse class/interface extends clauses and supports multi-line generics', () => {
    const repoLine = 'public interface OrderRepository extends JpaRepository<Order, Long> {';
    expect(explainGenericAtPosition(repoLine, repoLine.indexOf('OrderRepository') + 2)).toBeUndefined();
    expect(explainGenericAtPosition(repoLine, repoLine.indexOf('extends') + 2)).toBeUndefined();
    const repoGen = explainGenericAtPosition(repoLine, repoLine.indexOf('JpaRepository') + 2);
    expect(repoGen).toBeDefined();
    expect(repoGen?.rawDisplay).toBe('JpaRepository<Order, Long>');
    expect(repoGen?.summary).toContain('JPA Repository');

    const multiLines = [
      'public class OrderService {',
      '  private Map<',
      '      String,',
      '      List<? extends Order>',
      '  > ordersByCustomer;',
      '}',
    ];
    const multiInfo = explainGenericInDocument(multiLines, 3, multiLines[3].indexOf('Order') + 1);
    expect(multiInfo).toBeDefined();
    expect(multiInfo?.startLine).toBe(1);
    expect(multiInfo?.endLine).toBe(4);
    expect(multiInfo?.rawDisplay).toBe('Map<String, List<? extends Order>>');
    expect(multiInfo?.pecsNotes.some((n) => n.includes('Producer Extends'))).toBe(true);
  });

  it('skips comparison expressions, ternaries, and non-generic code', () => {
    expect(explainGenericAtPosition('if (a < b && c > d) {', 6)).toBeUndefined();
    expect(explainGenericAtPosition('boolean ok = A < B ? C > D : E;', 14)).toBeUndefined();
    expect(explainGenericAtPosition('if (x > 0 && a < b) {', 15)).toBeUndefined();
    expect(explainGenericAtPosition('int x = 1;', 2)).toBeUndefined();
    expect(explainGenericAtPosition('// Map<String, List<Order>>', 8)).toBeUndefined();
    expect(explainGenericAtPosition('String s = "Map<String, List<Order>>";', 16)).toBeUndefined();
  });
});
