/**
 * Pure Spring Security Endpoint Access Matrix analyzer.
 * Parses `SecurityFilterChain` `requestMatchers(...)` / `antMatchers(...)` rules in order,
 * matches indexed HTTP endpoints (first-match-wins), and detects unreachable matcher rules
 * and unintentionally public mutating endpoints.
 */

export type SecurityAccessKind = 'PUBLIC' | 'AUTHENTICATED' | 'ROLE' | 'DENY' | 'UNMATCHED';

export interface SecurityMatcherRule {
  order: number;
  httpMethod?: string;
  patterns: string[];
  isAnyRequest: boolean;
  access: SecurityAccessKind;
  accessDetail: string;
  sourceClass: string;
  uri: string;
  line: number;
}

export interface EndpointAccessRow {
  httpMethod: string;
  path: string;
  controllerClass: string;
  methodName: string;
  access: SecurityAccessKind;
  accessDetail: string;
  matchedRule?: SecurityMatcherRule;
  riskWarning?: string;
  uri: string;
  line: number;
}

export interface SecurityAccessMatrix {
  rules: SecurityMatcherRule[];
  endpoints: EndpointAccessRow[];
  unreachableRules: Array<{ rule: SecurityMatcherRule; shadowedBy: SecurityMatcherRule }>;
  publicMutatingCount: number;
}

/**
 * Matches an Ant/Spring PathPattern (supports `**`, `*`, `?`, and `{pathVar}`) against a concrete endpoint path.
 */
export function matchSpringPathPattern(pattern: string, endpointPath: string): boolean {
  const normPat = pattern.trim().replace(/\/+$/, '') || '/';
  const normPath = endpointPath.trim().replace(/\/+$/, '') || '/';
  if (normPat === '/**' || normPat === '/*' && !normPath.slice(1).includes('/')) return true;
  if (normPat === normPath) return true;

  // Convert Spring Ant/PathPattern to anchored RegExp
  let regexStr = '^';
  let i = 0;
  while (i < normPat.length) {
    if (normPat.slice(i, i + 3) === '/**') {
      regexStr += '(?:/.*)?';
      i += 3;
    } else if (normPat.slice(i, i + 2) === '**') {
      regexStr += '.*';
      i += 2;
    } else if (normPat[i] === '*') {
      regexStr += '[^/]*';
      i++;
    } else if (normPat[i] === '?') {
      regexStr += '[^/]';
      i++;
    } else if (normPat[i] === '{') {
      const close = normPat.indexOf('}', i);
      if (close > i) {
        regexStr += '[^/]+';
        i = close + 1;
      } else {
        regexStr += '\\{';
        i++;
      }
    } else {
      regexStr += normPat[i].replace(/[.+^$|()[\]\\]/g, '\\$&');
      i++;
    }
  }
  regexStr += '$';
  // Also normalize endpoint `{id}` segments to sample token `var` so `/api/orders/{id}` matches `/api/orders/*`
  const concretePath = normPath.replace(/\{[^}]+\}/g, 'sample');
  try {
    return new RegExp(regexStr).test(concretePath);
  } catch {
    return false;
  }
}

function classifyAccessExpr(expr: string): { access: SecurityAccessKind; detail: string } {
  if (/\.permitAll\s*\(\s*\)/.test(expr)) return { access: 'PUBLIC', detail: 'permitAll()' };
  if (/\.anonymous\s*\(\s*\)/.test(expr)) return { access: 'PUBLIC', detail: 'anonymous()' };
  if (/\.denyAll\s*\(\s*\)/.test(expr)) return { access: 'DENY', detail: 'denyAll()' };
  const roleM = expr.match(/\.has(?:Any)?(?:Role|Authority)\s*\(([^)]+)\)/);
  if (roleM) {
    const roles = roleM[1].replace(/["'\s]/g, '');
    return { access: 'ROLE', detail: `ROLE(${roles})` };
  }
  const accessM = expr.match(/\.access\s*\(([^)]+)\)/);
  if (accessM) {
    return { access: 'AUTHENTICATED', detail: `access(${accessM[1].trim().slice(0, 32)})` };
  }
  if (/\.(?:authenticated|fullyAuthenticated|rememberMe)\s*\(\s*\)/.test(expr)) {
    const m = expr.match(/\.(authenticated|fullyAuthenticated|rememberMe)\s*\(/);
    return { access: 'AUTHENTICATED', detail: `${m ? m[1] : 'authenticated'}()` };
  }
  return { access: 'AUTHENTICATED', detail: expr.trim().slice(0, 40) };
}

const MATCHER_LINE_RE =
  /(?:requestMatchers|pathMatchers|antMatchers|mvcMatchers|regexMatchers|anyRequest|anyExchange)\s*\(|\bauthorize\s*\(/;

/**
 * Extracts ordered Spring Security matcher rules across Spring Security 4.x–7.x
 * (Servlet `requestMatchers`/`antMatchers`/`mvcMatchers`/`regexMatchers`/`anyRequest`
 * and WebFlux `pathMatchers`/`anyExchange`, including `PathPatternRequestMatcher` / `AntPathRequestMatcher`).
 */
export function parseSecurityMatcherRules(
  source: string,
  sourceClass: string,
  uri: string
): SecurityMatcherRule[] {
  if (!MATCHER_LINE_RE.test(source)) {
    return [];
  }

  const rules: SecurityMatcherRule[] = [];
  const lines = source.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    // Combine up to 5 lines for fluent multiline chains across Servlet & WebFlux DSLs
    const line = lines[i];
    if (!MATCHER_LINE_RE.test(line)) continue;
    const snippet = lines.slice(i, Math.min(lines.length, i + 5)).join(' ');

    const anyM = snippet.match(/\.(?:anyRequest|anyExchange)\s*\(\s*\)\s*(\.[a-zA-Z]+\s*\([^)]*\))/);
    if (anyM && /\b(?:anyRequest|anyExchange)\s*\(/.test(line)) {
      const { access, detail } = classifyAccessExpr(anyM[1]);
      rules.push({
        order: rules.length,
        patterns: ['/**'],
        isAnyRequest: true,
        access,
        accessDetail: detail,
        sourceClass,
        uri,
        line: i,
      });
      continue;
    }

    // Kotlin Spring Security DSL: `authorize("/api/**", permitAll)` / `authorize(anyRequest, authenticated)`
    const ktAuthM = line.match(/\bauthorize\s*\((.+)\)\s*$/);
    if (ktAuthM && !/\.\s*authorize\s*\(/.test(line)) {
      const argsStr = ktAuthM[1].trim();
      const commaIdx = argsStr.lastIndexOf(',');
      if (commaIdx > 0) {
        const left = argsStr.slice(0, commaIdx).trim();
        const right = argsStr.slice(commaIdx + 1).trim();
        const normalizedRight = right.startsWith('.') ? right : `.${right}${right.includes('(') ? '' : '()'}`;
        const { access, detail } = classifyAccessExpr(normalizedRight);
        if (/\b(?:anyRequest|anyExchange)\b/.test(left)) {
          rules.push({
            order: rules.length,
            patterns: ['/**'],
            isAnyRequest: true,
            access,
            accessDetail: detail,
            sourceClass,
            uri,
            line: i,
          });
          continue;
        }
        const ktMethodM = left.match(/HttpMethod\.([A-Z]+)/);
        const ktPatterns: string[] = [];
        const ktStrRe = /"([^"]+)"/g;
        let ksm: RegExpExecArray | null;
        while ((ksm = ktStrRe.exec(left)) !== null) ktPatterns.push(ksm[1]);
        if (ktPatterns.length > 0) {
          rules.push({
            order: rules.length,
            httpMethod: ktMethodM?.[1],
            patterns: ktPatterns,
            isAnyRequest: false,
            access,
            accessDetail: detail,
            sourceClass,
            uri,
            line: i,
          });
          continue;
        }
      }
    }

    // Support nested matcher builders like requestMatchers(PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.POST, "/api/**"))
    const callStart = line.search(/\.(?:requestMatchers|pathMatchers|antMatchers|mvcMatchers|regexMatchers)\s*\(/);
    if (callStart < 0) continue;
    const openIdx = snippet.indexOf('(', callStart);
    if (openIdx < 0) continue;
    let depth = 0;
    let closeIdx = -1;
    for (let k = openIdx; k < snippet.length; k++) {
      if (snippet[k] === '(') depth++;
      else if (snippet[k] === ')') {
        depth--;
        if (depth === 0) {
          closeIdx = k;
          break;
        }
      }
    }
    if (closeIdx < 0) continue;
    const argsRaw = snippet.slice(openIdx + 1, closeIdx);
    const afterClose = snippet.slice(closeIdx + 1);
    const accessCallM = afterClose.match(/^\s*(\.[a-zA-Z]+\s*\([^)]*\))/);
    if (!accessCallM) continue;
    const accessCall = accessCallM[1];

    const methodM = argsRaw.match(/HttpMethod\.([A-Z]+)/);
    const httpMethod = methodM?.[1];
    const patterns: string[] = [];
    const strRe = /"([^"]+)"/g;
    let sm: RegExpExecArray | null;
    while ((sm = strRe.exec(argsRaw)) !== null) {
      patterns.push(sm[1]);
    }
    if (patterns.length === 0) continue;

    const { access, detail } = classifyAccessExpr(accessCall);
    rules.push({
      order: rules.length,
      httpMethod,
      patterns,
      isAnyRequest: false,
      access,
      accessDetail: detail,
      sourceClass,
      uri,
      line: i,
    });
  }

  return rules;
}

/**
 * Builds the complete Spring Security Endpoint Access Matrix from parsed rules and endpoints.
 */
export function buildSecurityAccessMatrix(
  rules: SecurityMatcherRule[],
  endpoints: Array<{
    httpMethod: string;
    path: string;
    controllerClass: string;
    methodName: string;
    uri: string;
    line: number;
  }>
): SecurityAccessMatrix {
  // Detect unreachable rules placed AFTER an `anyRequest()` rule in the same class
  const unreachableRules: Array<{ rule: SecurityMatcherRule; shadowedBy: SecurityMatcherRule }> = [];
  const firstAnyByClass = new Map<string, SecurityMatcherRule>();
  for (const r of rules) {
    const prevAny = firstAnyByClass.get(r.sourceClass);
    if (prevAny) {
      unreachableRules.push({ rule: r, shadowedBy: prevAny });
    } else if (r.isAnyRequest) {
      firstAnyByClass.set(r.sourceClass, r);
    }
  }

  const rows: EndpointAccessRow[] = [];
  let publicMutatingCount = 0;

  for (const ep of endpoints) {
    let matched: SecurityMatcherRule | undefined;
    for (const r of rules) {
      if (r.httpMethod && r.httpMethod !== ep.httpMethod.toUpperCase()) continue;
      if (r.isAnyRequest || r.patterns.some((p) => matchSpringPathPattern(p, ep.path))) {
        matched = r;
        break;
      }
    }

    const access: SecurityAccessKind = matched ? matched.access : rules.length > 0 ? 'AUTHENTICATED' : 'UNMATCHED';
    const accessDetail = matched
      ? matched.accessDetail
      : rules.length > 0
        ? 'Default (authenticated)'
        : 'No SecurityFilterChain rules detected';

    let riskWarning: string | undefined;
    const isMutating = /^(?:POST|PUT|PATCH|DELETE)$/i.test(ep.httpMethod);
    const isLikelyAuthRoute = /\/(?:login|logout|auth|token|register|signup|webhook|health|public)/i.test(ep.path);
    if (access === 'PUBLIC' && isMutating && !isLikelyAuthRoute) {
      publicMutatingCount++;
      riskWarning = `Mutating ${ep.httpMethod} endpoint matched by permitAll() — verify this route is intentionally public.`;
    }

    rows.push({
      httpMethod: ep.httpMethod,
      path: ep.path,
      controllerClass: ep.controllerClass,
      methodName: ep.methodName,
      access,
      accessDetail,
      matchedRule: matched,
      riskWarning,
      uri: ep.uri,
      line: ep.line,
    });
  }

  return { rules, endpoints: rows, unreachableRules, publicMutatingCount };
}
