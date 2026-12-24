import { stripCommentsPreservingLayout } from '../index/javaTokenizer';

export type OutlineNodeKind =
  | 'package'
  | 'class'
  | 'interface'
  | 'record'
  | 'enum'
  | 'enumMember'
  | 'annotation'
  | 'object'
  | 'constructor'
  | 'method'
  | 'function'
  | 'field'
  | 'property'
  | 'constant';

export interface OutlineSymbolNode {
  name: string;
  detail: string;
  kind: OutlineNodeKind;
  line: number;
  endLine: number;
  selectionStartCol: number;
  selectionEndCol: number;
  deprecated?: boolean;
  markers: string[];
  children: OutlineSymbolNode[];
}

export interface OutlineEnricher {
  resolveProperty?: (key: string) => string | undefined;
  isKnownSpringBeanType?: (typeName: string) => boolean;
}

interface PendingAnnotation {
  name: string;
  rawArgs: string;
}

const HTTP_MAPPING_MAP: Record<string, string> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
  RequestMapping: 'REQUEST',
};

const CONTROL_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'try',
  'else',
  'do',
  'synchronized',
  'return',
  'throw',
  'new',
  'when',
]);

function countBracesOutsideStrings(line: string): { open: number; close: number } {
  let open = 0;
  let close = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && (inDouble || inSingle)) {
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle) {
      if (ch === '{') open++;
      else if (ch === '}') close++;
    }
  }
  return { open, close };
}

function extractFirstStringArg(rawArgs: string, keys: string[] = ['value', 'path']): string | undefined {
  for (const k of keys) {
    const m = rawArgs.match(new RegExp(`\\b${k}\\s*=\\s*\\{?\\s*"([^"]*)"`));
    if (m) return m[1];
  }
  const positional = rawArgs.match(/^\s*\{?\s*"([^"]*)"/);
  return positional ? positional[1] : undefined;
}

function joinHttpPaths(prefix: string, suffix: string): string {
  const a = (prefix || '').trim().replace(/\/+$/, '');
  const b = (suffix || '').trim().replace(/^\/+/, '');
  if (!a && !b) return '/';
  if (!a) return '/' + b;
  if (!b) return a.startsWith('/') ? a : '/' + a;
  return `${a.startsWith('/') ? a : '/' + a}/${b}`;
}

function extractRequestMethod(rawArgs: string): string {
  const m = rawArgs.match(/RequestMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)/);
  return m ? m[1] : 'REQ';
}

function simplifyType(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/@[A-Za-z0-9_.]+\s*(?:\([^)]*\))?\s*/g, '')
    .trim();
}

function extractParamTypeSummary(rawParams: string, lang: 'java' | 'kotlin'): string {
  const trimmed = rawParams.trim();
  if (!trimmed) return '';
  // Split top-level commas (respecting generics <...> and parens (...))
  const parts: string[] = [];
  let depthAngle = 0;
  let depthParen = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '<') depthAngle++;
    else if (ch === '>') depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === ',' && depthAngle === 0 && depthParen === 0) {
      parts.push(trimmed.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(trimmed.slice(start).trim());

  const types: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    const cleaned = part
      .replace(/@[A-Za-z0-9_.]+\s*(?:\([^)]*\))?\s*/g, '')
      .replace(/\b(?:final|vararg|crossinline|noinline|val|var|private|protected|public|internal|override)\b/g, '')
      .trim();
    if (!cleaned) continue;
    if (lang === 'kotlin') {
      const colonIdx = cleaned.indexOf(':');
      if (colonIdx > 0) {
        const afterColon = cleaned.slice(colonIdx + 1).split('=')[0].trim();
        types.push(simplifyType(afterColon));
      } else {
        types.push(cleaned);
      }
    } else {
      const tokens = cleaned.split(/\s+/);
      if (tokens.length >= 2) {
        types.push(tokens.slice(0, -1).join(' '));
      } else {
        types.push(cleaned);
      }
    }
  }
  if (types.length <= 3) return types.join(', ');
  return `${types.slice(0, 2).join(', ')}, +${types.length - 2}`;
}

function collectAnnotationsFromLine(
  line: string,
  target: PendingAnnotation[]
): { remainder: string } {
  let rest = line.trim();
  while (rest.startsWith('@')) {
    const m = rest.match(/^@([A-Za-z_][A-Za-z0-9_.]*)/);
    if (!m) break;
    const fullName = m[1];
    const simpleName = fullName.split('.').pop() || fullName;
    let idx = m[0].length;
    while (idx < rest.length && /\s/.test(rest[idx])) idx++;
    let rawArgs = '';
    if (rest[idx] === '(') {
      let depth = 0;
      let inStr = false;
      const start = idx + 1;
      let end = -1;
      for (let i = idx; i < rest.length; i++) {
        const ch = rest[i];
        if (ch === '\\' && inStr) {
          i++;
          continue;
        }
        if (ch === '"') inStr = !inStr;
        else if (!inStr) {
          if (ch === '(') depth++;
          else if (ch === ')') {
            depth--;
            if (depth === 0) {
              end = i;
              break;
            }
          }
        }
      }
      if (end >= 0) {
        rawArgs = rest.slice(start, end);
        idx = end + 1;
      } else {
        // Multi-line annotation starts here; capture what we have on this line
        rawArgs = rest.slice(start);
        idx = rest.length;
      }
    }
    target.push({ name: simpleName, rawArgs });
    rest = rest.slice(idx).trim();
  }
  return { remainder: rest };
}

function buildTypeMarkers(
  anns: PendingAnnotation[],
  modifiers: string[],
  superClause: string
): { markers: string[]; basePath: string; deprecated: boolean } {
  const markers: string[] = [];
  let basePath = '';
  let deprecated = false;

  for (const a of anns) {
    if (a.name === 'Deprecated') deprecated = true;
    else if (a.name === 'SpringBootApplication') markers.push('🚀 SpringBootApp');
    else if (a.name === 'RestController') markers.push('🌐 RestController');
    else if (a.name === 'Controller') markers.push('🌐 Controller');
    else if (a.name === 'Service') markers.push('⚙️ Service');
    else if (a.name === 'Repository') markers.push('🗄️ Repository');
    else if (a.name === 'Configuration') markers.push('⚡ Config');
    else if (a.name === 'Component') markers.push('🧩 Component');
    else if (a.name === 'Aspect') markers.push('🌀 Aspect');
    else if (a.name === 'Entity' || a.name === 'Document' || a.name === 'RedisHash') {
      markers.push(`🏛️ @${a.name}`);
    } else if (a.name === 'RestControllerAdvice' || a.name === 'ControllerAdvice') {
      markers.push('🛡️ Advice');
    } else if (a.name === 'FeignClient') {
      const name = extractFirstStringArg(a.rawArgs, ['name', 'value']);
      markers.push(`📡 Feign${name ? `(${name})` : ''}`);
    } else if (a.name === 'HttpExchange') {
      const p = extractFirstStringArg(a.rawArgs, ['url', 'value']);
      if (p) basePath = p;
      markers.push('📡 HttpExchange');
    } else if (a.name === 'GrpcService') markers.push('⚡ gRPC');
    else if (a.name === 'ConfigurationProperties') {
      const pfx = extractFirstStringArg(a.rawArgs, ['prefix', 'value']);
      markers.push(`⚙️ Props${pfx ? `(${pfx})` : ''}`);
    } else if (a.name === 'Profile') {
      const p = extractFirstStringArg(a.rawArgs);
      if (p) markers.push(`🏷️ @Profile(${p})`);
    } else if (a.name === 'RequestMapping') {
      basePath = extractFirstStringArg(a.rawArgs) ?? '';
    } else if (a.name === 'SpringBootTest' || a.name === 'WebMvcTest' || a.name === 'DataJpaTest') {
      markers.push(`🧪 @${a.name}`);
    } else if (a.name === 'Primary') markers.push('★ Primary');
    else if (a.name === 'RequiredArgsConstructor' || a.name === 'AllArgsConstructor') {
      markers.push('💉 Lombok DI');
    } else if (a.name === 'ApplicationModule') {
      markers.push('📦 Modulith');
    }
  }

  if (basePath) {
    markers.push(basePath.startsWith('/') ? basePath : '/' + basePath);
  }
  for (const mod of ['sealed', 'abstract', 'data', 'final', 'static']) {
    if (modifiers.includes(mod)) markers.push(mod);
  }
  if (superClause) {
    const shortSuper = superClause.replace(/\s+/g, ' ').trim();
    if (shortSuper && shortSuper.length <= 42) {
      markers.push(`← ${shortSuper}`);
    }
  }

  return { markers, basePath, deprecated };
}

function buildMethodMarkers(
  anns: PendingAnnotation[],
  modifiers: string[],
  returnType: string,
  classBasePath: string
): { markers: string[]; deprecated: boolean } {
  const markers: string[] = [];
  let deprecated = false;

  for (const a of anns) {
    if (a.name === 'Deprecated') deprecated = true;
    else if (a.name in HTTP_MAPPING_MAP) {
      const httpMethod =
        a.name === 'RequestMapping' ? extractRequestMethod(a.rawArgs) : HTTP_MAPPING_MAP[a.name];
      const subPath = extractFirstStringArg(a.rawArgs) ?? '';
      markers.push(`🌐 ${httpMethod} ${joinHttpPaths(classBasePath, subPath)}`);
    } else if (a.name === 'Bean') {
      markers.push('🫘 @Bean');
    } else if (a.name === 'Primary') {
      markers.push('★ Primary');
    } else if (a.name === 'Transactional') {
      const isRo = /readOnly\s*=\s*true/.test(a.rawArgs);
      markers.push(isRo ? '🔁 @Tx(RO)' : '🔁 @Tx');
    } else if (a.name === 'Async') {
      const exec = extractFirstStringArg(a.rawArgs);
      markers.push(exec ? `⚡ @Async(${exec})` : '⚡ @Async');
    } else if (a.name === 'Scheduled') {
      const cron = extractFirstStringArg(a.rawArgs, ['cron']);
      markers.push(cron ? `⏰ @Scheduled(${cron})` : '⏰ @Scheduled');
    } else if (a.name === 'EventListener' || a.name === 'TransactionalEventListener' || a.name === 'ApplicationModuleListener') {
      markers.push('📣 @Event');
    } else if (a.name === 'KafkaListener') {
      const topic = extractFirstStringArg(a.rawArgs, ['topics', 'value']);
      markers.push(topic ? `📨 @Kafka(${topic})` : '📨 @Kafka');
    } else if (a.name === 'RabbitListener') {
      const q = extractFirstStringArg(a.rawArgs, ['queues', 'value']);
      markers.push(q ? `📨 @Rabbit(${q})` : '📨 @Rabbit');
    } else if (a.name === 'SqsListener') {
      markers.push('📨 @SQS');
    } else if (a.name === 'JmsListener') {
      markers.push('📨 @JMS');
    } else if (a.name === 'Cacheable' || a.name === 'CacheEvict' || a.name === 'CachePut') {
      const c = extractFirstStringArg(a.rawArgs, ['value', 'cacheNames']);
      markers.push(c ? `💾 @${a.name}(${c})` : `💾 @${a.name}`);
    } else if (a.name === 'PreAuthorize' || a.name === 'PostAuthorize' || a.name === 'Secured' || a.name === 'RolesAllowed') {
      markers.push(`🔐 @${a.name}`);
    } else if (a.name === 'ExceptionHandler') {
      markers.push('🛡️ @ExHandler');
    } else if (a.name === 'Query') {
      const isNative = /nativeQuery\s*=\s*true/.test(a.rawArgs);
      markers.push(isNative ? '🔍 @Query(native)' : '🔍 @Query');
    } else if (a.name === 'PostConstruct' || a.name === 'PreDestroy') {
      markers.push(`🔄 @${a.name}`);
    } else if (a.name === 'Test' || a.name === 'ParameterizedTest' || a.name === 'RepeatedTest') {
      markers.push('🧪 @Test');
    } else if (a.name === 'QueryMapping' || a.name === 'MutationMapping' || a.name === 'SchemaMapping') {
      markers.push(`◈ @${a.name}`);
    } else if (a.name === 'Tool') {
      markers.push('🤖 @AI Tool');
    } else if (a.name === 'CircuitBreaker' || a.name === 'Retry' || a.name === 'RateLimiter' || a.name === 'Bulkhead') {
      markers.push(`🛡️ @${a.name}`);
    } else if (a.name === 'Before' || a.name === 'After' || a.name === 'Around' || a.name === 'Pointcut') {
      markers.push(`🌀 @${a.name}`);
    } else if (a.name === 'Override') {
      markers.push('↑override');
    }
  }

  if (modifiers.includes('suspend')) markers.push('⚡ suspend');
  if (modifiers.includes('override') && !markers.includes('↑override')) markers.push('↑override');
  if (modifiers.includes('synchronized')) markers.push('🔒 sync');
  if (modifiers.includes('static')) markers.push('static');
  if (modifiers.includes('abstract')) markers.push('abstract');
  if (/^(?:Mono|Flux|Flow)<|^Mono$|^Flux$|^Flow$/.test(returnType.trim())) {
    markers.push('⚡ reactive');
  }

  return { markers, deprecated };
}

function buildFieldMarkers(
  anns: PendingAnnotation[],
  modifiers: string[],
  fieldType: string,
  enclosingIsBeanOrLombok: boolean,
  enricher?: OutlineEnricher
): { markers: string[]; deprecated: boolean } {
  const markers: string[] = [];
  let deprecated = false;
  let hasDiAnn = false;

  for (const a of anns) {
    if (a.name === 'Deprecated') deprecated = true;
    else if (a.name === 'Autowired' || a.name === 'Inject' || a.name === 'Resource') {
      hasDiAnn = true;
      markers.push('💉 DI');
    } else if (a.name === 'Qualifier') {
      const q = extractFirstStringArg(a.rawArgs);
      if (q) markers.push(`@Qualifier(${q})`);
    } else if (a.name === 'Value') {
      const expr = extractFirstStringArg(a.rawArgs);
      const ph = expr?.match(/\$\{([A-Za-z0-9_.\-[\]]+)(?::([^}]*))?\}/);
      if (ph) {
        const key = ph[1];
        const resolved = enricher?.resolveProperty?.(key) ?? ph[2];
        markers.push(resolved !== undefined ? `🔑 ${key}=${resolved}` : `🔑 \${${key}}`);
      } else {
        markers.push('🔑 @Value');
      }
    } else if (a.name === 'Id' || a.name === 'EmbeddedId') {
      markers.push('🔑 @Id');
    } else if (
      a.name === 'OneToMany' ||
      a.name === 'ManyToOne' ||
      a.name === 'OneToOne' ||
      a.name === 'ManyToMany'
    ) {
      const eager =
        /FetchType\.EAGER/.test(a.rawArgs) ||
        ((a.name === 'ManyToOne' || a.name === 'OneToOne') && !/FetchType\.LAZY/.test(a.rawArgs));
      markers.push(eager ? `⚠️ @${a.name}(EAGER)` : `🔗 @${a.name}(LAZY)`);
    } else if (a.name === 'Column' || a.name === 'JoinColumn') {
      markers.push(`🗄️ @${a.name}`);
    }
  }

  const baseType = fieldType.replace(/<.*>/, '').replace(/\?$/, '').trim();
  if (
    !hasDiAnn &&
    enclosingIsBeanOrLombok &&
    !modifiers.includes('static') &&
    (modifiers.includes('final') || modifiers.includes('val')) &&
    enricher?.isKnownSpringBeanType?.(baseType)
  ) {
    markers.push('💉 DI');
  }

  if (modifiers.includes('volatile')) markers.push('volatile');
  if (modifiers.includes('static') && (modifiers.includes('final') || modifiers.includes('const'))) {
    markers.push('const');
  }

  return { markers, deprecated };
}

/**
 * Pure Java & Kotlin outline extractor producing nested symbols enriched with
 * OOP, concurrency, JPA, reactive, and Spring Boot runtime/architectural markers.
 */
export function extractJvmOutline(
  rawSource: string,
  lang: 'java' | 'kotlin',
  enricher?: OutlineEnricher
): OutlineSymbolNode[] {
  const clean = stripCommentsPreservingLayout(rawSource);
  const cleanLines = clean.split(/\r?\n/);
  const rawLines = rawSource.split(/\r?\n/);

  const roots: OutlineSymbolNode[] = [];
  interface TypeFrame {
    name: string;
    kind: OutlineNodeKind;
    basePath: string;
    isSpringBean: boolean;
    braceDepth: number; // depth INSIDE the type body
    symbol: OutlineSymbolNode;
    enumConstantsDone: boolean;
  }

  const typeStack: TypeFrame[] = [];
  let braceDepth = 0;
  let pendingAnns: PendingAnnotation[] = [];
  let openAnnParens = 0;

  const currentType = () => (typeStack.length > 0 ? typeStack[typeStack.length - 1] : undefined);
  const pushSymbol = (sym: OutlineSymbolNode) => {
    const parent = currentType();
    if (parent) parent.symbol.children.push(sym);
    else roots.push(sym);
  };

  for (let i = 0; i < cleanLines.length; i++) {
    const line = cleanLines[i];
    const rawLine = rawLines[i] ?? line;
    const trimmed = line.trim();

    if (!trimmed) {
      continue;
    }

    // Continue accumulating a multi-line annotation
    if (openAnnParens > 0) {
      if (pendingAnns.length > 0) {
        pendingAnns[pendingAnns.length - 1].rawArgs += ' ' + trimmed;
      }
      for (const ch of trimmed) {
        if (ch === '(') openAnnParens++;
        else if (ch === ')') openAnnParens = Math.max(0, openAnnParens - 1);
      }
      const { open, close } = countBracesOutsideStrings(trimmed);
      braceDepth = Math.max(0, braceDepth + open - close);
      continue;
    }

    // Track annotations on this line
    let work = trimmed;
    if (work.startsWith('@')) {
      const beforeCount = pendingAnns.length;
      const { remainder } = collectAnnotationsFromLine(work, pendingAnns);
      if (pendingAnns.length > beforeCount) {
        // Check if last annotation had unclosed parens on this line
        const lastRaw = pendingAnns[pendingAnns.length - 1].rawArgs;
        if (remainder === '' && work.includes('(')) {
          let pDepth = 0;
          let inStr = false;
          for (const ch of work) {
            if (ch === '"') inStr = !inStr;
            else if (!inStr) {
              if (ch === '(') pDepth++;
              else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
            }
          }
          if (pDepth > 0) {
            openAnnParens = pDepth;
            if (lastRaw.length >= 0) {
              // keep accumulating on next lines
            }
            continue;
          }
        }
      }
      work = remainder;
      if (!work) continue;
    }

    const { open, close } = countBracesOutsideStrings(line);
    const depthBefore = braceDepth;
    const activeParent = currentType();
    const isAtTypeMemberLevel = activeParent ? depthBefore === activeParent.braceDepth : depthBefore === 0;

    // 1. Package declaration (top-level only)
    if (depthBefore === 0 && /^package\s+([A-Za-z0-9_.]+)\s*;?$/.test(work)) {
      const pkgM = work.match(/^package\s+([A-Za-z0-9_.]+)/);
      if (pkgM) {
        const col = Math.max(0, rawLine.indexOf(pkgM[1]));
        roots.push({
          name: pkgM[1],
          detail: 'package',
          kind: 'package',
          line: i,
          endLine: i,
          selectionStartCol: col,
          selectionEndCol: col + pkgM[1].length,
          markers: ['package'],
          children: [],
        });
      }
      pendingAnns = [];
      braceDepth = Math.max(0, braceDepth + open - close);
      continue;
    }

    // Skip imports
    if (depthBefore === 0 && work.startsWith('import ')) {
      pendingAnns = [];
      braceDepth = Math.max(0, braceDepth + open - close);
      continue;
    }

    if (isAtTypeMemberLevel) {
      // 2. Kotlin companion object / object
      const ktObjM =
        lang === 'kotlin'
          ? work.match(
              /^((?:(?:public|private|protected|internal|data)\s+)*)(companion\s+)?object(?:\s+([A-Za-z_][A-Za-z0-9_]*))?(?:\s*:\s*([^{]+))?/
            )
          : null;
      if (ktObjM) {
        const mods = (ktObjM[1] || '').trim().split(/\s+/).filter(Boolean);
        const isCompanion = Boolean(ktObjM[2]);
        const name = ktObjM[3] || (isCompanion ? 'companion object' : 'object');
        const superClause = (ktObjM[4] || '').trim();
        const { markers, basePath, deprecated } = buildTypeMarkers(pendingAnns, mods, superClause);
        if (isCompanion) markers.unshift('companion');
        const col = Math.max(0, rawLine.indexOf(ktObjM[3] || 'object'));
        const sym: OutlineSymbolNode = {
          name,
          detail: markers.join(' • '),
          kind: 'object',
          line: i,
          endLine: i,
          selectionStartCol: col,
          selectionEndCol: col + (ktObjM[3] ? ktObjM[3].length : 6),
          deprecated,
          markers,
          children: [],
        };
        pushSymbol(sym);
        if (open > close) {
          typeStack.push({
            name,
            kind: 'object',
            basePath: basePath || activeParent?.basePath || '',
            isSpringBean: markers.some((m) => /Controller|Service|Repository|Component|Config|Bean/.test(m)),
            braceDepth: depthBefore + open - close,
            symbol: sym,
            enumConstantsDone: true,
          });
        }
        pendingAnns = [];
        braceDepth = Math.max(0, braceDepth + open - close);
        continue;
      }

      // 3. Java/Kotlin type declaration (class, interface, record, enum, @interface, data class, sealed class)
      const typeRe =
        lang === 'kotlin'
          ? /^((?:(?:public|private|protected|internal|open|final|abstract|sealed|data|inner|value|enum|annotation)\s+)*)(class|interface)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?(?:\s*\([^)]*\))?(?:\s*:\s*([^{]+))?/
          : /^((?:(?:public|protected|private|static|final|abstract|sealed|non-sealed|strictfp)\s+)*)(class|interface|record|enum|@interface)\s+([A-Za-z_][A-Za-z0-9_]*)(?:<[^>]*>)?(?:\s*\([^)]*\))?(?:\s+(?:extends|implements|permits)\s+([^{]+))?/;
      const typeM = work.match(typeRe);
      if (typeM) {
        const mods = (typeM[1] || '').trim().split(/\s+/).filter(Boolean);
        const rawKind = typeM[2];
        const name = typeM[3];
        const superClause = (typeM[4] || '').replace(/\s*\{.*$/, '').trim();
        let kind: OutlineNodeKind = 'class';
        if (rawKind === 'interface') kind = 'interface';
        else if (rawKind === 'record' || (lang === 'kotlin' && mods.includes('data'))) kind = 'record';
        else if (rawKind === 'enum' || (lang === 'kotlin' && mods.includes('enum'))) kind = 'enum';
        else if (rawKind === '@interface' || (lang === 'kotlin' && mods.includes('annotation'))) kind = 'annotation';

        const { markers, basePath, deprecated } = buildTypeMarkers(pendingAnns, mods, superClause);
        if (rawKind === 'record') markers.unshift('record');
        const col = Math.max(0, rawLine.indexOf(name));
        const sym: OutlineSymbolNode = {
          name,
          detail: markers.join(' • '),
          kind,
          line: i,
          endLine: i,
          selectionStartCol: col,
          selectionEndCol: col + name.length,
          deprecated,
          markers,
          children: [],
        };
        pushSymbol(sym);

        const isSpringBean =
          markers.some((m) =>
            /Controller|Service|Repository|Component|Config|Advice|Aspect|Feign|gRPC|Lombok DI/.test(m)
          ) || Boolean(activeParent?.isSpringBean);

        if (open > close) {
          typeStack.push({
            name,
            kind,
            basePath,
            isSpringBean,
            braceDepth: depthBefore + open - close,
            symbol: sym,
            enumConstantsDone: kind !== 'enum',
          });
        }
        pendingAnns = [];
        braceDepth = Math.max(0, braceDepth + open - close);
        continue;
      }

      // 4. Enum constants inside enum before first `;` or method
      if (activeParent && activeParent.kind === 'enum' && !activeParent.enumConstantsDone) {
        const enumConstM = work.match(/^([A-Z][A-Z0-9_]*)(?:\s*\([^)]*\))?\s*([,;])?/);
        if (enumConstM) {
          const constName = enumConstM[1];
          const col = Math.max(0, rawLine.indexOf(constName));
          pushSymbol({
            name: constName,
            detail: 'enum constant',
            kind: 'enumMember',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + constName.length,
            markers: ['enum'],
            children: [],
          });
          if (work.includes(';')) activeParent.enumConstantsDone = true;
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }
      }

      // 5. Kotlin `constructor(...)` or `init {`
      if (lang === 'kotlin' && activeParent) {
        const ktInitM = work.match(/^init\s*\{/);
        if (ktInitM) {
          const col = Math.max(0, rawLine.indexOf('init'));
          pushSymbol({
            name: 'init',
            detail: 'initializer',
            kind: 'constructor',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + 4,
            markers: ['init'],
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }
        const ktCtorM = work.match(/^(?:(?:public|private|protected|internal)\s+)?constructor\s*\(([^)]*)\)/);
        if (ktCtorM) {
          const params = extractParamTypeSummary(ktCtorM[1], 'kotlin');
          const col = Math.max(0, rawLine.indexOf('constructor'));
          pushSymbol({
            name: `${activeParent.name}(${params})`,
            detail: 'constructor',
            kind: 'constructor',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + 'constructor'.length,
            markers: ['constructor'],
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }
      }

      // 6. Kotlin `fun` (member or top-level)
      if (lang === 'kotlin') {
        const ktFunM = work.match(
          /^((?:(?:public|private|protected|internal|override|open|final|abstract|suspend|inline|tailrec|operator|infix|external)\s+)*)fun\s+(?:<[^>]*>\s+)?(?:[A-Za-z0-9_<>?.]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)(?:\s*:\s*([A-Za-z0-9_<>?.,\s]+?))?(?:\s*(?:=|\{|$))/
        );
        if (ktFunM) {
          const mods = (ktFunM[1] || '').trim().split(/\s+/).filter(Boolean);
          const fnName = ktFunM[2];
          const params = extractParamTypeSummary(ktFunM[3], 'kotlin');
          const retType = (ktFunM[4] || 'Unit').trim();
          const { markers, deprecated } = buildMethodMarkers(
            pendingAnns,
            mods,
            retType,
            activeParent?.basePath || ''
          );
          const detailParts = [...markers];
          if (retType && retType !== 'Unit') detailParts.push(`→ ${retType}`);
          const col = Math.max(0, rawLine.indexOf(fnName));
          pushSymbol({
            name: `${fnName}(${params})`,
            detail: detailParts.join(' • '),
            kind: activeParent ? 'method' : 'function',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + fnName.length,
            deprecated,
            markers,
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }

        // Kotlin `val` / `var` property
        const ktPropM = work.match(
          /^((?:(?:public|private|protected|internal|override|open|final|abstract|const|lateinit)\s+)*)(val|var)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*([A-Za-z0-9_<>?.,\s]+?))?(?:\s*(?:=|$|by\b))/
        );
        if (ktPropM) {
          const mods = [...(ktPropM[1] || '').trim().split(/\s+/).filter(Boolean), ktPropM[2]];
          const propName = ktPropM[3];
          const propType = (ktPropM[4] || '').trim();
          const { markers, deprecated } = buildFieldMarkers(
            pendingAnns,
            mods,
            propType,
            Boolean(activeParent?.isSpringBean),
            enricher
          );
          const detailParts = [...markers];
          if (propType) detailParts.push(propType);
          const col = Math.max(0, rawLine.indexOf(propName));
          pushSymbol({
            name: propName,
            detail: detailParts.join(' • '),
            kind: mods.includes('const') ? 'constant' : 'property',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + propName.length,
            deprecated,
            markers,
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }
      }

      // 7. Java constructor
      if (lang === 'java' && activeParent) {
        const ctorRe = new RegExp(
          `^((?:(?:public|protected|private)\\s+)*)${activeParent.name}\\s*\\(([^)]*)\\)\\s*(?:throws\\s+[^{]+)?\\{?`
        );
        const ctorM = work.match(ctorRe);
        if (ctorM) {
          const params = extractParamTypeSummary(ctorM[2], 'java');
          const hasDi =
            pendingAnns.some((a) => a.name === 'Autowired' || a.name === 'Inject') ||
            (activeParent.isSpringBean && params.length > 0);
          const markers = hasDi ? ['💉 DI constructor'] : ['constructor'];
          const col = Math.max(0, rawLine.indexOf(activeParent.name));
          pushSymbol({
            name: `${activeParent.name}(${params})`,
            detail: markers.join(' • '),
            kind: 'constructor',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + activeParent.name.length,
            markers,
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }
      }

      // 8. Java method
      if (lang === 'java' && activeParent) {
        const methodM = work.match(
          /^((?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp)\s+)*)(?:<[^>]+>\s+)?([A-Za-z_][A-Za-z0-9_$.<>[\],\s?]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:throws\s+[^{;]+)?(?:\{|;|$)/
        );
        if (methodM && !CONTROL_KEYWORDS.has(methodM[3]) && !methodM[2].includes('=')) {
          const mods = (methodM[1] || '').trim().split(/\s+/).filter(Boolean);
          const retType = simplifyType(methodM[2]);
          const methodName = methodM[3];
          const params = extractParamTypeSummary(methodM[4], 'java');
          const { markers, deprecated } = buildMethodMarkers(
            pendingAnns,
            mods,
            retType,
            activeParent.basePath
          );
          const detailParts = [...markers];
          if (retType && retType !== 'void') detailParts.push(`→ ${retType}`);
          const col = Math.max(0, rawLine.indexOf(methodName));
          pushSymbol({
            name: `${methodName}(${params})`,
            detail: detailParts.join(' • '),
            kind: 'method',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + methodName.length,
            deprecated,
            markers,
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }

        // 9. Java field
        const fieldM = work.match(
          /^((?:(?:public|protected|private|static|final|volatile|transient)\s+)*)([A-Za-z_][A-Za-z0-9_$.<>[\],\s?]*?)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|;)/
        );
        if (fieldM && !CONTROL_KEYWORDS.has(fieldM[2].trim()) && !work.includes('(')) {
          const mods = (fieldM[1] || '').trim().split(/\s+/).filter(Boolean);
          const fieldType = simplifyType(fieldM[2]);
          const fieldName = fieldM[3];
          const { markers, deprecated } = buildFieldMarkers(
            pendingAnns,
            mods,
            fieldType,
            activeParent.isSpringBean,
            enricher
          );
          const detailParts = [...markers, fieldType];
          const isConst = mods.includes('static') && mods.includes('final');
          const col = Math.max(0, rawLine.indexOf(fieldName));
          pushSymbol({
            name: fieldName,
            detail: detailParts.filter(Boolean).join(' • '),
            kind: isConst ? 'constant' : 'field',
            line: i,
            endLine: i,
            selectionStartCol: col,
            selectionEndCol: col + fieldName.length,
            deprecated,
            markers,
            children: [],
          });
          pendingAnns = [];
          braceDepth = Math.max(0, braceDepth + open - close);
          continue;
        }
      }
    }

    // Update brace depth and pop closed type scopes
    braceDepth = Math.max(0, braceDepth + open - close);
    while (typeStack.length > 0 && braceDepth < typeStack[typeStack.length - 1].braceDepth) {
      const finished = typeStack.pop()!;
      finished.symbol.endLine = i;
    }

    // Clear stale annotations if we consumed a non-declaration statement
    if (work.endsWith(';') || work === '}') {
      pendingAnns = [];
    }
  }

  // Finalize any unclosed scopes at EOF
  const lastLine = Math.max(0, rawLines.length - 1);
  while (typeStack.length > 0) {
    const finished = typeStack.pop()!;
    finished.symbol.endLine = lastLine;
  }

  return roots;
}
