import type * as vscode from 'vscode';
import * as fs from 'fs';

export interface TypeMethodCandidate {
  methodName: string;
  returnType: string;
  visibility: string;
  ownerType: string;
  uri: vscode.Uri;
  line: number;
  col: number;
}

export interface PointcutMethodDef {
  methodName: string;
  className: string;
  packageName: string;
  fqn: string;
  expression: string;
  uri: vscode.Uri;
  line: number;
  col: number;
}

export interface PointcutReferenceHit {
  rawToken: string;
  qualifierClass?: string;
  methodName: string;
  startCol: number;
  endCol: number;
}

export interface ClassAnnotationSuggestion {
  annotation: string;
  detail: string;
  documentation: string;
  insertText: string;
  priority: number;
}

const CONTROL_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'synchronized',
  'return',
  'new',
  'throw',
  'super',
  'this',
]);

/**
 * Extracts parameter names from the Java/Kotlin method declaration immediately below an annotation line.
 */
export function extractMethodParamsBelow(lines: string[], annotationLine: number): string[] {
  const maxScan = Math.min(lines.length - 1, annotationLine + 8);
  let collecting = false;
  let parenDepth = 0;
  let paramBuf = '';

  for (let i = annotationLine + 1; i <= maxScan; i++) {
    const raw = lines[i].replace(/\/\/.*$/, '').trim();
    if (!raw) continue;
    if (!collecting && raw.startsWith('@')) continue;

    if (!collecting) {
      const openIdx = raw.indexOf('(');
      if (openIdx < 0) continue;
      // Ensure this looks like a method signature (not a class/record/field)
      const beforeParen = raw.slice(0, openIdx).trim();
      if (/\b(?:class|interface|enum)\b/.test(beforeParen)) return [];
      collecting = true;
      for (let c = openIdx; c < raw.length; c++) {
        const ch = raw[c];
        if (ch === '(') {
          if (parenDepth > 0) paramBuf += ch;
          parenDepth++;
        } else if (ch === ')') {
          parenDepth--;
          if (parenDepth === 0) break;
          paramBuf += ch;
        } else if (parenDepth > 0) {
          paramBuf += ch;
        }
      }
      if (parenDepth === 0) break;
    } else {
      for (let c = 0; c < raw.length; c++) {
        const ch = raw[c];
        if (ch === '(') {
          parenDepth++;
          paramBuf += ch;
        } else if (ch === ')') {
          parenDepth--;
          if (parenDepth === 0) break;
          paramBuf += ch;
        } else if (parenDepth > 0) {
          paramBuf += ch;
        }
      }
      if (parenDepth === 0) break;
    }
  }

  const trimmed = paramBuf.trim();
  if (!trimmed) return [];

  // Split parameters at top-level commas (ignoring generics <...> and annotation parens (...))
  const segments: string[] = [];
  let cur = '';
  let angle = 0;
  let paren = 0;
  for (const ch of trimmed) {
    if (ch === '<') angle++;
    else if (ch === '>') angle = Math.max(0, angle - 1);
    else if (ch === '(') paren++;
    else if (ch === ')') paren = Math.max(0, paren - 1);
    else if (ch === ',' && angle === 0 && paren === 0) {
      segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());

  const names: string[] = [];
  for (const seg of segments) {
    // Strip annotations like @PathVariable("id") or @RequestBody
    const cleaned = seg
      .replace(/@[A-Za-z0-9_]+(?:\s*\([^)]*\))?\s*/g, '')
      .replace(/\bfinal\b\s*/g, '')
      .replace(/\b(?:val|var)\b\s*/g, '')
      .trim();
    if (!cleaned) continue;
    // Kotlin style: `userId: Long = 0`
    const ktMatch = cleaned.match(/^([A-Za-z_]\w*)\s*:/);
    if (ktMatch) {
      names.push(ktMatch[1]);
      continue;
    }
    // Java style: `List<String> orderIds` or `String... tags`
    const javaMatch = cleaned.match(/([A-Za-z_]\w*)\s*$/);
    if (javaMatch && !CONTROL_KEYWORDS.has(javaMatch[1])) {
      names.push(javaMatch[1]);
    }
  }
  return [...new Set(names)];
}

/**
 * Extracts the declared return type of a `@Bean` factory method immediately below `annotationLine`.
 */
export function extractBeanReturnTypeBelow(lines: string[], annotationLine: number): string | undefined {
  const maxScan = Math.min(lines.length - 1, annotationLine + 8);
  let header = '';
  for (let i = annotationLine + 1; i <= maxScan; i++) {
    const raw = lines[i].replace(/\/\/.*$/, '').trim();
    if (!raw || raw.startsWith('@')) continue;
    header += (header ? ' ' : '') + raw;
    if (raw.includes('{') || raw.includes('=') || raw.includes(')')) {
      break;
    }
  }
  if (!header) return undefined;

  // Kotlin: `fun myClient(...): MyClient`
  const ktMatch = header.match(/\bfun\s+\w+\s*\([^)]*\)\s*:\s*([A-Za-z_]\w*)/);
  if (ktMatch) return ktMatch[1];

  // Java: `public static MyClient<Foo> myClient(...)`
  const beforeParen = header.split('(')[0]?.trim() ?? '';
  const cleaned = beforeParen
    .replace(/\b(?:public|protected|private|static|final|synchronized|default|abstract)\b/g, '')
    .replace(/<[^>]+>/g, '')
    .trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const rawType = tokens[tokens.length - 2].replace(/\[\]$/, '');
    const simple = rawType.includes('.') ? rawType.slice(rawType.lastIndexOf('.') + 1) : rawType;
    if (/^[A-Za-z_]\w*$/.test(simple)) return simple;
  }
  return undefined;
}

/**
 * Finds all no-arg methods declared on `typeName` (including private/protected/inherited methods)
 * across workspace Java/Kotlin source files for `@Bean(initMethod / destroyMethod)` support.
 */
export function findNoArgMethodsInType(
  typeName: string,
  sourceEntries: Array<{ uri: vscode.Uri; content?: string }>,
  visited = new Set<string>()
): TypeMethodCandidate[] {
  const cleanType = typeName.replace(/<.*$/, '').replace(/\[\]$/, '').trim();
  if (!cleanType || visited.has(cleanType)) return [];
  visited.add(cleanType);

  const candidates: TypeMethodCandidate[] = [];
  const superTypesToInspect: string[] = [];

  const declRe = new RegExp(`\\b(?:class|interface|record|object)\\s+${cleanType}\\b([^{]*)`);

  for (const entry of sourceEntries) {
    let content = entry.content;
    if (content === undefined) {
      try {
        content = fs.readFileSync(entry.uri.fsPath, 'utf8');
      } catch {
        continue;
      }
    }
    if (!content.includes(cleanType)) continue;

    const lines = content.split(/\r?\n/);
    let inTargetClass = false;
    let braceDepth = 0;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const code = rawLine.replace(/\/\/.*$/, '');
      const trimmed = code.trim();

      if (!inTargetClass) {
        const m = trimmed.match(declRe);
        if (m && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
          inTargetClass = true;
          const headerSlice = lines.slice(i, Math.min(lines.length, i + 4)).join(' ');
          const extMatch = headerSlice.match(/\bextends\s+([A-Za-z_]\w*)/);
          if (extMatch) superTypesToInspect.push(extMatch[1]);
          const ktSuperMatch = headerSlice.match(/:\s*([A-Za-z_]\w*)\s*(?:\(|,|\{)/);
          if (ktSuperMatch) superTypesToInspect.push(ktSuperMatch[1]);
          for (const ch of code) {
            if (ch === '{') braceDepth++;
            else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
          }
          continue;
        }
        continue;
      }

      if (braceDepth === 1 && trimmed && !trimmed.startsWith('@')) {
        // Kotlin no-arg method: `[visibility] fun methodName()`
        const ktM = trimmed.match(
          /^(?:(private|protected|internal|public)\s+)?(?:override\s+)?(?:suspend\s+)?fun\s+([A-Za-z_]\w*)\s*\(\s*\)(?:\s*:\s*([A-Za-z_][\w.<>?]*))?/
        );
        if (ktM && ktM[2] !== cleanType && !CONTROL_KEYWORDS.has(ktM[2])) {
          const col = Math.max(0, rawLine.indexOf(ktM[2]));
          candidates.push({
            methodName: ktM[2],
            returnType: ktM[3] || 'Unit',
            visibility: ktM[1] || 'public',
            ownerType: cleanType,
            uri: entry.uri,
            line: i,
            col,
          });
        } else {
          // Java no-arg method: `[visibility] [modifiers] ReturnType methodName()`
          const javaM = trimmed.match(
            /^(?:(public|protected|private)\s+)?(?:(?:static|final|synchronized|default|abstract)\s+)*(?:<[^>]+>\s+)?([A-Za-z_][\w.<>,\[\]\s]*?)\s+([A-Za-z_]\w*)\s*\(\s*\)\s*(?:throws\b|\{|;)/
          );
          if (javaM && javaM[3] !== cleanType && !CONTROL_KEYWORDS.has(javaM[3])) {
            const ret = javaM[2].trim();
            if (!/\b(?:class|interface|new|return)\b/.test(ret)) {
              const col = Math.max(0, rawLine.indexOf(javaM[3]));
              candidates.push({
                methodName: javaM[3],
                returnType: ret,
                visibility: javaM[1] || 'package-private',
                ownerType: cleanType,
                uri: entry.uri,
                line: i,
                col,
              });
            }
          }
        }
      }

      for (const ch of code) {
        if (ch === '{') braceDepth++;
        else if (ch === '}') {
          braceDepth--;
          if (braceDepth <= 0) {
            inTargetClass = false;
            braceDepth = 0;
            break;
          }
        }
      }
    }
  }

  for (const sup of superTypesToInspect) {
    candidates.push(...findNoArgMethodsInType(sup, sourceEntries, visited));
  }

  // Deduplicate by method name (subclass overrides take priority)
  const seen = new Set<string>();
  return candidates.filter((c) => {
    if (seen.has(c.methodName)) return false;
    seen.add(c.methodName);
    return true;
  });
}

/**
 * Extracts all `@Pointcut`-annotated methods from a single Java/Kotlin file.
 */
export function extractPointcutMethodsFromContent(uri: vscode.Uri, content: string): PointcutMethodDef[] {
  if (!content.includes('@Pointcut')) return [];
  const lines = content.split(/\r?\n/);
  const pkgMatch = content.match(/^\s*package\s+([\w.]+)/m);
  const packageName = pkgMatch?.[1] ?? '';
  let currentClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  const out: PointcutMethodDef[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].replace(/\/\/.*$/, '').trim();
    const clsM = trimmed.match(/\b(?:class|interface|object)\s+([A-Za-z_]\w*)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
    }

    const pcStart = /@Pointcut\s*\(/.exec(trimmed);
    if (!pcStart) continue;
    let depth = 0;
    let inStr = false;
    let pcArgs = '';
    for (let c = pcStart.index + pcStart[0].length - 1; c < trimmed.length; c++) {
      const ch = trimmed[c];
      if (ch === '"' && trimmed[c - 1] !== '\\') {
        inStr = !inStr;
        if (depth > 0) pcArgs += ch;
        continue;
      }
      if (!inStr) {
        if (ch === '(') {
          if (depth > 0) pcArgs += ch;
          depth++;
          continue;
        }
        if (ch === ')') {
          depth--;
          if (depth === 0) break;
        }
      }
      if (depth > 0) pcArgs += ch;
    }
    const exprMatch = pcArgs.match(/"([^"]*)"/);
    const expression = exprMatch?.[1] ?? pcArgs.trim();

    for (let j = i + 1; j <= Math.min(lines.length - 1, i + 4); j++) {
      const rawNext = lines[j];
      const nextTrimmed = rawNext.replace(/\/\/.*$/, '').trim();
      if (!nextTrimmed || nextTrimmed.startsWith('@')) continue;
      const mMatch =
        nextTrimmed.match(/\bfun\s+([A-Za-z_]\w*)\s*\(/) ??
        nextTrimmed.match(/\b([A-Za-z_]\w*)\s*\(/);
      if (mMatch && !CONTROL_KEYWORDS.has(mMatch[1])) {
        const methodName = mMatch[1];
        const col = Math.max(0, rawNext.indexOf(methodName));
        out.push({
          methodName,
          className: currentClass,
          packageName,
          fqn: packageName ? `${packageName}.${currentClass}` : currentClass,
          expression,
          uri,
          line: j,
          col,
        });
      }
      break;
    }
  }
  return out;
}

const AOP_ADVICE_RE = /@(?:Before|After|Around|AfterReturning|AfterThrowing|Pointcut)\b/;
const POINTCUT_DESIGNATORS = new Set([
  'execution',
  'within',
  'this',
  'target',
  'args',
  '@target',
  '@args',
  '@within',
  '@annotation',
  'bean',
]);

/**
 * Detects a pointcut method reference like `com.acme.Pointcuts.serviceMethods()` or `myPointcut()`
 * under `col` inside an AOP advice annotation string.
 */
export function extractPointcutRefAtPosition(lineText: string, col: number): PointcutReferenceHit | undefined {
  if (!AOP_ADVICE_RE.test(lineText)) return undefined;

  // Match all string literals on the line and see if col is inside one
  const strRe = /"([^"]*)"/g;
  let sm: RegExpExecArray | null;
  while ((sm = strRe.exec(lineText)) !== null) {
    const strStart = sm.index + 1;
    const strEnd = strStart + sm[1].length;
    if (col < strStart || col > strEnd) continue;

    const expr = sm[1];
    const relCol = col - strStart;
    // Match qualified or unqualified method invocations: `[pkg.Class.]methodName(...)`
    const callRe = /([A-Za-z_][\w.]*)\s*\(/g;
    let cm: RegExpExecArray | null;
    while ((cm = callRe.exec(expr)) !== null) {
      const token = cm[1];
      const tokStart = cm.index;
      const tokEnd = tokStart + token.length;
      if (relCol < tokStart || relCol > tokEnd + 2) continue;

      const lastDot = token.lastIndexOf('.');
      const methodName = lastDot >= 0 ? token.slice(lastDot + 1) : token;
      if (POINTCUT_DESIGNATORS.has(methodName)) continue;

      const qualifierClass = lastDot >= 0 ? token.slice(0, lastDot) : undefined;
      return {
        rawToken: token,
        qualifierClass,
        methodName,
        startCol: strStart + tokStart,
        endCol: strStart + tokEnd,
      };
    }
  }
  return undefined;
}

/**
 * Infers the declared Java/Kotlin type for an injection point annotated with `@Qualifier("...")`.
 */
export function inferQualifierInjectionType(
  lines: string[],
  qualifierLine: number,
  cursorCol: number
): string | undefined {
  const curLine = lines[qualifierLine] ?? '';
  // Find closing paren of @Qualifier(...) after cursor
  const closeParenIdx = curLine.indexOf(')', cursorCol);
  const afterQualifier = closeParenIdx >= 0 ? curLine.slice(closeParenIdx + 1) : '';
  const candidateLines = [afterQualifier, lines[qualifierLine + 1] ?? '', lines[qualifierLine + 2] ?? ''];

  for (const raw of candidateLines) {
    const cleaned = raw
      .replace(/\/\/.*$/, '')
      .replace(/@[A-Za-z0-9_]+(?:\s*\([^)]*\))?/g, '')
      .replace(/\b(?:private|protected|public|final|static|transient|volatile|val|var|override|lateinit)\b/g, '')
      .trim();
    if (!cleaned || cleaned.startsWith('{') || cleaned.startsWith(')')) continue;

    // Kotlin parameter/property: `gateway: PaymentGateway`
    const ktMatch = cleaned.match(/^[A-Za-z_]\w*\s*:\s*([A-Za-z_]\w*)/);
    if (ktMatch) return ktMatch[1];

    // Java field/param: `PaymentGateway gateway` or `List<PaymentGateway> gateways`
    const javaMatch = cleaned.match(/^([A-Za-z_]\w*)(?:<[^>]+>)?(?:\[\])?\s+[A-Za-z_]\w*/);
    if (javaMatch && !CONTROL_KEYWORDS.has(javaMatch[1])) {
      return javaMatch[1];
    }
  }
  return undefined;
}

/**
 * Returns prioritized Spring class-level annotation suggestions based on the class/interface name below.
 */
export function suggestClassAnnotationsForName(className: string): ClassAnnotationSuggestion[] {
  const lower = className.toLowerCase();
  const catalog: Array<Omit<ClassAnnotationSuggestion, 'priority'> & { match: (l: string) => number }> = [
    {
      annotation: 'RestController',
      detail: 'Spring MVC / WebFlux JSON Controller',
      documentation: 'Combines `@Controller` and `@ResponseBody` to expose REST endpoints.',
      insertText: 'RestController',
      match: (l) => (/(?:controller|resource|endpoint|api)$/.test(l) ? 0 : 20),
    },
    {
      annotation: 'Controller',
      detail: 'Spring MVC Web Controller',
      documentation: 'Marks this class as a Spring web controller (views or endpoints).',
      insertText: 'Controller',
      match: (l) => (/(?:controller|page|view)$/.test(l) ? 1 : 25),
    },
    {
      annotation: 'RequestMapping',
      detail: 'Base HTTP path mapping for controller',
      documentation: 'Maps a base URL path prefix onto this controller class.',
      insertText: 'RequestMapping("/api/${1:resource}")',
      match: (l) => (/(?:controller|resource|endpoint|api)$/.test(l) ? 2 : 30),
    },
    {
      annotation: 'Service',
      detail: 'Spring Business Logic Bean',
      documentation: 'Registers a singleton service bean in the Spring IoC container.',
      insertText: 'Service',
      match: (l) => (/(?:service|usecase|manager|facade|handler|processor|impl)$/.test(l) ? 0 : 15),
    },
    {
      annotation: 'Repository',
      detail: 'Spring Data Access Bean',
      documentation: 'Registers a DAO/repository bean with automatic persistence exception translation.',
      insertText: 'Repository',
      match: (l) => (/(?:repository|repo|dao|store)$/.test(l) ? 0 : 22),
    },
    {
      annotation: 'Configuration',
      detail: 'Spring Java Configuration Class',
      documentation: 'Declares a class containing `@Bean` factory methods.',
      insertText: 'Configuration',
      match: (l) => (/(?:config|configuration|settings)$/.test(l) ? 0 : 18),
    },
    {
      annotation: 'ConfigurationProperties',
      detail: 'Type-safe externalized configuration binding',
      documentation: 'Binds `application.yml` / `.properties` keys under a prefix to this class/record.',
      insertText: 'ConfigurationProperties(prefix = "${1:app}")',
      match: (l) => (/(?:properties|props|settings|config)$/.test(l) ? 0 : 26),
    },
    {
      annotation: 'RestControllerAdvice',
      detail: 'Global REST Exception Handler',
      documentation: 'Intercepts exceptions thrown by controllers globally and serializes JSON/ProblemDetail.',
      insertText: 'RestControllerAdvice',
      match: (l) => (/(?:advice|exceptionhandler|errorhandler)$/.test(l) ? 0 : 32),
    },
    {
      annotation: 'ControllerAdvice',
      detail: 'Global Controller Advice',
      documentation: 'Global exception handling, `@ModelAttribute`, and `@InitBinder` advice.',
      insertText: 'ControllerAdvice',
      match: (l) => (/(?:advice|exceptionhandler|errorhandler)$/.test(l) ? 1 : 35),
    },
    {
      annotation: 'Aspect',
      detail: 'Spring AOP Aspect',
      documentation: 'Declares cross-cutting advice (`@Before`, `@Around`, `@Pointcut`) — pair with `@Component`.',
      insertText: 'Aspect',
      match: (l) => (/(?:aspect|interceptor|audit|logging)$/.test(l) ? 0 : 36),
    },
    {
      annotation: 'Component',
      detail: 'General Spring Managed Bean',
      documentation: 'Registers this class as a Spring-managed component discovered via component scanning.',
      insertText: 'Component',
      match: (l) => (/(?:component|filter|listener|consumer|producer|adapter|client|converter|mapper|validator|aspect|helper|scheduler)$/.test(l) ? 0 : 10),
    },
    {
      annotation: 'SpringBootTest',
      detail: 'Spring Boot Integration Test',
      documentation: 'Loads the full Spring Boot ApplicationContext for integration testing.',
      insertText: 'SpringBootTest',
      match: (l) => (/(?:test|tests|it|spec)$/.test(l) ? 0 : 40),
    },
    {
      annotation: 'WebMvcTest',
      detail: 'Spring MVC Sliced Controller Test',
      documentation: 'Loads only the web MVC slice for fast controller testing.',
      insertText: 'WebMvcTest(${1:Controller}.class)',
      match: (l) => (/(?:controllertest|webtest|mvctest|test)$/.test(l) ? 1 : 45),
    },
    {
      annotation: 'Transactional',
      detail: 'Spring Declarative Transaction Boundary',
      documentation: 'Wraps public methods in a Spring-managed database transaction.',
      insertText: 'Transactional',
      match: (l) => (/(?:service|usecase|repository)$/.test(l) ? 3 : 28),
    },
  ];

  return catalog
    .map((c) => ({
      annotation: c.annotation,
      detail: c.detail,
      documentation: c.documentation,
      insertText: c.insertText,
      priority: c.match(lower),
    }))
    .sort((a, b) => a.priority - b.priority || a.annotation.localeCompare(b.annotation));
}

export interface InvalidSpelParamWarning {
  annotation: string;
  paramName: string;
  availableParams: string[];
  line: number;
  startCol: number;
  endCol: number;
}

const SPEL_BUILTIN_VARS = new Set([
  'root',
  'result',
  'this',
  'target',
  'authentication',
  'principal',
  'returnObject',
  'filterObject',
  'event',
]);

const SPEL_METHOD_ANN_START_RE =
  /@(Cacheable|CacheEvict|CachePut|PreAuthorize|PostAuthorize|PreFilter|PostFilter|EventListener|TransactionalEventListener|ApplicationModuleListener)\s*\(/;

/**
 * Validates `#paramName` references inside SpEL method annotations against the declared Java/Kotlin
 * method parameters below (#520 — lightweight, high-accuracy SpEL parameter check).
 */
export function findInvalidSpelParamRefs(content: string): InvalidSpelParamWarning[] {
  if (!/#[A-Za-z_]/.test(content)) return [];
  const lines = content.split(/\r?\n/);
  const warnings: InvalidSpelParamWarning[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const code = rawLine.replace(/\/\/.*$/, '');
    const annM = SPEL_METHOD_ANN_START_RE.exec(code);
    if (!annM) continue;

    const annName = annM[1];
    const openParenIdx = annM.index + annM[0].length - 1;
    const argsOffset = openParenIdx + 1;

    // Extract balanced args respecting double-quoted strings (which contain parens like hasRole('ADMIN'))
    let depth = 0;
    let inStr = false;
    let argsEndIdx = code.length;
    for (let c = openParenIdx; c < code.length; c++) {
      const ch = code[c];
      if (ch === '"' && code[c - 1] !== '\\') {
        inStr = !inStr;
        continue;
      }
      if (!inStr) {
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            argsEndIdx = c;
            break;
          }
        }
      }
    }
    const argsStr = code.slice(argsOffset, argsEndIdx);

    // Extract only SpEL-bearing string literals (e.g., key/condition/unless on @Cache*, or positional on Security/Event)
    const spelSegments: Array<{ text: string; colStart: number }> = [];
    const isCacheAnn = annName === 'Cacheable' || annName === 'CacheEvict' || annName === 'CachePut';
    if (isCacheAnn) {
      const attrRe = /\b(?:key|condition|unless)\s*=\s*"([^"]*)"/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(argsStr)) !== null) {
        const strStart = argsOffset + am.index + am[0].indexOf('"') + 1;
        spelSegments.push({ text: am[1], colStart: strStart });
      }
    } else {
      const strRe = /"([^"]*)"/g;
      let sm: RegExpExecArray | null;
      while ((sm = strRe.exec(argsStr)) !== null) {
        spelSegments.push({ text: sm[1], colStart: argsOffset + sm.index + 1 });
      }
    }

    if (spelSegments.length === 0) continue;
    const params = extractMethodParamsBelow(lines, i);
    if (params.length === 0) continue;
    const paramSet = new Set(params);

    for (const seg of spelSegments) {
      // Mask single-quoted string literals `'...'` with spaces to preserve exact column offsets
      const masked = seg.text.replace(/'[^']*'/g, (m) => ' '.repeat(m.length));
      const refRe = /#([A-Za-z_][A-Za-z0-9_]*)/g;
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(masked)) !== null) {
        const refName = rm[1];
        if (SPEL_BUILTIN_VARS.has(refName)) continue;
        if (/^[pa]\d+$/.test(refName)) continue; // #p0, #a0 positional parameter syntax
        if (paramSet.has(refName)) continue;

        warnings.push({
          annotation: annName,
          paramName: refName,
          availableParams: params,
          line: i,
          startCol: seg.colStart + rm.index,
          endCol: seg.colStart + rm.index + refName.length + 1,
        });
      }
    }
  }

  return warnings;
}

