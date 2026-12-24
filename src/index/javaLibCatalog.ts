export type LibCategory =
  | 'spring-web'
  | 'spring-core'
  | 'data-connector'
  | 'messaging'
  | 'resilience-http'
  | 'observability'
  | 'serialization-util'
  | 'cloud-connector'
  | 'testing';

export interface JavaLibProfile {
  id: string;
  name: string;
  emoji: string;
  nickname: string;
  category: LibCategory;
  categoryLabel: string;
  color: string;
  protocol?: string;
  matchArtifacts: string[];
  matchGroups?: string[];
  packagePrefixes: string[];
  tagline: string;
  underTheHood: string;
  pullsIn?: string[];
  springAutoConfig?: string[];
  configPrefixes?: string[];
  dockerHints?: string[];
  gotchas: string[];
  commonExceptions?: string[];
}

export interface ExceptionDetectiveProfile {
  id: string;
  matchClasses: string[];
  emoji: string;
  title: string;
  severity: 'critical' | 'high' | 'medium';
  plainEnglish: string;
  likelyCauses: string[];
  howToFix: string[];
  relatedLibIds: string[];
}

export interface SampleStackTrace {
  id: string;
  label: string;
  emoji: string;
  summary: string;
  raw: string;
}

export const LIB_CATEGORY_META: Record<LibCategory, { label: string; emoji: string; color: string }> = {
  'spring-web': { label: 'Spring Web & Security', emoji: '🌱', color: '#6ea178' },
  'spring-core': { label: 'Spring Core, AOP & Cloud', emoji: '🪄', color: '#6c96bd' },
  'data-connector': { label: 'Databases & Connectors', emoji: '🗄️', color: '#9986b5' },
  messaging: { label: 'Messaging & Streaming', emoji: '📨', color: '#5f9e9e' },
  'resilience-http': { label: 'Resilience & HTTP Clients', emoji: '🛡️', color: '#c79a5e' },
  observability: { label: 'Observability & Logging', emoji: '🔭', color: '#5c9c90' },
  'serialization-util': { label: 'JSON, Mapping & Utils', emoji: '🧩', color: '#867fb3' },
  'cloud-connector': { label: 'Cloud & External APIs', emoji: '☁️', color: '#6b9db8' },
  testing: { label: 'Testing & Containers', emoji: '🧪', color: '#b37d92' },
};

export const JAVA_SPRING_LIB_CATALOG: JavaLibProfile[] = [
  // ==================== SPRING WEB & SECURITY ====================
  {
    id: 'spring-boot-starter-web',
    name: 'Spring Web MVC + Tomcat',
    emoji: '🚦',
    nickname: 'The Classic Traffic Cop',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#6ea178',
    protocol: 'HTTP/1.1 & HTTP/2 (Servlet)',
    matchArtifacts: ['spring-boot-starter-web', 'spring-webmvc', 'tomcat-embed-core'],
    packagePrefixes: ['org.springframework.web.servlet.', 'org.springframework.web.bind.', 'org.apache.catalina.', 'org.apache.coyote.', 'org.apache.tomcat.'],
    tagline: 'Blocking Servlet REST engine: embedded Tomcat + DispatcherServlet + Jackson JSON.',
    underTheHood: 'Accepts sockets via Tomcat NIO Poller, dispatches each request onto a Tomcat worker thread (or Java 21+ Virtual Thread when spring.threads.virtual.enabled=true), runs Servlet Filters → DispatcherServlet → HandlerMapping → Controller → HttpMessageConverter (Jackson).',
    pullsIn: ['Embedded Tomcat', 'Spring MVC', 'Jackson Databind', 'SLF4J + Logback'],
    springAutoConfig: ['ServletWebServerFactoryAutoConfiguration', 'DispatcherServletAutoConfiguration', 'WebMvcAutoConfiguration'],
    configPrefixes: ['server.', 'spring.mvc.', 'spring.servlet.', 'spring.threads.virtual.'],
    gotchas: [
      'Default Tomcat pool is 200 platform threads; with Virtual Threads enabled, server.tomcat.threads.max no longer caps concurrency — bound downstream pools instead!',
      'Blocking I/O inside synchronized blocks pins Virtual Thread carriers on JDK <24.',
    ],
    commonExceptions: ['HttpMessageNotReadableException', 'HttpRequestMethodNotSupportedException', 'MissingServletRequestParameterException'],
  },
  {
    id: 'spring-boot-starter-webflux',
    name: 'Spring WebFlux + Netty',
    emoji: '⚡',
    nickname: 'The Non-Blocking Event-Loop Ninja',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#5f9e9e',
    protocol: 'HTTP/1.1 & HTTP/2 (Reactive Netty)',
    matchArtifacts: ['spring-boot-starter-webflux', 'spring-webflux', 'reactor-netty-http'],
    packagePrefixes: ['org.springframework.web.reactive.', 'reactor.core.', 'reactor.netty.', 'io.netty.'],
    tagline: 'Reactive non-blocking web stack built on Project Reactor (Mono/Flux) & Netty event loops.',
    underTheHood: 'Uses a tiny fixed pool of Netty epoll/kqueue event-loop threads (usually 1 per CPU core) with backpressure-aware Publisher pipelines instead of 1-thread-per-request.',
    pullsIn: ['Reactor Netty', 'Project Reactor Core', 'Spring WebFlux', 'WebClient'],
    springAutoConfig: ['ReactiveWebServerFactoryAutoConfiguration', 'WebFluxAutoConfiguration', 'WebClientAutoConfiguration'],
    configPrefixes: ['server.', 'spring.webflux.', 'spring.codec.'],
    gotchas: [
      'NEVER call .block(), Thread.sleep(), or JDBC on a Netty event-loop thread — it freezes all concurrent requests sharing that loop!',
      'Offload unavoidable blocking calls with .subscribeOn(Schedulers.boundedElastic()).',
    ],
    commonExceptions: ['WebClientResponseException', 'IllegalStateException (block() in non-blocking thread)'],
  },
  {
    id: 'spring-boot-starter-security',
    name: 'Spring Security',
    emoji: '🔐',
    nickname: 'The Velvet-Rope Filter Bouncer',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#c4716d',
    protocol: 'Servlet / Reactive Filter Chain',
    matchArtifacts: ['spring-boot-starter-security', 'spring-security-core', 'spring-security-web', 'spring-security-config'],
    packagePrefixes: ['org.springframework.security.'],
    tagline: 'Zero-trust authentication, authorization, CSRF, CORS, and method-level security.',
    underTheHood: 'Installs a DelegatingFilterProxy → FilterChainProxy before DispatcherServlet. Populates SecurityContextHolder (ThreadLocal by default) and wraps @PreAuthorize beans in AOP security interceptors.',
    pullsIn: ['SecurityFilterChain', 'PasswordEncoder (BCrypt)', 'Method Security AOP'],
    springAutoConfig: ['SecurityAutoConfiguration', 'SecurityFilterAutoConfiguration'],
    configPrefixes: ['spring.security.'],
    gotchas: [
      'SecurityContextHolder uses ThreadLocal — spawning raw threads or @Async without DelegatingSecurityContextAsyncTaskExecutor loses the logged-in user!',
      'Order of requestMatchers matters: first match wins.',
    ],
    commonExceptions: ['AccessDeniedException', 'AuthenticationException', 'BadCredentialsException'],
  },
  {
    id: 'spring-boot-starter-oauth2',
    name: 'Spring OAuth2 / OIDC & JWT',
    emoji: '🪪',
    nickname: 'The Cryptographic Passport Inspector',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#b37d92',
    protocol: 'OAuth 2.0 / OIDC / JWKS (HTTPS)',
    matchArtifacts: ['spring-boot-starter-oauth2-resource-server', 'spring-boot-starter-oauth2-client', 'spring-security-oauth2-jose'],
    packagePrefixes: ['org.springframework.security.oauth2.', 'com.nimbusds.'],
    tagline: 'Validates Bearer JWTs against JWKS endpoints or drives OAuth2/OIDC login flows.',
    underTheHood: 'BearerTokenAuthenticationFilter extracts Authorization: Bearer tokens, verifies signatures via Nimbus JwtDecoder + cached JWK Set, and maps scopes/claims to GrantedAuthority.',
    pullsIn: ['Nimbus JOSE + JWT', 'Spring Security OAuth2 Core'],
    springAutoConfig: ['OAuth2ResourceServerAutoConfiguration', 'OAuth2ClientAutoConfiguration'],
    configPrefixes: ['spring.security.oauth2.'],
    gotchas: [
      'By default Spring prefixes JWT scope claims with SCOPE_ — map roles explicitly with JwtAuthenticationConverter if your IdP sends custom roles.',
      'Clock skew or missing issuer-uri causes sudden 401 InvalidBearerTokenException.',
    ],
    commonExceptions: ['JwtValidationException', 'InvalidBearerTokenException'],
  },
  {
    id: 'spring-boot-starter-validation',
    name: 'Bean Validation (Hibernate Validator)',
    emoji: '✅',
    nickname: 'The Strict Clipboard Inspector',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#6ea178',
    protocol: 'Jakarta Bean Validation 3.0',
    matchArtifacts: ['spring-boot-starter-validation', 'hibernate-validator', 'jakarta.validation-api'],
    packagePrefixes: ['org.hibernate.validator.', 'jakarta.validation.'],
    tagline: 'Declarative payload & config validation via @Valid, @NotNull, @Size, @Min/@Max.',
    underTheHood: 'Integrates with Spring MVC RequestResponseBodyMethodProcessor and @Validated AOP proxies to reject malformed DTOs before business logic executes.',
    pullsIn: ['Hibernate Validator', 'Jakarta Validation API', 'Jakarta EL'],
    springAutoConfig: ['ValidationAutoConfiguration'],
    gotchas: [
      'On @RequestBody, use @Valid to get MethodArgumentNotValidException; on @RequestParam/@PathVariable, add @Validated at the controller class level (throws ConstraintViolationException).',
    ],
    commonExceptions: ['MethodArgumentNotValidException', 'ConstraintViolationException'],
  },
  {
    id: 'spring-boot-starter-graphql',
    name: 'Spring for GraphQL',
    emoji: '🕸️',
    nickname: 'The Schema Shape-Weaver',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#9986b5',
    protocol: 'GraphQL over HTTP / WebSocket',
    matchArtifacts: ['spring-boot-starter-graphql', 'spring-graphql', 'graphql-java'],
    packagePrefixes: ['org.springframework.graphql.', 'graphql.'],
    tagline: 'Executes GraphQL queries, mutations, and subscriptions with @QueryMapping & @BatchMapping.',
    underTheHood: 'Parses *.graphqls schemas at startup, routes fields to controller methods, and uses DataLoader via @BatchMapping to eliminate GraphQL N+1 resolver storms.',
    pullsIn: ['GraphQL Java', 'DataLoader'],
    springAutoConfig: ['GraphQlAutoConfiguration', 'GraphQlWebMvcAutoConfiguration'],
    configPrefixes: ['spring.graphql.'],
    gotchas: ['Always prefer @BatchMapping over @SchemaMapping for nested relations to avoid N+1 DB lookups.'],
  },
  {
    id: 'spring-boot-starter-websocket',
    name: 'Spring WebSocket & STOMP',
    emoji: '🔌',
    nickname: 'The Full-Duplex Walkie-Talkie',
    category: 'spring-web',
    categoryLabel: 'Spring Web & Security',
    color: '#6b9db8',
    protocol: 'WebSocket (RFC 6455) / STOMP',
    matchArtifacts: ['spring-boot-starter-websocket', 'spring-websocket', 'spring-messaging'],
    packagePrefixes: ['org.springframework.web.socket.', 'org.springframework.messaging.'],
    tagline: 'Persistent bidirectional sockets with STOMP pub/sub messaging and SockJS fallback.',
    underTheHood: 'Upgrades HTTP connections to WebSocket frames and routes @MessageMapping frames through an in-memory SimpleBroker or external RabbitMQ/ActiveMQ STOMP relay.',
    springAutoConfig: ['WebSocketServletAutoConfiguration'],
    gotchas: ['In-memory SimpleBroker does not share sessions across multiple app instances — switch to a STOMP broker relay when scaling horizontally.'],
  },

  // ==================== SPRING CORE, AOP & CLOUD ====================
  {
    id: 'spring-boot-starter-aop',
    name: 'Spring AOP & AspectJ',
    emoji: '🪄',
    nickname: 'The Invisible Proxy Cloak',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#6c96bd',
    protocol: 'CGLIB / JDK Dynamic Proxy',
    matchArtifacts: ['spring-boot-starter-aop', 'spring-aop', 'aspectjweaver'],
    packagePrefixes: ['org.springframework.aop.', 'org.springframework.cglib.', 'org.aspectj.'],
    tagline: 'Wraps Spring beans in dynamic proxies powering @Transactional, @Async, @Cacheable & Resilience4j.',
    underTheHood: 'At bean creation time, BeanPostProcessors generate a CGLIB subclass proxy (FooService$$SpringCGLIB$$0) that intercepts external method calls and runs a chain of MethodInterceptors before invoking the real target.',
    pullsIn: ['Spring AOP', 'AspectJ Weaver'],
    springAutoConfig: ['AopAutoConfiguration'],
    configPrefixes: ['spring.aop.'],
    gotchas: [
      'Self-invocation trap: calling this.otherMethod() inside the same bean bypasses the CGLIB proxy completely — @Transactional, @Retry, @CircuitBreaker, and @Async will silently NOT fire!',
      'Final classes or private methods cannot be proxied by CGLIB.',
    ],
    commonExceptions: ['AopInvocationException', 'BeanNotOfRequiredTypeException'],
  },
  {
    id: 'spring-boot-starter-actuator',
    name: 'Spring Boot Actuator',
    emoji: '🩺',
    nickname: 'The Live Telemetry Stethoscope',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#5c9c90',
    protocol: 'HTTP JSON / JMX / OpenMetrics',
    matchArtifacts: ['spring-boot-starter-actuator', 'spring-boot-actuator'],
    packagePrefixes: ['org.springframework.boot.actuate.'],
    tagline: 'Production-ready /actuator endpoints for health, metrics, live log levels, thread dumps & env.',
    underTheHood: 'Auto-registers HealthIndicators, MeterBinders (JVM, Tomcat, Hikari, Resilience4j), and WebEndpointServletHandlerMapping under management.endpoints.web.base-path.',
    pullsIn: ['Actuator Autoconfigure', 'Micrometer Core'],
    springAutoConfig: ['EndpointAutoConfiguration', 'HealthEndpointAutoConfiguration', 'MetricsAutoConfiguration'],
    configPrefixes: ['management.'],
    gotchas: [
      'Never expose /actuator/env, /heapdump, or * publicly without Spring Security or a separate internal management.server.port!',
      'Set management.endpoint.health.probes.enabled=true for Kubernetes liveness/readiness probes.',
    ],
  },
  {
    id: 'spring-boot-starter-cache',
    name: 'Spring Cache Abstraction',
    emoji: '⚡',
    nickname: 'The Shortcut Memory Vault',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#c79a5e',
    protocol: 'AOP CacheInterceptor',
    matchArtifacts: ['spring-boot-starter-cache', 'spring-context-support'],
    packagePrefixes: ['org.springframework.cache.'],
    tagline: 'Pluggable @Cacheable / @CacheEvict / @CachePut backed by Caffeine, Redis, or Ehcache.',
    underTheHood: 'Proxies annotated methods via CacheInterceptor, computes SpEL keys, and short-circuits method execution on cache hits.',
    springAutoConfig: ['CacheAutoConfiguration'],
    configPrefixes: ['spring.cache.'],
    gotchas: [
      'Without Caffeine or Redis on the classpath, Spring falls back to ConcurrentMapCacheManager (unbounded heap map with NO TTL or eviction — instant memory leak risk!).',
    ],
  },
  {
    id: 'spring-boot-starter-batch',
    name: 'Spring Batch',
    emoji: '🏭',
    nickname: 'The Chunk-Processing Assembly Line',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#7d8ab5',
    protocol: 'Chunk Reader → Processor → Writer',
    matchArtifacts: ['spring-boot-starter-batch', 'spring-batch-core'],
    packagePrefixes: ['org.springframework.batch.'],
    tagline: 'Fault-tolerant, restartable ETL & bulk job orchestration with JobRepository checkpoints.',
    underTheHood: 'Runs Jobs composed of Steps with transaction-bounded chunk loops, skip/retry policies, and persistent execution metadata tables in your relational DB.',
    springAutoConfig: ['BatchAutoConfiguration'],
    configPrefixes: ['spring.batch.'],
    gotchas: ['Keep chunk commit intervals tuned (100–1000); too small kills throughput, too large bloats rollback segments and heap.'],
  },
  {
    id: 'spring-cloud-gateway',
    name: 'Spring Cloud Gateway',
    emoji: '🌉',
    nickname: 'The Reactive Edge Router',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#6b9db8',
    protocol: 'HTTP/2 Reverse Proxy (Netty / MVC)',
    matchArtifacts: ['spring-cloud-starter-gateway', 'spring-cloud-starter-gateway-mvc', 'spring-cloud-gateway-server'],
    packagePrefixes: ['org.springframework.cloud.gateway.'],
    tagline: 'API Gateway with route predicates, path rewriting, rate limiting, and circuit breakers.',
    underTheHood: 'Evaluates RoutePredicateHandlerMapping → runs ordered GlobalFilter & GatewayFilter chains → proxies upstream via Netty HttpClient.',
    configPrefixes: ['spring.cloud.gateway.'],
    gotchas: ['Reactive Gateway cannot coexist with spring-boot-starter-web (Tomcat) in the same service; use gateway-mvc if you want Servlet mode.'],
  },
  {
    id: 'spring-cloud-openfeign',
    name: 'Spring Cloud OpenFeign',
    emoji: '🤝',
    nickname: 'The Declarative HTTP Handshake',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#6c96bd',
    protocol: 'HTTP REST Proxy Client',
    matchArtifacts: ['spring-cloud-starter-openfeign', 'feign-core'],
    packagePrefixes: ['org.springframework.cloud.openfeign.', 'feign.'],
    tagline: 'Turns annotated Java interfaces (@FeignClient) into typed HTTP clients automatically.',
    underTheHood: 'Generates JDK dynamic proxies at startup that encode Spring MVC annotations into HTTP calls using OkHttp or Apache HttpClient5 with optional LoadBalancer & Resilience4j.',
    configPrefixes: ['spring.cloud.openfeign.', 'feign.'],
    gotchas: ['Always set connectTimeout & readTimeout explicitly and swap the default HttpURLConnection for Apache HttpClient5 or OkHttp for connection pooling!'],
    commonExceptions: ['FeignException', 'RetryableException'],
  },
  {
    id: 'spring-ai',
    name: 'Spring AI',
    emoji: '🧠',
    nickname: 'The LLM & Vector Conduit',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#9986b5',
    protocol: 'HTTPS Streaming / SSE / Tool Calling',
    matchArtifacts: ['spring-ai-starter', 'spring-ai-openai', 'spring-ai-vertex-ai', 'spring-ai-anthropic', 'spring-ai-ollama'],
    matchGroups: ['org.springframework.ai'],
    packagePrefixes: ['org.springframework.ai.'],
    tagline: 'Portable ChatClient, Advisors, Structured Outputs, RAG VectorStores & MCP for LLMs.',
    underTheHood: 'Wraps provider HTTP/gRPC SDKs behind a unified fluent ChatClient with advisor chains (memory, RAG, logging) and JSON-schema structured bean converters.',
    configPrefixes: ['spring.ai.'],
    gotchas: ['LLM calls have multi-second latency — always isolate them with timeouts, bulkheads, or Virtual Threads so they never starve standard API threads.'],
  },
  {
    id: 'spring-boot-devtools',
    name: 'Spring Boot DevTools',
    emoji: '♻️',
    nickname: 'The Fast-Reload Sidekick',
    category: 'spring-core',
    categoryLabel: 'Spring Core, AOP & Cloud',
    color: '#88a872',
    protocol: 'Dual-ClassLoader Restart',
    matchArtifacts: ['spring-boot-devtools'],
    packagePrefixes: ['org.springframework.boot.devtools.'],
    tagline: 'Automatic app restarts on classpath change & LiveReload for local development.',
    underTheHood: 'Splits classes into a static Base ClassLoader (third-party jars) and a hot RestartClassLoader (your classes) for sub-second reloads.',
    configPrefixes: ['spring.devtools.'],
    gotchas: ['Can cause puzzling ClassCastException (Foo cannot be cast to Foo) when deserializing cached objects across classloaders. Automatically disabled in packaged jars.'],
  },

  // ==================== DATA & DB CONNECTORS ====================
  {
    id: 'spring-boot-starter-data-jpa',
    name: 'Spring Data JPA + Hibernate',
    emoji: '🏛️',
    nickname: 'The ORM Wizard (Watch the N+1!)',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#9986b5',
    protocol: 'JPA / Hibernate → JDBC → SQL',
    matchArtifacts: ['spring-boot-starter-data-jpa', 'spring-data-jpa', 'hibernate-core'],
    packagePrefixes: ['org.springframework.data.jpa.', 'org.hibernate.', 'jakarta.persistence.'],
    tagline: 'Derived repository queries, entity dirty-checking, @Transactional unit-of-work & Hibernate ORM.',
    underTheHood: 'Generates repository proxies at startup, manages a PersistenceContext (1st-level cache) per transaction, translates JPQL/Criteria into dialect-specific SQL, and executes over HikariCP.',
    pullsIn: ['Hibernate ORM', 'Spring Data JPA', 'HikariCP', 'Spring TX'],
    springAutoConfig: ['HibernateJpaAutoConfiguration', 'JpaRepositoriesAutoConfiguration', 'DataSourceAutoConfiguration'],
    configPrefixes: ['spring.jpa.', 'spring.datasource.'],
    gotchas: [
      'spring.jpa.open-in-view defaults to TRUE — holding precious JDBC connections open during JSON serialization! Set it to false in production.',
      '@ManyToOne / @OneToOne default to FetchType.EAGER and looping over LAZY @OneToMany triggers N+1 queries — use @EntityGraph or JOIN FETCH.',
    ],
    commonExceptions: ['LazyInitializationException', 'DataIntegrityViolationException', 'OptimisticLockingFailureException', 'TransactionRequiredException'],
  },
  {
    id: 'hikaricp',
    name: 'HikariCP Connection Pool',
    emoji: '🏎️',
    nickname: 'The Zero-Overhead Connection Sprinter',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#c4866b',
    protocol: 'JDBC Connection Pool',
    matchArtifacts: ['HikariCP', 'spring-boot-starter-jdbc', 'spring-boot-starter-data-jdbc'],
    packagePrefixes: ['com.zaxxer.hikari.', 'org.springframework.jdbc.'],
    tagline: 'Ultra-fast JDBC connection pool — the default database gatekeeper in Spring Boot.',
    underTheHood: 'Maintains a ConcurrentBag of pre-authenticated TCP connections to your DB. Threads borrow a connection for a transaction and park up to connection-timeout (30s) when the pool is full.',
    springAutoConfig: ['DataSourceAutoConfiguration', 'JdbcTemplateAutoConfiguration'],
    configPrefixes: ['spring.datasource.hikari.', 'spring.datasource.'],
    gotchas: [
      'With Virtual Threads enabled, 1,000 concurrent requests still funnel into hikari.maximum-pool-size (default 10)! Never do HTTP calls inside @Transactional or you will starve the DB pool.',
      'Set leak-detection-threshold during load tests to catch unclosed connections.',
    ],
    commonExceptions: ['SQLTransientConnectionException', 'CannotGetJdbcConnectionException'],
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL JDBC Driver',
    emoji: '🐘',
    nickname: 'The Elephant Wire Driver',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#5d84a6',
    protocol: 'PostgreSQL Wire Protocol v3 (TCP :5432)',
    matchArtifacts: ['postgresql', 'r2dbc-postgresql'],
    packagePrefixes: ['org.postgresql.'],
    tagline: 'Official JDBC/R2DBC connector talking binary wire protocol to PostgreSQL.',
    underTheHood: 'Opens TCP sockets to :5432, negotiates SCRAM-SHA-256 auth + TLS, pipelines prepared statements, and streams binary/text result sets into ResultSet rows.',
    configPrefixes: ['spring.datasource.'],
    dockerHints: ['postgres', 'postgresql'],
    gotchas: ['Add reWriteBatchedInserts=true in JDBC URL for 5-10× faster Hibernate/JDBC batch inserts!'],
    commonExceptions: ['PSQLException'],
  },
  {
    id: 'mysql-mariadb',
    name: 'MySQL / MariaDB Connector',
    emoji: '🐬',
    nickname: 'The Dolphin SQL Pipe',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#568d9c',
    protocol: 'MySQL Native Wire Protocol (TCP :3306)',
    matchArtifacts: ['mysql-connector-j', 'mysql-connector-java', 'mariadb-java-client'],
    packagePrefixes: ['com.mysql.cj.', 'org.mariadb.jdbc.'],
    tagline: 'JDBC driver connecting Java apps to MySQL, Aurora MySQL, and MariaDB.',
    underTheHood: 'Speaks MySQL packet framing over TCP :3306 with server-side prepared statements and optional batch rewrite.',
    configPrefixes: ['spring.datasource.'],
    dockerHints: ['mysql', 'mariadb'],
    gotchas: ['Enable rewriteBatchedStatements=true for batch writes; watch out for Hikari maxLifetime exceeding MySQL wait_timeout!'],
    commonExceptions: ['SQLNonTransientConnectionException', 'CommunicationsException'],
  },
  {
    id: 'h2-database',
    name: 'H2 In-Memory Database',
    emoji: '🧪',
    nickname: 'The Pocket SQL Sandbox',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#8093a3',
    protocol: 'In-Process Embedded SQL',
    matchArtifacts: ['h2'],
    packagePrefixes: ['org.h2.'],
    tagline: 'Zero-setup embedded SQL database for local prototypes and fast integration tests.',
    underTheHood: 'Runs a full SQL engine inside your JVM heap with an optional web console at /h2-console.',
    configPrefixes: ['spring.h2.', 'spring.datasource.'],
    gotchas: ['H2 SQL dialect & locking differ from Postgres/MySQL — prefer Testcontainers for production-accurate integration tests.'],
  },
  {
    id: 'flyway-liquibase',
    name: 'Flyway / Liquibase Migrations',
    emoji: '🏗️',
    nickname: 'The Schema Time-Machine',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#b86c68',
    protocol: 'Startup DDL Migration Lock',
    matchArtifacts: ['flyway-core', 'flyway-database-postgresql', 'liquibase-core'],
    packagePrefixes: ['org.flywaydb.', 'liquibase.'],
    tagline: 'Version-controlled, checksum-verified SQL schema migrations executed safely at boot.',
    underTheHood: 'Acquires a DB lock before Hibernate initializes, checks flyway_schema_history / databasechangelog, and applies pending V*.sql migrations atomically.',
    springAutoConfig: ['FlywayAutoConfiguration', 'LiquibaseAutoConfiguration'],
    configPrefixes: ['spring.flyway.', 'spring.liquibase.'],
    gotchas: ['Never edit an already-applied migration file — checksum validation will halt startup! Always add a new forward migration.'],
    commonExceptions: ['FlywayValidateException', 'MigrationFailedException'],
  },
  {
    id: 'spring-data-redis',
    name: 'Spring Data Redis (Lettuce / Jedis)',
    emoji: '🟥',
    nickname: 'The Sub-Millisecond Memory Rocket',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#bd716b',
    protocol: 'RESP2 / RESP3 over TCP (:6379)',
    matchArtifacts: ['spring-boot-starter-data-redis', 'spring-boot-starter-data-redis-reactive', 'lettuce-core', 'jedis', 'redisson-spring-boot-starter'],
    packagePrefixes: ['org.springframework.data.redis.', 'io.lettuce.core.', 'redis.clients.jedis.', 'org.redisson.'],
    tagline: 'In-memory KV store, distributed cache, pub/sub, streams & distributed locks.',
    underTheHood: 'Lettuce (default) multiplexes concurrent commands onto a single shared Netty TCP connection using pipelined RESP frames; Jedis uses a traditional Apache Commons connection pool.',
    springAutoConfig: ['RedisAutoConfiguration', 'RedisRepositoriesAutoConfiguration'],
    configPrefixes: ['spring.data.redis.', 'spring.redis.'],
    dockerHints: ['redis', 'valkey'],
    gotchas: [
      'Lettuce shares one connection across threads — avoid blocking commands (BLPOP) on the shared connection, and always configure spring.data.redis.timeout!',
      'Set explicit TTLs on cache keys to prevent Redis OOM evictions.',
    ],
    commonExceptions: ['RedisConnectionFailureException', 'RedisCommandTimeoutException'],
  },
  {
    id: 'spring-data-mongodb',
    name: 'Spring Data MongoDB',
    emoji: '🍃',
    nickname: 'The BSON Document Vault',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#6ca175',
    protocol: 'MongoDB Wire Protocol / BSON (TCP :27017)',
    matchArtifacts: ['spring-boot-starter-data-mongodb', 'mongodb-driver-sync', 'mongodb-driver-reactivestreams'],
    packagePrefixes: ['org.springframework.data.mongodb.', 'com.mongodb.'],
    tagline: 'Schema-flexible document persistence with MongoTemplate, repositories & aggregation pipelines.',
    underTheHood: 'Serializes Java objects to BSON via MappingMongoConverter and multiplexes operations over the MongoClient internal connection pool with replica-set topology discovery.',
    springAutoConfig: ['MongoAutoConfiguration', 'MongoDataAutoConfiguration'],
    configPrefixes: ['spring.data.mongodb.'],
    dockerHints: ['mongo', 'mongodb'],
    gotchas: ['Always index fields used in findBy* queries and disable auto-index-creation in large production collections.'],
    commonExceptions: ['MongoTimeoutException', 'DuplicateKeyException'],
  },
  {
    id: 'jooq-mybatis',
    name: 'jOOQ / MyBatis SQL Toolkit',
    emoji: '🎯',
    nickname: 'The SQL-First Precision Sniper',
    category: 'data-connector',
    categoryLabel: 'Databases & Connectors',
    color: '#5a949c',
    protocol: 'Type-Safe SQL → JDBC',
    matchArtifacts: ['spring-boot-starter-jooq', 'jooq', 'mybatis-spring-boot-starter'],
    packagePrefixes: ['org.jooq.', 'org.apache.ibatis.'],
    tagline: 'Full SQL power without ORM magic: compile-time checked SQL DSL (jOOQ) or mapper XML/annotations (MyBatis).',
    underTheHood: 'Builds exact SQL queries directly against your JDBC DataSource with zero hidden lazy-loading or dirty-checking surprises.',
    springAutoConfig: ['JooqAutoConfiguration', 'MybatisAutoConfiguration'],
    configPrefixes: ['spring.jooq.', 'mybatis.'],
    gotchas: ['Keep generated jOOQ metamodel synced with Flyway/Liquibase migrations in CI.'],
  },

  // ==================== MESSAGING & STREAMING ====================
  {
    id: 'spring-kafka',
    name: 'Spring for Apache Kafka',
    emoji: '🚂',
    nickname: 'The Distributed Commit-Log Highway',
    category: 'messaging',
    categoryLabel: 'Messaging & Streaming',
    color: '#5f9e9e',
    protocol: 'Kafka Binary Protocol (TCP :9092)',
    matchArtifacts: ['spring-kafka', 'kafka-clients', 'kafka-streams'],
    packagePrefixes: ['org.springframework.kafka.', 'org.apache.kafka.'],
    tagline: 'High-throughput partitioned event streaming with KafkaTemplate & @KafkaListener.',
    underTheHood: 'Producer batches records by partition with snappy/lz4 compression; ConcurrentMessageListenerContainer runs consumer poll loops with consumer-group rebalancing and offset commits.',
    springAutoConfig: ['KafkaAutoConfiguration'],
    configPrefixes: ['spring.kafka.'],
    dockerHints: ['kafka', 'redpanda'],
    gotchas: [
      'If a @KafkaListener takes longer than max.poll.interval.ms (default 5m), the broker kicks the consumer out and triggers a rebalance storm!',
      'Configure a DefaultErrorHandler + DeadLetterPublishingRecoverer (DLT) so one poison-pill message never blocks an entire partition.',
    ],
    commonExceptions: ['KafkaException', 'ListenerExecutionFailedException', 'CommitFailedException', 'SerializationException'],
  },
  {
    id: 'spring-amqp-rabbitmq',
    name: 'Spring AMQP / RabbitMQ',
    emoji: '🐇',
    nickname: 'The Smart Exchange Postal Service',
    category: 'messaging',
    categoryLabel: 'Messaging & Streaming',
    color: '#c78c5e',
    protocol: 'AMQP 0-9-1 (TCP :5672)',
    matchArtifacts: ['spring-boot-starter-amqp', 'spring-rabbit', 'amqp-client'],
    packagePrefixes: ['org.springframework.amqp.', 'com.rabbitmq.client.'],
    tagline: 'Flexible message broker routing via Exchanges, Bindings, Queues, DLQs & @RabbitListener.',
    underTheHood: 'Multiplexes lightweight AMQP channels over a cached TCP connection (CachingConnectionFactory) with publisher confirms and consumer prefetch QoS.',
    springAutoConfig: ['RabbitAutoConfiguration'],
    configPrefixes: ['spring.rabbitmq.'],
    dockerHints: ['rabbit', 'rabbitmq'],
    gotchas: [
      'Without retry limits or a Dead-Letter Exchange (x-dead-letter-exchange), an unhandled exception requeues the message in an infinite hot loop!',
      'Tune prefetch count carefully so one slow worker does not hoard unacked messages.',
    ],
    commonExceptions: ['AmqpConnectException', 'AmqpRejectAndDontRequeueException'],
  },

  // ==================== RESILIENCE & HTTP CLIENTS ====================
  {
    id: 'resilience4j',
    name: 'Resilience4j',
    emoji: '🛡️',
    nickname: 'The Circuit Fuse Box',
    category: 'resilience-http',
    categoryLabel: 'Resilience & HTTP Clients',
    color: '#c79a5e',
    protocol: 'Spring AOP Decorators + Micrometer',
    matchArtifacts: ['resilience4j-spring-boot3', 'resilience4j-spring-boot2', 'resilience4j-micrometer', 'resilience4j-circuitbreaker', 'resilience4j-retry', 'resilience4j-bulkhead', 'resilience4j-ratelimiter', 'spring-cloud-starter-circuitbreaker-resilience4j'],
    matchGroups: ['io.github.resilience4j'],
    packagePrefixes: ['io.github.resilience4j.'],
    tagline: 'Lightweight fault-tolerance toolkit: CircuitBreaker, Retry, Bulkhead, RateLimiter & TimeLimiter.',
    underTheHood: 'Decorates methods via Spring AOP aspects (or functional decorators) using lock-free sliding windows (count or time-based), publishing live state transitions to Micrometer and /actuator/circuitbreakers.',
    pullsIn: ['CircuitBreaker', 'Retry', 'Bulkhead', 'RateLimiter', 'TimeLimiter'],
    springAutoConfig: ['CircuitBreakerAutoConfiguration', 'RetryAutoConfiguration', 'BulkheadAutoConfiguration', 'RateLimiterAutoConfiguration'],
    configPrefixes: ['resilience4j.'],
    gotchas: [
      'Default aspect order is Retry(CircuitBreaker(RateLimiter(TimeLimiter(Bulkhead)))) — know whether retries count as separate circuit breaker failures!',
      'Annotation-based @CircuitBreaker / @Retry rely on Spring AOP proxies (self-invocation bypasses them) and fallback method signatures must match + accept Throwable.',
    ],
    commonExceptions: ['CallNotPermittedException', 'BulkheadFullException', 'RequestNotPermitted'],
  },
  {
    id: 'bucket4j',
    name: 'Bucket4j Rate Limiter',
    emoji: '🪣',
    nickname: 'The Lock-Free Token Bouncer',
    category: 'resilience-http',
    categoryLabel: 'Resilience & HTTP Clients',
    color: '#baa464',
    protocol: 'Token Bucket (CAS / Distributed Proxy)',
    matchArtifacts: ['bucket4j_jdk17-core', 'bucket4j-core', 'bucket4j-redis', 'bucket4j-jcache'],
    matchGroups: ['com.bucket4j', 'com.giffing.bucket4j.spring.boot.starter'],
    packagePrefixes: ['io.github.bucket4j.'],
    tagline: 'Lock-free CAS token-bucket rate limiting (in-memory or distributed via Redis/Hazelcast).',
    underTheHood: 'Tracks remaining tokens & refill timestamps in atomic 64-bit state with zero mutex contention, returning ConsumptionProbe with exact nanosToWaitForRefill for Retry-After headers.',
    configPrefixes: ['bucket4j.'],
    gotchas: [
      'In-memory local buckets enforce limits per JVM node — use Bucket4j + Redis (Lettuce/Redisson) ProxyManager for global cluster-wide quotas.',
      'Always decide fail-open vs fail-closed when the backing Redis quota store times out!',
    ],
  },
  {
    id: 'apache-httpclient',
    name: 'Apache HttpClient 5',
    emoji: '📡',
    nickname: 'The Industrial HTTP Courier',
    category: 'resilience-http',
    categoryLabel: 'Resilience & HTTP Clients',
    color: '#bd7370',
    protocol: 'HTTP/1.1 & HTTP/2 Connection Pool',
    matchArtifacts: ['httpclient5', 'httpclient', 'httpcore5'],
    packagePrefixes: ['org.apache.hc.client5.', 'org.apache.http.'],
    tagline: 'Battle-tested pooled HTTP client backing Spring RestClient, RestTemplate & OpenFeign.',
    underTheHood: 'PoolingHttpClientConnectionManager reuses keep-alive TLS sockets per route with fine-grained connect, socket, and connection-request timeouts.',
    gotchas: ['Default maxConnPerRoute is tiny (often 5) — raise it under high concurrency or outbound requests will queue silently inside the pool!'],
    commonExceptions: ['ConnectTimeoutException', 'ConnectionPoolTimeoutException'],
  },
  {
    id: 'okhttp',
    name: 'OkHttp Client',
    emoji: '🚀',
    nickname: 'The HTTP/2 Multiplexing Jet',
    category: 'resilience-http',
    categoryLabel: 'Resilience & HTTP Clients',
    color: '#6b9db8',
    protocol: 'HTTP/2 & HTTP/1.1 + Interceptors',
    matchArtifacts: ['okhttp', 'retrofit'],
    packagePrefixes: ['okhttp3.', 'okio.', 'retrofit2.'],
    tagline: 'Modern HTTP/2 connection-pooling client with transparent GZIP and clean Interceptor chains.',
    underTheHood: 'Multiplexes concurrent HTTP/2 streams over a single TCP socket per host with ConnectionPool + Dispatcher.',
    gotchas: ['Share a single OkHttpClient singleton bean — creating a new OkHttpClient per request leaks thread pools and file descriptors!'],
  },
  {
    id: 'grpc',
    name: 'gRPC Java + Netty',
    emoji: '⚡',
    nickname: 'The Binary RPC Bullet Train',
    category: 'resilience-http',
    categoryLabel: 'Resilience & HTTP Clients',
    color: '#5d98a3',
    protocol: 'HTTP/2 + Protocol Buffers (Binary)',
    matchArtifacts: ['grpc-netty-shaded', 'grpc-netty', 'grpc-stub', 'grpc-spring-boot-starter', 'spring-grpc-spring-boot-starter'],
    matchGroups: ['io.grpc', 'net.devh', 'org.springframework.grpc'],
    packagePrefixes: ['io.grpc.', 'com.google.protobuf.'],
    tagline: 'Ultra-low-latency strongly-typed binary RPC with bidirectional streaming over HTTP/2.',
    underTheHood: 'Compiles .proto contracts into zero-reflection Protobuf codecs transported over multiplexed Netty HTTP/2 channels with deadlines & flow control.',
    configPrefixes: ['grpc.', 'spring.grpc.'],
    gotchas: ['Always propagate gRPC Deadlines (.withDeadlineAfter) and remember Kubernetes L4 Services do not load-balance single long-lived HTTP/2 connections without headless DNS or Envoy!'],
    commonExceptions: ['StatusRuntimeException'],
  },

  // ==================== OBSERVABILITY & LOGGING ====================
  {
    id: 'micrometer-prometheus',
    name: 'Micrometer + Prometheus',
    emoji: '📈',
    nickname: 'The Metrics Telemetry Radar',
    category: 'observability',
    categoryLabel: 'Observability & Logging',
    color: '#c4836a',
    protocol: 'OpenMetrics / Prometheus Scrape (/actuator/prometheus)',
    matchArtifacts: ['micrometer-registry-prometheus', 'micrometer-core', 'micrometer-observation'],
    matchGroups: ['io.micrometer'],
    packagePrefixes: ['io.micrometer.'],
    tagline: 'Vendor-neutral dimensional metrics (Timers, Counters, Gauges, Histograms) scraped by Prometheus.',
    underTheHood: 'Records nanosecond latencies and counters into lock-free ring buffers / HDR histograms and renders Prometheus exposition format at /actuator/prometheus.',
    springAutoConfig: ['PrometheusMetricsExportAutoConfiguration', 'CompositeMeterRegistryAutoConfiguration'],
    configPrefixes: ['management.metrics.', 'management.prometheus.'],
    dockerHints: ['prometheus', 'grafana'],
    gotchas: [
      'High-cardinality tag trap: NEVER put userId, requestId, or raw URL paths with IDs in metric tags — it causes exponential Prometheus memory explosion!',
      'Enabling percentiles-histogram multiplies time-series count per metric; enable only on key endpoints.',
    ],
  },
  {
    id: 'opentelemetry-tracing',
    name: 'Micrometer Tracing & OpenTelemetry',
    emoji: '🧵',
    nickname: 'The Distributed Trace Thread',
    category: 'observability',
    categoryLabel: 'Observability & Logging',
    color: '#6c96bd',
    protocol: 'W3C TraceContext / OTLP (gRPC :4317 / HTTP :4318)',
    matchArtifacts: ['micrometer-tracing-bridge-otel', 'micrometer-tracing-bridge-brave', 'opentelemetry-exporter-otlp', 'opentelemetry-api'],
    matchGroups: ['io.opentelemetry'],
    packagePrefixes: ['io.micrometer.tracing.', 'io.opentelemetry.', 'brave.'],
    tagline: 'Injects traceId & spanId into every HTTP call, DB query, Kafka message, and log line.',
    underTheHood: 'Propagates W3C traceparent headers across network hops, populates SLF4J MDC with traceId/spanId, and exports spans asynchronously to Tempo/Jaeger.',
    configPrefixes: ['management.tracing.', 'management.otlp.'],
    dockerHints: ['tempo', 'jaeger', 'otel', 'zipkin'],
    gotchas: ['Context propagation across @Async / CompletableFuture requires ContextPropagatingTaskDecorator or Micrometer Context Propagation.'],
  },
  {
    id: 'loki4j',
    name: 'Loki4j Logback Appender',
    emoji: '🚀',
    nickname: 'The Log Rocket Ship',
    category: 'observability',
    categoryLabel: 'Observability & Logging',
    color: '#5c9c90',
    protocol: 'Grafana Loki Push API (HTTP :3100)',
    matchArtifacts: ['loki-logback-appender'],
    matchGroups: ['com.github.loki4j'],
    packagePrefixes: ['com.github.loki4j.'],
    tagline: 'Batches and ships structured Logback logs straight from your JVM to Grafana Loki.',
    underTheHood: 'Buffers log events off-thread in bounded queues, compresses JSON/Protobuf batches, and POSTs them to /loki/api/v1/push with stream labels.',
    configPrefixes: ['observability.loki.', 'loki.'],
    dockerHints: ['loki', 'grafana'],
    gotchas: ['Keep Loki stream labels low-cardinality (app, level, env) — put high-cardinality fields like traceId inside the log message or structured metadata!'],
  },
  {
    id: 'logback-slf4j',
    name: 'SLF4J + Logback / Log4j2',
    emoji: '📜',
    nickname: 'The Flight Data Recorder',
    category: 'observability',
    categoryLabel: 'Observability & Logging',
    color: '#6ea178',
    protocol: 'Console / Rolling File / JSON Appenders',
    matchArtifacts: ['logback-classic', 'slf4j-api', 'logstash-logback-encoder', 'spring-boot-starter-log4j2'],
    packagePrefixes: ['ch.qos.logback.', 'org.slf4j.', 'org.apache.logging.log4j.'],
    tagline: 'Logging facade (SLF4J) + fast appender pipeline with MDC context & live level tuning.',
    underTheHood: 'Formats LogEvents through PatternLayout or JSON encoders; Spring Boot Actuator /actuator/loggers lets you flip any logger to DEBUG live without restart.',
    configPrefixes: ['logging.'],
    gotchas: ['Always use parameterized logging log.debug("User {}", id) — never string concatenation — and use AsyncAppender under heavy throughput.'],
  },

  // ==================== SERIALIZATION & UTILITIES ====================
  {
    id: 'jackson',
    name: 'Jackson JSON Engine',
    emoji: '🎭',
    nickname: 'The JSON Shape-Shifter',
    category: 'serialization-util',
    categoryLabel: 'JSON, Mapping & Utils',
    color: '#867fb3',
    protocol: 'JSON / YAML / CBOR Codec',
    matchArtifacts: ['jackson-databind', 'jackson-datatype-jsr310', 'jackson-module-kotlin', 'spring-boot-starter-json'],
    matchGroups: ['com.fasterxml.jackson.core', 'com.fasterxml.jackson.datatype', 'com.fasterxml.jackson.module'],
    packagePrefixes: ['com.fasterxml.jackson.'],
    tagline: 'The heartbeat of Spring JSON serialization/deserialization (ObjectMapper).',
    underTheHood: 'Streams UTF-8 JSON tokens via JsonParser/JsonGenerator and binds them to Java records, POJOs, Instant/LocalDate, and generics using cached BeanSerializer/Deserializer metadata.',
    springAutoConfig: ['JacksonAutoConfiguration'],
    configPrefixes: ['spring.jackson.'],
    gotchas: [
      'Bidirectional JPA entities (@OneToMany <-> @ManyToOne) cause infinite recursion StackOverflowError unless you map to DTOs or use @JsonManagedReference/@JsonIgnore.',
      'Java records work natively without no-arg constructors; Kotlin classes need jackson-module-kotlin.',
    ],
    commonExceptions: ['MismatchedInputException', 'InvalidDefinitionException', 'JsonParseException', 'InvalidFormatException'],
  },
  {
    id: 'lombok',
    name: 'Project Lombok',
    emoji: '🌶️',
    nickname: 'The Boilerplate Vaporizer',
    category: 'serialization-util',
    categoryLabel: 'JSON, Mapping & Utils',
    color: '#c4716d',
    protocol: 'Compile-Time AST Annotation Processor',
    matchArtifacts: ['lombok'],
    packagePrefixes: ['lombok.'],
    tagline: 'Generates getters, @Builder, @Slf4j, and @RequiredArgsConstructor at compile time.',
    underTheHood: 'Hooks javac/ECJ AST compilation to synthesize bytecode methods before .class files are emitted — zero runtime dependency.',
    gotchas: [
      'NEVER put @Data or @EqualsAndHashCode on JPA @Entity classes — it breaks Hibernate proxies and triggers lazy-loading storms! Use @Getter/@Setter + explicit ID equals.',
      'With Java 17–25, prefer native `record` for immutable DTOs.',
    ],
  },
  {
    id: 'mapstruct',
    name: 'MapStruct',
    emoji: '🗺️',
    nickname: 'The Zero-Reflection DTO Mapper',
    category: 'serialization-util',
    categoryLabel: 'JSON, Mapping & Utils',
    color: '#6c96bd',
    protocol: 'Compile-Time Code Generator',
    matchArtifacts: ['mapstruct', 'mapstruct-processor'],
    packagePrefixes: ['org.mapstruct.'],
    tagline: 'Compile-time generated plain Java mapper implementations between Entities and DTOs.',
    underTheHood: 'Generates fast, type-safe *MapperImpl Spring beans during javac with zero runtime reflection overhead.',
    gotchas: ['When using Lombok + MapStruct together, add lombok-mapstruct-binding to maven-compiler-plugin annotationProcessorPaths!'],
  },
  {
    id: 'caffeine',
    name: 'Caffeine Cache',
    emoji: '☕',
    nickname: 'The Window-TinyLFU Espresso Shot',
    category: 'serialization-util',
    categoryLabel: 'JSON, Mapping & Utils',
    color: '#9c867b',
    protocol: 'In-Process High-Hitrate Cache',
    matchArtifacts: ['caffeine'],
    packagePrefixes: ['com.github.benmanes.caffeine.'],
    tagline: 'Near-optimal in-JVM cache using W-TinyLFU eviction and lock-free striping.',
    underTheHood: 'Uses frequency-sketch admission filters and striped ring buffers to deliver extreme hit rates and millions of ops/sec with bounded heap & TTL.',
    configPrefixes: ['spring.cache.caffeine.'],
    gotchas: ['Always set maximumSize AND expireAfterWrite so cache growth is strictly bounded.'],
  },
  {
    id: 'springdoc-openapi',
    name: 'SpringDoc OpenAPI / Swagger UI',
    emoji: '📖',
    nickname: 'The Auto-Drawn API Blueprint',
    category: 'serialization-util',
    categoryLabel: 'JSON, Mapping & Utils',
    color: '#7ba672',
    protocol: 'OpenAPI 3.1 (/v3/api-docs & /swagger-ui.html)',
    matchArtifacts: ['springdoc-openapi-starter-webmvc-ui', 'springdoc-openapi-starter-webflux-ui', 'swagger-annotations'],
    matchGroups: ['org.springdoc'],
    packagePrefixes: ['org.springdoc.', 'io.swagger.'],
    tagline: 'Introspects your Spring controllers at runtime to generate interactive Swagger UI & OpenAPI specs.',
    underTheHood: 'Scans RequestMappingHandlerMapping + Jackson schemas to emit live JSON/YAML OpenAPI docs.',
    configPrefixes: ['springdoc.'],
    gotchas: ['Disable swagger-ui in public prod environments or guard /v3/api-docs behind internal auth.'],
  },
  {
    id: 'guava-commons',
    name: 'Guava / Apache Commons',
    emoji: '🧰',
    nickname: 'The Swiss Army Utility Belt',
    category: 'serialization-util',
    categoryLabel: 'JSON, Mapping & Utils',
    color: '#8093a3',
    protocol: 'In-Process Utility Library',
    matchArtifacts: ['guava', 'commons-lang3', 'commons-io', 'commons-collections4'],
    packagePrefixes: ['com.google.common.', 'org.apache.commons.'],
    tagline: 'Immutable collections, RateLimiter, StringUtils, IOUtils & battle-tested Java helpers.',
    underTheHood: 'Pure JVM utility classes filling gaps in standard java.util / java.io APIs.',
    gotchas: ['Watch for Guava version conflicts across transitive cloud SDKs (NoSuchMethodError); prefer modern JDK 21+ APIs where equivalent.'],
  },

  // ==================== CLOUD & EXTERNAL CONNECTORS ====================
  {
    id: 'aws-sdk',
    name: 'AWS SDK for Java v2 / Spring Cloud AWS',
    emoji: '☁️',
    nickname: 'The AWS Cloud Conduit',
    category: 'cloud-connector',
    categoryLabel: 'Cloud & External APIs',
    color: '#c4965e',
    protocol: 'SigV4 Signed HTTPS (S3, SQS, DynamoDB, SNS)',
    matchArtifacts: ['s3', 'sqs', 'dynamodb', 'sns', 'secretsmanager', 'spring-cloud-aws-starter', 'aws-core'],
    matchGroups: ['software.amazon.awssdk', 'io.awspring.cloud'],
    packagePrefixes: ['software.amazon.awssdk.', 'io.awspring.cloud.'],
    tagline: 'Connects Spring Boot to S3, SQS, SNS, DynamoDB, Secrets Manager & KMS with SigV4 auth.',
    underTheHood: 'Uses pluggable Apache/Netty/CRT HTTP clients, DefaultCredentialsProvider chain (IAM Role/IRSA/Env), and built-in retry strategies.',
    configPrefixes: ['spring.cloud.aws.', 'aws.'],
    dockerHints: ['localstack'],
    gotchas: ['Always close S3 ResponseInputStream or you will exhaust the SDK HTTP connection pool!'],
    commonExceptions: ['SdkClientException', 'S3Exception', 'AwsServiceException'],
  },
  {
    id: 'elasticsearch',
    name: 'Elasticsearch / OpenSearch Connector',
    emoji: '🔎',
    nickname: 'The Inverted-Index Search Engine',
    category: 'cloud-connector',
    categoryLabel: 'Cloud & External APIs',
    color: '#5c9e98',
    protocol: 'REST JSON over HTTP/HTTPS (:9200)',
    matchArtifacts: ['spring-boot-starter-data-elasticsearch', 'elasticsearch-java', 'opensearch-java'],
    packagePrefixes: ['org.springframework.data.elasticsearch.', 'co.elastic.clients.', 'org.opensearch.'],
    tagline: 'Full-text search, fuzzy matching, facets & log/analytics indexing.',
    underTheHood: 'Communicates via typed JSON REST transport over pooled HTTP connections to cluster nodes.',
    configPrefixes: ['spring.elasticsearch.'],
    dockerHints: ['elasticsearch', 'opensearch'],
    gotchas: ['Use bulk requests for batch indexing and set explicit index mappings instead of relying on dynamic mapping guesses.'],
  },

  // ==================== TESTING & CONTAINERS ====================
  {
    id: 'spring-boot-starter-test',
    name: 'Spring Boot Test (JUnit 5 + Mockito + AssertJ)',
    emoji: '🧪',
    nickname: 'The Full-Stack Lab Bench',
    category: 'testing',
    categoryLabel: 'Testing & Containers',
    color: '#b37d92',
    protocol: 'JUnit Jupiter + MockMvc / WebTestClient',
    matchArtifacts: ['spring-boot-starter-test', 'junit-jupiter', 'mockito-core', 'assertj-core'],
    packagePrefixes: ['org.springframework.boot.test.', 'org.springframework.test.', 'org.junit.', 'org.mockito.', 'org.assertj.'],
    tagline: 'Unit & slice testing stack: @SpringBootTest, @WebMvcTest, MockMvc, Mockito & AssertJ.',
    underTheHood: 'Caches Spring ApplicationContexts across test classes with identical configurations to keep integration test suites fast.',
    pullsIn: ['JUnit 5 Jupiter', 'Mockito', 'AssertJ', 'Spring Test & MockMvc', 'JSONPath'],
    gotchas: [
      'Excessive @MockitoBean / @DirtiesContext dirties the Spring TestContext cache and makes builds 10× slower — prefer constructor-injected unit tests or @WebMvcTest slices!',
    ],
  },
  {
    id: 'testcontainers',
    name: 'Testcontainers',
    emoji: '🐳',
    nickname: 'The Real-Infra Throwaway Sandbox',
    category: 'testing',
    categoryLabel: 'Testing & Containers',
    color: '#5e91b8',
    protocol: 'Docker Engine API + @ServiceConnection',
    matchArtifacts: ['testcontainers', 'spring-boot-testcontainers', 'postgresql', 'kafka', 'junit-jupiter'],
    matchGroups: ['org.testcontainers'],
    packagePrefixes: ['org.testcontainers.'],
    tagline: 'Spins up real disposable Postgres, Kafka, Redis & Loki Docker containers inside JUnit tests.',
    underTheHood: 'With Spring Boot 3.1+ @ServiceConnection, Testcontainers automatically wires dynamic container ports into DataSource/Kafka/Redis properties with zero manual @DynamicPropertySource boilerplate.',
    gotchas: ['Declare containers as static @Container (or singleton container pattern) so you do not boot a fresh Docker DB for every single test class.'],
  },
  {
    id: 'wiremock',
    name: 'WireMock',
    emoji: '🎭',
    nickname: 'The Downstream Stunt Double',
    category: 'testing',
    categoryLabel: 'Testing & Containers',
    color: '#c4866b',
    protocol: 'Embedded Stub HTTP Server',
    matchArtifacts: ['wiremock-standalone', 'wiremock-jre8', 'wiremock', 'spring-cloud-contract-wiremock'],
    matchGroups: ['org.wiremock', 'com.github.tomakehurst'],
    packagePrefixes: ['com.github.tomakehurst.wiremock.', 'org.wiremock.'],
    tagline: 'Simulates flaky downstream HTTP APIs, latency spikes, 503s & timeouts in tests.',
    underTheHood: 'Starts a real local Jetty HTTP server on a random port to verify Resilience4j retries, circuit breakers, and Feign/RestClient error handling.',
    gotchas: ['Use dynamic port 0 so parallel CI builds never collide on port 8080/8089.'],
  },
];

// ==================== FAMOUS JAVA & SPRING EXCEPTION DETECTIVE PROFILES ====================

export const EXCEPTION_DETECTIVE_CATALOG: ExceptionDetectiveProfile[] = [
  {
    id: 'call-not-permitted',
    matchClasses: ['io.github.resilience4j.circuitbreaker.CallNotPermittedException', 'CallNotPermittedException'],
    emoji: '⚡',
    title: 'Circuit Breaker Tripped OPEN!',
    severity: 'high',
    plainEnglish: 'Resilience4j deliberately short-circuited this call in <1ms without touching the downstream service because recent failure/slow-call rates crossed your threshold.',
    likelyCauses: [
      'Downstream dependency is throwing 5xx/timeouts above failureRateThreshold.',
      'Slow calls exceeded slowCallDurationThreshold and slowCallRateThreshold.',
      'Sliding window size is small and a burst of errors tripped the breaker.',
    ],
    howToFix: [
      'Inspect /actuator/circuitbreakers to check state (OPEN vs HALF_OPEN) and failureRate.',
      'Add or verify a fallbackMethod on @CircuitBreaker to degrade gracefully.',
      'Check downstream health or Chaos Injector settings before lowering thresholds.',
    ],
    relatedLibIds: ['resilience4j', 'spring-boot-starter-aop'],
  },
  {
    id: 'bulkhead-full',
    matchClasses: ['io.github.resilience4j.bulkhead.BulkheadFullException', 'BulkheadFullException', 'RequestNotPermitted'],
    emoji: '🚧',
    title: 'Backpressure Gatekeeper Rejected Load',
    severity: 'high',
    plainEnglish: 'Concurrency or rate-limit quota is saturated — Resilience4j/Bucket4j protected your app from cascading thread exhaustion by shedding excess traffic fast.',
    likelyCauses: [
      'Concurrent calls hit maxConcurrentCalls (Bulkhead) or burst traffic exceeded rate limit.',
      'Slow downstream calls are holding bulkhead permits longer than maxWaitDuration.',
    ],
    howToFix: [
      'Verify downstream timeouts are tighter than your bulkhead maxWaitDuration.',
      'Return HTTP 429 / 503 with Retry-After in a @RestControllerAdvice handler.',
    ],
    relatedLibIds: ['resilience4j', 'bucket4j'],
  },
  {
    id: 'lazy-init',
    matchClasses: ['org.hibernate.LazyInitializationException', 'LazyInitializationException'],
    emoji: '👻',
    title: 'Hibernate Detached Ghost Session',
    severity: 'high',
    plainEnglish: 'Your code tried to read a LAZY @OneToMany/@ManyToOne relation AFTER the Hibernate Session / @Transactional boundary already closed.',
    likelyCauses: [
      'Returning a JPA @Entity directly from a @RestController so Jackson triggers lazy getters outside @Transactional (especially when open-in-view=false).',
      'Passing a managed entity into an @Async method or another thread.',
    ],
    howToFix: [
      'Map entities to DTOs inside the @Transactional service method.',
      'Use @EntityGraph or JPQL JOIN FETCH in the repository query to fetch needed associations upfront.',
    ],
    relatedLibIds: ['spring-boot-starter-data-jpa', 'jackson'],
  },
  {
    id: 'hikari-timeout',
    matchClasses: ['java.sql.SQLTransientConnectionException', 'org.springframework.jdbc.CannotGetJdbcConnectionException', 'SQLTransientConnectionException', 'CannotGetJdbcConnectionException'],
    emoji: '⏳',
    title: 'HikariCP Database Pool Starvation',
    severity: 'critical',
    plainEnglish: 'A request waited the entire Hikari connection-timeout (usually 30s) and still could not borrow a free JDBC connection from the pool.',
    likelyCauses: [
      'Slow SQL query or external HTTP call executed INSIDE a @Transactional method, pinning DB connections.',
      'spring.jpa.open-in-view=true holding connections during slow JSON/network I/O.',
      'Virtual Threads fanning out 100+ concurrent DB calls against a 10-connection pool.',
    ],
    howToFix: [
      'Move HTTP/RPC calls outside @Transactional boundaries.',
      'Set spring.datasource.hikari.leak-detection-threshold=5000 to log exact stack traces of leaked connections.',
      'Disable OSIV (spring.jpa.open-in-view=false) and check slow DB locks.',
    ],
    relatedLibIds: ['hikaricp', 'spring-boot-starter-data-jpa', 'postgresql'],
  },
  {
    id: 'jackson-mismatch',
    matchClasses: ['org.springframework.http.converter.HttpMessageNotReadableException', 'com.fasterxml.jackson.databind.exc.MismatchedInputException', 'com.fasterxml.jackson.databind.exc.InvalidFormatException', 'HttpMessageNotReadableException', 'MismatchedInputException'],
    emoji: '🎭',
    title: 'Jackson JSON Shape Mismatch',
    severity: 'medium',
    plainEnglish: 'Incoming JSON payload did not match the Java DTO/record fields, types, enum values, or date format expected by Jackson ObjectMapper.',
    likelyCauses: [
      'Wrong JSON type (e.g. string sent for number, object sent for array, invalid enum constant).',
      'Missing no-arg constructor / @JsonCreator on non-record POJO, or malformed JSON syntax.',
      'Date string format mismatch (missing ISO-8601 format or @JsonFormat).',
    ],
    howToFix: [
      'Inspect the nested Caused by: MismatchedInputException / InvalidFormatException line for the exact JSON field path.',
      'Check @RequestBody DTO field types and send a sample request via the HTTP Workbench.',
    ],
    relatedLibIds: ['jackson', 'spring-boot-starter-web'],
  },
  {
    id: 'validation-failed',
    matchClasses: ['org.springframework.web.bind.MethodArgumentNotValidException', 'jakarta.validation.ConstraintViolationException', 'MethodArgumentNotValidException', 'ConstraintViolationException'],
    emoji: '📋',
    title: 'Bean Validation Gate Rejected Input',
    severity: 'medium',
    plainEnglish: 'One or more @NotNull, @NotBlank, @Size, or @Min/@Max constraints failed before your controller logic even ran.',
    likelyCauses: [
      'Client omitted a required JSON field or violated numeric/string bounds.',
    ],
    howToFix: [
      'Read the fieldError detail in the message to see which field failed which constraint.',
      'Format clean RFC 7807 ProblemDetail responses in a @RestControllerAdvice handler.',
    ],
    relatedLibIds: ['spring-boot-starter-validation', 'spring-boot-starter-web'],
  },
  {
    id: 'spring-wiring',
    matchClasses: ['org.springframework.beans.factory.NoSuchBeanDefinitionException', 'org.springframework.beans.factory.BeanCreationException', 'org.springframework.beans.factory.UnsatisfiedDependencyException', 'NoSuchBeanDefinitionException', 'BeanCreationException', 'UnsatisfiedDependencyException'],
    emoji: '🧩',
    title: 'Spring IoC Container Wiring Mystery',
    severity: 'critical',
    plainEnglish: 'Spring Boot could not assemble a bean graph at startup — either a required dependency bean is missing, ambiguous, or threw an error during construction/@PostConstruct.',
    likelyCauses: [
      'Missing @Service / @Component / @Repository / @Bean annotation or class outside @SpringBootApplication scan package.',
      'Bean skipped because of @Profile or @ConditionalOnProperty mismatch.',
      'Unresolved @Value("${...}") placeholder missing from application.yml.',
    ],
    howToFix: [
      'Scroll to the deepest Caused by: line — Spring wraps the real startup bug inside 2-3 BeanCreationExceptions.',
      'Check Spring Magic → Profiles & Conditions and Bean Graph in Spring Ultimate.',
    ],
    relatedLibIds: ['spring-boot-starter-aop'],
  },
  {
    id: 'circular-bean',
    matchClasses: ['org.springframework.beans.factory.BeanCurrentlyInCreationException', 'BeanCurrentlyInCreationException'],
    emoji: '🐍',
    title: 'Circular Bean Ouroboros (A → B → A)',
    severity: 'critical',
    plainEnglish: 'Two or more Spring beans depend on each other in a constructor cycle, so Spring Boot refuses to start.',
    likelyCauses: [
      'ServiceA injects ServiceB while ServiceB injects ServiceA (directly or via a 3-bean loop).',
    ],
    howToFix: [
      'Open Arch & Graph → Mode: Circular Dependencies Only in Spring Ultimate to see the exact red cycle.',
      'Extract shared logic into a third leaf bean or break the cycle with ApplicationEventPublisher.',
    ],
    relatedLibIds: ['spring-boot-starter-aop'],
  },
  {
    id: 'security-denied',
    matchClasses: ['org.springframework.security.access.AccessDeniedException', 'org.springframework.security.core.AuthenticationException', 'AccessDeniedException', 'AuthenticationException'],
    emoji: '🔐',
    title: 'Spring Security Bouncer Blocked Access',
    severity: 'medium',
    plainEnglish: 'The request reached Spring Security without valid credentials (401) or without the required ROLE_/SCOPE_ authority (403).',
    likelyCauses: [
      'Missing/expired Bearer JWT or missing CSRF token on state-changing requests.',
      'Authority prefix mismatch: hasRole("ADMIN") checks ROLE_ADMIN, whereas hasAuthority("ADMIN") checks ADMIN.',
    ],
    howToFix: [
      'Inspect Spring Magic → Security Map to verify route matcher ordering.',
      'Enable DEBUG on org.springframework.security via Live Loggers in the Actuator sidebar.',
    ],
    relatedLibIds: ['spring-boot-starter-security', 'spring-boot-starter-oauth2'],
  },
  {
    id: 'network-timeout',
    matchClasses: ['java.net.ConnectException', 'java.net.SocketTimeoutException', 'java.util.concurrent.TimeoutException', 'org.springframework.web.client.ResourceAccessException', 'ConnectException', 'SocketTimeoutException', 'TimeoutException', 'ResourceAccessException'],
    emoji: '📡',
    title: 'Downstream Connector Timed Out / Unreachable',
    severity: 'high',
    plainEnglish: 'An outbound socket or HTTP/DB/broker call could not connect or waited past its read timeout without getting a response.',
    likelyCauses: [
      'Target service/Docker container is down, wrong host/port, or overloaded.',
      'Timeout budget is shorter than downstream p99 latency (or Chaos latency injection is active!).',
    ],
    howToFix: [
      'Check Services & Docker sidebar to confirm downstream containers are running on expected ports.',
      'Pair tight connect/read timeouts with Resilience4j Retry (with jitter) + CircuitBreaker.',
    ],
    relatedLibIds: ['apache-httpclient', 'okhttp', 'resilience4j'],
  },
  {
    id: 'npe',
    matchClasses: ['java.lang.NullPointerException', 'NullPointerException'],
    emoji: '💨',
    title: 'The Classic Ghost Reference (NPE)',
    severity: 'high',
    plainEnglish: 'Code dereferenced a null variable, unboxed a null Integer/Boolean, or accessed an uninitialized field.',
    likelyCauses: [
      'Optional/Map.get() returned null without a fallback check.',
      'Field was not injected (e.g., created with `new MyService()` instead of Spring DI!).',
      'Missing JSON field in incoming request DTO.',
    ],
    howToFix: [
      'Click the top green App Frame below — Java 14+ Helpful NPE messages name the exact null variable!',
      'Prefer constructor injection, Java records, and @NotNull validation at API boundaries.',
    ],
    relatedLibIds: ['spring-boot-starter-validation'],
  },
  {
    id: 'data-integrity',
    matchClasses: ['org.springframework.dao.DataIntegrityViolationException', 'org.hibernate.exception.ConstraintViolationException', 'DataIntegrityViolationException'],
    emoji: '🧱',
    title: 'Database Constraint Clash',
    severity: 'high',
    plainEnglish: 'The database rejected an INSERT/UPDATE/DELETE because of a UNIQUE key, NOT NULL column, or FOREIGN KEY constraint.',
    likelyCauses: [
      'Duplicate natural key / concurrent insert race condition.',
      'Deleting a parent row still referenced by child foreign keys.',
    ],
    howToFix: [
      'Check the nested PSQLException / SQLException detail for the exact constraint name.',
      'Handle duplicate writes with idempotency keys or ON CONFLICT / upsert semantics.',
    ],
    relatedLibIds: ['spring-boot-starter-data-jpa', 'postgresql', 'mysql-mariadb'],
  },
  {
    id: 'oom-stackoverflow',
    matchClasses: ['java.lang.OutOfMemoryError', 'java.lang.StackOverflowError', 'OutOfMemoryError', 'StackOverflowError'],
    emoji: '💥',
    title: 'JVM Ceiling Crash (Heap / Stack Exhausted)',
    severity: 'critical',
    plainEnglish: 'The JVM hit its configured memory ceiling (Xmx heap, Metaspace, or thread stack depth).',
    likelyCauses: [
      'OutOfMemoryError: Unbounded cache/list, huge DB query without pagination, or memory leak.',
      'StackOverflowError: Infinite recursion or bidirectional JPA entity JSON serialization loop.',
    ],
    howToFix: [
      'Open Concurrency & Runtime → JVM Memory & GC Pulse and capture a live Class Histogram!',
      'Check for bidirectional Jackson/@ToString loops or missing pagination.',
    ],
    relatedLibIds: ['jackson', 'caffeine', 'spring-boot-starter-data-jpa'],
  },
  {
    id: 'classpath-clash',
    matchClasses: ['java.lang.NoSuchMethodError', 'java.lang.NoClassDefFoundError', 'java.lang.ClassNotFoundException', 'NoSuchMethodError', 'NoClassDefFoundError', 'ClassNotFoundException'],
    emoji: '🧬',
    title: 'Classpath / Jar Version Clash',
    severity: 'critical',
    plainEnglish: 'Code compiled against one version of a library, but a different (older/incompatible) version won on the runtime classpath.',
    likelyCauses: [
      'Conflicting transitive dependency versions in pom.xml / build.gradle.',
      'Library declared with scope `provided` or `test` instead of `compile`/`runtime`.',
    ],
    howToFix: [
      'Run `mvn dependency:tree -Dverbose` (or `./gradlew dependencies`) to spot the overridden jar version.',
      'Align versions using Spring Boot BOM / dependencyManagement.',
    ],
    relatedLibIds: ['guava-commons', 'jackson'],
  },
  {
    id: 'kafka-redis-broker',
    matchClasses: ['org.springframework.kafka.listener.ListenerExecutionFailedException', 'org.apache.kafka.common.KafkaException', 'org.springframework.data.redis.RedisConnectionFailureException', 'org.springframework.amqp.AmqpConnectException'],
    emoji: '📨',
    title: 'Messaging / Cache Connector Pipe Failure',
    severity: 'high',
    plainEnglish: 'A connector to Kafka, Redis, or RabbitMQ lost connectivity, timed out, or failed to deserialize a message.',
    likelyCauses: [
      'Broker container is down or bootstrap-servers / host:port config does not match.',
      'Poison-pill message payload cannot be deserialized by consumer.',
    ],
    howToFix: [
      'Verify broker health in Services & Docker sidebar.',
      'Configure ErrorHandlingDeserializer + Dead-Letter Topic (DLT/DLQ) for bad payloads.',
    ],
    relatedLibIds: ['spring-kafka', 'spring-data-redis', 'spring-amqp-rabbitmq'],
  },
];

// ==================== BUILT-IN FUN SAMPLE STACK TRACES FOR STACK DETECTIVE ====================

export const SAMPLE_STACK_TRACES: SampleStackTrace[] = [
  {
    id: 'resilience4j-aop',
    label: 'Resilience4j + Spring AOP Proxy',
    emoji: '🛡️',
    summary: 'CircuitBreaker OPEN during payment call through Tomcat + CGLIB proxy',
    raw: `io.github.resilience4j.circuitbreaker.CallNotPermittedException: CircuitBreaker 'payment-service' is OPEN and does not permit further calls
\tat io.github.resilience4j.circuitbreaker.CallNotPermittedException.createCallNotPermittedException(CallNotPermittedException.java:48)
\tat io.github.resilience4j.circuitbreaker.internal.CircuitBreakerStateMachine.acquirePermission(CircuitBreakerStateMachine.java:211)
\tat io.github.resilience4j.circuitbreaker.CircuitBreaker.lambda$decorateCheckedSupplier$0(CircuitBreaker.java:209)
\tat io.github.resilience4j.spring6.circuitbreaker.configure.CircuitBreakerAspect.circuitBreakerAroundAdvice(CircuitBreakerAspect.java:108)
\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)
\tat java.base/java.lang.reflect.Method.invoke(Method.java:580)
\tat org.springframework.aop.aspectj.AbstractAspectJAdvice.invokeAdviceMethodWithGivenArgs(AbstractAspectJAdvice.java:637)
\tat org.springframework.aop.aspectj.AspectJAroundAdvice.invoke(AspectJAroundAdvice.java:71)
\tat org.springframework.aop.framework.ReflectiveMethodInvocation.proceed(ReflectiveMethodInvocation.java:173)
\tat org.springframework.aop.framework.CglibAopProxy$DynamicAdvisedInterceptor.intercept(CglibAopProxy.java:727)
\tat com.learnings.resilience.isolation.DependencyIsolationService$$SpringCGLIB$$0.callPayment(<generated>)
\tat com.learnings.resilience.isolation.DependencyIsolationController.checkout(DependencyIsolationController.java:42)
\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)
\tat org.springframework.web.method.support.InvocableHandlerMethod.doInvoke(InvocableHandlerMethod.java:257)
\tat org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter.invokeHandlerMethod(RequestMappingHandlerAdapter.java:986)
\tat org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1088)
\tat org.apache.catalina.core.ApplicationFilterChain.internalDoFilter(ApplicationFilterChain.java:164)
\tat org.apache.catalina.core.StandardWrapperValve.invoke(StandardWrapperValve.java:167)
\tat org.apache.coyote.http11.Http11Processor.service(Http11Processor.java:390)
\tat java.base/java.lang.VirtualThread.run(VirtualThread.java:329)`,
  },
  {
    id: 'hikari-jpa',
    label: 'Hibernate + HikariCP Pool Timeout',
    emoji: '🗄️',
    summary: 'Spring @Transactional service starved HikariCP connection pool under load',
    raw: `org.springframework.transaction.CannotCreateTransactionException: Could not open JPA EntityManager for transaction
\tat org.springframework.orm.jpa.JpaTransactionManager.doBegin(JpaTransactionManager.java:466)
\tat org.springframework.transaction.support.AbstractPlatformTransactionManager.startTransaction(AbstractPlatformTransactionManager.java:532)
\tat org.springframework.transaction.interceptor.TransactionAspectSupport.invokeWithinTransaction(TransactionAspectSupport.java:371)
\tat org.springframework.transaction.interceptor.TransactionInterceptor.invoke(TransactionInterceptor.java:119)
\tat org.springframework.aop.framework.ReflectiveMethodInvocation.proceed(ReflectiveMethodInvocation.java:184)
\tat org.springframework.aop.framework.CglibAopProxy$DynamicAdvisedInterceptor.intercept(CglibAopProxy.java:727)
\tat com.example.shop.OrderService$$SpringCGLIB$$0.createOrder(<generated>)
\tat com.example.shop.OrderController.placeOrder(OrderController.java:58)
\tat org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1088)
Caused by: org.hibernate.exception.JDBCConnectionException: Unable to acquire JDBC Connection [HikariPool-1 - Connection is not available, request timed out after 30001ms (total=10, active=10, idle=0, waiting=42)]
\tat org.hibernate.exception.internal.SQLStateConversionDelegate.convert(SQLStateConversionDelegate.java:100)
\tat org.hibernate.engine.jdbc.connections.internal.DatasourceConnectionProviderImpl.getConnection(DatasourceConnectionProviderImpl.java:126)
\t... 14 more
Caused by: java.sql.SQLTransientConnectionException: HikariPool-1 - Connection is not available, request timed out after 30001ms
\tat com.zaxxer.hikari.pool.HikariPool.createTimeoutException(HikariPool.java:686)
\tat com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:179)
\tat com.zaxxer.hikari.HikariDataSource.getConnection(HikariDataSource.java:100)
\t... 16 more`,
  },
  {
    id: 'jackson-mvc',
    label: 'Spring MVC + Jackson JSON Mismatch',
    emoji: '🎭',
    summary: 'Bad field type in JSON request body rejected by Jackson before controller',
    raw: `org.springframework.http.converter.HttpMessageNotReadableException: JSON parse error: Cannot deserialize value of type \`java.lang.Integer\` from String "fast": not a valid \`java.lang.Integer\` value
\tat org.springframework.http.converter.json.AbstractJackson2HttpMessageConverter.readJavaType(AbstractJackson2HttpMessageConverter.java:406)
\tat org.springframework.http.converter.json.AbstractJackson2HttpMessageConverter.read(AbstractJackson2HttpMessageConverter.java:354)
\tat org.springframework.web.servlet.mvc.method.annotation.AbstractMessageConverterMethodArgumentResolver.readWithMessageConverters(AbstractMessageConverterMethodArgumentResolver.java:188)
\tat org.springframework.web.servlet.mvc.method.annotation.RequestResponseBodyMethodProcessor.resolveArgument(RequestResponseBodyMethodProcessor.java:144)
\tat org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1088)
Caused by: com.fasterxml.jackson.databind.exc.InvalidFormatException: Cannot deserialize value of type \`java.lang.Integer\` from String "fast": not a valid \`java.lang.Integer\` value
 at [Source: (org.springframework.util.StreamUtils$NonClosingInputStream); line: 4, column: 18] (through reference chain: com.learnings.resilience.chaos.ChaosProfile["baseLatencyMs"])
\tat com.fasterxml.jackson.databind.exc.InvalidFormatException.from(InvalidFormatException.java:67)
\tat com.fasterxml.jackson.databind.DeserializationContext.weirdStringException(DeserializationContext.java:1991)
\tat com.fasterxml.jackson.databind.deser.std.StdDeserializer._parseInteger(StdDeserializer.java:623)
\tat com.fasterxml.jackson.databind.deser.std.NumberDeserializers$IntegerDeserializer.deserialize(NumberDeserializers.java:523)
\t... 22 more`,
  },
];

export function matchCatalogForDependency(groupId: string, artifactId: string): JavaLibProfile | undefined {
  const g = groupId.toLowerCase().trim();
  const a = artifactId.toLowerCase().trim();

  // 1. Exact artifact match
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    if (lib.matchArtifacts.some((m) => m.toLowerCase() === a)) {
      return lib;
    }
  }
  // 2. Artifact prefix / substring match (e.g. spring-ai-*, ojdbc11, resilience4j-*)
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    if (lib.matchArtifacts.some((m) => a.startsWith(m.toLowerCase()) || a.includes(m.toLowerCase()))) {
      return lib;
    }
  }
  // 3. Group match
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    if (lib.matchGroups?.some((mg) => g === mg.toLowerCase() || g.startsWith(mg.toLowerCase() + '.'))) {
      return lib;
    }
  }
  return undefined;
}

export function matchCatalogForPackage(fqn: string): JavaLibProfile | undefined {
  if (!fqn) return undefined;
  let best: JavaLibProfile | undefined;
  let bestLen = 0;
  for (const lib of JAVA_SPRING_LIB_CATALOG) {
    for (const prefix of lib.packagePrefixes) {
      if (fqn.startsWith(prefix) && prefix.length > bestLen) {
        best = lib;
        bestLen = prefix.length;
      }
    }
  }
  return best;
}

export function matchExceptionDetective(exceptionClass: string): ExceptionDetectiveProfile | undefined {
  if (!exceptionClass) return undefined;
  const cleaned = exceptionClass.trim();
  const simple = cleaned.split('.').pop() || cleaned;
  for (const prof of EXCEPTION_DETECTIVE_CATALOG) {
    if (prof.matchClasses.some((m) => m === cleaned || m === simple || cleaned.endsWith('.' + m))) {
      return prof;
    }
  }
  return undefined;
}
