# Changelog

All notable changes to **Spring Ultimate** are documented in this file.

## [Unreleased]

### Testing, Tooling & CI
- Added **Vitest** unit test suite (`test/`) covering Java/Kotlin/YAML/ecosystem parsers, log & stack trace analysis, TextMate grammar rules, incremental indexing & graph building, URL/path security, webview protocol validation, and MCP server tools.
- Added **ESLint** (`typescript-eslint` with `no-floating-promises` and `no-empty`), **Prettier**, `.editorconfig`, `.vscode/launch.json`, and `.vscode/tasks.json`.
- Updated CI (`.github/workflows/ci.yml`) to run typecheck, lint, tests, `npm audit`, and single-pass VSIX packaging; added `.github/workflows/release.yml` and `.github/dependabot.yml`.
- Enabled stricter `tsconfig.json` checks (`noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`) and fixed duplicate manifest command definitions in `package.json`.

### Performance & Architecture
- Upgraded `SpringIndex` with **incremental SHA-1 content-hash caching**, chunked event-loop yielding, `withProgress` + `CancellationToken`, configurable `springUltimate.index.exclude` and `springUltimate.index.maxFiles`, a single unified `FileSystemWatcher`, deferred background UI flow scanning, and phase timing logs.
- Converted blocking synchronous `fs.*Sync` calls in runtime log tailing, log discovery, session file mirroring, and test runner detection to non-blocking `fs.promises`.
- Extracted shared `src/utils/exec.ts` and structured `OutputChannel` logger (`src/utils/logger.ts`) with `Spring Ultimate: Show Extension Logs` and `Spring Ultimate: Copy Extension Diagnostics` commands.
- Split oversized modules into `src/commands/*`, `src/index/fileScanner.ts`, `src/index/graphBuilder.ts`, `src/index/javaTokenizer.ts`, `src/runtime/logDiscovery.ts`, `src/runtime/lokiClient.ts`, `src/mcp/mcpToolDefinitions.ts`, and `src/mcp/mcpWorkspaceScanner.ts`; moved static catalogs to `src/index/data/*.json`.

### Webview Modernization & Security
- Extracted ~7.8k lines of template-string client JS and CSS into real `src/webview/workbenchClient.ts` and `src/webview/workbench.css`, bundled via `scripts/build.mjs` into `dist/webview.js` and `dist/webview.css` and loaded with strict CSP (`asWebviewUri` + nonce + JSON bootstrap).
- Added typed `postMessage` allowlist validation (`src/workbench/workbenchProtocol.ts`).
- Added loopback-by-default URL validation (`springUltimate.security.allowRemoteHosts`), confirmation prompts for mutating Actuator actions (such as cache eviction), and strict workspace path containment for MCP `spring_query_logs`.
- Improved `syntaxes/spring-embedded.tmLanguage.json` with balanced-parenthesis matching for `@Query` annotations (handling `COUNT(...)`, `IN (...)`, text blocks, and `nativeQuery = true`).
- Added `SECURITY.md` and `CONTRIBUTING.md`.

## [1.0.0] — Initial Release

### Core & Ecosystem Parity
- **Unified Spring Workbench** (opens full-width by default with Maximize `⤢` & Pop Out `↗` controls):
  - **Arch & Graph**: Interactive 60fps Bean Dependency Graph (UI → Async → Controllers → Services → Repos/Components → Config/`@Bean`/Auto-Created → Thread Pools → Messaging Channels → Outbound Clients), App Map, and adaptive MVC/WebFlux Request Lifecycle with ordered Filter/Interceptor stages and `@ExceptionHandler` exits.
  - **Spring Magic**: IoC Beans (with **All / User-Created / Auto-Created** filters and click-to-open actual class definitions via JDT LS), Deps & Connectors Explorer (46 ecosystem profiles), Profiles & Conditions (with live `/actuator/conditions`), Security Map (Servlet + WebFlux), Data/Cache/Migrations (JPA/Mongo/Redis/JDBC-R2DBC, derived query breakdowns, Spring Cache, Flyway/Liquibase), Outbound & Messaging (Feign, `@HttpExchange`, RestClient/WebClient, Gateway, Kafka/RabbitMQ/SQS/JMS/Events), and Batch/GraphQL/gRPC/Spring AI/Modulith/TestContext Audit.
  - **Concurrency & Runtime**: Virtual Threads vs. Platform Threads simulator, Netty EventLoop & pool/lock topology, live Actuator Thread Radar + `jcmd` Virtual Thread dump + 6s JFR pinning trace, JVM Memory/GC Pulse + `GC.class_histogram`, and live Actuator telemetry (Caches with one-click Evict, Scheduled Tasks, HTTP Exchanges).
  - **HTTP / Burst / SSE / GraphQL Workbench**: Quick HTTP Drawer, concurrent burst load testing with thread/pool snapshot diffs, SSE viewer, cURL/`.http` export, and response diffs.
  - **Live Logs & Stack Trace Detective**: Auto-attach terminal/sidebar/debugger/Actuator/Docker/Loki log hub + Stack Trace Detective with root-cause diagnosis, smart framework folding, and clickable global `@ExceptionHandler` matches.
- **Zero-Overhead Auto-Detection & Feature Flags**: 14 per-feature tri-state settings (`auto` / `on` / `off`, default `auto`) under `springUltimate.features.*` plus the `Spring Ultimate: Configure Feature Flags` command.
- **View-Scoped Copy AI & 18-Tool Companion MCP Server**: Strictly copies only what is visible under the active tab, sub-tab, filters, and search query; bundled zero-dependency stdio MCP server (`dist/mcp-server.js`).
