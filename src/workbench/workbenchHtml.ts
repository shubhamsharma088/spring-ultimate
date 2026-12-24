import * as crypto from 'crypto';
import { HttpPayload, WorkbenchRoute, WorkbenchSection } from './workbenchTypes';
import { buildWorkbenchStyles } from './workbenchStyles';
import { buildArchAndGraphScript } from './workbenchClientArch';
import { buildMagicAndConcurrencyScript } from './workbenchClientMagicConc';
import { buildHttpAndLogsScript } from './workbenchClientHttpLogs';

export function buildWorkbenchHtml(
  initialHttp: HttpPayload,
  initialRoute: Pick<WorkbenchRoute, 'section' | 'sub'> = { section: 'arch', sub: 'graph' }
): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const serializedHttp = JSON.stringify(initialHttp).replace(/</g, '\\u003c');
  const startSection: WorkbenchSection = initialRoute.section ?? 'arch';
  const startSub = initialRoute.sub ?? (startSection === 'arch' ? 'graph' : startSection === 'magic' ? 'ioc' : startSection === 'concurrency' ? 'topology' : initialHttp.mode || 'single');
  const serializedRoute = JSON.stringify({ section: startSection, sub: startSub }).replace(/</g, '\\u003c');

  const tabAttrs = (sec: WorkbenchSection) =>
    sec === startSection ? 'aria-selected="true" focusgroupstart tabindex="0"' : 'aria-selected="false" tabindex="-1"';
  const cachedPanelAttrs = (sec: WorkbenchSection) =>
    sec === startSection
      ? 'class="ws-panel ws-cached" tabindex="0"'
      : 'class="ws-panel ws-cached is-inactive" aria-hidden="true" inert';
  const untilFoundAttrs = (sec: WorkbenchSection) =>
    sec === startSection ? 'class="ws-panel" tabindex="0"' : 'class="ws-panel" hidden="until-found"';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; object-src 'none'; base-uri 'none';">
  <title>Spring Ultimate Workbench</title>
  <style nonce="${nonce}">
    ${buildWorkbenchStyles()}
  </style>
</head>
<body>
  <div class="wb-shell">
    <!-- Single Compact Sticky Top Bar (<12% viewport height) -->
    <header class="wb-header">
      <div class="wb-brand">
        <button id="wb-profile-btn" class="wb-profile-btn" type="button" title="Switch active Spring profile">
          <span id="wb-app-name">Spring Ultimate</span>
          <span id="wb-profile-meta" class="wb-profile-meta muted"></span>
        </button>
      </div>

      <div id="wb-tablist" class="wb-tablist" role="tablist" focusgroup="tablist nomemory" aria-label="Spring Ultimate workspaces">
        <button type="button" role="tab" id="tab-arch" ${tabAttrs('arch')}>Arch &amp; Graph</button>
        <button type="button" role="tab" id="tab-magic" ${tabAttrs('magic')}>Spring Magic</button>
        <button type="button" role="tab" id="tab-concurrency" ${tabAttrs('concurrency')}>Concurrency &amp; Runtime</button>
        <button type="button" role="tab" id="tab-http" ${tabAttrs('http')}>HTTP &amp; Burst</button>
        <button type="button" role="tab" id="tab-logs" ${tabAttrs('logs')}>Logs</button>
      </div>

      <div class="wb-actions" role="toolbar" focusgroup="toolbar wrap" aria-label="Workbench actions">
        <button id="btn-toggle-logs-dock" type="button" aria-pressed="false" title="Dock or close Live Logs at the bottom while working in other tabs">Logs Dock</button>
        <button id="btn-copy-ai" class="primary" type="button" title="Copy token-efficient summary of the active view for agent chat">Copy AI</button>
        <span role="separator" aria-orientation="vertical"></span>
        <button id="btn-maximize-wb" type="button" aria-label="Maximize or restore Workbench width" title="Toggle full-screen Workbench width">⤢</button>
        <button id="btn-more-menu" type="button" popovertarget="wb-more-pop" aria-label="More workbench actions" title="More workbench actions">⋯</button>
      </div>

      <div id="wb-more-pop" popover="auto" class="wb-menu-pop">
        <button id="btn-quick-http" type="button">Quick HTTP Drawer</button>
        <button id="btn-select-module" type="button">Select Service / Module…</button>
        <button id="btn-configure-features" type="button">Feature Flags (Auto / Disable)…</button>
        <button id="btn-refresh" type="button">Refresh Workspace Index</button>
        <button id="btn-pop-out" type="button">Pop Out to New Window ↗</button>
      </div>
    </header>

    <!-- Persistent Live Region for Screen-Reader Action Feedback -->
    <p id="wb-live-status" class="sr-only" role="status" aria-live="polite"></p>

    <!-- Unified Single-Grid Workspace Stage -->
    <main class="wb-stage">
      <!-- 1. ARCHITECTURE & BEAN GRAPH (State-cached via content-visibility: hidden) -->
      <section id="ws-arch" ${cachedPanelAttrs('arch')} role="tabpanel" aria-labelledby="tab-arch">
        <div class="ws-fill-inner">
          <div class="sub-bar-wrap">
            <div id="arch-sub-bar" class="sub-pills"></div>
            <span id="graph-stats" class="muted"></span>
          </div>

          <!-- Interactive Bean Graph Sub-View -->
          <div id="arch-graph-view" class="graph-view">
            <div class="graph-toolbar">
              <input id="graph-filter" class="graph-filter-input" type="search" placeholder="Filter beans, @stereotype, or package..." aria-label="Filter beans"
                     autocorrect="off" autocapitalize="none" spellcheck="false" />
              <div role="toolbar" focusgroup="toolbar wrap" aria-label="Bean graph controls" aria-controls="graph-svg">
                <div role="group" aria-label="Graph view mode">
                  <select id="graph-view-mode" aria-label="Graph view mode">
                    <option value="all">Mode: All (UI + Beans)</option>
                    <option value="concurrency">Mode: Concurrency &amp; Thread Hops Only</option>
                    <option value="uiFlow">Mode: UI → Backend Flow Only</option>
                    <option value="focus1">Mode: 1-Hop Neighborhood</option>
                    <option value="upstream">Mode: Upstream Blast Radius</option>
                    <option value="downstream">Mode: Downstream Dependencies</option>
                    <option value="cycles">Mode: Circular Dependencies Only</option>
                  </select>
                  <select id="graph-bean-origin" aria-label="Filter beans by origin">
                    <option value="all">Beans: All (User + Auto)</option>
                    <option value="user">Beans: User-Created Only</option>
                    <option value="auto">Beans: Auto-Created Only</option>
                  </select>
                </div>
                <span role="separator" aria-orientation="vertical"></span>
                <div role="group" aria-label="Display and export">
                  <button id="btn-graph-display" type="button" popovertarget="graph-display-pop" title="Configure graph layers and colors">Display ▾</button>
                  <button id="btn-graph-export" type="button" popovertarget="graph-export-pop" title="Export graph for AI or Mermaid">Export ▾</button>
                  <button id="graph-clear-focus" type="button" hidden>Show Full Graph</button>
                </div>
              </div>
            </div>

            <div id="graph-display-pop" popover="auto" class="wb-menu-pop align-start">
              <select id="graph-color-mode" aria-label="Node color scheme">
                <option value="stereotype">Color: Layer / Stereotype</option>
                <option value="package">Color: Package</option>
              </select>
              <button id="graph-toggle-ui" type="button" aria-pressed="true">UI Layer: ON</button>
              <button id="graph-toggle-threads" type="button" aria-pressed="true">Threads &amp; Pools: ON</button>
              <button id="graph-toggle-docs" type="button" aria-pressed="true">Hover Javadoc: ON</button>
              <button id="graph-toggle-legend" type="button" aria-pressed="false">Legend: OFF</button>
            </div>

            <div id="graph-export-pop" popover="auto" class="wb-menu-pop align-start">
              <button id="graph-copy-ai" type="button" class="primary">Copy AI Context (compact)</button>
              <button id="graph-copy-mermaid" type="button">Copy Mermaid Flowchart</button>
            </div>

            <div id="graph-legend-bar" class="legend" hidden>
              <span><span class="dot dot-ui"></span>UI</span>
              <span><span class="dot dot-async"></span>Async</span>
              <span><span class="dot dot-ctrl"></span>Controller</span>
              <span><span class="dot dot-svc"></span>Service</span>
              <span><span class="dot dot-repo"></span>Repo/Component</span>
              <span><span class="dot dot-cfg"></span>Config/@Bean</span>
              <span><span class="dot dot-auto"></span>Auto-Created</span>
              <span><span class="dot dot-pool"></span>Thread Pool</span>
              <span><span class="dot dot-channel"></span>Channel/Topic</span>
              <span><span class="dot dot-outbound"></span>Outbound Client</span>
              <span>• Drag: move • Click: inspect • Dbl-click: jump • Scroll: zoom</span>
            </div>

            <div id="graph-cycle-banner" class="cycle-banner" hidden></div>

            <div id="graph-stage" class="graph-stage">
              <div id="canvas-wrap" class="canvas-wrap">
                <svg id="graph-svg" xmlns="http://www.w3.org/2000/svg"></svg>
                <div id="graph-empty-note" class="graph-empty-note" hidden></div>
                <div id="hover-card" class="hover-card" popover="hint"></div>
                <div class="zoom-controls" role="toolbar" aria-orientation="vertical" focusgroup="toolbar wrap block" aria-label="Graph zoom controls" aria-controls="graph-svg">
                  <button id="graph-zoom-in" type="button" aria-label="Zoom in" title="Zoom in">+</button>
                  <button id="graph-zoom-out" type="button" aria-label="Zoom out" title="Zoom out">−</button>
                  <span role="separator" aria-orientation="horizontal"></span>
                  <button id="graph-zoom-fit" type="button" aria-label="Fit graph to view" title="Fit graph to view">Fit</button>
                  <button id="graph-reset-layout" type="button" aria-label="Reset dragged node positions" title="Reset dragged node positions">↺</button>
                </div>
              </div>
              <aside id="inspector" class="graph-inspector vt-scope" hidden aria-label="Selected bean inspector"></aside>
            </div>

            <div id="graph-footer-legend" class="footer-legend" hidden>
              <strong>Badges:</strong>
              <span><code>in:N</code> consumers</span>
              <span><code>out:M</code> targets</span>
              <span><code>⚡VT</code> virtual thread</span>
              <span><code>🔒sync</code> singleton lock</span>
              <span><strong>Arrows:</strong> pink = UI, gold = thread hop, blue = in, green = out, red = cycle</span>
            </div>
          </div>

          <!-- App Map & Request Lifecycle Scrollable Host -->
          <div id="arch-scroll-host" class="ws-scroll-inner arch-scroll-host vt-scope" hidden>
            <div id="arch-body" class="ws-max stack"></div>
          </div>
        </div>
      </section>

      <!-- 2. SPRING MAGIC (Searchable via hidden="until-found" + beforematch) -->
      <section id="ws-magic" ${untilFoundAttrs('magic')} role="tabpanel" aria-labelledby="tab-magic">
        <div class="ws-scroll-inner ws-reading-scroll">
          <div class="ws-max stack">
            <div class="sticky-sub-bar">
              <div id="magic-sub-bar" class="sub-pills"></div>
            </div>
            <div id="magic-body" class="stack vt-scope"></div>
          </div>
        </div>
      </section>

      <!-- 3. CONCURRENCY & RUNTIME (Searchable via hidden="until-found" + beforematch) -->
      <section id="ws-concurrency" ${untilFoundAttrs('concurrency')} role="tabpanel" aria-labelledby="tab-concurrency">
        <div class="ws-scroll-inner ws-reading-scroll">
          <div class="ws-max stack">
            <div class="sticky-sub-bar">
              <div id="conc-sub-bar" class="sub-pills"></div>
            </div>
            <div id="conc-body" class="stack vt-scope"></div>
          </div>
        </div>
      </section>

      <!-- 4. HTTP / BURST / SSE WORKSPACE (State-cached via content-visibility: hidden) -->
      <section id="ws-http" ${cachedPanelAttrs('http')} role="tabpanel" aria-labelledby="tab-http">
        <div class="ws-scroll-inner http-workspace">
          <div class="ws-max stack">
            <div class="sub-bar-wrap">
              <div id="http-sub-bar" class="sub-pills"></div>
              <div class="row">
                <span id="http-endpoint-label" class="muted mono"></span>
                <label for="http-env-select" class="muted">Env:</label>
                <select id="http-env-select" aria-label="Environment"></select>
              </div>
            </div>

            <form id="http-request-form" aria-label="HTTP request configuration">
              <div class="request-bar">
                <select id="http-method" name="method" aria-label="HTTP Method">
                  <option value="GET">GET</option>
                  <option value="POST">POST</option>
                  <option value="PUT">PUT</option>
                  <option value="PATCH">PATCH</option>
                  <option value="DELETE">DELETE</option>
                </select>
                <input id="http-url" name="url" type="text" required aria-label="Request URL"
                       autocorrect="off" autocapitalize="none" spellcheck="false"
                       placeholder="http://localhost:8080/api/... or {{baseUrl}}/api/..." />
                <div class="req-actions-wrap">
                  <button id="http-send-btn" class="primary" type="submit">Send</button>
                  <button id="http-curl-btn" type="button">cURL</button>
                  <button id="http-export-btn" type="button">.http</button>
                </div>
              </div>

              <div id="http-sub-single" class="stack">
                <div class="field">
                  <label for="http-headers">Headers (Key: Value — supports {{token}} variables)</label>
                  <textarea id="http-headers" name="headers" rows="3" autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                </div>
                <div class="field">
                  <label for="http-body">JSON Request Body</label>
                  <textarea id="http-body" name="body" rows="5" autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                </div>
                <div id="http-single-status" class="status-strip" role="status" aria-live="polite">
                  Ready — press Send to execute request.
                </div>
                <div class="row">
                  <button id="http-pin-baseline-btn" type="button">Pin Response as Diff Baseline</button>
                  <button id="http-compare-diff-btn" type="button">Compare Diff (VS Code)</button>
                  <span id="http-baseline-note" class="muted mono"></span>
                </div>
                <div class="field">
                  <label for="http-response-body">Response Body</label>
                  <pre id="http-response-body" class="http-resp-pre">(no response yet)</pre>
                </div>
                <details>
                  <summary>Response Headers</summary>
                  <pre id="http-response-headers">(none)</pre>
                </details>
              </div>

              <div id="http-sub-burst" class="stack" hidden>
                <div class="burst-grid">
                  <div class="field">
                    <label for="http-burst-total">Total Requests</label>
                    <input id="http-burst-total" type="text" inputmode="numeric" value="25" />
                  </div>
                  <div class="field">
                    <label for="http-burst-concurrency">Concurrency</label>
                    <input id="http-burst-concurrency" type="text" inputmode="numeric" value="5" />
                  </div>
                  <div class="field">
                    <label for="http-burst-delay">Delay (ms)</label>
                    <input id="http-burst-delay" type="text" inputmode="numeric" value="0" />
                  </div>
                </div>
                <div class="row">
                  <button id="http-burst-btn" class="primary" type="button">Run Burst Test</button>
                  <button id="http-burst-copy-ai" type="button" hidden>Copy AI Summary</button>
                  <div class="checkbox-row">
                    <input id="http-burst-correlate" type="checkbox" checked />
                    <label for="http-burst-correlate">Correlate Actuator State</label>
                  </div>
                  <div class="checkbox-row">
                    <input id="http-burst-threads" type="checkbox" checked />
                    <label for="http-burst-threads">Capture Thread &amp; Pool Snapshot Diff</label>
                  </div>
                </div>
                <div id="http-burst-status" class="status-strip" role="status" aria-live="polite">
                  Run concurrent load tests and track circuit breaker / thread transitions in real time.
                </div>
                <div id="http-burst-metrics" class="metrics-grid"></div>
                <div id="http-burst-timeline"></div>
                <div id="http-burst-table"></div>
              </div>

              <div id="http-sub-sse" class="stack" hidden>
                <div class="row">
                  <button id="http-sse-start-btn" class="primary" type="button">Connect SSE</button>
                  <button id="http-sse-stop-btn" type="button">Disconnect</button>
                  <button id="http-sse-clear-btn" type="button">Clear Events</button>
                  <input id="http-sse-filter" type="search" placeholder="Filter events..." aria-label="Filter SSE events"
                         autocorrect="off" autocapitalize="none" spellcheck="false" />
                </div>
                <div id="http-sse-status" class="status-strip" role="status" aria-live="polite">
                  Idle — enter an SSE endpoint (e.g. /api/events/stream) and click Connect SSE.
                </div>
                <div id="http-sse-log" class="sse-log"></div>
              </div>

              <div id="http-sub-history" class="stack" hidden>
                <div class="field">
                  <label for="http-env-vars">Active Environment Variables (JSON for {{var}} placeholders)</label>
                  <textarea id="http-env-vars" rows="4" autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                </div>
                <div class="row">
                  <button id="http-save-env-btn" type="button">Save Env Vars</button>
                  <button id="http-clear-history-btn" type="button">Clear Unpinned History</button>
                </div>
                <div id="http-history-wrap"></div>
              </div>
            </form>
          </div>
        </div>
      </section>

      <!-- 5. LIVE LOGS + STACK TRACE DETECTIVE (State-cached; #logs-live-module moves atomically via moveBefore) -->
      <section id="ws-logs" ${cachedPanelAttrs('logs')} role="tabpanel" aria-labelledby="tab-logs">
        <div class="ws-fill-inner">
          <div class="sub-bar-wrap">
            <div id="logs-sub-bar" class="sub-pills"></div>
            <span id="logs-exc-counter" class="muted"></span>
          </div>
          <div id="logs-tab-host" class="logs-host">
            <div id="logs-live-module" class="logs-module">
              <div class="logs-bar">
                <div role="toolbar" focusgroup="toolbar wrap" aria-label="Log stream controls" aria-controls="log-list">
                  <div role="group" aria-label="Stream source">
                    <button id="log-btn-run-spring" class="primary" type="button" title="Attach if Spring Boot is already running, otherwise start it in an auto-attached terminal">▶ Start / Attach</button>
                    <button id="log-btn-attach" type="button" title="Attach to an already running Spring Boot app, JVM, Actuator, Loki, or log file">Attach</button>
                    <button id="btn-logs-source" type="button" popovertarget="logs-source-pop" title="Pick log source (Actuator, Loki, Docker, File)">Source ▾</button>
                  </div>
                  <span role="separator" aria-orientation="vertical"></span>
                  <div role="group" aria-label="Stream actions">
                    <button id="log-btn-terminal" type="button" title="Focus attached VS Code terminal" hidden>Terminal</button>
                    <button id="log-btn-stop" type="button" title="Detach / stop active log stream">Detach</button>
                    <button id="log-btn-clear" type="button" title="Clear log buffer">Clear</button>
                    <button id="log-btn-export" class="logs-dock-hide" type="button" title="Export filtered logs to editor">Export</button>
                  </div>
                </div>
                <input id="log-search" class="log-search-input" type="search" placeholder="Search logs (substring or /regex/)..." aria-label="Search logs"
                       autocorrect="off" autocapitalize="none" spellcheck="false" />
              </div>

              <div id="logs-source-pop" popover="auto" class="wb-menu-pop align-start">
                <button id="log-btn-actuator-file" type="button">Actuator /logfile</button>
                <button id="log-btn-loki" type="button" hidden>Loki Live</button>
                <button id="log-btn-open-file" type="button">Tail Local File…</button>
                <button id="log-btn-active-editor" type="button">Parse Active Editor Tab</button>
                <select id="log-docker-select" aria-label="Docker Compose service" hidden></select>
              </div>

              <div class="logs-bar" role="toolbar" focusgroup="toolbar wrap" aria-label="Log level and stream filters" aria-controls="log-list">
                <div role="group" aria-label="Log levels">
                  <button id="log-lvl-ERROR" class="chip chip-err" type="button" aria-pressed="true">ERROR (0)</button>
                  <button id="log-lvl-WARN" class="chip chip-warn" type="button" aria-pressed="true">WARN (0)</button>
                  <button id="log-lvl-INFO" class="chip chip-info" type="button" aria-pressed="true">INFO (0)</button>
                  <button id="log-lvl-DEBUG" class="chip chip-debug" type="button" aria-pressed="true">DEBUG (0)</button>
                  <button id="log-lvl-OTHER" class="chip chip-raw" type="button" aria-pressed="true">RAW (0)</button>
                </div>
                <span role="separator" aria-orientation="vertical"></span>
                <div role="group" aria-label="Stream filters">
                  <button id="log-only-app" class="chip" type="button" aria-pressed="false">My App Only</button>
                  <button id="log-only-exc" class="chip" type="button" aria-pressed="false">Exceptions Only</button>
                  <button id="log-autoscroll" class="chip" type="button" aria-pressed="true">Auto-Scroll</button>
                </div>
              </div>

              <div id="log-status-line" class="status-line" role="status" aria-live="polite">
                <span id="log-status-text">Listening for Spring Boot in any terminal, sidebar, or debugger — start your app or click Attach.</span>
                <span id="log-active-filter-pill"></span>
              </div>

              <div id="log-storm-bar" class="storm-bar" hidden></div>
              <div id="log-list" class="log-list" aria-label="Structured Spring log entries"></div>
            </div>
          </div>

          <div id="logs-detective-host" class="detective-host" hidden>
            <div class="card">
              <div class="row" style="justify-content: space-between; margin-bottom: 8px;">
                <div>
                  <strong style="font-size: 0.98em;">🕵️ Stack Trace Detective &amp; Call-Journey Storyteller</strong>
                  <div class="muted" style="font-size: 0.84em;">Turns walls of Java/Spring/Proxy stack frames into a whodunit root-cause map linked to your code &amp; connectors.</div>
                </div>
                <div class="row">
                  <button id="st-copy-ai-btn" type="button" hidden>Copy AI Root-Cause Brief</button>
                </div>
              </div>
              <div class="row" style="margin-bottom: 8px;">
                <select id="st-live-exc-select" aria-label="Pick exception from live logs" style="flex: 1;">
                  <option value="">Live Log Exceptions (none captured yet)...</option>
                </select>
                <div id="st-sample-btns" class="row"></div>
              </div>
              <details id="st-paste-details" open>
                <summary class="muted" style="cursor: pointer; font-size: 0.85em; margin-bottom: 6px;">Paste any Java / Spring stack trace (from terminal, CI, or Slack)</summary>
                <div class="stack">
                  <textarea id="st-paste-input" rows="5" placeholder="Paste any Java or Spring Boot stack trace here (including Caused by: chains)..." autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                  <div class="row">
                    <button id="st-analyze-btn" class="primary" type="button">🔍 Investigate Stack Trace</button>
                    <button id="st-clear-btn" type="button">Clear</button>
                  </div>
                </div>
              </details>
            </div>
            <div id="st-report-body" class="stack"></div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <!-- PHASE 2: QUICK HTTP MODAL SLIDE-OVER <dialog> DRAWER -->
  <dialog id="http-drawer" class="drawer-dialog" aria-labelledby="http-drawer-title">
    <div id="http-drawer-scroller" class="drawer-scroller">
      <div id="http-drawer-sheet" class="drawer-sheet">
        <div class="drawer-head">
          <div>
            <h1 id="http-drawer-title">Quick HTTP Runner</h1>
            <span id="drawer-endpoint-chip" class="muted mono"></span>
          </div>
          <div class="row">
            <button id="drawer-promote-btn" type="button" title="Move this request into the full HTTP & Burst tab">Full Tab ⤢</button>
            <button id="http-drawer-close" type="button" class="ghost" aria-label="Close Quick HTTP Drawer" autofocus>×</button>
          </div>
        </div>
        <div class="drawer-body">
          <form id="drawer-http-form" class="stack">
            <div class="drawer-req-row">
              <select id="drawer-method" aria-label="HTTP Method">
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
              <input id="drawer-url" type="text" required aria-label="Request URL"
                     autocorrect="off" autocapitalize="none" spellcheck="false" />
              <button class="primary" type="submit">Send</button>
            </div>
            <details>
              <summary class="muted">Headers &amp; JSON Body</summary>
              <div class="stack drawer-details-body">
                <div class="field">
                  <label for="drawer-headers">Headers</label>
                  <textarea id="drawer-headers" rows="2" autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                </div>
                <div class="field">
                  <label for="drawer-body">JSON Body</label>
                  <textarea id="drawer-body" rows="4" autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                </div>
              </div>
            </details>
            <div class="row">
              <button id="drawer-burst-btn" type="button">⚡ Burst + Thread Diff →</button>
              <button id="drawer-curl-btn" type="button">Copy cURL</button>
            </div>
          </form>
          <div id="drawer-status" class="status-strip" role="status" aria-live="polite">
            Ready — press Send to test without leaving your current view.
          </div>
          <div class="field drawer-resp-field">
            <label for="drawer-resp-body">Response</label>
            <pre id="drawer-resp-body" class="drawer-resp-pre">(no response yet)</pre>
          </div>
        </div>
      </div>
    </div>
  </dialog>

  <!-- PHASE 2: NON-MODAL DOCKABLE LIVE LOGS PANEL (<dialog popover="manual">) -->
  <dialog id="logs-dock" class="logs-dock" popover="manual" aria-labelledby="logs-dock-title">
    <div class="logs-dock-head">
      <h2 id="logs-dock-title">Live Logs (Docked — workspace above stays interactive)</h2>
      <div class="row">
        <button id="logs-dock-expand" type="button" title="Expand live logs to full Logs tab without losing scroll or stream state">Full Tab ⤢</button>
        <button id="logs-dock-close" type="button" class="ghost" aria-label="Close docked logs">×</button>
      </div>
    </div>
    <div class="logs-dock-body">
      <div id="logs-dock-host" class="logs-host"></div>
    </div>
  </dialog>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const initialHttp = ${serializedHttp};
    const initialRoute = ${serializedRoute};

    const wbShellEl = document.querySelector('.wb-shell');
    const liveStatusEl = document.getElementById('wb-live-status');
    const wbAppNameEl = document.getElementById('wb-app-name');
    const wbProfileMetaEl = document.getElementById('wb-profile-meta');
    const wbTablist = document.getElementById('wb-tablist');

    let vizState = null;
    let latestLive = null;
    let latestMemory = null;
    let latestHistogram = null;
    let latestRadar = null;
    let latestJcmd = null;
    let latestJfr = null;

    let activeSection = initialRoute.section || 'arch';
    const subView = {
      arch: initialRoute.section === 'arch' && initialRoute.sub ? initialRoute.sub : 'graph',
      magic: initialRoute.section === 'magic' && initialRoute.sub ? initialRoute.sub : 'ioc',
      concurrency: initialRoute.section === 'concurrency' && initialRoute.sub ? initialRoute.sub : 'topology',
      http: initialRoute.section === 'http' && initialRoute.sub ? initialRoute.sub : (initialHttp.mode || 'single'),
      logs: initialRoute.section === 'logs' && initialRoute.sub ? initialRoute.sub : 'stream',
    };

    let selectedEndpointIdx = 0;
    let activeStep = 0;
    let playTimer = null;

    let simScenario = 'virtual';
    let simReqCount = 12;
    let simTimer = null;
    let simState = null;
    let simDom = null;

    function announceStatus(text) {
      if (!liveStatusEl) return;
      liveStatusEl.textContent = '';
      requestAnimationFrame(() => { liveStatusEl.textContent = text; });
    }

    // Phase 3: Element-Scoped View Transitions (never blocks sticky headers or top-layer popovers)
    const supportsScopedVT = 'startViewTransition' in Element.prototype;
    const prefersReducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function runScopedTransition(scopeEl, updateDOM, afterFocusFn) {
      const canAnimate =
        supportsScopedVT &&
        scopeEl &&
        !prefersReducedMotion() &&
        !scopeEl.hidden &&
        scopeEl.getBoundingClientRect().width > 0;
      if (!canAnimate) {
        updateDOM();
        if (afterFocusFn) afterFocusFn();
        return;
      }
      try {
        const transition = scopeEl.startViewTransition(() => {
          updateDOM();
        });
        transition.ready.catch(() => {});
        if (afterFocusFn) {
          transition.finished.finally(() => afterFocusFn());
        }
      } catch {
        updateDOM();
        if (afterFocusFn) afterFocusFn();
      }
    }

    // Phase 3: Accessible Roving-Tabindex Toolbar Fallback + Native Interest-Invoker Tooltips
    function initToolbarEnhancements() {
      const toolbars = document.querySelectorAll('[role="toolbar"]');
      if (!('focusGroup' in HTMLElement.prototype)) {
        toolbars.forEach((bar) => {
          const getVisibleItems = () => [...bar.querySelectorAll('button:not([hidden]), select:not([hidden])')];
          // Ensure even initially hidden controls start at tabindex="-1" so they never create a second tab stop when revealed
          bar.querySelectorAll('button, select').forEach((el) => { el.tabIndex = -1; });
          const initItems = getVisibleItems();
          if (initItems[0]) initItems[0].tabIndex = 0;

          bar.addEventListener('focusin', (ev) => {
            const items = getVisibleItems();
            if (!items.includes(ev.target)) return;
            bar.querySelectorAll('button, select').forEach((el) => { el.tabIndex = el === ev.target ? 0 : -1; });
          });

          bar.addEventListener('keydown', (ev) => {
            const items = getVisibleItems();
            const idx = items.indexOf(ev.target);
            if (idx < 0) return;
            const vertical = bar.getAttribute('aria-orientation') === 'vertical';
            const rtl = getComputedStyle(bar).direction === 'rtl';
            const steps = vertical
              ? { ArrowDown: 1, ArrowUp: -1 }
              : { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 };
            let nextIdx = -1;
            if (ev.key in steps) {
              nextIdx = (idx + steps[ev.key] + items.length) % items.length;
            } else if (ev.key === 'Home') {
              nextIdx = 0;
            } else if (ev.key === 'End') {
              nextIdx = items.length - 1;
            }
            if (nextIdx >= 0) {
              ev.preventDefault();
              items.forEach((el, i) => { el.tabIndex = i === nextIdx ? 0 : -1; });
              items[nextIdx].focus();
            }
          });
        });
      }

      // Progressively upgrade toolbar icon/action titles to popover="hint" + interestfor where both work natively
      // Skip [popovertarget] buttons so menu triggers don't compete with hint popovers
      if ('interestForElement' in HTMLButtonElement.prototype && CSS.supports('position-area', 'block-end')) {
        let tipIdx = 0;
        toolbars.forEach((bar) => {
          const vertical = bar.getAttribute('aria-orientation') === 'vertical';
          bar.querySelectorAll('button[title]:not([popovertarget])').forEach((btn) => {
            const tipText = (btn.getAttribute('title') || '').trim();
            if (!tipText) return;
            const tipId = 'wb-tip-' + (++tipIdx);
            const tip = document.createElement('div');
            tip.id = tipId;
            tip.className = 'wb-tooltip' + (vertical ? ' wb-tooltip-side' : '');
            tip.setAttribute('popover', 'hint');
            tip.textContent = tipText;
            const accName = (btn.getAttribute('aria-label') || btn.textContent || '').trim().replace(/\\s+/g, ' ');
            if (accName.toLowerCase() !== tipText.toLowerCase()) {
              tip.setAttribute('role', 'tooltip');
              if (!btn.hasAttribute('aria-describedby')) btn.setAttribute('aria-describedby', tipId);
            }
            btn.setAttribute('interestfor', tipId);
            btn.removeAttribute('title');
            document.body.appendChild(tip);
          });
        });
      }
    }

    // Phase 3: Scroll-state auto-hide fallback for reading views when container-type: scroll-state is unsupported
    if (!CSS.supports('container-type', 'scroll-state')) {
      document.querySelectorAll('.ws-reading-scroll').forEach((scroller) => {
        const stickyBar = scroller.querySelector('.sticky-sub-bar');
        if (!stickyBar) return;
        let lastY = 0;
        scroller.addEventListener('scroll', () => {
          const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          const y = Math.max(0, Math.min(scroller.scrollTop, maxScroll));
          if (y === lastY) return;
          stickyBar.classList.toggle('is-hidden', y > lastY && y > stickyBar.offsetHeight + 8);
          lastY = y;
        }, { passive: true });
      });
    }

    function pauseAllTimers() {
      if (playTimer) { clearInterval(playTimer); playTimer = null; }
      if (simTimer) {
        clearInterval(simTimer);
        simTimer = null;
        if (simDom && simDom.playBtn) simDom.playBtn.textContent = '▶ Run';
      }
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') pauseAllTimers();
    });

    function mkPill(text, onClick, title) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pill'; b.textContent = text;
      if (title) b.title = title;
      b.addEventListener('click', onClick);
      return b;
    }

    function mkBadge(text, color) {
      const sp = document.createElement('span');
      sp.className = 'badge'; sp.style.color = color; sp.textContent = text;
      return sp;
    }

    // Modern Web Guidance: Accessible, Container-Query Responsive Table Helper
    function mkResponsiveTable(ariaLabel, headers, buildRowsFn) {
      const wrap = document.createElement('div');
      wrap.className = 'table-wrapper';
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', ariaLabel);
      const tbl = document.createElement('table');
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const h of headers) {
        const th = document.createElement('th');
        th.setAttribute('scope', 'col');
        th.textContent = h;
        hr.appendChild(th);
      }
      thead.appendChild(hr);
      tbl.appendChild(thead);
      const tbody = document.createElement('tbody');
      buildRowsFn(tbody, headers);
      tbl.appendChild(tbody);
      wrap.appendChild(tbl);
      return wrap;
    }

    function renderSubBar(elId, sectionKey, items) {
      const el = document.getElementById(elId);
      if (!el) return;
      el.textContent = '';
      for (const it of items) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = it.label;
        if (subView[sectionKey] === it.key) b.className = 'active';
        b.addEventListener('click', () => {
          pauseAllTimers();
          subView[sectionKey] = it.key;
          const scopeEl =
            sectionKey === 'magic' ? document.getElementById('magic-body') :
            sectionKey === 'concurrency' ? document.getElementById('conc-body') :
            sectionKey === 'arch' && it.key !== 'graph' ? document.getElementById('arch-scroll-host') :
            null;
          runScopedTransition(scopeEl, () => renderActiveSection());
          if (sectionKey === 'concurrency' && it.key === 'live' && !latestRadar) {
            vscode.postMessage({ type: 'refreshThreads' });
          } else if (sectionKey === 'concurrency' && (it.key === 'health' || it.key === 'memory') && !latestMemory) {
            vscode.postMessage({ type: 'refreshLive' });
          }
        });
        el.appendChild(b);
      }
    }

    // ---- Scroll Fade IntersectionObserver Fallback (when scroll-driven animations unsupported) ----
    if (!CSS.supports('animation-timeline', 'scroll()') && wbTablist) {
      const firstTab = wbTablist.firstElementChild;
      const lastTab = wbTablist.lastElementChild;
      if (firstTab && lastTab) {
        const tabFadeObs = new IntersectionObserver(
          (entries) => {
            for (const { target, intersectionRatio } of entries) {
              wbTablist.classList.toggle(target === firstTab ? 'more-start' : 'more-end', intersectionRatio < 1);
            }
          },
          { root: wbTablist, threshold: 1, rootMargin: '1px' }
        );
        tabFadeObs.observe(firstTab);
        tabFadeObs.observe(lastTab);
      }
    }

    // ---- Unified Top-Level Section Tabs (content-visibility: hidden + hidden="until-found") ----
    const sections = [
      { key: 'arch', cached: true, tab: document.getElementById('tab-arch'), panel: document.getElementById('ws-arch') },
      { key: 'magic', cached: false, tab: document.getElementById('tab-magic'), panel: document.getElementById('ws-magic') },
      { key: 'concurrency', cached: false, tab: document.getElementById('tab-concurrency'), panel: document.getElementById('ws-concurrency') },
      { key: 'http', cached: true, tab: document.getElementById('tab-http'), panel: document.getElementById('ws-http') },
      { key: 'logs', cached: true, tab: document.getElementById('tab-logs'), panel: document.getElementById('ws-logs') },
    ];

    function selectSection(key, moveFocus = false, notifyHost = true) {
      if (typeof hideHoverCard === 'function') hideHoverCard();
      if (key !== 'arch' && playTimer) { clearInterval(playTimer); playTimer = null; }
      if (key !== 'concurrency' && simTimer) pauseAllTimers();
      activeSection = key;

      // If switching to full Logs tab, ensure live logs module moves atomically back to #logs-tab-host
      if (key === 'logs' && typeof closeLogsDock === 'function') {
        closeLogsDock(true);
      }

      sections.forEach((s) => {
        const active = s.key === key;
        s.tab.setAttribute('aria-selected', String(active));
        s.tab.toggleAttribute('focusgroupstart', active);
        s.tab.tabIndex = active ? 0 : -1;

        if (s.cached) {
          s.panel.classList.toggle('is-inactive', !active);
          s.panel.setAttribute('aria-hidden', String(!active));
          if (active) { s.panel.removeAttribute('inert'); s.panel.tabIndex = 0; }
          else { s.panel.setAttribute('inert', ''); s.panel.removeAttribute('tabindex'); }
        } else {
          if (active) { s.panel.removeAttribute('hidden'); s.panel.tabIndex = 0; }
          else { s.panel.setAttribute('hidden', 'until-found'); s.panel.removeAttribute('tabindex'); }
        }

        if (active) {
          s.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          if (moveFocus) s.tab.focus();
        }
      });

      renderActiveSection();
      if (notifyHost) vscode.postMessage({ type: 'sectionChanged', section: key, sub: subView[key] });
    }

    sections.forEach((s, idx) => {
      s.tab.addEventListener('click', () => selectSection(s.key));
      if ('focusGroup' in HTMLElement.prototype) {
        s.tab.addEventListener('focus', () => {
          if (activeSection !== s.key) selectSection(s.key, false);
        });
      } else {
        s.tab.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowRight') { e.preventDefault(); selectSection(sections[(idx + 1) % sections.length].key, true); }
          else if (e.key === 'ArrowLeft') { e.preventDefault(); selectSection(sections[(idx - 1 + sections.length) % sections.length].key, true); }
          else if (e.key === 'Home') { e.preventDefault(); selectSection(sections[0].key, true); }
          else if (e.key === 'End') { e.preventDefault(); selectSection(sections[sections.length - 1].key, true); }
        });
      }
      if (!s.cached) {
        s.panel.addEventListener('beforematch', () => selectSection(s.key));
      }
    });

    // Reliable popover menu positioning: uses native CSS Anchor Positioning where anchored properly,
    // and automatically falls back to fixed viewport coordinates if anchor positioning is unavailable or off-screen
    document.querySelectorAll('[popover].wb-menu-pop').forEach((menu) => {
      menu.addEventListener('toggle', (ev) => {
        if (ev.newState !== 'open') return;
        const trigger = document.querySelector('[popovertarget="' + menu.id + '"]');
        if (!trigger) return;
        const cssAnchored = CSS.supports('position-area', 'block-end') && CSS.supports('anchor-name', '--a');
        if (cssAnchored) {
          menu.classList.remove('js-anchored');
          menu.style.top = '';
          menu.style.left = '';
          const m = menu.getBoundingClientRect();
          const inViewport = m.width > 0 && m.top >= 0 && m.left >= 0 && m.bottom <= window.innerHeight + 2 && m.right <= window.innerWidth + 2;
          if (inViewport) return;
        }
        menu.classList.add('js-anchored');
        const t = trigger.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        const below = t.bottom + m.height + 6 <= window.innerHeight;
        menu.style.top = Math.max(6, below ? t.bottom + 4 : t.top - m.height - 4) + 'px';
        const alignStart = menu.classList.contains('align-start');
        const rawLeft = alignStart ? t.left : t.right - m.width;
        menu.style.left = Math.max(6, Math.min(rawLeft, window.innerWidth - m.width - 6)) + 'px';
      });
    });

    function renderActiveSection() {
      if (activeSection === 'arch') renderArchWorkspace();
      else if (activeSection === 'magic') renderMagicWorkspace();
      else if (activeSection === 'concurrency') renderConcurrencyWorkspace();
      else if (activeSection === 'http') renderHttpSubView();
      else if (activeSection === 'logs') renderLogsWorkspace();
    }

    ${buildArchAndGraphScript()}
    ${buildMagicAndConcurrencyScript()}
    ${buildHttpAndLogsScript()}

    // ==================== UNIFIED VIEW-SCOPED AI CONTEXT ====================
    // Strictly copies ONLY the context visible under the currently selected tab, sub-tab, filters, and toggles
    function buildActiveAiContext() {
      // 1. ARCH & GRAPH
      if (activeSection === 'arch') {
        if (subView.arch === 'graph') {
          return buildCompactGraphAiContext(selectedBeanId || '');
        }
        if (!vizState) return '';
        const s = vizState.summary;
        if (subView.arch === 'request') {
          const ep = (vizState.endpoints || [])[Math.min(selectedEndpointIdx, Math.max(0, (vizState.endpoints || []).length - 1))];
          if (!ep) return '# Spring Request Lifecycle\\nNo endpoint selected.';
          const wp = vizState.webPipeline || { isWebFlux: false, middlewares: [], exceptionHandlers: [] };
          const isReactive = Boolean(ep.isReactive || wp.isWebFlux);
          const lines = [
            '# Spring Request Lifecycle (' + (isReactive ? 'WebFlux Reactive' : 'Servlet MVC') + ')',
            'Selected Endpoint: ' + ep.method + ' ' + ep.fullUrl + ' -> ' + ep.controllerClass + '.' + ep.methodName + '()',
            'Stage Selected: #' + (activeStep + 1),
          ];
          if (ep.params && ep.params.length) {
            lines.push('Params: ' + ep.params.map((p) => '@' + p.kind + ' ' + p.javaType + ' ' + p.name).join(', '));
          }
          if (wp.middlewares && wp.middlewares.length) {
            lines.push('Middleware Pipeline: ' + wp.middlewares.map((mw) => mw.className + '[' + mw.kind + ']').join(' -> '));
          }
          if (ep.chain && ep.chain.length) {
            lines.push('Bean Chain: ' + ep.chain.map((n) => n.typeName + '(@' + n.stereotype + ')').join(' -> '));
          }
          if (wp.exceptionHandlers && wp.exceptionHandlers.length) {
            lines.push('Global @ExceptionHandlers: ' + wp.exceptionHandlers.map((eh) => eh.handledExceptions.join('/') + '=>' + eh.adviceClass + '.' + eh.methodName + '()' + (eh.httpStatus ? ':' + eh.httpStatus : '')).join(' | '));
          }
          if (ep.sampleBody) lines.push('Sample Body:\\n' + ep.sampleBody);
          return lines.join('\\n');
        }
        // subView.arch === 'map' (respects appMapBeanOrigin)
        const lines = [
          '# Spring App Map (' + s.appName + ' • beans=' + appMapBeanOrigin + ')',
          'Main=' + s.mainClass + ' | Port=' + s.port + ' | Profile=' + s.activeProfile + ' | VT=' + s.virtualThreads + (s.isWebFlux ? ' | WebFlux=true' : ''),
        ];
        if (appMapBeanOrigin !== 'auto') {
          lines.push('Controllers (' + vizState.layers.controllers.length + '): ' + vizState.layers.controllers.map((c) => c.name + '(' + c.endpointCount + ')').join(', '));
          lines.push('Services (' + vizState.layers.services.length + '): ' + vizState.layers.services.map((x) => x.name).join(', '));
          lines.push('Infra (' + vizState.layers.infra.length + '): ' + vizState.layers.infra.map((x) => '@' + x.stereotype + ' ' + x.name).join(', '));
          if (s.dockerServices && s.dockerServices.length) {
            lines.push('Docker Sidecars: ' + s.dockerServices.map((d) => d.name + (d.ports.length ? ':' + d.ports[0] : '')).join(', '));
          }
        }
        if (appMapBeanOrigin !== 'user' && vizState.autoBeans && vizState.autoBeans.length) {
          lines.push('Auto-Created Beans (' + vizState.autoBeans.length + '): ' + vizState.autoBeans.slice(0, 40).map((ab) => ab.typeName + (ab.consumers && ab.consumers.length ? '(in:' + ab.consumers.length + ')' : '')).join(', '));
        }
        return lines.join('\\n');
      }

      // 2. LOGS & STACK DETECTIVE
      if (activeSection === 'logs') {
        if (subView.logs === 'detective') {
          return buildStackDetectiveAiContext() || '# Stack Trace Detective\\nNo stack trace analyzed yet.';
        }
        const matched = allLogEntries.filter(matchesLogEntry);
        const shown = matched.slice(-40);
        const activeLevels = [...enabledLogLevels].filter((l) => l !== 'TRACE').join(',');
        const filterBits = [
          'levels=' + (activeLevels || 'none'),
          ...(logOnlyApp ? ['appOnly=true'] : []),
          ...(logOnlyExc ? ['exceptionsOnly=true'] : []),
          ...(logTagFilter ? ['tag=' + logTagFilter] : []),
          ...((logSearchEl.value || '').trim() ? ['search="' + logSearchEl.value.trim() + '"'] : []),
        ];
        return [
          '# Spring Live Logs (' + (logMeta.appName || 'Spring App') + ' • ' + filterBits.join(', ') + ')',
          'Matched: ' + matched.length + ' / ' + allLogEntries.length + ' buffered (showing last ' + shown.length + '):',
          ...shown.map((e) => '- [' + e.level + ']' + (e.timestamp ? ' ' + e.timestamp : '') + ' ' + (e.loggerSimple || '') + ': ' + e.message + (e.rootCause ? ' | Root: ' + e.rootCause : '')),
        ].join('\\n');
      }

      if (!vizState) return '';
      const s = vizState.summary;

      // 3. SPRING MAGIC (strictly scoped to selected sub-tab & active filters)
      if (activeSection === 'magic') {
        const m = vizState.magic;
        if (subView.magic === 'deps' && vizState.dependencies) {
          const dm = vizState.dependencies;
          const items = getFilteredDepItems(dm);
          const fBits = [
            'view=' + (depViewMode === 'project' ? 'My Project' : 'Field Guide'),
            ...(depCategoryFilter !== 'all' ? ['category=' + depCategoryFilter] : []),
            ...(depSearchQuery.trim() ? ['search="' + depSearchQuery.trim() + '"'] : []),
          ];
          return [
            '# Spring Dependencies & Connectors (' + s.appName + ' • ' + fBits.join(', ') + ')',
            'Spring Boot=' + (dm.springBootVersion || '?') + ' | Java=' + (dm.javaVersion || '?') + ' | Shown=' + items.length,
            ...items.slice(0, 40).map((d) => '- ' + (d.groupId ? d.groupId + ':' + d.artifactId + (d.version ? ':' + d.version : '') + ' ' : '') + '[' + d.name + (d.protocol ? ' | ' + d.protocol : '') + ']: ' + (d.tagline || '')),
          ].join('\\n');
        }
        if (subView.magic === 'ioc') {
          const shownBeans = getFilteredIocBeans();
          const fBits = [
            'beans=' + iocBeanOrigin,
            ...(iocBeanSearch.trim() ? ['search="' + iocBeanSearch.trim() + '"'] : []),
          ];
          const lines = [
            '# Spring IoC Beans (' + s.appName + ' • ' + fBits.join(', ') + ' • ' + shownBeans.length + ' shown)',
            ...shownBeans.slice(0, 60).map((b) => '- [' + (b.origin === 'user' ? 'User ' + b.order : b.order) + '] ' + b.typeName + ' (' + b.source + ') — ' + b.detail),
          ];
          if (vizState.features && vizState.features.length) {
            const act = vizState.features.filter((f) => f.active).map((f) => f.key);
            if (act.length) lines.push('Active Ecosystem Features: ' + act.join(', '));
          }
          return lines.join('\\n');
        }
        if (subView.magic === 'conditions') {
          const lines = ['# Spring Profiles & Conditions (' + s.appName + ' • activeProfile=' + m.activeProfile + ')'];
          if (m.conditions.length) {
            lines.push(...m.conditions.map((c) => '- [' + c.status + '] ' + c.targetClass + (c.targetMember ? '.' + c.targetMember : '') + ' @' + c.kind + '(' + c.expression + ') — ' + c.reason));
          } else {
            lines.push('No workspace @Profile or @ConditionalOn* annotations found.');
          }
          if (latestLive && latestLive.online && latestLive.conditions && latestLive.conditions.length) {
            const q = (liveCondSearchQuery || '').trim().toLowerCase();
            const liveFiltered = latestLive.conditions.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 40);
            lines.push('Live /actuator/conditions' + (q ? ' (filter="' + liveCondSearchQuery.trim() + '")' : '') + ' (' + liveFiltered.length + ' shown):');
            lines.push(...liveFiltered.map((c) => '- [' + (c.matched ? 'MATCHED' : 'SKIPPED') + '] ' + (c.name.split('.').pop() || c.name)));
          }
          return lines.join('\\n');
        }
        if (subView.magic === 'security') {
          const lines = ['# Spring Security Rules (' + s.appName + ')'];
          if (m.securityRules.length) {
            lines.push(...m.securityRules.map((r) => '- [' + r.kind + '] ' + r.pattern + ' => ' + r.access + ' (' + r.enclosingClass + ':' + (r.line + 1) + ')'));
          } else {
            lines.push('No SecurityFilterChain or @PreAuthorize rules detected.');
          }
          return lines.join('\\n');
        }
        if (subView.magic === 'jpa') {
          const lines = ['# Spring Data, Cache & Migrations (' + s.appName + ')'];
          for (const ins of [...(m.jpaInsights || []), ...(m.cacheInsights || [])]) lines.push('- [' + ins.severity + '] ' + ins.title);
          for (const txw of (m.deepTxWarnings || []).slice(0, 12)) lines.push('- [tx-warn] ' + txw.enclosingClass + '.' + txw.methodName + '(): ' + txw.detail);
          if (m.entities.length) lines.push('Entities: ' + m.entities.map((e) => '[' + e.storeKind + '] ' + e.entityName + (e.relations.length ? '(' + e.relations.map((r) => r.fieldName + ':' + r.fetchType).join(',') + ')' : '')).join(' | '));
          if (m.derivedQueries && m.derivedQueries.length) lines.push('Derived Queries:', ...m.derivedQueries.slice(0, 20).map((d) => '- ' + d.repositoryName + '.' + d.methodName + '() => ' + d.breakdown));
          if (m.cacheOps && m.cacheOps.length) lines.push('Cache Ops: ' + m.cacheOps.map((c) => '@' + c.kind + '(' + (c.cacheNames || []).join(',') + ') ' + c.enclosingClass).join(' | '));
          const migs = vizState.migrations || [];
          if (migs.length) lines.push('Migrations (' + migs.length + '): ' + migs.slice(0, 25).map((mg) => mg.tool + ':' + mg.version + ' ' + mg.description).join(' | '));
          return lines.join('\\n');
        }
        if (subView.magic === 'messaging') {
          const ob = vizState.outbound || { clients: [], gatewayRoutes: [], refreshScopeBeans: [] };
          const msg = vizState.messaging || { channels: [] };
          const lines = ['# Spring Outbound Clients, Gateway & Messaging (' + s.appName + ')'];
          if (ob.clients.length) lines.push('Outbound Clients:', ...ob.clients.map((c) => '- [' + c.kind + '] ' + c.enclosingClass + ' -> ' + c.targetServiceOrUrl + (c.methods.length ? ' (' + c.methods.map((x) => x.httpMethod + ' ' + x.path).join(', ') + ')' : '')));
          if (ob.gatewayRoutes.length) lines.push('Gateway Routes:', ...ob.gatewayRoutes.map((r) => '- ' + r.id + ': ' + (r.predicates || []).join(',') + ' -> ' + r.targetUri));
          if (msg.channels.length) lines.push('Messaging Channels:', ...msg.channels.map((ch) => '- [' + ch.broker + ':' + ch.channel + '] pub=' + (ch.producers.map((p) => p.enclosingClass).join(',') || 'ext') + ' -> sub=' + (ch.consumers.map((c) => c.enclosingClass + '.' + c.methodName).join(',') || 'ext')));
          return lines.join('\\n');
        }
        if (subView.magic === 'ecosystem') {
          const batch = vizState.batch || { jobs: [], steps: [] };
          const gql = vizState.graphql || { operations: [] };
          const grpc = vizState.grpc || { services: [], rpcs: [] };
          const ai = vizState.springAi || { components: [], blockingWarnings: [] };
          const ta = vizState.testAudit || { suites: [], estimatedContextBoots: 0, recommendations: [] };
          const lines = ['# Spring Ecosystem & TestContext Audit (' + s.appName + ')'];
          if (batch.jobs.length) lines.push('Batch Jobs: ' + batch.jobs.map((j) => j.jobName + '(' + j.steps.join('->') + ')').join(' | '));
          if (ai.components.length) lines.push('Spring AI: ' + ai.components.map((c) => c.kind + ':' + c.name).join(' | '));
          if (gql.operations.length) lines.push('GraphQL Ops: ' + gql.operations.map((o) => o.kind + ':' + o.parentType + '.' + o.operationName + (o.hasNPlusOneRisk ? '[N+1]' : '')).join(' | '));
          if (grpc.services.length || grpc.rpcs.length) lines.push('gRPC: ' + grpc.services.map((x) => x.className).join(',') + ' | RPCs: ' + grpc.rpcs.map((r) => r.serviceName + '.' + r.rpcName).join(', '));
          if (ta.suites.length) {
            lines.push('TestContext Audit: suites=' + ta.suites.length + ', estimatedContextBoots=' + ta.estimatedContextBoots + ', dirtiesContext=' + (ta.dirtiesContextCount || 0));
            for (const rec of ta.recommendations || []) lines.push('- WARN: ' + rec);
          }
          return lines.join('\\n');
        }
      }

      // 4. CONCURRENCY & RUNTIME (strictly scoped to selected sub-tab)
      if (activeSection === 'concurrency') {
        const cm = vizState.concurrency;
        if (subView.concurrency === 'topology') {
          const lines = [
            '# Spring Concurrency Pool & Lock Topology (' + s.appName + ')',
            'VirtualThreads=' + cm.virtualThreadsEnabled + ' | Pools: ' + cm.configPools.map((p) => p.name + '=' + p.capacity).join(' | '),
          ];
          if (cm.funnels && cm.funnels.length) lines.push('Bottleneck Funnels:', ...cm.funnels.map((f) => '- [' + f.severity + '] ' + f.title));
          if (cm.codeExecutors.length) lines.push('Code Executors: ' + cm.codeExecutors.map((e) => e.enclosingClass + '.' + e.name + ':' + (e.line + 1) + ' [' + e.detail + ']').join(' | '));
          if (cm.threadHops.length) lines.push('Thread Hops: ' + cm.threadHops.map((h) => h.enclosingClass + ':L' + (h.line + 1) + ' ' + h.label).join(' | '));
          if (cm.locks.length) lines.push('Locks: ' + cm.locks.slice(0, 15).map((l) => (l.hasBlockingNearby ? '[BLOCKING] ' : '') + l.enclosingClass + ':L' + (l.line + 1) + ' ' + l.target).join(' | '));
          return lines.join('\\n');
        }
        if (subView.concurrency === 'sim') {
          const done = simState ? simState.reqs.filter((r) => r.phase === 'done').length : 0;
          return [
            '# Virtual Thread vs Platform Thread Simulator',
            'Selected Scenario: ' + simScenario + ' | Requests: ' + simReqCount + (simState ? ' | Tick: ' + simState.tick + ' | Done: ' + done + '/' + simState.reqs.length : ''),
          ].join('\\n');
        }
        if (subView.concurrency === 'live') {
          const lines = ['# Live JVM Threads / jcmd / JFR (' + s.appName + ')'];
          if (latestRadar && latestRadar.online) {
            lines.push('Actuator Threads (' + latestRadar.fetchedAt + '): total=' + latestRadar.totalThreads + ' RUN=' + (latestRadar.stateTotals.RUNNABLE || 0) + ' WAIT=' + (latestRadar.stateTotals.WAITING || 0) + ' TIMED=' + (latestRadar.stateTotals.TIMED_WAITING || 0) + ' BLK=' + (latestRadar.stateTotals.BLOCKED || 0));
            for (const c of (latestRadar.contention || []).slice(0, 6)) lines.push('- BLOCKED: ' + c.blockedThread + ' -> ' + c.lockName + ' held by ' + c.ownerThread);
          } else {
            lines.push('Actuator Threads: not captured yet.');
          }
          if (latestJcmd && latestJcmd.ok) lines.push('jcmd VT Dump (PID ' + latestJcmd.pid + '): ' + latestJcmd.totalThreads + ' threads across ' + latestJcmd.containers.length + ' containers');
          if (latestJfr && latestJfr.ok) lines.push('JFR Pinning (' + latestJfr.durationSec + 's): pinned=' + latestJfr.pinnedCount + ', monitor=' + latestJfr.monitorContentionCount);
          return lines.join('\\n');
        }
        if (subView.concurrency === 'health') {
          const lines = ['# Live Spring Actuator Health & Telemetry (' + s.appName + ')'];
          if (!latestLive || !latestLive.online) {
            lines.push('Status: App offline (' + vizState.summary.actuatorUrl + ')');
            return lines.join('\\n');
          }
          lines.push('Health: ' + String((latestLive.health && latestLive.health.status) || 'UP') + ' @ ' + latestLive.fetchedAt);
          if (latestLive.circuitBreakers) lines.push('Circuit Breakers: ' + Object.entries(latestLive.circuitBreakers).map(([k, v]) => k + '=' + v.state).join(', '));
          if (latestLive.caches && latestLive.caches.length) lines.push('Caches: ' + latestLive.caches.map((c) => c.name + '(' + c.cacheManager + ')').join(', '));
          if (latestLive.scheduledTasks && latestLive.scheduledTasks.length) lines.push('Scheduled Tasks: ' + latestLive.scheduledTasks.map((t) => t.target.split('.').slice(-2).join('.') + '[' + t.kind + ']').join(', '));
          if (latestLive.httpExchanges && latestLive.httpExchanges.length) lines.push('Recent HTTP Exchanges (' + latestLive.httpExchanges.length + '):', ...latestLive.httpExchanges.slice(0, 12).map((ex) => '- ' + ex.method + ' ' + ex.uri + ' -> ' + ex.status + (ex.timeTakenMs !== undefined ? ' (' + ex.timeTakenMs + 'ms)' : '')));
          return lines.join('\\n');
        }
        if (subView.concurrency === 'memory') {
          const lines = ['# Live JVM Memory & GC (' + s.appName + ')'];
          if (latestMemory && latestMemory.online) {
            lines.push('Heap: ' + latestMemory.heapUsedMb + '/' + latestMemory.heapMaxMb + ' MB (' + latestMemory.heapPct + '%, committed ' + latestMemory.heapCommittedMb + ' MB)');
            lines.push('Non-Heap/Metaspace: ' + latestMemory.nonHeapUsedMb + ' MB' + (latestMemory.gcPauseCount !== undefined ? ' | GC Pauses: ' + latestMemory.gcPauseCount + ' (max ' + (latestMemory.gcPauseMaxMs || 0) + 'ms)' : '') + (latestMemory.processCpuPct !== undefined ? ' | CPU: ' + latestMemory.processCpuPct + '%' : ''));
          } else {
            lines.push('Memory Pulse: app offline or not fetched yet.');
          }
          if (latestHistogram && latestHistogram.ok) {
            lines.push('Top Heap Allocators (PID ' + latestHistogram.pid + '):', ...latestHistogram.entries.slice(0, 12).map((e) => '- #' + e.rank + ' ' + e.bytesMb + 'MB (' + e.instances + ' inst) ' + e.className));
          }
          return lines.join('\\n');
        }
      }

      // 5. HTTP / BURST / SSE / HISTORY (strictly scoped to selected sub-tab)
      if (activeSection === 'http') {
        if (subView.http === 'burst') {
          const burstTxt = buildBurstAiSummaryText();
          if (burstTxt) return burstTxt;
          return [
            '# Spring Burst Test Config',
            methodEl.value + ' ' + urlEl.value,
            'Total=' + (document.getElementById('http-burst-total').value || '25') + ' | Concurrency=' + (document.getElementById('http-burst-concurrency').value || '5') + ' | Delay=' + (document.getElementById('http-burst-delay').value || '0') + 'ms',
            'CorrelateActuator=' + document.getElementById('http-burst-correlate').checked + ' | CaptureThreads=' + document.getElementById('http-burst-threads').checked,
          ].join('\\n');
        }
        if (subView.http === 'sse') {
          const q = (sseFilterEl.value || '').trim().toLowerCase();
          const matchedSse = sseEvents.filter((ev) => !q || ev.data.toLowerCase().includes(q) || ev.eventName.toLowerCase().includes(q)).slice(-30);
          return [
            '# Spring SSE Stream (' + urlEl.value + (q ? ' • filter="' + sseFilterEl.value.trim() + '"' : '') + ')',
            'Events shown: ' + matchedSse.length + ' / ' + sseEvents.length,
            ...matchedSse.map((ev) => '- [' + ev.time + '] ' + ev.eventName + ': ' + ev.data.slice(0, 200)),
          ].join('\\n');
        }
        if (subView.http === 'history') {
          return [
            '# Spring HTTP History & Env (' + envStore.active + ')',
            'Env Vars: ' + Object.keys(envStore.envs[envStore.active] || {}).join(', '),
            ...historyList.slice(0, 20).map((h) => '- ' + (h.pinned ? '★ ' : '') + h.method + ' ' + h.url + ' -> ' + (h.status || 'ERR') + ' (' + h.durationMs + 'ms)'),
          ].join('\\n');
        }
        // subView.http === 'single'
        const lines = [
          '# Spring HTTP Request (Env: ' + envStore.active + ')',
          methodEl.value + ' ' + urlEl.value,
        ];
        if (headersEl.value.trim()) lines.push('Headers:\\n' + headersEl.value.trim());
        if (bodyEl.value.trim()) lines.push('Request Body:\\n' + bodyEl.value.trim());
        if (singleStatusEl.textContent) lines.push('Status: ' + singleStatusEl.textContent.trim());
        if (latestResponseBody) lines.push('Response Body:\\n' + (latestResponseBody.length > 2000 ? latestResponseBody.slice(0, 2000) + '\\n…(truncated)' : latestResponseBody));
        return lines.join('\\n');
      }

      return '# Spring Architecture (' + s.appName + ')\\nPort=' + s.port + ' | Profile=' + s.activeProfile + ' | VT=' + s.virtualThreads + ' | Beans=' + s.beanCount + ' | Endpoints=' + s.endpointCount;
    }

    const hideMorePop = () => {
      const p = document.getElementById('wb-more-pop');
      if (p && p.hidePopover) try { p.hidePopover(); } catch {}
    };

    // Ensure even rapid clicks or keyboard Enter/Space activations visibly show the press effect
    document.addEventListener('click', (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
      btn.classList.add('is-clicking');
      setTimeout(() => btn.classList.remove('is-clicking'), 120);
    }, true);

    document.getElementById('wb-profile-btn').addEventListener('click', () => vscode.postMessage({ type: 'switchProfile' }));
    const copyAiBtn = document.getElementById('btn-copy-ai');
    let copyAiResetTimer = null;
    copyAiBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'copyAiContext', text: buildActiveAiContext() });
      announceStatus('Copied AI Context to clipboard');
      if (copyAiResetTimer) clearTimeout(copyAiResetTimer);
      copyAiBtn.textContent = 'Copied ✓';
      copyAiResetTimer = setTimeout(() => { copyAiBtn.textContent = 'Copy AI'; }, 1200);
    });
    const maxWbBtn = document.getElementById('btn-maximize-wb');
    if (maxWbBtn) maxWbBtn.addEventListener('click', () => vscode.postMessage({ type: 'toggleMaximize' }));
    document.getElementById('btn-quick-http').addEventListener('click', () => { hideMorePop(); void openHttpDrawer(); });
    const selModBtn = document.getElementById('btn-select-module');
    if (selModBtn) selModBtn.addEventListener('click', () => { hideMorePop(); vscode.postMessage({ type: 'selectModule' }); });
    const cfgFeatBtn = document.getElementById('btn-configure-features');
    if (cfgFeatBtn) cfgFeatBtn.addEventListener('click', () => { hideMorePop(); vscode.postMessage({ type: 'configureFeatures' }); });
    document.getElementById('btn-refresh').addEventListener('click', () => { hideMorePop(); vscode.postMessage({ type: 'refresh' }); });
    document.getElementById('btn-pop-out').addEventListener('click', () => { hideMorePop(); vscode.postMessage({ type: 'popOut' }); });

    // ==================== UNIFIED HOST MESSAGE ROUTER ====================
    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg || !msg.type) return;

      if (msg.type === 'visualizerState') {
        vizState = msg;
        const s = msg.summary;
        wbAppNameEl.textContent = s.appName;
        wbProfileMetaEl.textContent = '• ' + s.activeProfile + ' :' + s.port + (s.virtualThreads ? ' ⚡VT' : '');
        if (msg.concurrency && !simState) simScenario = msg.concurrency.virtualThreadsEnabled ? 'virtual' : 'platform';
        if (typeof renderSampleStackButtons === 'function') renderSampleStackButtons();
        renderActiveSection();
      } else if (msg.type === 'graphData') {
        latestGraph = msg;
        if (latestGraph.focusBean) {
          selectedBeanId = latestGraph.focusBean;
          viewModeEl.value = 'focus1';
        }
        renderGraph(activeSection === 'arch' && subView.arch === 'graph');
        renderInspector();
        if (activeSection === 'arch') renderArchWorkspace();
      } else if (msg.type === 'navigateRoute') {
        if (msg.sub && msg.section) subView[msg.section] = msg.sub;
        if (msg.focusLibId && typeof focusDependencyLib === 'function') {
          focusDependencyLib(msg.focusLibId);
          return;
        }
        if (msg.rawStackTrace && typeof openInStackDetective === 'function') {
          openInStackDetective(msg.rawStackTrace);
          return;
        }
        if (msg.openDrawer === 'http') {
          void openHttpDrawer(msg.httpPayload, msg.httpPayload && msg.httpPayload.mode);
          return;
        }
        if (msg.openDrawer === 'logs') {
          openLogsDock();
          return;
        }
        if (msg.httpPayload) applyHttpPayload(msg.httpPayload);
        if (msg.section) selectSection(msg.section, false, false);
        if (msg.section === 'arch' && subView.arch === 'graph') {
          requestAnimationFrame(() => fitToCanvas());
        }
      } else if (msg.type === 'stackAnalysis') {
        if (typeof applyStackAnalysis === 'function') applyStackAnalysis(msg.analysis);
      } else if (msg.type === 'openQuickHttp') {
        void openHttpDrawer(msg.payload, msg.mode);
      } else if (msg.type === 'liveSnapshot') {
        latestLive = msg.snap;
        if (activeSection === 'concurrency' && subView.concurrency === 'health') renderConcurrencyWorkspace();
      } else if (msg.type === 'memoryPulse') {
        latestMemory = msg.pulse;
        if (activeSection === 'concurrency' && subView.concurrency === 'memory') renderConcurrencyWorkspace();
      } else if (msg.type === 'classHistogram') {
        latestHistogram = msg.report;
        if (activeSection === 'concurrency' && subView.concurrency === 'memory') renderConcurrencyWorkspace();
      } else if (msg.type === 'threadRadar') {
        latestRadar = msg.radar;
        if (activeSection === 'concurrency' && subView.concurrency === 'live') renderThreadRadarInto(document.getElementById('live-radar-host'));
      } else if (msg.type === 'jcmdVtDump') {
        latestJcmd = msg.dump;
        if (activeSection === 'concurrency' && subView.concurrency === 'live') renderJcmdInto(document.getElementById('jcmd-vt-host'));
      } else if (msg.type === 'jfrPinningReport') {
        latestJfr = msg.report;
        if (activeSection === 'concurrency' && subView.concurrency === 'live') renderJfrInto(document.getElementById('jfr-pin-host'));
      } else if (msg.type === 'historyUpdated') {
        historyList = msg.history || [];
        renderHistory();
        if (activeSection === 'http') renderHttpSubView();
      } else if (msg.type === 'singleResult') {
        const r = msg.result;
        latestResponseBody = r.error || r.body || '';
        if (msg.history) { historyList = msg.history; renderHistory(); }
        singleStatusEl.textContent = '';
        if (r.error) {
          singleStatusEl.append(makeStatusBadge('ERROR', 'err'), document.createTextNode(' ' + r.error + ' (' + r.durationMs + ' ms)'));
          respBodyEl.textContent = r.error; respHeadersEl.textContent = '(none)';
        } else {
          const cls = r.status >= 200 && r.status < 300 ? 'ok' : r.status >= 400 && r.status < 500 ? 'warn' : 'err';
          singleStatusEl.append(makeStatusBadge(r.status + ' ' + r.statusText, cls), document.createTextNode('  ' + r.durationMs + ' ms  •  ' + r.sizeBytes + ' B'));
          respBodyEl.textContent = r.body || '(empty response body)';
          respHeadersEl.textContent = Object.entries(r.headers).map(([k, v]) => k + ': ' + v).join('\\n') || '(none)';
        }
      } else if (msg.type === 'drawerSingleResult') {
        const r = msg.result;
        latestResponseBody = r.error || r.body || '';
        if (msg.history) { historyList = msg.history; renderHistory(); }
        drawerStatusEl.textContent = '';
        if (r.error) {
          drawerStatusEl.append(makeStatusBadge('ERROR', 'err'), document.createTextNode(' ' + r.error + ' (' + r.durationMs + ' ms)'));
          drawerRespEl.textContent = r.error;
        } else {
          const cls = r.status >= 200 && r.status < 300 ? 'ok' : r.status >= 400 && r.status < 500 ? 'warn' : 'err';
          drawerStatusEl.append(makeStatusBadge(r.status + ' ' + r.statusText, cls), document.createTextNode('  ' + r.durationMs + ' ms  •  ' + r.sizeBytes + ' B'));
          drawerRespEl.textContent = r.body || '(empty response body)';
        }
      } else if (msg.type === 'burstResult') {
        const s = msg.summary;
        latestBurstSummary = s;
        burstCopyAiBtn.hidden = false;
        burstStatusEl.textContent = '';
        const cls = s.failCount === 0 ? 'ok' : s.okCount > 0 ? 'warn' : 'err';
        burstStatusEl.append(makeStatusBadge(s.okCount + '/' + s.total + ' OK', cls), document.createTextNode('  Wall: ' + s.wallMs + ' ms  •  ' + s.rps + ' req/s  •  Statuses: ' + JSON.stringify(s.statusCounts)));
        burstMetricsEl.textContent = '';
        burstMetricsEl.append(
          makeMetricCard('Success Rate', Math.round((s.okCount / s.total) * 100) + '%'),
          makeMetricCard('Throughput', s.rps + ' req/s'),
          makeMetricCard('Avg Latency', s.avgMs + ' ms'),
          makeMetricCard('p50', s.p50Ms + ' ms'),
          makeMetricCard('p95', s.p95Ms + ' ms'),
          makeMetricCard('p99', s.p99Ms + ' ms'),
          makeMetricCard('Max', s.maxMs + ' ms')
        );

        burstTimelineWrap.textContent = '';
        if (s.threadSnapshots && s.threadSnapshots.length > 0) {
          const tHead = document.createElement('label'); tHead.textContent = 'Thread & Pool Snapshot Diff (Before → Mid-Burst → After)';
          const tTable = document.createElement('table'); tTable.style.marginBottom = '10px';
          const thead = document.createElement('thead'); const hr = document.createElement('tr');
          ['Phase', 't (ms)', 'Threads', 'RUN / WAIT / TIMED / BLK', 'Pool Metrics & Lock Contention'].forEach((h) => { const th = document.createElement('th'); th.textContent = h; hr.appendChild(th); });
          thead.appendChild(hr); tTable.appendChild(thead);
          const tbody = document.createElement('tbody');
          for (const snap of s.threadSnapshots) {
            const tr = document.createElement('tr');
            const c1 = document.createElement('td'); c1.textContent = snap.phase;
            const c2 = document.createElement('td'); c2.textContent = snap.elapsedMs + ' ms';
            const c3 = document.createElement('td'); c3.textContent = String(snap.totalThreads);
            const c4 = document.createElement('td'); c4.textContent = snap.runnable + ' / ' + snap.waiting + ' / ' + snap.timedWaiting + ' / ' + snap.blocked;
            if (snap.blocked > 0) c4.style.color = 'var(--red)';
            const c5 = document.createElement('td');
            const parts = Object.entries(snap.metrics || {}).map(([k, v]) => k + '=' + v);
            for (const c of snap.contention || []) parts.push('BLOCKED: ' + c.blockedThread + ' -> ' + c.lockName.split('.').pop() + ' (by ' + c.ownerThread + ')');
            c5.textContent = parts.join('  |  ') || '—';
            tr.append(c1, c2, c3, c4, c5); tbody.appendChild(tr);
          }
          tTable.appendChild(tbody); burstTimelineWrap.append(tHead, tTable);
        }
        if (s.timeline && s.timeline.length > 0) {
          const heading = document.createElement('label'); heading.textContent = 'Correlated Actuator State Timeline';
          const tlTable = document.createElement('table'); const thead = document.createElement('thead'); const hr = document.createElement('tr');
          ['Phase', 't (ms)', 'Actuator State Snapshot'].forEach((h) => { const th = document.createElement('th'); th.textContent = h; hr.appendChild(th); });
          thead.appendChild(hr); tlTable.appendChild(thead);
          const tbody = document.createElement('tbody');
          for (const entry of s.timeline) {
            const tr = document.createElement('tr');
            const c1 = document.createElement('td'); c1.textContent = entry.phase;
            const c2 = document.createElement('td'); c2.textContent = entry.elapsedMs + ' ms';
            const c3 = document.createElement('td'); c3.textContent = Object.entries(entry.snapshot).map(([k, v]) => k + '=' + v).join('  |  ');
            tr.append(c1, c2, c3); tbody.appendChild(tr);
          }
          tlTable.appendChild(tbody); burstTimelineWrap.append(heading, tlTable);
        }

        const table = document.createElement('table'); const thead = document.createElement('thead'); const headRow = document.createElement('tr');
        ['#', 'Status', 'Latency', 'Response / Error'].forEach((h) => { const th = document.createElement('th'); th.textContent = h; headRow.appendChild(th); });
        thead.appendChild(headRow); table.appendChild(thead);
        const tbody = document.createElement('tbody');
        for (const row of s.samples) {
          const tr = document.createElement('tr');
          const c1 = document.createElement('td'); c1.textContent = String(row.index);
          const c2 = document.createElement('td'); c2.textContent = row.error ? 'ERR' : String(row.status);
          const c3 = document.createElement('td'); c3.textContent = row.durationMs + ' ms';
          const c4 = document.createElement('td'); c4.textContent = row.error || row.snippet || '';
          tr.append(c1, c2, c3, c4); tbody.appendChild(tr);
        }
        table.appendChild(tbody); burstTableWrap.textContent = ''; burstTableWrap.appendChild(table);
      } else if (msg.type === 'sseStatus') {
        sseStatusEl.textContent = '';
        sseStatusEl.append(makeStatusBadge(msg.connected ? 'LIVE' : 'OFFLINE', msg.connected ? 'ok' : 'warn'), document.createTextNode(' ' + msg.message + ' (' + sseEvents.length + ' events)'));
      } else if (msg.type === 'sseEvent') {
        sseEvents.push(msg.event);
        if (sseEvents.length > 500) sseEvents.shift();
        renderSseLog();
      } else if (msg.type === 'logInitMeta') {
        logMeta = msg;
        const lokiBtn = document.getElementById('log-btn-loki');
        if (lokiBtn) lokiBtn.hidden = !msg.hasLoki;
        if (msg.composeServices && msg.composeServices.length > 0) {
          logDockerSelectEl.hidden = false; logDockerSelectEl.textContent = '';
          const ph = document.createElement('option'); ph.value = ''; ph.textContent = 'Docker Service Logs...';
          logDockerSelectEl.appendChild(ph);
          for (const s of msg.composeServices) {
            const opt = document.createElement('option'); opt.value = s.file + '||' + s.name; opt.textContent = 'Docker: ' + s.name;
            logDockerSelectEl.appendChild(opt);
          }
        }
      } else if (msg.type === 'logStatus') {
        logStatusTextEl.textContent = msg.detail;
      } else if (msg.type === 'logSession') {
        applyLogSession(msg.session);
      } else if (msg.type === 'logHydrate') {
        allLogEntries = Array.isArray(msg.entries) ? msg.entries.slice(-1500) : [];
        if (msg.session) applyLogSession(msg.session);
        if (activeSection === 'logs') renderLogsWorkspace();
        else renderAllLogs();
      } else if (msg.type === 'logCleared') {
        allLogEntries = [];
        renderAllLogs();
      } else if (msg.type === 'logChunk') {
        if (msg.updatedLast && allLogEntries.length > 0) allLogEntries[allLogEntries.length - 1] = msg.updatedLast;
        if (msg.added && msg.added.length > 0) {
          allLogEntries.push(...msg.added);
          if (allLogEntries.length > 1500) allLogEntries = allLogEntries.slice(-1500);
        }
        scheduleLogRender();
      }
    });

    initToolbarEnhancements();
    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
