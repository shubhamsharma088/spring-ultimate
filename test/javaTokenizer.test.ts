import { describe, expect, it } from 'vitest';
import {
  extractAnnotationArguments,
  readBalancedParens,
  stripCommentsPreservingLayout,
} from '../src/index/javaTokenizer';

describe('javaTokenizer', () => {
  it('strips line and block comments while preserving line count and string contents', () => {
    const src = [
      'package com.example;',
      '// @GetMapping("/fake")',
      '/* multi-line',
      '   @Service */',
      'String url = "https://example.com/*not-a-comment*/";',
    ].join('\n');

    const stripped = stripCommentsPreservingLayout(src);
    expect(stripped.split('\n')).toHaveLength(src.split('\n').length);
    expect(stripped).not.toContain('@GetMapping');
    expect(stripped).not.toContain('@Service');
    expect(stripped).toContain('"https://example.com/*not-a-comment*/"');
  });

  it('reads balanced parentheses ignoring parens inside strings and text blocks', () => {
    const src = '@Query(value = "SELECT COUNT(o) FROM Order o WHERE o.id IN (:ids)", nativeQuery = true)';
    const openIdx = src.indexOf('(');
    const res = readBalancedParens(src, openIdx);
    expect(res?.content).toBe(
      'value = "SELECT COUNT(o) FROM Order o WHERE o.id IN (:ids)", nativeQuery = true'
    );
    expect(res?.closeIndex).toBe(src.length - 1);
  });

  it('extracts multi-line @Query annotations with text blocks and nested calls', () => {
    const src = `
public interface OrderRepo {
  // @Query("ignored")
  @Query(
    value = """
      SELECT COUNT(o) FROM orders o
      WHERE o.status IN (:statuses)
    """,
    nativeQuery = true
  )
  long countActive(List<String> statuses);
}
`;
    const found = extractAnnotationArguments(src, 'Query');
    expect(found).toHaveLength(1);
    expect(found[0].line).toBe(3);
    expect(found[0].args).toContain('SELECT COUNT(o)');
    expect(found[0].args).toContain('nativeQuery = true');
  });
});
