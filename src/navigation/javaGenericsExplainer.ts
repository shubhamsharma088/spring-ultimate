/**
 * Token-based Java generics parser and plain-English explainer (zero regexes!).
 * Parses Java generic type expressions (single-arg, nested, wildcards, PECS bounds,
 * intersection type parameters, diamond `<>`, type witnesses, type-use annotations,
 * and multi-line generics) into an AST and renders a structured breakdown.
 */

import { JavaToken, tokenizeJava } from '../locks/javaLexer';

export interface GenericTypeNode {
  raw: string;
  name: string;
  kind: 'type' | 'wildcard' | 'bounded-param' | 'type-param-list' | 'type-witness';
  wildcardBound?: 'extends' | 'super' | 'unbounded';
  boundKind?: 'extends' | 'super';
  isDiamond?: boolean;
  bounds: GenericTypeNode[];
  typeArgs: GenericTypeNode[];
  arrayDims: number;
  varargs: boolean;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  startOffset: number;
  endOffset: number;
}

export interface GenericExplanation {
  node: GenericTypeNode;
  rawDisplay: string;
  title: string;
  summary: string;
  treeLines: string[];
  pecsNotes: string[];
  depth: number;
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

const KNOWN_TYPE_ROLES: Record<string, { label: string; argRoles: string[] }> = {
  Map: { label: 'Map', argRoles: ['Key', 'Value'] },
  HashMap: { label: 'HashMap', argRoles: ['Key', 'Value'] },
  LinkedHashMap: { label: 'LinkedHashMap', argRoles: ['Key', 'Value'] },
  ConcurrentHashMap: { label: 'ConcurrentHashMap', argRoles: ['Key', 'Value'] },
  ConcurrentMap: { label: 'Concurrent Map', argRoles: ['Key', 'Value'] },
  TreeMap: { label: 'Sorted Map', argRoles: ['Key', 'Value'] },
  SortedMap: { label: 'Sorted Map', argRoles: ['Key', 'Value'] },
  NavigableMap: { label: 'Navigable Map', argRoles: ['Key', 'Value'] },
  WeakHashMap: { label: 'WeakHashMap', argRoles: ['Key', 'Value'] },
  EnumMap: { label: 'EnumMap', argRoles: ['Enum Key', 'Value'] },
  MultiValueMap: { label: 'Multi-Value Map', argRoles: ['Key', 'Value'] },
  Entry: { label: 'Map Entry', argRoles: ['Key', 'Value'] },
  List: { label: 'List', argRoles: ['Element'] },
  ArrayList: { label: 'ArrayList', argRoles: ['Element'] },
  LinkedList: { label: 'LinkedList', argRoles: ['Element'] },
  CopyOnWriteArrayList: { label: 'CopyOnWriteArrayList', argRoles: ['Element'] },
  Set: { label: 'Set', argRoles: ['Element'] },
  HashSet: { label: 'HashSet', argRoles: ['Element'] },
  LinkedHashSet: { label: 'LinkedHashSet', argRoles: ['Element'] },
  TreeSet: { label: 'Sorted Set', argRoles: ['Element'] },
  SortedSet: { label: 'Sorted Set', argRoles: ['Element'] },
  Collection: { label: 'Collection', argRoles: ['Element'] },
  Queue: { label: 'Queue', argRoles: ['Element'] },
  Deque: { label: 'Deque', argRoles: ['Element'] },
  BlockingQueue: { label: 'BlockingQueue', argRoles: ['Element'] },
  PriorityQueue: { label: 'PriorityQueue', argRoles: ['Element'] },
  Stream: { label: 'Stream', argRoles: ['Element'] },
  Iterable: { label: 'Iterable', argRoles: ['Element'] },
  Iterator: { label: 'Iterator', argRoles: ['Element'] },
  Optional: { label: 'Optional', argRoles: ['Present value'] },
  CompletableFuture: { label: 'Async Future', argRoles: ['Result'] },
  CompletionStage: { label: 'Async Stage', argRoles: ['Result'] },
  Future: { label: 'Future', argRoles: ['Result'] },
  ScheduledFuture: { label: 'Scheduled Future', argRoles: ['Result'] },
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
  AtomicReference: { label: 'AtomicReference', argRoles: ['Referenced value'] },
  ThreadLocal: { label: 'ThreadLocal', argRoles: ['Per-thread value'] },
  ScopedValue: { label: 'ScopedValue', argRoles: ['Scoped value'] },
  WeakReference: { label: 'WeakReference', argRoles: ['Referent'] },
  SoftReference: { label: 'SoftReference', argRoles: ['Referent'] },
  ResponseEntity: { label: 'HTTP Response', argRoles: ['Body'] },
  RequestEntity: { label: 'HTTP Request', argRoles: ['Body'] },
  HttpEntity: { label: 'HTTP Entity', argRoles: ['Body'] },
  Page: { label: 'Spring Data Page', argRoles: ['Item'] },
  Slice: { label: 'Spring Data Slice', argRoles: ['Item'] },
  Mono: { label: 'Reactive Mono (0–1)', argRoles: ['Emitted item'] },
  Flux: { label: 'Reactive Flux (0–N)', argRoles: ['Emitted item'] },
  Publisher: { label: 'Reactive Publisher', argRoles: ['Emitted item'] },
  JpaRepository: { label: 'JPA Repository', argRoles: ['Entity', 'ID'] },
  CrudRepository: { label: 'CRUD Repository', argRoles: ['Entity', 'ID'] },
  ListCrudRepository: { label: 'List CRUD Repository', argRoles: ['Entity', 'ID'] },
  PagingAndSortingRepository: { label: 'Paging & Sorting Repository', argRoles: ['Entity', 'ID'] },
  ReactiveCrudRepository: { label: 'Reactive Repository', argRoles: ['Entity', 'ID'] },
  MongoRepository: { label: 'Mongo Repository', argRoles: ['Document', 'ID'] },
  R2dbcRepository: { label: 'R2DBC Repository', argRoles: ['Entity', 'ID'] },
  Specification: { label: 'JPA Specification', argRoles: ['Root entity'] },
  RowMapper: { label: 'JDBC RowMapper', argRoles: ['Mapped row'] },
  KafkaTemplate: { label: 'KafkaTemplate', argRoles: ['Key', 'Value'] },
  ConsumerRecord: { label: 'Kafka ConsumerRecord', argRoles: ['Key', 'Value'] },
  ProducerRecord: { label: 'Kafka ProducerRecord', argRoles: ['Key', 'Value'] },
  Message: { label: 'Spring Message', argRoles: ['Payload'] },
  RedisTemplate: { label: 'RedisTemplate', argRoles: ['Key', 'Value'] },
  Cache: { label: 'Cache', argRoles: ['Key', 'Value'] },
  LoadingCache: { label: 'LoadingCache', argRoles: ['Key', 'Value'] },
  Pair: { label: 'Pair', argRoles: ['First', 'Second'] },
  Tuple2: { label: '2-Tuple', argRoles: ['T1', 'T2'] },
  Tuple3: { label: '3-Tuple', argRoles: ['T1', 'T2', 'T3'] },
};

const DISALLOWED_TYPE_KEYWORDS = new Set([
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
  'this',
  'instanceof',
  'throws',
  'break',
  'continue',
  'assert',
  'yield',
  'sealed',
  'non-sealed',
]);

const MODIFIER_KEYWORDS = new Set([
  'public',
  'protected',
  'private',
  'static',
  'final',
  'abstract',
  'synchronized',
  'native',
  'strictfp',
  'default',
]);

const PRIMITIVE_KEYWORDS = new Set([
  'boolean',
  'byte',
  'short',
  'int',
  'long',
  'char',
  'float',
  'double',
  'void',
]);

function simpleName(raw: string): string {
  const dot = raw.lastIndexOf('.');
  return dot >= 0 ? raw.slice(dot + 1) : raw;
}

function normalizeDisplay(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/\s*<\s*/g, '<').replace(/\s*>/g, '>').trim();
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

function formatSlice(source: string, startOffset: number, endOffset: number): string {
  return source.slice(startOffset, endOffset).trim();
}

function skipAnnotations(tokens: JavaToken[], state: { idx: number }): void {
  while (tokens[state.idx]?.kind === 'annotation') {
    state.idx++; // skip '@'
    if (tokens[state.idx]?.kind === 'identifier') {
      state.idx++;
      while (tokens[state.idx]?.value === '.' && tokens[state.idx + 1]?.kind === 'identifier') {
        state.idx += 2;
      }
    }
    if (tokens[state.idx]?.value === '(') {
      let depth = 1;
      state.idx++;
      while (state.idx < tokens.length && tokens[state.idx].kind !== 'eof' && depth > 0) {
        if (tokens[state.idx].value === '(') depth++;
        else if (tokens[state.idx].value === ')') depth--;
        state.idx++;
      }
    }
  }
}

function looksLikeTypeName(name: string): boolean {
  const base = simpleName(name);
  if (!base) return false;
  if (PRIMITIVE_KEYWORDS.has(base)) return true;
  const ch = base.charCodeAt(0);
  // Standard Java class/interface/type-param names start with A-Z (or _ / $ in generated code)
  return (ch >= 65 && ch <= 90) || ch === 95 || ch === 36;
}

function parseGenericNode(
  tokens: JavaToken[],
  state: { idx: number },
  source: string,
  allowBoundedParam: boolean
): GenericTypeNode | undefined {
  skipAnnotations(tokens, state);
  const tok = tokens[state.idx];
  if (!tok || tok.kind === 'eof') return undefined;

  // Wildcard: `?`, `? extends Foo`, `? super Foo` (only valid inside `<...>`)
  if (tok.value === '?') {
    if (!allowBoundedParam) return undefined;
    const startTok = tok;
    let endTok = tok;
    state.idx++;
    let wildcardBound: 'extends' | 'super' | 'unbounded' = 'unbounded';
    const bounds: GenericTypeNode[] = [];

    const next = tokens[state.idx];
    if (next && next.kind === 'keyword' && (next.value === 'extends' || next.value === 'super')) {
      wildcardBound = next.value;
      state.idx++;
      const boundNode = parseGenericNode(tokens, state, source, false);
      if (!boundNode) return undefined;
      bounds.push(boundNode);
      endTok = {
        ...endTok,
        endLine: boundNode.endLine,
        endCol: boundNode.endCol,
        endOffset: boundNode.endOffset,
      };
      while (tokens[state.idx]?.value === '&') {
        state.idx++;
        const extra = parseGenericNode(tokens, state, source, false);
        if (!extra) return undefined;
        bounds.push(extra);
        endTok = {
          ...endTok,
          endLine: extra.endLine,
          endCol: extra.endCol,
          endOffset: extra.endOffset,
        };
      }
    }

    return {
      raw: formatSlice(source, startTok.offset, endTok.endOffset),
      name: '?',
      kind: 'wildcard',
      wildcardBound,
      bounds,
      typeArgs: [],
      arrayDims: 0,
      varargs: false,
      startLine: startTok.line,
      startCol: startTok.col,
      endLine: endTok.endLine,
      endCol: endTok.endCol,
      startOffset: startTok.offset,
      endOffset: endTok.endOffset,
    };
  }

  // Type name (possibly qualified: java.util.Map.Entry)
  if (tok.kind !== 'identifier' && tok.kind !== 'keyword') return undefined;
  if (tok.kind === 'keyword' && DISALLOWED_TYPE_KEYWORDS.has(tok.value)) return undefined;

  const startTok = tok;
  let name = tok.value;
  let endLine = tok.endLine;
  let endCol = tok.endCol;
  let endOffset = tok.endOffset;
  state.idx++;

  while (tokens[state.idx]?.value === '.' && tokens[state.idx + 1]?.kind === 'identifier') {
    name += '.';
    state.idx++;
    name += tokens[state.idx].value;
    endLine = tokens[state.idx].endLine;
    endCol = tokens[state.idx].endCol;
    endOffset = tokens[state.idx].endOffset;
    state.idx++;
  }

  // Type arguments: `<A, B, ...>` or diamond `<>`
  const typeArgs: GenericTypeNode[] = [];
  let isDiamond = false;
  if (tokens[state.idx]?.value === '<') {
    // Reject obvious comparison expressions like `a < b` where LHS is lowercase non-type identifier
    if (!looksLikeTypeName(name) && !name.includes('.')) {
      return undefined;
    }
    state.idx++; // skip '<'
    if (tokens[state.idx]?.value === '>') {
      // Diamond operator: `new HashMap<>()`
      const closeTok = tokens[state.idx];
      isDiamond = true;
      endLine = closeTok.endLine;
      endCol = closeTok.endCol;
      endOffset = closeTok.endOffset;
      state.idx++;
    } else {
      let closed = false;
      while (state.idx < tokens.length) {
        const arg = parseGenericNode(tokens, state, source, true);
        if (!arg) return undefined;
        typeArgs.push(arg);

        const sep = tokens[state.idx];
        if (!sep || sep.kind === 'eof') return undefined;
        if (sep.value === ',') {
          state.idx++;
          continue;
        }
        if (sep.value === '>') {
          endLine = sep.endLine;
          endCol = sep.endCol;
          endOffset = sep.endOffset;
          state.idx++;
          closed = true;
          break;
        }
        // Unexpected token inside `<...>` (e.g. `&&`, `||`, `;`, `?` without comma) -> not a generic!
        return undefined;
      }
      if (!closed) return undefined;
    }
  }

  // Chained inner parameterized type: `Outer<A>.Inner<B>`
  while (tokens[state.idx]?.value === '.' && tokens[state.idx + 1]?.kind === 'identifier') {
    const innerSaved = state.idx;
    state.idx++; // skip '.'
    const innerTok = tokens[state.idx];
    if (!looksLikeTypeName(innerTok.value)) {
      state.idx = innerSaved;
      break;
    }
    // Only chain if this looks like an inner type (has `<` or starts with uppercase)
    const nextAfterInner = tokens[state.idx + 1];
    if (nextAfterInner?.value === '<') {
      name += `.${innerTok.value}`;
      endLine = innerTok.endLine;
      endCol = innerTok.endCol;
      endOffset = innerTok.endOffset;
      state.idx++;
      // Parse inner `<...>` arguments into typeArgs
      state.idx++; // skip '<'
      if (tokens[state.idx]?.value === '>') {
        const closeTok = tokens[state.idx];
        isDiamond = true;
        endLine = closeTok.endLine;
        endCol = closeTok.endCol;
        endOffset = closeTok.endOffset;
        state.idx++;
      } else {
        let closed = false;
        while (state.idx < tokens.length) {
          const arg = parseGenericNode(tokens, state, source, true);
          if (!arg) return undefined;
          typeArgs.push(arg);
          const sep = tokens[state.idx];
          if (!sep || sep.kind === 'eof') return undefined;
          if (sep.value === ',') {
            state.idx++;
            continue;
          }
          if (sep.value === '>') {
            endLine = sep.endLine;
            endCol = sep.endCol;
            endOffset = sep.endOffset;
            state.idx++;
            closed = true;
            break;
          }
          return undefined;
        }
        if (!closed) return undefined;
      }
    } else {
      state.idx = innerSaved;
      break;
    }
  }

  // Optional bounded type parameter: `T extends Foo & Bar` (ONLY allowed inside `<...>`)
  let kind: GenericTypeNode['kind'] = 'type';
  let boundKind: 'extends' | 'super' | undefined;
  const bounds: GenericTypeNode[] = [];
  if (
    allowBoundedParam &&
    typeArgs.length === 0 &&
    !isDiamond &&
    tokens[state.idx]?.kind === 'keyword' &&
    (tokens[state.idx].value === 'extends' || tokens[state.idx].value === 'super')
  ) {
    kind = 'bounded-param';
    boundKind = tokens[state.idx].value as 'extends' | 'super';
    state.idx++;
    const firstBound = parseGenericNode(tokens, state, source, false);
    if (!firstBound) return undefined;
    bounds.push(firstBound);
    endLine = firstBound.endLine;
    endCol = firstBound.endCol;
    endOffset = firstBound.endOffset;
    while (tokens[state.idx]?.value === '&') {
      state.idx++;
      const nextBound = parseGenericNode(tokens, state, source, false);
      if (!nextBound) return undefined;
      bounds.push(nextBound);
      endLine = nextBound.endLine;
      endCol = nextBound.endCol;
      endOffset = nextBound.endOffset;
    }
  }

  // Array dims `[]` or varargs `...`
  let arrayDims = 0;
  let varargs = false;
  while (tokens[state.idx]?.value === '[' && tokens[state.idx + 1]?.value === ']') {
    arrayDims++;
    const closeBracket = tokens[state.idx + 1];
    endLine = closeBracket.endLine;
    endCol = closeBracket.endCol;
    endOffset = closeBracket.endOffset;
    state.idx += 2;
  }
  if (tokens[state.idx]?.value === '...') {
    varargs = true;
    const dots = tokens[state.idx];
    endLine = dots.endLine;
    endCol = dots.endCol;
    endOffset = dots.endOffset;
    state.idx++;
  }

  return {
    raw: formatSlice(source, startTok.offset, endOffset),
    name,
    kind,
    boundKind,
    isDiamond,
    bounds,
    typeArgs,
    arrayDims,
    varargs,
    startLine: startTok.line,
    startCol: startTok.col,
    endLine,
    endCol,
    startOffset: startTok.offset,
    endOffset,
  };
}

/**
 * Parses standalone `<...>` lists:
 * - Generic method/constructor type parameters: `public <T> List<T> wrap(T x)` / `<K, V extends Number>`
 * - Explicit type witnesses: `Collections.<String>emptyList()`, `Collections::<String>emptyList`
 */
function parseStandaloneAngleList(
  tokens: JavaToken[],
  state: { idx: number },
  source: string
): GenericTypeNode | undefined {
  const openTok = tokens[state.idx];
  if (!openTok || openTok.value !== '<') return undefined;

  const prev = state.idx > 0 ? tokens[state.idx - 1] : undefined;
  const isWitness = prev?.value === '.' || prev?.value === '::';
  const isValidDeclPrefix =
    !prev ||
    (prev.kind === 'keyword' && (MODIFIER_KEYWORDS.has(prev.value) || prev.value === 'new')) ||
    prev.value === '{' ||
    prev.value === ';' ||
    prev.value === ')' ||
    prev.kind === 'identifier'; // e.g. `@Override <T> ...` where annotation name is an identifier

  if (!isWitness && !isValidDeclPrefix) return undefined;

  // If preceded by a bare identifier that is NOT an annotation, it would be `Type<...>` (already handled) or `a < b`
  if (!isWitness && prev?.kind === 'identifier') {
    // Check if an `@` precedes the identifier chain (e.g. `@SuppressWarnings <T>` or `@MyAnnotation <T>`)
    let scan = state.idx - 1;
    while (scan > 0 && tokens[scan - 1]?.value === '.') {
      scan -= 2;
    }
    if (scan <= 0 || tokens[scan - 1]?.kind !== 'annotation') {
      return undefined;
    }
  }

  state.idx++; // skip '<'
  const items: GenericTypeNode[] = [];
  let closeTok: JavaToken | undefined;

  while (state.idx < tokens.length) {
    const item = parseGenericNode(tokens, state, source, !isWitness);
    if (!item) return undefined;
    // In a type-parameter declaration list, each entry must look like a type/param name
    if (!isWitness && item.kind === 'type' && (!looksLikeTypeName(item.name) || item.typeArgs.length > 0)) {
      return undefined;
    }
    items.push(item);

    const sep = tokens[state.idx];
    if (!sep || sep.kind === 'eof') return undefined;
    if (sep.value === ',') {
      state.idx++;
      continue;
    }
    if (sep.value === '>') {
      closeTok = sep;
      state.idx++;
      break;
    }
    return undefined;
  }

  if (!closeTok || items.length === 0) return undefined;

  // After `>`, a method type-parameter list must be followed by a return type, `void`, annotation, or constructor name
  if (!isWitness) {
    const after = tokens[state.idx];
    if (
      !after ||
      after.kind === 'eof' ||
      (after.kind !== 'identifier' && after.kind !== 'annotation' && after.value !== 'void' && !PRIMITIVE_KEYWORDS.has(after.value))
    ) {
      return undefined;
    }
  }

  // If single bounded type parameter like `<T extends Comparable<? super T> & Serializable>`,
  // return it directly as a `bounded-param` spanning `<...>` so callers/tests inspect it cleanly.
  if (!isWitness && items.length === 1 && items[0].kind === 'bounded-param') {
    const single = items[0];
    return {
      ...single,
      raw: formatSlice(source, openTok.offset, closeTok.endOffset),
      startLine: openTok.line,
      startCol: openTok.col,
      endLine: closeTok.endLine,
      endCol: closeTok.endCol,
      startOffset: openTok.offset,
      endOffset: closeTok.endOffset,
    };
  }

  return {
    raw: formatSlice(source, openTok.offset, closeTok.endOffset),
    name: isWitness ? '<witness>' : '<params>',
    kind: isWitness ? 'type-witness' : 'type-param-list',
    bounds: [],
    typeArgs: items,
    arrayDims: 0,
    varargs: false,
    startLine: openTok.line,
    startCol: openTok.col,
    endLine: closeTok.endLine,
    endCol: closeTok.endCol,
    startOffset: openTok.offset,
    endOffset: closeTok.endOffset,
  };
}

function genericDepth(node: GenericTypeNode): number {
  let maxChild = 0;
  for (const a of node.typeArgs) maxChild = Math.max(maxChild, genericDepth(a));
  for (const b of node.bounds) maxChild = Math.max(maxChild, genericDepth(b));
  const selfAdds =
    node.typeArgs.length > 0 ||
    node.isDiamond ||
    node.kind === 'wildcard' ||
    node.kind === 'bounded-param' ||
    node.kind === 'type-param-list' ||
    node.kind === 'type-witness'
      ? 1
      : 0;
  return selfAdds + maxChild;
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
  if (node.isDiamond && !seen.has('diamond')) {
    seen.add('diamond');
    out.push('**`<>` (Diamond Operator):** Java 7+ type inference derives the concrete type arguments from the assignment target, return type, or method parameter.');
  }
  if (node.kind === 'type-param-list' && !seen.has('erasure')) {
    seen.add('erasure');
    out.push('**Type Erasure:** Generic type parameters are checked at compile time and erased to their upper bound (or `Object` if unbounded) in JVM bytecode.');
  }
  if (node.kind === 'type-witness' && !seen.has('witness')) {
    seen.add('witness');
    out.push('**Explicit Type Witness:** Explicitly pins a generic method’s type parameter when Java’s target-type inference cannot determine it automatically.');
  }
  for (const a of node.typeArgs) collectPecsNotes(a, seen, out);
  for (const b of node.bounds) collectPecsNotes(b, seen, out);
}

function isExplainableGeneric(node: GenericTypeNode): boolean {
  if (node.kind === 'wildcard' || node.kind === 'bounded-param' || node.kind === 'type-param-list' || node.kind === 'type-witness') {
    return true;
  }
  return node.typeArgs.length > 0 || Boolean(node.isDiamond);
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
  if (node.kind === 'type-param-list') {
    if (node.typeArgs.length === 1) {
      const only = node.typeArgs[0];
      if (only.kind === 'bounded-param') return describeNodeInline(only);
      return `generic type parameter \`${only.name}\` (unbounded — erased to \`Object\` at runtime)`;
    }
    const parts = node.typeArgs.map((a) =>
      a.kind === 'bounded-param' ? describeNodeInline(a) : `\`${a.name}\` (unbounded)`
    );
    return `${node.typeArgs.length} generic type parameters: ${parts.join(', ')}`;
  }
  if (node.kind === 'type-witness') {
    return `explicit type witness binding ${node.typeArgs.map(describeNodeInline).join(', ')}`;
  }

  const base = simpleName(node.name);
  const known = KNOWN_TYPE_ROLES[base];

  if (node.isDiamond) {
    return `a **${known?.label ?? base}** using the **diamond operator (\`<>\`)** with compiler-inferred type arguments${suffix}`;
  }

  if (node.typeArgs.length === 0) {
    return `\`${base}${suffix}\``;
  }

  const args = node.typeArgs;
  if (
    base === 'Map' ||
    base === 'HashMap' ||
    base === 'LinkedHashMap' ||
    base === 'ConcurrentHashMap' ||
    base === 'ConcurrentMap' ||
    base === 'TreeMap' ||
    base === 'SortedMap' ||
    base === 'NavigableMap' ||
    base === 'WeakHashMap' ||
    base === 'EnumMap'
  ) {
    return `a **${known?.label ?? base}** mapping ${describeNodeInline(args[0])} → ${args[1] ? describeNodeInline(args[1]) : '?'}${suffix}`;
  }
  if (
    base === 'List' ||
    base === 'ArrayList' ||
    base === 'LinkedList' ||
    base === 'CopyOnWriteArrayList' ||
    base === 'Set' ||
    base === 'HashSet' ||
    base === 'LinkedHashSet' ||
    base === 'TreeSet' ||
    base === 'SortedSet' ||
    base === 'Collection' ||
    base === 'Queue' ||
    base === 'Deque' ||
    base === 'BlockingQueue' ||
    base === 'PriorityQueue' ||
    base === 'Stream' ||
    base === 'Iterable' ||
    base === 'Iterator'
  ) {
    return `a **${known?.label ?? base}** of ${describeNodeInline(args[0])}${suffix}`;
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

  if (node.kind === 'type-param-list') {
    out.push(`${indent}Type Parameters`);
    for (const arg of node.typeArgs) {
      if (arg.kind === 'type') {
        out.push(`${indent}  ${arg.name}  (unbounded type parameter)`);
      } else {
        buildTreeLines(arg, indent + '  ', undefined, out);
      }
    }
    return;
  }

  if (node.kind === 'type-witness') {
    out.push(`${indent}Explicit Type Witness`);
    for (let i = 0; i < node.typeArgs.length; i++) {
      buildTreeLines(node.typeArgs[i], indent + '  ', `Arg ${i + 1}`, out);
    }
    return;
  }

  const base = simpleName(node.name);
  if (node.isDiamond) {
    out.push(`${indent}${rolePrefix}${base}<>${suffix}  (type arguments inferred by compiler)`);
    return;
  }

  const known = KNOWN_TYPE_ROLES[base];
  out.push(`${indent}${rolePrefix}${base}${suffix}`);
  for (let i = 0; i < node.typeArgs.length; i++) {
    const argRole = known?.argRoles[i];
    buildTreeLines(node.typeArgs[i], indent + '  ', argRole, out);
  }
}

function explainGenericInSource(
  source: string,
  targetOffset: number,
  lineOffset = 0
): GenericExplanation | undefined {
  if (!source.includes('<') || !source.includes('>')) return undefined;
  if (targetOffset < 0 || targetOffset > source.length) return undefined;

  const rawTokens = tokenizeJava(source);
  const tokens = splitAngleOperators(rawTokens);

  const candidates: GenericTypeNode[] = [];
  let idx = 0;
  while (idx < tokens.length && tokens[idx].kind !== 'eof') {
    const t = tokens[idx];

    // 1. Standalone `<...>` type parameter list or explicit method type witness
    if (t.value === '<') {
      const state = { idx };
      const parsed = parseStandaloneAngleList(tokens, state, source);
      if (parsed && isExplainableGeneric(parsed)) {
        candidates.push(parsed);
        idx = Math.max(idx + 1, state.idx);
        continue;
      }
    }

    // 2. Parameterized type expression: `Type<...>`, `pkg.Type<...>`, `new HashMap<>()`
    if (
      t.kind === 'identifier' &&
      (tokens[idx + 1]?.value === '<' || tokens[idx + 1]?.value === '.')
    ) {
      const state = { idx };
      const parsed = parseGenericNode(tokens, state, source, false);
      if (parsed && isExplainableGeneric(parsed)) {
        candidates.push(parsed);
        idx = Math.max(idx + 1, state.idx);
        continue;
      }
    }

    idx++;
  }

  // Pick the outermost candidate containing targetOffset
  const hit = candidates.find(
    (c) => targetOffset >= c.startOffset && targetOffset <= c.endOffset
  );
  if (!hit) return undefined;

  const treeLines: string[] = [];
  buildTreeLines(hit, '', undefined, treeLines);

  const pecsNotes: string[] = [];
  collectPecsNotes(hit, new Set(), pecsNotes);

  const rawDisplay = normalizeDisplay(hit.raw);
  const summaryPrefix =
    hit.kind === 'type-param-list'
      ? 'This declaration introduces '
      : hit.kind === 'type-witness'
        ? 'This expression specifies an '
        : 'This type represents ';

  return {
    node: {
      ...hit,
      raw: rawDisplay,
      startLine: hit.startLine + lineOffset,
      endLine: hit.endLine + lineOffset,
    },
    rawDisplay,
    title: `Java Generics: ${rawDisplay}`,
    summary: `${summaryPrefix}${describeNodeInline(hit)}.`,
    treeLines,
    pecsNotes,
    depth: genericDepth(hit),
    startLine: hit.startLine + lineOffset,
    startCol: hit.startCol,
    endLine: hit.endLine + lineOffset,
    endCol: hit.endCol,
  };
}

/**
 * Finds and explains the outermost Java generic expression spanning `character` on `lineText`.
 * Returns `undefined` when not on a generic expression.
 */
export function explainGenericAtPosition(
  lineText: string,
  character: number
): GenericExplanation | undefined {
  return explainGenericInSource(lineText, character, 0);
}

/**
 * Document-aware variant that also resolves multi-line generic expressions spanning up to ±12 lines
 * around `lineIndex`.
 */
export function explainGenericInDocument(
  lines: string[],
  lineIndex: number,
  character: number
): GenericExplanation | undefined {
  if (lineIndex < 0 || lineIndex >= lines.length) return undefined;

  const windowStart = Math.max(0, lineIndex - 12);
  const windowEnd = Math.min(lines.length - 1, lineIndex + 12);
  const slice = lines.slice(windowStart, windowEnd + 1);
  const joined = slice.join('\n');

  let targetOffset = 0;
  for (let i = 0; i < lineIndex - windowStart; i++) {
    targetOffset += slice[i].length + 1;
  }
  targetOffset += Math.max(0, Math.min(character, lines[lineIndex].length));

  return explainGenericInSource(joined, targetOffset, windowStart);
}
