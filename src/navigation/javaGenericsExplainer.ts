/**
 * Token-based Java generics parser and plain-English explainer (zero regexes!).
 * Parses complex generic type expressions like `Map<String, List<? extends Order>>`
 * or `<T extends Comparable<? super T> & Serializable>` into an AST and renders
 * a structured breakdown with PECS (Producer Extends, Consumer Super) guidance.
 */

import { JavaToken, tokenizeJava } from '../locks/javaLexer';

export interface GenericTypeNode {
  raw: string;
  name: string;
  kind: 'type' | 'wildcard' | 'bounded-param';
  wildcardBound?: 'extends' | 'super' | 'unbounded';
  boundKind?: 'extends' | 'super';
  bounds: GenericTypeNode[];
  typeArgs: GenericTypeNode[];
  arrayDims: number;
  varargs: boolean;
  startCol: number;
  endCol: number;
}

export interface GenericExplanation {
  node: GenericTypeNode;
  title: string;
  summary: string;
  treeLines: string[];
  pecsNotes: string[];
  depth: number;
  startCol: number;
  endCol: number;
}

const KNOWN_TYPE_ROLES: Record<string, { label: string; argRoles: string[] }> = {
  Map: { label: 'Map', argRoles: ['Key', 'Value'] },
  HashMap: { label: 'HashMap', argRoles: ['Key', 'Value'] },
  LinkedHashMap: { label: 'LinkedHashMap', argRoles: ['Key', 'Value'] },
  ConcurrentHashMap: { label: 'ConcurrentHashMap', argRoles: ['Key', 'Value'] },
  TreeMap: { label: 'Sorted Map', argRoles: ['Key', 'Value'] },
  MultiValueMap: { label: 'Multi-Value Map', argRoles: ['Key', 'Value'] },
  Entry: { label: 'Map Entry', argRoles: ['Key', 'Value'] },
  List: { label: 'List', argRoles: ['Element'] },
  ArrayList: { label: 'ArrayList', argRoles: ['Element'] },
  Set: { label: 'Set', argRoles: ['Element'] },
  HashSet: { label: 'HashSet', argRoles: ['Element'] },
  Collection: { label: 'Collection', argRoles: ['Element'] },
  Queue: { label: 'Queue', argRoles: ['Element'] },
  Deque: { label: 'Deque', argRoles: ['Element'] },
  Stream: { label: 'Stream', argRoles: ['Element'] },
  Iterable: { label: 'Iterable', argRoles: ['Element'] },
  Iterator: { label: 'Iterator', argRoles: ['Element'] },
  Optional: { label: 'Optional', argRoles: ['Present value'] },
  CompletableFuture: { label: 'Async Future', argRoles: ['Result'] },
  Future: { label: 'Future', argRoles: ['Result'] },
  Callable: { label: 'Callable task', argRoles: ['Return value'] },
  Supplier: { label: 'Supplier', argRoles: ['Produced value'] },
  Consumer: { label: 'Consumer', argRoles: ['Accepted input'] },
  BiConsumer: { label: '2-arg Consumer', argRoles: ['Input 1', 'Input 2'] },
  Predicate: { label: 'Predicate', argRoles: ['Tested input'] },
  BiPredicate: { label: '2-arg Predicate', argRoles: ['Input 1', 'Input 2'] },
  Function: { label: 'Function', argRoles: ['Input', 'Return'] },
  BiFunction: { label: '2-arg Function', argRoles: ['Input 1', 'Input 2', 'Return'] },
  UnaryOperator: { label: 'UnaryOperator', argRoles: ['Input & Return'] },
  BinaryOperator: { label: 'BinaryOperator', argRoles: ['Inputs & Return'] },
  Collector: { label: 'Stream Collector', argRoles: ['Stream element', 'Accumulator', 'Final result'] },
  Comparable: { label: 'Comparable', argRoles: ['Compared against'] },
  Comparator: { label: 'Comparator', argRoles: ['Compared element'] },
  Class: { label: 'Runtime Class token', argRoles: ['Represented type'] },
  ResponseEntity: { label: 'HTTP Response', argRoles: ['Body'] },
  HttpEntity: { label: 'HTTP Entity', argRoles: ['Body'] },
  Page: { label: 'Spring Data Page', argRoles: ['Item'] },
  Slice: { label: 'Spring Data Slice', argRoles: ['Item'] },
  Mono: { label: 'Reactive Mono (0–1)', argRoles: ['Emitted item'] },
  Flux: { label: 'Reactive Flux (0–N)', argRoles: ['Emitted item'] },
  Publisher: { label: 'Reactive Publisher', argRoles: ['Emitted item'] },
  JpaRepository: { label: 'JPA Repository', argRoles: ['Entity', 'ID'] },
  CrudRepository: { label: 'CRUD Repository', argRoles: ['Entity', 'ID'] },
  ReactiveCrudRepository: { label: 'Reactive Repository', argRoles: ['Entity', 'ID'] },
  Pair: { label: 'Pair', argRoles: ['First', 'Second'] },
  Tuple2: { label: '2-Tuple', argRoles: ['T1', 'T2'] },
  Tuple3: { label: '3-Tuple', argRoles: ['T1', 'T2', 'T3'] },
};

function simpleName(raw: string): string {
  const dot = raw.lastIndexOf('.');
  return dot >= 0 ? raw.slice(dot + 1) : raw;
}

function splitAngleOperators(tokens: JavaToken[]): JavaToken[] {
  // Expand `>>` and `>>>` into individual `>` tokens so nested generics like `List<List<String>>` parse cleanly
  const out: JavaToken[] = [];
  for (const t of tokens) {
    if (t.kind === 'operator' && (t.value === '>>' || t.value === '>>>')) {
      for (let i = 0; i < t.value.length; i++) {
        out.push({
          ...t,
          value: '>',
          col: t.col + i,
          endCol: t.col + i + 1,
          offset: t.offset + i,
          endOffset: t.offset + i + 1,
        });
      }
    } else {
      out.push(t);
    }
  }
  return out;
}

function formatSlice(source: string, startCol: number, endCol: number): string {
  return source.slice(startCol, endCol).trim();
}

function parseGenericNode(
  tokens: JavaToken[],
  state: { idx: number },
  source: string
): GenericTypeNode | undefined {
  const tok = tokens[state.idx];
  if (!tok || tok.kind === 'eof') return undefined;

  // Wildcard: `?`, `? extends Foo`, `? super Foo`
  if (tok.value === '?') {
    const startCol = tok.col;
    state.idx++;
    let wildcardBound: 'extends' | 'super' | 'unbounded' = 'unbounded';
    const bounds: GenericTypeNode[] = [];

    const next = tokens[state.idx];
    if (next && next.kind === 'keyword' && (next.value === 'extends' || next.value === 'super')) {
      wildcardBound = next.value;
      state.idx++;
      const boundNode = parseGenericNode(tokens, state, source);
      if (boundNode) {
        bounds.push(boundNode);
        // Handle rare intersection-like chain if present
        while (tokens[state.idx]?.value === '&') {
          state.idx++;
          const extra = parseGenericNode(tokens, state, source);
          if (extra) bounds.push(extra);
        }
      }
    }

    const endCol = bounds.length > 0 ? bounds[bounds.length - 1].endCol : tok.endCol;
    return {
      raw: formatSlice(source, startCol, endCol),
      name: '?',
      kind: 'wildcard',
      wildcardBound,
      bounds,
      typeArgs: [],
      arrayDims: 0,
      varargs: false,
      startCol,
      endCol,
    };
  }

  // Type name (possibly qualified: java.util.Map.Entry)
  if (tok.kind !== 'identifier' && tok.kind !== 'keyword') return undefined;
  const disallowedKeywords = new Set([
    'new',
    'return',
    'throw',
    'if',
    'else',
    'for',
    'while',
    'do',
    'switch',
    'case',
    'try',
    'catch',
    'finally',
    'class',
    'interface',
    'enum',
    'record',
    'public',
    'protected',
    'private',
    'static',
    'final',
    'abstract',
    'synchronized',
    'volatile',
    'transient',
    'default',
    'extends',
    'super',
    'implements',
    'permits',
    'import',
    'package',
  ]);
  if (tok.kind === 'keyword' && disallowedKeywords.has(tok.value)) return undefined;

  const startCol = tok.col;
  let name = tok.value;
  let endCol = tok.endCol;
  state.idx++;

  while (tokens[state.idx]?.value === '.' && tokens[state.idx + 1]?.kind === 'identifier') {
    name += '.';
    state.idx++;
    name += tokens[state.idx].value;
    endCol = tokens[state.idx].endCol;
    state.idx++;
  }

  // Type arguments: `<A, B, ...>`
  const typeArgs: GenericTypeNode[] = [];
  if (tokens[state.idx]?.value === '<') {
    state.idx++; // skip '<'
    while (state.idx < tokens.length) {
      const cur = tokens[state.idx];
      if (!cur || cur.kind === 'eof') break;
      if (cur.value === '>') {
        endCol = cur.endCol;
        state.idx++;
        break;
      }
      if (cur.value === ',') {
        state.idx++;
        continue;
      }
      const arg = parseGenericNode(tokens, state, source);
      if (!arg) {
        // Bail on malformed/comparison expressions like `a < b`
        return undefined;
      }
      typeArgs.push(arg);
    }
  }

  // Optional bounded type parameter: `T extends Foo & Bar`
  let kind: GenericTypeNode['kind'] = 'type';
  let boundKind: 'extends' | 'super' | undefined;
  const bounds: GenericTypeNode[] = [];
  if (
    typeArgs.length === 0 &&
    tokens[state.idx]?.kind === 'keyword' &&
    (tokens[state.idx].value === 'extends' || tokens[state.idx].value === 'super')
  ) {
    kind = 'bounded-param';
    boundKind = tokens[state.idx].value as 'extends' | 'super';
    state.idx++;
    const firstBound = parseGenericNode(tokens, state, source);
    if (!firstBound) return undefined;
    bounds.push(firstBound);
    endCol = firstBound.endCol;
    while (tokens[state.idx]?.value === '&') {
      state.idx++;
      const nextBound = parseGenericNode(tokens, state, source);
      if (!nextBound) break;
      bounds.push(nextBound);
      endCol = nextBound.endCol;
    }
  }

  // Array dims `[]` or varargs `...`
  let arrayDims = 0;
  let varargs = false;
  while (tokens[state.idx]?.value === '[' && tokens[state.idx + 1]?.value === ']') {
    arrayDims++;
    endCol = tokens[state.idx + 1].endCol;
    state.idx += 2;
  }
  if (tokens[state.idx]?.value === '...') {
    varargs = true;
    endCol = tokens[state.idx].endCol;
    state.idx++;
  }

  return {
    raw: formatSlice(source, startCol, endCol),
    name,
    kind,
    boundKind,
    bounds,
    typeArgs,
    arrayDims,
    varargs,
    startCol,
    endCol,
  };
}

function genericDepth(node: GenericTypeNode): number {
  let maxChild = 0;
  for (const a of node.typeArgs) maxChild = Math.max(maxChild, genericDepth(a));
  for (const b of node.bounds) maxChild = Math.max(maxChild, genericDepth(b));
  const selfAdds = node.typeArgs.length > 0 || node.kind === 'wildcard' || node.kind === 'bounded-param' ? 1 : 0;
  return selfAdds + maxChild;
}

function hasWildcard(node: GenericTypeNode): boolean {
  if (node.kind === 'wildcard') return true;
  return node.typeArgs.some(hasWildcard) || node.bounds.some(hasWildcard);
}

function hasBoundOrIntersection(node: GenericTypeNode): boolean {
  if (node.kind === 'bounded-param') return true;
  return node.typeArgs.some(hasBoundOrIntersection) || node.bounds.some(hasBoundOrIntersection);
}

function collectPecsNotes(node: GenericTypeNode, seen: Set<string>, out: string[]): void {
  if (node.kind === 'wildcard') {
    if (node.wildcardBound === 'extends' && !seen.has('extends')) {
      seen.add('extends');
      out.push('**`? extends T` (Producer Extends):** safe to *read* values as `T`; you cannot add new elements (except `null`).');
    } else if (node.wildcardBound === 'super' && !seen.has('super')) {
      seen.add('super');
      out.push('**`? super T` (Consumer Super):** safe to *write* `T` (or its subtypes); reading returns only `Object`.');
    } else if (node.wildcardBound === 'unbounded' && !seen.has('unbounded')) {
      seen.add('unbounded');
      out.push('**`?` (Unbounded wildcard):** represents an unknown type — reads come back as `Object`, writes only accept `null`.');
    }
  }
  for (const a of node.typeArgs) collectPecsNotes(a, seen, out);
  for (const b of node.bounds) collectPecsNotes(b, seen, out);
}

function isInterestingGeneric(node: GenericTypeNode): boolean {
  const depth = genericDepth(node);
  if (depth === 0) return false;
  if (depth >= 2) return true;
  if (hasWildcard(node) || hasBoundOrIntersection(node)) return true;
  if (node.typeArgs.length >= 2) return true;
  const info = KNOWN_TYPE_ROLES[simpleName(node.name)];
  if (
    info &&
    (simpleName(node.name) === 'Function' ||
      simpleName(node.name) === 'Consumer' ||
      simpleName(node.name) === 'Supplier' ||
      simpleName(node.name) === 'Predicate' ||
      simpleName(node.name) === 'Comparable' ||
      simpleName(node.name) === 'Comparator' ||
      simpleName(node.name) === 'Class' ||
      simpleName(node.name) === 'Mono' ||
      simpleName(node.name) === 'Flux' ||
      simpleName(node.name) === 'CompletableFuture' ||
      simpleName(node.name) === 'ResponseEntity')
  ) {
    return true;
  }
  return false;
}

function describeNodeInline(node: GenericTypeNode): string {
  const suffix = '[]'.repeat(node.arrayDims) + (node.varargs ? ' (varargs)' : '');
  if (node.kind === 'wildcard') {
    if (node.wildcardBound === 'unbounded') return `any unknown type${suffix}`;
    const boundDesc = node.bounds.map(describeNodeInline).join(' & ');
    return node.wildcardBound === 'extends'
      ? `${boundDesc} or any subtype`
      : `${boundDesc} or any supertype`;
  }
  if (node.kind === 'bounded-param') {
    const boundDesc = node.bounds.map(describeNodeInline).join(' AND ');
    return `type parameter \`${node.name}\` (${node.boundKind === 'super' ? 'supertype' : 'subtype'} of ${boundDesc})`;
  }

  const base = simpleName(node.name);
  if (node.typeArgs.length === 0) {
    return `\`${base}${suffix}\``;
  }

  const known = KNOWN_TYPE_ROLES[base];
  const args = node.typeArgs;
  if (base === 'Map' || base === 'HashMap' || base === 'LinkedHashMap' || base === 'ConcurrentHashMap' || base === 'TreeMap') {
    return `a **${known?.label ?? base}** mapping ${describeNodeInline(args[0])} → ${args[1] ? describeNodeInline(args[1]) : '?'}${suffix}`;
  }
  if (base === 'List' || base === 'ArrayList' || base === 'Set' || base === 'HashSet' || base === 'Collection' || base === 'Stream' || base === 'Iterable') {
    return `a **${base}** of ${describeNodeInline(args[0])}${suffix}`;
  }
  if (base === 'Optional') {
    return `an **Optional** holding ${describeNodeInline(args[0])} (or empty)${suffix}`;
  }
  if (base === 'Function' && args.length === 2) {
    return `a **Function** taking ${describeNodeInline(args[0])} and returning ${describeNodeInline(args[1])}`;
  }
  if (base === 'BiFunction' && args.length === 3) {
    return `a **BiFunction** taking (${describeNodeInline(args[0])}, ${describeNodeInline(args[1])}) → ${describeNodeInline(args[2])}`;
  }
  if (base === 'Consumer' && args.length === 1) {
    return `a **Consumer** accepting ${describeNodeInline(args[0])}`;
  }
  if (base === 'Supplier' && args.length === 1) {
    return `a **Supplier** producing ${describeNodeInline(args[0])}`;
  }
  if (base === 'Predicate' && args.length === 1) {
    return `a **Predicate** testing ${describeNodeInline(args[0])}`;
  }
  if (base === 'Collector' && args.length === 3) {
    return `a **Collector** reducing ${describeNodeInline(args[0])} via accumulator ${describeNodeInline(args[1])} into ${describeNodeInline(args[2])}`;
  }
  if (known) {
    const argDesc = args.map(describeNodeInline).join(', ');
    return `a **${known.label}** of (${argDesc})${suffix}`;
  }
  return `\`${base}\` parameterized by ${args.map(describeNodeInline).join(', ')}${suffix}`;
}

function buildTreeLines(node: GenericTypeNode, indent: string, role: string | undefined, out: string[]): void {
  const rolePrefix = role ? `${role}: ` : '';
  const suffix = '[]'.repeat(node.arrayDims) + (node.varargs ? '...' : '');

  if (node.kind === 'wildcard') {
    if (node.wildcardBound === 'unbounded') {
      out.push(`${indent}${rolePrefix}?  (any unknown type)`);
    } else {
      const tag = node.wildcardBound === 'extends' ? 'subtype of' : 'supertype of';
      out.push(`${indent}${rolePrefix}? ${node.wildcardBound}  (${tag})`);
      for (const b of node.bounds) {
        buildTreeLines(b, indent + '  ', undefined, out);
      }
    }
    return;
  }

  if (node.kind === 'bounded-param') {
    const tag = node.boundKind === 'super' ? 'supertype of' : 'subtype of';
    const joiner = node.bounds.length > 1 ? 'all of' : tag;
    out.push(`${indent}${rolePrefix}${node.name} ${node.boundKind}  (${joiner})`);
    for (const b of node.bounds) {
      buildTreeLines(b, indent + '  ', undefined, out);
    }
    return;
  }

  const base = simpleName(node.name);
  const known = KNOWN_TYPE_ROLES[base];
  out.push(`${indent}${rolePrefix}${base}${suffix}`);
  for (let i = 0; i < node.typeArgs.length; i++) {
    const argRole = known?.argRoles[i];
    buildTreeLines(node.typeArgs[i], indent + '  ', argRole, out);
  }
}

/**
 * Finds and explains the outermost interesting Java generic type expression
 * spanning `character` on `lineText`. Returns `undefined` when not on a generic type.
 */
export function explainGenericAtPosition(
  lineText: string,
  character: number
): GenericExplanation | undefined {
  if (!lineText.includes('<') || !lineText.includes('>')) return undefined;

  const rawTokens = tokenizeJava(lineText);
  const tokens = splitAngleOperators(rawTokens);

  // Collect all valid top-level generic expressions parsed on this line
  const candidates: GenericTypeNode[] = [];
  let idx = 0;
  while (idx < tokens.length && tokens[idx].kind !== 'eof') {
    const t = tokens[idx];
    // Try parsing at any identifier or '?' that participates in `<...>` or `extends`/`super`
    if (
      (t.kind === 'identifier' || t.value === '?') &&
      (tokens[idx + 1]?.value === '<' ||
        tokens[idx + 1]?.value === '.' ||
        (tokens[idx + 1]?.kind === 'keyword' &&
          (tokens[idx + 1].value === 'extends' || tokens[idx + 1].value === 'super')))
    ) {
      const state = { idx };
      const parsed = parseGenericNode(tokens, state, lineText);
      if (parsed && isInterestingGeneric(parsed)) {
        candidates.push(parsed);
        idx = Math.max(idx + 1, state.idx);
        continue;
      }
    }
    idx++;
  }

  // Pick the outermost candidate containing the cursor column
  const hit = candidates.find((c) => character >= c.startCol && character <= c.endCol);
  if (!hit) return undefined;

  const treeLines: string[] = [];
  buildTreeLines(hit, '', undefined, treeLines);

  const pecsNotes: string[] = [];
  collectPecsNotes(hit, new Set(), pecsNotes);

  return {
    node: hit,
    title: `Java Generics: ${hit.raw}`,
    summary: `This type represents ${describeNodeInline(hit)}.`,
    treeLines,
    pecsNotes,
    depth: genericDepth(hit),
    startCol: hit.startCol,
    endCol: hit.endCol,
  };
}
