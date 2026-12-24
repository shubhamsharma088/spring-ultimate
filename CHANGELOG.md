# Changelog

All notable changes to **Spring Ultimate** are documented in this file.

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
