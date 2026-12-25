import * as crypto from 'crypto';
import { HttpPayload, WorkbenchRoute, WorkbenchSection } from './workbenchTypes';
import { renderWebviewIconSvg } from './webviewIcons';

export interface WorkbenchWebviewAssets {
  cspSource: string;
  styleUri: string;
  scriptUri: string;
}

export function buildWorkbenchHtml(
  initialHttp: HttpPayload,
  initialRoute: Pick<WorkbenchRoute, 'section' | 'sub'> = { section: 'arch', sub: 'graph' },
  assets: WorkbenchWebviewAssets,
  hasInterviewLab = false
): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const requestedSection: WorkbenchSection = initialRoute.section ?? 'arch';
  const startSection: WorkbenchSection =
    requestedSection === 'interview' && !hasInterviewLab ? 'arch' : requestedSection;
  const startSub =
    initialRoute.sub ??
    (startSection === 'arch'
      ? 'graph'
      : startSection === 'java'
        ? 'overview'
        : startSection === 'magic'
          ? 'ioc'
          : startSection === 'concurrency'
            ? 'topology'
            : startSection === 'interview'
              ? 'workspace'
              : initialHttp.mode || 'single');
  const serializedBootstrap = JSON.stringify({
    initialHttp,
    initialRoute: { section: startSection, sub: startSub },
  }).replace(/</g, '\\u003c');

  const tabAttrs = (sec: WorkbenchSection) =>
    sec === startSection
      ? 'aria-selected="true" focusgroupstart tabindex="0"'
      : 'aria-selected="false" tabindex="-1"';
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
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${assets.cspSource}; script-src 'nonce-${nonce}'; img-src ${assets.cspSource} data:; object-src 'none'; base-uri 'none';">
  <title>Spring Ultimate Workbench</title>
  <link rel="stylesheet" href="${assets.styleUri}">
</head>
<body>
  <div class="wb-shell">
    <!-- Single Compact Sticky Top Bar (<12% viewport height) -->
    <header class="wb-header">
      <h1 class="sr-only">Spring Ultimate Workbench</h1>
      <div class="wb-brand">
        <select id="wb-module-select" class="wb-module-select" aria-label="Select project or service" title="Scope all views (Graph, Endpoints, Magic, Actuator, JVM) to a specific project" hidden></select>
        <button id="wb-profile-btn" class="wb-profile-btn" type="button" title="Switch active Spring profile">
          ${renderWebviewIconSvg('layers')}
          <span id="wb-app-name">Spring Ultimate</span>
          <span id="wb-profile-meta" class="wb-profile-meta muted"></span>
        </button>
      </div>

      <div id="wb-tablist" class="wb-tablist" role="tablist" focusgroup="tablist nomemory" aria-label="Spring Ultimate workspaces">
        <button type="button" role="tab" id="tab-arch" ${tabAttrs('arch')}>${renderWebviewIconSvg('graph')}<span>Arch &amp; Graph</span></button>
        <button type="button" role="tab" id="tab-java" ${tabAttrs('java')}>${renderWebviewIconSvg('cpu')}<span>JVM</span></button>
        <button type="button" role="tab" id="tab-magic" ${tabAttrs('magic')}>${renderWebviewIconSvg('sparkles')}<span>Spring Magic</span></button>
        <button type="button" role="tab" id="tab-concurrency" ${tabAttrs('concurrency')}>${renderWebviewIconSvg('activity')}<span>Concurrency &amp; Runtime</span></button>
        ${hasInterviewLab ? `<button type="button" role="tab" id="tab-interview" ${tabAttrs('interview')}>${renderWebviewIconSvg('book')}<span>Interview Lab</span></button>` : ''}
        <button type="button" role="tab" id="tab-http" ${tabAttrs('http')}>${renderWebviewIconSvg('send')}<span>HTTP &amp; Burst</span></button>
        <button type="button" role="tab" id="tab-logs" ${tabAttrs('logs')}>${renderWebviewIconSvg('terminal')}<span>Logs</span></button>
      </div>

      <div class="wb-actions" role="toolbar" focusgroup="toolbar wrap" aria-label="Workbench actions">
        <button id="btn-toggle-logs-dock" type="button" aria-pressed="false" title="Dock or close Live Logs at the bottom while working in other tabs">${renderWebviewIconSvg('terminal')}<span>Logs Dock</span></button>
        <button id="btn-copy-ai" class="primary" type="button" title="Copy token-efficient summary of the active view for agent chat">${renderWebviewIconSvg('copy')}<span>Copy AI</span></button>
        <span role="separator" aria-orientation="vertical"></span>
        <button id="btn-maximize-wb" type="button" aria-label="Maximize or restore Workbench width" title="Toggle full-screen Workbench width">${renderWebviewIconSvg('maximize')}</button>
        <button id="btn-more-menu" type="button" popovertarget="wb-more-pop" aria-haspopup="menu" aria-expanded="false" aria-label="More workbench actions" title="More workbench actions">${renderWebviewIconSvg('more')}</button>
      </div>

      <div id="wb-more-pop" popover="auto" class="wb-menu-pop" role="menu" aria-label="More workbench actions">
        <button id="btn-quick-http" type="button" role="menuitem">${renderWebviewIconSvg('send')}<span>Quick HTTP Drawer</span></button>
        <button id="btn-select-module" type="button" role="menuitem">${renderWebviewIconSvg('package')}<span>Select Service / Module…</span></button>
        <button id="btn-configure-features" type="button" role="menuitem">${renderWebviewIconSvg('sliders')}<span>Feature Flags (Auto / Disable)…</span></button>
        <button id="btn-refresh" type="button" role="menuitem">${renderWebviewIconSvg('refresh')}<span>Refresh Workspace Index</span></button>
        <button id="btn-pop-out" type="button" role="menuitem">${renderWebviewIconSvg('external')}<span>Pop Out to New Window</span></button>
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
                  <button id="btn-graph-display" type="button" popovertarget="graph-display-pop" aria-haspopup="menu" aria-expanded="false" title="Configure graph layers and colors">Display ▾</button>
                  <button id="graph-copy-mermaid" type="button" title="Copy visible Bean Graph as Mermaid flowchart">Mermaid</button>
                  <button id="graph-clear-focus" type="button" hidden>Show Full Graph</button>
                </div>
              </div>
            </div>

            <div id="graph-display-pop" popover="auto" class="wb-menu-pop align-start" aria-label="Graph display options">
              <select id="graph-color-mode" aria-label="Node color scheme">
                <option value="stereotype">Color: Layer / Stereotype</option>
                <option value="package">Color: Package</option>
              </select>
              <button id="graph-toggle-ui" type="button" aria-pressed="true">UI Layer</button>
              <button id="graph-toggle-threads" type="button" aria-pressed="true">Threads &amp; Pools</button>
              <button id="graph-toggle-docs" type="button" aria-pressed="true">Hover Javadoc</button>
              <button id="graph-toggle-legend" type="button" aria-pressed="true">Legend</button>
            </div>

            <div id="graph-legend-bar" class="legend" role="toolbar" aria-label="Bean type legend — hover to highlight, click to filter">
              <button type="button" class="legend-item" data-legend-group="ui" aria-pressed="false" title="Hover to highlight • Click to filter Frontend UI nodes"><span class="dot dot-ui"></span>UI</button>
              <button type="button" class="legend-item" data-legend-group="async" aria-pressed="false" title="Hover to highlight • Click to filter Async trigger nodes"><span class="dot dot-async"></span>Async</button>
              <button type="button" class="legend-item" data-legend-group="ctrl" aria-pressed="false" title="Hover to highlight • Click to filter Controller nodes"><span class="dot dot-ctrl"></span>Controller</button>
              <button type="button" class="legend-item" data-legend-group="svc" aria-pressed="false" title="Hover to highlight • Click to filter Service nodes"><span class="dot dot-svc"></span>Service</button>
              <button type="button" class="legend-item" data-legend-group="repo" aria-pressed="false" title="Hover to highlight • Click to filter Repository &amp; Component nodes"><span class="dot dot-repo"></span>Repo/Component</button>
              <button type="button" class="legend-item" data-legend-group="cfg" aria-pressed="false" title="Hover to highlight • Click to filter Configuration &amp; @Bean nodes"><span class="dot dot-cfg"></span>Config/@Bean</button>
              <button type="button" class="legend-item" data-legend-group="auto" aria-pressed="false" title="Hover to highlight • Click to filter Auto-Created Spring Boot beans"><span class="dot dot-auto"></span>Auto-Created</button>
              <button type="button" class="legend-item" data-legend-group="pool" aria-pressed="false" title="Hover to highlight • Click to filter Thread Pool nodes"><span class="dot dot-pool"></span>Thread Pool</button>
              <button type="button" class="legend-item" data-legend-group="channel" aria-pressed="false" title="Hover to highlight • Click to filter Messaging Channel/Topic nodes"><span class="dot dot-channel"></span>Channel/Topic</button>
              <button type="button" class="legend-item" data-legend-group="outbound" aria-pressed="false" title="Hover to highlight • Click to filter Outbound HTTP Client nodes"><span class="dot dot-outbound"></span>Outbound Client</button>
              <span class="legend-hint">• Hover: highlight • Click: filter • Dbl-click node: jump</span>
            </div>

            <div id="graph-cycle-banner" class="cycle-banner" hidden></div>

            <div id="graph-stage" class="graph-stage">
              <div id="canvas-wrap" class="canvas-wrap">
                <svg id="graph-svg" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Interactive Spring Bean Dependency Graph"></svg>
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
          </div>

          <!-- App Map & Request Lifecycle Scrollable Host -->
          <div id="arch-scroll-host" class="ws-scroll-inner arch-scroll-host vt-scope" hidden>
            <div id="arch-body" class="ws-max stack"></div>
          </div>
        </div>
      </section>

      <!-- 1b. LIVE JVM RUNTIME INSPECTOR PANEL (Searchable via hidden="until-found" + beforematch) -->
      <section id="ws-java" ${untilFoundAttrs('java')} role="tabpanel" aria-labelledby="tab-java">
        <div class="ws-scroll-inner ws-reading-scroll">
          <div class="ws-max stack">
            <div class="sticky-sub-bar">
              <div id="java-sub-bar" class="sub-pills"></div>
            </div>
            <div id="java-body" class="stack vt-scope"></div>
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
                <div class="field">
                  <div class="row" style="justify-content: space-between;">
                    <label for="http-response-body">Response Body</label>
                    <div class="row">
                      <span id="http-baseline-note" class="muted mono"></span>
                      <button id="http-pin-baseline-btn" type="button" class="chip" title="Pin current response as diff baseline">Pin Baseline</button>
                      <button id="http-compare-diff-btn" type="button" class="chip" title="Compare current response against pinned baseline in VS Code diff">Diff</button>
                    </div>
                  </div>
                  <pre id="http-response-body" class="http-resp-pre" tabindex="0">(no response yet)</pre>
                </div>
                <details class="mwg-details">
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
                    <button id="btn-logs-source" type="button" popovertarget="logs-source-pop" aria-haspopup="menu" aria-expanded="false" title="Attach to running app or pick log source (Actuator, Loki, Docker, File)">Source ▾</button>
                  </div>
                  <span role="separator" aria-orientation="vertical"></span>
                  <div role="group" aria-label="Stream actions">
                    <button id="log-btn-terminal" type="button" title="Focus attached VS Code terminal" hidden>Terminal</button>
                    <button id="log-btn-stop" type="button" aria-disabled="true" title="Detach / stop active log stream">Detach</button>
                    <button id="log-btn-clear" type="button" title="Clear log buffer">Clear</button>
                    <button id="log-btn-export" class="logs-dock-hide" type="button" title="Export filtered logs to editor">Export</button>
                  </div>
                </div>
                <input id="log-search" class="log-search-input" type="search" placeholder="Search logs (substring or /regex/)..." aria-label="Search logs"
                       autocorrect="off" autocapitalize="none" spellcheck="false" />
              </div>

              <div id="logs-source-pop" popover="auto" class="wb-menu-pop align-start" role="menu" aria-label="Log sources">
                <button id="log-btn-attach" type="button" role="menuitem">Attach to Running App / JVM…</button>
                <button id="log-btn-actuator-file" type="button" role="menuitem">Actuator /logfile</button>
                <button id="log-btn-loki" type="button" role="menuitem" hidden>Loki Live</button>
                <button id="log-btn-open-file" type="button" role="menuitem">Tail Local File…</button>
                <button id="log-btn-active-editor" type="button" role="menuitem">Parse Active Editor Tab</button>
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
              <div class="row" style="margin-bottom: 8px;">
                <select id="st-live-exc-select" aria-label="Pick exception from live logs" style="flex: 1;">
                  <option value="">Live Log Exceptions (none captured yet)...</option>
                </select>
                <div id="st-sample-btns" class="row"></div>
              </div>
              <details id="st-paste-details" class="mwg-details" open>
                <summary>Paste Java / Spring stack trace</summary>
                <div class="stack" style="margin-top: 8px;">
                  <textarea id="st-paste-input" rows="4" aria-label="Stack trace input" placeholder="Paste any Java or Spring Boot stack trace (including Caused by: chains)..." autocorrect="off" autocapitalize="none" spellcheck="false"></textarea>
                  <div class="row">
                    <button id="st-analyze-btn" class="primary" type="button">Investigate</button>
                    <button id="st-clear-btn" type="button">Clear</button>
                  </div>
                </div>
              </details>
            </div>
            <div id="st-report-body" class="stack"></div>
          </div>
        </div>
      </section>
      ${
        hasInterviewLab
          ? `
      <!-- 6. JAVA & SPRING INTERVIEW MASTERY LAB (Local-only module) -->
      <section id="ws-interview" ${untilFoundAttrs('interview')} role="tabpanel" aria-labelledby="tab-interview">
        <div class="ws-scroll-inner ws-reading-scroll">
          <div class="ws-max stack">
            <div class="sticky-sub-bar">
              <div id="interview-sub-bar" class="sub-pills"></div>
            </div>
            <div id="interview-body" class="stack vt-scope"></div>
          </div>
        </div>
      </section>`
          : ''
      }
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
      <h2 id="logs-dock-title">Live Logs</h2>
      <div class="row">
        <button id="logs-dock-expand" type="button" title="Expand live logs to full Logs tab without losing scroll or stream state">Full Tab ⤢</button>
        <button id="logs-dock-close" type="button" class="ghost" aria-label="Close docked logs">×</button>
      </div>
    </div>
    <div class="logs-dock-body">
      <div id="logs-dock-host" class="logs-host"></div>
    </div>
  </dialog>

  <script id="wb-bootstrap" type="application/json">${serializedBootstrap}</script>
  <script nonce="${nonce}" src="${assets.scriptUri}"></script>
</body>
</html>`;
}
