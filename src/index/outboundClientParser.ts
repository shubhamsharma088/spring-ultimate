import type * as vscode from 'vscode';
import type { SpringPropertyDef } from './yamlParser';

export interface OutboundClientMethod {
  httpMethod: string;
  path: string;
  methodName: string;
  apiVersion?: string;
  line: number;
}

export interface OutboundClientDef {
  kind: 'FeignClient' | 'HttpExchange' | 'RestClient' | 'WebClient' | 'RestTemplate';
  name: string;
  targetServiceOrUrl: string;
  enclosingClass: string;
  isLoadBalanced?: boolean;
  fallback?: string;
  configuration?: string;
  httpServiceGroup?: string;
  apiVersion?: string;
  methods: OutboundClientMethod[];
  uri: vscode.Uri;
  line: number;
}

export interface HttpServiceGroupDef {
  group: string;
  types: string[];
  basePackages: string[];
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface GatewayRouteDef {
  id: string;
  predicates: string[];
  filters: string[];
  targetUri: string;
  source: 'yaml' | 'java';
  uri: vscode.Uri;
  line: number;
}

export interface RefreshScopeBeanDef {
  className: string;
  memberName?: string;
  uri: vscode.Uri;
  line: number;
}

export interface ClientNoTimeoutWarning {
  clientKind: 'RestTemplate' | 'RestClient' | 'WebClient';
  expression: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface FileOutboundFacts {
  clients: OutboundClientDef[];
  httpServiceGroups: HttpServiceGroupDef[];
  gatewayRoutes: GatewayRouteDef[];
  refreshScopeBeans: RefreshScopeBeanDef[];
  noTimeoutWarnings: ClientNoTimeoutWarning[];
}

function stripLineComment(line: string): string {
  let inStr = false;
  let quote = '';
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

function extractNamedArg(args: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const m = args.match(new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`));
    if (m) return m[1];
    const clsM = args.match(new RegExp(`\\b${k}\\s*=\\s*([A-Za-z0-9_]+)\\.(?:class)`));
    if (clsM) return clsM[1];
  }
  const pos = args.trim().match(/^"([^"]*)"/);
  return pos ? pos[1] : undefined;
}

const EXCHANGE_METHODS: Record<string, string> = {
  GetExchange: 'GET',
  PostExchange: 'POST',
  PutExchange: 'PUT',
  DeleteExchange: 'DELETE',
  PatchExchange: 'PATCH',
  HttpExchange: 'HTTP',
  GetMapping: 'GET',
  PostMapping: 'POST',
  PutMapping: 'PUT',
  DeleteMapping: 'DELETE',
  PatchMapping: 'PATCH',
  RequestMapping: 'HTTP',
};

export function parseOutboundClientFacts(uri: vscode.Uri, content: string): FileOutboundFacts {
  const clients: OutboundClientDef[] = [];
  const httpServiceGroups: HttpServiceGroupDef[] = [];
  const gatewayRoutes: GatewayRouteDef[] = [];
  const refreshScopeBeans: RefreshScopeBeanDef[] = [];
  const noTimeoutWarnings: ClientNoTimeoutWarning[] = [];

  // O(1) fast-path exit: skip files with no outbound HTTP client, Gateway, or Cloud Refresh constructs
  if (
    !/(?:FeignClient|HttpExchange|GetExchange|PostExchange|PutExchange|DeleteExchange|PatchExchange|ImportHttpServices|HttpServiceGroupConfigurer|RestClient|WebClient|RestTemplate|RouteLocator|RefreshScope|LoadBalanced)/.test(
      content
    )
  ) {
    return { clients, httpServiceGroups, gatewayRoutes, refreshScopeBeans, noTimeoutWarnings };
  }

  const lines = content.split(/\r?\n/);
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;
  let inBlockComment = false;
  let activeDeclarativeClient: OutboundClientDef | undefined;
  let activeDeclarativeBasePath = '';
  let pendingFeign: { name: string; url: string; fallback?: string; config?: string; line: number } | undefined;
  let pendingHttpExchange: { basePath: string; apiVersion?: string; line: number } | undefined;
  let pendingLoadBalanced = false;
  let pendingMethodExchange: { httpMethod: string; path: string; apiVersion?: string; line: number } | undefined;

  const hasTimeoutConfigInFile =
    /\b(?:setConnectTimeout|setReadTimeout|connectTimeout|readTimeout|responseTimeout|ChannelOption\.CONNECT_TIMEOUT_MILLIS|ReadTimeoutHandler|SimpleClientHttpRequestFactory|JdkClientHttpRequestFactory|HttpComponentsClientHttpRequestFactory|ReactorClientHttpConnector|HttpClient\.create)\b/.test(
      content
    );

  // Track baseUrls per class for RestClient/WebClient
  let classBaseUrl = '';

  for (let i = 0; i < lines.length; i++) {
    let code = lines[i];
    if (inBlockComment) {
      const end = code.indexOf('*/');
      if (end < 0) continue;
      code = code.slice(end + 2);
      inBlockComment = false;
    }
    const sb = code.indexOf('/*');
    if (sb >= 0) {
      const eb = code.indexOf('*/', sb + 2);
      if (eb >= 0) code = code.slice(0, sb) + code.slice(eb + 2);
      else {
        code = code.slice(0, sb);
        inBlockComment = true;
      }
    }
    code = stripLineComment(code);
    const trimmed = code.trim();
    if (!trimmed) continue;

    // @RefreshScope
    if (/@RefreshScope\b/.test(trimmed)) {
      const next = lines.slice(i + 1, Math.min(lines.length, i + 4)).join(' ');
      const memM = next.match(/\b(?:class|interface|fun|[\w<>]+)\s+(\w+)\s*[({]/);
      refreshScopeBeans.push({
        className: currentClass,
        memberName: memM?.[1],
        uri,
        line: i,
      });
    }

    if (/@LoadBalanced\b/.test(trimmed)) {
      pendingLoadBalanced = true;
    }

    // @FeignClient
    const feignM = trimmed.match(/@FeignClient\s*\(([^)]*)\)/);
    if (feignM) {
      const args = feignM[1];
      const name = extractNamedArg(args, ['name', 'value']) || 'feign-client';
      const url = extractNamedArg(args, ['url']) || `service://${name}`;
      const fallback = extractNamedArg(args, ['fallback', 'fallbackFactory']);
      const config = extractNamedArg(args, ['configuration']);
      pendingFeign = { name, url, fallback, config, line: i };
    }

    // Spring Framework 7: @ImportHttpServices(group = "github", types = { GitHubClient.class })
    if (/@ImportHttpServices\b/.test(trimmed)) {
      const slice = lines.slice(i, Math.min(lines.length, i + 6)).join(' ');
      const impM = slice.match(/@ImportHttpServices\s*\(([^)]*)\)/);
      if (impM) {
        const args = impM[1];
        const group = extractNamedArg(args, ['group']) || 'default';
        const types: string[] = [];
        const typeRe = /([A-Za-z_]\w*)\.(?:class|java)/g;
        let tm: RegExpExecArray | null;
        while ((tm = typeRe.exec(args)) !== null) {
          types.push(tm[1]);
        }
        const basePackages: string[] = [];
        const pkgBlock = args.match(/\bbasePackages\s*=\s*(?:\{([^}]*)\}|"([^"]*)")/);
        if (pkgBlock) {
          const rawPkgs = pkgBlock[1] ?? `"${pkgBlock[2] ?? ''}"`;
          const strRe = /"([^"]+)"/g;
          let sm: RegExpExecArray | null;
          while ((sm = strRe.exec(rawPkgs)) !== null) basePackages.push(sm[1]);
        }
        httpServiceGroups.push({
          group,
          types,
          basePackages,
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    }

    // @HttpExchange (class or method level, including Framework 7 version = "...")
    const exAnnM = trimmed.match(
      /@(HttpExchange|GetExchange|PostExchange|PutExchange|DeleteExchange|PatchExchange|GetMapping|PostMapping|PutMapping|DeleteMapping|PatchMapping|RequestMapping)(?:\s*\(([^)]*)\))?/
    );
    if (exAnnM) {
      const annName = exAnnM[1];
      const args = exAnnM[2] ?? '';
      const pathVal = extractNamedArg(args, ['url', 'value', 'path']) ?? '';
      const apiVer = extractNamedArg(args, ['version']);
      if (annName === 'HttpExchange' && !activeDeclarativeClient) {
        pendingHttpExchange = { basePath: pathVal, apiVersion: apiVer, line: i };
      } else if (activeDeclarativeClient) {
        pendingMethodExchange = {
          httpMethod: EXCHANGE_METHODS[annName] || 'HTTP',
          path: pathVal,
          apiVersion: apiVer,
          line: i,
        };
      }
    }

    // Class / Interface declaration
    const clsM = trimmed.match(/\b(?:class|interface|object)\s+(\w+)/);
    if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      currentClass = clsM[1];
      classBaseUrl = '';
      activeDeclarativeClient = undefined;
      activeDeclarativeBasePath = '';

      if (pendingFeign) {
        activeDeclarativeClient = {
          kind: 'FeignClient',
          name: currentClass,
          targetServiceOrUrl: pendingFeign.url,
          enclosingClass: currentClass,
          fallback: pendingFeign.fallback,
          configuration: pendingFeign.config,
          methods: [],
          uri,
          line: pendingFeign.line,
        };
        clients.push(activeDeclarativeClient);
        pendingFeign = undefined;
      } else if (pendingHttpExchange) {
        activeDeclarativeBasePath = pendingHttpExchange.basePath;
        activeDeclarativeClient = {
          kind: 'HttpExchange',
          name: currentClass,
          targetServiceOrUrl: pendingHttpExchange.basePath || currentClass,
          enclosingClass: currentClass,
          apiVersion: pendingHttpExchange.apiVersion,
          methods: [],
          uri,
          line: pendingHttpExchange.line,
        };
        clients.push(activeDeclarativeClient);
        pendingHttpExchange = undefined;
      }
    }

    // Declarative client interface methods
    if (activeDeclarativeClient && pendingMethodExchange && !trimmed.startsWith('@') && trimmed.includes('(')) {
      const methM = trimmed.match(/\b(?:fun\s+)?(\w+)\s*\(/);
      if (methM) {
        const sub = pendingMethodExchange.path;
        const combined = activeDeclarativeBasePath
          ? `${activeDeclarativeBasePath.replace(/\/+$/, '')}/${sub.replace(/^\/+/, '')}`
          : sub || '/';
        activeDeclarativeClient.methods.push({
          httpMethod: pendingMethodExchange.httpMethod,
          path: combined,
          methodName: methM[1],
          apiVersion: pendingMethodExchange.apiVersion || activeDeclarativeClient.apiVersion,
          line: pendingMethodExchange.line,
        });
        pendingMethodExchange = undefined;
      }
    }

    // Track .baseUrl("...")
    const baseUrlM = trimmed.match(/\.baseUrl\s*\(\s*"([^"]+)"\s*\)/);
    if (baseUrlM) {
      classBaseUrl = baseUrlM[1];
    }

    // Imperative / Reactive client instantiations & outbound calls
    const clientCreationM = trimmed.match(
      /\b(new\s+RestTemplate\s*\(\s*\)|RestClient\s*\.\s*(?:create|builder)\s*\([^)]*\)|WebClient\s*\.\s*(?:create|builder)\s*\([^)]*\))/
    );
    if (clientCreationM) {
      const expr = clientCreationM[1];
      const kind: OutboundClientDef['kind'] = expr.includes('RestTemplate')
        ? 'RestTemplate'
        : expr.includes('RestClient')
          ? 'RestClient'
          : 'WebClient';
      const inlineUrl = expr.match(/"([^"]+)"/)?.[1] || classBaseUrl || `${kind} target`;
      clients.push({
        kind,
        name: `${currentClass} (${kind})`,
        targetServiceOrUrl: inlineUrl,
        enclosingClass: currentClass,
        isLoadBalanced: pendingLoadBalanced || undefined,
        methods: [],
        uri,
        line: i,
      });
      pendingLoadBalanced = false;

      // Check for unconfigured timeouts on default client creation
      const windowSlice = lines.slice(i, Math.min(lines.length, i + 10)).join(' ');
      const hasLocalTimeout =
        /\b(?:requestFactory|clientConnector|connectTimeout|readTimeout|responseTimeout|SimpleClientHttpRequestFactory|JdkClientHttpRequestFactory|HttpClient)\b/.test(
          windowSlice
        );
      if (!hasLocalTimeout && !hasTimeoutConfigInFile) {
        noTimeoutWarnings.push({
          clientKind: kind,
          expression: expr,
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    }

    // Outbound .uri("http..." or "/...") calls on RestClient / WebClient / RestTemplate
    const uriCallM = trimmed.match(
      /\.(uri|getForObject|getForEntity|postForObject|postForEntity|exchange|put|delete)\s*\(\s*"([^"]+)"/
    );
    if (uriCallM && /\b(?:restClient|webClient|restTemplate|client)\b/i.test(lines.slice(Math.max(0, i - 3), i + 1).join(' '))) {
      const target = uriCallM[2];
      const fullTarget =
        /^https?:\/\//i.test(target) || !classBaseUrl
          ? target
          : `${classBaseUrl.replace(/\/+$/, '')}/${target.replace(/^\/+/, '')}`;
      const snippet = lines.slice(Math.max(0, i - 3), i + 1).join(' ');
      const clientKind: OutboundClientDef['kind'] = /webClient/i.test(snippet)
        ? 'WebClient'
        : /restTemplate/i.test(snippet)
          ? 'RestTemplate'
          : 'RestClient';
      const httpVerb =
        /\.post\s*\(|postFor/i.test(snippet)
          ? 'POST'
          : /\.put\s*\(/i.test(snippet)
            ? 'PUT'
            : /\.delete\s*\(/i.test(snippet)
              ? 'DELETE'
              : /\.patch\s*\(/i.test(snippet)
                ? 'PATCH'
                : 'GET';

      let existing = clients.find(
        (c) => c.enclosingClass === currentClass && c.kind === clientKind
      );
      if (!existing) {
        existing = {
          kind: clientKind,
          name: `${currentClass} (${clientKind})`,
          targetServiceOrUrl: classBaseUrl || fullTarget,
          enclosingClass: currentClass,
          methods: [],
          uri,
          line: i,
        };
        clients.push(existing);
      }
      if (!existing.methods.some((m) => m.path === fullTarget && m.httpMethod === httpVerb)) {
        existing.methods.push({
          httpMethod: httpVerb,
          path: fullTarget,
          methodName: uriCallM[1],
          line: i,
        });
      }
    }

    // Spring Cloud Gateway Java RouteLocator: .route("id", r -> r.path("/...").uri("..."))
    const routeM = trimmed.match(/\.route\s*\(\s*(?:"([^"]+)"\s*,\s*)?/);
    if (routeM && /RouteLocator/.test(content)) {
      const routeChunk = lines.slice(i, Math.min(lines.length, i + 8)).join(' ');
      const pathM = routeChunk.match(/\.path\s*\(\s*"([^"]+)"/);
      const uriM = routeChunk.match(/\.uri\s*\(\s*"([^"]+)"/);
      if (pathM || uriM) {
        const filters = [...routeChunk.matchAll(/\.filters\s*\([^)]*\.(\w+)\s*\(/g)].map((m) => m[1]);
        gatewayRoutes.push({
          id: routeM[1] || `route-${gatewayRoutes.length + 1}`,
          predicates: pathM ? [`Path=${pathM[1]}`] : [],
          filters,
          targetUri: uriM ? uriM[1] : '(dynamic)',
          source: 'java',
          uri,
          line: i,
        });
      }
    }
  }

  return {
    clients,
    httpServiceGroups,
    gatewayRoutes,
    refreshScopeBeans,
    noTimeoutWarnings,
  };
}

export function parseGatewayRoutesFromProperties(props: SpringPropertyDef[]): GatewayRouteDef[] {
  const byIdx = new Map<
    string,
    { id?: string; uri?: string; predicates: string[]; filters: string[]; fileUri: vscode.Uri; line: number }
  >();

  for (const p of props) {
    const m = p.key.match(/^spring\.cloud\.gateway\.(?:mvc\.)?routes\[(\d+)\]\.(.+)$/);
    if (!m) continue;
    const idx = m[1];
    const sub = m[2];
    const entry = byIdx.get(idx) ?? {
      predicates: [],
      filters: [],
      fileUri: p.uri,
      line: p.line,
    };
    if (sub === 'id') entry.id = p.rawValue;
    else if (sub === 'uri') entry.uri = p.rawValue;
    else if (sub.startsWith('predicates')) entry.predicates.push(p.rawValue);
    else if (sub.startsWith('filters')) entry.filters.push(p.rawValue);
    byIdx.set(idx, entry);
  }

  const out: GatewayRouteDef[] = [];
  for (const [idx, e] of byIdx.entries()) {
    if (!e.uri && e.predicates.length === 0) continue;
    out.push({
      id: e.id || `gateway-route-${idx}`,
      predicates: e.predicates.filter(Boolean),
      filters: e.filters.filter(Boolean),
      targetUri: e.uri || '(unspecified)',
      source: 'yaml',
      uri: e.fileUri,
      line: e.line,
    });
  }
  return out;
}
