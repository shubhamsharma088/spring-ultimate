export function buildArchAndGraphScript(): string {
  return `
    // ==================== WORKSPACE 1: ARCHITECTURE & BEAN GRAPH ====================
    const svg = document.getElementById('graph-svg');
    const canvasWrap = document.getElementById('canvas-wrap');
    const graphStageEl = document.getElementById('graph-stage');
    const hoverCardEl = document.getElementById('hover-card');
    const inspectorEl = document.getElementById('inspector');
    const filterInput = document.getElementById('graph-filter');
    const viewModeEl = document.getElementById('graph-view-mode');
    const beanOriginEl = document.getElementById('graph-bean-origin');
    const colorModeEl = document.getElementById('graph-color-mode');
    let appMapBeanOrigin = 'all'; // 'all' | 'user' | 'auto'
    const toggleUiBtn = document.getElementById('graph-toggle-ui');
    const toggleThreadsBtn = document.getElementById('graph-toggle-threads');
    const toggleDocsBtn = document.getElementById('graph-toggle-docs');
    const toggleLegendBtn = document.getElementById('graph-toggle-legend');
    const clearFocusBtn = document.getElementById('graph-clear-focus');
    const statsEl = document.getElementById('graph-stats');
    const graphEmptyNoteEl = document.getElementById('graph-empty-note');
    const cycleBanner = document.getElementById('graph-cycle-banner');
    const legendBar = document.getElementById('graph-legend-bar');
    const footerLegend = document.getElementById('graph-footer-legend');

    let latestGraph = { nodes: [], edges: [], cycles: [], focusBean: '', hasUiLayer: false, virtualThreadsEnabled: false };
    let showUiLayer = true;
    let showThreadsLayer = true;
    let showHoverDocs = true;
    let selectedBeanId = '';
    let hoveredBeanId = '';
    let panX = 16;
    let panY = 16;
    let scale = 1;
    let graphW = 900;
    let graphH = 500;
    let viewportG = null;
    let graphNeedsInitialFit = true;
    let inspectorIsOverlay = false;

    const NODE_W = 228;
    const NODE_H = 62;
    const customPositions = new Map();
    let currentPositions = new Map();
    let renderedEdges = [];
    let incidentEdges = new Map();
    let draggedNode = null;
    let suppressNextClick = false;
    let cachedCanvasRect = null;
    let cachedCardW = 0;
    let cachedCardH = 0;
    let rafPending = false;
    let pendingPointer = null;

    // Phase 2: Container-query aware inspector semantics (inline >= 820px, overlay dialog < 820px)
    if (graphStageEl && typeof ResizeObserver !== 'undefined') {
      const syncInspectorMode = () => {
        const w = graphStageEl.clientWidth;
        if (w <= 0) return;
        const overlay = w < 820;
        if (overlay !== inspectorIsOverlay) {
          inspectorIsOverlay = overlay;
          if (overlay) {
            inspectorEl.setAttribute('role', 'dialog');
            inspectorEl.setAttribute('aria-label', 'Selected bean inspector');
          } else {
            inspectorEl.removeAttribute('role');
            inspectorEl.setAttribute('aria-label', 'Selected bean inspector');
          }
        }
      };
      new ResizeObserver(syncInspectorMode).observe(graphStageEl);
      syncInspectorMode();
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && inspectorIsOverlay && !inspectorEl.hidden && activeSection === 'arch' && subView.arch === 'graph') {
        selectedBeanId = '';
        renderInspector();
        updateHighlights();
      }
    });

    function computeEdgePath(from, to) {
      const fx = from.x + NODE_W / 2;
      const fy = from.y + NODE_H / 2;
      const tx = to.x + NODE_W / 2;
      const ty = to.y + NODE_H / 2;
      const dxCenter = tx - fx;
      const dyCenter = ty - fy;

      if (Math.abs(dxCenter) >= Math.abs(dyCenter) * 0.6) {
        const goRight = dxCenter >= 0;
        const x1 = goRight ? from.x + NODE_W : from.x;
        const y1 = fy;
        const x2 = goRight ? to.x : to.x + NODE_W;
        const y2 = ty;
        const ctrl = Math.max(42, Math.abs(x2 - x1) * 0.45);
        const cx1 = goRight ? x1 + ctrl : x1 - ctrl;
        const cx2 = goRight ? x2 - ctrl : x2 + ctrl;
        return 'M ' + x1 + ' ' + y1 + ' C ' + cx1 + ' ' + y1 + ', ' + cx2 + ' ' + y2 + ', ' + x2 + ' ' + y2;
      } else {
        const goDown = dyCenter >= 0;
        const x1 = fx;
        const y1 = goDown ? from.y + NODE_H : from.y;
        const x2 = tx;
        const y2 = goDown ? to.y : to.y + NODE_H;
        const ctrl = Math.max(36, Math.abs(y2 - y1) * 0.45);
        const cy1 = goDown ? y1 + ctrl : y1 - ctrl;
        const cy2 = goDown ? y2 - ctrl : y2 + ctrl;
        return 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + cy1 + ', ' + x2 + ' ' + cy2 + ', ' + x2 + ' ' + y2;
      }
    }

    const STEREO_COLORS = {
      UI: '#b37d92', Async: '#5f9e9e', RestController: '#6c96bd', Controller: '#6c96bd',
      Service: '#6ea178', Repository: '#9986b5', Component: '#9986b5',
      Configuration: '#c79a5e', Bean: '#c79a5e', AutoBean: '#8093a3', ThreadPool: '#baa464',
      Channel: '#9986b5', Outbound: '#5f9e9e',
    };
    const PKG_PALETTE = ['#6c96bd', '#6ea178', '#9986b5', '#c79a5e', '#5f9e9e', '#b37d92', '#828bb8', '#6b9ea8'];
    const LAYER_COL = {
      UI: 0, Async: 0, RestController: 1, Controller: 1, Service: 2,
      Repository: 3, Component: 3, Configuration: 4, Bean: 4, AutoBean: 4, ThreadPool: 5,
      Channel: 5, Outbound: 6,
    };

    function pkgColor(pkg) {
      let h = 0;
      for (let i = 0; i < pkg.length; i++) h = (h * 31 + pkg.charCodeAt(i)) >>> 0;
      return PKG_PALETTE[h % PKG_PALETTE.length];
    }

    function nodeColor(node) {
      if (colorModeEl.value === 'package') return pkgColor(node.shortPkg);
      return STEREO_COLORS[node.stereotype] || '#6ea178';
    }

    function bfsReach(startId, edges, direction) {
      const visited = new Set([startId]);
      const queue = [startId];
      while (queue.length) {
        const cur = queue.shift();
        for (const e of edges) {
          if (direction === 'upstream' && e.to === cur && !visited.has(e.from)) {
            visited.add(e.from); queue.push(e.from);
          } else if (direction === 'downstream' && e.from === cur && !visited.has(e.to)) {
            visited.add(e.to); queue.push(e.to);
          }
        }
      }
      return visited;
    }

    function applyTransform() {
      if (viewportG) {
        viewportG.setAttribute('transform', 'translate(' + panX + ',' + panY + ') scale(' + scale + ')');
      }
    }

    function fitToCanvas() {
      const rect = canvasWrap.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      graphNeedsInitialFit = false;
      const sx = (rect.width - 24) / Math.max(1, graphW);
      const sy = (rect.height - 24) / Math.max(1, graphH);
      scale = Math.max(0.35, Math.min(1.25, Math.min(sx, sy)));
      panX = Math.max(12, (rect.width - graphW * scale) / 2);
      panY = Math.max(12, (rect.height - graphH * scale) / 2);
      applyTransform();
    }

    function buildCompactGraphAiContext(scopeNodeId) {
      const { nodes: visibleNodes, edges: visibleEdges } = getVisibleGraph();
      const q = (filterInput.value || '').trim().toLowerCase();
      const mode = viewModeEl.value || 'all';
      let targetNodes = visibleNodes;
      let targetEdges = visibleEdges;

      if (q) {
        const matched = new Set();
        for (const n of visibleNodes) {
          const hay = (n.id + ' ' + (n.displayLabel || '') + ' ' + n.stereotype + ' ' + n.shortPkg).toLowerCase();
          if (hay.includes(q)) matched.add(n.id);
        }
        targetNodes = visibleNodes.filter((n) => matched.has(n.id));
        targetEdges = visibleEdges.filter((e) => matched.has(e.from) || matched.has(e.to));
      } else if (scopeNodeId && mode === 'all') {
        const set = new Set([
          ...bfsReach(scopeNodeId, visibleEdges, 'upstream'),
          ...bfsReach(scopeNodeId, visibleEdges, 'downstream'),
        ]);
        targetNodes = visibleNodes.filter((n) => set.has(n.id));
        targetEdges = visibleEdges.filter((e) => set.has(e.from) && set.has(e.to));
      }

      const targetIds = new Set(targetNodes.map((n) => n.id));
      const optsBits = [
        'mode=' + mode,
        'beans=' + (beanOriginEl ? beanOriginEl.value : 'all'),
        ...(scopeNodeId ? ['focus=' + scopeNodeId] : []),
        ...(q ? ['filter="' + filterInput.value.trim() + '"'] : []),
        'ui=' + (showUiLayer ? 'ON' : 'OFF'),
        'threads=' + (showThreadsLayer ? 'ON' : 'OFF'),
      ];

      const lines = [
        '# Spring Bean Graph Context (' + optsBits.join(', ') + ')',
      ];

      if (showUiLayer) {
        const uiLines = [];
        for (const n of targetNodes) {
          if (n.stereotype === 'UI' && n.uiCalls && n.uiCalls.length) {
            for (const c of n.uiCalls.slice(0, 25)) {
              if (targetIds.has(c.controller)) {
                const lbl = c.uiLabel && c.uiLabel !== c.path ? ' ["' + c.uiLabel + '"]' : '';
                uiLines.push('- ' + n.displayLabel + ':' + (c.line + 1) + lbl + ' -> ' + c.method + ' ' + c.path + ' -> ' + c.controller);
              }
            }
          }
        }
        if (uiLines.length) lines.push('UI -> API -> Controller:', ...uiLines);
      }

      const outByBean = new Map();
      const outboundLines = [];
      const channelLines = [];
      for (const e of targetEdges) {
        if (e.isUiEdge) continue;
        if (!showThreadsLayer && e.isThreadEdge) continue;
        if (e.isOutboundEdge) {
          outboundLines.push('- ' + e.from + ' -[' + e.field + ']-> ' + e.to);
          continue;
        }
        if (e.isChannelEdge) {
          channelLines.push('- ' + e.from + ' -[' + e.field + ']-> ' + e.to);
          continue;
        }
        const list = outByBean.get(e.from) || [];
        list.push(e.to + '(' + e.field + ')');
        outByBean.set(e.from, list);
      }
      if (outByBean.size) {
        lines.push('Bean Wiring:');
        for (const [from, tos] of outByBean.entries()) lines.push('- ' + from + ' -> ' + tos.join(', '));
      }
      if (outboundLines.length) lines.push('Outbound HTTP Calls:', ...outboundLines);
      if (channelLines.length) lines.push('Messaging Channels:', ...channelLines);

      if (showThreadsLayer) {
        const concLines = [];
        for (const n of targetNodes) {
          if (!n.concurrency) continue;
          const bits = [];
          for (const ex of n.concurrency.executors || []) bits.push('pool:' + ex.name + '(' + ex.detail + ')');
          for (const h of n.concurrency.threadHops || []) bits.push('hop:' + h.label + ':L' + (h.line + 1));
          for (const l of n.concurrency.locks || []) bits.push((l.hasBlockingNearby ? 'blocking-lock:' : 'lock:') + l.target + ':L' + (l.line + 1));
          for (const b of n.concurrency.contextBoundaries || []) {
            if (b.kind === 'transactionalThreadHop' || b.kind === 'threadLocal') bits.push(b.kind + ':' + b.label + ':L' + (b.line + 1));
          }
          if (bits.length) concLines.push('- ' + n.id + ': ' + bits.join(' | '));
        }
        if (concLines.length) lines.push('Concurrency (VT=' + Boolean(latestGraph.virtualThreadsEnabled) + '):', ...concLines);
      }

      if (mode === 'cycles' && latestGraph.cycles && latestGraph.cycles.length) {
        lines.push('Circular Dependencies:', ...latestGraph.cycles.map((c) => '- ' + c.join(' -> ')));
      }

      lines.push('Shown Nodes (' + targetNodes.length + '):');
      for (const n of targetNodes) lines.push('- ' + n.id + ' (@' + n.stereotype + '): ' + n.relFile + ':' + (n.line + 1));
      return lines.join('\\n');
    }

    let hoverCardOpen = false;

    function positionHoverCard(clientX, clientY) {
      let left = clientX + 14;
      let top = clientY + 14;
      if (left + cachedCardW > window.innerWidth - 10) left = Math.max(10, clientX - cachedCardW - 14);
      if (top + cachedCardH > window.innerHeight - 10) top = Math.max(10, clientY - cachedCardH - 14);
      hoverCardEl.style.transform = 'translate3d(' + Math.round(left) + 'px,' + Math.round(top) + 'px,0)';
    }

    function showHoverCard(node, clientX, clientY) {
      if (!showHoverDocs || !node.docComment) { hideHoverCard(); return; }
      hoverCardEl.textContent = '';
      const t = document.createElement('div'); t.className = 'hover-card-title'; t.textContent = node.displayLabel || node.id;
      const s = document.createElement('div'); s.className = 'hover-card-sub';
      const execHint = showThreadsLayer && node.concurrency && node.concurrency.executionContext ? ' • ' + node.concurrency.executionContext : '';
      s.textContent = '@' + node.stereotype + ' • ' + node.packageName + execHint;
      const doc = document.createElement('div'); doc.className = 'hover-card-doc';
      doc.textContent = node.docComment.length > 520 ? node.docComment.slice(0, 520) + '…' : node.docComment;
      hoverCardEl.append(t, s, doc);
      try {
        if (!hoverCardEl.matches(':popover-open')) hoverCardEl.showPopover();
      } catch {
        hoverCardEl.classList.add('is-open');
      }
      hoverCardOpen = true;
      const cardRect = hoverCardEl.getBoundingClientRect();
      cachedCardW = cardRect.width; cachedCardH = cardRect.height;
      positionHoverCard(clientX, clientY);
    }

    function hideHoverCard() {
      if (!hoverCardOpen) return;
      hoverCardOpen = false;
      try {
        if (hoverCardEl.matches(':popover-open')) hoverCardEl.hidePopover();
      } catch {
        hoverCardEl.classList.remove('is-open');
      }
    }

    function updateHighlights() {
      const q = (filterInput.value || '').trim().toLowerCase();
      const hlAnchor = hoveredBeanId || selectedBeanId;
      const hlRelated = new Set();
      if (hlAnchor) {
        hlRelated.add(hlAnchor);
        for (const e of renderedEdges) {
          if (e.from === hlAnchor) hlRelated.add(e.to);
          if (e.to === hlAnchor) hlRelated.add(e.from);
        }
      }
      const matchedIds = new Set();
      for (const [id, pos] of currentPositions.entries()) {
        const n = pos.node;
        const match =
          !q ||
          n.id.toLowerCase().includes(q) ||
          (n.displayLabel && n.displayLabel.toLowerCase().includes(q)) ||
          n.stereotype.toLowerCase().includes(q) ||
          n.shortPkg.toLowerCase().includes(q);
        if (match) matchedIds.add(id);
      }

      for (const e of renderedEdges) {
        const isIn = hlAnchor && e.to === hlAnchor;
        const isOut = hlAnchor && e.from === hlAnchor;
        const dimmed = (q && !matchedIds.has(e.from) && !matchedIds.has(e.to)) || (hlAnchor && !isIn && !isOut);
        let cls = 'edge-path' + (e.isUiEdge ? ' ui-edge' : '') + (e.isAsyncEdge ? ' async-edge' : '') + (e.isThreadEdge ? ' thread-edge' : '') + (e.isOutboundEdge ? ' outbound-edge' : '') + (e.isChannelEdge ? ' channel-edge' : '') + (e.isAutoEdge ? ' auto-edge' : '');
        let marker = 'url(#arrow)';
        if (e.isCycle) { cls += ' cycle'; marker = 'url(#arrow-cycle)'; }
        else if (isIn) { cls += ' in-hl'; marker = 'url(#arrow-in)'; }
        else if (isOut) { cls += ' out-hl'; marker = 'url(#arrow-out)'; }
        else if (dimmed) { cls += ' dim'; }
        e.pathEl.setAttribute('class', cls);
        e.pathEl.setAttribute('marker-end', marker);
      }

      for (const [id, pos] of currentPositions.entries()) {
        if (!pos.g) continue;
        const dimmed = (q && !matchedIds.has(id)) || (hlAnchor && !hlRelated.has(id));
        const isSel = id === selectedBeanId;
        const isDrag = draggedNode && draggedNode.id === id && draggedNode.moved;
        pos.g.setAttribute('class', 'node-group' + (dimmed ? ' dim' : '') + (isSel ? ' selected' : '') + (isDrag ? ' dragging' : ''));
      }
    }

    function renderInspector() {
      const node = latestGraph.nodes.find((n) => n.id === selectedBeanId);
      if (!node) {
        inspectorEl.hidden = true;
        return;
      }
      inspectorEl.hidden = false;
      inspectorEl.textContent = '';

      const headRow = document.createElement('div');
      headRow.className = 'inspector-head';
      const titleBox = document.createElement('div');
      const h3 = document.createElement('h3');
      h3.textContent = node.displayLabel || node.id;
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.textContent =
        node.stereotype === 'UI'
          ? 'Frontend UI • ' + node.relFile + ' • ' + node.uiCalls.length + ' API calls'
          : '@' + node.stereotype + ' • ' + node.beanName + ' • ' + node.shortPkg;
      titleBox.append(h3, sub);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ghost';
      closeBtn.setAttribute('aria-label', 'Close bean inspector');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => {
        selectedBeanId = '';
        renderInspector();
        updateHighlights();
      });
      headRow.append(titleBox, closeBtn);

      const actions = document.createElement('div');
      actions.className = 'action-row';
      const mkBtn = (label, onClick, primary = false) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        if (primary) b.className = 'active';
        b.addEventListener('click', onClick);
        return b;
      };
      actions.append(
        mkBtn(
          node.stereotype === 'AutoBean' ? 'Open Bean Class' : 'Jump to Code',
          () => {
            if (node.stereotype === 'AutoBean') {
              vscode.postMessage({ type: 'openBeanClass', fqn: node.packageName, typeName: node.displayLabel });
            } else {
              vscode.postMessage({ type: 'jump', uri: node.uri, line: node.line, col: node.col });
            }
          },
          true
        ),
        mkBtn('Copy AI Context', () => vscode.postMessage({ type: 'copyAiContext', text: buildCompactGraphAiContext(node.id) }))
      );
      if (node.stereotype !== 'UI') {
        actions.append(
          mkBtn('Blast Radius', () => { viewModeEl.value = 'upstream'; renderGraph(true); }),
          mkBtn('1-Hop Focus', () => { viewModeEl.value = 'focus1'; renderGraph(true); })
        );
      } else {
        actions.append(mkBtn('Downstream Trace', () => { viewModeEl.value = 'downstream'; renderGraph(true); }));
      }

      inspectorEl.append(headRow, actions);

      if (node.docComment) {
        const docSec = document.createElement('div'); docSec.className = 'inspector-section';
        const dh = document.createElement('h4'); dh.textContent = 'Class Documentation';
        const db = document.createElement('div'); db.className = 'doc-box'; db.textContent = node.docComment;
        docSec.append(dh, db); inspectorEl.appendChild(docSec);
      }

      const addPillSection = (title, items) => {
        if (!items.length) return;
        const sec = document.createElement('div'); sec.className = 'inspector-section';
        const h4 = document.createElement('h4'); h4.textContent = title;
        const list = document.createElement('div'); list.className = 'pill-list';
        for (const it of items) {
          const p = document.createElement('button');
          p.type = 'button'; p.className = 'pill'; p.textContent = it.label;
          if (it.title) p.title = it.title;
          p.addEventListener('click', it.onClick);
          list.appendChild(p);
        }
        sec.append(h4, list); inspectorEl.appendChild(sec);
      };

      if (node.stereotype === 'UI' || node.stereotype === 'Async' || node.stereotype === 'ThreadPool' || node.stereotype === 'Outbound' || node.stereotype === 'Channel' || node.stereotype === 'AutoBean') {
        const secLabel =
          node.stereotype === 'ThreadPool' ? 'Thread Pool / Hops (' :
          node.stereotype === 'Async' ? 'Async Triggers -> Beans (' :
          node.stereotype === 'Outbound' ? 'Outbound HTTP Endpoints (' :
          node.stereotype === 'Channel' ? 'Messaging Publishers & Consumers (' :
          node.stereotype === 'AutoBean' ? 'Injected Into Workspace Beans (' :
          'UI Actions -> Backend Endpoints (';
        addPillSection(
          secLabel + node.uiCalls.length + ')',
          node.uiCalls.slice(0, 25).map((c) => ({
            label: (c.uiLabel && c.uiLabel !== c.path ? '"' + c.uiLabel + '" → ' : '') + c.method + ' ' + c.path + ' (L' + (c.line + 1) + ')',
            onClick: () => vscode.postMessage({ type: 'jump', uri: c.uri || node.uri, line: c.line, col: 0 }),
          }))
        );
        if (node.stereotype === 'ThreadPool') {
          inspectorEl.appendChild(mkBtn('Open Concurrency & Threads →', () => { subView.concurrency = 'topology'; selectSection('concurrency'); }, true));
        } else if (node.stereotype === 'Outbound' || node.stereotype === 'Channel') {
          inspectorEl.appendChild(mkBtn('Open Outbound & Messaging →', () => { subView.magic = 'messaging'; selectSection('magic'); }, true));
        } else if (node.stereotype === 'AutoBean') {
          inspectorEl.appendChild(mkBtn('View All Auto-Created Beans →', () => { iocBeanOrigin = 'auto'; subView.magic = 'ioc'; selectSection('magic'); }, true));
        }
        return;
      }

      if (node.concurrency) {
        const cSec = document.createElement('div'); cSec.className = 'inspector-section';
        const ch = document.createElement('h4'); ch.textContent = 'Concurrency & Thread Context';
        const cDesc = document.createElement('div'); cDesc.style.fontSize = '0.86em'; cDesc.style.marginBottom = '6px';
        cDesc.textContent = node.concurrency.executionContext;
        cSec.append(ch, cDesc);

        const cPills = [];
        for (const ex of node.concurrency.executors || []) cPills.push({ label: 'Pool: ' + ex.name + ' (L' + (ex.line + 1) + ')', onClick: () => vscode.postMessage({ type: 'jump', uri: ex.uri, line: ex.line, col: 0 }) });
        for (const h of node.concurrency.threadHops || []) cPills.push({ label: 'Hop: ' + h.label + ' (L' + (h.line + 1) + ')', onClick: () => vscode.postMessage({ type: 'jump', uri: h.uri, line: h.line, col: 0 }) });
        for (const l of node.concurrency.locks || []) cPills.push({ label: (l.hasBlockingNearby ? '⚠ ' : '🔒 ') + l.target + ' (L' + (l.line + 1) + ')', onClick: () => vscode.postMessage({ type: 'jump', uri: l.uri, line: l.line, col: 0 }) });
        for (const b of node.concurrency.contextBoundaries || []) cPills.push({ label: (b.kind === 'transactionalThreadHop' ? '⚠ ' : '🧵 ') + b.label + ' (L' + (b.line + 1) + ')', onClick: () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line, col: 0 }) });
        if (cPills.length) {
          const list = document.createElement('div'); list.className = 'pill-list';
          for (const it of cPills.slice(0, 14)) {
            const p = document.createElement('button'); p.type = 'button'; p.className = 'pill'; p.textContent = it.label;
            p.addEventListener('click', it.onClick); list.appendChild(p);
          }
          cSec.appendChild(list);
        }
        const openConc = mkBtn('Concurrency & Threads →', () => { subView.concurrency = 'topology'; selectSection('concurrency'); });
        openConc.style.marginTop = '6px';
        cSec.appendChild(openConc);
        inspectorEl.appendChild(cSec);
      }

      const upstream = bfsReach(node.id, latestGraph.edges, 'upstream');
      upstream.delete(node.id);
      const directIn = latestGraph.edges.filter((e) => e.to === node.id);
      const directOut = latestGraph.edges.filter((e) => e.from === node.id);

      const impactSec = document.createElement('div'); impactSec.className = 'inspector-section';
      const ih = document.createElement('h4'); ih.textContent = 'Upstream Impact (Blast Radius)';
      const idesc = document.createElement('div'); idesc.style.fontSize = '0.88em';
      idesc.textContent = 'Changing this bean can affect ' + upstream.size + ' upstream node' + (upstream.size === 1 ? '' : 's') + ' and ' + node.tracedEndpoints.length + ' HTTP endpoint' + (node.tracedEndpoints.length === 1 ? '' : 's') + '.';
      impactSec.append(ih, idesc);
      inspectorEl.appendChild(impactSec);

      if (node.triggeredByUi && node.triggeredByUi.length) {
        addPillSection('Triggered by UI (' + node.triggeredByUi.length + ')', node.triggeredByUi.slice(0, 12).map((u) => ({
          label: u.sourceFile + ':' + (u.line + 1) + ' "' + u.uiLabel + '"',
          onClick: () => vscode.postMessage({ type: 'jump', uri: u.uri, line: u.line, col: 0 }),
        })));
      }

      addPillSection('Direct Consumers (' + directIn.length + ')', directIn.map((e) => ({
        label: 'in: ' + e.from + ' (' + e.field + ')',
        onClick: () => { selectedBeanId = e.from; updateHighlights(); renderInspector(); },
      })));

      addPillSection('Direct Dependencies (' + directOut.length + ')', directOut.map((e) => ({
        label: 'out: ' + e.to + ' (' + e.field + ')',
        onClick: () => { selectedBeanId = e.to; updateHighlights(); renderInspector(); },
      })));

      // Phase 2: Clicking an endpoint opens the Quick HTTP Slide-Over Drawer in-place!
      addPillSection('Reachable HTTP Endpoints (' + node.tracedEndpoints.length + ')', node.tracedEndpoints.slice(0, 12).map((ep) => ({
        label: '▶ ' + ep.method + ' ' + ep.path,
        title: 'Run in Quick HTTP Drawer without leaving Bean Graph',
        onClick: () => vscode.postMessage({ type: 'openEndpointInDrawer', endpointId: ep.id }),
      })));
    }

    function getVisibleGraph() {
      const anchor = selectedBeanId || latestGraph.focusBean || '';
      const mode = viewModeEl.value;
      const originFilter = beanOriginEl ? beanOriginEl.value : 'all';
      let nodes = latestGraph.nodes;
      let edges = latestGraph.edges;
      if (!showUiLayer) { nodes = nodes.filter((n) => n.stereotype !== 'UI'); edges = edges.filter((e) => !e.isUiEdge); }
      if (!showThreadsLayer) { nodes = nodes.filter((n) => n.stereotype !== 'ThreadPool'); edges = edges.filter((e) => !e.isThreadEdge); }
      if (originFilter === 'user') {
        nodes = nodes.filter((n) => n.stereotype !== 'AutoBean');
        edges = edges.filter((e) => !e.isAutoEdge);
      } else if (originFilter === 'auto') {
        nodes = nodes.filter((n) => n.stereotype === 'AutoBean');
        edges = [];
      } else {
        // In 'all' mode, keep AutoBean nodes that are actually injected by workspace beans so the graph stays calm & readable;
        // switching to 'auto' shows all auto-created beans
        const injectedAutoIds = new Set(edges.filter((e) => e.isAutoEdge).map((e) => e.to));
        nodes = nodes.filter((n) => n.stereotype !== 'AutoBean' || injectedAutoIds.has(n.id));
        const kept = new Set(nodes.map((n) => n.id));
        edges = edges.filter((e) => kept.has(e.from) && kept.has(e.to));
      }

      if (mode === 'concurrency') {
        const keep = new Set();
        for (const n of latestGraph.nodes) {
          if (n.stereotype === 'ThreadPool' || n.stereotype === 'Async') keep.add(n.id);
          else if (n.concurrency && ((n.concurrency.executors && n.concurrency.executors.length) || (n.concurrency.threadHops && n.concurrency.threadHops.length) || (n.concurrency.locks && n.concurrency.locks.length) || (n.concurrency.contextBoundaries && n.concurrency.contextBoundaries.length))) keep.add(n.id);
        }
        nodes = latestGraph.nodes.filter((n) => keep.has(n.id));
        edges = latestGraph.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
      } else if (mode === 'uiFlow') {
        const uiIds = latestGraph.nodes.filter((n) => n.stereotype === 'UI').map((n) => n.id);
        const reach = new Set();
        for (const id of uiIds) for (const r of bfsReach(id, latestGraph.edges, 'downstream')) reach.add(r);
        nodes = latestGraph.nodes.filter((n) => reach.has(n.id));
        edges = latestGraph.edges.filter((e) => reach.has(e.from) && reach.has(e.to));
      } else if (mode === 'cycles') {
        const cycleSet = new Set(latestGraph.cycles.flat());
        nodes = nodes.filter((n) => cycleSet.has(n.id));
        edges = edges.filter((e) => cycleSet.has(e.from) && cycleSet.has(e.to));
      } else if (anchor && mode === 'focus1') {
        const neighbors = new Set([anchor]);
        for (const e of edges) { if (e.from === anchor) neighbors.add(e.to); if (e.to === anchor) neighbors.add(e.from); }
        nodes = nodes.filter((n) => neighbors.has(n.id));
        edges = edges.filter((e) => neighbors.has(e.from) && neighbors.has(e.to));
      } else if (anchor && mode === 'upstream') {
        const reach = bfsReach(anchor, edges, 'upstream');
        nodes = nodes.filter((n) => reach.has(n.id));
        edges = edges.filter((e) => reach.has(e.from) && reach.has(e.to));
      } else if (anchor && mode === 'downstream') {
        const reach = bfsReach(anchor, edges, 'downstream');
        nodes = nodes.filter((n) => reach.has(n.id));
        edges = edges.filter((e) => reach.has(e.from) && reach.has(e.to));
      }
      return { nodes, edges };
    }

    function renderGraph(shouldFit = false) {
      const mode = viewModeEl.value;
      const needsAnchor = (mode === 'focus1' || mode === 'upstream' || mode === 'downstream');
      if (needsAnchor && !selectedBeanId && !latestGraph.focusBean && latestGraph.nodes.length > 0) {
        const firstBean = latestGraph.nodes.find((n) => n.stereotype !== 'UI' && n.stereotype !== 'ThreadPool') || latestGraph.nodes[0];
        if (firstBean) {
          selectedBeanId = firstBean.id;
          renderInspector();
        }
      }
      const { nodes, edges } = getVisibleGraph();
      const cycles = latestGraph.cycles || [];
      clearFocusBtn.hidden = mode === 'all' && !latestGraph.focusBean;
      statsEl.textContent = nodes.length + ' beans • ' + edges.length + ' links' + (needsAnchor && selectedBeanId ? ' (focus: ' + selectedBeanId + ')' : '');

      if (graphEmptyNoteEl) {
        if (nodes.length === 0) {
          graphEmptyNoteEl.hidden = false;
          graphEmptyNoteEl.textContent =
            mode === 'cycles' ? 'No circular dependencies detected in this workspace.' :
            mode === 'uiFlow' ? 'No Frontend UI → Backend API flows detected in this workspace.' :
            mode === 'concurrency' ? 'No explicit thread pools, @Async hops, or synchronized locks detected.' :
            'No Spring beans match the current graph mode.';
        } else {
          graphEmptyNoteEl.hidden = true;
        }
      }

      if (cycles.length > 0) {
        cycleBanner.hidden = false;
        cycleBanner.textContent = 'Circular dependency detected: ' + cycles.map((c) => c.join(' -> ')).join(' | ');
      } else {
        cycleBanner.hidden = true;
      }

      const cyclePairs = new Set();
      for (const c of cycles) for (let i = 0; i < c.length - 1; i++) cyclePairs.add(c[i] + '->' + c[i + 1]);

      const fanIn = new Map();
      const fanOut = new Map();
      for (const e of latestGraph.edges) {
        fanOut.set(e.from, (fanOut.get(e.from) || 0) + 1);
        fanIn.set(e.to, (fanIn.get(e.to) || 0) + 1);
      }

      const cols = [[], [], [], [], [], [], []];
      for (const n of nodes) cols[LAYER_COL[n.stereotype] ?? 3].push(n);
      const nonEmptyCols = cols.filter((c) => c.length > 0);

      const colGap = 96; const rowGap = 20; const pad = 28;
      const positions = new Map();
      let maxRows = 1;
      nonEmptyCols.forEach((colNodes, cIdx) => {
        maxRows = Math.max(maxRows, colNodes.length);
        colNodes.forEach((n, rIdx) => {
          const saved = customPositions.get(n.id);
          positions.set(n.id, {
            x: saved ? saved.x : pad + cIdx * (NODE_W + colGap),
            y: saved ? saved.y : pad + rIdx * (NODE_H + rowGap),
            node: n,
            g: null,
          });
        });
      });
      currentPositions = positions;
      renderedEdges = [];
      incidentEdges = new Map();

      graphW = Math.max(600, pad * 2 + Math.max(1, nonEmptyCols.length) * NODE_W + Math.max(0, nonEmptyCols.length - 1) * colGap);
      graphH = Math.max(380, pad * 2 + maxRows * (NODE_H + rowGap));

      svg.textContent = '';
      const NS = 'http://www.w3.org/2000/svg';
      const defs = document.createElementNS(NS, 'defs');
      const mkMarker = (id, color) => {
        const m = document.createElementNS(NS, 'marker');
        m.setAttribute('id', id); m.setAttribute('viewBox', '0 0 10 10');
        m.setAttribute('refX', '9'); m.setAttribute('refY', '5');
        m.setAttribute('markerWidth', '7'); m.setAttribute('markerHeight', '7');
        m.setAttribute('orient', 'auto-start-reverse');
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', 'M 0 1 L 10 5 L 0 9 z'); p.setAttribute('fill', color);
        m.appendChild(p); return m;
      };
      defs.append(
        mkMarker('arrow', 'rgba(130, 150, 180, 0.7)'),
        mkMarker('arrow-in', '#6c96bd'),
        mkMarker('arrow-out', '#6ea178'),
        mkMarker('arrow-cycle', '#c4716d')
      );
      svg.appendChild(defs);

      viewportG = document.createElementNS(NS, 'g');
      svg.appendChild(viewportG);

      for (const e of edges) {
        const from = positions.get(e.from);
        const to = positions.get(e.to);
        if (!from || !to) continue;
        const isCycle = cyclePairs.has(e.from + '->' + e.to);
        const pathEl = document.createElementNS(NS, 'path');
        pathEl.setAttribute('d', computeEdgePath(from, to));
        const edgeObj = { from: e.from, to: e.to, isUiEdge: Boolean(e.isUiEdge), isAsyncEdge: Boolean(e.isAsyncEdge), isThreadEdge: Boolean(e.isThreadEdge), isOutboundEdge: Boolean(e.isOutboundEdge), isChannelEdge: Boolean(e.isChannelEdge), isAutoEdge: Boolean(e.isAutoEdge), isCycle, pathEl };
        renderedEdges.push(edgeObj);
        if (!incidentEdges.has(e.from)) incidentEdges.set(e.from, []);
        if (!incidentEdges.has(e.to)) incidentEdges.set(e.to, []);
        incidentEdges.get(e.from).push(edgeObj);
        incidentEdges.get(e.to).push(edgeObj);
        const titleEl = document.createElementNS(NS, 'title');
        titleEl.textContent = e.from + ' -> ' + e.to + ' (field: ' + e.field + ')';
        pathEl.appendChild(titleEl);
        viewportG.appendChild(pathEl);
      }

      for (const pos of positions.values()) {
        const { x, y, node } = pos;
        const g = document.createElementNS(NS, 'g');
        pos.g = g;
        g.setAttribute('class', 'node-group');
        g.setAttribute('transform', 'translate(' + x + ',' + y + ')');

        const color = nodeColor(node);
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('class', 'node-box'); rect.setAttribute('width', String(NODE_W)); rect.setAttribute('height', String(NODE_H));
        rect.setAttribute('rx', '8'); rect.setAttribute('fill', 'var(--vscode-editor-background)');
        rect.setAttribute('stroke', color); rect.setAttribute('stroke-width', '1.6');

        const bar = document.createElementNS(NS, 'rect');
        bar.setAttribute('width', '6'); bar.setAttribute('height', String(NODE_H)); bar.setAttribute('rx', '3'); bar.setAttribute('fill', color);

        const title = document.createElementNS(NS, 'text');
        title.setAttribute('x', '15'); title.setAttribute('y', '21'); title.setAttribute('class', 'node-title');
        const dispName = node.displayLabel || node.id;
        title.textContent = dispName.length > 25 ? dispName.slice(0, 24) + '…' : dispName;

        const sub = document.createElementNS(NS, 'text');
        sub.setAttribute('x', '15'); sub.setAttribute('y', '37'); sub.setAttribute('class', 'node-sub');
        sub.textContent = node.stereotype === 'UI' ? 'Frontend UI • ' + node.beanName : '@' + node.stereotype + ' • ' + node.shortPkg;

        const meta = document.createElementNS(NS, 'text');
        meta.setAttribute('x', '15'); meta.setAttribute('y', '52'); meta.setAttribute('class', 'node-meta');
        const parts = node.stereotype === 'UI'
          ? ['out:' + (fanOut.get(node.id) || 0) + ' controllers']
          : node.stereotype === 'ThreadPool' || node.stereotype === 'Outbound' || node.stereotype === 'Channel'
            ? [node.beanName, (node.uiCalls ? node.uiCalls.length : 0) + ' ops']
            : node.stereotype === 'AutoBean'
              ? ['Auto-Created', 'in:' + (fanIn.get(node.id) || 0)]
              : ['in:' + (fanIn.get(node.id) || 0), 'out:' + (fanOut.get(node.id) || 0)];
        if (node.stereotype !== 'UI' && node.stereotype !== 'ThreadPool' && node.stereotype !== 'Outbound' && node.stereotype !== 'Channel' && node.stereotype !== 'AutoBean' && node.directEndpointCount > 0) parts.push(node.directEndpointCount + ' APIs');
        if (showThreadsLayer && node.threadBadge) parts.push(node.threadBadge);
        meta.textContent = parts.join('  •  ');

        g.append(rect, bar, title, sub, meta);
        g.addEventListener('mousedown', (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation(); hideHoverCard();
          draggedNode = { id: node.id, startMouseX: ev.clientX, startMouseY: ev.clientY, origX: pos.x, origY: pos.y, moved: false, g };
        });
        g.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (suppressNextClick) { suppressNextClick = false; return; }
          selectedBeanId = node.id;
          updateHighlights();
          runScopedTransition(inspectorEl, () => renderInspector());
        });
        g.addEventListener('dblclick', (ev) => {
          ev.stopPropagation();
          if (node.stereotype === 'AutoBean') {
            vscode.postMessage({ type: 'openBeanClass', fqn: node.packageName, typeName: node.displayLabel });
          } else {
            vscode.postMessage({ type: 'jump', uri: node.uri, line: node.line, col: node.col });
          }
        });
        g.addEventListener('mouseenter', (ev) => {
          if (draggedNode) return;
          hoveredBeanId = node.id; updateHighlights(); showHoverCard(node, ev.clientX, ev.clientY);
        });
        g.addEventListener('mousemove', (ev) => {
          if (draggedNode || !hoverCardOpen) return;
          positionHoverCard(ev.clientX, ev.clientY);
        });
        g.addEventListener('mouseleave', () => {
          if (draggedNode) return;
          hoveredBeanId = ''; hideHoverCard(); updateHighlights();
        });
        viewportG.appendChild(g);
      }

      updateHighlights();
      if (shouldFit) fitToCanvas();
      else applyTransform();
    }

    let draggingCanvas = false;
    let dragStartX = 0;
    let dragStartY = 0;

    function flushPointerFrame() {
      rafPending = false;
      const e = pendingPointer;
      if (!e) return;
      pendingPointer = null;
      if (draggedNode) {
        const dxScreen = e.clientX - draggedNode.startMouseX;
        const dyScreen = e.clientY - draggedNode.startMouseY;
        if (!draggedNode.moved && Math.hypot(dxScreen, dyScreen) > 4) {
          draggedNode.moved = true; draggedNode.g.classList.add('dragging');
        }
        if (draggedNode.moved) {
          const nx = draggedNode.origX + dxScreen / scale;
          const ny = draggedNode.origY + dyScreen / scale;
          const pos = currentPositions.get(draggedNode.id);
          if (pos) {
            pos.x = nx; pos.y = ny;
            customPositions.set(draggedNode.id, { x: nx, y: ny });
            draggedNode.g.setAttribute('transform', 'translate(' + nx + ',' + ny + ')');
            for (const re of incidentEdges.get(draggedNode.id) || []) {
              const fPos = currentPositions.get(re.from);
              const tPos = currentPositions.get(re.to);
              if (fPos && tPos) re.pathEl.setAttribute('d', computeEdgePath(fPos, tPos));
            }
          }
        }
        return;
      }
      if (draggingCanvas) {
        panX = e.clientX - dragStartX;
        panY = e.clientY - dragStartY;
        applyTransform();
      }
    }

    canvasWrap.addEventListener('mousedown', (e) => {
      if (e.target.closest('.node-group') || e.target.closest('button')) return;
      hideHoverCard(); draggingCanvas = true;
      dragStartX = e.clientX - panX; dragStartY = e.clientY - panY;
      canvasWrap.classList.add('panning');
    });
    window.addEventListener('mousemove', (e) => {
      if (!draggedNode && !draggingCanvas) return;
      pendingPointer = { clientX: e.clientX, clientY: e.clientY };
      if (!rafPending) { rafPending = true; requestAnimationFrame(flushPointerFrame); }
    });
    window.addEventListener('mouseup', () => {
      pendingPointer = null;
      if (draggedNode) {
        draggedNode.g.classList.remove('dragging');
        if (draggedNode.moved) suppressNextClick = true;
        draggedNode = null;
      }
      draggingCanvas = false;
      canvasWrap.classList.remove('panning');
    });
    canvasWrap.addEventListener('wheel', (e) => {
      e.preventDefault(); hideHoverCard();
      scale = Math.max(0.25, Math.min(2.5, scale * (e.deltaY < 0 ? 1.12 : 0.89)));
      applyTransform();
    }, { passive: false });

    document.getElementById('graph-zoom-in').addEventListener('click', () => { scale = Math.min(2.5, scale * 1.2); applyTransform(); });
    document.getElementById('graph-zoom-out').addEventListener('click', () => { scale = Math.max(0.25, scale * 0.82); applyTransform(); });
    document.getElementById('graph-zoom-fit').addEventListener('click', fitToCanvas);
    document.getElementById('graph-reset-layout').addEventListener('click', () => { customPositions.clear(); renderGraph(true); });

    filterInput.addEventListener('input', updateHighlights);
    viewModeEl.addEventListener('change', () => renderGraph(true));
    if (beanOriginEl) beanOriginEl.addEventListener('change', () => renderGraph(true));
    colorModeEl.addEventListener('change', () => renderGraph(false));
    toggleUiBtn.addEventListener('click', () => {
      showUiLayer = !showUiLayer;
      toggleUiBtn.textContent = showUiLayer ? 'UI Layer: ON' : 'UI Layer: OFF';
      toggleUiBtn.setAttribute('aria-pressed', String(showUiLayer));
      renderGraph(true);
    });
    toggleThreadsBtn.addEventListener('click', () => {
      showThreadsLayer = !showThreadsLayer;
      toggleThreadsBtn.textContent = showThreadsLayer ? 'Threads & Pools: ON' : 'Threads & Pools: OFF';
      toggleThreadsBtn.setAttribute('aria-pressed', String(showThreadsLayer));
      renderGraph(true);
    });
    toggleDocsBtn.addEventListener('click', () => {
      showHoverDocs = !showHoverDocs;
      toggleDocsBtn.textContent = showHoverDocs ? 'Hover Javadoc: ON' : 'Hover Javadoc: OFF';
      toggleDocsBtn.setAttribute('aria-pressed', String(showHoverDocs));
      if (!showHoverDocs) hideHoverCard();
    });
    toggleLegendBtn.addEventListener('click', () => {
      const next = legendBar.hidden;
      legendBar.hidden = !next; footerLegend.hidden = !next;
      toggleLegendBtn.textContent = next ? 'Legend: ON' : 'Legend: OFF';
      toggleLegendBtn.setAttribute('aria-pressed', String(next));
    });
    document.getElementById('graph-copy-ai').addEventListener('click', () => {
      const pop = document.getElementById('graph-export-pop');
      if (pop && pop.hidePopover) try { pop.hidePopover(); } catch {}
      vscode.postMessage({ type: 'copyAiContext', text: buildCompactGraphAiContext(selectedBeanId || '') });
      announceStatus('Copied Graph AI Context to clipboard');
    });
    document.getElementById('graph-copy-mermaid').addEventListener('click', () => {
      const pop = document.getElementById('graph-export-pop');
      if (pop && pop.hidePopover) try { pop.hidePopover(); } catch {}
      const { nodes, edges } = getVisibleGraph();
      const lines = ['flowchart LR'];
      for (const n of nodes) lines.push('  ' + n.id + '["' + n.id + ' (@' + n.stereotype + ')"]');
      for (const e of edges) lines.push('  ' + e.from + ' -->|' + e.field + '| ' + e.to);
      vscode.postMessage({ type: 'copyMermaid', mermaid: lines.join('\\n') });
      announceStatus('Copied Mermaid flowchart to clipboard');
    });
    clearFocusBtn.addEventListener('click', () => {
      viewModeEl.value = 'all'; selectedBeanId = '';
      renderInspector();
      vscode.postMessage({ type: 'clearFocus' });
    });

    // ---- Architecture Sub-Views (Bean Graph | App Map | Request Lifecycle) ----
    function renderArchWorkspace() {
      const epCount = vizState ? vizState.endpoints.length : 0;
      renderSubBar('arch-sub-bar', 'arch', [
        { key: 'graph', label: 'Bean Graph (' + (latestGraph.nodes ? latestGraph.nodes.length : 0) + ')' },
        { key: 'map', label: 'App Map' },
        { key: 'request', label: 'Request Lifecycle (' + epCount + ')' },
      ]);

      const graphViewEl = document.getElementById('arch-graph-view');
      const scrollHost = document.getElementById('arch-scroll-host');
      const body = document.getElementById('arch-body');

      if (subView.arch === 'graph') {
        graphViewEl.hidden = false;
        scrollHost.hidden = true;
        if (graphNeedsInitialFit && latestGraph.nodes.length > 0) {
          requestAnimationFrame(() => fitToCanvas());
        }
        return;
      }

      graphViewEl.hidden = true;
      scrollHost.hidden = false;
      body.textContent = '';
      if (!vizState) return;
      const s = vizState.summary;

      if (subView.arch === 'map') {
        const hero = document.createElement('div'); hero.className = 'hero-card';
        const ht = document.createElement('strong'); ht.textContent = s.appName + '  (' + s.mainClass + ')';
        const hd = document.createElement('div'); hd.className = 'muted'; hd.style.marginTop = '4px';
        hd.textContent = s.beanCount + ' user beans • ' + (s.autoBeanCount || 0) + ' auto-created beans (' + (s.hasLiveBeans ? 'live' : 'inferred') + ') • ' + s.endpointCount + ' HTTP endpoints • port ' + s.port + (s.virtualThreads ? ' • ⚡ Virtual Threads' : '');
        const btns = document.createElement('div'); btns.className = 'row'; btns.style.marginTop = '10px';
        const walkBtn = document.createElement('button'); walkBtn.type = 'button'; walkBtn.className = 'primary'; walkBtn.textContent = 'Trace an HTTP Request →';
        walkBtn.addEventListener('click', () => { subView.arch = 'request'; renderArchWorkspace(); });
        const graphBtn = document.createElement('button'); graphBtn.type = 'button'; graphBtn.textContent = 'Interactive Bean Graph';
        graphBtn.addEventListener('click', () => { subView.arch = 'graph'; renderArchWorkspace(); });
        btns.append(walkBtn, graphBtn);
        if (s.mainUri) {
          const mb = document.createElement('button'); mb.type = 'button'; mb.textContent = 'Open ' + s.mainClass;
          mb.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: s.mainUri, line: s.mainLine }));
          btns.appendChild(mb);
        }
        const originBar = document.createElement('div'); originBar.className = 'sub-pills'; originBar.style.marginInlineStart = 'auto';
        [
          ['all', 'All Beans (' + (s.beanCount + (s.autoBeanCount || 0)) + ')'],
          ['user', 'User-Created (' + s.beanCount + ')'],
          ['auto', 'Auto-Created (' + (s.autoBeanCount || 0) + ')'],
        ].forEach(([modeKey, lbl]) => {
          const ob = document.createElement('button'); ob.type = 'button'; ob.textContent = lbl;
          if (appMapBeanOrigin === modeKey) ob.className = 'active';
          ob.addEventListener('click', () => { appMapBeanOrigin = modeKey; renderArchWorkspace(); });
          originBar.appendChild(ob);
        });
        btns.appendChild(originBar);
        hero.append(ht, hd, btns);
        body.appendChild(hero);

        const grid = document.createElement('div'); grid.className = 'grid-auto';
        const addLayer = (title, color, desc, items) => {
          const box = document.createElement('div'); box.className = 'layer-box';
          const head = document.createElement('div'); head.className = 'layer-head'; head.style.borderColor = color;
          const t = document.createElement('span'); t.textContent = title;
          const c = document.createElement('span'); c.style.color = color; c.textContent = String(items.length);
          head.append(t, c);
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = desc;
          const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
          for (const it of items) wrap.appendChild(mkPill(it.label, it.onClick, it.title));
          box.append(head, d, wrap); grid.appendChild(box);
        };

        if (appMapBeanOrigin !== 'auto') {
          addLayer('Entry Points', 'var(--blue)', 'REST routes & async listeners (click to trace or run).', [
            ...vizState.endpoints.slice(0, 10).map((ep, idx) => ({
              label: ep.method + ' ' + ep.path,
              title: 'Trace lifecycle (Shift+Click to run in Quick HTTP Drawer)',
              onClick: (ev) => {
                if (ev.shiftKey) vscode.postMessage({ type: 'openEndpointInDrawer', endpointId: ep.id });
                else { selectedEndpointIdx = idx; activeStep = 0; subView.arch = 'request'; renderArchWorkspace(); }
              },
            })),
            ...(vizState.asyncTriggers || []).slice(0, 5).map((tr) => ({
              label: tr.label,
              onClick: () => vscode.postMessage({ type: 'jump', uri: tr.uri, line: tr.line }),
            })),
          ]);
          addLayer('Controllers (User)', 'var(--blue)', 'HTTP JSON/param handlers.', vizState.layers.controllers.map((c) => ({
            label: c.name + ' (' + c.endpointCount + ')',
            onClick: () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line, col: c.col }),
          })));
          addLayer('Services (User)', 'var(--green)', 'Singleton business logic.', vizState.layers.services.map((sv) => ({
            label: sv.name,
            onClick: () => vscode.postMessage({ type: 'jump', uri: sv.uri, line: sv.line, col: sv.col }),
          })));
          addLayer('Infra & Sidecars (User)', 'var(--orange)', '@Configuration, @Bean & Docker.', [
            ...vizState.layers.infra.map((b) => ({
              label: '@' + b.stereotype + ' ' + b.name,
              onClick: () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line, col: b.col }),
            })),
            ...s.dockerServices.map((ds) => ({
              label: 'Docker: ' + ds.name + (ds.ports.length ? ' :' + ds.ports[0] : ''),
              title: 'Open Live Logs Dock',
              onClick: () => openLogsDock(),
            })),
          ]);
        }

        if (appMapBeanOrigin !== 'user' && vizState.autoBeans && vizState.autoBeans.length) {
          addLayer(
            'Auto-Created (Spring Boot)',
            'var(--slate)',
            (s.hasLiveBeans ? 'Live runtime beans from /actuator/beans (click to open class).' : 'Inferred from your Spring Boot starters (click to open class).'),
            vizState.autoBeans.slice(0, appMapBeanOrigin === 'auto' ? 60 : 18).map((ab) => ({
              label: ab.typeName + (ab.consumers && ab.consumers.length ? ' (in:' + ab.consumers.length + ')' : ''),
              title: ab.fqn + ' • ' + ab.autoConfigClass + ' — ' + ab.description,
              onClick: () => vscode.postMessage({ type: 'openBeanClass', fqn: ab.fqn, typeName: ab.typeName }),
            }))
          );
        }
        body.appendChild(grid);
      } else {
        if (!vizState.endpoints.length) { body.textContent = 'No REST endpoints detected yet.'; return; }
        const ep = vizState.endpoints[Math.min(selectedEndpointIdx, vizState.endpoints.length - 1)];
        const controls = document.createElement('div'); controls.className = 'row';
        const sel = document.createElement('select'); sel.style.flex = '1'; sel.setAttribute('aria-label', 'Select endpoint to trace');
        vizState.endpoints.forEach((e, idx) => {
          const o = document.createElement('option');
          o.value = String(idx);
          o.textContent = e.method + ' ' + e.path + ' — ' + e.controllerClass + '.' + e.methodName + '()';
          if (idx === selectedEndpointIdx) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener('change', () => { selectedEndpointIdx = Number(sel.value); activeStep = 0; renderArchWorkspace(); });

        const playBtn = document.createElement('button'); playBtn.type = 'button'; playBtn.className = 'primary';
        playBtn.textContent = playTimer ? 'Pause' : '▶ Animate';
        playBtn.addEventListener('click', () => {
          if (playTimer) { clearInterval(playTimer); playTimer = null; renderArchWorkspace(); return; }
          activeStep = 0; renderArchWorkspace();
          playTimer = setInterval(() => {
            activeStep = (activeStep + 1) % 6;
            renderArchWorkspace();
            if (activeStep === 5) { clearInterval(playTimer); playTimer = null; renderArchWorkspace(); }
          }, 1200);
        });

        // Phase 2: Try Live opens Quick HTTP Slide-Over Drawer right over the Request Lifecycle!
        const liveBtn = document.createElement('button'); liveBtn.type = 'button'; liveBtn.textContent = '▶ Try Live (Drawer)';
        liveBtn.addEventListener('click', () => vscode.postMessage({ type: 'openEndpointInDrawer', endpointId: ep.id }));
        const burstBtn = document.createElement('button'); burstBtn.type = 'button'; burstBtn.textContent = '⚡ Burst Test';
        burstBtn.addEventListener('click', () => vscode.postMessage({ type: 'openEndpointInDrawer', endpointId: ep.id, mode: 'burst' }));
        controls.append(sel, playBtn, liveBtn, burstBtn);
        body.appendChild(controls);

        const wp = vizState.webPipeline || { isWebFlux: false, middlewares: [], exceptionHandlers: [], webSockets: [] };
        const isReactiveEp = Boolean(ep.isReactive || wp.isWebFlux);
        const paramDesc = ep.params.length ? ep.params.map((p) => '@' + p.kind + ' ' + p.javaType + ' ' + p.name).join(', ') : 'No request parameters required.';
        const mwItems = wp.middlewares || [];
        const stages = isReactiveEp
          ? [
              { title: 'HTTP Request', desc: 'Client sends reactive request to Spring WebFlux.', code: ep.method + ' ' + ep.fullUrl + (ep.sampleBody ? '\\n\\n' + ep.sampleBody : '') },
              { title: 'Reactor Netty EventLoop', desc: 'Non-blocking Netty event-loop thread accepts connection (never block with .block()/JDBC here).' },
              { title: 'WebFilter & SecurityWebFilterChain' + (mwItems.length ? ' (' + mwItems.length + ')' : ''), desc: mwItems.length ? 'Ordered middleware pipeline before handler:' : 'Default Spring WebFlux WebFilter chain.', middlewares: mwItems },
              { title: 'DispatcherHandler & Argument Binding', desc: 'Routes to ' + ep.controllerClass + '.' + ep.methodName + '(). ' + paramDesc },
              { title: 'Reactor Mono / Flux Pipeline & Beans', desc: 'Executes reactive publishers across wired beans:', chain: ep.chain },
              { title: 'Reactive Codec / Jackson & Response', desc: 'Non-blocking HTTP message writer streams JSON / SSE back to client.' },
            ]
          : [
              { title: 'HTTP Request', desc: 'Client sends request to Spring Boot.', code: ep.method + ' ' + ep.fullUrl + (ep.sampleBody ? '\\n\\n' + ep.sampleBody : '') },
              { title: 'Tomcat + DispatcherServlet', desc: 'Dispatches on ' + (s.virtualThreads ? 'Virtual Thread' : 'Tomcat Platform Thread') + ' → ' + ep.controllerClass + '.' + ep.methodName + '().' },
              ...(mwItems.length ? [{ title: 'Servlet Filters & HandlerInterceptors (' + mwItems.length + ')', desc: 'Ordered middleware pipeline executing before controller:', middlewares: mwItems }] : []),
              { title: 'Argument Binding & Jackson', desc: paramDesc },
              { title: 'Spring AOP Proxy', desc: 'Applies @Transactional, @Async, @CircuitBreaker, @Retry, and @PreAuthorize around bean calls.' },
              { title: 'Injected Bean Chain', desc: 'Executes through wired singleton beans:', chain: ep.chain },
              { title: 'JSON Serialization & Response', desc: 'Jackson serializes return value and Micrometer records request metrics.' },
            ];
        stages.forEach((st, idx) => {
          const card = document.createElement('div');
          card.className = 'stage-card' + (idx === activeStep ? ' active' : '');
          card.addEventListener('click', () => { activeStep = idx; renderArchWorkspace(); });
          const head = document.createElement('div'); head.style.fontWeight = '700';
          const num = document.createElement('span'); num.className = 'step-num'; num.textContent = String(idx + 1);
          head.append(num, document.createTextNode(st.title));
          const d = document.createElement('div'); d.className = 'muted'; d.style.marginTop = '4px'; d.textContent = st.desc;
          card.append(head, d);
          if (st.code) { const pre = document.createElement('pre'); pre.textContent = st.code; card.appendChild(pre); }
          if (st.middlewares && st.middlewares.length) {
            const mwWrap = document.createElement('div'); mwWrap.className = 'pill-wrap'; mwWrap.style.marginTop = '8px';
            st.middlewares.forEach((mw, mIdx) => {
              if (mIdx > 0) mwWrap.appendChild(document.createTextNode('→'));
              const ord = mw.orderExpr ? ' @Order(' + mw.orderExpr + ')' : '';
              mwWrap.appendChild(mkPill(mw.className + ' [' + mw.kind + ']' + ord, (ev) => { ev.stopPropagation(); vscode.postMessage({ type: 'jump', uri: mw.uri, line: mw.line }); }));
            });
            card.appendChild(mwWrap);
          }
          if (st.chain && st.chain.length) {
            const w = document.createElement('div'); w.className = 'pill-wrap'; w.style.marginTop = '8px';
            st.chain.forEach((n, i) => {
              if (i > 0) w.appendChild(document.createTextNode('→'));
              w.appendChild(mkPill(n.typeName, (ev) => { ev.stopPropagation(); vscode.postMessage({ type: 'jump', uri: n.uri, line: n.line, col: n.col }); }));
            });
            card.appendChild(w);
          }
          body.appendChild(card);
        });

        // Show matching Global @ExceptionHandler exits below the chain
        const exHandlers = wp.exceptionHandlers || [];
        if (exHandlers.length > 0) {
          const exCard = document.createElement('div'); exCard.className = 'card';
          const exh = document.createElement('h2'); exh.textContent = 'Global @ExceptionHandler Error Exits (' + exHandlers.length + ')';
          const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
          for (const eh of exHandlers) {
            const statusStr = eh.httpStatus ? ' → HTTP ' + eh.httpStatus : eh.returnsProblemDetail ? ' → ProblemDetail' : '';
            wrap.appendChild(mkPill(
              eh.handledExceptions.join(', ') + ' ⇒ ' + eh.adviceClass + '.' + eh.methodName + '()' + statusStr,
              () => vscode.postMessage({ type: 'jump', uri: eh.uri, line: eh.line })
            ));
          }
          exCard.append(exh, wrap);
          body.appendChild(exCard);
        }
      }
    }
  `;
}
