export function buildHttpAndLogsScript(): string {
  return `
    // ==================== WORKSPACE 4: HTTP / BURST / SSE / HISTORY ====================
    const methodEl = document.getElementById('http-method');
    const urlEl = document.getElementById('http-url');
    const headersEl = document.getElementById('http-headers');
    const bodyEl = document.getElementById('http-body');
    const endpointLabelEl = document.getElementById('http-endpoint-label');
    const envSelectEl = document.getElementById('http-env-select');
    const envVarsEl = document.getElementById('http-env-vars');
    const singleStatusEl = document.getElementById('http-single-status');
    const respBodyEl = document.getElementById('http-response-body');
    const respHeadersEl = document.getElementById('http-response-headers');
    const baselineNoteEl = document.getElementById('http-baseline-note');
    const burstStatusEl = document.getElementById('http-burst-status');
    const burstMetricsEl = document.getElementById('http-burst-metrics');
    const burstTimelineWrap = document.getElementById('http-burst-timeline');
    const burstTableWrap = document.getElementById('http-burst-table');
    const sseStatusEl = document.getElementById('http-sse-status');
    const sseLogEl = document.getElementById('http-sse-log');
    const sseFilterEl = document.getElementById('http-sse-filter');
    const historyWrap = document.getElementById('http-history-wrap');

    let envStore = initialHttp.envStore;
    let historyList = initialHttp.history || [];
    let latestResponseBody = '';
    let baselineResponseBody = '';
    let sseEvents = [];
    let latestBurstSummary = null;

    const httpSubPanels = [
      { key: 'single', el: document.getElementById('http-sub-single') },
      { key: 'burst', el: document.getElementById('http-sub-burst') },
      { key: 'sse', el: document.getElementById('http-sub-sse') },
      { key: 'history', el: document.getElementById('http-sub-history') },
    ];

    function renderHttpSubView() {
      renderSubBar('http-sub-bar', 'http', [
        { key: 'single', label: 'Request & Diff' },
        { key: 'burst', label: 'Burst + Thread Diff' },
        { key: 'sse', label: 'SSE Stream' },
        { key: 'history', label: 'History & Envs (' + historyList.length + ')' },
      ]);
      for (const p of httpSubPanels) {
        p.el.hidden = subView.http !== p.key;
      }
    }

    function renderEnvControls() {
      envSelectEl.textContent = '';
      for (const name of Object.keys(envStore.envs)) {
        const opt = document.createElement('option');
        opt.value = name; opt.textContent = name;
        if (name === envStore.active) opt.selected = true;
        envSelectEl.appendChild(opt);
      }
      envVarsEl.value = JSON.stringify(envStore.envs[envStore.active] || {}, null, 2);
    }

    envSelectEl.addEventListener('change', () => {
      envStore.active = envSelectEl.value;
      envVarsEl.value = JSON.stringify(envStore.envs[envStore.active] || {}, null, 2);
      vscode.postMessage({ type: 'saveEnvStore', envStore });
    });

    document.getElementById('http-save-env-btn').addEventListener('click', () => {
      try {
        envStore.envs[envStore.active] = JSON.parse(envVarsEl.value);
        vscode.postMessage({ type: 'saveEnvStore', envStore });
        singleStatusEl.textContent = 'Saved environment variables for "' + envStore.active + '".';
      } catch {
        singleStatusEl.textContent = 'Invalid JSON in environment variables.';
      }
    });

    function parseHeadersText(text) {
      return text.split(/\\r?\\n/).map((line) => {
        const idx = line.indexOf(':');
        if (idx <= 0) return null;
        return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
      }).filter(Boolean);
    }

    function applyHttpPayload(p) {
      if (!p) return;
      methodEl.value = p.method || 'GET';
      urlEl.value = p.url || '';
      headersEl.value = (p.headers || []).map((h) => h.key + ': ' + h.value).join('\\n');
      bodyEl.value = p.body || '';
      endpointLabelEl.textContent = p.endpointLabel || '';
      if (p.history) { historyList = p.history; renderHistory(); }
      if (p.envStore) { envStore = p.envStore; renderEnvControls(); }
      if (p.mode) { subView.http = p.mode; renderHttpSubView(); }
    }

    function renderHistory() {
      historyWrap.textContent = '';
      if (!historyList.length) {
        const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'No executed requests yet.';
        historyWrap.appendChild(p); return;
      }
      historyWrap.appendChild(mkResponsiveTable('HTTP request history', ['Pin', 'Method', 'URL', 'Status', 'Time', 'Actions'], (tbody, headers) => {
        historyList.forEach((item, idx) => {
          const tr = document.createElement('tr');
          if (idx >= 12) tr.className = 'defer-row';
          const pinTd = document.createElement('td'); pinTd.dataset.label = headers[0];
          const pinBtn = document.createElement('button'); pinBtn.type = 'button'; pinBtn.textContent = item.pinned ? '★' : '☆';
          pinBtn.setAttribute('aria-label', (item.pinned ? 'Unpin ' : 'Pin ') + item.method + ' ' + item.url);
          pinBtn.setAttribute('aria-pressed', String(Boolean(item.pinned)));
          pinBtn.addEventListener('click', () => vscode.postMessage({ type: 'togglePinHistory', id: item.id }));
          pinTd.appendChild(pinBtn);
          const mTd = document.createElement('td'); mTd.dataset.label = headers[1]; mTd.textContent = item.method;
          const uTd = document.createElement('td'); uTd.dataset.label = headers[2]; uTd.className = 'mono'; uTd.textContent = item.url;
          const sTd = document.createElement('td'); sTd.dataset.label = headers[3]; sTd.textContent = item.status ? String(item.status) : 'ERR';
          const tTd = document.createElement('td'); tTd.dataset.label = headers[4]; tTd.textContent = item.durationMs + ' ms (' + item.timestamp + ')';
          const actTd = document.createElement('td'); actTd.dataset.label = headers[5];
          const loadBtn = document.createElement('button'); loadBtn.type = 'button'; loadBtn.textContent = 'Load';
          loadBtn.addEventListener('click', () => applyHttpPayload({ mode: 'single', method: item.method, url: item.url, headers: item.headers, body: item.body, endpointLabel: item.label }));
          const delBtn = document.createElement('button'); delBtn.type = 'button'; delBtn.textContent = '×';
          delBtn.setAttribute('aria-label', 'Delete history item ' + item.method + ' ' + item.url);
          delBtn.addEventListener('click', () => vscode.postMessage({ type: 'deleteHistory', id: item.id }));
          actTd.append(loadBtn, document.createTextNode(' '), delBtn);
          tr.append(pinTd, mTd, uTd, sTd, tTd, actTd); tbody.appendChild(tr);
        });
      }));
    }

    function renderSseLog() {
      const q = (sseFilterEl.value || '').toLowerCase();
      sseLogEl.textContent = '';
      const filtered = sseEvents.filter((ev) => !q || ev.data.toLowerCase().includes(q) || ev.eventName.toLowerCase().includes(q));
      for (const ev of filtered.slice(-150)) {
        const div = document.createElement('div'); div.className = 'sse-item';
        const meta = document.createElement('div'); meta.className = 'sse-meta'; meta.textContent = '[' + ev.time + '] event: ' + ev.eventName;
        const body = document.createElement('div'); body.textContent = ev.data;
        div.append(meta, body); sseLogEl.appendChild(div);
      }
      sseLogEl.scrollTop = sseLogEl.scrollHeight;
    }

    function makeStatusBadge(text, cls) {
      const span = document.createElement('span'); span.className = 'badge ' + cls; span.textContent = text; return span;
    }

    function makeMetricCard(label, value) {
      const card = document.createElement('div'); card.className = 'metric-card';
      const k = document.createElement('div'); k.className = 'k'; k.textContent = label;
      const v = document.createElement('div'); v.className = 'v'; v.textContent = value;
      card.append(k, v); return card;
    }

    document.getElementById('http-request-form').addEventListener('submit', (e) => {
      e.preventDefault();
      subView.http = 'single'; renderHttpSubView();
      singleStatusEl.textContent = 'Sending ' + methodEl.value + ' ' + urlEl.value + '...';
      vscode.postMessage({
        type: 'runSingle',
        target: 'full',
        method: methodEl.value,
        url: urlEl.value,
        headers: parseHeadersText(headersEl.value),
        body: bodyEl.value,
        label: endpointLabelEl.textContent,
      });
    });

    document.getElementById('http-curl-btn').addEventListener('click', () => {
      vscode.postMessage({ type: 'copyCurl', method: methodEl.value, url: urlEl.value, headers: parseHeadersText(headersEl.value), body: bodyEl.value });
      announceStatus('Copied cURL command');
    });
    document.getElementById('http-export-btn').addEventListener('click', () => {
      vscode.postMessage({ type: 'exportHttp', method: methodEl.value, url: urlEl.value, headers: parseHeadersText(headersEl.value), body: bodyEl.value });
    });
    document.getElementById('http-pin-baseline-btn').addEventListener('click', () => {
      baselineResponseBody = latestResponseBody;
      baselineNoteEl.textContent = baselineResponseBody ? 'Baseline pinned (' + baselineResponseBody.length + ' chars)' : 'Run a request first';
    });
    document.getElementById('http-compare-diff-btn').addEventListener('click', () => {
      if (!baselineResponseBody) { baselineNoteEl.textContent = 'Pin a baseline response first.'; return; }
      vscode.postMessage({ type: 'diffResponses', baseline: baselineResponseBody, current: latestResponseBody, label: endpointLabelEl.textContent });
    });

    function buildBurstAiSummaryText() {
      if (!latestBurstSummary) return '';
      const s = latestBurstSummary;
      const lines = [
        '# Spring Burst Load + Thread Diff',
        'Target: ' + s.method + ' ' + s.url + ' (' + s.total + ' reqs, concurrency=' + s.concurrency + ')',
        'Result: ' + s.okCount + '/' + s.total + ' OK, wall=' + s.wallMs + 'ms, throughput=' + s.rps + ' req/s, statuses=' + JSON.stringify(s.statusCounts),
        'Latency: min=' + s.minMs + 'ms, avg=' + s.avgMs + 'ms, p50=' + s.p50Ms + 'ms, p95=' + s.p95Ms + 'ms, p99=' + s.p99Ms + 'ms, max=' + s.maxMs + 'ms',
      ];
      if (s.threadSnapshots && s.threadSnapshots.length) {
        lines.push('Thread & Pool Snapshots (Before -> Mid-Burst -> After):');
        for (const t of s.threadSnapshots) {
          const mStr = Object.entries(t.metrics || {}).map(([k, v]) => k + '=' + v).join(', ');
          lines.push('- [' + t.phase + ' @' + t.elapsedMs + 'ms] threads=' + t.totalThreads + ' (RUN=' + t.runnable + ', WAIT=' + t.waiting + ', TIMED=' + t.timedWaiting + ', BLK=' + t.blocked + ')' + (mStr ? ' | ' + mStr : ''));
          for (const c of t.contention || []) lines.push('  * BLOCKED: ' + c.blockedThread + ' -> ' + c.lockName + ' held by ' + c.ownerThread + (c.appFrame ? ' @ ' + c.appFrame : ''));
        }
      }
      if (s.timeline && s.timeline.length) {
        lines.push('Resilience4j Timeline:');
        for (const e of s.timeline) lines.push('- [' + e.phase + ' @' + e.elapsedMs + 'ms] ' + Object.entries(e.snapshot).map(([k, v]) => k + '=' + v).join(' | '));
      }
      return lines.join('\\n');
    }

    document.getElementById('http-burst-btn').addEventListener('click', () => {
      const totalRequests = Number(document.getElementById('http-burst-total').value) || 25;
      const concurrency = Number(document.getElementById('http-burst-concurrency').value) || 5;
      const delayMs = Number(document.getElementById('http-burst-delay').value) || 0;
      const correlateActuator = document.getElementById('http-burst-correlate').checked;
      const captureThreads = document.getElementById('http-burst-threads').checked;
      burstStatusEl.textContent = 'Running ' + totalRequests + ' requests (concurrency ' + concurrency + ')...';
      burstMetricsEl.textContent = ''; burstTimelineWrap.textContent = ''; burstTableWrap.textContent = '';
      vscode.postMessage({
        type: 'runBurst',
        method: methodEl.value, url: urlEl.value, headers: parseHeadersText(headersEl.value), body: bodyEl.value,
        totalRequests, concurrency, delayMs, correlateActuator, captureThreads,
      });
    });

    document.getElementById('http-sse-start-btn').addEventListener('click', () => {
      vscode.postMessage({ type: 'startSse', url: urlEl.value, headers: parseHeadersText(headersEl.value) });
    });
    document.getElementById('http-sse-stop-btn').addEventListener('click', () => vscode.postMessage({ type: 'stopSse' }));
    document.getElementById('http-sse-clear-btn').addEventListener('click', () => { sseEvents = []; renderSseLog(); });
    sseFilterEl.addEventListener('input', renderSseLog);
    document.getElementById('http-clear-history-btn').addEventListener('click', () => vscode.postMessage({ type: 'clearHistory' }));

    applyHttpPayload(initialHttp);

    // ==================== PHASE 2: QUICK HTTP <dialog> SLIDE-OVER DRAWER ====================
    const httpDrawer = document.getElementById('http-drawer');
    const httpDrawerScroller = document.getElementById('http-drawer-scroller');
    const httpDrawerSheet = document.getElementById('http-drawer-sheet');
    const drawerMethodEl = document.getElementById('drawer-method');
    const drawerUrlEl = document.getElementById('drawer-url');
    const drawerHeadersEl = document.getElementById('drawer-headers');
    const drawerBodyEl = document.getElementById('drawer-body');
    const drawerEndpointChip = document.getElementById('drawer-endpoint-chip');
    const drawerStatusEl = document.getElementById('drawer-status');
    const drawerRespEl = document.getElementById('drawer-resp-body');

    let httpDrawerHasOpened = false;
    let httpDrawerClosing = false;
    let httpDrawerPreferredMode = 'single';
    let drawerCloseFallbackTimer = null;
    let drawerPointerDownOutside = false;

    // Scroll-driven backdrop fallback when animation-timeline is unsupported
    if (!CSS.supports('animation-timeline: scroll()')) {
      httpDrawerScroller.addEventListener('scroll', () => {
        const w = Math.max(1, httpDrawerSheet.offsetWidth);
        const ratio = Math.max(0, Math.min(1, httpDrawerScroller.scrollLeft / w));
        httpDrawer.style.setProperty('--drawer-backdrop', String(ratio));
      }, { passive: true });
    }

    function finishHttpDrawerClose() {
      if (drawerCloseFallbackTimer) { clearTimeout(drawerCloseFallbackTimer); drawerCloseFallbackTimer = null; }
      httpDrawerHasOpened = false;
      httpDrawerClosing = false;
      if (httpDrawer.open) httpDrawer.close();
    }

    const drawerVisibleThreshold = 1 / Math.max(320, window.innerWidth);
    const httpDrawerObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!httpDrawer.open) return;
        if (entry.intersectionRatio >= 0.96 && !httpDrawerClosing) {
          httpDrawerHasOpened = true;
        } else if ((httpDrawerHasOpened || httpDrawerClosing) && entry.intersectionRatio < drawerVisibleThreshold) {
          finishHttpDrawerClose();
        }
      },
      { root: httpDrawer, threshold: [drawerVisibleThreshold, 0.96] }
    );
    httpDrawerObserver.observe(httpDrawerSheet);

    async function openHttpDrawer(payload, mode) {
      if (typeof hideHoverCard === 'function') hideHoverCard();
      if (drawerCloseFallbackTimer) { clearTimeout(drawerCloseFallbackTimer); drawerCloseFallbackTimer = null; }
      httpDrawerClosing = false;
      httpDrawerPreferredMode = mode || (payload && payload.mode) || 'single';
      if (payload) {
        drawerMethodEl.value = payload.method || 'GET';
        drawerUrlEl.value = payload.url || '';
        drawerHeadersEl.value = (payload.headers || []).map((h) => h.key + ': ' + h.value).join('\\n');
        drawerBodyEl.value = payload.body || '';
        drawerEndpointChip.textContent = payload.endpointLabel || 'Quick Request';
        drawerStatusEl.textContent = 'Ready — press Send or promote to Full HTTP Tab for Burst / Diff.';
        drawerRespEl.textContent = '(no response yet)';
      } else if (!drawerUrlEl.value) {
        drawerMethodEl.value = methodEl.value || 'GET';
        drawerUrlEl.value = urlEl.value || '';
        drawerHeadersEl.value = headersEl.value || '';
        drawerBodyEl.value = bodyEl.value || '';
        drawerEndpointChip.textContent = endpointLabelEl.textContent || 'Quick Request';
      }

      if (!httpDrawer.open) {
        httpDrawerHasOpened = false;
        httpDrawer.showModal();
        httpDrawerScroller.scrollTo({ left: 0, behavior: 'instant' });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      }
      if (!httpDrawerClosing && httpDrawer.open) {
        httpDrawerScroller.scrollTo({ left: httpDrawerSheet.offsetWidth, behavior: 'auto' });
      }
    }

    function closeHttpDrawer(instant = false) {
      if (!httpDrawer.open) return;
      if (instant || prefersReducedMotion() || httpDrawerScroller.scrollLeft <= 2) {
        finishHttpDrawerClose();
        return;
      }
      httpDrawerClosing = true;
      httpDrawerScroller.scrollTo({ left: 0, behavior: 'auto' });
      // Safety timeout in case scroll settles without triggering threshold on resize
      drawerCloseFallbackTimer = setTimeout(() => {
        if (httpDrawerClosing) finishHttpDrawerClose();
      }, 450);
    }

    document.getElementById('http-drawer-close').addEventListener('click', () => closeHttpDrawer());
    // Require both press and release outside the sheet so dragging a JSON text selection onto the backdrop never dismisses
    httpDrawer.addEventListener('pointerdown', (event) => {
      drawerPointerDownOutside = !httpDrawerSheet.contains(event.target);
    });
    httpDrawer.addEventListener('click', (event) => {
      if (drawerPointerDownOutside && !httpDrawerSheet.contains(event.target)) closeHttpDrawer();
      drawerPointerDownOutside = false;
    });
    httpDrawer.addEventListener('cancel', (event) => {
      if (event.cancelable) { event.preventDefault(); closeHttpDrawer(); }
    });

    document.getElementById('drawer-http-form').addEventListener('submit', (e) => {
      e.preventDefault();
      drawerStatusEl.textContent = 'Sending ' + drawerMethodEl.value + ' ' + drawerUrlEl.value + '...';
      vscode.postMessage({
        type: 'runSingle',
        target: 'drawer',
        method: drawerMethodEl.value,
        url: drawerUrlEl.value,
        headers: parseHeadersText(drawerHeadersEl.value),
        body: drawerBodyEl.value,
        label: drawerEndpointChip.textContent,
      });
    });

    document.getElementById('drawer-curl-btn').addEventListener('click', () => {
      vscode.postMessage({
        type: 'copyCurl',
        method: drawerMethodEl.value,
        url: drawerUrlEl.value,
        headers: parseHeadersText(drawerHeadersEl.value),
        body: drawerBodyEl.value,
      });
      announceStatus('Copied cURL command');
    });

    function promoteDrawerToFullTab(targetMode) {
      applyHttpPayload({
        mode: targetMode || httpDrawerPreferredMode || 'single',
        method: drawerMethodEl.value,
        url: drawerUrlEl.value,
        headers: parseHeadersText(drawerHeadersEl.value),
        body: drawerBodyEl.value,
        endpointLabel: drawerEndpointChip.textContent,
      });
      closeHttpDrawer(true);
      selectSection('http');
    }

    document.getElementById('drawer-promote-btn').addEventListener('click', () => promoteDrawerToFullTab('single'));
    document.getElementById('drawer-burst-btn').addEventListener('click', () => promoteDrawerToFullTab('burst'));

    // ==================== WORKSPACE 5: LOGS + PHASE 2 DOCKABLE LOGS DRAWER (moveBefore) ====================
    const logsLiveModule = document.getElementById('logs-live-module');
    const logsTabHost = document.getElementById('logs-tab-host');
    const logsDock = document.getElementById('logs-dock');
    const logsDockHost = document.getElementById('logs-dock-host');
    const logsDockToggleBtn = document.getElementById('btn-toggle-logs-dock');

    const logListEl = document.getElementById('log-list');
    const logSearchEl = document.getElementById('log-search');
    const logStatusTextEl = document.getElementById('log-status-text');
    const logActiveFilterPillEl = document.getElementById('log-active-filter-pill');
    const logStormBarEl = document.getElementById('log-storm-bar');
    const logDockerSelectEl = document.getElementById('log-docker-select');

    let allLogEntries = [];
    let latestLogSession = null;
    let logMeta = { lokiBase: 'http://localhost:3100', appName: '', composeServices: [] };
    const enabledLogLevels = new Set(['ERROR', 'WARN', 'INFO', 'DEBUG', 'TRACE', 'OTHER']);
    let logOnlyApp = false;
    let logOnlyExc = false;
    let logAutoScroll = true;
    let logTagFilter = '';
    let logsDocked = false;

    // Atomic DOM reparenting preserving scroll offset, focus & live state (Modern Web Guidance)
    function moveNodePreservingState(targetHost, node) {
      if (!targetHost || !node || node.parentElement === targetHost) return;
      if ('moveBefore' in Element.prototype) {
        targetHost.moveBefore(node, null);
      } else {
        targetHost.insertBefore(node, null);
      }
    }

    function openLogsDock() {
      if (activeSection === 'logs') return;
      moveNodePreservingState(logsDockHost, logsLiveModule);
      try {
        if (!logsDock.matches(':popover-open')) logsDock.showPopover();
      } catch {
        logsDock.setAttribute('open', '');
      }
      logsDocked = true;
      if (wbShellEl) wbShellEl.classList.add('has-logs-dock');
      logsDockToggleBtn.setAttribute('aria-pressed', 'true');
      announceStatus('Live Logs docked at bottom');
    }

    function closeLogsDock(moveBackToTab = true) {
      try {
        if (logsDock.matches(':popover-open')) logsDock.hidePopover();
      } catch {
        logsDock.removeAttribute('open');
      }
      logsDocked = false;
      if (wbShellEl) wbShellEl.classList.remove('has-logs-dock');
      logsDockToggleBtn.setAttribute('aria-pressed', 'false');
      if (moveBackToTab) {
        moveNodePreservingState(logsTabHost, logsLiveModule);
      }
    }

    logsDockToggleBtn.addEventListener('click', () => {
      if (activeSection === 'logs') {
        selectSection('arch');
        openLogsDock();
        return;
      }
      if (logsDocked) {
        closeLogsDock(true);
        announceStatus('Docked Live Logs closed');
      } else {
        openLogsDock();
      }
    });

    document.getElementById('logs-dock-close').addEventListener('click', () => {
      closeLogsDock(true);
      announceStatus('Docked Live Logs closed');
    });

    document.getElementById('logs-dock-expand').addEventListener('click', () => {
      closeLogsDock(true);
      selectSection('logs');
      announceStatus('Live Logs expanded to full tab');
    });

    ['ERROR', 'WARN', 'INFO', 'DEBUG', 'OTHER'].forEach((lvl) => {
      const btn = document.getElementById('log-lvl-' + lvl);
      btn.addEventListener('click', () => {
        if (enabledLogLevels.has(lvl)) {
          enabledLogLevels.delete(lvl);
          if (lvl === 'DEBUG') enabledLogLevels.delete('TRACE');
        } else {
          enabledLogLevels.add(lvl);
          if (lvl === 'DEBUG') enabledLogLevels.add('TRACE');
        }
        btn.setAttribute('aria-pressed', String(enabledLogLevels.has(lvl)));
        renderAllLogs();
      });
    });

    const logOnlyAppBtn = document.getElementById('log-only-app');
    logOnlyAppBtn.addEventListener('click', () => { logOnlyApp = !logOnlyApp; logOnlyAppBtn.setAttribute('aria-pressed', String(logOnlyApp)); renderAllLogs(); });

    const logOnlyExcBtn = document.getElementById('log-only-exc');
    logOnlyExcBtn.addEventListener('click', () => { logOnlyExc = !logOnlyExc; logOnlyExcBtn.setAttribute('aria-pressed', String(logOnlyExc)); renderAllLogs(); });

    const logAutoScrollBtn = document.getElementById('log-autoscroll');
    logAutoScrollBtn.addEventListener('click', () => { logAutoScroll = !logAutoScroll; logAutoScrollBtn.setAttribute('aria-pressed', String(logAutoScroll)); });

    logSearchEl.addEventListener('input', renderAllLogs);

    function setLogTagFilter(val) {
      logTagFilter = logTagFilter === val ? '' : val;
      logActiveFilterPillEl.textContent = '';
      if (logTagFilter) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'tag';
        b.textContent = 'Filtered: ' + logTagFilter + ' ×';
        b.addEventListener('click', () => setLogTagFilter(''));
        logActiveFilterPillEl.appendChild(b);
      }
      renderAllLogs();
    }

    function matchesLogEntry(e) {
      if (!enabledLogLevels.has(e.level)) return false;
      if (logOnlyApp && !e.isAppLogger) return false;
      if (logOnlyExc && e.stackLines.length === 0 && !e.rootCause) return false;
      if (logTagFilter) {
        const mdcVals = Object.values(e.mdc || {});
        if (e.loggerSimple !== logTagFilter && e.logger !== logTagFilter && !mdcVals.includes(logTagFilter) && e.thread !== logTagFilter) return false;
      }
      const q = (logSearchEl.value || '').trim();
      if (!q) return true;
      const haystack = e.logger + ' ' + e.message + ' ' + (e.rootCause || '') + ' ' + Object.values(e.mdc || {}).join(' ');
      if (q.startsWith('/') && q.endsWith('/') && q.length > 2) {
        try { return new RegExp(q.slice(1, -1), 'i').test(haystack); } catch {}
      }
      return haystack.toLowerCase().includes(q.toLowerCase());
    }

    function updateLogCountsAndStorms() {
      const counts = { ERROR: 0, WARN: 0, INFO: 0, DEBUG: 0, OTHER: 0 };
      const errGroups = new Map();
      for (const e of allLogEntries) {
        if (e.level === 'TRACE') counts.DEBUG++;
        else counts[e.level] = (counts[e.level] || 0) + 1;
        if (e.level === 'ERROR' || e.level === 'WARN') {
          const key = e.rootCause ? e.rootCause.slice(0, 65) : (e.loggerSimple || e.level) + ': ' + e.message.slice(0, 50);
          errGroups.set(key, (errGroups.get(key) || 0) + 1);
        }
      }
      ['ERROR', 'WARN', 'INFO', 'DEBUG', 'OTHER'].forEach((lvl) => {
        const btn = document.getElementById('log-lvl-' + lvl);
        btn.textContent = (lvl === 'OTHER' ? 'RAW' : lvl) + ' (' + counts[lvl] + ')';
      });
      const topStorms = [...errGroups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
      logStormBarEl.textContent = '';
      if (topStorms.length > 0) {
        logStormBarEl.hidden = false;
        const lbl = document.createElement('span'); lbl.className = 'muted'; lbl.textContent = 'Top Warnings/Errors:';
        logStormBarEl.appendChild(lbl);
        for (const [pattern, cnt] of topStorms) {
          const b = document.createElement('button'); b.type = 'button'; b.className = 'tag';
          b.textContent = pattern + ' ×' + cnt;
          b.addEventListener('click', () => { logSearchEl.value = pattern.split(':')[0]; renderAllLogs(); });
          logStormBarEl.appendChild(b);
        }
      } else {
        logStormBarEl.hidden = true;
      }
    }

    function buildLogRow(e) {
      const row = document.createElement('div'); row.className = 'log-row lvl-' + e.level;
      const head = document.createElement('div'); head.className = 'log-head';
      if (e.timestamp) { const ts = document.createElement('span'); ts.className = 'ts'; ts.textContent = e.timestamp; head.appendChild(ts); }
      const lvl = document.createElement('span'); lvl.className = 'lvl ' + e.level; lvl.textContent = e.level; head.appendChild(lvl);
      for (const [k, v] of Object.entries(e.mdc || {})) {
        const tag = document.createElement('button'); tag.type = 'button'; tag.className = 'tag';
        tag.textContent = k === 'tag' ? '[' + v + ']' : k + '=' + v;
        tag.title = 'Click to filter by ' + v;
        tag.addEventListener('click', () => setLogTagFilter(v));
        head.appendChild(tag);
      }
      if (e.loggerSimple) {
        const lbtn = document.createElement('button'); lbtn.type = 'button'; lbtn.className = 'logger-link';
        lbtn.textContent = e.loggerSimple; lbtn.title = 'Jump to ' + e.logger + ' (Shift+Click to filter)';
        lbtn.addEventListener('click', (ev) => {
          if (ev.shiftKey) setLogTagFilter(e.loggerSimple);
          else vscode.postMessage({ type: 'jumpToFrame', className: e.logger, line: 1 });
        });
        head.appendChild(lbtn);
      }
      const msg = document.createElement('span'); msg.className = 'msg'; msg.textContent = e.message; head.appendChild(msg);
      if (e.stackLines && e.stackLines.length > 0) {
        const detBtn = document.createElement('button'); detBtn.type = 'button'; detBtn.className = 'stack-detective-btn';
        detBtn.textContent = '🕵️ Detective';
        detBtn.title = 'Open interactive Stack Trace Detective with root-cause diagnosis & connector call journey';
        detBtn.addEventListener('click', () => {
          const rawStack = e.stackLines.join('\\n');
          if (logsDocked) closeLogsDock(true);
          openInStackDetective(rawStack);
        });
        head.appendChild(detBtn);
      }
      if (e.logger && e.isAppLogger) {
        const tune = document.createElement('button'); tune.type = 'button'; tune.className = 'tune-btn';
        tune.textContent = 'DEBUG'; tune.title = 'Set live Actuator log level of ' + e.logger + ' to DEBUG';
        tune.addEventListener('click', () => vscode.postMessage({ type: 'setLoggerLevel', logger: e.logger, level: 'DEBUG' }));
        head.appendChild(tune);
      }
      row.appendChild(head);
      if (e.rootCause) { const rc = document.createElement('div'); rc.className = 'root-cause'; rc.textContent = 'Root Cause: ' + e.rootCause; row.appendChild(rc); }
      if (e.stackLines && e.stackLines.length > 0) {
        const details = document.createElement('details'); details.className = 'stack-details';
        const appFrameCount = (e.stackFrames || []).filter((f) => f.isAppFrame).length;
        const summary = document.createElement('summary');
        summary.textContent = 'Stack trace (' + e.stackLines.length + ' lines' + (appFrameCount > 0 ? ', ' + appFrameCount + ' in your app' : '') + ')';
        details.appendChild(summary);
        for (const f of (e.stackFrames || []).filter((x) => x.isAppFrame)) {
          const fl = document.createElement('div'); fl.className = 'frame-line frame-app'; fl.textContent = '→ ' + f.raw.trim();
          fl.addEventListener('click', () => vscode.postMessage({ type: 'jumpToFrame', fileName: f.fileName, className: f.className, line: f.lineNumber || 1 }));
          details.appendChild(fl);
        }
        for (const rawLine of e.stackLines) { const fl = document.createElement('div'); fl.className = 'frame-line frame-fw'; fl.textContent = rawLine; details.appendChild(fl); }
        row.appendChild(details);
      }
      return row;
    }

    const logsDetectiveHost = document.getElementById('logs-detective-host');
    const logsExcCounterEl = document.getElementById('logs-exc-counter');
    const stLiveExcSelect = document.getElementById('st-live-exc-select');
    const stSampleBtnsEl = document.getElementById('st-sample-btns');
    const stPasteDetails = document.getElementById('st-paste-details');
    const stPasteInput = document.getElementById('st-paste-input');
    const stReportBody = document.getElementById('st-report-body');

    let latestStackAnalysis = null;
    let stackViewFilter = 'smart'; // 'smart' | 'all' | 'app'

    function getLiveStackEntries() {
      return allLogEntries.filter((e) => e.stackLines && e.stackLines.length > 0);
    }

    function refreshLiveExceptionsDropdown() {
      const excEntries = getLiveStackEntries();
      if (logsExcCounterEl) {
        logsExcCounterEl.textContent = excEntries.length > 0 ? excEntries.length + ' stack trace(s) captured' : '';
      }
      if (!stLiveExcSelect) return;
      const prev = stLiveExcSelect.value;
      stLiveExcSelect.textContent = '';
      const ph = document.createElement('option');
      ph.value = '';
      ph.textContent = excEntries.length > 0
        ? 'Pick from Live Logs (' + excEntries.length + ' exception' + (excEntries.length === 1 ? '' : 's') + ')...'
        : 'Live Log Exceptions (none captured yet — try a Demo Case →)';
      stLiveExcSelect.appendChild(ph);
      for (const e of excEntries.slice(-25).reverse()) {
        const opt = document.createElement('option');
        opt.value = String(e.id);
        opt.textContent = '[' + (e.timestamp || 'log') + '] ' + (e.rootCause || e.message || 'Exception').slice(0, 88);
        stLiveExcSelect.appendChild(opt);
      }
      if (prev) stLiveExcSelect.value = prev;
    }

    function renderLogsWorkspace() {
      const excCount = getLiveStackEntries().length;
      renderSubBar('logs-sub-bar', 'logs', [
        { key: 'stream', label: 'Live Log Stream (' + allLogEntries.length + ')' },
        { key: 'detective', label: '🕵️ Stack Detective' + (excCount > 0 ? ' (' + excCount + ')' : '') },
      ]);
      const isDet = subView.logs === 'detective';
      if (logsTabHost) logsTabHost.hidden = isDet;
      if (logsDetectiveHost) logsDetectiveHost.hidden = !isDet;
      refreshLiveExceptionsDropdown();
      if (isDet) {
        renderSampleStackButtons();
        renderStackAnalysisReport();
      } else {
        renderAllLogs();
      }
    }

    function openInStackDetective(rawTrace) {
      subView.logs = 'detective';
      selectSection('logs', false, false);
      if (stPasteInput) stPasteInput.value = rawTrace;
      if (stPasteDetails) stPasteDetails.open = false;
      renderLogsWorkspace();
      vscode.postMessage({ type: 'analyzeStackTrace', raw: rawTrace });
    }

    function renderSampleStackButtons() {
      if (!stSampleBtnsEl || !vizState || !vizState.sampleStackTraces) return;
      if (stSampleBtnsEl.childElementCount > 0) return;
      for (const sample of vizState.sampleStackTraces) {
        const b = document.createElement('button'); b.type = 'button';
        b.textContent = sample.emoji + ' ' + sample.label;
        b.title = sample.summary;
        b.addEventListener('click', () => {
          if (stPasteInput) stPasteInput.value = sample.raw;
          if (stPasteDetails) stPasteDetails.open = false;
          vscode.postMessage({ type: 'analyzeStackTrace', raw: sample.raw });
        });
        stSampleBtnsEl.appendChild(b);
      }
    }

    if (stLiveExcSelect) {
      stLiveExcSelect.addEventListener('change', () => {
        const id = Number(stLiveExcSelect.value);
        if (!id) return;
        const entry = allLogEntries.find((e) => e.id === id);
        if (!entry || !entry.stackLines || !entry.stackLines.length) return;
        const raw = entry.stackLines.join('\\n');
        if (stPasteInput) stPasteInput.value = raw;
        if (stPasteDetails) stPasteDetails.open = false;
        vscode.postMessage({ type: 'analyzeStackTrace', raw });
      });
    }

    const stAnalyzeBtn = document.getElementById('st-analyze-btn');
    if (stAnalyzeBtn) {
      stAnalyzeBtn.addEventListener('click', () => {
        const raw = (stPasteInput && stPasteInput.value || '').trim();
        if (!raw) return;
        if (stPasteDetails) stPasteDetails.open = false;
        vscode.postMessage({ type: 'analyzeStackTrace', raw });
      });
    }

    const stClearBtn = document.getElementById('st-clear-btn');
    if (stClearBtn) {
      stClearBtn.addEventListener('click', () => {
        if (stPasteInput) stPasteInput.value = '';
        if (stPasteDetails) stPasteDetails.open = true;
        latestStackAnalysis = null;
        renderStackAnalysisReport();
      });
    }

    function buildStackDetectiveAiContext() {
      if (!latestStackAnalysis || !latestStackAnalysis.ok) return '';
      const a = latestStackAnalysis;
      const lines = [
        '# Stack Trace Detective (' + (stackViewFilter === 'app' ? 'My App Only' : stackViewFilter === 'all' ? 'All Frames' : 'Smart Fold') + ')',
        'Diagnosis: ' + a.detective.title,
        'Root Cause: ' + (a.rootCause ? a.rootCause.exceptionClass + ': ' + (a.rootCause.message || '(no message)') : '(unknown)'),
      ];
      if (a.causes && a.causes.length > 1) {
        lines.push('Cause Chain: ' + a.causes.map((c) => c.simpleException).join(' -> '));
      }
      if (a.blameFrame) {
        lines.push('First App Frame: ' + a.blameFrame.className + '.' + a.blameFrame.methodName + '(' + (a.blameFrame.fileName || '?') + ':' + (a.blameFrame.lineNumber || '?') + ')');
      }
      if (a.matchedErrorHandlers && a.matchedErrorHandlers.length > 0) {
        const mh = a.matchedErrorHandlers[0];
        lines.push('Global @ExceptionHandler: ' + mh.adviceClass + '.' + mh.methodName + '() (matches ' + mh.matchedException + (mh.httpStatus ? ' -> HTTP ' + mh.httpStatus : '') + ')');
      }
      if (stackViewFilter === 'app') {
        const appFrames = (a.causes || []).flatMap((c) => (c.frames || []).filter((f) => f.isAppFrame || f.isProxy));
        if (appFrames.length) {
          lines.push('App & Proxy Frames (' + appFrames.length + '):', ...appFrames.slice(0, 20).map((f) => '- ' + f.className + '.' + f.methodName + '(' + (f.fileName || '?') + ':' + (f.lineNumber || '?') + ')'));
        }
      } else {
        if (a.involvedLibs && a.involvedLibs.length) {
          lines.push('Involved Connectors/Libs: ' + a.involvedLibs.map((l) => l.name + ' (' + l.frameCount + 'f)').join(', '));
        }
        if (stackViewFilter === 'all') {
          const allFrames = (a.causes || []).flatMap((c) => c.frames || []).slice(0, 40);
          if (allFrames.length) lines.push('Frames:', ...allFrames.map((f) => '- ' + f.className + '.' + f.methodName + '(' + (f.fileName || '?') + ':' + (f.lineNumber || '?') + ')'));
        }
      }
      if (a.usesVirtualThread) lines.push('Execution Thread: Java Virtual Thread');
      return lines.join('\\n');
    }

    function applyStackAnalysis(analysis) {
      latestStackAnalysis = analysis;
      renderStackAnalysisReport();
    }

    function buildSingleFrameRow(f) {
      const row = document.createElement('div');
      const roleCls = f.isAppFrame ? 'role-app' : f.isProxy ? 'role-proxy' : f.isVirtualThread ? 'role-vt' : '';
      row.className = 'st-frame-row ' + roleCls;

      const em = document.createElement('span'); em.textContent = f.emoji || '•';
      const sig = document.createElement('span'); sig.style.fontWeight = f.isAppFrame ? '700' : '500';
      const loc = f.fileName ? f.fileName + (f.lineNumber ? ':' + f.lineNumber : '') : 'generated';
      sig.textContent = f.simpleClass + '.' + f.methodName + '(' + loc + ')';
      row.append(em, sig);

      if (f.isProxy) {
        row.appendChild(mkBadge('CGLIB Proxy', 'var(--blue)'));
      } else if (f.isVirtualThread) {
        row.appendChild(mkBadge('⚡ Virtual Thread', 'var(--orange)'));
      } else if (f.isAppFrame) {
        row.appendChild(mkBadge('Your Code → Jump', 'var(--green)'));
        row.addEventListener('click', () => {
          vscode.postMessage({ type: 'jumpToFrame', fileName: f.fileName, className: f.className, line: f.lineNumber || 1 });
        });
      }

      if (f.catalogId) {
        const libBtn = document.createElement('button'); libBtn.type = 'button'; libBtn.className = 'st-lib-pill';
        libBtn.textContent = f.layerLabel;
        libBtn.title = 'Inspect ' + f.layerLabel + ' in Deps & Connectors Explorer';
        libBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          vscode.postMessage({ type: 'openDependencyCard', libId: f.catalogId });
        });
        row.appendChild(libBtn);
      }

      if (f.note) {
        const note = document.createElement('div'); note.className = 'st-note'; note.textContent = '↳ ' + f.note;
        row.appendChild(note);
      }
      return row;
    }

    function renderStackAnalysisReport() {
      if (!stReportBody) return;
      stReportBody.textContent = '';

      if (!latestStackAnalysis) {
        const hint = document.createElement('div'); hint.className = 'card muted';
        hint.textContent = 'Pick a live exception above, paste any Java/Spring stack trace, or click one of the Demo Cases to see the interactive crime-scene diagnosis & call journey!';
        stReportBody.appendChild(hint);
        return;
      }

      const a = latestStackAnalysis;
      if (!a.ok) {
        const warn = document.createElement('div'); warn.className = 'callout warn';
        warn.textContent = a.detective.plainEnglish;
        stReportBody.appendChild(warn);
        return;
      }

      // 1. Crime-Scene Whodunit Hero
      const hero = document.createElement('div');
      hero.className = 'detective-hero' + (a.detective.severity === 'medium' ? ' sev-medium' : '');
      const titleRow = document.createElement('div'); titleRow.className = 'detective-title-row';
      const em = document.createElement('span'); em.className = 'detective-emoji'; em.textContent = a.detective.emoji;
      const tt = document.createElement('span'); tt.className = 'detective-title'; tt.textContent = a.detective.title;
      titleRow.append(em, tt, mkBadge(a.totalFrames + ' frames • ' + a.appFrameCount + ' in your code', 'var(--fg)'));
      if (a.proxyFrameCount > 0) titleRow.appendChild(mkBadge('🪄 ' + a.proxyFrameCount + ' Spring Proxy', 'var(--blue)'));
      if (a.usesVirtualThread) titleRow.appendChild(mkBadge('⚡ Virtual Thread', 'var(--orange)'));

      const desc = document.createElement('div'); desc.textContent = a.detective.plainEnglish;
      hero.append(titleRow, desc);

      // Causal Chain Ribbon
      if (a.causes && a.causes.length > 0) {
        const chain = document.createElement('div'); chain.className = 'causal-chain';
        const cLbl = document.createElement('span'); cLbl.className = 'muted'; cLbl.style.fontSize = '0.8em';
        cLbl.textContent = a.causes.length > 1 ? 'Causal Chain:' : 'Thrown:';
        chain.appendChild(cLbl);
        a.causes.forEach((c, idx) => {
          if (idx > 0) {
            const arr = document.createElement('span'); arr.className = 'muted'; arr.textContent = '→';
            chain.appendChild(arr);
          }
          const st = document.createElement('span');
          st.className = 'causal-step' + (c.isRootCause ? ' is-root' : '');
          st.textContent = (c.isRootCause ? '🎯 ' : '') + c.simpleException;
          st.title = c.exceptionClass + (c.message ? ': ' + c.message : '');
          chain.appendChild(st);
        });
        hero.appendChild(chain);
      }

      // Root cause message + Blame frame spotlight
      if (a.blameFrame) {
        const bf = a.blameFrame;
        const blame = document.createElement('div'); blame.className = 'blame-banner';
        const left = document.createElement('div');
        const bLbl = document.createElement('strong'); bLbl.textContent = '👉 First Frame in Your Code: ';
        const bCode = document.createElement('span'); bCode.className = 'mono';
        bCode.textContent = bf.simpleClass + '.' + bf.methodName + '(' + (bf.fileName || '?') + ':' + (bf.lineNumber || '?') + ')';
        left.append(bLbl, bCode);
        const jmp = document.createElement('button'); jmp.type = 'button'; jmp.className = 'primary';
        jmp.textContent = 'Jump to Line →';
        jmp.addEventListener('click', () => vscode.postMessage({ type: 'jumpToFrame', fileName: bf.fileName, className: bf.className, line: bf.lineNumber || 1 }));
        blame.append(left, jmp);
        hero.appendChild(blame);
      }

      // Global @ExceptionHandler badge (Phase 1.3 cross-link!)
      if (a.matchedErrorHandlers && a.matchedErrorHandlers.length > 0) {
        const mh = a.matchedErrorHandlers[0];
        const hBar = document.createElement('div'); hBar.className = 'handler-badge-bar';
        const left = document.createElement('div');
        const lbl = document.createElement('strong'); lbl.textContent = '🛡️ Handled globally by ';
        const code = document.createElement('span'); code.className = 'mono';
        code.textContent = mh.adviceClass + '.' + mh.methodName + '()' + (mh.httpStatus ? ' → HTTP ' + mh.httpStatus : mh.returnsProblemDetail ? ' → ProblemDetail' : '');
        const sub = document.createElement('span'); sub.className = 'muted'; sub.textContent = ' (matches ' + mh.matchedException + ')';
        left.append(lbl, code, sub);
        const jmp = document.createElement('button'); jmp.type = 'button'; jmp.textContent = 'Jump to Handler →';
        jmp.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: mh.uri, line: mh.line }));
        hBar.append(left, jmp);
        hero.appendChild(hBar);
      }

      // Likely Causes + How to Fix checklists
      if ((a.detective.likelyCauses && a.detective.likelyCauses.length) || (a.detective.howToFix && a.detective.howToFix.length)) {
        const twoCol = document.createElement('div'); twoCol.className = 'detective-two-col';
        if (a.detective.likelyCauses.length) {
          const box = document.createElement('div'); box.className = 'card'; box.style.padding = '8px 10px';
          const h = document.createElement('strong'); h.style.fontSize = '0.86em'; h.textContent = '🔎 Likely Suspects';
          const ul = document.createElement('ul'); ul.className = 'detective-list';
          for (const item of a.detective.likelyCauses) { const li = document.createElement('li'); li.textContent = item; ul.appendChild(li); }
          box.append(h, ul); twoCol.appendChild(box);
        }
        if (a.detective.howToFix.length) {
          const box = document.createElement('div'); box.className = 'card'; box.style.padding = '8px 10px';
          const h = document.createElement('strong'); h.style.fontSize = '0.86em'; h.textContent = '🛠️ How to Fix / Check Next';
          const ul = document.createElement('ul'); ul.className = 'detective-list';
          for (const item of a.detective.howToFix) { const li = document.createElement('li'); li.textContent = item; ul.appendChild(li); }
          box.append(h, ul); twoCol.appendChild(box);
        }
        hero.appendChild(twoCol);
      }
      stReportBody.appendChild(hero);

      // 2. Visual Layer Breakdown Bar + Involved Libraries/Connectors
      if (a.layerBreakdown && a.layerBreakdown.length) {
        const lCard = document.createElement('div'); lCard.className = 'card';
        const lh = document.createElement('div'); lh.className = 'row'; lh.style.justifyContent = 'space-between'; lh.style.marginBottom = '6px';
        const lt = document.createElement('strong'); lt.style.fontSize = '0.88em'; lt.textContent = '📊 Stack Layer DNA & Involved Connectors (click any connector to inspect)';
        lh.appendChild(lt);

        const bar = document.createElement('div'); bar.className = 'layer-bar';
        for (const seg of a.layerBreakdown) {
          const s = document.createElement('div'); s.className = 'layer-bar-seg';
          s.style.width = seg.pct + '%';
          s.style.background = seg.color;
          s.title = seg.label + ': ' + seg.count + ' frames (' + seg.pct + '%)';
          bar.appendChild(s);
        }

        const legend = document.createElement('div'); legend.className = 'pill-wrap'; legend.style.marginTop = '8px';
        for (const seg of a.layerBreakdown) {
          const pill = document.createElement('button'); pill.type = 'button'; pill.className = 'st-lib-pill';
          pill.style.borderColor = seg.color;
          pill.textContent = seg.emoji + ' ' + seg.label + ' (' + seg.count + ' • ' + seg.pct + '%)';
          if (seg.catalogId) {
            pill.title = 'Open ' + seg.label + ' in Deps & Connectors Explorer';
            pill.addEventListener('click', () => vscode.postMessage({ type: 'openDependencyCard', libId: seg.catalogId }));
          } else {
            pill.disabled = true;
          }
          legend.appendChild(pill);
        }
        lCard.append(lh, bar, legend);
        stReportBody.appendChild(lCard);
      }

      // 3. Interactive Call-Journey Timeline with Smart Framework Folding
      const jCard = document.createElement('div'); jCard.className = 'card';
      const jHead = document.createElement('div'); jHead.className = 'row'; jHead.style.justifyContent = 'space-between'; jHead.style.marginBottom = '8px';
      const jt = document.createElement('strong'); jt.style.fontSize = '0.92em'; jt.textContent = '🗺️ Interactive Call-Journey Timeline';
      const fBtns = document.createElement('div'); fBtns.className = 'row';
      [
        { key: 'smart', label: '✨ Smart Fold Framework' },
        { key: 'all', label: 'Expand All Frames' },
        { key: 'app', label: 'My App Only' },
      ].forEach((m) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'chip';
        b.setAttribute('aria-pressed', String(stackViewFilter === m.key));
        b.textContent = m.label;
        b.addEventListener('click', () => { stackViewFilter = m.key; renderStackAnalysisReport(); });
        fBtns.appendChild(b);
      });
      jHead.append(jt, fBtns);
      jCard.appendChild(jHead);

      const causesStack = document.createElement('div'); causesStack.className = 'stack';
      for (const cause of a.causes) {
        const cBox = document.createElement('div'); cBox.className = 'cause-block' + (cause.isRootCause ? ' is-root' : '');
        const cHead = document.createElement('div'); cHead.className = 'row';
        const relLabel = cause.isRootCause ? '🎯 ROOT CAUSE' : cause.relation === 'causedBy' ? 'CAUSED BY' : cause.relation === 'suppressed' ? 'SUPPRESSED' : 'THROWN';
        cHead.appendChild(mkBadge(relLabel, cause.isRootCause ? 'var(--err)' : 'var(--orange)'));
        const exName = document.createElement('strong'); exName.className = 'mono'; exName.textContent = cause.exceptionClass;
        cHead.appendChild(exName);
        cBox.appendChild(cHead);

        if (cause.message) {
          const msg = document.createElement('div'); msg.style.fontSize = '0.88em'; msg.textContent = cause.message;
          cBox.appendChild(msg);
        }
        for (const extra of cause.extraMessageLines || []) {
          const emLine = document.createElement('div'); emLine.className = 'mono muted'; emLine.style.fontSize = '0.8em'; emLine.textContent = extra;
          cBox.appendChild(emLine);
        }

        if (stackViewFilter === 'app') {
          const appFrames = cause.frames.filter((f) => f.isAppFrame || f.isProxy);
          if (!appFrames.length) {
            const p = document.createElement('div'); p.className = 'muted'; p.style.fontSize = '0.82em';
            p.textContent = '(No workspace app frames in this cause block — switch to Smart Fold to see framework/connector frames)';
            cBox.appendChild(p);
          } else {
            for (const f of appFrames) cBox.appendChild(buildSingleFrameRow(f));
          }
        } else if (stackViewFilter === 'all') {
          for (const f of cause.frames) cBox.appendChild(buildSingleFrameRow(f));
        } else {
          for (const cl of cause.clusters || []) {
            if (cl.kind === 'single' || cl.frames.length === 1) {
              cBox.appendChild(buildSingleFrameRow(cl.frames[0]));
            } else {
              const det = document.createElement('details'); det.className = 'st-cluster';
              const sum = document.createElement('summary');
              const badge = document.createElement('span'); badge.style.color = cl.color; badge.style.fontWeight = '700';
              badge.textContent = cl.emoji + ' ' + cl.frames.length + '× ' + cl.layerLabel + ' frames';
              const peek = document.createElement('span'); peek.className = 'mono';
              peek.textContent = '(' + cl.frames[0].simpleClass + '.' + cl.frames[0].methodName + ' …)';
              sum.append(badge, peek);
              det.appendChild(sum);
              for (const f of cl.frames) det.appendChild(buildSingleFrameRow(f));
              cBox.appendChild(det);
            }
          }
        }

        if (cause.omittedCount > 0) {
          const om = document.createElement('div'); om.className = 'muted mono'; om.style.fontSize = '0.8em';
          om.textContent = '… ' + cause.omittedCount + ' common framework frames omitted';
          cBox.appendChild(om);
        }
        causesStack.appendChild(cBox);
      }

      jCard.appendChild(causesStack);
      stReportBody.appendChild(jCard);
    }

    function renderAllLogs() {
      updateLogCountsAndStorms();
      refreshLiveExceptionsDropdown();
      logListEl.textContent = '';
      const filtered = allLogEntries.filter(matchesLogEntry);
      if (filtered.length === 0) {
        if (allLogEntries.length === 0 && latestLogSession && (latestLogSession.telemetryOnly || latestLogSession.source === 'external' || latestLogSession.source === 'actuator')) {
          const card = document.createElement('div');
          card.className = 'log-empty-card';
          const title = document.createElement('strong');
          title.textContent = latestLogSession.telemetryOnly
            ? 'Attached to ' + (latestLogSession.sourceLabel || 'running JVM') + ' — live telemetry active, stdout isolated'
            : 'Connected to ' + (latestLogSession.sourceLabel || 'running app') + ' — waiting for log lines…';
          const desc = document.createElement('div');
          desc.className = 'muted';
          desc.textContent = latestLogSession.telemetryOnly
            ? 'Operating systems do not let extensions read stdout from an already-running external terminal TTY. Restart in an auto-attached terminal for full live stdout/stderr, or point to a log file.'
            : (latestLogSession.detail || 'No log lines received yet. Trigger a request or restart in an auto-attached terminal for full stdout/stderr.');
          const actions = document.createElement('div');
          actions.className = 'row';
          const restartBtn = document.createElement('button');
          restartBtn.type = 'button'; restartBtn.className = 'primary';
          restartBtn.textContent = '🔄 Restart in Attached Terminal';
          restartBtn.title = 'Stops the external PID cleanly and relaunches Spring Boot in an auto-attached VS Code terminal';
          restartBtn.addEventListener('click', () => vscode.postMessage({ type: 'restartInAttachedTerminal' }));
          const fileBtn = document.createElement('button');
          fileBtn.type = 'button'; fileBtn.textContent = 'Tail Log File…';
          fileBtn.addEventListener('click', () => vscode.postMessage({ type: 'openLogFile' }));
          const actBtn = document.createElement('button');
          actBtn.type = 'button'; actBtn.textContent = 'Try Actuator /logfile';
          actBtn.addEventListener('click', () => vscode.postMessage({ type: 'startActuatorLogfile' }));
          const tdBtn = document.createElement('button');
          tdBtn.type = 'button'; tdBtn.textContent = 'Live Threads & Health →';
          tdBtn.addEventListener('click', () => { subView.concurrency = 'live'; selectSection('concurrency'); });
          actions.append(restartBtn, fileBtn, actBtn, tdBtn);
          card.append(title, desc, actions);
          logListEl.appendChild(card);
        }
        return;
      }
      const slice = filtered.slice(-500);
      const frag = document.createDocumentFragment();
      for (const e of slice) frag.appendChild(buildLogRow(e));
      logListEl.appendChild(frag);
      if (logAutoScroll) logListEl.scrollTop = logListEl.scrollHeight;
    }

    const hideLogsSourcePop = () => {
      const pop = document.getElementById('logs-source-pop');
      if (pop && pop.hidePopover) try { pop.hidePopover(); } catch {}
    };

    const logAttachBtn = document.getElementById('log-btn-attach');
    const logTermBtn = document.getElementById('log-btn-terminal');
    const logStopBtn = document.getElementById('log-btn-stop');

    function applyLogSession(session) {
      if (!session) return;
      latestLogSession = session;
      logStatusTextEl.textContent = session.detail || 'Idle';
      if (logTermBtn) {
        logTermBtn.hidden = !(session.terminalName && (session.source === 'terminal' || session.source === 'sidebar'));
      }
      if (logStopBtn) {
        logStopBtn.setAttribute('aria-disabled', String(!session.canDetach));
        logStopBtn.textContent = (session.source === 'terminal' || session.source === 'sidebar' || session.source === 'debug') ? 'Detach' : 'Stop';
      }
      if (allLogEntries.length === 0) renderAllLogs();
    }

    document.getElementById('log-btn-run-spring').addEventListener('click', () => vscode.postMessage({ type: 'startSpringAppLogs' }));
    if (logAttachBtn) logAttachBtn.addEventListener('click', () => { hideLogsSourcePop(); vscode.postMessage({ type: 'attachRunningApp' }); });
    if (logTermBtn) logTermBtn.addEventListener('click', () => vscode.postMessage({ type: 'focusSpringTerminal' }));
    document.getElementById('log-btn-loki').addEventListener('click', () => {
      hideLogsSourcePop();
      const q = logMeta.appName ? '{app="' + logMeta.appName + '"}' : '{app=~".+"}';
      vscode.postMessage({ type: 'startLoki', lokiBase: logMeta.lokiBase, query: q });
    });
    document.getElementById('log-btn-actuator-file').addEventListener('click', () => { hideLogsSourcePop(); vscode.postMessage({ type: 'startActuatorLogfile' }); });
    document.getElementById('log-btn-open-file').addEventListener('click', () => { hideLogsSourcePop(); vscode.postMessage({ type: 'openLogFile' }); });
    document.getElementById('log-btn-active-editor').addEventListener('click', () => { hideLogsSourcePop(); vscode.postMessage({ type: 'loadActiveEditorLogs' }); });
    document.getElementById('log-btn-stop').addEventListener('click', () => {
      if (logStopBtn && logStopBtn.getAttribute('aria-disabled') === 'true') return;
      vscode.postMessage({ type: 'logStop' });
    });
    document.getElementById('log-btn-clear').addEventListener('click', () => vscode.postMessage({ type: 'logClear' }));
    document.getElementById('log-btn-export').addEventListener('click', () => {
      const text = allLogEntries.filter(matchesLogEntry).map((e) => [e.raw, ...e.stackLines].join('\\n')).join('\\n');
      vscode.postMessage({ type: 'exportLogs', text });
    });

    logDockerSelectEl.addEventListener('change', () => {
      if (!logDockerSelectEl.value) return;
      hideLogsSourcePop();
      const [composeFile, serviceName] = logDockerSelectEl.value.split('||');
      vscode.postMessage({ type: 'startDockerService', composeFile, serviceName });
    });

    let logRenderScheduled = false;
    function scheduleLogRender() {
      if (logRenderScheduled) return;
      logRenderScheduled = true;
      setTimeout(() => { logRenderScheduled = false; renderAllLogs(); }, 100);
    }
  `;
}
