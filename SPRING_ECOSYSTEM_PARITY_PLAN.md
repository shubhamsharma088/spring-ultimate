# Spring Ultimate — Full Spring Ecosystem Parity Plan

This document specifies the phased architecture and implementation plan to bring **Spring Ultimate** to first-class parity across every major Spring project, programming model (Java, Kotlin, Lombok, Web MVC, WebFlux), connector, and runtime capability — while keeping activation `<5ms`, zero external runtime dependencies, and a calm, readable Workbench UI.

---

## Current Baseline (Already Implemented)

| Pillar | Current Coverage | Key Files |
|---|---|---|
| **Core & Config** | Stereotypes (`@Component`, `@Service`, `@Repository`, `@Controller`, `@RestController`, `@Configuration`, `@Bean`), `@Value`, `@ConfigurationProperties`, `application*.yml`/`.properties`, active profile switcher, `@Profile`, `@ConditionalOn*` | `src/index/javaParser.ts`, `src/index/yamlParser.ts`, `src/index/springMagicParser.ts` |
| **Web MVC & Basic WebFlux** | `@GetMapping`–`@PatchMapping`, `@RequestMapping`, functional `RouterFunction`, HTTP/Burst/SSE runner, Quick HTTP Drawer, cURL/Diff, duplicate-route & AOP self-invocation diagnostics | `src/workbench/springWorkbenchPanel.ts`, `src/diagnostics/springDiagnostics.ts` |
| **Data JPA (Basic)** | `@Entity`, `@Table`, `@OneToMany`/`@ManyToOne`/`@OneToOne`/`@ManyToMany` EAGER/LAZY analysis, OSIV warning, `@Query`/`@EntityGraph` | `src/index/springMagicParser.ts` |
| **Security (Basic)** | `SecurityFilterChain`, `requestMatchers`, `@PreAuthorize`/`@Secured`/`@RolesAllowed` | `src/index/springMagicParser.ts` |
| **Concurrency & Runtime** | Virtual Threads, Executor/Pool topology, `Thread.dump_to_file` (`jcmd`), JFR pinning trace, Live Thread Radar, Heap/GC pulse, `GC.class_histogram` | `src/index/concurrencyParser.ts`, `src/actuator/threadInspector.ts`, `src/actuator/memoryInspector.ts` |
| **Live Logs & Diagnostics** | Auto-attach terminal/sidebar/debugger/external runtime hub, Smart Start/Attach, Stack Trace Detective, Dependencies & Connectors Explorer (46 profiles), hover mini-graph SVG | `src/runtime/springRuntimeManager.ts`, `src/logs/stackTraceAnalyzer.ts`, `src/index/javaLibCatalog.ts`, `src/navigation/miniBeanGraphSvg.ts` |

---

## Architectural Principles for Parity Expansion

1. **Single-Pass Modular Fact Extractors**: Keep `javaParser.ts` and `kotlinParser.ts` lean by adding focused, pure-function fact extractors (mirroring `concurrencyParser.ts` and `springMagicParser.ts`) so each file edit re-parses in `<2ms` on a 300ms debounce.
2. **Unified `SpringIndex` Caching**: Every new model (`outboundClients`, `messagingGraph`, `errorHandlers`, `webFilters`, `caches`, `migrations`, `graphqlOps`, `grpcServices`, `batchJobs`, `aiComponents`, `testSuites`) lives behind lazy per-revision caches invalidated in `O(1)` by `invalidateCache()`.
3. **Cross-Linking Everywhere**: Every indexed symbol carries `(uri, line, col)` so clicking any item in the Workbench, Tree Views, Hover popups, or Stack Trace Detective jumps straight to source.
4. **MCP Parity**: Every new workspace/runtime model is surfaced in `src/mcp/springMcpServer.ts` with compact, token-efficient `aiSummary` output.

---

## Phase 1 — Core DI, WebFlux Reactive, Middleware & Error Handling (Highest Daily Impact)

### 1.1 Lombok & Kotlin Full DI Parity
- **Problem**: Most production Spring Java repos use Lombok `@RequiredArgsConstructor` / `@AllArgsConstructor` with `private final FooService foo;` instead of explicit constructors. Currently `javaParser.ts` misses those injections, leaving Bean Graph edges and hover mini-graphs incomplete. Kotlin primary constructor parameters also lack parity with Java AOP/DI analysis.
- **Parser Changes (`src/index/javaParser.ts`, `src/index/kotlinParser.ts`)**:
  - Detect `@RequiredArgsConstructor` and `@AllArgsConstructor` on classes; treat non-static `private final` fields (for `@RequiredArgsConstructor`) or all non-static fields without `@Value` (for `@AllArgsConstructor`) as `injectionKind: 'lombokConstructor'`.
  - Detect `@Slf4j`, `@Log4j2`, `@Data`, `@Getter`, `@Setter`, `@Builder` — and emit a **JPA + Lombok `@Data` diagnostic** when `@Data` or `@EqualsAndHashCode` is placed on an `@Entity` class.
  - Bring `kotlinParser.ts` to full parity: primary constructor `val`/`private val` DI, `suspend fun` WebFlux/coroutine endpoint detection, `aopSelfCalls` detection, `@RestControllerAdvice`, `@HttpExchange`, GraphQL, and messaging annotations.
- **Diagnostics (`src/diagnostics/springDiagnostics.ts`)**:
  - `spring-lombok-entity-data`: Warn when `@Data` / `@EqualsAndHashCode` appears on `@Entity`.

### 1.2 Spring WebFlux & Reactive Parity
- **New/Updated Fact Extractor (`src/index/reactiveParser.ts` or in `concurrencyParser.ts`)**:
  - Detect reactive stack via dependencies (`spring-boot-starter-webflux`, `reactor-netty`) or controller return types (`Mono<T>`, `Flux<T>`, Kotlin `suspend` / `Flow<T>`).
  - Detect `SecurityWebFilterChain` / `ServerHttpSecurity` (`pathMatchers`, `authorizeExchange`) alongside Servlet `SecurityFilterChain`.
  - Detect `WebFilter`, `RouterFunction`, `HandlerFunction`, `R2dbcRepository`, and `ReactiveMongoRepository`.
- **Diagnostics (`src/diagnostics/springDiagnostics.ts`)**:
  - `spring-reactive-blocking-call`: Error/Warning when `.block()`, `.blockFirst()`, `.blockLast()`, `Thread.sleep()`, `JdbcTemplate`, or JPA repository calls appear inside a `Mono`/`Flux` pipeline or WebFlux controller without `Schedulers.boundedElastic()`.
- **Workbench UI (`workbenchClientArch.ts`, `workbenchClientMagicConc.ts`)**:
  - Adapt **Request Lifecycle** automatically for WebFlux endpoints: `HTTP Request → Netty EventLoop → WebFilter Chain → DispatcherHandler → Reactor Mono/Flux Pipeline → Codec/Jackson`.
  - Show Netty EventLoop pool card in **Concurrency & Runtime → Topology** when WebFlux is active.

### 1.3 Spring Web Middleware, Error Handling & WebSockets
- **New Fact Extractor (`src/index/webPipelineParser.ts`)**:
  - **Global Error Handlers**: Index `@RestControllerAdvice`, `@ControllerAdvice`, `@ExceptionHandler({Ex1.class, Ex2.class})`, `@ResponseStatus`, and `ProblemDetail` return types.
  - **Filters & Interceptors**: Index classes extending `OncePerRequestFilter`, implementing `jakarta.servlet.Filter`, `HandlerInterceptor`, `WebFilter`, `@WebFilter`, and `@Order(N)` / `Ordered.HIGHEST_PRECEDENCE`.
  - **WebSocket / STOMP**: Index `@MessageMapping`, `@SubscribeMapping`, `@SendTo`, `@SendToUser`, `WebSocketHandler`, and `StompEndpointRegistry.addEndpoint(...)`.
- **UI & Cross-Linking**:
  - **Request Lifecycle**: Insert the actual ordered Filter/Interceptor pipeline stage before Controller execution, and show matching `@ExceptionHandler` exits below the chain.
  - **Stack Trace Detective (`src/logs/stackTraceAnalyzer.ts`)**: Cross-check analyzed exception classes against workspace `@ExceptionHandler` definitions and display a badge: *"Handled globally by `GlobalExceptionHandler.handleTimeout()` → HTTP 503"* (clickable to jump to the handler!).
  - **Endpoints Tree (`endpointsTreeProvider.ts`)**: Add a `WS / STOMP` group alongside HTTP endpoints.

---

## Phase 2 — Outbound Clients, Spring Cloud & Messaging Topology (End-to-End Flow)

### 2.1 Outbound HTTP Clients & Spring Cloud
- **New Fact Extractor (`src/index/outboundClientParser.ts`)**:
  - **`@FeignClient(name, url, fallback, configuration)`**: Parse interface methods (`@GetMapping`/`@PostMapping`/etc.) and target service names/URLs.
  - **Spring 6 HTTP Interfaces**: Parse `@HttpExchange`, `@GetExchange`, `@PostExchange`, `@PutExchange`, `@DeleteExchange`, `@PatchExchange`.
  - **Imperative & Reactive Clients**: Detect `RestClient`, `WebClient`, `RestTemplate` builder beans and outbound `.uri("...")` / `.baseUrl("...")` calls, plus `@LoadBalanced`.
  - **Spring Cloud Gateway**: Parse `spring.cloud.gateway.routes` from `application*.yml` and Java `RouteLocator` (`r.path(...).filters(...).uri(...)`) beans.
  - **Spring Cloud Config / Refresh**: Track `@RefreshScope` beans and `spring.config.import` sources.
- **Bean Graph & Arch Map Integration**:
  - Add a new **Outbound / External Service** rightmost column in **Bean Graph** (`UI → Controller → Service → Outbound Client / External Service`), with dashed teal/blue arrows showing HTTP method + target path/service.
  - Add **Gateway Routes** card in **Spring Magic** when Gateway is present.
- **Diagnostics**:
  - `spring-client-no-timeout`: Info/Warning when `RestTemplate` / `RestClient` / `WebClient` is instantiated with default infinite/unconfigured timeouts.

### 2.2 Messaging, Events & Streams (Producer ↔ Channel ↔ Consumer)
- **New Fact Extractor (`src/index/messagingParser.ts`)**:
  - **Producers**: Index `KafkaTemplate.send(topic, ...)`, `RabbitTemplate.convertAndSend(exchange, routingKey, ...)`, `ApplicationEventPublisher.publishEvent(event)`, `SqsTemplate.send(...)`, `JmsTemplate.convertAndSend(...)`, `StreamBridge.send(binding, ...)`.
  - **Consumers**: Enrich existing `@KafkaListener`, `@RabbitListener`, `@SqsListener`, `@JmsListener`, `@EventListener`, `@TransactionalEventListener(phase = ...)`, plus Spring Cloud Stream functional beans (`Consumer<T>`, `Function<I, O>`, `Supplier<T>` bound via `spring.cloud.function.definition` / `spring.cloud.stream.bindings.*`).
- **Workbench & Bean Graph**:
  - Render **Channel / Topic / Event Nodes** in **Bean Graph** connecting publishers to consumers (`OrderService ──(topic: orders)──▶ BillingListener`).
  - Add a **Messaging & Events** sub-view in **Spring Magic** (or **Arch & Graph**) listing every topic/queue/event, its publishers, its consumers, and concurrency/DLT notes.
- **Diagnostics**:
  - `spring-tx-event-phase`: Warn when `@TransactionalEventListener` writes to DB without `@Transactional(propagation = REQUIRES_NEW)` (since `AFTER_COMMIT` has no active writable transaction!).
  - `spring-kafka-no-error-handler`: Info hint when `@KafkaListener` exists with no `DefaultErrorHandler` / `DeadLetterPublishingRecoverer` / `@RetryableTopic`.

---

## Phase 3 — Spring Data (Multi-Store), Caching, Migrations, Batch & Multi-Module

### 3.1 Multi-Store Spring Data & Caching
- **Spring Data Stores (`src/index/springMagicParser.ts` expansion)**:
  - Recognize `@Document` (MongoDB / Elasticsearch), `@RedisHash` (Redis), Spring Data JDBC/R2DBC `@Table` & `@Id`, and repository superinterfaces (`CrudRepository`, `ListCrudRepository`, `PagingAndSortingRepository`, `JpaRepository`, `ReactiveCrudRepository`, `R2dbcRepository`, `MongoRepository`, `ReactiveMongoRepository`, `ElasticsearchRepository`, `RedisRepository`).
  - Parse derived repository method names (`findByCustomerIdAndStatusOrderByCreatedAtDesc`) and display a human-readable query breakdown in hover & **Spring Magic → Data & SQL**.
- **Spring Cache Map**:
  - Index `@EnableCaching`, `@Cacheable`, `@CachePut`, `@CacheEvict`, `@Caching`, cache names, SpEL keys, and `CacheManager` beans.
  - Diagnostics:
    - `spring-cache-unbounded-default`: Warn when `@Cacheable` is used without Caffeine, Redis, Ehcache, or custom `CacheManager` (falls back to unbounded `ConcurrentMapCacheManager`).
    - Already covered by AOP self-invocation check (`@Cacheable` / `@CacheEvict` self-call).

### 3.2 Flyway & Liquibase Schema Migration Explorer
- **New Parser (`src/index/migrationParser.ts`)**:
  - Index `**/db/migration/*.sql` (Flyway `V<ver>__<desc>.sql`, `R__<desc>.sql`) and `**/db/changelog/**/*.{xml,yml,yaml,sql}` (Liquibase changesets).
  - Extract version, description, SQL DDL summary (`CREATE TABLE`, `ALTER TABLE`, `CREATE INDEX`), and clickable line links.
- **Workbench UI**:
  - Show a chronological **Schema Migrations Timeline** inside **Spring Magic → Data & SQL**, paired with live `/actuator/flyway` or `/actuator/liquibase` status when the app is running!

### 3.3 Deep `@Transactional`, Spring Batch & Multi-Module / Modulith
- **Deep `@Transactional` Diagnostics (`src/diagnostics/springDiagnostics.ts`)**:
  - `spring-tx-private-final`: Error/Warning when `@Transactional` (or `@Async`, `@Cacheable`, `@Retry`, `@CircuitBreaker`) is placed on a `private` or `final` method (silently ignored by CGLIB proxy!).
  - `spring-tx-checked-exception`: Info/Warning when `@Transactional` method throws a checked exception without `rollbackFor = Exception.class`.
  - `spring-tx-io-inside`: Warn when outbound HTTP client (`RestClient`/`WebClient`/`FeignClient`) or `ChatClient` (LLM) is invoked inside a `@Transactional` method (pins HikariCP DB connections!).
- **Spring Batch (`src/index/batchParser.ts`)**:
  - Index `Job`, `Step`, `JobBuilder`, `StepBuilder`, `ItemReader`, `ItemProcessor`, `ItemWriter`, `Tasklet`, and chunk sizes.
  - Render a visual **Job → Step → Reader / Processor / Writer** diagram inside **Spring Magic** when Batch beans exist.
- **Multi-Module & Spring Modulith (`src/index/springIndex.ts`, `src/services/servicesTreeProvider.ts`)**:
  - Associate each `application*.yml`, bean, endpoint, and port with its owning Maven/Gradle submodule (`moduleDir`).
  - Allow selecting the active app/module in multi-service monorepos (so port, Actuator URL, Run/Attach, and properties switch cleanly per service).
  - Detect `@ApplicationModule` (`package-info.java`) and flag illegal cross-module internal package imports.

---

## Phase 4 — GraphQL, gRPC, Spring AI, Test Intelligence, Actuator & MCP Parity

### 4.1 Spring for GraphQL
- **New Parser (`src/index/graphqlParser.ts`)**:
  - Index `@QueryMapping`, `@MutationMapping`, `@SubscriptionMapping`, `@SchemaMapping`, `@BatchMapping`, and `**/*.graphqls` schema files.
  - Surface GraphQL operations in **Endpoints Tree** (`GraphQL` group) and allow executing GraphQL `POST /graphql` queries/variables directly in **HTTP Workbench**.
  - Diagnostic `spring-graphql-n-plus-one`: Warn when `@SchemaMapping` resolves a nested object/list field without `@BatchMapping` / `DataLoader`.

### 4.2 Spring gRPC & Spring AI
- **Spring gRPC (`src/index/grpcParser.ts`)**:
  - Index `@GrpcService` / `*Grpc.*ImplBase` implementations and `**/*.proto` `service` + `rpc` definitions into **Endpoints Tree** and **Arch Map**.
- **Spring AI (`src/index/springAiParser.ts`)**:
  - Index `ChatClient`, `@Tool`, `FunctionCallback`, `VectorStore`, `EmbeddingModel`, and `Advisor` chains (`QuestionAnswerAdvisor`, `MessageChatMemoryAdvisor`).
  - Render an **AI Pipeline & Tools** card in **Spring Magic** and warn when `ChatClient.call()` runs inside `@Transactional` or on a reactive Netty event-loop thread.

### 4.3 Spring Test Context Intelligence
- **New Parser (`src/index/testParser.ts`)**:
  - Index `src/test/**/*.{java,kt}` for `@SpringBootTest`, `@WebMvcTest`, `@WebFluxTest`, `@DataJpaTest`, `@JdbcTest`, `@JsonTest`, `@GraphQlTest`, `@MockitoBean` / `@MockBean`, `@DirtiesContext`, and Testcontainers `@Container` / `@ServiceConnection`.
  - Compute **TestContext Cache Groupings** (how many distinct Spring contexts will boot during `mvn test`!) and flag `@DirtiesContext` / excessive `@MockitoBean` cache thrashing.
  - Add quick CodeLens **`▶ Run Test`** / **`▶ Debug Test`** or sidebar **Test Slices** overview.

### 4.4 Live Actuator & Companion MCP Server Parity
- **Live Actuator Extensions (`src/actuator/actuatorClient.ts`, `src/actuator/actuatorTreeProvider.ts`)**:
  - `/actuator/conditions` — Live Spring Boot Auto-Configuration Evaluation Report (`positiveMatches` vs `negativeMatches` searchable in **Spring Magic → Profiles & Conditions**!).
  - `/actuator/scheduledtasks` — Live cron/fixedRate/fixedDelay schedules with next execution times.
  - `/actuator/caches` — Live caches with one-click **Evict Cache** (`DELETE /actuator/caches/{name}`).
  - `/actuator/flyway` & `/actuator/liquibase` — Live applied migration status merged with workspace migration files.
  - `/actuator/httpexchanges` — Recent live HTTP request/response trace viewer.
- **Companion MCP Server (`src/mcp/springMcpServer.ts`)**:
  - Bring all new models into MCP tools (keeping compact token-efficient summaries):
    - `spring_dependencies_map` (workspace Maven/Gradle deps + connector catalog + matched config/Docker/code)
    - `spring_analyze_stacktrace` (Stack Trace Detective root-cause + involved connectors + matching `@ExceptionHandler`)
    - `spring_outbound_and_messaging` (Feign/`@HttpExchange`/RestClient/WebClient + Kafka/RabbitMQ/Event producer-consumer map)
    - `spring_data_caches_migrations` (JPA/Mongo/Redis/R2DBC entities, caches, Flyway/Liquibase migrations)
    - `spring_web_pipeline` (Filters, Interceptors, `@RestControllerAdvice`, GraphQL, gRPC, WebSocket, WebFlux reactive checks)
    - `spring_test_context_audit` (Spring TestContext cache reuse & `@DirtiesContext` / Testcontainers audit)

---

## Verification Checklist (Per Phase)

For every phase before packaging `spring-ultimate-*.vsix`:
1. `npm run typecheck` (`tsc --noEmit`) — zero TypeScript errors.
2. `npm run compile` (`esbuild` bundle for `dist/extension.js` and `dist/mcp-server.js`).
3. Automated Node verification tests for every new parser & diagnostic against realistic Java + Kotlin fixtures (including Lombok, WebFlux, Feign, Kafka, JPA, Flyway, GraphQL, Spring AI, and Testcontainers snippets).
4. Full generated webview `<script>` syntax validation (`new Function(...)`).
5. `npm run package` (`vsce package`) with clean VSIX output.
6. Manual smoke check in this workspace (`resilience-systems-lab`) ensuring zero regressions in activation time, Bean Graph, Concurrency & Runtime, Auto-Attach Logs, Stack Detective, and Deps Explorer.
