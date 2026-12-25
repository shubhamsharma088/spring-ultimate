/**
 * Pure `@Query` JPQL/SQL parameter validator and Hibernate pagination/mutation trap detector.
 * Validates `:named` and `?1` placeholders against repository method parameters, flags
 * `JOIN FETCH` + `Pageable` (HHH90003004 in-memory pagination), and catches missing `@Modifying`.
 */

export interface JpaQueryFinding {
  code:
    | 'jpa-query-unknown-param'
    | 'jpa-query-join-fetch-pageable'
    | 'jpa-query-missing-modifying';
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface JpaQuerySummary {
  line: number;
  endLine: number;
  query: string;
  isNative: boolean;
  namedParams: string[];
  positionalParams: number[];
  methodParams: string[];
  findings: JpaQueryFinding[];
}

function extractMethodParams(sigText: string): { names: string[]; hasPageable: boolean } {
  const parenStart = sigText.indexOf('(');
  if (parenStart < 0) return { names: [], hasPageable: false };
  let depth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < sigText.length; i++) {
    if (sigText[i] === '(') depth++;
    else if (sigText[i] === ')') {
      depth--;
      if (depth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  if (parenEnd < 0) return { names: [], hasPageable: false };

  const inside = sigText.slice(parenStart + 1, parenEnd).trim();
  if (!inside) return { names: [], hasPageable: false };

  // Split top-level commas (respecting generics & annotations)
  const parts: string[] = [];
  let cur = '';
  let angle = 0;
  let pDepth = 0;
  for (const ch of inside) {
    if (ch === '<') angle++;
    else if (ch === '>') angle = Math.max(0, angle - 1);
    else if (ch === '(') pDepth++;
    else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
    if (ch === ',' && angle === 0 && pDepth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());

  const names: string[] = [];
  let hasPageable = false;
  for (const rawParam of parts) {
    if (/\bPageable\b/.test(rawParam)) hasPageable = true;
    const paramAnn = rawParam.match(/@Param\s*\(\s*"([^"]+)"\s*\)/);
    if (paramAnn) {
      names.push(paramAnn[1]);
    } else {
      const cleaned = rawParam.replace(/@\w+(?:\([^)]*\))?/g, '').trim();
      // Support both Kotlin (`name: Type = default`) and Java (`final Type name`)
      const kotlinM = cleaned.match(/^(?:(?:val|var|noinline|crossinline|vararg)\s+)*([a-zA-Z_$][\w$]*)\s*:/);
      if (kotlinM) {
        names.push(kotlinM[1]);
      } else {
        const tokens = cleaned.split(/\s+/).filter(Boolean);
        const last = tokens[tokens.length - 1];
        if (last && /^[a-zA-Z_$][\w$]*$/.test(last)) {
          names.push(last);
        }
      }
    }
  }

  return { names, hasPageable };
}

/**
 * Analyzes all `@Query(...)` declarations in a Spring Data repository source file.
 */
export function analyzeJpaQueries(source: string): JpaQuerySummary[] {
  if (!source.includes('@Query')) return [];
  const lines = source.split(/\r?\n/);
  const results: JpaQuerySummary[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (!/@Query\b/.test(lines[i])) continue;

    // Collect full @Query(...) block (up to 16 lines for text blocks / multi-line strings)
    let blockEnd = i;
    let parenDepth = 0;
    let sawOpen = false;
    let blockText = '';
    for (let j = i; j < Math.min(lines.length, i + 18); j++) {
      const ln = lines[j];
      blockText += (j > i ? '\n' : '') + ln;
      for (let k = 0; k < ln.length; k++) {
        if (ln[k] === '(') {
          parenDepth++;
          sawOpen = true;
        } else if (ln[k] === ')' && sawOpen) {
          parenDepth--;
          if (parenDepth === 0) {
            blockEnd = j;
            break;
          }
        }
      }
      if (sawOpen && parenDepth === 0) break;
    }

    if (!sawOpen) continue;

    const isNative = /\bnativeQuery\s*=\s*true\b/.test(blockText);
    // Extract string contents (either triple-quoted text block or concatenated `"..."`)
    let queryText: string;
    const tbM = blockText.match(/"""([\s\S]*?)"""/);
    if (tbM) {
      queryText = tbM[1];
    } else {
      const strRe = /"((?:[^"\\]|\\.)*)"/g;
      let sm: RegExpExecArray | null;
      const chunks: string[] = [];
      // Stop before countQuery= so count query params don't duplicate
      const beforeCount = blockText.split(/\bcountQuery\s*=/)[0] ?? blockText;
      while ((sm = strRe.exec(beforeCount)) !== null) {
        chunks.push(sm[1].replace(/\\n/g, '\n').replace(/\\"/g, '"'));
      }
      queryText = chunks.join(' ');
    }

    if (!queryText.trim()) continue;

    // Collect method signature immediately following the @Query block (and check for @Modifying)
    const headerAbove = lines.slice(Math.max(0, i - 3), blockEnd + 3).join('\n');
    const hasModifying = /@Modifying\b/.test(headerAbove);
    let sigText = '';
    for (let j = blockEnd + 1; j < Math.min(lines.length, blockEnd + 6); j++) {
      const t = lines[j].trim();
      if (!t || t.startsWith('@') || t.startsWith('//')) continue;
      sigText += ' ' + t;
      if (t.includes(')')) break;
    }

    const { names: methodParams, hasPageable } = extractMethodParams(sigText);

    // Strip single-quoted SQL string literals before scanning for `:param` and `?1`
    const strippedQuery = queryText.replace(/'(?:[^'\\]|\\.)*'/g, "''");
    // Also strip SpEL `:#{#expr}` / `?#{#expr}` and Postgres casts `::type`
    const withoutCasts = strippedQuery
      .replace(/::[a-zA-Z_][\w]*/g, '')
      .replace(/[:?]#\{[^}]*\}/g, '');

    const namedSet = new Set<string>();
    const namedRe = /(?<![:\w]):([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
    let nm: RegExpExecArray | null;
    while ((nm = namedRe.exec(withoutCasts)) !== null) {
      namedSet.add(nm[1]);
    }

    const posSet = new Set<number>();
    const posRe = /\?(\d+)\b/g;
    let pm: RegExpExecArray | null;
    while ((pm = posRe.exec(withoutCasts)) !== null) {
      posSet.add(Number(pm[1]));
    }

    const namedParams = [...namedSet];
    const positionalParams = [...posSet].sort((a, b) => a - b);
    const findings: JpaQueryFinding[] = [];

    if (methodParams.length > 0) {
      const paramSet = new Set(methodParams);
      for (const np of namedParams) {
        if (!paramSet.has(np)) {
          findings.push({
            code: 'jpa-query-unknown-param',
            line: i,
            severity: 'error',
            message: `@Query placeholder ':${np}' does not match any method parameter or @Param("${np}") (declared: ${methodParams.join(', ')}).`,
          });
        }
      }
      for (const pos of positionalParams) {
        if (pos < 1 || pos > methodParams.length) {
          findings.push({
            code: 'jpa-query-unknown-param',
            line: i,
            severity: 'error',
            message: `@Query positional placeholder '?${pos}' is out of range for ${methodParams.length} method parameter(s).`,
          });
        }
      }
    }

    if (hasPageable && /\bjoin\s+fetch\b/i.test(strippedQuery)) {
      findings.push({
        code: 'jpa-query-join-fetch-pageable',
        line: i,
        severity: 'warning',
        message:
          '@Query combines `JOIN FETCH` with `Pageable` — Hibernate logs HHH90003004, loads ALL rows into JVM heap, and paginates in memory! Paginate IDs first or use `@BatchSize`.',
      });
    }

    if (!hasModifying && /^\s*(?:update|delete)\b/i.test(strippedQuery)) {
      findings.push({
        code: 'jpa-query-missing-modifying',
        line: i,
        severity: 'error',
        message:
          '@Query executes an UPDATE/DELETE statement without `@Modifying` — Spring Data JPA will fail at runtime (also pair with `@Transactional`).',
      });
    }

    results.push({
      line: i,
      endLine: blockEnd,
      query: queryText.replace(/\s+/g, ' ').trim(),
      isNative,
      namedParams,
      positionalParams,
      methodParams,
      findings,
    });
  }

  return results;
}
