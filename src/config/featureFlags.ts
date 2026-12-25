export type FeatureFlagMode = 'auto' | 'on' | 'off';

export type SpringFeatureKey =
  | 'lombok'
  | 'webFlux'
  | 'webPipeline'
  | 'outboundClients'
  | 'messaging'
  | 'dataAndCaching'
  | 'migrations'
  | 'batch'
  | 'graphql'
  | 'grpc'
  | 'springAi'
  | 'testIntelligence'
  | 'modulith'
  | 'resilience4j'
  | 'security'
  | 'extendedActuator';

export type FeatureFlagConfig = Record<SpringFeatureKey, FeatureFlagMode>;

export interface FeatureMeta {
  key: SpringFeatureKey;
  settingKey: string;
  label: string;
  description: string;
}

export const FEATURE_CATALOG: FeatureMeta[] = [
  {
    key: 'lombok',
    settingKey: 'features.lombok',
    label: 'Lombok DI & Entity Diagnostics',
    description: '@RequiredArgsConstructor / @AllArgsConstructor DI wiring and @Entity + @Data checks',
  },
  {
    key: 'webFlux',
    settingKey: 'features.webFlux',
    label: 'Spring WebFlux & Reactive',
    description: 'Mono/Flux/suspend endpoints, Netty EventLoop pool, reactive Request Lifecycle & blocking-call checks',
  },
  {
    key: 'webPipeline',
    settingKey: 'features.webPipeline',
    label: 'Web Middleware, Advice & WebSockets',
    description: 'Filters, HandlerInterceptors, @RestControllerAdvice/@ExceptionHandler, Stack Detective matching & WS/STOMP',
  },
  {
    key: 'outboundClients',
    settingKey: 'features.outboundClients',
    label: 'Outbound HTTP & Spring Cloud Gateway',
    description: '@FeignClient, @HttpExchange, RestClient/WebClient/RestTemplate, Gateway routes & Graph Outbound column',
  },
  {
    key: 'messaging',
    settingKey: 'features.messaging',
    label: 'Messaging, Streams & Events',
    description: 'Kafka, RabbitMQ, SQS, JMS, Spring Cloud Stream, ApplicationEvent topology & listener diagnostics',
  },
  {
    key: 'dataAndCaching',
    settingKey: 'features.dataAndCaching',
    label: 'Multi-Store Data, Cache & Deep @Transactional',
    description: 'JPA/Mongo/Redis/JDBC entities, derived query breakdowns, Spring Cache & deep @Transactional proxy checks',
  },
  {
    key: 'migrations',
    settingKey: 'features.migrations',
    label: 'Flyway & Liquibase Migrations',
    description: 'SQL/XML/YAML schema migration scanning, DDL summary & timeline',
  },
  {
    key: 'batch',
    settingKey: 'features.batch',
    label: 'Spring Batch',
    description: 'Job/Step/ItemReader/ItemProcessor/ItemWriter indexing & visual flow',
  },
  {
    key: 'graphql',
    settingKey: 'features.graphql',
    label: 'Spring for GraphQL',
    description: '@QueryMapping/@MutationMapping/@SchemaMapping, .graphqls schemas, N+1 checks & GraphQL runner',
  },
  {
    key: 'grpc',
    settingKey: 'features.grpc',
    label: 'Spring gRPC',
    description: '@GrpcService & .proto service/RPC indexing',
  },
  {
    key: 'springAi',
    settingKey: 'features.springAi',
    label: 'Spring AI',
    description: 'ChatClient, @Tool, VectorStore, Advisor chains & blocking-call warnings',
  },
  {
    key: 'testIntelligence',
    settingKey: 'features.testIntelligence',
    label: 'Spring TestContext Intelligence',
    description: 'Test slice & context cache audit, @DirtiesContext/Testcontainers checks & Run/Debug Test CodeLens',
  },
  {
    key: 'modulith',
    settingKey: 'features.modulith',
    label: 'Spring Modulith',
    description: '@ApplicationModule discovery & cross-module internal package import diagnostics',
  },
  {
    key: 'resilience4j',
    settingKey: 'features.resilience4j',
    label: 'Resilience4j Live State & Correlation',
    description: 'Live CircuitBreaker, Retry, RateLimiter, Bulkhead & TimeLimiter telemetry (active only when Resilience4j is on classpath)',
  },
  {
    key: 'security',
    settingKey: 'features.security',
    label: 'Spring Security Access Matrix',
    description: 'SecurityFilterChain / SecurityWebFilterChain endpoint access matrix & unreachable matcher detection',
  },
  {
    key: 'extendedActuator',
    settingKey: 'features.extendedActuator',
    label: 'Extended Live Actuator',
    description: '/conditions, /scheduledtasks, /caches (with Evict), /flyway, /liquibase & /httpexchanges',
  },
];

export const DEFAULT_FEATURE_FLAGS: FeatureFlagConfig = {
  lombok: 'auto',
  webFlux: 'auto',
  webPipeline: 'auto',
  outboundClients: 'auto',
  messaging: 'auto',
  dataAndCaching: 'auto',
  migrations: 'auto',
  batch: 'auto',
  graphql: 'auto',
  grpc: 'auto',
  springAi: 'auto',
  testIntelligence: 'auto',
  modulith: 'auto',
  resilience4j: 'auto',
  security: 'auto',
  extendedActuator: 'auto',
};

function normalizeMode(val: unknown): FeatureFlagMode {
  if (val === 'on' || val === 'off' || val === 'auto') return val;
  if (val === true) return 'on';
  if (val === false) return 'off';
  return 'auto';
}

export function readFeatureFlagsFromVscode(): FeatureFlagConfig {
  try {
    // Dynamic require keeps this module safe inside standalone Node / MCP server bundles
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const vscode = require('vscode') as typeof import('vscode');
    const cfg = vscode.workspace.getConfiguration('springUltimate');
    const out: FeatureFlagConfig = { ...DEFAULT_FEATURE_FLAGS };
    for (const meta of FEATURE_CATALOG) {
      out[meta.key] = normalizeMode(cfg.get(meta.settingKey, 'auto'));
    }
    return out;
  } catch {
    return { ...DEFAULT_FEATURE_FLAGS };
  }
}

export function isFeatureEnabledByConfig(
  flags: FeatureFlagConfig,
  key: SpringFeatureKey,
  detected: boolean
): boolean {
  const mode = flags[key] ?? 'auto';
  if (mode === 'off') return false;
  if (mode === 'on') return true;
  return detected;
}

export function shouldRunParser(flags: FeatureFlagConfig, key: SpringFeatureKey): boolean {
  return (flags[key] ?? 'auto') !== 'off';
}
