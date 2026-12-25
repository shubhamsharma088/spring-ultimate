import { describe, expect, it } from 'vitest';
import { tokenizeJava } from '../src/locks/javaLexer';

describe('javaLexer', () => {
  it('skips line and block comments while preserving exact line/column numbers', () => {
    const src = [
      '// synchronized (fake)',
      '/* synchronized',
      '   still comment */',
      'class Foo {}',
    ].join('\n');

    const tokens = tokenizeJava(src).filter((t) => t.kind !== 'eof');
    expect(tokens.map((t) => t.value)).toEqual(['class', 'Foo', '{', '}']);
    expect(tokens[0].line).toBe(3);
    expect(tokens[0].col).toBe(0);
    expect(tokens[1].line).toBe(3);
    expect(tokens[1].col).toBe(6);
  });

  it('tokenizes strings, text blocks, and escaped quotes without leaking keywords', () => {
    const src = [
      'String a = "synchronized (this) { \\"x\\" }";',
      'String b = """',
      '  synchronized (LOCK) {}',
      '  """;',
    ].join('\n');

    const tokens = tokenizeJava(src).filter((t) => t.kind !== 'eof');
    const syncTokens = tokens.filter((t) => t.kind === 'keyword' && t.value === 'synchronized');
    expect(syncTokens).toHaveLength(0);
    expect(tokens.some((t) => t.kind === 'string')).toBe(true);
    expect(tokens.some((t) => t.kind === 'textBlock')).toBe(true);
  });

  it('handles char literals, numbers, annotations, and multi-char operators', () => {
    const src = '@SuppressWarnings("all") int x = 0x1A; x >>>= 1; char c = \'\\\'\';';
    const tokens = tokenizeJava(src).filter((t) => t.kind !== 'eof');
    expect(tokens[0]).toMatchObject({ kind: 'annotation', value: '@' });
    expect(tokens.some((t) => t.kind === 'number' && t.value === '0x1A')).toBe(true);
    expect(tokens.some((t) => t.kind === 'operator' && t.value === '>>>=')).toBe(true);
    expect(tokens.some((t) => t.kind === 'char')).toBe(true);
  });
});
