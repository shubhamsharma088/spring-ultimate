import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const grammarPath = path.resolve(__dirname, '../syntaxes/spring-embedded.tmLanguage.json');

interface GrammarRule {
  begin?: string;
  end?: string;
  match?: string;
  name?: string;
  contentName?: string;
  patterns?: GrammarRule[];
}

interface GrammarDoc {
  scopeName: string;
  injectionSelector: string;
  patterns: Array<{ include: string }>;
  repository: Record<string, GrammarRule>;
}

describe('spring-embedded.tmLanguage.json', () => {
  const grammar = JSON.parse(fs.readFileSync(grammarPath, 'utf8')) as GrammarDoc;

  it('is valid TextMate JSON with valid repository references', () => {
    expect(grammar.scopeName).toBe('spring.embedded.injection');
    expect(grammar.injectionSelector).toContain('source.java');
    expect(grammar.injectionSelector).toContain('source.kotlin');

    for (const p of grammar.patterns) {
      const ref = p.include.replace(/^#/, '');
      expect(grammar.repository[ref]).toBeDefined();
    }
  });

  it('uses balanced parentheses for @Query so COUNT(...) and nativeQuery = true do not terminate early', () => {
    const queryRule = grammar.repository['spring-query-annotation'];
    expect(queryRule).toBeDefined();
    expect(queryRule.begin).toBe('(@Query\\s*)(\\()');
    expect(queryRule.end).toBe('(\\))');

    const beginRe = new RegExp(queryRule.begin!);
    expect(beginRe.test('@Query(value = "SELECT COUNT(o) FROM Order o WHERE o.id IN (:ids)", nativeQuery = true)')).toBe(true);
    expect(beginRe.test('@Query("""\nSELECT * FROM orders\n""")')).toBe(true);

    // Must contain triple-quoted text block, double-quoted string, and nested-paren subrule
    const subBegins = (queryRule.patterns ?? []).map((p) => p.begin).filter(Boolean);
    expect(subBegins).toContain('"""');
    expect(subBegins).toContain('"');
    expect(subBegins).toContain('\\(');
  });

  it('matches JPQL keywords, parameters, and aggregate functions inside @Query', () => {
    const jpqlPatterns = grammar.repository['jpql-tokens'].patterns ?? [];
    const kwRe = new RegExp(jpqlPatterns[0].match!.replace(/^\(\?i\)/, ''), 'i');
    const fnRe = new RegExp(jpqlPatterns[1].match!.replace(/^\(\?i\)/, ''), 'i');
    const paramRe = new RegExp(jpqlPatterns[2].match!);

    const sample = 'SELECT COUNT(o) FROM Order o WHERE o.status IN (:statuses) AND o.id = ?1';
    expect(kwRe.test(sample)).toBe(true);
    expect(fnRe.test(sample)).toBe(true);
    expect(sample.match(new RegExp(paramRe.source, 'g'))).toEqual([':statuses', '?1']);
  });

  it('matches Spring ${...} placeholders with defaults and SpEL functions', () => {
    const phRule = grammar.repository['spring-placeholder-in-string'].patterns?.[0];
    expect(phRule?.match).toBeDefined();
    const phRe = new RegExp(phRule!.match!);
    const m = '${spring.datasource.url:jdbc:h2:mem:test}'.match(phRe);
    expect(m?.[2]).toBe('spring.datasource.url');
    expect(m?.[3]).toBe(':jdbc:h2:mem:test');

    const spelPatterns = grammar.repository['spel-tokens'].patterns ?? [];
    const secFnRe = new RegExp(spelPatterns[0].match!);
    expect(secFnRe.test("hasRole('ADMIN') and #userId == authentication.name")).toBe(true);
  });
});
