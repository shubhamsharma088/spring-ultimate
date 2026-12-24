/**
 * Lightweight, allocation-conscious Java/Kotlin lexical utilities used by Spring parsers
 * to avoid fragile regex pitfalls around comments, strings, text blocks, and nested parentheses.
 */

export interface BalancedParenResult {
  /** Raw text inside the outermost matching `(...)` (excluding the parens themselves). */
  content: string;
  /** Index of the opening `(`. */
  openIndex: number;
  /** Index of the matching closing `)`. */
  closeIndex: number;
}

/**
 * Replaces Java/Kotlin `//` line comments and `/* ... *\/` block comments with spaces while
 * preserving all newline characters (`\n`) and exact character offsets so line/column numbers
 * reported by downstream parsers remain 100% accurate. String literals (including `"""` text
 * blocks) and char literals are preserved intact.
 */
export function stripCommentsPreservingLayout(source: string): string {
  const n = source.length;
  const out: string[] = new Array(n);
  let i = 0;

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';

    // Line comment
    if (ch === '/' && next === '/') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < n && source[i] !== '\n') {
        out[i] = source[i] === '\r' ? '\r' : ' ';
        i++;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      i += 2;
      while (i < n) {
        if (source[i] === '*' && i + 1 < n && source[i + 1] === '/') {
          out[i] = ' ';
          out[i + 1] = ' ';
          i += 2;
          break;
        }
        out[i] = source[i] === '\n' || source[i] === '\r' ? source[i] : ' ';
        i++;
      }
      continue;
    }

    // Triple-quoted text block (Java 15+ / Kotlin raw string)
    if (ch === '"' && next === '"' && i + 2 < n && source[i + 2] === '"') {
      out[i] = '"';
      out[i + 1] = '"';
      out[i + 2] = '"';
      i += 3;
      while (i < n) {
        if (source[i] === '\\' && i + 1 < n) {
          out[i] = source[i];
          out[i + 1] = source[i + 1];
          i += 2;
          continue;
        }
        if (source[i] === '"' && i + 2 < n && source[i + 1] === '"' && source[i + 2] === '"') {
          out[i] = '"';
          out[i + 1] = '"';
          out[i + 2] = '"';
          i += 3;
          break;
        }
        out[i] = source[i];
        i++;
      }
      continue;
    }

    // Double-quoted string literal
    if (ch === '"') {
      out[i] = '"';
      i++;
      while (i < n) {
        const c = source[i];
        out[i] = c;
        i++;
        if (c === '\\' && i < n) {
          out[i] = source[i];
          i++;
          continue;
        }
        if (c === '"' || c === '\n') break;
      }
      continue;
    }

    // Single-quoted char literal
    if (ch === "'") {
      out[i] = "'";
      i++;
      while (i < n) {
        const c = source[i];
        out[i] = c;
        i++;
        if (c === '\\' && i < n) {
          out[i] = source[i];
          i++;
          continue;
        }
        if (c === "'" || c === '\n') break;
      }
      continue;
    }

    out[i] = ch;
    i++;
  }

  return out.join('');
}

/**
 * Reads balanced parentheses starting at `openIndex` (which must point to `(`),
 * properly ignoring parentheses inside string literals, char literals, text blocks, and comments.
 */
export function readBalancedParens(source: string, openIndex: number): BalancedParenResult | undefined {
  if (source[openIndex] !== '(') return undefined;
  const n = source.length;
  let depth = 0;
  let i = openIndex;

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '"' && next === '"' && source[i + 2] === '"') {
      i += 3;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < n) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return {
          content: source.slice(openIndex + 1, i),
          openIndex,
          closeIndex: i,
        };
      }
    }
    i++;
  }

  return undefined;
}

/**
 * Finds all occurrences of `@AnnotationName(...)` in Java/Kotlin source with balanced argument extraction.
 */
export function extractAnnotationArguments(
  source: string,
  annotationName: string
): Array<{ args: string; startIndex: number; endIndex: number; line: number }> {
  const clean = stripCommentsPreservingLayout(source);
  const re = new RegExp(`@${annotationName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'g');
  const results: Array<{ args: string; startIndex: number; endIndex: number; line: number }> = [];

  let m: RegExpExecArray | null;
  while ((m = re.exec(clean)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const balanced = readBalancedParens(clean, openIdx);
    if (!balanced) continue;
    let line = 0;
    for (let k = 0; k < m.index; k++) {
      if (clean[k] === '\n') line++;
    }
    results.push({
      args: balanced.content,
      startIndex: m.index,
      endIndex: balanced.closeIndex + 1,
      line,
    });
    re.lastIndex = balanced.closeIndex + 1;
  }

  return results;
}
