/**
 * Pure character-by-character Java lexer with zero regex parsing.
 * Preserves exact 0-based line/column positions for AST nodes and VS Code ranges.
 */

export type JavaTokenKind =
  | 'identifier'
  | 'keyword'
  | 'string'
  | 'textBlock'
  | 'char'
  | 'number'
  | 'boolean'
  | 'null'
  | 'punct'
  | 'operator'
  | 'annotation'
  | 'eof';

export interface JavaToken {
  kind: JavaTokenKind;
  value: string;
  line: number;
  col: number;
  endLine: number;
  endCol: number;
  offset: number;
  endOffset: number;
}

export const JAVA_KEYWORDS = new Set([
  'abstract',
  'assert',
  'boolean',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'continue',
  'default',
  'do',
  'double',
  'else',
  'enum',
  'extends',
  'final',
  'finally',
  'float',
  'for',
  'goto',
  'if',
  'implements',
  'import',
  'instanceof',
  'int',
  'interface',
  'long',
  'native',
  'new',
  'non-sealed',
  'package',
  'permits',
  'private',
  'protected',
  'public',
  'record',
  'return',
  'sealed',
  'short',
  'static',
  'strictfp',
  'super',
  'switch',
  'synchronized',
  'this',
  'throw',
  'throws',
  'transient',
  'try',
  'var',
  'void',
  'volatile',
  'while',
  'yield',
]);

const THREE_CHAR_OPS = new Set(['>>>', '<<=', '>>=', '...']);
const TWO_CHAR_OPS = new Set([
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '<<',
  '>>',
  '->',
  '::',
]);

const PUNCT_CHARS = new Set(['(', ')', '{', '}', '[', ']', ';', ',', '.']);

function isAsciiLetter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isHexDigit(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

function isIdentStart(ch: string): boolean {
  if (!ch) return false;
  return isAsciiLetter(ch) || ch === '_' || ch === '$' || ch.charCodeAt(0) > 127;
}

function isIdentPart(ch: string): boolean {
  if (!ch) return false;
  return isIdentStart(ch) || isDigit(ch);
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f';
}

export function tokenizeJava(source: string): JavaToken[] {
  const tokens: JavaToken[] = [];
  const n = source.length;
  let i = 0;
  let line = 0;
  let col = 0;

  const advance = (): string => {
    const ch = source[i];
    i++;
    if (ch === '\n') {
      line++;
      col = 0;
    } else if (ch === '\r') {
      if (i < n && source[i] === '\n') {
        i++;
      }
      line++;
      col = 0;
      return '\n';
    } else {
      col++;
    }
    return ch;
  };

  const peek = (offset = 0): string => (i + offset < n ? source[i + offset] : '');

  const push = (
    kind: JavaTokenKind,
    value: string,
    startLine: number,
    startCol: number,
    startOffset: number
  ): void => {
    tokens.push({
      kind,
      value,
      line: startLine,
      col: startCol,
      endLine: line,
      endCol: col,
      offset: startOffset,
      endOffset: i,
    });
  };

  while (i < n) {
    const ch = peek();

    // Whitespace
    if (isWhitespace(ch)) {
      advance();
      continue;
    }

    // Line comment
    if (ch === '/' && peek(1) === '/') {
      advance();
      advance();
      while (i < n && peek() !== '\n' && peek() !== '\r') {
        advance();
      }
      continue;
    }

    // Block comment / Javadoc
    if (ch === '/' && peek(1) === '*') {
      advance();
      advance();
      while (i < n) {
        if (peek() === '*' && peek(1) === '/') {
          advance();
          advance();
          break;
        }
        advance();
      }
      continue;
    }

    const startLine = line;
    const startCol = col;
    const startOffset = i;

    // Text block """ ... """
    if (ch === '"' && peek(1) === '"' && peek(2) === '"') {
      advance();
      advance();
      advance();
      while (i < n) {
        if (peek() === '\\') {
          advance();
          if (i < n) advance();
          continue;
        }
        if (peek() === '"' && peek(1) === '"' && peek(2) === '"') {
          advance();
          advance();
          advance();
          break;
        }
        advance();
      }
      push('textBlock', source.slice(startOffset, i), startLine, startCol, startOffset);
      continue;
    }

    // String literal
    if (ch === '"') {
      advance();
      while (i < n) {
        const c = advance();
        if (c === '\\') {
          if (i < n) advance();
          continue;
        }
        if (c === '"' || c === '\n') break;
      }
      push('string', source.slice(startOffset, i), startLine, startCol, startOffset);
      continue;
    }

    // Char literal
    if (ch === "'") {
      advance();
      while (i < n) {
        const c = advance();
        if (c === '\\') {
          if (i < n) advance();
          continue;
        }
        if (c === "'" || c === '\n') break;
      }
      push('char', source.slice(startOffset, i), startLine, startCol, startOffset);
      continue;
    }

    // Annotation marker '@' (captures '@' alone; parser reads qualified name)
    if (ch === '@') {
      advance();
      push('annotation', '@', startLine, startCol, startOffset);
      continue;
    }

    // Number literal
    if (isDigit(ch) || (ch === '.' && isDigit(peek(1)))) {
      if (ch === '0' && (peek(1) === 'x' || peek(1) === 'X')) {
        advance();
        advance();
        while (i < n && (isHexDigit(peek()) || peek() === '_' || peek() === '.' || peek() === 'p' || peek() === 'P')) {
          advance();
        }
      } else if (ch === '0' && (peek(1) === 'b' || peek(1) === 'B')) {
        advance();
        advance();
        while (i < n && (peek() === '0' || peek() === '1' || peek() === '_')) {
          advance();
        }
      } else {
        while (i < n && (isDigit(peek()) || peek() === '_')) advance();
        if (peek() === '.' && isDigit(peek(1))) {
          advance();
          while (i < n && (isDigit(peek()) || peek() === '_')) advance();
        }
        if (peek() === 'e' || peek() === 'E') {
          advance();
          if (peek() === '+' || peek() === '-') advance();
          while (i < n && (isDigit(peek()) || peek() === '_')) advance();
        }
      }
      // Suffix: L, l, F, f, D, d
      const suf = peek();
      if (suf === 'L' || suf === 'l' || suf === 'F' || suf === 'f' || suf === 'D' || suf === 'd') {
        advance();
      }
      push('number', source.slice(startOffset, i), startLine, startCol, startOffset);
      continue;
    }

    // Identifier / keyword / boolean / null
    if (isIdentStart(ch)) {
      while (i < n && isIdentPart(peek())) {
        advance();
      }
      const word = source.slice(startOffset, i);
      if (word === 'true' || word === 'false') {
        push('boolean', word, startLine, startCol, startOffset);
      } else if (word === 'null') {
        push('null', word, startLine, startCol, startOffset);
      } else if (JAVA_KEYWORDS.has(word)) {
        push('keyword', word, startLine, startCol, startOffset);
      } else {
        push('identifier', word, startLine, startCol, startOffset);
      }
      continue;
    }

    // 4-char operator >>>=
    if (source.slice(i, i + 4) === '>>>=') {
      advance();
      advance();
      advance();
      advance();
      push('operator', '>>>=', startLine, startCol, startOffset);
      continue;
    }

    // 3-char operator / punctuation
    const three = source.slice(i, i + 3);
    if (THREE_CHAR_OPS.has(three)) {
      advance();
      advance();
      advance();
      push(three === '...' ? 'punct' : 'operator', three, startLine, startCol, startOffset);
      continue;
    }

    // 2-char operator
    const two = source.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      advance();
      advance();
      push('operator', two, startLine, startCol, startOffset);
      continue;
    }

    // Punctuation
    if (PUNCT_CHARS.has(ch)) {
      advance();
      push('punct', ch, startLine, startCol, startOffset);
      continue;
    }

    // Single-char operator or fallback symbol
    advance();
    push('operator', ch, startLine, startCol, startOffset);
  }

  tokens.push({
    kind: 'eof',
    value: '',
    line,
    col,
    endLine: line,
    endCol: col,
    offset: n,
    endOffset: n,
  });

  return tokens;
}
