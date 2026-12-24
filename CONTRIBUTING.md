# Contributing to Spring Ultimate

Thank you for contributing to **Spring Ultimate**!

## Development Setup

1. Use Node.js 22+ (see `.nvmrc`).
2. Install dependencies:

   ```bash
   npm ci
   ```

3. Build in development mode (with sourcemaps) or watch mode:

   ```bash
   npm run compile:dev
   # or
   npm run watch
   ```

4. Press **F5** in VS Code (uses `.vscode/launch.json`) to launch the Extension Development Host.

## Scripts & Quality Gates

- `npm run typecheck` — strict TypeScript check (`tsc --noEmit`)
- `npm run lint` — ESLint check across `src/` and `test/`
- `npm test` — Vitest unit test suite for parsers, indexing, security, grammar, and MCP tools
- `npm run format:check` — Prettier formatting check
- `npm run compile` — production esbuild bundle (`extension.js`, `mcp-server.js`, `webview.js`, `webview.css`)
- `npm run package` — typecheck, compile, and package `.vsix`

## Architecture Overview

- `src/extension.ts` — Extension activation, provider wiring, and status bar lifecycle
- `src/commands/` — Modular VS Code command registrations (`actuatorAndConfigCommands`, `navigationCommands`, `mcpConfigCommands`)
- `src/index/` — Workspace index (`springIndex.ts`), chunked incremental scanner (`fileScanner.ts`), graph builder (`graphBuilder.ts`), tokenizer (`javaTokenizer.ts`), domain parsers, and JSON data catalogs (`src/index/data/`)
- `src/navigation/` — Editor CodeLens, Hover, Definition, Completion, Inlay Hints, Gutter, TreeView, and Config Language providers
- `src/actuator/` — Actuator client, Thread Radar / JFR / `jcmd` inspector, Memory Pulse / histogram inspector
- `src/runtime/` — Runtime session manager, async log discovery (`logDiscovery.ts`), Loki probe (`lokiClient.ts`), JVM workspace matcher, and live JVM log tap
- `src/workbench/` — Workbench panel host, HTML shell, data builders, and typed message protocol (`workbenchProtocol.ts`)
- `src/webview/` — Browser-bundled Workbench client (`workbenchClient.ts`) and stylesheet (`workbench.css`)
- `src/mcp/` — Bundled zero-dependency stdio MCP server (`springMcpServer.ts`, `mcpToolDefinitions.ts`, `mcpWorkspaceScanner.ts`)
- `src/utils/` — Shared non-shell `execFileAsync`, `OutputChannel` logger, URL/path security helpers, and temp artifact store

## Pull Request Checklist

- Add or update unit tests in `test/` for any parser, indexing, security, or MCP change.
- Ensure `npm run typecheck && npm run lint && npm test` passes with 0 errors.
- Avoid synchronous filesystem calls (`fs.*Sync`) on hot extension-host paths.
