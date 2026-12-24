# Spring Ultimate v1.0 — Visual Spring Boot & Java/Kotlin Ecosystem Toolkit

Lightweight, lag-free Spring Boot toolkit for **any VS Code–based IDE** (**VS Code, Antigravity IDE, Cursor, Windsurf, VSCodium** — `vscode ^1.85.0`, zero runtime npm dependencies, ~300 KB VSIX).

Built to make **hidden Spring & JVM mechanics visually obvious** without running a separate language-server JVM — with **zero-overhead auto-detection** so ecosystem features stay idle unless detected in your project, view-scoped **Copy AI** buttons, and a bundled **19-tool Companion MCP Server** (auto-registered in VS Code Copilot + one-click Cursor setup).

---

## Key Features

### 1. Unified Spring Ultimate Workbench (`Cmd+Alt+V` / `Ctrl+Alt+V`)

Opens full-width by default (configurable via `springUltimate.workbenchOpenMode`: `active` | `newWindow` | `beside`) with one-click **Maximize (`⤢`)**, **Pop Out (`↗`)**, **Quick HTTP Drawer**, **Dockable Live Logs**, and view-scoped **Copy AI**:

- **Arch & Graph (`Cmd+Alt+G` / `Ctrl+Alt+G`)**:
  - **Interactive Bean Dependency Graph**: 60fps draggable SVG graph spanning **Frontend UI → Async/Events → Controllers → Services → Repos/Components → Config/`@Bean`/Auto-Created Beans → Thread Pools → Messaging Channels → Outbound Clients**. Filter by bean origin (`All` / `User-Created` / `Auto-Created`), view mode (`All`, `Concurrency`, `UI Flow`, `1-Hop`, `Upstream`, `Downstream`, `Cycles`), search, Mermaid export, and hover Javadoc/KDoc cards.
  - **App Map**: Layered overview with `All Beans` / `User-Created` / `Auto-Created` pills and direct jump to source or JAR class definitions.
  - **Request Lifecycle**: Adaptive **Servlet MVC** and **WebFlux Reactive** (`Netty EventLoop → WebFilter → DispatcherHandler → Mono/Flux`) pipeline stages, ordered Filter/Interceptor stages, wired bean chain, and global `@ExceptionHandler` exits.
- **Spring Magic** *(adaptive sub-tabs — only shown when detected or forced on)*:
  - **IoC & Annotations**: Unified table of **User-Created** and **Auto-Created (Spring Boot)** beans (live from `/actuator/beans` when running, or statically inferred from starters when offline) with click-to-open actual class definitions, plus an Auto-Detected Features overview.
  - **Deps & Connectors Explorer**: Maps `pom.xml` / `build.gradle*` dependencies against 46 curated Java & Spring library profiles (protocols, auto-config, matched YAML keys, Docker sidecars, gotchas, and signature exceptions).
  - **Profiles & Conditions**: `@Profile` / `@ConditionalOn*` `ACTIVE` vs `SKIPPED` matrix + searchable live `/actuator/conditions`.
  - **Security Map**: Servlet `SecurityFilterChain`, WebFlux `SecurityWebFilterChain`, `requestMatchers`/`pathMatchers`, and `@PreAuthorize`/`@Secured`/`@RolesAllowed`.
  - **Data, Cache & Migrations**: Multi-store `@Entity`/`@Document`/`@RedisHash`/JDBC-R2DBC models, derived repository query SQL breakdowns, `@Cacheable`/`@CacheEvict` map, deep `@Transactional` diagnostics, and Flyway/Liquibase schema migration timelines merged with live Actuator status.
  - **Outbound & Messaging**: `@FeignClient`, Spring 6/7 `@HttpExchange` & `@ImportHttpServices` interface groups (with API versioning), `RestClient`/`WebClient`/`RestTemplate`, Spring Cloud Gateway routes, `@RefreshScope`, and Kafka/RabbitMQ/SQS/JMS/Stream/ApplicationEvent producer ↔ channel ↔ consumer topology.
  - **Batch, GraphQL, gRPC, Spring AI & Tests**: Spring Batch `Job → Step → Reader/Processor/Writer` flow, GraphQL operations + N+1 checks + `/graphql` runner, gRPC `@GrpcService`/`.proto`, Spring AI configured models + model-ID autocomplete/deprecation checks + `ChatClient`/`@Tool`/`VectorStore`/`Advisor`, interactive Spring Modulith SVG architecture diagram (with Mermaid export & Explorer `EX`/`IN` badges), and TestContext Cache Audit (`@DirtiesContext`, `@MockitoBean`, Testcontainers).
- **Concurrency & Runtime (`Cmd+Alt+T` / `Ctrl+Alt+T`)**:
  - **Pool & Lock Topology** (Tomcat, Netty EventLoop, Virtual Threads, HikariCP, Resilience4j bulkheads, code executors, thread hops, locks, `@Transactional` crossings).
  - **Virtual Threads vs. Platform Threads Simulator**.
  - **Live Threads / `jcmd` / JFR**: Actuator `/threaddump` swimlanes, Lock-Wait & Deadlock SVG graph, JDK 21+ `jcmd Thread.dump_to_file` Virtual Thread tree, and 6s JFR pinning trace (`jdk.VirtualThreadPinned`).
  - **Health & Actuator / JVM Memory & GC**: Live health, Resilience4j, Caches with one-click **Evict**, Scheduled Tasks, HTTP Exchanges, Heap/Metaspace/GC pulse, and `jcmd GC.class_histogram`.
- **HTTP / Burst / SSE / GraphQL Workbench**: Single requests, Quick HTTP Drawer, concurrent burst load testing with Before → Mid-Burst → After thread/pool & Resilience4j diffs, SSE stream viewer, GraphQL `POST /graphql`, `{{var}}` environments, cURL/`.http` export, and native VS Code diff.
- **Live Logs & Stack Trace Detective (`Cmd+Alt+L` / `Ctrl+Alt+L`)**: Auto-attaches to integrated terminals, sidebar runs, Java debug sessions, Actuator `/logfile`, Docker Compose, local files, or Grafana Loki — plus **Stack Trace Detective** with root-cause chain analysis, smart framework folding, connector DNA, and clickable workspace `@ExceptionHandler` badges.

### 2. Sidebar Views & Editor Intelligence (Java, Kotlin, Lombok, YAML & `.properties`)

- **Spring Endpoints**: HTTP Controllers, `WS / STOMP`, `GraphQL`, `gRPC`, and Async/Scheduled triggers.
- **Spring Beans**: Searchable tree with **All / User-Created Only / Auto-Created Only** filtering, consumer/dependency drill-downs, hover mini-graph SVG, and click-to-open actual class definitions (including JAR classes via Java LS).
- **Spring Properties (`Cmd+Alt+P` / `Ctrl+Alt+P`)**: YAML-compacted tree uniting supplied config and Spring Boot defaults with search, mode filter, click-to-override, and copy as YAML / `.properties` / AI Summary.
- **Live Actuator & Services/Docker**: Grouped User vs. Auto live beans, live logger level updates, live cache eviction, multi-module service selector, and Docker Compose controls.
- **Editor Diagnostics & Intelligence**: Lombok `@RequiredArgsConstructor`/`@AllArgsConstructor` DI, Kotlin parity, `@Inherited` & custom stereotype meta-annotation resolution, embedded JPQL/SQL/SpEL syntax highlighting in Java/Kotlin annotation strings, `@Value("${...}")` / SpEL / `getProperty(...)` / `@ConditionalOnProperty` property autocomplete, Spring AI model-ID completion, Spring Security SpEL (`@PreAuthorize`, `#param`, `@bean`) & context-aware class annotation completions, SpEL `#paramName` mismatch validation, type-filtered `@Qualifier` and `@Bean(initMethod/destroyMethod)` autocomplete & navigation, bi-directional Spring AOP Pointcut ↔ Advised Target navigation & `@Pointcut` click-through, Spring Data `@Query` JPQL field/entity/`:param` Go-to-Definition & alias/parameter occurrence highlights, Spring Framework 7 API-versioned cURL, Spring Boot `latestPatch`/EOL checks in `pom.xml`/`build.gradle` with upgrade Quick Fix, rich `@ConditionalOnProperty` & `@DependsOn` hovers, native YAML/properties Outline symbols & `${...}` placeholder occurrence highlights, derived repository query hovers, inlay hints, Quick Fixes, Run/Debug Test CodeLenses, and 18+ Spring diagnostics.

---

## Zero-Overhead Auto-Detection & Feature Flags

Every ecosystem module defaults to `"auto"` (idle until detected in your project) and can be individually set to `"auto"`, `"on"`, or `"off"` via **`Spring Ultimate: Configure Feature Flags`** or `springUltimate.features.*` in VS Code Settings:

- `lombok`, `webFlux`, `webPipeline`, `outboundClients`, `messaging`, `dataAndCaching`, `migrations`, `batch`, `graphql`, `grpc`, `springAi`, `testIntelligence`, `modulith`, `extendedActuator`.

---

## Bundled Companion MCP Server (19 Tools)

Automatically registered in VS Code Copilot via the native MCP provider API, or run **`Spring Ultimate: Setup / Copy MCP Server Config`** to copy stdio MCP config for Antigravity, Cursor, Windsurf, or merge into `.vscode/mcp.json` / `.cursor/mcp.json` (`dist/mcp-server.js`, zero runtime dependencies):

| Tool | Purpose |
| --- | --- |
| `spring_list_endpoints` | List REST endpoints (MVC + WebFlux) & async triggers |
| `spring_list_beans` | List User-Created and/or Auto-Created beans (`origin: all \| user \| auto`) & wiring |
| `spring_resolve_property` | Resolve property keys/prefixes with placeholders, profiles & Java usages |
| `spring_ui_flows` | Compact Frontend UI → API → Controller flow map |
| `spring_concurrency_map` | Virtual thread mode, pools, thread hops, locks & `@Transactional` crossings |
| `spring_magic_report` | `@Profile`/`@ConditionalOn*` matrix, Security rules & JPA sightlines |
| `spring_actuator_snapshot` | Live Health, Resilience4j, profiles, metrics & loggers |
| `spring_thread_radar` | Live Actuator threads, deadlocks + optional `jcmd` VT tree & JFR pinning |
| `spring_memory_pulse` | Live Heap/Metaspace/GC/CPU + optional `jcmd GC.class_histogram` |
| `spring_run_burst_test` | Concurrent load test with latency percentiles, Resilience4j & thread diff |
| `spring_query_logs` | Query & parse structured Spring logs from Loki, Actuator, or file |
| `spring_set_log_level` | Dynamically update a Spring Boot logger level without restart |
| `spring_dependencies_map` | Maven/Gradle deps mapped to the 46-profile connector catalog |
| `spring_analyze_stacktrace` | Stack Trace Detective root cause, connectors & matching `@ExceptionHandler` |
| `spring_outbound_and_messaging` | Feign/`@HttpExchange`/RestClient/WebClient, Gateway & Kafka/Rabbit/Event topology |
| `spring_data_caches_migrations` | Multi-store entities, derived queries, caches, deep `@Transactional` & Flyway/Liquibase |
| `spring_web_pipeline` | WebFlux status, Filters, Interceptors, `@RestControllerAdvice`, WS, GraphQL & gRPC |
| `spring_test_context_audit` | Spring TestContext cache groups, `@DirtiesContext` & Testcontainers audit |
| `spring_modulith_map` | Spring Modulith modules (explicit & implicit), exposed vs internal types, inter-module deps & violations |

---

## Architecture & Development

Spring Ultimate is organized into modular subsystems:

- `src/extension.ts` + `src/commands/` — Extension lifecycle, status bars, and modular command handlers
- `src/index/` — Incremental content-hashed `SpringIndex`, chunked `fileScanner`, `graphBuilder`, `javaTokenizer`, Spring ecosystem parsers, and JSON catalogs (`src/index/data/`)
- `src/navigation/` — CodeLens, Hover, Definition, Completion, Inlay Hints, Gutter, Config Language, and TreeView providers
- `src/actuator/` & `src/runtime/` — Actuator client, Thread/JFR/Memory inspectors, async log discovery, Loki probe, and JVM workspace matching
- `src/workbench/` & `src/webview/` — Strict-CSP Workbench panel host, typed `workbenchProtocol` validator, and esbuild-bundled browser JS/CSS (`dist/webview.js`, `dist/webview.css`)
- `src/mcp/` — Bundled standalone stdio MCP server (`dist/mcp-server.js`)
- `src/utils/` — Shared non-shell `execFileAsync`, `OutputChannel` logger, URL/path security guards, and temp artifact store

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) for contributor workflow and security guarantees.

## Build & Install

```bash
npm ci
npm run typecheck && npm run lint && npm test
npm run package
code --install-extension spring-ultimate-1.0.0.vsix
# Also works with: antigravity / cursor / windsurf / codium
```

Or run **`Extensions: Install from VSIX...`** in the Command Palette and select `spring-ultimate-1.0.0.vsix`.

## License

MIT — see the `LICENSE` file in this repository.
