import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { SpringEndpoint } from '../index/javaParser';
import { LIB_CATEGORY_META, SAMPLE_STACK_TRACES } from '../index/javaLibCatalog';
import {
  buildBeanLifecycleSummaries,
  buildRequestPipelineModel,
  CURATED_INTERVIEW_QUESTIONS,
  generateWorkspaceInterviewQuestions,
  INTERVIEW_CATEGORIES,
  JVM_INTERNALS_LABS,
  SPRING_BEAN_LIFECYCLE_STAGES,
  WorkspaceInterviewSnapshot,
} from './interviewPrepCatalog';
import {
  ENV_KEY,
  EnvStore,
  HISTORY_KEY,
  HistoryEntry,
  HttpPayload,
  RequestHeader,
  RunnerMode,
} from './workbenchTypes';

interface AnnotationGuideItem {
  name: string;
  role: string;
  plainEnglish: string;
  exampleUri?: string;
  exampleLine?: number;
  count: number;
}

const ANNOTATION_EXPLANATIONS: Array<{ name: string; role: string; plainEnglish: string }> = [
  { name: '@SpringBootApplication', role: 'App Entrypoint', plainEnglish: 'Starts Spring Boot: auto-configuration, component scan, and embedded web server.' },
  { name: '@RestController', role: 'HTTP Entry', plainEnglish: 'HTTP controller whose return values serialize automatically to JSON via Jackson.' },
  { name: '@Service', role: 'Business Bean', plainEnglish: 'Singleton business-logic bean registered in the Spring IoC Container.' },
  { name: '@Component', role: 'General Bean', plainEnglish: 'Generic stereotype managed as a singleton bean by Spring.' },
  { name: '@Repository', role: 'Data Access', plainEnglish: 'Persistence bean with automatic SQL/JPA to DataAccessException translation.' },
  { name: '@Configuration', role: 'Bean Factory', plainEnglish: 'Java config class hosting @Bean factory methods.' },
  { name: '@Bean', role: 'Explicit Bean', plainEnglish: 'Registers the method return value as a managed Spring bean at startup.' },
  { name: '@RequestMapping', role: 'Route Prefix', plainEnglish: 'Maps a base HTTP URL path onto a controller class or handler method.' },
  { name: '@GetMapping / @PostMapping / @PutMapping', role: 'HTTP Handler', plainEnglish: 'Binds an HTTP verb + URL path to a controller method.' },
  { name: '@RequestBody', role: 'JSON Binder', plainEnglish: 'Deserializes the HTTP JSON body into a Java/Kotlin parameter via Jackson.' },
  { name: '@RequestParam / @PathVariable', role: 'URL Binder', plainEnglish: 'Extracts query params (?k=v) or URL path segments (/items/{id}) into arguments.' },
  { name: '@Value / @ConfigurationProperties', role: 'Config Injection', plainEnglish: 'Binds properties from application*.yml / .properties / env vars into beans.' },
];

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function defaultEnvStore(baseUrl: string): EnvStore {
  return {
    active: 'local',
    envs: {
      local: { baseUrl, token: '' },
      docker: { baseUrl: 'http://localhost:8080', token: '' },
      staging: { baseUrl: 'https://staging.example.com', token: '' },
    },
  };
}

export function interpolateTemplate(input: string, vars: Record<string, string>): string {
  return input.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, name: string) =>
    vars[name] !== undefined ? vars[name] : `{{${name}}}`
  );
}

export function buildHttpPayload(
  context: vscode.ExtensionContext,
  index: SpringIndex,
  endpoint: SpringEndpoint | undefined,
  mode: RunnerMode,
  graphqlQuery?: string
): HttpPayload {
  const baseUrl = index.getBaseUrl();
  const history = context.workspaceState.get<HistoryEntry[]>(HISTORY_KEY, []);
  const envStore = context.workspaceState.get<EnvStore>(ENV_KEY) ?? defaultEnvStore(baseUrl);
  if (!envStore.envs.local) {
    envStore.envs.local = { baseUrl, token: '' };
  } else if (!envStore.envs.local.baseUrl) {
    envStore.envs.local.baseUrl = baseUrl;
  }

  if (graphqlQuery) {
    return {
      mode: 'single',
      method: 'POST',
      url: `${baseUrl}/graphql`,
      headers: [
        { key: 'Accept', value: 'application/json' },
        { key: 'Content-Type', value: 'application/json' },
      ],
      body: JSON.stringify({ query: graphqlQuery, variables: {} }, null, 2),
      endpointLabel: endpoint ? `GraphQL: ${endpoint.controllerClass}.${endpoint.methodName}()` : 'GraphQL Query',
      history,
      envStore,
    };
  }

  if (!endpoint) {
    return {
      mode,
      method: 'GET',
      url: `${baseUrl}/actuator/health`,
      headers: [{ key: 'Accept', value: 'application/json' }],
      body: '',
      endpointLabel: 'Ad-hoc Request',
      history,
      envStore,
    };
  }

  let resolvedPath = endpoint.path;
  for (const p of endpoint.params.filter((x) => x.kind === 'path')) {
    resolvedPath = resolvedPath.replace(`{${p.name}}`, p.defaultValue || `sample-${p.name}`);
  }

  const queryParts = endpoint.params
    .filter((x) => x.kind === 'query')
    .map((x) => `${encodeURIComponent(x.name)}=${encodeURIComponent(x.defaultValue || 'sample')}`);

  const url = `${baseUrl}${resolvedPath}${queryParts.length > 0 ? '?' + queryParts.join('&') : ''}`;
  const headers: RequestHeader[] = [
    {
      key: 'Accept',
      value: mode === 'sse' ? 'text/event-stream' : 'application/json',
    },
  ];
  for (const h of endpoint.params.filter((x) => x.kind === 'header')) {
    headers.push({ key: h.name, value: h.defaultValue || '' });
  }

  let body = '';
  if (endpoint.requestBodyType) {
    headers.push({ key: 'Content-Type', value: 'application/json' });
    const sample = index.generateSampleJsonForType(endpoint.requestBodyType);
    body = JSON.stringify(sample, null, 2);
  }

  return {
    mode,
    method: endpoint.httpMethod,
    url,
    headers,
    body,
    endpointLabel: `${endpoint.controllerClass}.${endpoint.methodName}()`,
    history,
    envStore,
  };
}

function computeCreationOrder(index: SpringIndex) {
  const graph = index.getBeanDependencyGraph();
  const depMap = new Map<string, string[]>();
  for (const n of graph.nodes) depMap.set(n.typeName, []);
  for (const e of graph.edges) {
    const list = depMap.get(e.from);
    if (list && !list.includes(e.to)) list.push(e.to);
  }
  const remaining = new Map(graph.nodes.map((n) => [n.typeName, n]));
  const created = new Set<string>();
  const ordered: Array<{
    step: number;
    beanName: string;
    typeName: string;
    stereotype: string;
    dependsOn: string[];
    uri: string;
    line: number;
    col: number;
  }> = [];
  let step = 1;
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((n) =>
      (depMap.get(n.typeName) ?? []).every((dep) => created.has(dep) || !remaining.has(dep))
    );
    const batch = ready.length > 0 ? ready : [[...remaining.values()][0]];
    for (const b of batch) {
      ordered.push({
        step: step++,
        beanName: b.beanName,
        typeName: b.typeName,
        stereotype: b.stereotype,
        dependsOn: depMap.get(b.typeName) ?? [],
        uri: b.uri.toString(),
        line: b.line,
        col: b.col,
      });
      created.add(b.typeName);
      remaining.delete(b.typeName);
    }
  }
  return ordered;
}

function buildAnnotationGuide(index: SpringIndex): AnnotationGuideItem[] {
  const beans = index.getBeans();
  const endpoints = index.getEndpoints();
  const apps = index.getSpringBootApps();
  const propUsages = index.getAllPropertyUsages();

  return ANNOTATION_EXPLANATIONS.map((item) => {
    let count: number;
    let uri: vscode.Uri | undefined;
    let line: number | undefined;
    if (item.name === '@SpringBootApplication') {
      count = apps.length; uri = apps[0]?.uri; line = apps[0]?.line;
    } else if (item.name === '@GetMapping / @PostMapping / @PutMapping') {
      count = endpoints.length; uri = endpoints[0]?.uri; line = endpoints[0]?.line;
    } else if (item.name === '@RequestMapping') {
      const ctrls = beans.filter((b) => b.stereotype === 'RestController' || b.stereotype === 'Controller');
      count = ctrls.length; uri = ctrls[0]?.uri; line = ctrls[0]?.line;
    } else if (item.name === '@RequestBody') {
      const eps = endpoints.filter((e) => Boolean(e.requestBodyType));
      count = eps.length; uri = eps[0]?.uri; line = eps[0]?.methodLine;
    } else if (item.name === '@RequestParam / @PathVariable') {
      const eps = endpoints.filter((e) => e.params.some((p) => p.kind === 'query' || p.kind === 'path'));
      count = eps.length; uri = eps[0]?.uri; line = eps[0]?.methodLine;
    } else if (item.name === '@Value / @ConfigurationProperties') {
      count = propUsages.length; uri = propUsages[0]?.uri; line = propUsages[0]?.line;
    } else {
      const stereo = item.name.slice(1);
      const matched = beans.filter((b) => b.stereotype === stereo);
      count = matched.length; uri = matched[0]?.uri; line = matched[0]?.line;
    }
    return { ...item, count, exampleUri: uri?.toString(), exampleLine: line };
  });
}

function traceDownstreamChain(index: SpringIndex, controllerClass: string) {
  const graph = index.getBeanDependencyGraph();
  const beanByName = new Map(graph.nodes.map((n) => [n.typeName, n]));
  const start = beanByName.get(controllerClass);
  if (!start) return [];
  const chain = [
    { typeName: start.typeName, stereotype: start.stereotype, hop: 0, uri: start.uri.toString(), line: start.line, col: start.col },
  ];
  const visited = new Set([start.typeName]);
  const queue = [{ name: start.typeName, hop: 0 }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.hop >= 3) continue;
    for (const e of graph.edges) {
      if (e.from === cur.name && !visited.has(e.to)) {
        const target = beanByName.get(e.to);
        if (!target) continue;
        visited.add(e.to);
        chain.push({
          typeName: target.typeName,
          stereotype: target.stereotype,
          hop: cur.hop + 1,
          uri: target.uri.toString(),
          line: target.line,
          col: target.col,
        });
        queue.push({ name: target.typeName, hop: cur.hop + 1 });
      }
    }
  }
  return chain;
}

export function buildVisualizerState(index: SpringIndex) {
  const beans = index.getBeans();
  const endpoints = index.getEndpoints();
  const apps = index.getSpringBootApps();
  const composeServices = index.getComposeFiles().flatMap((cf) => cf.services);
  const cm = index.getConcurrencyModel();
  const mm = index.getSpringMagicModel();
  const wp = index.getWebPipelineModel();
  const ob = index.getOutboundModel();
  const msg = index.getMessagingModel();
  const migrations = index.getMigrations();
  const batch = index.getBatchModel();
  const gql = index.getGraphQlModel();
  const grpc = index.getGrpcModel();
  const ai = index.getSpringAiModel();
  const testAudit = index.getTestContextAudit();
  const modulith = index.getModulithAudit();

  const controllers = beans.filter((b) => b.stereotype === 'RestController' || b.stereotype === 'Controller');
  const services = beans.filter((b) => b.stereotype === 'Service' || b.stereotype === 'Component');
  const infraBeans = beans.filter(
    (b) => b.stereotype === 'Repository' || b.stereotype === 'Configuration' || b.stereotype === 'Bean'
  );

  const featureStatus = index.getFeatureStatus();
  const activeFeatures = Object.fromEntries(featureStatus.map((f) => [f.key, f.active])) as Record<string, boolean>;
  const autoBeans = index.getAutoCreatedBeans();
  const autoBeanRows = autoBeans.map((ab) => {
    const consumers = index.getConsumersOfAutoBean(ab);
    return {
      beanName: ab.beanName,
      typeName: ab.typeName,
      fqn: ab.fqn,
      origin: 'auto' as const,
      source: ab.source,
      autoConfigClass: ab.autoConfigClass,
      starterHint: ab.starterHint,
      scope: ab.scope,
      category: ab.category,
      description: ab.description,
      configUri: ab.configUri || '',
      configLine: ab.configLine ?? 0,
      consumers: consumers.map((c) => ({
        enclosingClass: c.enclosingClass,
        field: c.fieldOrParamName,
        uri: c.uri.toString(),
        line: c.line,
      })),
    };
  });

  return {
    type: 'visualizerState',
    features: featureStatus,
    activeFeatures,
    summary: {
      appName: index.resolveProperty('spring.application.name') || apps[0]?.className || 'Spring Boot App',
      mainClass: apps[0]?.className || 'MainApplication',
      mainUri: apps[0]?.uri.toString() || '',
      mainLine: apps[0]?.line ?? 0,
      baseUrl: index.getBaseUrl(),
      actuatorUrl: index.getActuatorBaseUrl(),
      activeProfile: index.getActiveProfile(),
      profiles: index.getAvailableProfiles(),
      port: index.resolveProperty('server.port') || '8080',
      virtualThreads: cm.virtualThreadsEnabled,
      isWebFlux: wp.isWebFlux,
      activeModule: index.getActiveModuleLabel() || '',
      moduleCount: index.getAvailableModules().length,
      beanCount: beans.length,
      autoBeanCount: autoBeans.length,
      hasLiveBeans: index.hasLiveRuntimeBeans(),
      endpointCount: endpoints.length,
      propertyCount: index.getLeafProperties().length,
      dockerServices: composeServices.map((s) => ({ name: s.name, ports: s.hostPorts })),
    },
    asyncTriggers: index.getAsyncTriggers().map((t) => ({
      label: `@${t.annotation}(${t.detail}) -> ${t.enclosingClass}`,
      uri: t.uri.toString(),
      line: t.line,
    })),
    layers: {
      controllers: controllers.map((b) => ({
        name: b.typeName,
        uri: b.uri.toString(),
        line: b.line,
        col: b.col,
        endpointCount: endpoints.filter((e) => e.controllerClass === b.typeName).length,
      })),
      services: services.map((b) => ({ name: b.typeName, uri: b.uri.toString(), line: b.line, col: b.col })),
      infra: infraBeans.map((b) => ({
        name: b.typeName,
        stereotype: b.stereotype,
        uri: b.uri.toString(),
        line: b.line,
        col: b.col,
      })),
    },
    endpoints: endpoints.map((ep) => ({
      id: ep.id,
      method: ep.httpMethod,
      path: ep.path,
      fullUrl: `${index.getBaseUrl()}${ep.path}`,
      controllerClass: ep.controllerClass,
      methodName: ep.methodName,
      isReactive: Boolean(ep.isReactive),
      uri: ep.uri.toString(),
      line: ep.line,
      params: ep.params,
      sampleBody: ep.requestBodyType
        ? JSON.stringify(index.generateSampleJsonForType(ep.requestBodyType), null, 2)
        : '',
      chain: traceDownstreamChain(index, ep.controllerClass),
    })),
    creationOrder: computeCreationOrder(index),
    autoBeans: autoBeanRows,
    annotationGuide: buildAnnotationGuide(index),
    magic: {
      activeProfile: mm.activeProfile,
      conditions: mm.conditions.map((c) => ({
        kind: c.kind,
        targetClass: c.targetClass,
        targetMember: c.targetMember,
        expression: c.expression,
        status: c.status,
        reason: c.reason,
        uri: c.uri.toString(),
        line: c.line,
      })),
      securityRules: mm.securityRules.map((s) => ({
        kind: s.kind,
        pattern: s.pattern,
        access: s.access,
        enclosingClass: s.enclosingClass,
        uri: s.uri.toString(),
        line: s.line,
      })),
      entities: mm.entities.map((e) => ({
        entityName: e.entityName,
        storeKind: e.storeKind,
        tableName: e.tableName,
        relations: e.relations,
        uri: e.uri.toString(),
        line: e.line,
      })),
      jpaQueries: mm.jpaQueries.map((q) => ({
        kind: q.kind,
        detail: q.detail,
        enclosingClass: q.enclosingClass,
        uri: q.uri.toString(),
        line: q.line,
      })),
      derivedQueries: mm.derivedQueries.map((dq) => ({
        repositoryName: dq.repositoryName,
        methodName: dq.methodName,
        breakdown: dq.breakdown,
        uri: dq.uri.toString(),
        line: dq.line,
      })),
      cacheOps: mm.cacheOps.map((co) => ({
        kind: co.kind,
        cacheNames: co.cacheNames,
        spelKey: co.spelKey,
        enclosingClass: co.enclosingClass,
        memberName: co.memberName,
        uri: co.uri.toString(),
        line: co.line,
      })),
      cacheInsights: mm.cacheInsights,
      deepTxWarnings: mm.deepTxWarnings.map((w) => ({
        kind: w.kind,
        annotation: w.annotation,
        enclosingClass: w.enclosingClass,
        methodName: w.methodName,
        detail: w.detail,
        uri: w.uri.toString(),
        line: w.line,
      })),
      jpaInsights: mm.jpaInsights,
    },
    webPipeline: {
      isWebFlux: wp.isWebFlux,
      middlewares: wp.middlewares.map((mw) => ({
        kind: mw.kind,
        className: mw.className,
        order: mw.order,
        orderExpr: mw.orderExpr,
        urlPatterns: mw.urlPatterns,
        uri: mw.uri.toString(),
        line: mw.line,
      })),
      exceptionHandlers: wp.exceptionHandlers.map((eh) => ({
        adviceClass: eh.adviceClass,
        methodName: eh.methodName,
        handledExceptions: eh.handledExceptions,
        httpStatus: eh.httpStatus,
        returnsProblemDetail: eh.returnsProblemDetail,
        uri: eh.uri.toString(),
        line: eh.line,
      })),
      webSockets: wp.webSockets.map((ws) => ({
        kind: ws.kind,
        destination: ws.destination,
        sendTo: ws.sendTo,
        enclosingClass: ws.enclosingClass,
        methodName: ws.methodName,
        uri: ws.uri.toString(),
        line: ws.line,
      })),
    },
    outbound: {
      clients: ob.clients.map((c) => ({
        kind: c.kind,
        name: c.name,
        targetServiceOrUrl: c.targetServiceOrUrl,
        enclosingClass: c.enclosingClass,
        isLoadBalanced: Boolean(c.isLoadBalanced),
        fallback: c.fallback,
        methods: c.methods,
        uri: c.uri.toString(),
        line: c.line,
      })),
      gatewayRoutes: ob.gatewayRoutes.map((r) => ({
        id: r.id,
        predicates: r.predicates,
        filters: r.filters,
        targetUri: r.targetUri,
        source: r.source,
        uri: r.uri.toString(),
        line: r.line,
      })),
      refreshScopeBeans: ob.refreshScopeBeans.map((rs) => ({
        className: rs.className,
        memberName: rs.memberName,
        uri: rs.uri.toString(),
        line: rs.line,
      })),
      configImports: ob.configImports.map((ci) => ({
        value: ci.value,
        uri: ci.uri.toString(),
        line: ci.line,
      })),
    },
    messaging: {
      channels: msg.channels.map((ch) => ({
        broker: ch.broker,
        channel: ch.channel,
        producers: ch.producers.map((p) => ({
          api: p.api,
          enclosingClass: p.enclosingClass,
          uri: p.uri.toString(),
          line: p.line,
        })),
        consumers: ch.consumers.map((c) => ({
          annotation: c.annotation,
          enclosingClass: c.enclosingClass,
          methodName: c.methodName,
          groupId: c.groupId,
          concurrency: c.concurrency,
          txPhase: c.txPhase,
          uri: c.uri.toString(),
          line: c.line,
        })),
      })),
      hasKafkaErrorHandler: msg.hasKafkaErrorHandler,
    },
    migrations: migrations.map((m) => ({
      tool: m.tool,
      id: m.id,
      version: m.version,
      description: m.description,
      repeatable: Boolean(m.repeatable),
      author: m.author,
      fileName: m.fileName,
      ddlOps: m.ddlOps,
      uri: m.uri.toString(),
      line: m.line,
    })),
    batch: {
      jobs: batch.jobs.map((j) => ({ ...j, uri: j.uri.toString() })),
      steps: batch.steps.map((s) => ({ ...s, uri: s.uri.toString() })),
      components: batch.components.map((c) => ({ ...c, uri: c.uri.toString() })),
    },
    graphql: {
      operations: gql.operations.map((o) => ({ ...o, uri: o.uri.toString() })),
      schemaTypes: gql.schemaTypes.map((t) => ({ ...t, uri: t.uri.toString() })),
    },
    grpc: {
      services: grpc.services.map((s) => ({ ...s, uri: s.uri.toString() })),
      rpcs: grpc.rpcs.map((r) => ({ ...r, uri: r.uri.toString() })),
    },
    springAi: {
      components: ai.components.map((c) => ({ ...c, uri: c.uri.toString() })),
      blockingWarnings: ai.blockingWarnings.map((w) => ({ ...w, uri: w.uri.toString() })),
      configuredModels: ai.configuredModels.map((m) => ({ ...m, uri: m.uri.toString() })),
    },
    testAudit: {
      ...testAudit,
      suites: testAudit.suites.map((s) => ({ ...s, uri: s.uri.toString() })),
    },
    modulith: {
      modules: modulith.modules.map((m) => ({ ...m, uri: m.uri.toString() })),
      edges: modulith.edges,
      violations: modulith.violations.map((v) => ({ ...v, uri: v.uri.toString() })),
    },
    dependencies: index.getDependenciesExplorerModel(),
    libCategories: LIB_CATEGORY_META,
    sampleStackTraces: SAMPLE_STACK_TRACES,
    concurrency: {
      virtualThreadsEnabled: cm.virtualThreadsEnabled,
      configPools: cm.configPools,
      codeExecutors: cm.codeExecutors.map((e) => ({
        name: e.name,
        kind: e.kind,
        isVirtual: e.isVirtual,
        detail: e.detail,
        enclosingClass: e.enclosingClass,
        uri: e.uri.toString(),
        line: e.line,
      })),
      threadHops: cm.threadHops.map((h) => ({
        kind: h.kind,
        targetPool: h.targetPool,
        usesCommonPool: h.usesCommonPool,
        label: h.label,
        enclosingClass: h.enclosingClass,
        uri: h.uri.toString(),
        line: h.line,
      })),
      locks: cm.locks.map((l) => ({
        kind: l.kind,
        target: l.target,
        enclosingClass: l.enclosingClass,
        hasBlockingNearby: l.hasBlockingNearby,
        uri: l.uri.toString(),
        line: l.line,
      })),
      contextBoundaries: cm.contextBoundaries.map((b) => ({
        kind: b.kind,
        label: b.label,
        detail: b.detail,
        enclosingClass: b.enclosingClass,
        uri: b.uri.toString(),
        line: b.line,
      })),
      scheduledTriggers: cm.scheduledTriggers.map((s) => ({
        label: `@${s.annotation}(${s.detail}) → ${s.enclosingClass}.${s.methodName}()`,
        uri: s.uri.toString(),
        line: s.line,
      })),
      funnels: cm.funnels,
    },
  };
}

export function buildGraphData(index: SpringIndex, focusBean?: string) {
  const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const relPath = (uri: vscode.Uri) =>
    wsRoot && uri.fsPath.startsWith(wsRoot) ? uri.fsPath.slice(wsRoot.length + 1) : uri.fsPath;

  const graph = index.getBeanDependencyGraph();
  const uiFlows = index.getUiFlows();
  const concurrency = index.getConcurrencyModel();
  const beanIdSet = new Set(graph.nodes.map((n) => n.typeName));

  const uiByFile = new Map<
    string,
    {
      sourceFile: string;
      uri: vscode.Uri;
      firstLine: number;
      calls: Array<{
        uiLabel: string;
        method: string;
        path: string;
        controller: string;
        endpointId?: string;
        line: number;
        kind: string;
      }>;
    }
  >();

  for (const { call, matchedEndpoint } of uiFlows) {
    if (!matchedEndpoint) continue;
    const key = call.uri.toString();
    const entry = uiByFile.get(key) ?? {
      sourceFile: call.sourceFile,
      uri: call.uri,
      firstLine: call.line,
      calls: [],
    };
    entry.calls.push({
      uiLabel: call.uiLabel,
      method: matchedEndpoint.httpMethod,
      path: matchedEndpoint.path,
      controller: matchedEndpoint.controllerClass,
      endpointId: matchedEndpoint.id,
      line: call.line,
      kind: call.kind,
    });
    uiByFile.set(key, entry);
  }

  const uiNodes = [...uiByFile.values()].map((u) => {
    const targetCtrls = [...new Set(u.calls.map((c) => c.controller))];
    return {
      id: `UI:${u.sourceFile}`,
      displayLabel: u.sourceFile,
      beanName: `${u.calls.length} UI calls`,
      stereotype: 'UI',
      packageName: relPath(u.uri),
      shortPkg: 'frontend UI',
      relFile: relPath(u.uri),
      uri: u.uri.toString(),
      line: u.firstLine,
      col: 0,
      directEndpointCount: u.calls.length,
      tracedEndpoints: [],
      uiCalls: u.calls,
      uiTargets: targetCtrls,
    };
  });

  const uiEdges: Array<{ from: string; to: string; field: string; isUiEdge?: boolean }> = [];
  for (const u of uiNodes) {
    for (const ctrl of u.uiTargets) {
      const count = u.uiCalls.filter((c) => c.controller === ctrl).length;
      uiEdges.push({
        from: u.id,
        to: ctrl,
        field: `${count} UI call${count === 1 ? '' : 's'}`,
        isUiEdge: true,
      });
    }
  }

  const asyncTriggers = index.getAsyncTriggers();
  const asyncByKind = new Map<string, typeof asyncTriggers>();
  for (const tr of asyncTriggers) {
    const list = asyncByKind.get(tr.kind) ?? [];
    list.push(tr);
    asyncByKind.set(tr.kind, list);
  }

  const asyncNodes = [...asyncByKind.entries()].map(([kind, list]) => ({
    id: `ASYNC:${kind}`,
    displayLabel: `${kind.toUpperCase()} Triggers`,
    beanName: `${list.length} listener${list.length === 1 ? '' : 's'}`,
    stereotype: 'Async',
    packageName: 'async / messaging',
    shortPkg: 'async entry',
    relFile: relPath(list[0].uri),
    uri: list[0].uri.toString(),
    line: list[0].line,
    col: 0,
    directEndpointCount: list.length,
    tracedEndpoints: [],
    uiCalls: list.map((tr) => ({
      uiLabel: `@${tr.annotation}(${tr.detail})`,
      method: kind.toUpperCase(),
      path: `${tr.enclosingClass}.${tr.methodName}()`,
      controller: tr.enclosingClass,
      line: tr.line,
      kind: tr.kind,
      uri: tr.uri.toString(),
    })),
    uiTargets: [...new Set(list.map((tr) => tr.enclosingClass))],
  }));

  const asyncEdges: Array<{ from: string; to: string; field: string; isUiEdge?: boolean; isAsyncEdge?: boolean }> = [];
  for (const an of asyncNodes) {
    for (const targetBean of an.uiTargets) {
      const count = an.uiCalls.filter((c) => c.controller === targetBean).length;
      asyncEdges.push({
        from: an.id,
        to: targetBean,
        field: `${count} @${an.displayLabel.split(' ')[0].toLowerCase()}`,
        isUiEdge: false,
        isAsyncEdge: true,
      });
    }
  }

  const poolNodesMap = new Map<
    string,
    {
      id: string;
      displayLabel: string;
      beanName: string;
      stereotype: string;
      packageName: string;
      shortPkg: string;
      relFile: string;
      uri: string;
      line: number;
      col: number;
      directEndpointCount: number;
      tracedEndpoints: Array<unknown>;
      uiCalls: Array<{
        uiLabel: string;
        method: string;
        path: string;
        controller: string;
        line: number;
        kind: string;
        uri: string;
      }>;
      uiTargets: string[];
    }
  >();
  const threadEdges: Array<{
    from: string;
    to: string;
    field: string;
    isUiEdge?: boolean;
    isAsyncEdge?: boolean;
    isThreadEdge?: boolean;
  }> = [];
  const seenThreadEdge = new Set<string>();

  const ensurePoolNode = (poolName: string, subtitle: string, uri: vscode.Uri, line: number) => {
    const id = `POOL:${poolName}`;
    if (!poolNodesMap.has(id)) {
      poolNodesMap.set(id, {
        id,
        displayLabel: poolName,
        beanName: subtitle,
        stereotype: 'ThreadPool',
        packageName: 'concurrency / executor',
        shortPkg: subtitle,
        relFile: relPath(uri),
        uri: uri.toString(),
        line,
        col: 0,
        directEndpointCount: 0,
        tracedEndpoints: [],
        uiCalls: [],
        uiTargets: [],
      });
    }
    return poolNodesMap.get(id)!;
  };

  for (const ex of concurrency.codeExecutors) {
    const pNode = ensurePoolNode(ex.name, ex.isVirtual ? 'Virtual Threads' : ex.kind, ex.uri, ex.line);
    pNode.uiCalls.push({
      uiLabel: ex.detail,
      method: ex.isVirtual ? 'VIRTUAL' : 'POOL',
      path: `${ex.enclosingClass} (L${ex.line + 1})`,
      controller: ex.enclosingClass,
      line: ex.line,
      kind: ex.kind,
      uri: ex.uri.toString(),
    });
    if (beanIdSet.has(ex.enclosingClass)) {
      const key = `${ex.enclosingClass}->${pNode.id}`;
      if (!seenThreadEdge.has(key)) {
        seenThreadEdge.add(key);
        threadEdges.push({
          from: ex.enclosingClass,
          to: pNode.id,
          field: ex.isVirtual ? 'virtual executor' : 'owns pool',
          isThreadEdge: true,
        });
      }
    }
  }

  for (const hop of concurrency.threadHops) {
    const pNode = ensurePoolNode(
      hop.targetPool,
      hop.usesCommonPool ? 'commonPool()' : hop.kind === 'virtualThread' ? 'Virtual Thread' : 'async pool',
      hop.uri,
      hop.line
    );
    pNode.uiCalls.push({
      uiLabel: hop.label,
      method: hop.usesCommonPool ? 'COMMON' : 'HOP',
      path: `${hop.enclosingClass} (L${hop.line + 1})`,
      controller: hop.enclosingClass,
      line: hop.line,
      kind: hop.kind,
      uri: hop.uri.toString(),
    });
    if (beanIdSet.has(hop.enclosingClass)) {
      const key = `${hop.enclosingClass}->${pNode.id}`;
      if (!seenThreadEdge.has(key)) {
        seenThreadEdge.add(key);
        threadEdges.push({
          from: hop.enclosingClass,
          to: pNode.id,
          field: hop.label,
          isThreadEdge: true,
        });
      }
    }
  }
  const poolNodes = [...poolNodesMap.values()];

  // Outbound HTTP Clients / External Services rightmost column (only when active)
  const outboundModel = index.isFeatureActive('outboundClients')
    ? index.getOutboundModel()
    : { clients: [], gatewayRoutes: [], refreshScopeBeans: [], configImports: [], noTimeoutWarnings: [] };
  const outboundNodes: Array<{
    id: string;
    displayLabel: string;
    beanName: string;
    stereotype: string;
    packageName: string;
    shortPkg: string;
    relFile: string;
    uri: string;
    line: number;
    col: number;
    directEndpointCount: number;
    tracedEndpoints: Array<unknown>;
    uiCalls: Array<{
      uiLabel: string;
      method: string;
      path: string;
      controller: string;
      line: number;
      kind: string;
      uri: string;
    }>;
    uiTargets: string[];
  }> = [];
  const outboundEdges: Array<{
    from: string;
    to: string;
    field: string;
    isOutboundEdge?: boolean;
  }> = [];
  const seenOutbound = new Set<string>();

  for (const client of outboundModel.clients) {
    const outId = `OUT:${client.kind}:${client.name}`;
    if (!seenOutbound.has(outId)) {
      seenOutbound.add(outId);
      outboundNodes.push({
        id: outId,
        displayLabel: client.targetServiceOrUrl.length > 26 ? client.name : client.targetServiceOrUrl,
        beanName: `${client.kind}${client.isLoadBalanced ? ' @LoadBalanced' : ''}`,
        stereotype: 'Outbound',
        packageName: client.targetServiceOrUrl,
        shortPkg: client.kind,
        relFile: relPath(client.uri),
        uri: client.uri.toString(),
        line: client.line,
        col: 0,
        directEndpointCount: client.methods.length,
        tracedEndpoints: [],
        uiCalls:
          client.methods.length > 0
            ? client.methods.map((m) => ({
                uiLabel: `${m.methodName}()`,
                method: m.httpMethod,
                path: m.path,
                controller: client.enclosingClass,
                line: m.line,
                kind: client.kind,
                uri: client.uri.toString(),
              }))
            : [
                {
                  uiLabel: client.name,
                  method: 'HTTP',
                  path: client.targetServiceOrUrl,
                  controller: client.enclosingClass,
                  line: client.line,
                  kind: client.kind,
                  uri: client.uri.toString(),
                },
              ],
        uiTargets: [],
      });
    }
    if (beanIdSet.has(client.enclosingClass)) {
      const sampleMethod = client.methods[0];
      outboundEdges.push({
        from: client.enclosingClass,
        to: outId,
        field: sampleMethod ? `${sampleMethod.httpMethod} ${sampleMethod.path}` : client.targetServiceOrUrl,
        isOutboundEdge: true,
      });
    }
  }

  // Messaging Channel / Topic / Event nodes connecting publishers -> channel -> consumers (only when active)
  const msgModel = index.isFeatureActive('messaging')
    ? index.getMessagingModel()
    : { producers: [], consumers: [], channels: [], txEventPhaseWarnings: [], hasKafkaErrorHandler: false };
  const channelNodes: typeof outboundNodes = [];
  const channelEdges: Array<{ from: string; to: string; field: string; isChannelEdge?: boolean }> = [];
  for (const ch of msgModel.channels) {
    const chId = `CHAN:${ch.broker}:${ch.channel}`;
    channelNodes.push({
      id: chId,
      displayLabel: `${ch.broker}: ${ch.channel}`,
      beanName: `${ch.producers.length} pub • ${ch.consumers.length} sub`,
      stereotype: 'Channel',
      packageName: `${ch.broker} messaging`,
      shortPkg: ch.broker,
      relFile: relPath((ch.producers[0] ?? ch.consumers[0]).uri),
      uri: (ch.producers[0] ?? ch.consumers[0]).uri.toString(),
      line: (ch.producers[0] ?? ch.consumers[0]).line,
      col: 0,
      directEndpointCount: ch.producers.length + ch.consumers.length,
      tracedEndpoints: [],
      uiCalls: [
        ...ch.producers.map((p) => ({
          uiLabel: `PUB ${p.api}`,
          method: 'PUB',
          path: p.enclosingClass,
          controller: p.enclosingClass,
          line: p.line,
          kind: ch.broker,
          uri: p.uri.toString(),
        })),
        ...ch.consumers.map((c) => ({
          uiLabel: `SUB @${c.annotation}`,
          method: 'SUB',
          path: `${c.enclosingClass}.${c.methodName}()`,
          controller: c.enclosingClass,
          line: c.line,
          kind: ch.broker,
          uri: c.uri.toString(),
        })),
      ],
      uiTargets: [],
    });
    for (const p of ch.producers) {
      if (beanIdSet.has(p.enclosingClass)) {
        channelEdges.push({ from: p.enclosingClass, to: chId, field: `pub:${ch.channel}`, isChannelEdge: true });
      }
    }
    for (const c of ch.consumers) {
      if (beanIdSet.has(c.enclosingClass)) {
        channelEdges.push({ from: chId, to: c.enclosingClass, field: `sub:${ch.channel}`, isChannelEdge: true });
      }
    }
  }

  const beanNodes = graph.nodes.map((n) => {
    const directEndpoints = index
      .getEndpointsForFile(n.uri)
      .filter((e) => e.controllerClass === n.typeName);
    const tracedEndpoints = index.traceEntryPointsForBean(n.typeName);
    const shortPkg = n.packageName.split('.').slice(-2).join('.') || 'default';

    const beanExecutors = concurrency.codeExecutors.filter((e) => e.enclosingClass === n.typeName);
    const beanHops = concurrency.threadHops.filter((h) => h.enclosingClass === n.typeName);
    const beanLocks = concurrency.locks.filter((l) => l.enclosingClass === n.typeName);
    const beanBoundaries = concurrency.contextBoundaries.filter((c) => c.enclosingClass === n.typeName);
    const beanScheds = concurrency.scheduledTriggers.filter((s) => s.enclosingClass === n.typeName);

    const syncCount = beanLocks.filter(
      (l) => l.kind === 'synchronizedMethod' || l.kind === 'synchronizedBlock'
    ).length;
    const hasTxHop = beanBoundaries.some((b) => b.kind === 'transactionalThreadHop');
    const hasTx = beanBoundaries.some((b) => b.kind === 'transactional');
    const tags: string[] = [];
    if (directEndpoints.length > 0) {
      tags.push(concurrency.virtualThreadsEnabled ? '⚡VT' : '🧵HTTP');
    }
    if (beanScheds.length > 0) tags.push('⏱Sched');
    if (beanHops.length > 0 || beanExecutors.length > 0) tags.push('🔀Pool');
    if (hasTxHop) tags.push('⚠Tx→Async');
    else if (hasTx) tags.push('@Tx');
    if (syncCount > 0) tags.push(`🔒sync×${syncCount}`);

    const executionContext =
      directEndpoints.length > 0
        ? concurrency.virtualThreadsEnabled
          ? 'Runs on Tomcat Virtual Threads (spring.threads.virtual.enabled=true)'
          : 'Runs on Tomcat HTTP Platform Thread Pool'
        : beanScheds.length > 0
          ? 'Triggered by Spring Task Scheduler (@Scheduled)'
          : tracedEndpoints.length > 0
            ? concurrency.virtualThreadsEnabled
              ? 'Invoked on caller Virtual Thread (singleton bean)'
              : 'Invoked on caller HTTP Platform Thread (singleton bean)'
            : 'Spring Singleton Bean';

    const tracedEndpointIds = new Set(tracedEndpoints.map((e) => e.id));
    const triggeredByUi = uiFlows
      .filter((f) => f.matchedEndpoint && tracedEndpointIds.has(f.matchedEndpoint.id))
      .map((f) => ({
        sourceFile: f.call.sourceFile,
        uiLabel: f.call.uiLabel,
        method: f.matchedEndpoint!.httpMethod,
        path: f.matchedEndpoint!.path,
        uri: f.call.uri.toString(),
        line: f.call.line,
      }));

    return {
      id: n.typeName,
      displayLabel: n.typeName,
      beanName: n.beanName,
      origin: 'user',
      stereotype: n.stereotype,
      packageName: n.packageName,
      shortPkg,
      relFile: relPath(n.uri),
      uri: n.uri.toString(),
      line: n.line,
      col: n.col,
      docComment: n.docComment ?? '',
      threadBadge: tags.join(' '),
      concurrency: {
        executionContext,
        executors: beanExecutors.map((e) => ({ name: e.name, detail: e.detail, uri: e.uri.toString(), line: e.line })),
        threadHops: beanHops.map((h) => ({ label: h.label, targetPool: h.targetPool, usesCommonPool: h.usesCommonPool, uri: h.uri.toString(), line: h.line })),
        locks: beanLocks.map((l) => ({ kind: l.kind, target: l.target, hasBlockingNearby: l.hasBlockingNearby, uri: l.uri.toString(), line: l.line })),
        contextBoundaries: beanBoundaries.map((b) => ({ kind: b.kind, label: b.label, detail: b.detail, uri: b.uri.toString(), line: b.line })),
      },
      directEndpointCount: directEndpoints.length,
      tracedEndpoints: tracedEndpoints.map((ep) => ({
        id: ep.id,
        method: ep.httpMethod,
        path: ep.path,
        controller: ep.controllerClass,
        uri: ep.uri.toString(),
        line: ep.line,
      })),
      uiCalls: [],
      triggeredByUi,
    };
  });

  // Auto-Created (Spring Boot) Bean Nodes + edges from workspace beans injecting them
  const allAutoBeans = index.getAutoCreatedBeans();
  const autoWithConsumers = allAutoBeans.map((ab) => ({ ab, consumers: index.getConsumersOfAutoBean(ab) }));
  // Keep graph snappy: always include every auto-bean injected by workspace code, plus up to 32 starter/live auto-beans
  const prioritizedAuto = [
    ...autoWithConsumers.filter((x) => x.consumers.length > 0),
    ...autoWithConsumers.filter((x) => x.consumers.length === 0).slice(0, 32),
  ];

  const autoBeanNodes = prioritizedAuto.map(({ ab, consumers }) => ({
    id: `AUTO:${ab.beanName}`,
    displayLabel: ab.typeName,
    beanName: ab.beanName,
    origin: 'auto',
    stereotype: 'AutoBean',
    packageName: ab.fqn,
    shortPkg: ab.source === 'actuator-live' ? 'live auto' : ab.category,
    relFile: ab.starterHint,
    uri: ab.configUri || (consumers[0]?.uri.toString() ?? ''),
    line: ab.configLine ?? (consumers[0]?.line ?? 0),
    col: 0,
    docComment: `${ab.description}\nAuto-Config: ${ab.autoConfigClass}\nSource: ${ab.starterHint}`,
    directEndpointCount: 0,
    tracedEndpoints: [],
    uiCalls: consumers.map((c) => ({
      uiLabel: `injected into ${c.enclosingClass}`,
      method: 'INJECT',
      path: `${c.enclosingClass}.${c.fieldOrParamName}`,
      controller: c.enclosingClass,
      line: c.line,
      kind: 'auto',
      uri: c.uri.toString(),
    })),
    uiTargets: [],
  }));

  const autoBeanEdges: Array<{ from: string; to: string; field: string; isAutoEdge?: boolean }> = [];
  for (const { ab, consumers } of prioritizedAuto) {
    const autoId = `AUTO:${ab.beanName}`;
    for (const c of consumers) {
      if (beanIdSet.has(c.enclosingClass)) {
        autoBeanEdges.push({
          from: c.enclosingClass,
          to: autoId,
          field: c.fieldOrParamName,
          isAutoEdge: true,
        });
      }
    }
  }

  return {
    type: 'graphData',
    focusBean: focusBean ?? '',
    nodes: [...uiNodes, ...asyncNodes, ...beanNodes, ...autoBeanNodes, ...poolNodes, ...channelNodes, ...outboundNodes],
    edges: [
      ...uiEdges,
      ...asyncEdges,
      ...threadEdges,
      ...channelEdges,
      ...outboundEdges,
      ...autoBeanEdges,
      ...graph.edges.map((e) => ({ ...e, isUiEdge: false, isAsyncEdge: false, isThreadEdge: false })),
    ],
    cycles: graph.cycles,
    hasUiLayer: uiNodes.length > 0 || asyncNodes.length > 0,
    virtualThreadsEnabled: concurrency.virtualThreadsEnabled,
  };
}

export function buildLogInitMeta(index: SpringIndex) {
  const lokiProp = index.getLeafProperties().find((p) => /loki.*url/i.test(p.key));
  const lokiCompose = index
    .getComposeFiles()
    .flatMap((cf) => cf.services)
    .find((s) => /loki/i.test(s.name) || /loki/i.test(s.image ?? ''));
  const lokiRaw =
    (lokiProp ? index.resolveProperty(lokiProp.key) : undefined) ||
    (lokiCompose ? `http://localhost:${lokiCompose.hostPorts[0] || 3100}` : '');
  const hasLoki = Boolean(lokiRaw);
  const lokiBase = lokiRaw ? lokiRaw.replace(/\/loki\/api\/v1\/push.*$/, '') : 'http://localhost:3100';
  const appName = index.resolveProperty('spring.application.name') || '';
  const composeServices = index.getComposeFiles().flatMap((cf) =>
    cf.services.map((s) => ({ file: cf.uri.fsPath, name: s.name }))
  );
  return {
    type: 'logInitMeta',
    profile: index.getActiveProfile(),
    actuatorUrl: index.getActuatorBaseUrl(),
    hasLoki,
    lokiBase,
    appName,
    composeServices,
  };
}

export function buildInterviewPrepPayload(index: SpringIndex, masteredIds: string[]) {
  const beans = index.getBeans();
  const endpoints = index.getEndpoints();
  const graph = index.getBeanDependencyGraph();
  const cm = index.getConcurrencyModel();
  const mm = index.getSpringMagicModel();
  const wp = index.getWebPipelineModel();
  const allJavaFiles = index.getAllJavaFiles();

  const selfCallClasses = new Set(allJavaFiles.flatMap((f) => f.aopSelfCalls.map((s) => s.enclosingClass)));
  const txClasses = new Set(
    cm.contextBoundaries
      .filter((b) => b.kind === 'transactional' || b.kind === 'transactionalThreadHop')
      .map((b) => b.enclosingClass)
  );
  const asyncClasses = new Set(cm.threadHops.map((h) => h.enclosingClass));
  const syncClasses = new Set(
    cm.locks
      .filter((l) => l.kind === 'synchronizedMethod' || l.kind === 'synchronizedBlock')
      .map((l) => l.enclosingClass)
  );

  const controllerEndpoints = new Map<string, number>();
  for (const ep of endpoints) {
    controllerEndpoints.set(ep.controllerClass, (controllerEndpoints.get(ep.controllerClass) ?? 0) + 1);
  }

  const snapshot: WorkspaceInterviewSnapshot = {
    beans: beans.map((b) => ({
      typeName: b.typeName,
      beanName: b.beanName,
      stereotype: b.stereotype,
      uri: b.uri.toString(),
      line: b.line,
      hasTransactional: txClasses.has(b.typeName),
      hasAsync: asyncClasses.has(b.typeName),
      hasSynchronized: syncClasses.has(b.typeName),
      hasSelfInvocation: selfCallClasses.has(b.typeName),
      isConfiguration: b.stereotype === 'Configuration',
    })),
    cycles: graph.cycles,
    entities: mm.entities.map((e) => ({
      name: e.entityName,
      uri: e.uri.toString(),
      line: e.line,
      relationsCount: e.relations.length,
    })),
    filters: wp.middlewares
      .filter((m) => m.kind !== 'HandlerInterceptor')
      .map((m) => ({
        name: m.className,
        kind: m.kind,
        uri: m.uri.toString(),
        line: m.line,
      })),
    interceptors: wp.middlewares
      .filter((m) => m.kind === 'HandlerInterceptor')
      .map((m) => ({
        name: m.className,
        uri: m.uri.toString(),
        line: m.line,
      })),
    advices: Array.from(
      new Map(
        wp.exceptionHandlers.map((eh) => [
          eh.adviceClass,
          { name: eh.adviceClass, uri: eh.uri.toString(), line: eh.line },
        ])
      ).values()
    ),
    controllers: beans
      .filter((b) => b.stereotype === 'RestController' || b.stereotype === 'Controller')
      .map((b) => ({
        name: b.typeName,
        endpointsCount: controllerEndpoints.get(b.typeName) ?? 0,
        uri: b.uri.toString(),
        line: b.line,
      })),
    locks: cm.locks
      .filter((l) => l.kind === 'synchronizedMethod' || l.kind === 'synchronizedBlock')
      .map((l) => ({
        enclosingClass: l.enclosingClass,
        target: l.target,
        hasBlockingNearby: Boolean(l.hasBlockingNearby),
        uri: l.uri.toString(),
        line: l.line,
      })),
    txWarnings: mm.deepTxWarnings.map((w) => ({
      enclosingClass: w.enclosingClass,
      methodName: w.methodName,
      detail: w.detail,
      uri: w.uri.toString(),
      line: w.line,
    })),
    virtualThreadsEnabled: cm.virtualThreadsEnabled,
    isWebFlux: wp.isWebFlux,
  };

  return {
    type: 'interviewData',
    workspaceQuestions: generateWorkspaceInterviewQuestions(snapshot),
    curatedQuestions: CURATED_INTERVIEW_QUESTIONS,
    categories: INTERVIEW_CATEGORIES,
    jvmLabs: JVM_INTERNALS_LABS,
    lifecycleStages: SPRING_BEAN_LIFECYCLE_STAGES,
    beanLifecycles: buildBeanLifecycleSummaries(snapshot),
    requestPipeline: buildRequestPipelineModel(snapshot),
    masteredIds,
  };
}
