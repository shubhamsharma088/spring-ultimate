import type * as vscode from 'vscode';
import { FileConcurrencyFacts, parseConcurrencyFacts } from './concurrencyParser';
import { FileSpringMagicFacts, parseSpringMagicFacts } from './springMagicParser';
import { FileWebPipelineFacts, parseWebPipelineFacts } from './webPipelineParser';
import { FileOutboundFacts, parseOutboundClientFacts } from './outboundClientParser';
import { FileMessagingFacts, parseMessagingFacts } from './messagingParser';
import { FileBatchFacts, parseBatchFacts } from './batchParser';
import { FileGraphQlFacts, parseGraphQlCodeFacts } from './graphqlParser';
import { FileGrpcCodeFacts, parseGrpcCodeFacts } from './grpcParser';
import { FileSpringAiFacts, parseSpringAiFacts } from './springAiParser';
import { parseSpringTestFile, SpringTestSuiteDef } from './testParser';
import { DEFAULT_FEATURE_FLAGS, FeatureFlagConfig, shouldRunParser } from '../config/featureFlags';

const EMPTY_WEB_PIPELINE: FileWebPipelineFacts = {
  isReactiveFile: false,
  exceptionHandlers: [],
  middlewares: [],
  webSockets: [],
  reactiveBlockingCalls: [],
};
const EMPTY_OUTBOUND: FileOutboundFacts = {
  clients: [],
  httpServiceGroups: [],
  gatewayRoutes: [],
  refreshScopeBeans: [],
  noTimeoutWarnings: [],
};
const EMPTY_MESSAGING: FileMessagingFacts = {
  producers: [],
  consumers: [],
  txEventPhaseWarnings: [],
  hasKafkaErrorHandler: false,
};
const EMPTY_BATCH: FileBatchFacts = { jobs: [], steps: [], components: [] };
const EMPTY_GRAPHQL: FileGraphQlFacts = { operations: [] };
const EMPTY_GRPC: FileGrpcCodeFacts = { services: [] };
const EMPTY_SPRING_AI: FileSpringAiFacts = { components: [], blockingWarnings: [], inlineModels: [] };

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'OPTIONS' | 'HEAD';

export interface EndpointParam {
  kind: 'path' | 'query' | 'body' | 'header';
  name: string;
  javaType: string;
  required: boolean;
  defaultValue?: string;
}

export interface SpringEndpoint {
  id: string;
  httpMethod: HttpMethod;
  path: string;
  controllerClass: string;
  methodName: string;
  uri: vscode.Uri;
  line: number;
  methodLine: number;
  params: EndpointParam[];
  requestBodyType?: string;
  produces?: string;
  apiVersion?: string;
  isReactive?: boolean;
}

export type BeanStereotype =
  | 'RestController'
  | 'Controller'
  | 'Service'
  | 'Component'
  | 'Repository'
  | 'Configuration'
  | 'Bean';

export interface SpringBeanDef {
  beanName: string;
  typeName: string;
  packageName: string;
  fqn: string;
  stereotype: BeanStereotype;
  isPrimary?: boolean;
  docComment?: string;
  superTypes: string[];
  qualifiers?: string[];
  uri: vscode.Uri;
  line: number;
  col: number;
}

export interface SpringBeanInjection {
  fieldOrParamName: string;
  targetType: string;
  qualifier?: string;
  enclosingClass: string;
  injectionKind: 'field' | 'constructorParam' | 'beanMethodParam' | 'lombokConstructor';
  isAutowiredField: boolean;
  autowiredLine?: number;
  uri: vscode.Uri;
  line: number;
  startCol: number;
  endCol: number;
}

export interface SpringPropertyUsage {
  kind: 'value' | 'configProperties' | 'envGetProperty';
  key: string;
  defaultValue?: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
  startCol: number;
  endCol: number;
}

export interface JavaTypeField {
  name: string;
  javaType: string;
  defaultLiteral?: string;
}

export interface JavaTypeSchema {
  typeName: string;
  fqn: string;
  kind: 'record' | 'class' | 'enum';
  fields: JavaTypeField[];
  enumConstants?: string[];
  configPropertiesPrefix?: string;
  uri: vscode.Uri;
  line: number;
}

export type AsyncTriggerKind = 'scheduled' | 'event' | 'kafka' | 'rabbit' | 'jms' | 'sqs';

export interface SpringAsyncTrigger {
  kind: AsyncTriggerKind;
  annotation: string;
  detail: string;
  enclosingClass: string;
  methodName: string;
  uri: vscode.Uri;
  line: number;
}

export interface SpringBootAppDef {
  className: string;
  fqn: string;
  moduleDir?: string;
  moduleName?: string;
  uri: vscode.Uri;
  line: number;
}

export interface AopSelfCall {
  callerMethod: string;
  calleeMethod: string;
  aopAnnotation: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
  startCol: number;
  endCol: number;
  targetLine: number;
}

export interface LombokEntityWarning {
  className: string;
  annotation: string;
  uri: vscode.Uri;
  line: number;
}

export interface ParsedJavaFile {
  uri: vscode.Uri;
  packageName: string;
  imports: string[];
  endpoints: SpringEndpoint[];
  asyncTriggers: SpringAsyncTrigger[];
  beans: SpringBeanDef[];
  injections: SpringBeanInjection[];
  propertyUsages: SpringPropertyUsage[];
  schemas: JavaTypeSchema[];
  springBootApps: SpringBootAppDef[];
  aopSelfCalls: AopSelfCall[];
  lombokEntityWarnings: LombokEntityWarning[];
  concurrency: FileConcurrencyFacts;
  magic: FileSpringMagicFacts;
  webPipeline: FileWebPipelineFacts;
  outbound: FileOutboundFacts;
  messaging: FileMessagingFacts;
  batch: FileBatchFacts;
  graphql: FileGraphQlFacts;
  grpc: FileGrpcCodeFacts;
  springAi: FileSpringAiFacts;
  testSuite?: SpringTestSuiteDef;
}

const MAPPING_ANNOTATIONS: Record<string, HttpMethod | 'REQUEST'> = {
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
  RequestMapping: 'REQUEST',
};

const STEREOTYPE_NAMES: BeanStereotype[] = [
  'RestController',
  'Controller',
  'Service',
  'Component',
  'Repository',
  'Configuration',
];

const SPRING_DATA_REPO_BASES = new Set([
  'JpaRepository',
  'CrudRepository',
  'ListCrudRepository',
  'PagingAndSortingRepository',
  'ListPagingAndSortingRepository',
  'ReactiveCrudRepository',
  'ReactiveSortingRepository',
  'R2dbcRepository',
  'MongoRepository',
  'ReactiveMongoRepository',
  'ElasticsearchRepository',
  'CassandraRepository',
  'Neo4jRepository',
  'Repository',
]);

const ASYNC_TRIGGER_ANNOTATIONS: Record<string, AsyncTriggerKind> = {
  Scheduled: 'scheduled',
  EventListener: 'event',
  TransactionalEventListener: 'event',
  KafkaListener: 'kafka',
  RabbitListener: 'rabbit',
  JmsListener: 'jms',
  SqsListener: 'sqs',
};

const AOP_PROXY_ANNOTATIONS = new Set([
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

function lowerFirst(name: string): string {
  return name.length > 0 ? name[0].toLowerCase() + name.slice(1) : name;
}

function joinPaths(basePath: string, subPath: string): string {
  const cleanBase = basePath.trim().replace(/\/+$/, '');
  const cleanSub = subPath.trim().replace(/^\/+/, '');
  if (!cleanBase && !cleanSub) {
    return '/';
  }
  if (!cleanBase) {
    return '/' + cleanSub;
  }
  if (!cleanSub) {
    return cleanBase.startsWith('/') ? cleanBase : '/' + cleanBase;
  }
  const normalizedBase = cleanBase.startsWith('/') ? cleanBase : '/' + cleanBase;
  return `${normalizedBase}/${cleanSub}`;
}

function extractAnnotationStringArg(argsText: string, namedKeys: string[]): string | undefined {
  if (!argsText) {
    return undefined;
  }
  for (const key of namedKeys) {
    const namedRegex = new RegExp(`\\b${key}\\s*=\\s*(?:\\{\\s*)?"([^"]*)"`);
    const match = argsText.match(namedRegex);
    if (match) {
      return match[1];
    }
  }
  const positional = argsText.trim().match(/^(?:\{\s*)?"([^"]*)"/);
  return positional ? positional[1] : undefined;
}

function extractRequestMethods(argsText: string): HttpMethod[] {
  const matches = [...argsText.matchAll(/RequestMethod\.(GET|POST|PUT|DELETE|PATCH|OPTIONS|HEAD)/g)];
  if (matches.length > 0) {
    return matches.map((m) => m[1] as HttpMethod);
  }
  return ['GET'];
}

const WRAPPER_BEAN_TYPES = new Set([
  'List',
  'Set',
  'Collection',
  'Optional',
  'ObjectProvider',
  'Provider',
]);

function extractBeanTargetType(rawType: string): string {
  const cleaned = rawType
    .replace(/@\w+(?:\([^)]*\))?/g, '')
    .replace(/\bfinal\b/g, '')
    .trim();
  const genericMatch = cleaned.match(/^([\w.]+)\s*<(.+)>$/);
  if (genericMatch) {
    const outer = extractSimpleType(genericMatch[1]);
    const inner = genericMatch[2].trim();
    if (WRAPPER_BEAN_TYPES.has(outer)) {
      return extractSimpleType(inner);
    }
    if (outer === 'Map') {
      const args = splitTopLevelCommas(inner);
      if (args.length === 2) {
        return extractSimpleType(args[1]);
      }
    }
  }
  return extractSimpleType(cleaned);
}

function extractSimpleType(rawType: string): string {
  let cleaned = rawType
    .replace(/@\w+(?:\([^)]*\))?/g, '')
    .replace(/\bfinal\b/g, '')
    .trim();
  const genericIdx = cleaned.indexOf('<');
  if (genericIdx > 0) {
    cleaned = cleaned.slice(0, genericIdx).trim();
  }
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx >= 0) {
    cleaned = cleaned.slice(dotIdx + 1);
  }
  return cleaned.replace(/\[\]$/, '').trim();
}

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthAngle = 0;
  let depthBrace = 0;
  let inString = false;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && input[i - 1] !== '\\') {
      inString = !inString;
    } else if (!inString) {
      if (ch === '(') depthParen++;
      else if (ch === ')') depthParen--;
      else if (ch === '<') depthAngle++;
      else if (ch === '>') depthAngle--;
      else if (ch === '{') depthBrace++;
      else if (ch === '}') depthBrace--;
      else if (ch === ',' && depthParen === 0 && depthAngle === 0 && depthBrace === 0) {
        parts.push(input.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = input.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

function parseMethodParams(paramBlock: string): { params: EndpointParam[]; requestBodyType?: string } {
  const params: EndpointParam[] = [];
  let requestBodyType: string | undefined;

  for (const rawParam of splitTopLevelCommas(paramBlock)) {
    if (!rawParam) continue;

    const stripped = rawParam
      .replace(/@\w+(?:\s*\((?:[^()"']|"[^"]*"|'[^']*')*\))?/g, '')
      .replace(/\bfinal\b/g, '')
      .trim();
    const tokens = stripped.split(/\s+/);
    if (tokens.length < 2) continue;
    const paramName = tokens[tokens.length - 1];
    const paramType = tokens.slice(0, -1).join(' ');

    const pvMatch = rawParam.match(/@PathVariable(?:\s*\(([^)]*)\))?/);
    if (pvMatch) {
      const explicitName = extractAnnotationStringArg(pvMatch[1] ?? '', ['value', 'name']);
      params.push({
        kind: 'path',
        name: explicitName || paramName,
        javaType: extractSimpleType(paramType),
        required: true,
      });
      continue;
    }

    const rpMatch = rawParam.match(/@RequestParam(?:\s*\(([^)]*)\))?/);
    if (rpMatch) {
      const args = rpMatch[1] ?? '';
      const explicitName = extractAnnotationStringArg(args, ['value', 'name']);
      const defaultValue = extractAnnotationStringArg(args, ['defaultValue']);
      const requiredFalse = /\brequired\s*=\s*false\b/.test(args);
      params.push({
        kind: 'query',
        name: explicitName || paramName,
        javaType: extractSimpleType(paramType),
        required: !requiredFalse && defaultValue === undefined,
        defaultValue,
      });
      continue;
    }

    const rhMatch = rawParam.match(/@RequestHeader(?:\s*\(([^)]*)\))?/);
    if (rhMatch) {
      const args = rhMatch[1] ?? '';
      const explicitName = extractAnnotationStringArg(args, ['value', 'name']);
      const defaultValue = extractAnnotationStringArg(args, ['defaultValue']);
      const requiredFalse = /\brequired\s*=\s*false\b/.test(args);
      params.push({
        kind: 'header',
        name: explicitName || paramName,
        javaType: extractSimpleType(paramType),
        required: !requiredFalse && defaultValue === undefined,
        defaultValue,
      });
      continue;
    }

    if (/@RequestBody\b/.test(rawParam)) {
      const bodyType = extractSimpleType(paramType);
      requestBodyType = bodyType;
      params.push({
        kind: 'body',
        name: paramName,
        javaType: bodyType,
        required: !/\brequired\s*=\s*false\b/.test(rawParam),
      });
    }
  }

  return { params, requestBodyType };
}

function findTokenInLines(
  lines: string[],
  startLine: number,
  endLine: number,
  token: string
): { line: number; startCol: number; endCol: number } {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`\\b${escaped}\\b`);
  for (let l = startLine; l <= Math.min(endLine, lines.length - 1); l++) {
    const m = regex.exec(lines[l]);
    if (m) {
      return { line: l, startCol: m.index, endCol: m.index + token.length };
    }
  }
  return { line: startLine, startCol: 0, endCol: token.length };
}

function collectMultilineParen(lines: string[], startLine: number, openCol: number): { text: string; endLine: number } {
  let depth = 0;
  let inString = false;
  let collected = '';
  for (let l = startLine; l < Math.min(lines.length, startLine + 25); l++) {
    const line = lines[l];
    const startIdx = l === startLine ? openCol : 0;
    for (let c = startIdx; c < line.length; c++) {
      const ch = line[c];
      if (ch === '"' && line[c - 1] !== '\\') {
        inString = !inString;
      } else if (!inString) {
        if (ch === '(') {
          depth++;
          if (depth === 1) continue;
        } else if (ch === ')') {
          depth--;
          if (depth === 0) {
            return { text: collected, endLine: l };
          }
        }
      }
      if (depth >= 1) {
        collected += ch;
      }
    }
    if (depth >= 1) {
      collected += ' ';
    }
  }
  return { text: collected, endLine: startLine };
}

function stripJavaLineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (ch === '"' && !inSingle && line[i - 1] !== '\\') {
      inDouble = !inDouble;
    } else if (ch === "'" && !inDouble && line[i - 1] !== '\\') {
      inSingle = !inSingle;
    } else if (!inDouble && !inSingle && ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function countBracesOutsideStrings(code: string): number {
  let delta = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '"' && !inSingle && code[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === "'" && !inDouble && code[i - 1] !== '\\') inSingle = !inSingle;
    else if (!inDouble && !inSingle) {
      if (ch === '{') delta++;
      else if (ch === '}') delta--;
    }
  }
  return delta;
}

function cleanDocComment(rawBlock: string): string | undefined {
  const cleaned = rawBlock
    .replace(/^\/\*\*?/, '')
    .replace(/\*\/$/, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, '').trimEnd())
    .join('\n')
    .replace(/<p\s*\/?>/gi, '\n')
    .replace(/<\/?(?:code|b|strong|em|i|ul|ol|li|pre|br)\s*\/?>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned || undefined;
}

export function parseJavaFile(
  uri: vscode.Uri,
  content: string,
  featureFlags: FeatureFlagConfig = DEFAULT_FEATURE_FLAGS
): ParsedJavaFile {
  const allowLombok = shouldRunParser(featureFlags, 'lombok');
  const lines = content.split(/\r?\n/);
  const endpoints: SpringEndpoint[] = [];
  const asyncTriggers: SpringAsyncTrigger[] = [];
  const beans: SpringBeanDef[] = [];
  const injections: SpringBeanInjection[] = [];
  const propertyUsages: SpringPropertyUsage[] = [];
  const schemas: JavaTypeSchema[] = [];
  const springBootApps: SpringBootAppDef[] = [];
  const aopSelfCalls: AopSelfCall[] = [];
  const lombokEntityWarnings: LombokEntityWarning[] = [];

  const pkgMatch = content.match(/^\s*package\s+([\w.]+)\s*;/m);
  const packageName = pkgMatch ? pkgMatch[1] : '';

  let currentClass = '';
  let currentBasePath = '';
  let isSpringClass = false;
  let currentLombokMode: 'none' | 'required' | 'all' = 'none';
  let pendingAnnotations: Array<{ name: string; args: string; line: number; rawLine: string }> = [];

  let currentSchema: JavaTypeSchema | undefined;
  let braceDepth = 0;
  let classBraceDepth = -1;
  let inBlockComment = false;
  let blockCommentBuf: string[] = [];
  let pendingDocComment: string | undefined;

  // Track AOP-annotated methods and method ranges for self-invocation detection
  const aopMethods = new Map<string, { annotation: string; line: number; enclosingClass: string }>();
  const methodBodies: Array<{
    name: string;
    enclosingClass: string;
    startLine: number;
    endLine: number;
  }> = [];
  let activeMethod: { name: string; enclosingClass: string; startLine: number; depth: number } | undefined;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (inBlockComment) {
      blockCommentBuf.push(rawLine);
      if (trimmed.includes('*/')) {
        inBlockComment = false;
        const full = blockCommentBuf.join('\n');
        if (full.trimStart().startsWith('/**')) {
          pendingDocComment = cleanDocComment(full);
        }
        blockCommentBuf = [];
      }
      continue;
    }
    if (trimmed.startsWith('/*')) {
      if (trimmed.includes('*/')) {
        if (trimmed.startsWith('/**')) {
          pendingDocComment = cleanDocComment(trimmed);
        }
      } else {
        inBlockComment = true;
        blockCommentBuf = [rawLine];
      }
      continue;
    }
    if (!trimmed || trimmed.startsWith('//')) {
      continue;
    }

    const codeLine = stripJavaLineComment(rawLine);

    // 1. Scan for @Value("${...}")
    const valueRegex = /@Value\s*\(\s*"([^"]+)"\s*\)/g;
    let valMatch: RegExpExecArray | null;
    while ((valMatch = valueRegex.exec(codeLine)) !== null) {
      const expr = valMatch[1];
      const exprOffset = valMatch.index + valMatch[0].indexOf(expr);
      const phRegex = /\$\{([A-Za-z0-9_.\-\[\]]+)(?::([^}]*))?\}/g;
      let ph: RegExpExecArray | null;
      while ((ph = phRegex.exec(expr)) !== null) {
        const key = ph[1];
        const keyStart = exprOffset + ph.index + 2;
        propertyUsages.push({
          kind: 'value',
          key,
          defaultValue: ph[2],
          enclosingClass: currentClass || 'Unknown',
          uri,
          line: i,
          startCol: keyStart,
          endCol: keyStart + key.length,
        });
      }
    }

    // 2. Scan for @ConfigurationProperties(prefix = "...")
    const cfgPropsMatch = codeLine.match(/@ConfigurationProperties\s*\(([^)]*)\)/);
    if (cfgPropsMatch) {
      const prefix = extractAnnotationStringArg(cfgPropsMatch[1], ['prefix', 'value']);
      if (prefix) {
        const idx = codeLine.indexOf(`"${prefix}"`);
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

    // 3. Scan for environment.getProperty("...")
    const envPropRegex = /\bgetProperty\s*\(\s*"([A-Za-z0-9_.\-]+)"/g;
    let envMatch: RegExpExecArray | null;
    while ((envMatch = envPropRegex.exec(codeLine)) !== null) {
      const key = envMatch[1];
      const startCol = envMatch.index + envMatch[0].indexOf(key);
      propertyUsages.push({
        kind: 'envGetProperty',
        key,
        enclosingClass: currentClass || 'Unknown',
        uri,
        line: i,
        startCol,
        endCol: startCol + key.length,
      });
    }

    // 4. Collect standalone annotations
    if (trimmed.startsWith('@')) {
      const annMatch = trimmed.match(/^@(\w+)(?:\s*\((.*)\))?/);
      if (annMatch) {
        let args = annMatch[2] ?? '';
        if (trimmed.includes('(') && !trimmed.includes(')')) {
          const openCol = rawLine.indexOf('(');
          const multi = collectMultilineParen(lines, i, openCol);
          args = multi.text;
        }
        pendingAnnotations.push({
          name: annMatch[1],
          args,
          line: i,
          rawLine,
        });
      }
      if (!/\b(class|record|interface|enum|public|private|protected)\b/.test(trimmed.replace(/@\w+(?:\([^)]*\))?/g, ''))) {
        braceDepth += countBracesOutsideStrings(codeLine);
        continue;
      }
    }

    // 5. Class / Record / Enum / Interface declaration
    const typeDeclMatch = codeLine.match(
      /\b(public\s+|protected\s+|private\s+)?(abstract\s+|final\s+|sealed\s+|non-sealed\s+|static\s+)*(class|record|interface|enum)\s+(\w+)/
    );
    if (typeDeclMatch) {
      const kind = typeDeclMatch[3] as 'class' | 'record' | 'interface' | 'enum';
      const typeName = typeDeclMatch[4];
      const fqn = packageName ? `${packageName}.${typeName}` : typeName;
      const typeCol = codeLine.indexOf(typeName);

      for (const u of propertyUsages) {
        if (u.enclosingClass === 'PendingClass' && i - u.line <= 5) {
          u.enclosingClass = typeName;
        }
      }

      const superTypes: string[] = [];
      const extMatch = codeLine.match(/\bextends\s+([\w.<>,\s]+?)(?:\bimplements\b|\{|$)/);
      if (extMatch) {
        extMatch[1].split(',').forEach((s) => {
          const simple = extractSimpleType(s);
          if (simple) superTypes.push(simple);
        });
      }
      const impMatch = codeLine.match(/\bimplements\s+([\w.<>,\s]+?)(?:\{|$)/);
      if (impMatch) {
        impMatch[1].split(',').forEach((s) => {
          const simple = extractSimpleType(s);
          if (simple) superTypes.push(simple);
        });
      }

      const hasSpringBootApp = pendingAnnotations.some((a) => a.name === 'SpringBootApplication');
      if (hasSpringBootApp) {
        springBootApps.push({ className: typeName, fqn, uri, line: i });
      }

      const hasEntityAnn = pendingAnnotations.some((a) => a.name === 'Entity');
      const badLombokAnn = allowLombok
        ? pendingAnnotations.find((a) => a.name === 'Data' || a.name === 'EqualsAndHashCode')
        : undefined;
      if (hasEntityAnn && badLombokAnn) {
        lombokEntityWarnings.push({
          className: typeName,
          annotation: badLombokAnn.name,
          uri,
          line: badLombokAnn.line,
        });
      }

      const hasRequiredArgs = allowLombok && pendingAnnotations.some((a) => a.name === 'RequiredArgsConstructor');
      const hasAllArgs = allowLombok && pendingAnnotations.some((a) => a.name === 'AllArgsConstructor');
      const hasAdviceOrClient = pendingAnnotations.some(
        (a) =>
          a.name === 'RestControllerAdvice' ||
          a.name === 'ControllerAdvice' ||
          a.name === 'FeignClient' ||
          a.name === 'HttpExchange' ||
          a.name === 'GrpcService'
      );

      const stereoAnn = pendingAnnotations.find((a) =>
        (STEREOTYPE_NAMES as string[]).includes(a.name)
      );
      const reqMapAnn = pendingAnnotations.find((a) => a.name === 'RequestMapping');
      const cfgAnn = pendingAnnotations.find((a) => a.name === 'ConfigurationProperties');
      const cfgPrefix = cfgAnn
        ? extractAnnotationStringArg(cfgAnn.args, ['prefix', 'value'])
        : undefined;
      const isTopLevelOrFirst = !currentClass || braceDepth === 0;

      if (isTopLevelOrFirst) {
        currentClass = typeName;
        isSpringClass = Boolean(stereoAnn || hasSpringBootApp || hasAdviceOrClient);
        currentLombokMode = hasAllArgs ? 'all' : hasRequiredArgs ? 'required' : 'none';
        currentBasePath = reqMapAnn
          ? extractAnnotationStringArg(reqMapAnn.args, ['value', 'path']) ?? ''
          : '';
        classBraceDepth = braceDepth + 1;
      }

      const isSpringDataRepo =
        kind === 'interface' && superTypes.some((st) => SPRING_DATA_REPO_BASES.has(st));

      if (stereoAnn || isSpringDataRepo || hasAdviceOrClient) {
        const stereotype: BeanStereotype = stereoAnn
          ? (stereoAnn.name as BeanStereotype)
          : isSpringDataRepo
            ? 'Repository'
            : 'Component';
        const explicitBeanName = stereoAnn
          ? extractAnnotationStringArg(stereoAnn.args, ['value'])
          : undefined;
        const isPrimary = pendingAnnotations.some((a) => a.name === 'Primary');
        beans.push({
          beanName: explicitBeanName || lowerFirst(typeName),
          typeName,
          packageName,
          fqn,
          stereotype,
          isPrimary,
          docComment: pendingDocComment,
          superTypes,
          uri,
          line: i,
          col: typeCol >= 0 ? typeCol : 0,
        });
      }
      pendingDocComment = undefined;

      if (kind === 'record') {
        const openCol = codeLine.indexOf('(', typeCol);
        const fields: JavaTypeField[] = [];
        if (openCol >= 0) {
          const paren = collectMultilineParen(lines, i, openCol);
          for (const comp of splitTopLevelCommas(paren.text)) {
            const cleaned = comp.replace(/@\w+(?:\([^)]*\))?/g, '').trim();
            const parts = cleaned.split(/\s+/);
            if (parts.length >= 2) {
              fields.push({
                name: parts[parts.length - 1],
                javaType: parts.slice(0, -1).join(' '),
              });
            }
          }
        }
        schemas.push({
          typeName,
          fqn,
          kind: 'record',
          fields,
          configPropertiesPrefix: cfgPrefix,
          uri,
          line: i,
        });
        currentSchema = undefined;
      } else if (kind === 'enum') {
        const enumConsts: string[] = [];
        const restBlock = lines.slice(i, Math.min(lines.length, i + 12)).join(' ');
        const bodyMatch = restBlock.match(/\{([^;}]*)/);
        if (bodyMatch) {
          for (const entry of bodyMatch[1].split(',')) {
            const nameMatch = entry.trim().match(/^([A-Z0-9_]+)/);
            if (nameMatch) enumConsts.push(nameMatch[1]);
          }
        }
        schemas.push({ typeName, fqn, kind: 'enum', fields: [], enumConstants: enumConsts, uri, line: i });
        currentSchema = undefined;
      } else if (kind === 'class') {
        currentSchema = {
          typeName,
          fqn,
          kind: 'class',
          fields: [],
          configPropertiesPrefix: cfgPrefix,
          uri,
          line: i,
        };
        schemas.push(currentSchema);
      }

      pendingAnnotations = [];
      braceDepth += countBracesOutsideStrings(codeLine);
      continue;
    }

    // 6. Check for @Bean factory method + its parameter injections
    const beanAnn = pendingAnnotations.find((a) => a.name === 'Bean');
    if (beanAnn && codeLine.includes('(')) {
      const methodMatch = codeLine.match(
        /^\s*(?:(?:public|protected|private|static|final)\s+)*([\w.<>,\[\]?\s]+?)\s+(\w+)\s*\(/
      );
      if (methodMatch) {
        const returnType = extractSimpleType(methodMatch[1]);
        const methodName = methodMatch[2];
        const explicitName = extractAnnotationStringArg(beanAnn.args, ['value', 'name']);
        const isPrimary = pendingAnnotations.some((a) => a.name === 'Primary');
        const col = codeLine.indexOf(methodName);
        beans.push({
          beanName: explicitName || methodName,
          typeName: returnType,
          packageName,
          fqn: packageName ? `${packageName}.${returnType}` : returnType,
          stereotype: 'Bean',
          isPrimary,
          docComment: pendingDocComment,
          superTypes: [],
          uri,
          line: i,
          col: col >= 0 ? col : 0,
        });
        pendingDocComment = undefined;

        // Parse @Bean method parameter injections
        const openCol = codeLine.indexOf('(', codeLine.indexOf(methodName));
        if (openCol >= 0) {
          const paren = collectMultilineParen(lines, i, openCol);
          for (const rawParam of splitTopLevelCommas(paren.text)) {
            const qMatch = rawParam.match(/@Qualifier\s*\(([^)]*)\)/);
            const qual = qMatch ? extractAnnotationStringArg(qMatch[1], ['value']) : undefined;
            const stripped = rawParam.replace(/@\w+(?:\s*\((?:[^()"']|"[^"]*"|'[^']*')*\))?/g, '').replace(/\bfinal\b/g, '').trim();
            const tokens = stripped.split(/\s+/);
            if (tokens.length < 2) continue;
            const paramName = tokens[tokens.length - 1];
            const targetType = extractBeanTargetType(tokens.slice(0, -1).join(' '));
            const loc = findTokenInLines(lines, i, paren.endLine, targetType);
            injections.push({
              fieldOrParamName: paramName,
              targetType,
              qualifier: qual,
              enclosingClass: currentClass || methodName,
              injectionKind: 'beanMethodParam',
              isAutowiredField: false,
              uri,
              line: loc.line,
              startCol: loc.startCol,
              endCol: loc.endCol,
            });
          }
        }
        pendingAnnotations = [];
      }
    }

    // 7. Check for HTTP Endpoint method annotations
    const mappingAnn = pendingAnnotations.find((a) => a.name in MAPPING_ANNOTATIONS);
    if (mappingAnn && braceDepth === classBraceDepth && codeLine.includes('(') && !trimmed.startsWith('@')) {
      const methodSigMatch = codeLine.match(/\b(\w+)\s*\(/);
      if (
        methodSigMatch &&
        methodSigMatch[1] !== 'if' &&
        methodSigMatch[1] !== 'for' &&
        methodSigMatch[1] !== 'while'
      ) {
        const methodName = methodSigMatch[1];
        const openCol = codeLine.indexOf('(', codeLine.indexOf(methodName));
        const paren = collectMultilineParen(lines, i, openCol);
        const { params, requestBodyType } = parseMethodParams(paren.text);

        const mappedKind = MAPPING_ANNOTATIONS[mappingAnn.name];
        const methods: HttpMethod[] =
          mappedKind === 'REQUEST' ? extractRequestMethods(mappingAnn.args) : [mappedKind];
        const subPath = extractAnnotationStringArg(mappingAnn.args, ['value', 'path']) ?? '';
        const produces = extractAnnotationStringArg(mappingAnn.args, ['produces']);
        const apiVersion = extractAnnotationStringArg(mappingAnn.args, ['version']);
        const fullPath = joinPaths(currentBasePath, subPath);

        const pathVarMatches = [...fullPath.matchAll(/\{([^}:]+)(?::[^}]+)?\}/g)];
        for (const pm of pathVarMatches) {
          const pvName = pm[1];
          if (!params.some((p) => p.kind === 'path' && p.name === pvName)) {
            params.unshift({
              kind: 'path',
              name: pvName,
              javaType: 'String',
              required: true,
            });
          }
        }

        const isReactiveReturn = /\b(?:Mono|Flux|Publisher|ServerResponse)\s*(?:<|\b)/.test(codeLine);

        for (const httpMethod of methods) {
          endpoints.push({
            id: `${httpMethod}:${fullPath}:${uri.fsPath}:${i}`,
            httpMethod,
            path: fullPath,
            controllerClass: currentClass || 'Controller',
            methodName,
            uri,
            line: mappingAnn.line,
            methodLine: i,
            params,
            requestBodyType,
            produces,
            apiVersion,
            isReactive: isReactiveReturn || undefined,
          });
        }
        pendingAnnotations = pendingAnnotations.filter((a) => !(a.name in MAPPING_ANNOTATIONS));
      }
    }

    // 7b. Async / Messaging / Scheduled Entry Points (@Scheduled, @EventListener, @KafkaListener, @RabbitListener, etc.)
    const asyncAnn = pendingAnnotations.find((a) => a.name in ASYNC_TRIGGER_ANNOTATIONS);
    if (asyncAnn && braceDepth === classBraceDepth && codeLine.includes('(') && !trimmed.startsWith('@')) {
      const mMatch = codeLine.match(/\b(\w+)\s*\(/);
      if (mMatch && !['if', 'for', 'while', 'switch'].includes(mMatch[1])) {
        const kind = ASYNC_TRIGGER_ANNOTATIONS[asyncAnn.name];
        const explicitDetail =
          extractAnnotationStringArg(asyncAnn.args, [
            'topics',
            'queues',
            'destination',
            'value',
            'cron',
            'fixedRateString',
            'fixedDelayString',
          ]) ??
          asyncAnn.args.match(/\b(fixedRate|fixedDelay|initialDelay)\s*=\s*([0-9_]+)/)?.[0] ??
          '';
        let detail = explicitDetail;
        if (!detail && kind === 'event') {
          const openCol = codeLine.indexOf('(', codeLine.indexOf(mMatch[1]));
          const paren = collectMultilineParen(lines, i, openCol);
          const firstParam = splitTopLevelCommas(paren.text)[0] ?? '';
          const stripped = firstParam.replace(/@\w+(?:\([^)]*\))?/g, '').trim();
          const toks = stripped.split(/\s+/);
          if (toks.length >= 2) detail = extractSimpleType(toks.slice(0, -1).join(' '));
        }
        asyncTriggers.push({
          kind,
          annotation: asyncAnn.name,
          detail: detail || asyncAnn.name,
          enclosingClass: currentClass || 'Bean',
          methodName: mMatch[1],
          uri,
          line: asyncAnn.line,
        });
        pendingAnnotations = pendingAnnotations.filter((a) => !(a.name in ASYNC_TRIGGER_ANNOTATIONS));
      }
    }

    // 7c. Functional WebFlux RouterFunction routes: .GET("/path", ...) or route(POST("/path"), ...)
    if (braceDepth >= classBraceDepth) {
      const webfluxRegex = /(?:\.|RequestPredicates\.|\b)(GET|POST|PUT|DELETE|PATCH)\s*\(\s*"([^"]+)"/g;
      let wf: RegExpExecArray | null;
      while ((wf = webfluxRegex.exec(codeLine)) !== null) {
        const httpMethod = wf[1] as HttpMethod;
        const routePath = joinPaths('', wf[2]);
        const pathParams = [...routePath.matchAll(/\{([^}:]+)(?::[^}]+)?\}/g)].map((pm) => ({
          kind: 'path' as const,
          name: pm[1],
          javaType: 'String',
          required: true,
        }));
        endpoints.push({
          id: `${httpMethod}:${routePath}:${uri.fsPath}:${i}`,
          httpMethod,
          path: routePath,
          controllerClass: currentClass || 'RouterFunction',
          methodName: activeMethod?.name || 'router',
          uri,
          line: i,
          methodLine: i,
          params: pathParams,
          isReactive: true,
        });
      }
    }

    // 8a. Constructor parameter injections inside Spring beans
    if (isSpringClass && braceDepth === classBraceDepth && currentClass) {
      const ctorMatch = codeLine.match(
        new RegExp(`^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:public|protected|private)?\\s*${currentClass}\\s*\\(`)
      );
      if (ctorMatch) {
        const openCol = codeLine.indexOf('(');
        const paren = collectMultilineParen(lines, i, openCol);
        for (const rawParam of splitTopLevelCommas(paren.text)) {
          const qMatch = rawParam.match(/@Qualifier\s*\(([^)]*)\)/);
          const qual = qMatch ? extractAnnotationStringArg(qMatch[1], ['value']) : undefined;
          const stripped = rawParam
            .replace(/@\w+(?:\s*\((?:[^()"']|"[^"]*"|'[^']*')*\))?/g, '')
            .replace(/\bfinal\b/g, '')
            .trim();
          const tokens = stripped.split(/\s+/);
          if (tokens.length < 2) continue;
          const paramName = tokens[tokens.length - 1];
          const targetType = extractBeanTargetType(tokens.slice(0, -1).join(' '));
          const loc = findTokenInLines(lines, i, paren.endLine, targetType);
          injections.push({
            fieldOrParamName: paramName,
            targetType,
            qualifier: qual,
            enclosingClass: currentClass,
            injectionKind: 'constructorParam',
            isAutowiredField: false,
            uri,
            line: loc.line,
            startCol: loc.startCol,
            endCol: loc.endCol,
          });
        }
      }
    }

    // 8. Method declaration tracking (for AOP self-invocation analysis)
    if (braceDepth === classBraceDepth && codeLine.includes('(') && !codeLine.trim().endsWith(';')) {
      const mMatch = codeLine.match(
        /^\s*(?:public|protected|private)\s+(?:static\s+|final\s+|synchronized\s+|default\s+)*(?:<[^>]+>\s+)?([\w.<>,\[\]?\s]+?)\s+(\w+)\s*\(/
      );
      if (mMatch && mMatch[2] !== currentClass && !['if', 'for', 'while', 'switch', 'catch'].includes(mMatch[2])) {
        const mName = mMatch[2];
        const aopAnn = pendingAnnotations.find((a) => AOP_PROXY_ANNOTATIONS.has(a.name));
        if (aopAnn && isSpringClass) {
          aopMethods.set(mName, {
            annotation: aopAnn.name,
            line: i,
            enclosingClass: currentClass,
          });
        }
        activeMethod = {
          name: mName,
          enclosingClass: currentClass,
          startLine: i,
          depth: classBraceDepth,
        };
        pendingAnnotations = [];
      }
    }

    // 9. Field declarations (DTO schema fields + Spring bean injections)
    if (braceDepth === classBraceDepth) {
      const autowiredAnn = pendingAnnotations.find((a) => a.name === 'Autowired' || a.name === 'Inject');
      const inlineAutowired = /@Autowired\b/.test(codeLine);
      const hasAutowired = Boolean(autowiredAnn || inlineAutowired);
      const qualifierAnn = pendingAnnotations.find((a) => a.name === 'Qualifier');
      const qualifier = qualifierAnn ? extractAnnotationStringArg(qualifierAnn.args, ['value']) : undefined;

      const fieldMatch = codeLine.match(
        /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:private|protected|public)?\s*(final\s+)?(?!static\b)([\w.<>?,\s\[\]]+?)\s+(\w+)\s*(?:=\s*([^;]+))?;\s*$/
      );
      if (fieldMatch) {
        const isFinal = Boolean(fieldMatch[1]);
        const rawFieldType = fieldMatch[2].trim();
        const fieldName = fieldMatch[3];
        const defaultLit = fieldMatch[4]?.trim();
        const simpleType = extractBeanTargetType(rawFieldType);

        if (currentSchema && currentSchema.kind === 'class') {
          currentSchema.fields.push({
            name: fieldName,
            javaType: rawFieldType,
            defaultLiteral: defaultLit,
          });
        }

        const hasValueAnn = pendingAnnotations.some((a) => a.name === 'Value') || /@Value\b/.test(codeLine);
        const isLombokRequired =
          currentLombokMode === 'required' && isFinal && !defaultLit && !hasValueAnn;
        const isLombokAll =
          currentLombokMode === 'all' && !defaultLit && !hasValueAnn;

        if (hasAutowired || isLombokRequired || isLombokAll || (isSpringClass && isFinal && !defaultLit && !hasValueAnn)) {
          const typeIdx = codeLine.indexOf(simpleType);
          const injKind: SpringBeanInjection['injectionKind'] =
            isLombokRequired || isLombokAll ? 'lombokConstructor' : 'field';
          injections.push({
            fieldOrParamName: fieldName,
            targetType: simpleType,
            qualifier,
            enclosingClass: currentClass,
            injectionKind: injKind,
            isAutowiredField: hasAutowired,
            autowiredLine: autowiredAnn ? autowiredAnn.line : inlineAutowired ? i : undefined,
            uri,
            line: i,
            startCol: typeIdx >= 0 ? typeIdx : 0,
            endCol: typeIdx >= 0 ? typeIdx + simpleType.length : simpleType.length,
          });
        }
        pendingAnnotations = [];
      } else if (!trimmed.startsWith('@') && trimmed.endsWith(';')) {
        pendingAnnotations = [];
      }
    }

    if (!trimmed.startsWith('@') && (trimmed.endsWith('{') || trimmed.endsWith(';'))) {
      pendingAnnotations = [];
      pendingDocComment = undefined;
    }

    const prevDepth = braceDepth;
    braceDepth += countBracesOutsideStrings(codeLine);

    if (activeMethod && prevDepth >= activeMethod.depth && braceDepth <= activeMethod.depth && i > activeMethod.startLine) {
      methodBodies.push({
        name: activeMethod.name,
        enclosingClass: activeMethod.enclosingClass,
        startLine: activeMethod.startLine,
        endLine: i,
      });
      activeMethod = undefined;
    }

    if (braceDepth < classBraceDepth) {
      currentSchema = undefined;
    }
  }

  // Second pass: detect AOP self-invocations inside same-class method bodies
  if (aopMethods.size > 0) {
    for (const mb of methodBodies) {
      for (let l = mb.startLine + 1; l <= mb.endLine; l++) {
        const code = stripJavaLineComment(lines[l]);
        for (const [callee, meta] of aopMethods.entries()) {
          if (callee === mb.name || meta.enclosingClass !== mb.enclosingClass) {
            continue;
          }
          // Match `callee(` or `this.callee(` but NOT `otherObj.callee(` or `super.callee(`
          const callRegex = new RegExp(`(?:\\bthis\\.|(?<![.\\w]))(${callee})\\s*\\(`, 'g');
          let cm: RegExpExecArray | null;
          while ((cm = callRegex.exec(code)) !== null) {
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

  const imports = [...content.matchAll(/^\s*import\s+(?:static\s+)?([\w.*]+)\s*;/gm)].map((m) => m[1]);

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
    lombokEntityWarnings,
    concurrency: parseConcurrencyFacts(uri, content),
    magic: parseSpringMagicFacts(uri, content),
    webPipeline: runWebPipe ? parseWebPipelineFacts(uri, content) : EMPTY_WEB_PIPELINE,
    outbound: shouldRunParser(featureFlags, 'outboundClients') ? parseOutboundClientFacts(uri, content) : EMPTY_OUTBOUND,
    messaging: shouldRunParser(featureFlags, 'messaging') ? parseMessagingFacts(uri, content) : EMPTY_MESSAGING,
    batch: shouldRunParser(featureFlags, 'batch') ? parseBatchFacts(uri, content) : EMPTY_BATCH,
    graphql: shouldRunParser(featureFlags, 'graphql') ? parseGraphQlCodeFacts(uri, content) : EMPTY_GRAPHQL,
    grpc: shouldRunParser(featureFlags, 'grpc') ? parseGrpcCodeFacts(uri, content) : EMPTY_GRPC,
    springAi: shouldRunParser(featureFlags, 'springAi') ? parseSpringAiFacts(uri, content) : EMPTY_SPRING_AI,
    testSuite: shouldRunParser(featureFlags, 'testIntelligence') ? parseSpringTestFile(uri, content) : undefined,
  };
}
