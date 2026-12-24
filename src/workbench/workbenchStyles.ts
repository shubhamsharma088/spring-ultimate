export function buildWorkbenchStyles(): string {
  return `
    :root {
      color-scheme: light dark;
      --accent: var(--vscode-button-background, #4a789c);
      --border: var(--vscode-panel-border, rgba(130, 140, 155, 0.24));
      --border-soft: color-mix(in oklab, var(--border) 68%, transparent);
      --surface: var(--vscode-editor-background);
      --surface-alt: color-mix(in oklab, var(--vscode-sideBar-background, rgba(128, 136, 148, 0.07)) 82%, var(--surface));
      --surface-elev: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background));
      --row-alt: rgba(130, 140, 155, 0.035);
      --row-hover: rgba(130, 140, 155, 0.08);
      --fg: var(--vscode-editor-foreground);
      --muted: var(--vscode-descriptionForeground);
      /* Calm Nordic / Sage & Slate semantic palette */
      --green: #6ea178;
      --blue: #6c96bd;
      --cyan: #5f9e9e;
      --orange: #c79a5e;
      --red: #c4716d;
      --purple: #9986b5;
      --rose: #b37d92;
      --gold: #baa464;
      --slate: #8093a3;
      --ok: var(--green);
      --warn: var(--orange);
      --err: var(--red);
      --info: var(--green);
      --debug: var(--blue);
      --trace: var(--purple);
    }

    body.vscode-light {
      --green: #3b7349;
      --blue: #3a6791;
      --cyan: #2f7072;
      --orange: #9e6c2a;
      --red: #ad4945;
      --purple: #6a568a;
      --rose: #8f4f68;
      --gold: #8a732f;
      --slate: #576978;
      --row-alt: rgba(90, 102, 118, 0.04);
      --row-hover: rgba(90, 102, 118, 0.085);
    }

    @property --fade-start {
      syntax: "<length>";
      inherits: false;
      initial-value: 0px;
    }
    @property --fade-end {
      syntax: "<length>";
      inherits: false;
      initial-value: 0px;
    }

    * { box-sizing: border-box; }

    /* Ensure hidden always wins over display:flex/grid classes, while preserving hidden="until-found" searchability */
    [hidden]:not([hidden="until-found" i]) {
      display: none !important;
    }

    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      overflow: hidden;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size, 13px);
      color: var(--fg);
      background: var(--surface);
      line-height: 1.45;
      overflow-wrap: break-word;
    }

    .wb-shell {
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
      container-type: inline-size;
      container-name: wb-shell;
    }

    /* ==================== COMPACT SINGLE-ROW STICKY HEADER ==================== */
    .wb-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px;
      min-block-size: 40px;
      border-block-end: 1px solid var(--border);
      background: var(--surface);
      flex: none;
      z-index: 5;
    }

    .wb-brand {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: none;
      min-width: 0;
    }

    .wb-profile-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface-alt);
      color: var(--fg);
      font-size: 0.84em;
      font-weight: 600;
      white-space: nowrap;
      max-width: 210px;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    @container wb-shell (max-width: 680px) {
      .wb-profile-meta { display: none; }
    }

    /* Single-row overflow-proof tablist with scroll-driven fade masks + anchored underline */
    .wb-tablist {
      position: relative;
      display: flex;
      align-items: stretch;
      gap: 2px;
      flex: 1;
      min-width: 0;
      overflow-x: auto;
      scrollbar-width: none;
      scroll-snap-type: inline proximity;
      --fade-size: 2rem;
      --fade-dir: right;
      --fade-start-pos: 0;
      --fade-end-pos: 100%;
      scroll-padding-inline: var(--fade-size);
      mask:
        linear-gradient(black, black) no-clip subtract,
        linear-gradient(to var(--fade-dir), black, transparent) var(--fade-start-pos) 0 / var(--fade-start) 100% no-repeat no-clip,
        linear-gradient(to var(--fade-dir), transparent, black) var(--fade-end-pos) 0 / var(--fade-end) 100% no-repeat no-clip;
    }
    .wb-tablist:dir(rtl) {
      --fade-dir: left;
      --fade-start-pos: 100%;
      --fade-end-pos: 0;
    }
    .wb-tablist::-webkit-scrollbar { display: none; }

    @supports (animation-timeline: scroll()) {
      .wb-tablist {
        animation: wb-reveal-fade-start linear both, wb-hide-fade-end linear both;
        animation-timeline: scroll(self inline);
        animation-range: 0 var(--fade-size), calc(100% - var(--fade-size)) 100%;
      }
      @keyframes wb-reveal-fade-start { to { --fade-start: var(--fade-size); } }
      @keyframes wb-hide-fade-end { from { --fade-end: var(--fade-size); } }
    }

    @supports not (animation-timeline: scroll()) {
      .wb-tablist {
        transition: --fade-start 0.18s, --fade-end 0.18s;
      }
      .wb-tablist.more-start { --fade-start: var(--fade-size); }
      .wb-tablist.more-end { --fade-end: var(--fade-size); }
    }

    .wb-tablist [role="tab"] {
      position: relative;
      flex: none;
      scroll-snap-align: start;
      background: transparent;
      border: none;
      border-radius: 0;
      padding: 7px 11px;
      font-weight: 600;
      color: var(--muted);
      white-space: nowrap;
      cursor: pointer;
    }
    .wb-tablist [role="tab"][aria-selected="true"] {
      color: var(--fg);
      anchor-name: --active-tab;
    }

    /* Animated anchored tab underline (Modern Web Guidance) */
    @supports (position-anchor: --active-tab) {
      .wb-tablist::before {
        content: "";
        position: absolute;
        position-anchor: --active-tab;
        inset-block-end: 0;
        inset-inline-start: anchor(self-start);
        inset-inline-end: anchor(self-end);
        block-size: 0;
        border-block-end: 2.5px solid var(--green);
        pointer-events: none;
      }
      @media (forced-colors: active) {
        .wb-tablist::before { border-block-end-color: CanvasText; }
      }
      @media (prefers-reduced-motion: no-preference) {
        .wb-tablist::before {
          transition: inset 0.18s ease-out;
        }
      }
    }

    @supports not (position-anchor: --active-tab) {
      .wb-tablist [role="tab"][aria-selected="true"]::after {
        content: "";
        position: absolute;
        inset: auto 0 0;
        border-block-end: 2.5px solid var(--green);
      }
    }

    .wb-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex: none;
    }

    /* ==================== SHARED CONTROLS ==================== */
    h1 { margin: 0; font-size: 1.05rem; font-weight: 700; text-wrap: balance; }
    h2 { margin: 0 0 8px 0; font-size: 0.82rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); text-wrap: balance; }
    h3 { margin: 0; font-size: 0.96rem; text-wrap: balance; }
    h4 { margin: 0 0 4px 0; font-size: 0.78em; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    p, li, .muted { text-wrap: pretty; }
    code { overflow-wrap: anywhere; }

    button, select, input, textarea {
      font: inherit;
      color: var(--fg);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, var(--border));
      border-radius: 5px;
      padding: 5px 9px;
    }
    button {
      background: var(--vscode-button-secondaryBackground, var(--surface-alt));
      color: var(--vscode-button-secondaryForeground, var(--fg));
      cursor: pointer;
      user-select: none;
      min-inline-size: 26px;
      min-block-size: 26px;
    }
    @media (prefers-reduced-motion: no-preference) {
      button, .stage-card, summary {
        transition:
          background-color 0.12s ease,
          border-color 0.12s ease,
          color 0.12s ease,
          box-shadow 0.12s ease,
          opacity 0.1s ease,
          transform 0.08s ease;
      }
    }
    @media (pointer: coarse) {
      button, select, input:not([type="checkbox"]):not([type="radio"]) {
        min-inline-size: 44px;
        min-block-size: 44px;
      }
    }
    button.primary, button.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: transparent;
      font-weight: 600;
    }
    @media (hover: hover) {
      button:not(:disabled):not([aria-disabled="true"]):hover {
        background: var(--vscode-button-secondaryHoverBackground, color-mix(in oklab, var(--fg) 10%, var(--surface-alt)));
        border-color: color-mix(in oklab, var(--fg) 26%, var(--border));
      }
      button.primary:not(:disabled):not([aria-disabled="true"]):hover,
      button.active:not(:disabled):not([aria-disabled="true"]):hover {
        background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
        border-color: transparent;
        filter: brightness(1.06);
      }
      button.ghost:not(:disabled):not([aria-disabled="true"]):hover {
        color: var(--fg);
        background: var(--surface-alt);
        border-color: transparent;
      }
      .sub-pills button:not(.active):hover {
        color: var(--fg);
        background: color-mix(in oklab, var(--fg) 7%, transparent);
        border-color: transparent;
      }
      .wb-profile-btn:hover { border-color: var(--green); }
      .wb-tablist [role="tab"]:hover { color: var(--fg); background: color-mix(in oklab, var(--fg) 5%, transparent); }
      .dep-cat-chip:hover { border-color: color-mix(in oklab, var(--green) 55%, var(--border)); }
      .stage-card:hover { border-color: color-mix(in oklab, var(--fg) 24%, var(--border)); }
    }

    /* Tactile click / press effect for all enabled buttons */
    button:not(:disabled):not([aria-disabled="true"]):active,
    button:not(:disabled):not([aria-disabled="true"]).is-clicking {
      filter: brightness(0.9);
      box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.28);
    }
    body.vscode-light button:not(:disabled):not([aria-disabled="true"]):active,
    body.vscode-light button:not(:disabled):not([aria-disabled="true"]).is-clicking {
      filter: brightness(0.93);
      box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.16);
    }
    @media (prefers-reduced-motion: no-preference) {
      button:not(:disabled):not([aria-disabled="true"]):active,
      button:not(:disabled):not([aria-disabled="true"]).is-clicking {
        transform: translateY(1px) scale(0.975);
      }
      .wb-tablist [role="tab"]:active,
      .wb-tablist [role="tab"].is-clicking {
        transform: translateY(1px);
      }
      .stage-card:active {
        transform: scale(0.995);
      }
    }
    button:disabled {
      opacity: 0.48;
      cursor: not-allowed;
    }
    button.ghost { background: transparent; border-color: transparent; color: var(--muted); padding: 4px 7px; }
    button[aria-pressed="true"] {
      border-color: color-mix(in oklab, var(--green) 55%, var(--border));
      background: color-mix(in oklab, var(--green) 14%, var(--surface));
      color: var(--fg);
    }
    [popover].wb-menu-pop button[aria-pressed]::before {
      content: "○ " / "";
      color: var(--muted);
      margin-inline-end: 2px;
    }
    [popover].wb-menu-pop button[aria-pressed="true"]::before {
      content: "✓ " / "";
      color: var(--green);
      font-weight: 700;
    }
    button[aria-disabled="true"] {
      opacity: 0.48;
      cursor: not-allowed;
    }
    @media (forced-colors: active) {
      button[aria-pressed="true"],
      .sub-pills button.active,
      .dep-cat-chip.active {
        background: Highlight;
        color: HighlightText;
        border-color: Highlight;
      }
      .stage-card.active {
        border-color: Highlight;
      }
      [role="separator"] {
        border-color: ButtonText;
      }
    }
    button:focus-visible, select:focus-visible, input:focus-visible, textarea:focus-visible, summary:focus-visible {
      outline: 2px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: 1px;
    }

    /* Accessible composite toolbars (single tab stop + separators) */
    [role="toolbar"] {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
    }
    [role="toolbar"][aria-orientation="vertical"] {
      flex-direction: column;
      flex-wrap: nowrap;
    }
    [role="toolbar"] [role="group"] {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
    }
    [role="separator"][aria-orientation="vertical"] {
      display: inline-block;
      inline-size: 0;
      block-size: 18px;
      border-inline-start: 1px solid var(--border);
      margin-inline: 2px;
      flex: none;
    }
    [role="separator"][aria-orientation="horizontal"] {
      display: block;
      inline-size: 18px;
      block-size: 0;
      border-block-start: 1px solid var(--border);
      margin-block: 2px;
      flex: none;
    }

    /* Native interest-invoker toolbar tooltips (popover="hint") */
    [popover="hint"].wb-tooltip {
      inset: auto;
      margin: 5px;
      padding: 4px 8px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--surface-elev);
      color: var(--fg);
      font-size: 0.8em;
      white-space: nowrap;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
      pointer-events: none;
      position-area: block-end;
      position-try-fallbacks: flip-block;
    }
    [popover="hint"].wb-tooltip.wb-tooltip-side {
      position-area: inline-start;
      position-try-fallbacks: flip-inline;
    }
    [interestfor] {
      interest-delay: 0.25s 0.1s;
    }

    .row { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; }
    .stack { display: flex; flex-direction: column; gap: 12px; }
    .muted { color: var(--muted); font-size: 0.88em; }
    .mono { font-family: var(--vscode-editor-font-family, monospace); overflow-wrap: anywhere; }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }

    /* Native top-layer popover menus (anchored where supported + @starting-style transitions) */
    [popover].wb-menu-pop {
      padding: 7px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-elev);
      color: var(--fg);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36);
      min-width: 210px;
      opacity: 0;
      transform: translateY(-4px) scale(0.96);
      transform-origin: top right;
    }
    [popover].wb-menu-pop.align-start {
      transform-origin: top left;
    }
    [popover].wb-menu-pop:popover-open {
      display: flex;
      flex-direction: column;
      gap: 6px;
      opacity: 1;
      transform: translateY(0) scale(1);
    }
    @starting-style {
      [popover].wb-menu-pop:popover-open {
        opacity: 0;
        transform: translateY(-4px) scale(0.98);
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      [popover].wb-menu-pop {
        transition: opacity 0.15s ease-out, transform 0.15s ease-out, display 0.15s, overlay 0.15s;
        transition-behavior: allow-discrete;
      }
    }
    [popover].wb-menu-pop button, [popover].wb-menu-pop select {
      width: 100%;
      text-align: start;
    }
    /* Explicit CSS anchor names for reliable popover positioning across all Chromium 125+ / Electron builds */
    #btn-more-menu { anchor-name: --anchor-wb-more; }
    #wb-more-pop { position-anchor: --anchor-wb-more; }
    #btn-graph-display { anchor-name: --anchor-graph-display; }
    #graph-display-pop { position-anchor: --anchor-graph-display; }
    #btn-logs-source { anchor-name: --anchor-logs-source; }
    #logs-source-pop { position-anchor: --anchor-logs-source; }

    @supports (position-area: block-end) and (anchor-name: --a) {
      [popover].wb-menu-pop {
        inset: auto;
        margin: 4px 0 0 0;
        position-area: block-end span-inline-start;
        position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
      }
      [popover].wb-menu-pop.align-start {
        position-area: block-end span-inline-end;
      }
    }
    @supports not ((position-area: block-end) and (anchor-name: --a)) {
      [popover].wb-menu-pop {
        position: fixed;
        inset: auto;
        margin: 0;
      }
    }
    [popover].wb-menu-pop.js-anchored {
      position: fixed;
      inset: auto;
      margin: 0;
      position-area: none;
    }

    /* ==================== MAIN WORKSPACE STAGE (SINGLE GRID CELL) ==================== */
    .wb-stage {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template: 1fr / 1fr;
      position: relative;
      overflow: hidden;
    }
    /* Reserve space above docked non-modal Logs drawer so focus & controls are never obscured (WCAG 2.4.11) */
    .wb-shell.has-logs-dock .wb-stage {
      padding-block-end: min(39vh, 344px);
    }

    /* IMPORTANT: No padding/border/background on role="tabpanel" itself (Modern Web Guidance) */
    .ws-panel {
      grid-area: 1 / 1;
      min-height: 0;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      z-index: 2;
    }

    /* Hidden until-found panels stay searchable by Ctrl+F without stretching over or blocking active tabs */
    .ws-panel[hidden] {
      align-self: start;
      justify-self: start;
      pointer-events: none;
      visibility: hidden;
      z-index: 0;
    }

    /* State-cached heavy/live panels (Graph, HTTP, Logs) */
    .ws-panel.ws-cached.is-inactive {
      content-visibility: hidden;
      pointer-events: none;
      visibility: hidden;
      z-index: 0;
    }
    @supports not (content-visibility: hidden) {
      .ws-panel.ws-cached.is-inactive {
        display: none;
      }
    }

    .ws-scroll-inner {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px 18px 28px;
    }
    .ws-scroll-inner > .ws-max {
      max-width: 1120px;
      margin: 0 auto;
    }

    /* Phase 3: Scroll-state auto-hiding sticky sub-bar in reading views */
    .ws-reading-scroll {
      container-type: scroll-state;
      scroll-padding-block-start: 56px;
    }
    .sticky-sub-bar {
      position: sticky;
      top: 0;
      z-index: 3;
      background: var(--surface);
      padding-block: 4px 8px;
      margin-block-start: -4px;
    }
    @media (prefers-reduced-motion: no-preference) {
      .sticky-sub-bar {
        transition: transform 0.18s ease, opacity 0.18s ease;
      }
    }
    @container scroll-state((scrolled: bottom) and (scrollable: top)) {
      .sticky-sub-bar {
        transform: translateY(calc(-100% - 6px));
        opacity: 0;
        pointer-events: none;
      }
    }
    .sticky-sub-bar.is-hidden:not(:focus-within) {
      transform: translateY(calc(-100% - 6px));
      opacity: 0;
      pointer-events: none;
    }
    .sticky-sub-bar:focus-within {
      transform: none;
      opacity: 1;
      pointer-events: auto;
    }

    /* Phase 3: Scoped view-transition containment + reduced-motion guard */
    .vt-scope {
      contain: layout;
      view-transition-scope: all;
    }
    @media (prefers-reduced-motion: reduce) {
      ::view-transition-group(*),
      ::view-transition-old(*),
      ::view-transition-new(*) {
        animation: none !important;
      }
    }

    .ws-fill-inner {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 10px 12px 12px;
      gap: 8px;
      overflow: hidden;
    }

    /* Segmented Sub-View Bar */
    .sub-bar-wrap {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex: none;
    }
    .sub-pills {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 3px;
      padding: 3px;
      border-radius: 8px;
      background: var(--surface-alt);
      border: 1px solid var(--border);
    }
    .sub-pills button {
      border: none;
      background: transparent;
      color: var(--muted);
      padding: 4px 11px;
      border-radius: 6px;
      font-size: 0.88em;
      font-weight: 600;
      min-block-size: 26px;
    }
    .sub-pills button.active {
      background: var(--surface);
      color: var(--fg);
      box-shadow: 0 1px 2px rgba(0,0,0,0.18);
    }

    /* Cards, Pills, Badges, Tables (Visualizer + Magic + Concurrency) */
    .card {
      border: 1px solid var(--border-soft);
      border-radius: 10px;
      background: var(--surface-alt);
      padding: 13px 15px;
    }
    .hero-card {
      border: 1px solid var(--border-soft);
      border-inline-start: 3px solid var(--green);
      border-radius: 10px;
      background: var(--surface-alt);
      padding: 12px 15px;
    }
    .grid-auto {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(225px, 1fr));
      gap: 11px;
    }
    .layer-box {
      border: 1px solid var(--border-soft);
      border-radius: 10px;
      background: var(--surface-alt);
      padding: 11px 13px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .layer-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: 600;
      padding-block-end: 6px;
      border-block-end: 1.5px solid var(--border-soft);
    }
    .pill-wrap, .pill-list { display: flex; flex-wrap: wrap; gap: 5px; }
    .pill {
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border-soft);
      background: var(--surface);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.82em;
      cursor: pointer;
    }
    .pill:hover {
      border-color: color-mix(in oklab, var(--green) 60%, var(--border));
      background: color-mix(in oklab, var(--green) 8%, var(--surface));
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-weight: 600;
      font-size: 0.79em;
      border: 1px solid color-mix(in oklab, currentColor 28%, transparent);
      background: color-mix(in oklab, currentColor 10%, transparent);
      font-variant-numeric: tabular-nums;
    }
    .badge.ok { color: var(--ok); }
    .badge.warn { color: var(--warn); }
    .badge.err { color: var(--err); }
    .callout {
      padding: 9px 12px;
      border-radius: 8px;
      border: 1px solid var(--border-soft);
      border-inline-start: 3px solid var(--blue);
      background: color-mix(in oklab, var(--blue) 5%, var(--surface));
      font-size: 0.88em;
    }
    .callout.warn {
      border-inline-start-color: var(--orange);
      background: color-mix(in oklab, var(--orange) 6%, var(--surface));
    }
    .callout.danger {
      border-inline-start-color: var(--red);
      background: color-mix(in oklab, var(--red) 6%, var(--surface));
    }
    .stage-card {
      border: 1px solid var(--border-soft);
      border-radius: 8px;
      background: var(--surface-alt);
      padding: 10px 13px;
      cursor: pointer;
    }
    .stage-card.active {
      border-color: color-mix(in oklab, var(--green) 55%, var(--border));
      border-inline-start: 3px solid var(--green);
      background: color-mix(in oklab, var(--green) 7%, var(--surface));
    }
    .step-num {
      display: inline-flex;
      width: 22px;
      height: 22px;
      align-items: center;
      justify-content: center;
      border-radius: 50%;
      background: var(--surface);
      border: 1px solid var(--border);
      font-size: 0.82em;
      font-weight: 600;
      margin-inline-end: 8px;
    }
    .stage-card.active .step-num { background: var(--green); color: #fff; border-color: transparent; }

    pre {
      margin: 4px 0 0;
      padding: 10px;
      border-radius: 6px;
      border: 1px solid var(--border-soft);
      background: var(--surface);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.86em;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.87em;
      font-variant-numeric: tabular-nums;
      line-height: 1.48;
    }
    th, td {
      text-align: start;
      padding: 7px 10px;
      border-block-end: 1px solid var(--border-soft);
      vertical-align: top;
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 0.88em;
      letter-spacing: 0.02em;
      background: color-mix(in oklab, var(--surface) 55%, var(--surface-alt));
    }
    tbody tr:nth-child(even) { background: var(--row-alt); }
    tbody tr:hover { background: var(--row-hover); }

    /* Modern Web Guidance: Responsive Container-Aware Data Tables with Sticky Headers */
    .table-wrapper {
      overflow: auto;
      max-inline-size: 100%;
      max-block-size: min(460px, 72vh);
      container-type: inline-size;
      container-name: data-table;
      border-radius: 6px;
    }
    .table-wrapper:focus-visible {
      outline: 2px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: 2px;
    }
    .table-wrapper table {
      border-collapse: separate;
      border-spacing: 0;
    }
    .table-wrapper thead th {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
      background: var(--surface-alt);
      border-block-end: 1px solid var(--border);
    }
    @container data-table (max-width: 560px) {
      .table-wrapper table,
      .table-wrapper thead,
      .table-wrapper tbody,
      .table-wrapper tr,
      .table-wrapper th,
      .table-wrapper td {
        display: block;
      }
      .table-wrapper thead {
        display: none;
      }
      .table-wrapper tbody tr {
        margin-block-end: 10px;
        border: 1px solid var(--border-soft);
        border-radius: 8px;
        padding: 6px 10px;
        background: var(--surface);
      }
      .table-wrapper tbody td {
        padding: 3px 0;
        border-block-end: none;
      }
      .table-wrapper tbody td[data-label]::before {
        content: attr(data-label) ": ";
        font-weight: 600;
        color: var(--muted);
        margin-inline-end: 4px;
      }
    }

    /* Modern Web Guidance: Native <details> accordion with custom animated chevron */
    details.mwg-details {
      border: 1px solid var(--border-soft);
      border-radius: 8px;
      background: var(--surface);
      padding: 8px 11px;
      margin-block-end: 7px;
    }
    details.mwg-details > summary {
      list-style: none;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      font-weight: 600;
    }
    details.mwg-details > summary::-webkit-details-marker { display: none; }
    details.mwg-details > summary::before {
      content: "▸" / "";
      display: inline-block;
      inline-size: 1em;
      text-align: center;
      color: var(--muted);
      flex-shrink: 0;
      rotate: 0deg;
    }
    details.mwg-details:dir(rtl) > summary::before {
      rotate: 180deg;
    }
    details.mwg-details[open] > summary::before {
      rotate: 90deg;
    }
    @media (prefers-reduced-motion: no-preference) {
      details.mwg-details > summary::before {
        transition: rotate 0.18s ease;
      }
    }

    /* Outbound, Messaging & Auto-Created Bean Graph edges & dots */
    .edge-path.outbound-edge { stroke: var(--cyan); stroke-dasharray: 6 3; opacity: 0.85; }
    .edge-path.channel-edge { stroke: var(--purple); stroke-dasharray: 4 3; opacity: 0.85; }
    .edge-path.auto-edge { stroke: var(--slate); stroke-dasharray: 3 3; opacity: 0.8; }
    .dot-outbound { background: var(--cyan); }
    .dot-channel { background: var(--purple); }
    .dot-auto { background: var(--slate); }

    /* Batch flow & Global @ExceptionHandler spotlight badge */
    .batch-flow {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid var(--border-soft);
      background: var(--surface);
      font-size: 0.85em;
    }
    .handler-badge-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 11px;
      border-radius: 8px;
      border: 1px solid color-mix(in oklab, var(--cyan) 45%, var(--border));
      background: color-mix(in oklab, var(--cyan) 9%, var(--surface));
      font-size: 0.86em;
    }

    /* Concurrency Simulator (Container Query Responsive) */
    .sim-stage { container-type: inline-size; container-name: sim-stage; }
    .sim-grid { display: grid; grid-template-columns: 230px 1fr; gap: 12px; align-items: start; }
    @container sim-stage (max-width: 620px) { .sim-grid { grid-template-columns: 1fr; } }
    .carrier-slot {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 6px 9px;
      border-radius: 6px;
      border: 1px solid var(--border-soft);
      background: var(--surface);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.82em;
      margin-block-end: 6px;
    }
    .carrier-slot.busy { border-color: color-mix(in oklab, var(--green) 60%, var(--border)); background: color-mix(in oklab, var(--green) 10%, var(--surface)); }
    .carrier-slot.blocked { border-color: color-mix(in oklab, var(--orange) 60%, var(--border)); background: color-mix(in oklab, var(--orange) 11%, var(--surface)); }
    .carrier-slot.pinned { border-color: color-mix(in oklab, var(--red) 60%, var(--border)); background: color-mix(in oklab, var(--red) 12%, var(--surface)); }
    .req-lane {
      display: grid;
      grid-template-columns: 42px 1fr 104px;
      gap: 8px;
      align-items: center;
      margin-block-end: 5px;
      font-size: 0.82em;
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .req-track { height: 14px; border-radius: 4px; background: var(--surface); border: 1px solid var(--border); overflow: hidden; }
    .req-fill { height: 100%; width: 0%; transition: width 0.14s linear; }
    .meter-track { height: 15px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border); overflow: hidden; margin-block: 6px; }
    .meter-fill { height: 100%; transition: width 0.2s ease; }
    .swim-bar { display: flex; height: 11px; border-radius: 6px; overflow: hidden; background: var(--surface); border: 1px solid var(--border); min-width: 120px; }
    .td-file-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      margin-block-end: 8px;
      border-radius: 7px;
      border: 1px solid var(--border-soft);
      background: var(--surface);
      font-size: 0.85em;
    }
    .td-state-bar {
      display: flex;
      height: 12px;
      border-radius: 999px;
      overflow: hidden;
      background: var(--surface);
      border: 1px solid var(--border-soft);
      margin-block-end: 8px;
      gap: 1px;
    }
    .td-stack-details {
      margin-block-start: 4px;
    }
    .td-stack-details summary {
      cursor: pointer;
      color: var(--muted);
      font-size: 0.82em;
    }
    .td-stack-details pre {
      max-height: 220px;
      font-size: 0.82em;
    }
    .swim-run { background: var(--green); }
    .swim-wait { background: var(--blue); }
    .swim-timed { background: var(--orange); }
    .swim-block { background: var(--red); }
    details.pool-details {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      padding: 8px 11px;
      margin-block-end: 6px;
      content-visibility: auto;
      contain-intrinsic-size: auto none auto 42px;
    }
    details.pool-details summary { cursor: pointer; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-weight: 600; }

    /* Phase 3: Smooth native <details> reveal via ::details-content + interpolate-size */
    details::details-content {
      interpolate-size: allow-keywords;
      overflow: clip;
      contain: layout;
    }
    details:not([open])::details-content {
      block-size: 0;
    }
    @media (prefers-reduced-motion: no-preference) {
      details::details-content {
        transition: block-size, content-visibility, display;
        transition-duration: 0.22s;
        transition-timing-function: ease-in-out;
        transition-behavior: allow-discrete;
      }
    }

    .defer-row {
      content-visibility: auto;
      contain-intrinsic-size: auto none auto 34px;
    }

    /* ==================== BEAN GRAPH + RESPONSIVE INSPECTOR ==================== */
    .graph-view {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
      overflow: hidden;
    }
    .graph-view[hidden] { display: none; }
    .graph-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: none; }
    .legend { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; font-size: 0.82em; color: var(--muted); flex: none; }
    .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-inline-end: 4px; vertical-align: middle; }
    .dot-ui { background: var(--rose); }
    .dot-async { background: var(--cyan); }
    .dot-ctrl { background: var(--blue); }
    .dot-svc { background: var(--green); }
    .dot-repo { background: var(--purple); }
    .dot-cfg { background: var(--orange); }
    .dot-pool { background: var(--gold); }
    .graph-filter-input { min-width: 170px; flex: 0 1 230px; }
    .arch-scroll-host { padding-inline: 4px; }
    .http-resp-pre { max-height: 320px; }
    .log-search-input { flex: 1; min-width: 150px; }
    .chip-err { color: var(--err); }
    .chip-warn { color: var(--warn); }
    .chip-info { color: var(--info); }
    .chip-debug { color: var(--debug); }
    .chip-raw { color: var(--muted); }
    .drawer-details-body { margin-top: 8px; }
    .drawer-resp-field { flex: 1; min-height: 0; }
    .drawer-resp-pre { flex: 1; max-height: 360px; }
    .cycle-banner {
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid color-mix(in oklab, var(--red) 45%, var(--border));
      background: color-mix(in oklab, var(--red) 9%, var(--surface));
      color: var(--red);
      font-weight: 600;
      flex: none;
    }

    .graph-stage {
      flex: 1;
      min-height: 0;
      position: relative;
      display: flex;
      gap: 10px;
      container-type: inline-size;
      container-name: graph-stage;
    }
    .canvas-wrap {
      flex: 1;
      min-width: 0;
      position: relative;
      overflow: hidden;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface-alt);
      cursor: grab;
    }
    .canvas-wrap.panning { cursor: grabbing; }
    .zoom-controls {
      position: absolute;
      inset-block-end: 10px;
      inset-inline-end: 10px;
      z-index: 2;
      padding: 4px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-elev);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
    }
    .zoom-controls button {
      min-inline-size: 30px;
      padding: 4px 6px;
    }

    .graph-empty-note {
      position: absolute;
      inset: 50% auto auto 50%;
      transform: translate(-50%, -50%);
      padding: 12px 16px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface-elev);
      color: var(--muted);
      font-size: 0.9em;
      text-align: center;
      max-width: 380px;
      pointer-events: none;
    }
    .graph-empty-note[hidden] { display: none; }

    /* Phase 2: Container-Query Adaptive Bean Inspector (inline >= 820px, overlay drawer < 820px) */
    .graph-inspector {
      width: 310px;
      flex: none;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface-alt);
      padding: 12px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .graph-inspector[hidden] { display: none; }

    @container graph-stage (max-width: 819px) {
      .graph-inspector {
        position: absolute;
        inset-block: 8px;
        inset-inline-end: 8px;
        width: min(330px, calc(100% - 16px));
        z-index: 15;
        background: var(--surface-elev);
        box-shadow: -8px 0 28px rgba(0, 0, 0, 0.42);
      }
    }

    .inspector-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .inspector-section { border-top: 1px solid var(--border); padding-top: 8px; }
    .action-row { display: flex; flex-wrap: wrap; gap: 6px; }
    svg#graph-svg { width: 100%; height: 100%; display: block; }
    .node-group { cursor: grab; user-select: none; }
    .node-group.dragging { cursor: grabbing; }
    .node-group:hover .node-box { stroke-width: 2.5; }
    .node-group.selected .node-box { stroke-width: 3.2; }
    .node-title { font-weight: 600; font-size: 12px; fill: var(--fg); }
    .node-sub { font-size: 10px; fill: var(--muted); }
    .node-meta { font-size: 9.5px; font-family: var(--vscode-editor-font-family, monospace); fill: var(--muted); }
    .edge-path { fill: none; stroke: rgba(130, 145, 165, 0.4); stroke-width: 1.4; }
    .edge-path.in-hl { stroke: var(--blue); stroke-width: 2.2; opacity: 1; }
    .edge-path.out-hl { stroke: var(--green); stroke-width: 2.2; opacity: 1; }
    .edge-path.ui-edge { stroke: color-mix(in oklab, var(--rose) 62%, transparent); stroke-dasharray: 4 3; }
    .edge-path.async-edge { stroke: color-mix(in oklab, var(--cyan) 68%, transparent); stroke-dasharray: 4 3; }
    .edge-path.thread-edge { stroke: color-mix(in oklab, var(--gold) 78%, transparent); stroke-dasharray: 6 3; }
    .edge-path.cycle { stroke: var(--red); stroke-width: 2.2; stroke-dasharray: 5 3; }
    .edge-path.dim { opacity: 0.1; }
    .node-group.dim { opacity: 0.22; }
    .hover-card {
      position: fixed;
      inset: 0 auto auto 0;
      margin: 0;
      max-width: 360px;
      pointer-events: none;
      will-change: transform;
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--vscode-editorHoverWidget-border, var(--border));
      background: var(--surface-elev);
      color: var(--fg);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.38);
      font-size: 0.85em;
      opacity: 0;
    }
    .hover-card:popover-open,
    .hover-card.is-open {
      display: block;
      opacity: 1;
    }
    @starting-style {
      .hover-card:popover-open {
        opacity: 0;
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      .hover-card {
        transition: opacity 0.14s ease-out, display 0.14s, overlay 0.14s;
        transition-behavior: allow-discrete;
      }
    }
    .hover-card-title { font-weight: 700; margin-block-end: 2px; }
    .hover-card-sub { color: var(--muted); font-size: 0.9em; margin-block-end: 6px; }
    .hover-card-doc { white-space: pre-wrap; border-top: 1px solid var(--border); padding-top: 6px; max-height: 200px; overflow: hidden; }
    .doc-box { white-space: pre-wrap; font-size: 0.85em; padding: 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); max-height: 160px; overflow-y: auto; }

    /* ==================== HTTP WORKSPACE (CONTAINER-QUERY RESPONSIVE) ==================== */
    .http-workspace {
      container-type: inline-size;
      container-name: http-ws;
    }
    .request-bar {
      display: grid;
      grid-template-columns: 98px 1fr auto auto auto;
      gap: 6px;
      margin-block-end: 10px;
    }
    @container http-ws (max-width: 620px) {
      .request-bar {
        grid-template-columns: 92px 1fr;
      }
      .request-bar .req-actions-wrap {
        grid-column: 1 / -1;
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
    }
    .req-actions-wrap { display: contents; }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .field label { font-size: 0.84em; font-weight: 600; color: var(--muted); }
    textarea { font-family: var(--vscode-editor-font-family, monospace); min-height: 80px; resize: vertical; }
    .burst-grid { display: grid; grid-template-columns: repeat(3, minmax(96px, 1fr)); gap: 10px; }
    @container http-ws (max-width: 460px) { .burst-grid { grid-template-columns: 1fr 1fr; } }
    .checkbox-row { display: flex; align-items: center; gap: 6px; }
    .checkbox-row label { color: var(--fg); font-weight: 400; font-size: 0.9em; }
    .status-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      padding: 7px 11px;
      background: var(--surface-alt);
      border: 1px solid var(--border);
      border-radius: 6px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.88em;
    }
    .metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); gap: 8px; }
    .metric-card {
      padding: 10px 11px;
      border-radius: 8px;
      border: 1px solid var(--border-soft);
      background: var(--surface-alt);
    }
    .metric-card .k { font-size: 0.76em; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; margin-bottom: 2px; }
    .metric-card .v { font-size: 1.04rem; font-weight: 600; font-family: var(--vscode-editor-font-family, monospace); font-variant-numeric: tabular-nums; }
    .sse-log {
      max-height: 320px;
      overflow-y: auto;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface-alt);
      padding: 8px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.85em;
    }
    .sse-item { padding: 4px 0; border-block-end: 1px solid var(--border); }
    .sse-meta { color: var(--muted); font-size: 0.85em; }

    /* ==================== LIVE LOGS MODULE (REPARENTABLE VIA moveBefore) ==================== */
    .logs-host {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .logs-module {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
      overflow: hidden;
    }
    .logs-bar { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; flex: none; }
    button.chip { border-radius: 999px; padding: 2px 8px; font-size: 0.8em; font-weight: 600; min-block-size: 24px; }
    .status-line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 5px 9px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface-alt);
      font-size: 0.84em;
      flex: none;
    }
    .storm-bar { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; font-size: 0.8em; flex: none; }
    .log-list {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--surface-alt);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.85em;
    }
    .log-empty-card {
      margin: 14px;
      padding: 13px 15px;
      border-radius: 8px;
      border: 1px solid var(--border-soft);
      border-inline-start: 3px solid var(--blue);
      background: var(--surface);
      font-family: var(--vscode-font-family);
      font-size: 1em;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .log-row {
      padding: 6px 10px;
      border-block-end: 1px solid var(--border-soft);
      display: flex;
      flex-direction: column;
      gap: 3px;
      line-height: 1.48;
      content-visibility: auto;
      contain-intrinsic-size: auto none auto 34px;
    }
    .log-row:hover { background: var(--row-hover); }
    .log-row.lvl-ERROR { border-inline-start: 2.5px solid var(--err); background: color-mix(in oklab, var(--err) 5%, transparent); }
    .log-row.lvl-WARN { border-inline-start: 2.5px solid var(--warn); background: color-mix(in oklab, var(--warn) 4.5%, transparent); }
    .log-row.lvl-INFO { border-inline-start: 2.5px solid transparent; }
    .log-row.lvl-DEBUG { border-inline-start: 2.5px solid color-mix(in oklab, var(--debug) 65%, transparent); opacity: 0.88; }
    .log-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
    .ts { color: var(--muted); font-size: 0.88em; font-variant-numeric: tabular-nums; }
    .lvl { font-weight: 700; min-width: 42px; }
    .lvl.ERROR { color: var(--err); }
    .lvl.WARN { color: var(--warn); }
    .lvl.INFO { color: var(--info); }
    .lvl.DEBUG { color: var(--debug); }
    .lvl.TRACE { color: var(--trace); }
    .tag { padding: 2px 7px; border-radius: 4px; border: 1px solid var(--border); background: var(--surface); font-size: 0.84em; cursor: pointer; min-block-size: 24px; }
    .tag:hover { border-color: var(--accent); }
    .logger-link { color: var(--blue); background: transparent; border: none; padding: 0 2px; font-family: inherit; font-size: inherit; cursor: pointer; text-decoration: underline dotted; min-block-size: 24px; }
    .msg { white-space: pre-wrap; word-break: break-word; flex: 1; }
    .root-cause { color: var(--err); font-weight: 600; font-size: 0.92em; }
    .stack-details { margin-inline-start: 14px; }
    .stack-details summary { cursor: pointer; color: var(--muted); font-size: 0.9em; }
    .frame-line { padding: 1px 0; white-space: pre-wrap; }
    .frame-app { color: var(--green); font-weight: 600; cursor: pointer; text-decoration: underline; }
    .frame-fw { color: var(--muted); opacity: 0.72; }
    .tune-btn { font-size: 0.76em; padding: 2px 6px; margin-inline-start: auto; min-block-size: 24px; }

    /* ==================== PHASE 2: QUICK HTTP SLIDE-OVER <dialog> DRAWER ==================== */
    .drawer-dialog {
      --drawer-width: min(490px, 88vw, calc(100vw - 24px));
      --drawer-backdrop: 0;
      inset: 0;
      width: auto;
      height: auto;
      max-width: none;
      max-height: none;
      margin: 0;
      padding: 0;
      background: transparent;
      border: 0;
      overflow: visible;
    }
    .drawer-dialog:modal {
      overscroll-behavior: contain;
    }
    .drawer-dialog::backdrop {
      background: #000;
      opacity: calc(var(--drawer-backdrop) * 0.48);
      overflow: hidden;
      overscroll-behavior: contain;
    }

    .drawer-scroller {
      position: relative;
      display: grid;
      grid-template-columns: 100% var(--drawer-width);
      height: 100svh;
      overflow-x: scroll;
      overflow-y: hidden;
      overscroll-behavior: none;
      scrollbar-width: none;
      scroll-snap-type: x mandatory;
    }
    .drawer-scroller::-webkit-scrollbar { display: none; }
    @media (prefers-reduced-motion: no-preference) {
      .drawer-scroller { scroll-behavior: smooth; }
    }
    .drawer-scroller::before {
      content: "";
      scroll-snap-align: start;
      scroll-initial-target: nearest;
    }

    @supports (animation-timeline: scroll()) {
      @property --drawer-backdrop {
        syntax: "<number>";
        inherits: true;
        initial-value: 0;
      }
      .drawer-dialog {
        timeline-scope: --http-drawer-fade;
        animation: fade-right-drawer-backdrop linear both;
        animation-timeline: --http-drawer-fade;
      }
      .drawer-scroller {
        scroll-timeline: --http-drawer-fade x;
      }
      @keyframes fade-right-drawer-backdrop {
        0% { --drawer-backdrop: 0; }
        100% { --drawer-backdrop: 1; }
      }
    }

    .drawer-sheet {
      display: flex;
      flex-direction: column;
      height: 100svh;
      background: var(--surface);
      color: var(--fg);
      border-inline-start: 1px solid var(--border);
      box-shadow: -10px 0 32px rgba(0, 0, 0, 0.42);
      scroll-snap-align: end;
      overflow: hidden;
      container-type: inline-size;
      container-name: drawer-sheet;
    }
    .drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 10px 14px;
      border-block-end: 1px solid var(--border);
      background: var(--surface-alt);
      flex: none;
    }
    .drawer-body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 12px 14px 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .drawer-req-row {
      display: grid;
      grid-template-columns: 92px 1fr auto;
      gap: 6px;
    }
    @container drawer-sheet (max-width: 390px) {
      .drawer-req-row { grid-template-columns: 88px 1fr; }
      .drawer-req-row button { grid-column: 1 / -1; }
    }

    /* ==================== PHASE 2: NON-MODAL DOCKED LOGS DRAWER (<dialog popover="manual">) ==================== */
    dialog.logs-dock {
      position: fixed;
      inset: auto 10px 10px 10px;
      width: auto;
      max-width: none;
      height: min(38vh, 330px);
      margin: 0;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface);
      color: var(--fg);
      box-shadow: 0 -8px 30px rgba(0, 0, 0, 0.42);
      overflow: hidden;
      opacity: 0;
      transform: translateY(16px);
    }
    dialog.logs-dock:popover-open {
      display: flex;
      flex-direction: column;
      opacity: 1;
      transform: translateY(0);
    }
    @starting-style {
      dialog.logs-dock:popover-open {
        opacity: 0;
        transform: translateY(16px);
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      dialog.logs-dock {
        transition: opacity 0.18s ease-out, transform 0.18s ease-out, display 0.18s, overlay 0.18s;
        transition-behavior: allow-discrete;
      }
    }
    .logs-dock-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 12px;
      border-block-end: 1px solid var(--border);
      background: var(--surface-alt);
      flex: none;
    }
    .logs-dock-head h2 {
      margin: 0;
      font-size: 0.8rem;
      color: var(--fg);
    }
    .logs-dock-body {
      flex: 1;
      min-height: 0;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    /* When logs live inside the compact dock, hide the redundant source strip's secondary buttons via container/class */
    .logs-dock .logs-dock-hide { display: none; }

    /* ==================== DEPS & CONNECTORS EXPLORER ==================== */
    .dep-ribbon {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .dep-cat-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      font-size: 0.82em;
      font-weight: 600;
      cursor: pointer;
    }
    .dep-cat-chip.active {
      border-color: var(--green);
      background: color-mix(in oklab, var(--green) 16%, transparent);
    }
    .dep-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
      gap: 10px;
    }
    .dep-card {
      border: 1px solid var(--border-soft);
      border-radius: 10px;
      background: var(--surface-alt);
      padding: 13px 15px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      transition: border-color 0.15s ease;
    }
    .dep-card.focused {
      border-color: color-mix(in oklab, var(--green) 65%, var(--border));
      box-shadow: 0 0 0 2px color-mix(in oklab, var(--green) 20%, transparent);
    }
    .dep-card-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
    }
    .dep-title-wrap {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .dep-emoji {
      font-size: 1.45em;
      line-height: 1;
      flex: none;
    }
    .dep-name {
      font-weight: 700;
      font-size: 0.96em;
    }
    .dep-nickname {
      font-size: 0.78em;
      font-style: italic;
      color: var(--muted);
    }
    .dep-coord {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.78em;
      color: var(--muted);
      word-break: break-all;
    }
    .dep-proto {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px;
      border-radius: 5px;
      font-size: 0.76em;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--cyan);
      width: fit-content;
    }
    .dep-details {
      border-top: 1px solid var(--border);
      padding-top: 8px;
      margin-top: 2px;
    }
    .dep-details summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 0.84em;
      color: var(--blue);
    }
    .dep-section-lbl {
      font-size: 0.75em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
      font-weight: 700;
      margin-top: 8px;
      margin-bottom: 4px;
    }
    .dep-gotcha {
      padding: 6px 9px;
      border-radius: 6px;
      border-inline-start: 2.5px solid var(--orange);
      background: color-mix(in oklab, var(--orange) 7%, var(--surface));
      font-size: 0.83em;
      margin-top: 4px;
    }

    /* ==================== STACK TRACE DETECTIVE ==================== */
    .detective-host {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 2px 2px 18px;
    }
    .detective-hero {
      border: 1px solid var(--border-soft);
      border-inline-start: 3px solid var(--err);
      border-radius: 10px;
      padding: 13px 15px;
      background: color-mix(in oklab, var(--err) 5%, var(--surface-alt));
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .detective-hero.sev-medium {
      border-inline-start-color: var(--orange);
      background: color-mix(in oklab, var(--orange) 5%, var(--surface-alt));
    }
    .detective-title-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .detective-emoji { font-size: 1.5em; line-height: 1; }
    .detective-title { font-size: 1.05em; font-weight: 700; }
    .causal-chain {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid var(--border-soft);
      background: var(--surface);
    }
    .causal-step {
      padding: 3px 8px;
      border-radius: 6px;
      border: 1px solid var(--border-soft);
      background: var(--surface-alt);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.82em;
      font-weight: 600;
    }
    .causal-step.is-root {
      border-color: color-mix(in oklab, var(--err) 45%, var(--border));
      color: var(--err);
      background: color-mix(in oklab, var(--err) 8%, var(--surface));
    }
    .layer-bar {
      display: flex;
      height: 10px;
      border-radius: 999px;
      overflow: hidden;
      border: 1px solid var(--border-soft);
      background: var(--surface);
      gap: 1px;
    }
    .layer-bar-seg {
      height: 100%;
      min-width: 4px;
      opacity: 0.85;
    }
    .blame-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 11px;
      border-radius: 8px;
      border: 1px solid color-mix(in oklab, var(--green) 40%, var(--border));
      background: color-mix(in oklab, var(--green) 8%, var(--surface));
    }
    .cause-block {
      border: 1px solid var(--border-soft);
      border-radius: 9px;
      background: var(--surface-alt);
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .cause-block.is-root {
      border-color: color-mix(in oklab, var(--err) 40%, var(--border));
    }
    .st-frame-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding: 5px 8px;
      border-radius: 6px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.83em;
      border: 1px solid transparent;
    }
    .st-frame-row.role-app {
      border-color: color-mix(in oklab, var(--green) 35%, var(--border));
      background: color-mix(in oklab, var(--green) 8%, var(--surface));
      cursor: pointer;
    }
    .st-frame-row.role-app:hover {
      border-color: color-mix(in oklab, var(--green) 65%, var(--border));
    }
    .st-frame-row.role-proxy {
      border-color: color-mix(in oklab, var(--blue) 35%, var(--border));
      background: color-mix(in oklab, var(--blue) 7%, var(--surface));
    }
    .st-frame-row.role-vt {
      border-color: color-mix(in oklab, var(--gold) 38%, var(--border));
      background: color-mix(in oklab, var(--gold) 7%, var(--surface));
    }
    .st-cluster {
      border: 1px dashed var(--border);
      border-radius: 6px;
      padding: 4px 8px;
      background: var(--surface);
    }
    .st-cluster summary {
      cursor: pointer;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 0.83em;
      color: var(--muted);
    }
    .st-lib-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 0.78em;
      font-weight: 600;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--fg);
      cursor: pointer;
    }
    .st-lib-pill:hover {
      border-color: var(--accent);
    }
    .st-note {
      font-family: var(--vscode-font-family);
      font-size: 0.86em;
      color: var(--muted);
      width: 100%;
      padding-inline-start: 22px;
    }
    .detective-two-col {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 8px;
    }
    .detective-list {
      margin: 4px 0 0;
      padding-inline-start: 18px;
      font-size: 0.86em;
    }
    .detective-list li {
      margin-bottom: 3px;
    }
    .stack-detective-btn {
      font-size: 0.78em;
      padding: 2px 8px;
      border-radius: 999px;
      min-block-size: 24px;
    }
    .modulith-node { cursor: pointer; }
    .modulith-node:focus-visible rect {
      outline: none;
      stroke: var(--vscode-focusBorder, #007fd4);
      stroke-width: 2.5;
    }
    @media (hover: hover) {
      .modulith-node:hover rect { stroke-width: 2.4; }
    }
  `;
}
