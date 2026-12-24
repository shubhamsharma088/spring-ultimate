import type * as vscode from 'vscode';
import { parseConcurrencyFacts } from './concurrencyParser';
import { parseSpringMagicFacts } from './springMagicParser';
import { parseWebPipelineFacts } from './webPipelineParser';
import { parseOutboundClientFacts } from './outboundClientParser';
import { parseMessagingFacts } from './messagingParser';
import { parseBatchFacts } from './batchParser';
import { parseGraphQlCodeFacts } from './graphqlParser';
import { parseGrpcCodeFacts } from './grpcParser';
import { parseSpringAiFacts } from './springAiParser';
import { parseSpringTestFile } from './testParser';
import { DEFAULT_FEATURE_FLAGS, FeatureFlagConfig, shouldRunParser } from '../config/featureFlags';
import {
  AopSelfCall,
  AsyncTriggerKind,
  BeanStereotype,
  EndpointParam,
  HttpMethod,
  JavaTypeField,
  JavaTypeSchema,
  ParsedJavaFile,
  SpringAsyncTrigger,
  SpringBeanDef,
  SpringBeanInjection,
  SpringBootAppDef,
  SpringEndpoint,
  SpringPropertyUsage,
} from './javaParser';

const MAPPING_ANNS: Record<string, HttpMethod | 'REQUEST'> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
  RequestMapping: 'REQUEST',
};

const STEREOTYPES: BeanStereotype[] = [
  'RestController',
  'Controller',
  'Service',
  'Component',
  'Repository',
  'Configuration',
];

const SPRING_DATA_BASES = new Set([
  'JpaRepository',
  'CrudRepository',
  'ListCrudRepository',
  'PagingAndSortingRepository',
  'ReactiveCrudRepository',
  'R2dbcRepository',
  'MongoRepository',
  'ReactiveMongoRepository',
  'ElasticsearchRepository',
  'CassandraRepository',
  'Neo4jRepository',
  'Repository',
]);

const ASYNC_ANNS: Record<string, AsyncTriggerKind> = {
  Scheduled: 'scheduled',
  EventListener: 'event',
  TransactionalEventListener: 'event',
  KafkaListener: 'kafka',
  RabbitListener: 'rabbit',
  JmsListener: 'jms',
  SqsListener: 'sqs',
};

const WRAPPERS = new Set(['List', 'MutableList', 'Set', 'Collection', 'Optional', 'ObjectProvider', 'Provider']);

const KT_AOP_ANNOTATIONS = new Set([
  'Transactional',
  'Async',
  'Cacheable',
  'CacheEvict',
  'CachePut',
  'Retry',
  'CircuitBreaker',
  'Bulkhead',
  'RateLimiter',
  'TimeLimiter',
  'Retryable',
]);

function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function joinPaths(base: string, sub: string): string {
  const b = base.trim().replace(/\/+$/, '');
  const s = sub.trim().replace(/^\/+/, '');
  if (!b && !s) return '/';
  if (!b) return '/' + s;
  if (!s) return b.startsWith('/') ? b : '/' + b;
  return `${b.startsWith('/') ? b : '/' + b}/${s}`;
}

function extractArg(args: string, keys: string[]): string | undefined {
  if (!args) return undefined;
  for (const k of keys) {
    const m = args.match(new RegExp(`\\b${k}\\s*=\\s*(?:\\[\\s*)?"([^"]*)"`));
    if (m) return m[1];
  }
  const pos = args.trim().match(/^(?:\[\s*)?"([^"]*)"/);
  return pos ? pos[1] : undefined;
}

function unwrapKotlinType(raw: string): string {
  let clean = raw.replace(/@\w+(?:\([^)]*\))?/g, '').replace(/\?$/, '').trim();
  const gen = clean.match(/^([\w.]+)\s*<(.+)>$/);
  if (gen) {
    const outer = gen[1].split('.').pop() || gen[1];
    if (WRAPPERS.has(outer)) {
      return unwrapKotlinType(gen[2].trim());
    }
    if (outer === 'Map') {
      const parts = gen[2].split(',');
      if (parts.length === 2) return unwrapKotlinType(parts[1].trim());
    }
    clean = outer;
  }
  return (clean.split('.').pop() || clean).replace(/\?$/, '').trim();
}

function collectParen(lines: string[], startLine: number, openCol: number): { text: string; endLine: number } {
  let depth = 0;
  let inStr = false;
  let out = '';
  for (let l = startLine; l < Math.min(lines.length, startLine + 25); l++) {
    const line = lines[l];
    for (let c = l === startLine ? openCol : 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '"' && line[c - 1] !== '\\') inStr = !inStr;
      else if (!inStr) {
        if (ch === '(') {
          depth++;
          if (depth === 1) continue;
        } else if (ch === ')') {
          depth--;
          if (depth === 0) return { text: out, endLine: l };
        }
      }
      if (depth >= 1) out += ch;
    }
    if (depth >= 1) out += ' ';
  }
  return { text: out, endLine: startLine };
}

function splitCommas(input: string): string[] {
  const out: string[] = [];
  let p = 0, a = 0, b = 0, inStr = false, start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && input[i - 1] !== '\\') inStr = !inStr;
    else if (!inStr) {
      if (ch === '(') p++;
      else if (ch === ')') p--;
      else if (ch === '<') a++;
      else if (ch === '>') a--;
      else if (ch === '[') b++;
      else if (ch === ']') b--;
      else if (ch === ',' && p === 0 && a === 0 && b === 0) {
        out.push(input.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = input.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function findTokenLoc(lines: string[], startLine: number, endLine: number, token: string) {
  const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`\\b${esc}\\b`);
  for (let l = startLine; l <= Math.min(endLine, lines.length - 1); l++) {
    const m = rx.exec(lines[l]);
    if (m) return { line: l, startCol: m.index, endCol: m.index + token.length };
  }
  return { line: startLine, startCol: 0, endCol: token.length };
}

function cleanKdoc(raw: string): string | undefined {
  const cleaned = raw
    .replace(/^\/\*\*?/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\*\s?/, '').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned || undefined;
}

export function parseKotlinFile(
  uri: vscode.Uri,
  content: string,
  featureFlags: FeatureFlagConfig = DEFAULT_FEATURE_FLAGS
): ParsedJavaFile {
  const lines = content.split(/\r?\n/);
  const endpoints: SpringEndpoint[] = [];
  const asyncTriggers: SpringAsyncTrigger[] = [];
  const beans: SpringBeanDef[] = [];
  const injections: SpringBeanInjection[] = [];
  const propertyUsages: SpringPropertyUsage[] = [];
  const schemas: JavaTypeSchema[] = [];
  const springBootApps: SpringBootAppDef[] = [];
  const aopSelfCalls: AopSelfCall[] = [];
  const ktAopMethods = new Map<string, { annotation: string; line: number; enclosingClass: string }>();
  const ktMethodBodies: Array<{ name: string; enclosingClass: string; startLine: number; endLine: number }> = [];
  let activeKtMethod: { name: string; enclosingClass: string; startLine: number; depth: number } | undefined;
  let ktBraceDepth = 0;

  const pkgMatch = content.match(/^\s*package\s+([\w.]+)/m);
  const packageName = pkgMatch ? pkgMatch[1] : '';

  let currentClass = '';
  let currentBasePath = '';
  let isSpringClass = false;
  let pendingAnns: Array<{ name: string; args: string; line: number }> = [];
  let inBlockComment = false;
  let docBuf: string[] = [];
  let pendingDoc: string | undefined;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (inBlockComment) {
      docBuf.push(raw);
      if (trimmed.includes('*/')) {
        inBlockComment = false;
        const full = docBuf.join('\n');
        if (full.trimStart().startsWith('/**')) pendingDoc = cleanKdoc(full);
        docBuf = [];
      }
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (trimmed.includes('*/')) {
        if (trimmed.startsWith('/**')) pendingDoc = cleanKdoc(trimmed);
      } else {
        inBlockComment = true;
        docBuf = [raw];
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith('//')) continue;

    // 1. @Value("\${foo.bar:default}") or @Value("${foo.bar}")
    const valRx = /@Value\s*\(\s*"([^"]+)"\s*\)/g;
    let vm: RegExpExecArray | null;
    while ((vm = valRx.exec(raw)) !== null) {
      const expr = vm[1];
      const exprOff = vm.index + vm[0].indexOf(expr);
      const phRx = /\\?\$\{([A-Za-z0-9_.\-\[\]]+)(?::([^}]*))?\}/g;
      let ph: RegExpExecArray | null;
      while ((ph = phRx.exec(expr)) !== null) {
        const key = ph[1];
        const keyStart = exprOff + ph.index + ph[0].indexOf('{') + 1;
        propertyUsages.push({
          kind: 'value',
          key,
          defaultValue: ph[2],
          enclosingClass: currentClass || 'KotlinClass',
          uri,
          line: i,
          startCol: keyStart,
          endCol: keyStart + key.length,
        });
      }
    }

    // 2. @ConfigurationProperties(prefix = "...")
    const cfgM = raw.match(/@ConfigurationProperties\s*\(([^)]*)\)/);
    if (cfgM) {
      const prefix = extractArg(cfgM[1], ['prefix', 'value']);
      if (prefix) {
        const idx = raw.indexOf(`"${prefix}"`);
        propertyUsages.push({
          kind: 'configProperties',
          key: prefix,
          enclosingClass: currentClass || 'PendingClass',
          uri,
          line: i,
          startCol: idx >= 0 ? idx + 1 : 0,
          endCol: idx >= 0 ? idx + 1 + prefix.length : prefix.length,
        });
      }
    }

    // 3. Collect annotations
    if (trimmed.startsWith('@')) {
      const am = trimmed.match(/^@(\w+)(?:\s*\((.*)\))?/);
      if (am) {
        let args = am[2] ?? '';
        if (trimmed.includes('(') && !trimmed.includes(')')) {
          args = collectParen(lines, i, raw.indexOf('(')).text;
        }
        pendingAnns.push({ name: am[1], args, line: i });
      }
      if (!/\b(class|interface|object|fun|val|var)\b/.test(trimmed.replace(/@\w+(?:\([^)]*\))?/g, ''))) {
        continue;
      }
    }

    // 4. Class / Data class / Interface declaration
    const clsM = raw.match(
      /\b(?:public|internal|private|open|abstract|sealed)?\s*(data\s+)?(class|interface|enum\s+class)\s+(\w+)/
    );
    if (clsM) {
      const isData = Boolean(clsM[1]);
      const kindWord = clsM[2];
      const typeName = clsM[3];
      const fqn = packageName ? `${packageName}.${typeName}` : typeName;
      const col = raw.indexOf(typeName);

      for (const u of propertyUsages) {
        if (u.enclosingClass === 'PendingClass' && i - u.line <= 5) u.enclosingClass = typeName;
      }

      // Extract supertypes after `:` (outside constructor parens)
      const openParenIdx = raw.indexOf('(', col);
      let ctorText = '';
      let ctorEndLine = i;
      if (openParenIdx >= 0) {
        const p = collectParen(lines, i, openParenIdx);
        ctorText = p.text;
        ctorEndLine = p.endLine;
      }

      const superTypes: string[] = [];
      const headerRest = lines.slice(ctorEndLine, Math.min(lines.length, ctorEndLine + 3)).join(' ');
      const afterParen = ctorEndLine === i && openParenIdx >= 0
        ? headerRest.slice(headerRest.indexOf(')') + 1)
        : headerRest;
      const colonM = afterParen.match(/:\s*([^{]+)/);
      if (colonM) {
        for (const st of splitCommas(colonM[1])) {
          const clean = st.replace(/\(.*$/, '').trim();
          const simple = clean.split('<')[0].split('.').pop()?.trim();
          if (simple) superTypes.push(simple);
        }
      }

      const hasBootApp = pendingAnns.some((a) => a.name === 'SpringBootApplication');
      if (hasBootApp) {
        springBootApps.push({ className: typeName, fqn, uri, line: i });
      }

      const stereoAnn = pendingAnns.find((a) => (STEREOTYPES as string[]).includes(a.name));
      const hasAdviceOrClient = pendingAnns.some(
        (a) =>
          a.name === 'RestControllerAdvice' ||
          a.name === 'ControllerAdvice' ||
          a.name === 'FeignClient' ||
          a.name === 'HttpExchange' ||
          a.name === 'GrpcService'
      );
      const reqMapAnn = pendingAnns.find((a) => a.name === 'RequestMapping');
      const cfgAnn = pendingAnns.find((a) => a.name === 'ConfigurationProperties');
      const cfgPrefix = cfgAnn ? extractArg(cfgAnn.args, ['prefix', 'value']) : undefined;
      const isDataRepo = kindWord === 'interface' && superTypes.some((s) => SPRING_DATA_BASES.has(s));

      currentClass = typeName;
      isSpringClass = Boolean(stereoAnn || hasBootApp || isDataRepo || hasAdviceOrClient);
      currentBasePath = reqMapAnn ? extractArg(reqMapAnn.args, ['value', 'path']) ?? '' : '';

      if (stereoAnn || isDataRepo || hasAdviceOrClient) {
        const stereotype: BeanStereotype = stereoAnn
          ? (stereoAnn.name as BeanStereotype)
          : isDataRepo
            ? 'Repository'
            : 'Component';
        beans.push({
          beanName: (stereoAnn ? extractArg(stereoAnn.args, ['value']) : undefined) || lowerFirst(typeName),
          typeName,
          packageName,
          fqn,
          stereotype,
          isPrimary: pendingAnns.some((a) => a.name === 'Primary'),
          docComment: pendingDoc,
          superTypes,
          uri,
          line: i,
          col: Math.max(0, col),
        });
      }
      pendingDoc = undefined;

      // Primary constructor parameters -> Bean injections (if Spring class) & DTO fields (if data class)
      if (ctorText) {
        const fields: JavaTypeField[] = [];
        for (const rawParam of splitCommas(ctorText)) {
          const qm = rawParam.match(/@Qualifier\s*\(([^)]*)\)/);
          const qual = qm ? extractArg(qm[1], ['value']) : undefined;
          const stripped = rawParam.replace(/@\w+(?:\([^)]*\))?/g, '').replace(/\b(private|protected|public|internal|override|val|var)\b/g, '').trim();
          const pm = stripped.match(/^(\w+)\s*:\s*([^=]+?)(?:\s*=\s*(.+))?$/);
          if (!pm) continue;
          const pName = pm[1];
          const pType = pm[2].trim();
          const pDef = pm[3]?.trim();

          fields.push({ name: pName, javaType: pType, defaultLiteral: pDef });

          if (isSpringClass) {
            const targetType = unwrapKotlinType(pType);
            const loc = findTokenLoc(lines, i, ctorEndLine, targetType);
            injections.push({
              fieldOrParamName: pName,
              targetType,
              qualifier: qual,
              enclosingClass: typeName,
              injectionKind: 'constructorParam',
              isAutowiredField: false,
              uri,
              line: loc.line,
              startCol: loc.startCol,
              endCol: loc.endCol,
            });
          }
        }
        if (isData || cfgPrefix) {
          schemas.push({
            typeName,
            fqn,
            kind: 'record',
            fields,
            configPropertiesPrefix: cfgPrefix,
            uri,
            line: i,
          });
        }
      }

      pendingAnns = [];
      continue;
    }

    // 5. @Bean fun foo(...): ReturnType
    const beanAnn = pendingAnns.find((a) => a.name === 'Bean');
    if (beanAnn && /\bfun\s+(\w+)\s*\(/.test(raw)) {
      const fm = raw.match(/\bfun\s+(\w+)\s*\(/);
      if (fm) {
        const methodName = fm[1];
        const openCol = raw.indexOf('(', raw.indexOf(methodName));
        const paren = collectParen(lines, i, openCol);
        const after = lines.slice(paren.endLine, Math.min(lines.length, paren.endLine + 2)).join(' ');
        const retM = after.match(/\)\s*:\s*([\w.<>?]+)/);
        const returnType = retM ? unwrapKotlinType(retM[1]) : methodName;
        beans.push({
          beanName: extractArg(beanAnn.args, ['value', 'name']) || methodName,
          typeName: returnType,
          packageName,
          fqn: packageName ? `${packageName}.${returnType}` : returnType,
          stereotype: 'Bean',
          isPrimary: pendingAnns.some((a) => a.name === 'Primary'),
          docComment: pendingDoc,
          superTypes: [],
          uri,
          line: i,
          col: Math.max(0, raw.indexOf(methodName)),
        });
        pendingDoc = undefined;
        for (const rawParam of splitCommas(paren.text)) {
          const stripped = rawParam.replace(/@\w+(?:\([^)]*\))?/g, '').trim();
          const pm = stripped.match(/^(\w+)\s*:\s*([^=]+)/);
          if (!pm) continue;
          const targetType = unwrapKotlinType(pm[2]);
          const loc = findTokenLoc(lines, i, paren.endLine, targetType);
          injections.push({
            fieldOrParamName: pm[1],
            targetType,
            enclosingClass: currentClass || methodName,
            injectionKind: 'beanMethodParam',
            isAutowiredField: false,
            uri,
            line: loc.line,
            startCol: loc.startCol,
            endCol: loc.endCol,
          });
        }
        pendingAnns = [];
        continue;
      }
    }

    // 6. Endpoint `fun` declarations
    const mapAnn = pendingAnns.find((a) => a.name in MAPPING_ANNS);
    if (mapAnn && /\bfun\s+(\w+)\s*\(/.test(raw)) {
      const fm = raw.match(/\bfun\s+(\w+)\s*\(/);
      if (fm) {
        const methodName = fm[1];
        const openCol = raw.indexOf('(', raw.indexOf(methodName));
        const paren = collectParen(lines, i, openCol);
        const params: EndpointParam[] = [];
        let requestBodyType: string | undefined;

        for (const rawParam of splitCommas(paren.text)) {
          const stripped = rawParam.replace(/@\w+(?:\([^)]*\))?/g, '').trim();
          const pm = stripped.match(/^(\w+)\s*:\s*([^=]+?)(?:\s*=\s*(.+))?$/);
          if (!pm) continue;
          const pName = pm[1];
          const pType = unwrapKotlinType(pm[2]);
          const pDef = pm[3]?.replace(/^"|"$/g, '').trim();

          if (/@PathVariable\b/.test(rawParam)) {
            const explicit = extractArg(rawParam.match(/@PathVariable\s*\(([^)]*)\)/)?.[1] ?? '', ['value', 'name']);
            params.push({ kind: 'path', name: explicit || pName, javaType: pType, required: true });
          } else if (/@RequestParam\b/.test(rawParam)) {
            const args = rawParam.match(/@RequestParam\s*\(([^)]*)\)/)?.[1] ?? '';
            const explicit = extractArg(args, ['value', 'name']);
            const defVal = extractArg(args, ['defaultValue']) ?? pDef;
            params.push({ kind: 'query', name: explicit || pName, javaType: pType, required: !/required\s*=\s*false/.test(args) && defVal === undefined, defaultValue: defVal });
          } else if (/@RequestHeader\b/.test(rawParam)) {
            const args = rawParam.match(/@RequestHeader\s*\(([^)]*)\)/)?.[1] ?? '';
            const explicit = extractArg(args, ['value', 'name']);
            params.push({ kind: 'header', name: explicit || pName, javaType: pType, required: !/required\s*=\s*false/.test(args) });
          } else if (/@RequestBody\b/.test(rawParam)) {
            requestBodyType = pType;
            params.push({ kind: 'body', name: pName, javaType: pType, required: true });
          }
        }

        const kind = MAPPING_ANNS[mapAnn.name];
        const methods: HttpMethod[] =
          kind === 'REQUEST'
            ? ([...mapAnn.args.matchAll(/RequestMethod\.(GET|POST|PUT|DELETE|PATCH)/g)].map((m) => m[1] as HttpMethod)[0]
                ? [...mapAnn.args.matchAll(/RequestMethod\.(GET|POST|PUT|DELETE|PATCH)/g)].map((m) => m[1] as HttpMethod)
                : ['GET'])
            : [kind];
        const subPath = extractArg(mapAnn.args, ['value', 'path']) ?? '';
        const apiVersion = extractArg(mapAnn.args, ['version']);
        const fullPath = joinPaths(currentBasePath, subPath);
        const sigLookahead = lines.slice(i, Math.min(lines.length, i + 3)).join(' ');
        const isReactiveFun =
          /\bsuspend\s+fun\b/.test(raw) ||
          /\b(?:Mono|Flux|Flow|Publisher|ServerResponse)\s*(?:<|\b)/.test(sigLookahead);

        for (const hm of methods) {
          endpoints.push({
            id: `${hm}:${fullPath}:${uri.fsPath}:${i}`,
            httpMethod: hm,
            path: fullPath,
            controllerClass: currentClass || 'Controller',
            methodName,
            uri,
            line: mapAnn.line,
            methodLine: i,
            params,
            requestBodyType,
            apiVersion,
            isReactive: isReactiveFun || undefined,
          });
        }
        pendingAnns = pendingAnns.filter((a) => !(a.name in MAPPING_ANNS));
      }
    }

    // 6b. Track Kotlin fun declarations for AOP self-invocation analysis
    const anyKtFunM = raw.match(/\b(?:suspend\s+)?fun\s+(\w+)\s*\(/);
    if (anyKtFunM && currentClass) {
      const mName = anyKtFunM[1];
      const aopAnn = pendingAnns.find((a) => KT_AOP_ANNOTATIONS.has(a.name));
      if (aopAnn && isSpringClass) {
        ktAopMethods.set(mName, { annotation: aopAnn.name, line: i, enclosingClass: currentClass });
      }
      activeKtMethod = { name: mName, enclosingClass: currentClass, startLine: i, depth: ktBraceDepth };
    }

    // 7. Async triggers (@Scheduled, @EventListener, @KafkaListener, @RabbitListener, etc.)
    const asyncAnn = pendingAnns.find((a) => a.name in ASYNC_ANNS);
    if (asyncAnn && /\bfun\s+(\w+)\s*\(/.test(raw)) {
      const fm = raw.match(/\bfun\s+(\w+)\s*\(/);
      if (fm) {
        const detail =
          extractArg(asyncAnn.args, ['topics', 'queues', 'destination', 'value', 'cron']) ??
          asyncAnn.args.match(/\b(fixedRate|fixedDelay)\s*=\s*([0-9_]+)/)?.[0] ??
          asyncAnn.name;
        asyncTriggers.push({
          kind: ASYNC_ANNS[asyncAnn.name],
          annotation: asyncAnn.name,
          detail,
          enclosingClass: currentClass || 'Bean',
          methodName: fm[1],
          uri,
          line: asyncAnn.line,
        });
        pendingAnns = pendingAnns.filter((a) => !(a.name in ASYNC_ANNS));
      }
    }

    // 8. Kotlin WebFlux router/coRouter DSL: GET("/api/...")
    const dslRx = /\b(GET|POST|PUT|DELETE|PATCH)\s*\(\s*"([^"]+)"/g;
    let dm: RegExpExecArray | null;
    while ((dm = dslRx.exec(raw)) !== null) {
      const hm = dm[1] as HttpMethod;
      const routePath = joinPaths('', dm[2]);
      endpoints.push({
        id: `${hm}:${routePath}:${uri.fsPath}:${i}`,
        httpMethod: hm,
        path: routePath,
        controllerClass: currentClass || 'Router',
        methodName: 'router',
        uri,
        line: i,
        methodLine: i,
        params: [...routePath.matchAll(/\{([^}:]+)\}/g)].map((p) => ({
          kind: 'path' as const,
          name: p[1],
          javaType: 'String',
          required: true,
        })),
        isReactive: true,
      });
    }

    // 9. @Autowired lateinit var field injections
    const autoAnn = pendingAnns.find((a) => a.name === 'Autowired' || a.name === 'Inject');
    if (autoAnn && /\b(?:lateinit\s+)?var\s+(\w+)\s*:\s*([\w.<>?]+)/.test(raw)) {
      const fm = raw.match(/\b(?:lateinit\s+)?var\s+(\w+)\s*:\s*([\w.<>?]+)/);
      if (fm) {
        const targetType = unwrapKotlinType(fm[2]);
        const col = raw.indexOf(targetType);
        injections.push({
          fieldOrParamName: fm[1],
          targetType,
          enclosingClass: currentClass,
          injectionKind: 'field',
          isAutowiredField: true,
          autowiredLine: autoAnn.line,
          uri,
          line: i,
          startCol: Math.max(0, col),
          endCol: Math.max(0, col) + targetType.length,
        });
        pendingAnns = [];
      }
    }

    if (!trimmed.startsWith('@') && (trimmed.endsWith('{') || trimmed.endsWith('}'))) {
      pendingAnns = [];
    }

    const prevKtDepth = ktBraceDepth;
    for (const ch of raw) {
      if (ch === '{') ktBraceDepth++;
      else if (ch === '}') ktBraceDepth = Math.max(0, ktBraceDepth - 1);
    }
    if (activeKtMethod && prevKtDepth >= activeKtMethod.depth && ktBraceDepth <= activeKtMethod.depth && i > activeKtMethod.startLine) {
      ktMethodBodies.push({
        name: activeKtMethod.name,
        enclosingClass: activeKtMethod.enclosingClass,
        startLine: activeKtMethod.startLine,
        endLine: i,
      });
      activeKtMethod = undefined;
    }
  }

  if (ktAopMethods.size > 0) {
    for (const mb of ktMethodBodies) {
      for (let l = mb.startLine + 1; l <= mb.endLine; l++) {
        const lineText = lines[l].replace(/\/\/.*$/, '');
        for (const [callee, meta] of ktAopMethods.entries()) {
          if (callee === mb.name || meta.enclosingClass !== mb.enclosingClass) continue;
          const callRx = new RegExp(`(?:\\bthis\\.|(?<![.\\w]))(${callee})\\s*\\(`, 'g');
          let cm: RegExpExecArray | null;
          while ((cm = callRx.exec(lineText)) !== null) {
            const col = cm.index + cm[0].indexOf(callee);
            aopSelfCalls.push({
              callerMethod: mb.name,
              calleeMethod: callee,
              aopAnnotation: meta.annotation,
              enclosingClass: mb.enclosingClass,
              uri,
              line: l,
              startCol: col,
              endCol: col + callee.length,
              targetLine: meta.line,
            });
          }
        }
      }
    }
  }

  const imports = [...content.matchAll(/^\s*import\s+([\w.*]+)/gm)].map((m) => m[1]);

  const runWebPipe = shouldRunParser(featureFlags, 'webPipeline') || shouldRunParser(featureFlags, 'webFlux');

  return {
    uri,
    packageName,
    imports,
    endpoints,
    asyncTriggers,
    beans,
    injections,
    propertyUsages,
    schemas,
    springBootApps,
    aopSelfCalls,
    lombokEntityWarnings: [],
    concurrency: parseConcurrencyFacts(uri, content),
    magic: parseSpringMagicFacts(uri, content),
    webPipeline: runWebPipe
      ? parseWebPipelineFacts(uri, content)
      : { isReactiveFile: false, exceptionHandlers: [], middlewares: [], webSockets: [], reactiveBlockingCalls: [] },
    outbound: shouldRunParser(featureFlags, 'outboundClients')
      ? parseOutboundClientFacts(uri, content)
      : { clients: [], httpServiceGroups: [], gatewayRoutes: [], refreshScopeBeans: [], noTimeoutWarnings: [] },
    messaging: shouldRunParser(featureFlags, 'messaging')
      ? parseMessagingFacts(uri, content)
      : { producers: [], consumers: [], txEventPhaseWarnings: [], hasKafkaErrorHandler: false },
    batch: shouldRunParser(featureFlags, 'batch') ? parseBatchFacts(uri, content) : { jobs: [], steps: [], components: [] },
    graphql: shouldRunParser(featureFlags, 'graphql') ? parseGraphQlCodeFacts(uri, content) : { operations: [] },
    grpc: shouldRunParser(featureFlags, 'grpc') ? parseGrpcCodeFacts(uri, content) : { services: [] },
    springAi: shouldRunParser(featureFlags, 'springAi')
      ? parseSpringAiFacts(uri, content)
      : { components: [], blockingWarnings: [], inlineModels: [] },
    testSuite: shouldRunParser(featureFlags, 'testIntelligence') ? parseSpringTestFile(uri, content) : undefined,
  };
}
