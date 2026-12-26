// @ts-nocheck
// Spring Ultimate Workbench Webview Client Bundle (compiled by esbuild for browser IIFE)
// Typed protocol contract is enforced in src/workbench/workbenchProtocol.ts.
import {
  assignParallelEdgeOffsets,
  computeBeanEdgePath,
  computeGraphBounds,
} from '../workbench/beanGraphGeometry';
import { WEBVIEW_ICON_PATHS } from '../workbench/webviewIcons';
import {
  createInterviewController,
  HAS_LOCAL_INTERVIEW_UI,
} from 'virtual:local-interview-ui';
const vscode = acquireVsCodeApi();
    const bootstrapEl = document.getElementById("wb-bootstrap");
    const bootstrapData = bootstrapEl && bootstrapEl.textContent ? JSON.parse(bootstrapEl.textContent) : {};
    const initialHttp = bootstrapData.initialHttp || { mode: "single", method: "GET", url: "", headers: [], body: "", endpointLabel: "", history: [], envStore: { active: "local", envs: { local: {} } } };
    const initialRoute = bootstrapData.initialRoute || { section: "arch", sub: "graph" };

    const wbShellEl = document.querySelector('.wb-shell');
    const liveStatusEl = document.getElementById('wb-live-status');
    const wbAppNameEl = document.getElementById('wb-app-name');
    const wbProfileMetaEl = document.getElementById('wb-profile-meta');
    const wbTablist = document.getElementById('wb-tablist');

    let vizState = null;
    let latestLive = null;
    let latestMemory = null;
    let latestHistogram = null;
    let histogramLoading = false;
    let latestRadar = null;
    let latestJcmd = null;
    let latestJfr = null;
    let latestThreadDiff = null;
    let latestThreadDiffError = '';
    let threadDiffRunning = false;
    let latestStartup = null;
    let startupLoading = false;
    let profileDiffFilter = '';
    let profileDiffOnlyIssues = false;
    let latestActuatorInspect = null;

    // Live Watch state & rolling telemetry buffers (for sparklines & deltas)
    let liveWatchEnabled = true;
    let liveWatchIntervalMs = 3000;
    let liveWatchActive = false;
    let liveWatchHistoryKey = '';
    const MAX_LIVE_SAMPLES = 40;
    let liveMetricHistory = [];
    let liveThreadHistory = [];

    let interviewController = null;

    let activeSection = initialRoute.section || 'arch';
    const subView = {
      arch: initialRoute.section === 'arch' && initialRoute.sub ? initialRoute.sub : 'graph',
      java: initialRoute.section === 'java' && initialRoute.sub ? initialRoute.sub : 'overview',
      magic: initialRoute.section === 'magic' && initialRoute.sub ? initialRoute.sub : 'ioc',
      concurrency: initialRoute.section === 'concurrency' && initialRoute.sub ? initialRoute.sub : 'topology',
      interview: initialRoute.section === 'interview' && initialRoute.sub ? initialRoute.sub : 'workspace',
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

    let lastAnnouncedStatus = '';
    function announceStatus(text) {
      if (!liveStatusEl || !text) return;
      let msg = text;
      if (msg === lastAnnouncedStatus) msg += '\u00A0';
      lastAnnouncedStatus = msg;
      liveStatusEl.textContent = '';
      requestAnimationFrame(() => { liveStatusEl.textContent = msg; });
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
            const targetItem = ev.target && ev.target.closest ? ev.target.closest('button, select') : ev.target;
            const items = getVisibleItems();
            if (!items.includes(targetItem)) return;
            bar.querySelectorAll('button, select').forEach((el) => { el.tabIndex = el === targetItem ? 0 : -1; });
          });

          bar.addEventListener('keydown', (ev) => {
            const targetItem = ev.target && ev.target.closest ? ev.target.closest('button, select') : ev.target;
            const items = getVisibleItems();
            const idx = items.indexOf(targetItem);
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
            const accName = (btn.getAttribute('aria-label') || btn.textContent || '').trim().replace(/\s+/g, ' ');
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
      if (typeof hideJvmHelpPop === 'function') hideJvmHelpPop();
      if (typeof hideHoverCard === 'function') hideHoverCard();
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

    function mkIcon(name) {
      const paths = WEBVIEW_ICON_PATHS[name];
      if (!paths) return document.createTextNode('');
      const NS = 'http://www.w3.org/2000/svg';
      const el = document.createElementNS(NS, 'svg');
      el.setAttribute('class', 'wb-ico');
      el.setAttribute('viewBox', '0 0 16 16');
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke', 'currentColor');
      el.setAttribute('stroke-width', '1.5');
      el.setAttribute('stroke-linecap', 'round');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('aria-hidden', 'true');
      for (const d of paths) {
        const p = document.createElementNS(NS, 'path');
        p.setAttribute('d', d);
        el.appendChild(p);
      }
      return el;
    }

    function setBtnContent(btn, text, iconName) {
      if (!btn) return;
      btn.textContent = '';
      if (iconName) btn.appendChild(mkIcon(iconName));
      btn.appendChild(document.createTextNode(text));
    }

    function mkPill(text, onClick, title, iconName) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'pill';
      if (iconName) b.appendChild(mkIcon(iconName));
      b.appendChild(document.createTextNode(text));
      if (title) b.title = title;
      b.addEventListener('click', onClick);
      return b;
    }

    function mkBadge(text, color) {
      const sp = document.createElement('span');
      sp.className = 'badge'; sp.style.color = color; sp.textContent = text;
      return sp;
    }

    function recordJvmMetricSample(j) {
      if (!j || !j.online) return;
      const key = String(j.pid || j.source || 'jvm');
      if (liveWatchHistoryKey && liveWatchHistoryKey !== key) {
        liveMetricHistory = [];
      }
      liveWatchHistoryKey = key;
      const mp = j.memoryPulse;
      const heapRegion = (j.heapRegions || []).find((r) => !/metaspace|class space/i.test(r.name));
      const heapUsedMb = mp
        ? mp.heapUsedMb
        : heapRegion && heapRegion.usedKb !== undefined
          ? Number((heapRegion.usedKb / 1024).toFixed(1))
          : undefined;
      const heapPct = mp
        ? mp.heapPct
        : heapRegion && heapRegion.usedKb && j.maxHeapFlagMb
          ? Math.min(100, Math.round((heapRegion.usedKb / (j.maxHeapFlagMb * 1024)) * 100))
          : undefined;
      liveMetricHistory.push({
        fetchedAt: j.fetchedAt || '',
        heapUsedMb,
        heapPct,
        nonHeapUsedMb: mp ? mp.nonHeapUsedMb : undefined,
        processCpuPct: mp ? mp.processCpuPct : undefined,
        gcPauseCount: mp ? mp.gcPauseCount : undefined,
        liveThreads: j.liveThreadCount,
      });
      if (liveMetricHistory.length > MAX_LIVE_SAMPLES) {
        liveMetricHistory.splice(0, liveMetricHistory.length - MAX_LIVE_SAMPLES);
      }
    }

    function recordMemoryPulseSample(pulse) {
      if (!pulse || !pulse.online) return;
      liveMetricHistory.push({
        fetchedAt: pulse.fetchedAt || '',
        heapUsedMb: pulse.heapUsedMb,
        heapPct: pulse.heapPct,
        nonHeapUsedMb: pulse.nonHeapUsedMb,
        processCpuPct: pulse.processCpuPct,
        gcPauseCount: pulse.gcPauseCount,
        liveThreads: undefined,
      });
      if (liveMetricHistory.length > MAX_LIVE_SAMPLES) {
        liveMetricHistory.splice(0, liveMetricHistory.length - MAX_LIVE_SAMPLES);
      }
    }

    function recordThreadRadarSample(radar) {
      if (!radar || !radar.online) return;
      const st = radar.stateTotals || {};
      liveThreadHistory.push({
        fetchedAt: radar.fetchedAt || '',
        totalThreads: radar.totalThreads || 0,
        runnable: st.RUNNABLE || 0,
        blocked: st.BLOCKED || 0,
        waiting: (st.WAITING || 0) + (st.TIMED_WAITING || 0),
      });
      if (liveThreadHistory.length > MAX_LIVE_SAMPLES) {
        liveThreadHistory.splice(0, liveThreadHistory.length - MAX_LIVE_SAMPLES);
      }
    }

    function formatSeriesDelta(values, unit, decimals) {
      const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (nums.length < 2) return '';
      const diff = nums[nums.length - 1] - nums[nums.length - 2];
      if (Math.abs(diff) < 0.05) return '';
      const sign = diff > 0 ? '+' : '';
      const formatted = decimals > 0 ? diff.toFixed(decimals) : String(Math.round(diff));
      return sign + formatted + (unit || '');
    }

    function mkSparklineSvg(values, opts) {
      const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (nums.length < 2) return null;
      const label = (opts && opts.label) || 'Metric';
      const unit = (opts && opts.unit) || '';
      const color = (opts && opts.color) || 'var(--green)';
      const w = 120;
      const h = 26;
      const pad = 2.5;
      let minV = opts && opts.min !== undefined ? opts.min : Math.min(...nums);
      let maxV = opts && opts.max !== undefined ? opts.max : Math.max(...nums);
      if (maxV <= minV) {
        maxV = minV + 1;
      }
      const stepX = (w - pad * 2) / Math.max(1, nums.length - 1);
      const pts = nums.map((v, idx) => {
        const x = pad + idx * stepX;
        const norm = Math.max(0, Math.min(1, (v - minV) / (maxV - minV)));
        const y = h - pad - norm * (h - pad * 2);
        return [Number(x.toFixed(1)), Number(y.toFixed(1))];
      });
      const linePts = pts.map(([x, y]) => x + ',' + y).join(' ');
      const areaPts =
        pts[0][0] + ',' + (h - pad) + ' ' + linePts + ' ' + pts[pts.length - 1][0] + ',' + (h - pad);

      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'wb-sparkline');
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('role', 'img');
      const actualMin = Math.min(...nums);
      const actualMax = Math.max(...nums);
      const latest = nums[nums.length - 1];
      svg.setAttribute(
        'aria-label',
        label + ' trend: min ' + actualMin + unit + ', max ' + actualMax + unit + ', latest ' + latest + unit + ' (' + nums.length + ' samples)'
      );

      const area = document.createElementNS(NS, 'polygon');
      area.setAttribute('points', areaPts);
      area.setAttribute('fill', color);
      area.setAttribute('fill-opacity', '0.16');
      svg.appendChild(area);

      const line = document.createElementNS(NS, 'polyline');
      line.setAttribute('points', linePts);
      line.setAttribute('fill', 'none');
      line.setAttribute('stroke', color);
      line.setAttribute('stroke-width', '1.6');
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(line);

      const last = pts[pts.length - 1];
      const dot = document.createElementNS(NS, 'circle');
      dot.setAttribute('cx', String(last[0]));
      dot.setAttribute('cy', String(last[1]));
      dot.setAttribute('r', '2.2');
      dot.setAttribute('fill', color);
      svg.appendChild(dot);

      return svg;
    }

    function mkLiveWatchControls() {
      const wrap = document.createElement('div');
      wrap.className = 'live-watch-bar';
      wrap.setAttribute('role', 'group');
      wrap.setAttribute('aria-label', 'Live watch controls');

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'watch-toggle ' + (liveWatchEnabled ? 'is-live' : 'is-paused');
      toggleBtn.setAttribute('aria-pressed', liveWatchEnabled ? 'true' : 'false');
      toggleBtn.title = liveWatchEnabled
        ? 'Pause automatic live polling (auto-pauses when panel is hidden)'
        : 'Resume automatic live polling';
      const dot = document.createElement('span');
      dot.className = 'watch-dot';
      dot.setAttribute('aria-hidden', 'true');
      toggleBtn.append(dot, document.createTextNode(liveWatchEnabled ? 'Live' : 'Paused'));
      toggleBtn.addEventListener('click', () => {
        liveWatchEnabled = !liveWatchEnabled;
        vscode.postMessage({
          type: 'setLiveWatch',
          enabled: liveWatchEnabled,
          intervalMs: liveWatchIntervalMs,
        });
        announceStatus(liveWatchEnabled ? 'Live watch resumed' : 'Live watch paused');
        renderActiveSection();
      });

      const intSel = document.createElement('select');
      intSel.className = 'watch-interval';
      intSel.setAttribute('aria-label', 'Live watch refresh interval');
      intSel.title = 'Live polling interval';
      const presets = [
        [1000, '1s'],
        [2000, '2s'],
        [3000, '3s'],
        [5000, '5s'],
        [10000, '10s'],
      ];
      if (!presets.some(([ms]) => ms === liveWatchIntervalMs)) {
        presets.push([liveWatchIntervalMs, Math.round(liveWatchIntervalMs / 1000) + 's']);
        presets.sort((a, b) => a[0] - b[0]);
      }
      for (const [ms, lbl] of presets) {
        const opt = document.createElement('option');
        opt.value = String(ms);
        opt.textContent = lbl;
        if (ms === liveWatchIntervalMs) opt.selected = true;
        intSel.appendChild(opt);
      }
      intSel.addEventListener('change', () => {
        const nextMs = Number(intSel.value) || 3000;
        liveWatchIntervalMs = nextMs;
        liveWatchEnabled = true;
        vscode.postMessage({
          type: 'setLiveWatch',
          enabled: true,
          intervalMs: nextMs,
        });
        announceStatus('Live watch interval set to ' + Math.round(nextMs / 1000) + ' seconds');
      });

      wrap.append(toggleBtn, intSel);
      return wrap;
    }

    function isInteractiveInputFocusedInside(containerEl) {
      if (!containerEl || typeof document === 'undefined' || !document.activeElement) return false;
      const active = document.activeElement;
      const tag = String(active.tagName || '').toUpperCase();
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') return false;
      if (typeof containerEl.contains === 'function') {
        return containerEl.contains(active);
      }
      return false;
    }

    function redrawPreservingScroll(containerEl, drawFn, isWatch) {
      if (isWatch && isInteractiveInputFocusedInside(containerEl)) {
        return;
      }
      if (isWatch && jvmHelpPopEl && !jvmHelpPopEl.hidden) {
        return;
      }
      const scroller =
        containerEl && typeof containerEl.closest === 'function'
          ? containerEl.closest('.ws-reading-scroll') || containerEl
          : containerEl;
      const prevTop = scroller && typeof scroller.scrollTop === 'number' ? scroller.scrollTop : 0;
      drawFn();
      if (scroller && typeof scroller.scrollTop === 'number') {
        scroller.scrollTop = prevTop;
      }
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
        b.type = 'button';
        if (it.icon) b.appendChild(mkIcon(it.icon));
        b.appendChild(document.createTextNode(it.label));
        if (subView[sectionKey] === it.key) b.className = 'active';
        b.addEventListener('click', () => {
          pauseAllTimers();
          subView[sectionKey] = it.key;
          const scopeEl =
            sectionKey === 'java' ? document.getElementById('java-body') :
            sectionKey === 'magic' ? document.getElementById('magic-body') :
            sectionKey === 'concurrency' ? document.getElementById('conc-body') :
            sectionKey === 'arch' && it.key !== 'graph' ? document.getElementById('arch-scroll-host') :
            null;
          runScopedTransition(scopeEl, () => renderActiveSection());
          vscode.postMessage({ type: 'sectionChanged', section: sectionKey, sub: it.key });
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
      { key: 'java', cached: false, tab: document.getElementById('tab-java'), panel: document.getElementById('ws-java') },
      { key: 'magic', cached: false, tab: document.getElementById('tab-magic'), panel: document.getElementById('ws-magic') },
      { key: 'concurrency', cached: false, tab: document.getElementById('tab-concurrency'), panel: document.getElementById('ws-concurrency') },
      ...(HAS_LOCAL_INTERVIEW_UI && document.getElementById('tab-interview') && document.getElementById('ws-interview')
        ? [{ key: 'interview', cached: false, tab: document.getElementById('tab-interview'), panel: document.getElementById('ws-interview') }]
        : []),
      { key: 'http', cached: true, tab: document.getElementById('tab-http'), panel: document.getElementById('ws-http') },
      { key: 'logs', cached: true, tab: document.getElementById('tab-logs'), panel: document.getElementById('ws-logs') },
    ];

    function selectSection(key, moveFocus = false, notifyHost = true) {
      if (typeof hideHoverCard === 'function') hideHoverCard();
      if (typeof hideJvmHelpPop === 'function') hideJvmHelpPop();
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
          try { s.tab.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' }); }
          catch { s.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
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

    // Reliable popover menu positioning + aria-expanded sync (Modern Web Guidance)
    document.querySelectorAll('[popover].wb-menu-pop').forEach((menu) => {
      menu.addEventListener('toggle', (ev) => {
        const trigger = document.querySelector('[popovertarget="' + menu.id + '"]');
        if (trigger) trigger.setAttribute('aria-expanded', String(ev.newState === 'open'));
        if (ev.newState !== 'open') return;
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
      else if (activeSection === 'java') renderJavaWorkspace();
      else if (activeSection === 'magic') renderMagicWorkspace();
      else if (activeSection === 'concurrency') renderConcurrencyWorkspace();
      else if (activeSection === 'interview' && interviewController) interviewController.render();
      else if (activeSection === 'http') renderHttpSubView();
      else if (activeSection === 'logs') renderLogsWorkspace();
    }

    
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

    let latestGraph = { nodes: [], edges: [], cycles: [], focusBean: '', hasUiLayer: false, virtualThreadsEnabled: false };
    let showUiLayer = true;
    let showThreadsLayer = true;
    let showHoverDocs = true;
    let selectedBeanId = '';
    let hoveredBeanId = '';
    let panX = 16;
    let panY = 16;
    let scale = 1;
    let graphMinX = 0;
    let graphMinY = 0;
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

    function computeEdgePath(from, to, laneOffset = 0) {
      return computeBeanEdgePath(from, to, NODE_W, NODE_H, laneOffset);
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
    const LEGEND_GROUPS = {
      ui: ['UI'],
      async: ['Async'],
      ctrl: ['RestController', 'Controller'],
      svc: ['Service'],
      repo: ['Repository', 'Component'],
      cfg: ['Configuration', 'Bean'],
      auto: ['AutoBean'],
      pool: ['ThreadPool'],
      channel: ['Channel'],
      outbound: ['Outbound'],
    };
    const LEGEND_LABELS = {
      ui: 'UI',
      async: 'Async',
      ctrl: 'Controller',
      svc: 'Service',
      repo: 'Repo/Component',
      cfg: 'Config/@Bean',
      auto: 'Auto-Created',
      pool: 'Thread Pool',
      channel: 'Channel/Topic',
      outbound: 'Outbound Client',
    };
    let hoveredLegendGroup = '';
    let activeLegendGroup = '';

    function nodeMatchesLegendGroup(node, groupKey) {
      if (!groupKey) return true;
      const list = LEGEND_GROUPS[groupKey];
      return Array.isArray(list) ? list.includes(node.stereotype) : true;
    }

    function updateLegendButtons(baseNodes) {
      if (!legendBar) return;
      const counts = {};
      for (const k of Object.keys(LEGEND_GROUPS)) counts[k] = 0;
      for (const n of baseNodes || []) {
        for (const [k, stereos] of Object.entries(LEGEND_GROUPS)) {
          if (stereos.includes(n.stereotype)) counts[k]++;
        }
      }
      legendBar.querySelectorAll('.legend-item[data-legend-group]').forEach((btn) => {
        const gKey = btn.dataset.legendGroup;
        const cnt = counts[gKey] || 0;
        const isActive = activeLegendGroup === gKey;
        btn.setAttribute('aria-pressed', String(isActive));
        btn.classList.toggle('is-active', isActive);
        btn.classList.toggle('is-empty', cnt === 0 && !isActive);
        let cntEl = btn.querySelector('.legend-cnt');
        if (!cntEl) {
          cntEl = document.createElement('span');
          cntEl.className = 'legend-cnt';
          btn.appendChild(cntEl);
        }
        cntEl.textContent = cnt > 0 ? String(cnt) : '';
      });
    }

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
      const bounds = computeGraphBounds(currentPositions.values(), NODE_W, NODE_H, 28);
      graphMinX = bounds.minX;
      graphMinY = bounds.minY;
      graphW = bounds.width;
      graphH = bounds.height;
      const sx = (rect.width - 24) / Math.max(1, graphW);
      const sy = (rect.height - 24) / Math.max(1, graphH);
      scale = Math.max(0.35, Math.min(1.25, Math.min(sx, sy)));
      panX = (rect.width - graphW * scale) / 2 - graphMinX * scale;
      panY = (rect.height - graphH * scale) / 2 - graphMinY * scale;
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
      return lines.join('\n');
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
      const legendMatchedIds = new Set();
      if (hoveredLegendGroup) {
        for (const [id, pos] of currentPositions.entries()) {
          if (nodeMatchesLegendGroup(pos.node, hoveredLegendGroup)) {
            legendMatchedIds.add(id);
          }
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
        const legendHit = hoveredLegendGroup && (legendMatchedIds.has(e.from) || legendMatchedIds.has(e.to));
        const dimmed =
          (q && !matchedIds.has(e.from) && !matchedIds.has(e.to)) ||
          (hoveredLegendGroup && !legendHit) ||
          (!hoveredLegendGroup && hlAnchor && !isIn && !isOut);
        let cls = 'edge-path' + (e.isUiEdge ? ' ui-edge' : '') + (e.isAsyncEdge ? ' async-edge' : '') + (e.isThreadEdge ? ' thread-edge' : '') + (e.isOutboundEdge ? ' outbound-edge' : '') + (e.isChannelEdge ? ' channel-edge' : '') + (e.isAutoEdge ? ' auto-edge' : '');
        let marker = 'url(#arrow)';
        if (e.isCycle) { cls += ' cycle'; marker = 'url(#arrow-cycle)'; }
        else if (hoveredLegendGroup && legendHit) {
          cls += legendMatchedIds.has(e.from) ? ' out-hl' : ' in-hl';
          marker = legendMatchedIds.has(e.from) ? 'url(#arrow-out)' : 'url(#arrow-in)';
        }
        else if (!hoveredLegendGroup && isIn) { cls += ' in-hl'; marker = 'url(#arrow-in)'; }
        else if (!hoveredLegendGroup && isOut) { cls += ' out-hl'; marker = 'url(#arrow-out)'; }
        else if (dimmed) { cls += ' dim'; }
        e.pathEl.setAttribute('class', cls);
        e.pathEl.setAttribute('marker-end', marker);
      }

      for (const [id, pos] of currentPositions.entries()) {
        if (!pos.g) continue;
        const legendDim = hoveredLegendGroup && !legendMatchedIds.has(id);
        const legendFocus = hoveredLegendGroup && legendMatchedIds.has(id);
        const dimmed =
          (q && !matchedIds.has(id)) ||
          legendDim ||
          (!hoveredLegendGroup && hlAnchor && !hlRelated.has(id));
        const isSel = id === selectedBeanId;
        const isDrag = draggedNode && draggedNode.id === id && draggedNode.moved;
        pos.g.setAttribute(
          'class',
          'node-group' +
            (dimmed ? ' dim' : '') +
            (isSel || legendFocus ? ' selected' : '') +
            (isDrag ? ' dragging' : '')
        );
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
        )
      );
      if (node.stereotype !== 'UI') {
        actions.append(
          mkBtn('Blast Radius', () => { viewModeEl.value = 'upstream'; renderGraph(true); }),
          mkBtn('1-Hop Focus', () => { viewModeEl.value = 'focus1'; renderGraph(true); })
        );
        if (interviewController) {
          actions.append(
            mkBtn('Lifecycle & Proxy', () => {
              interviewController.selectBean(node.id);
              subView.interview = 'lifecycle';
              selectSection('interview');
            })
          );
        }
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

      const preLegendNodes = nodes;
      if (activeLegendGroup) {
        nodes = nodes.filter((n) => nodeMatchesLegendGroup(n, activeLegendGroup));
        const kept = new Set(nodes.map((n) => n.id));
        edges = edges.filter((e) => kept.has(e.from) && kept.has(e.to));
      }
      return { nodes, edges, preLegendNodes };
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
      const { nodes, edges, preLegendNodes } = getVisibleGraph();
      updateLegendButtons(preLegendNodes);
      const cycles = latestGraph.cycles || [];
      clearFocusBtn.hidden = mode === 'all' && !latestGraph.focusBean && !activeLegendGroup;
      statsEl.textContent =
        nodes.length + ' beans • ' + edges.length + ' links' +
        (activeLegendGroup ? ' • filter: ' + (LEGEND_LABELS[activeLegendGroup] || activeLegendGroup) : '') +
        (needsAnchor && selectedBeanId ? ' (focus: ' + selectedBeanId + ')' : '');

      if (graphEmptyNoteEl) {
        if (nodes.length === 0) {
          graphEmptyNoteEl.hidden = false;
          graphEmptyNoteEl.textContent =
            activeLegendGroup ? 'No ' + (LEGEND_LABELS[activeLegendGroup] || activeLegendGroup) + ' nodes in the current graph view (click the legend item again to show all).' :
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

      const bounds = computeGraphBounds(positions.values(), NODE_W, NODE_H, pad);
      graphMinX = bounds.minX;
      graphMinY = bounds.minY;
      graphW = Math.max(600, bounds.width);
      graphH = Math.max(380, bounds.height);

      svg.textContent = '';
      const NS = 'http://www.w3.org/2000/svg';
      const defs = document.createElementNS(NS, 'defs');
      const mkMarker = (id, color) => {
        const m = document.createElementNS(NS, 'marker');
        m.setAttribute('id', id); m.setAttribute('viewBox', '0 0 10 10');
        m.setAttribute('refX', '9'); m.setAttribute('refY', '5');
        m.setAttribute('markerWidth', '7'); m.setAttribute('markerHeight', '7');
        m.setAttribute('orient', 'auto');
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

      const drawableEdges = edges.filter((e) => positions.has(e.from) && positions.has(e.to));
      const laneOffsets = assignParallelEdgeOffsets(drawableEdges);

      for (let i = 0; i < drawableEdges.length; i++) {
        const e = drawableEdges[i];
        const from = positions.get(e.from);
        const to = positions.get(e.to);
        if (!from || !to) continue;
        const laneOffset = laneOffsets[i] || 0;
        const isCycle = cyclePairs.has(e.from + '->' + e.to);
        const pathEl = document.createElementNS(NS, 'path');
        pathEl.setAttribute('d', computeEdgePath(from, to, laneOffset));
        const edgeObj = {
          from: e.from,
          to: e.to,
          laneOffset,
          isUiEdge: Boolean(e.isUiEdge),
          isAsyncEdge: Boolean(e.isAsyncEdge),
          isThreadEdge: Boolean(e.isThreadEdge),
          isOutboundEdge: Boolean(e.isOutboundEdge),
          isChannelEdge: Boolean(e.isChannelEdge),
          isAutoEdge: Boolean(e.isAutoEdge),
          isCycle,
          pathEl,
        };
        renderedEdges.push(edgeObj);
        if (!incidentEdges.has(e.from)) incidentEdges.set(e.from, []);
        incidentEdges.get(e.from).push(edgeObj);
        if (e.to !== e.from) {
          if (!incidentEdges.has(e.to)) incidentEdges.set(e.to, []);
          incidentEdges.get(e.to).push(edgeObj);
        }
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
          ev.preventDefault();
          ev.stopPropagation();
          hideHoverCard();
          const curPos = currentPositions.get(node.id) || pos;
          draggedNode = { id: node.id, startMouseX: ev.clientX, startMouseY: ev.clientY, origX: curPos.x, origY: curPos.y, moved: false, g };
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

      // Rebind active drag target if a background graphData update re-rendered mid-drag
      if (draggedNode) {
        const reboundPos = positions.get(draggedNode.id);
        if (reboundPos && reboundPos.g) {
          draggedNode.g = reboundPos.g;
        } else {
          draggedNode = null;
        }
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
          draggedNode.moved = true;
          draggedNode.g.classList.add('dragging');
          if (hoveredBeanId !== draggedNode.id) {
            hoveredBeanId = draggedNode.id;
            updateHighlights();
          }
        }
        if (draggedNode.moved) {
          const nx = draggedNode.origX + dxScreen / scale;
          const ny = draggedNode.origY + dyScreen / scale;
          const pos = currentPositions.get(draggedNode.id);
          if (pos) {
            pos.x = nx; pos.y = ny;
            customPositions.set(draggedNode.id, { x: nx, y: ny });
            const activeG = pos.g || draggedNode.g;
            activeG.setAttribute('transform', 'translate(' + nx + ',' + ny + ')');
            for (const re of incidentEdges.get(draggedNode.id) || []) {
              const fPos = currentPositions.get(re.from);
              const tPos = currentPositions.get(re.to);
              if (fPos && tPos) re.pathEl.setAttribute('d', computeEdgePath(fPos, tPos, re.laneOffset || 0));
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

    function finishPointerDrag() {
      if (pendingPointer) {
        flushPointerFrame();
      }
      if (draggedNode) {
        const activeG = (currentPositions.get(draggedNode.id) && currentPositions.get(draggedNode.id).g) || draggedNode.g;
        const wasMoved = draggedNode.moved;
        draggedNode = null;
        activeG.classList.remove('dragging');
        if (wasMoved) {
          suppressNextClick = true;
          hoveredBeanId = '';
          updateHighlights();
        }
      }
      draggingCanvas = false;
      canvasWrap.classList.remove('panning');
    }

    canvasWrap.addEventListener('mousedown', (e) => {
      if (e.target.closest('.node-group') || e.target.closest('button')) return;
      hideHoverCard(); draggingCanvas = true;
      dragStartX = e.clientX - panX; dragStartY = e.clientY - panY;
      canvasWrap.classList.add('panning');
    });
    window.addEventListener('mousemove', (e) => {
      if (!draggedNode && !draggingCanvas) return;
      if (e.buttons === 0) {
        finishPointerDrag();
        return;
      }
      pendingPointer = { clientX: e.clientX, clientY: e.clientY };
      if (!rafPending) { rafPending = true; requestAnimationFrame(flushPointerFrame); }
    });
    window.addEventListener('mouseup', finishPointerDrag);
    window.addEventListener('blur', finishPointerDrag);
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
      toggleUiBtn.setAttribute('aria-pressed', String(showUiLayer));
      renderGraph(true);
    });
    toggleThreadsBtn.addEventListener('click', () => {
      showThreadsLayer = !showThreadsLayer;
      toggleThreadsBtn.setAttribute('aria-pressed', String(showThreadsLayer));
      renderGraph(true);
    });
    toggleDocsBtn.addEventListener('click', () => {
      showHoverDocs = !showHoverDocs;
      toggleDocsBtn.setAttribute('aria-pressed', String(showHoverDocs));
      if (!showHoverDocs) hideHoverCard();
    });
    toggleLegendBtn.addEventListener('click', () => {
      const next = legendBar.hidden;
      legendBar.hidden = !next;
      toggleLegendBtn.setAttribute('aria-pressed', String(next));
    });
    if (legendBar) {
      legendBar.querySelectorAll('.legend-item[data-legend-group]').forEach((btn) => {
        const gKey = btn.dataset.legendGroup;
        btn.addEventListener('mouseenter', () => {
          hoveredLegendGroup = gKey;
          updateHighlights();
        });
        btn.addEventListener('mouseleave', () => {
          if (hoveredLegendGroup === gKey) {
            hoveredLegendGroup = '';
            updateHighlights();
          }
        });
        btn.addEventListener('focus', () => {
          hoveredLegendGroup = gKey;
          updateHighlights();
        });
        btn.addEventListener('blur', () => {
          if (hoveredLegendGroup === gKey) {
            hoveredLegendGroup = '';
            updateHighlights();
          }
        });
        btn.addEventListener('click', () => {
          const nextGroup = activeLegendGroup === gKey ? '' : gKey;
          activeLegendGroup = nextGroup;
          hoveredLegendGroup = '';
          if (nextGroup === 'auto' && beanOriginEl && beanOriginEl.value === 'user') {
            beanOriginEl.value = 'all';
          }
          if (nextGroup === 'ui' && !showUiLayer) {
            showUiLayer = true;
            toggleUiBtn.setAttribute('aria-pressed', 'true');
          }
          if (nextGroup === 'pool' && !showThreadsLayer) {
            showThreadsLayer = true;
            toggleThreadsBtn.setAttribute('aria-pressed', 'true');
          }
          renderGraph(true);
          announceStatus(
            nextGroup
              ? 'Filtered Bean Graph to ' + (LEGEND_LABELS[nextGroup] || nextGroup)
              : 'Cleared Bean Graph type filter'
          );
        });
      });
    }
    document.getElementById('graph-copy-mermaid').addEventListener('click', () => {
      const { nodes, edges } = getVisibleGraph();
      const lines = ['flowchart LR'];
      for (const n of nodes) lines.push('  ' + n.id + '["' + n.id + ' (@' + n.stereotype + ')"]');
      for (const e of edges) lines.push('  ' + e.from + ' -->|' + e.field + '| ' + e.to);
      vscode.postMessage({ type: 'copyMermaid', mermaid: lines.join('\n') });
      announceStatus('Copied Mermaid flowchart to clipboard');
    });
    clearFocusBtn.addEventListener('click', () => {
      viewModeEl.value = 'all'; selectedBeanId = ''; activeLegendGroup = ''; hoveredLegendGroup = '';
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
        const topRow = document.createElement('div'); topRow.className = 'row'; topRow.style.justifyContent = 'space-between';
        const titleCol = document.createElement('div');
        const ht = document.createElement('strong'); ht.textContent = s.appName + '  (' + s.mainClass + ')';
        const hd = document.createElement('div'); hd.className = 'muted'; hd.style.marginTop = '2px';
        hd.textContent = s.beanCount + ' user beans • ' + (s.autoBeanCount || 0) + ' auto-created (' + (s.hasLiveBeans ? 'live' : 'inferred') + ') • ' + s.endpointCount + ' endpoints • :' + s.port + (s.virtualThreads ? ' • ⚡VT' : '');
        titleCol.append(ht, hd);
        const rightBtns = document.createElement('div'); rightBtns.className = 'row';
        if (s.mainUri) {
          const mb = document.createElement('button'); mb.type = 'button'; mb.textContent = 'Open ' + s.mainClass;
          mb.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: s.mainUri, line: s.mainLine }));
          rightBtns.appendChild(mb);
        }
        const originBar = document.createElement('div'); originBar.className = 'sub-pills';
        [
          ['all', 'All (' + (s.beanCount + (s.autoBeanCount || 0)) + ')'],
          ['user', 'User (' + s.beanCount + ')'],
          ['auto', 'Auto (' + (s.autoBeanCount || 0) + ')'],
        ].forEach(([modeKey, lbl]) => {
          const ob = document.createElement('button'); ob.type = 'button'; ob.textContent = lbl;
          if (appMapBeanOrigin === modeKey) ob.className = 'active';
          ob.addEventListener('click', () => { appMapBeanOrigin = modeKey; renderArchWorkspace(); });
          originBar.appendChild(ob);
        });
        rightBtns.appendChild(originBar);
        topRow.append(titleCol, rightBtns);
        hero.appendChild(topRow);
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
          addLayer('Infra & Sidecars (User)', 'var(--orange)', '@Configuration, @Bean & OCI Containers.', [
            ...vizState.layers.infra.map((b) => ({
              label: '@' + b.stereotype + ' ' + b.name,
              onClick: () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line, col: b.col }),
            })),
            ...s.dockerServices.map((ds) => ({
              label: 'Container: ' + ds.name + (ds.ports.length ? ' :' + ds.ports[0] : ''),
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
              { title: 'HTTP Request', desc: 'Client sends reactive request to Spring WebFlux.', code: ep.method + ' ' + ep.fullUrl + (ep.sampleBody ? '\n\n' + ep.sampleBody : '') },
              { title: 'Reactor Netty EventLoop', desc: 'Non-blocking Netty event-loop thread accepts connection (never block with .block()/JDBC here).' },
              { title: 'WebFilter & SecurityWebFilterChain' + (mwItems.length ? ' (' + mwItems.length + ')' : ''), desc: mwItems.length ? 'Ordered middleware pipeline before handler:' : 'Default Spring WebFlux WebFilter chain.', middlewares: mwItems },
              { title: 'DispatcherHandler & Argument Binding', desc: 'Routes to ' + ep.controllerClass + '.' + ep.methodName + '(). ' + paramDesc },
              { title: 'Reactor Mono / Flux Pipeline & Beans', desc: 'Executes reactive publishers across wired beans:', chain: ep.chain },
              { title: 'Reactive Codec / Jackson & Response', desc: 'Non-blocking HTTP message writer streams JSON / SSE back to client.' },
            ]
          : [
              { title: 'HTTP Request', desc: 'Client sends request to Spring Boot.', code: ep.method + ' ' + ep.fullUrl + (ep.sampleBody ? '\n\n' + ep.sampleBody : '') },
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
  
    
    // ==================== WORKSPACE: LIVE JVM RUNTIME INSPECTOR ====================
    let latestJvm = null;
    let jvmLoading = false;
    let jvmFlagCategory = 'all'; // 'all' | 'gc' | 'memory' | 'jit' | 'threads' | 'diagnostics' | 'other'
    let jvmFlagSearch = '';
    let jvmPropSearch = '';
    let jvmHistSearch = '';
    let jvmClSearch = '';
    let jvmCmdOutput = null; // { ok, commandId, pid, capturedAt, output, parsed, filePath, error }
    let jvmCmdRunning = '';
    let jvmCmdViewMode = 'structured'; // 'structured' | 'raw'
    let jvmCmdSearch = '';
    let jvmCmdThreadState = 'ALL';
    let jvmFlagHelpMap = {};
    let threadStateHelpMap = {};
    let jvmMemoryAreaHelpMap = {};
    let jvmViewMode = 'layout'; // 'layout' | 'widgets'
    let tooltipPrefs = { enabled: true, dismissedIds: [], dismissedCategories: [] };
    let jvmHelpPopEl = null;
    let jvmHelpHideTimer = null;
    let jvmHelpAnchorEl = null;
    let jvmHelpTopicId = null;
    let jvmHelpPinned = false;
    let jvmHelpGlobalsBound = false;

    function isNodeInside(container, target) {
      if (!container || !target) return false;
      if (container === target) return true;
      if (typeof container.contains === 'function') return container.contains(target);
      let cur = target;
      while (cur) {
        if (cur === container) return true;
        cur = cur.parentNode || null;
      }
      return false;
    }

    function isTooltipTriggerTarget(target) {
      if (!target) return false;
      if (typeof target.closest === 'function') {
        if (target.closest('.jvm-help-trigger, .jvm-help-badge, #jvm-help-pop')) return true;
      }
      let cur = target;
      while (cur) {
        if (
          cur.id === 'jvm-help-pop' ||
          (cur.classList &&
            (cur.classList.contains('jvm-help-trigger') || cur.classList.contains('jvm-help-badge')))
        ) {
          return true;
        }
        cur = cur.parentNode || null;
      }
      return false;
    }

    function hideJvmHelpPop() {
      if (jvmHelpHideTimer) { clearTimeout(jvmHelpHideTimer); jvmHelpHideTimer = null; }
      jvmHelpPinned = false;
      jvmHelpAnchorEl = null;
      jvmHelpTopicId = null;
      if (jvmHelpPopEl) jvmHelpPopEl.hidden = true;
    }

    function toggleJvmHelpPop(anchorEl, topic) {
      if (
        jvmHelpPopEl &&
        !jvmHelpPopEl.hidden &&
        jvmHelpPinned &&
        jvmHelpTopicId === topic.id &&
        jvmHelpAnchorEl === anchorEl
      ) {
        hideJvmHelpPop();
        return;
      }
      showJvmHelpPop(anchorEl, topic, true);
    }

    function resolveThreadStateHelp(state) {
      if (!tooltipPrefs.enabled) return null;
      if ((tooltipPrefs.dismissedCategories || []).includes('threadState')) return null;
      const key = String(state || '').trim().toUpperCase();
      const entry = threadStateHelpMap[key];
      if (!entry) return null;
      if ((tooltipPrefs.dismissedIds || []).includes(entry.id)) return null;
      return entry;
    }

    function attachThreadStateTooltip(el, state, showBadge, clickToggles) {
      const topic = resolveThreadStateHelp(state);
      if (!topic) return false;
      el.classList.add('jvm-help-trigger');
      if (showBadge) {
        const badge = document.createElement('span');
        badge.className = 'jvm-help-badge';
        badge.textContent = '?';
        badge.title = 'Explain ' + topic.title;
        badge.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        badge.addEventListener('click', (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          toggleJvmHelpPop(badge, topic);
        });
        el.appendChild(badge);
      } else if (clickToggles) {
        el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
        el.addEventListener('click', (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          toggleJvmHelpPop(el, topic);
        });
      }
      el.addEventListener('mouseenter', () => {
        if (!jvmHelpPinned) showJvmHelpPop(el, topic, false);
      });
      el.addEventListener('mouseleave', () => scheduleHideJvmHelpPop());
      return true;
    }

    function resolveJvmFlagHelp(flagNameOrRaw) {
      if (!tooltipPrefs.enabled) return null;
      if ((tooltipPrefs.dismissedCategories || []).includes('jvmFlag')) return null;
      const raw = String(flagNameOrRaw || '').trim();
      if (!raw) return null;
      let key = raw.toLowerCase();
      const xmM = raw.match(/^-?(Xm[xs]|Xss)(?:[0-9]+[kKmMgG]?)?$/);
      if (xmM) key = xmM[1].toLowerCase();
      else {
        const xxM = raw.match(/^(?:-XX:)?[+-]?([A-Za-z0-9_]+)(?:=.*)?$/);
        if (xxM) key = xxM[1].toLowerCase();
        else if (/jdk\.tracePinnedThreads/i.test(raw)) key = 'tracepinnedthreads';
      }
      const entry = jvmFlagHelpMap[key];
      if (!entry) return null;
      if ((tooltipPrefs.dismissedIds || []).includes(entry.id)) return null;
      return entry;
    }

    function ensureJvmHelpPop() {
      if (jvmHelpPopEl) return jvmHelpPopEl;
      jvmHelpPopEl = document.createElement('div');
      jvmHelpPopEl.id = 'jvm-help-pop';
      jvmHelpPopEl.className = 'jvm-help-pop';
      jvmHelpPopEl.setAttribute('role', 'tooltip');
      jvmHelpPopEl.hidden = true;
      jvmHelpPopEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      jvmHelpPopEl.addEventListener('click', (ev) => ev.stopPropagation());
      jvmHelpPopEl.addEventListener('mouseenter', () => {
        if (jvmHelpHideTimer) { clearTimeout(jvmHelpHideTimer); jvmHelpHideTimer = null; }
      });
      jvmHelpPopEl.addEventListener('mouseleave', () => scheduleHideJvmHelpPop());
      document.body.appendChild(jvmHelpPopEl);

      if (!jvmHelpGlobalsBound) {
        jvmHelpGlobalsBound = true;
        document.addEventListener('pointerdown', (ev) => {
          if (!jvmHelpPopEl || jvmHelpPopEl.hidden) return;
          if (isNodeInside(jvmHelpPopEl, ev.target) || isNodeInside(jvmHelpAnchorEl, ev.target)) return;
          hideJvmHelpPop();
        }, true);
        document.addEventListener('keydown', (ev) => {
          if (ev.key === 'Escape' && jvmHelpPopEl && !jvmHelpPopEl.hidden) {
            ev.preventDefault();
            hideJvmHelpPop();
          }
        });
        document.addEventListener('scroll', (ev) => {
          if (!jvmHelpPopEl || jvmHelpPopEl.hidden) return;
          if (isNodeInside(jvmHelpPopEl, ev.target)) return;
          hideJvmHelpPop();
        }, true);
        window.addEventListener('blur', () => hideJvmHelpPop());
      }
      return jvmHelpPopEl;
    }

    function scheduleHideJvmHelpPop() {
      if (jvmHelpPinned) return;
      if (jvmHelpHideTimer) clearTimeout(jvmHelpHideTimer);
      jvmHelpHideTimer = setTimeout(() => {
        if (!jvmHelpPinned) hideJvmHelpPop();
      }, 220);
    }

    function showJvmHelpPop(anchorEl, topic, pin) {
      if (!anchorEl || (typeof anchorEl.isConnected === 'boolean' && !anchorEl.isConnected)) return;
      if (jvmHelpHideTimer) { clearTimeout(jvmHelpHideTimer); jvmHelpHideTimer = null; }
      const pop = ensureJvmHelpPop();
      jvmHelpAnchorEl = anchorEl;
      jvmHelpTopicId = topic.id;
      if (pin) jvmHelpPinned = true;
      pop.textContent = '';

      const head = document.createElement('div');
      head.className = 'jvm-help-pop-head';
      const titleEl = document.createElement('div');
      titleEl.className = 'jvm-help-pop-title';
      titleEl.textContent = topic.title;
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'jvm-help-pop-close';
      closeBtn.setAttribute('aria-label', 'Close help tooltip');
      closeBtn.title = 'Close (Esc)';
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        hideJvmHelpPop();
      });
      head.append(titleEl, closeBtn);

      const sumEl = document.createElement('div');
      sumEl.textContent = topic.summary;
      pop.append(head, sumEl);

      if (topic.tip) {
        const tipEl = document.createElement('div');
        tipEl.className = 'jvm-help-pop-meta';
        tipEl.textContent = 'Tip: ' + topic.tip;
        pop.appendChild(tipEl);
      }
      if (topic.pitfall) {
        const pitEl = document.createElement('div');
        pitEl.className = 'jvm-help-pop-meta';
        pitEl.style.color = 'var(--orange)';
        pitEl.textContent = 'Watch out: ' + topic.pitfall;
        pop.appendChild(pitEl);
      }

      const foot = document.createElement('div');
      foot.className = 'jvm-help-pop-foot';
      const hideBtn = mkPill('✓ I know this — hide', (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        hideJvmHelpPop();
        if (!tooltipPrefs.dismissedIds.includes(topic.id)) {
          tooltipPrefs.dismissedIds = [...tooltipPrefs.dismissedIds, topic.id];
        }
        vscode.postMessage({ type: 'dismissTooltip', topicId: topic.id });
        if (activeSection === 'java') renderJavaWorkspace();
        if (activeSection === 'concurrency' && subView.concurrency === 'live') {
          renderThreadRadarInto(document.getElementById('live-radar-host'));
        }
      }, 'Disable this help tooltip individually');
      const manageBtn = mkPill('Manage', (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        hideJvmHelpPop();
        vscode.postMessage({ type: 'manageTooltips' });
      }, 'Re-enable hidden tooltips');
      foot.append(hideBtn, manageBtn);
      pop.appendChild(foot);

      pop.hidden = false;
      const rect = anchorEl.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const popW = popRect.width > 0 ? popRect.width : 320;
      const popH = popRect.height > 0 ? popRect.height : 160;
      const left = Math.min(Math.max(8, window.innerWidth - popW - 12), Math.max(8, rect.left));
      const top = rect.bottom + popH + 10 < window.innerHeight
        ? Math.max(8, rect.bottom + 6)
        : Math.max(8, Math.min(window.innerHeight - popH - 8, rect.top - popH - 6));
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
    }

    function attachJvmFlagTooltip(el, flagNameOrRaw) {
      const topic = resolveJvmFlagHelp(flagNameOrRaw);
      if (!topic) return false;
      el.classList.add('jvm-help-trigger');
      const badge = document.createElement('span');
      badge.className = 'jvm-help-badge';
      badge.textContent = '?';
      el.appendChild(badge);
      el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      el.addEventListener('mouseenter', () => {
        if (!jvmHelpPinned) showJvmHelpPop(el, topic, false);
      });
      el.addEventListener('mouseleave', () => scheduleHideJvmHelpPop());
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        toggleJvmHelpPop(el, topic);
      });
      return true;
    }

    function resolveJvmMemoryHelp(areaKey) {
      if (!tooltipPrefs.enabled) return null;
      if ((tooltipPrefs.dismissedCategories || []).includes('jvmMemory')) return null;
      const entry = jvmMemoryAreaHelpMap[areaKey];
      if (!entry) return null;
      if ((tooltipPrefs.dismissedIds || []).includes(entry.id)) return null;
      return entry;
    }

    function attachJvmMemoryTooltip(el, areaKey) {
      const topic = resolveJvmMemoryHelp(areaKey);
      if (!topic) return false;
      el.classList.add('jvm-help-trigger');
      const badge = document.createElement('span');
      badge.className = 'jvm-help-badge';
      badge.textContent = '?';
      badge.title = 'Explain ' + topic.title;
      el.appendChild(badge);
      el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      el.addEventListener('mouseenter', () => {
        if (!jvmHelpPinned) showJvmHelpPop(el, topic, false);
      });
      el.addEventListener('mouseleave', () => scheduleHideJvmHelpPop());
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        toggleJvmHelpPop(el, topic);
      });
      return true;
    }

    function mkJvmViewModeToggle() {
      const wrap = document.createElement('div');
      wrap.className = 'jvm-view-toggle';
      wrap.setAttribute('role', 'group');
      wrap.setAttribute('aria-label', 'JVM view mode');
      const layoutBtn = mkPill('Memory Layout', () => {
        if (jvmViewMode === 'layout') return;
        jvmViewMode = 'layout';
        renderJavaWorkspace();
      }, 'Visualize unified JVM Process Memory Layout (Heap, Non-Heap, Off-Heap)');
      const widgetsBtn = mkPill('Widgets', () => {
        if (jvmViewMode === 'widgets') return;
        jvmViewMode = 'widgets';
        renderJavaWorkspace();
      }, 'Show classic individual KPI metric widgets');
      if (jvmViewMode === 'layout') layoutBtn.classList.add('active');
      else widgetsBtn.classList.add('active');
      wrap.append(layoutBtn, widgetsBtn);
      return wrap;
    }

    function renderJvmMemoryLayoutDiagram(j) {
      const mp = j.memoryPulse;
      const pools = j.memoryPools || [];
      const regions = j.heapRegions || [];
      const heapPools = pools.filter((p) => p.area === 'heap');
      const nonHeapPools = pools.filter((p) => p.area === 'nonheap');

      const heapRegion = regions.find((r) => !/metaspace|class space/i.test(r.name));
      const metaRegion = regions.find((r) => /^metaspace/i.test(r.name));
      const ccsRegion = regions.find((r) => /class space/i.test(r.name));
      const metaPool = nonHeapPools.find((p) => /^metaspace$/i.test(p.id));
      const ccsPool = nonHeapPools.find((p) => /compressed class/i.test(p.id));

      const heapUsedMb = mp
        ? mp.heapUsedMb
        : heapRegion && heapRegion.usedKb !== undefined
          ? Number((heapRegion.usedKb / 1024).toFixed(1))
          : 0;
      const heapCommittedMb = mp
        ? mp.heapCommittedMb
        : heapRegion && heapRegion.committedKb !== undefined
          ? Number((heapRegion.committedKb / 1024).toFixed(1))
          : undefined;
      const heapMaxMb = mp && mp.heapMaxMb > 0 ? mp.heapMaxMb : j.maxHeapFlagMb;
      const heapPct =
        mp && mp.heapPct !== undefined
          ? mp.heapPct
          : heapMaxMb
            ? Math.min(100, Math.round((heapUsedMb / heapMaxMb) * 100))
            : undefined;

      const metaUsedMb = metaPool
        ? metaPool.usedMb
        : metaRegion && metaRegion.usedKb !== undefined
          ? Number((metaRegion.usedKb / 1024).toFixed(1))
          : undefined;
      const metaCommittedMb = metaPool
        ? metaPool.committedMb
        : metaRegion && metaRegion.committedKb !== undefined
          ? Number((metaRegion.committedKb / 1024).toFixed(1))
          : undefined;
      const metaMaxMb = metaPool && metaPool.maxMb && metaPool.maxMb > 0
        ? metaPool.maxMb
        : metaRegion && metaRegion.maxKb
          ? Number((metaRegion.maxKb / 1024).toFixed(1))
          : undefined;

      const ccsUsedMb = ccsPool
        ? ccsPool.usedMb
        : ccsRegion && ccsRegion.usedKb !== undefined
          ? Number((ccsRegion.usedKb / 1024).toFixed(1))
          : undefined;
      const ccsCommittedMb = ccsPool
        ? ccsPool.committedMb
        : ccsRegion && ccsRegion.committedKb !== undefined
          ? Number((ccsRegion.committedKb / 1024).toFixed(1))
          : undefined;
      const ccsMaxMb = ccsPool && ccsPool.maxMb && ccsPool.maxMb > 0
        ? ccsPool.maxMb
        : ccsRegion && ccsRegion.maxKb
          ? Number((ccsRegion.maxKb / 1024).toFixed(1))
          : undefined;

      const ccUsedKb = (j.codeCache || []).reduce((acc, p) => acc + (p.usedKb || 0), 0);
      const ccSizeKb = (j.codeCache || []).reduce((acc, p) => acc + (p.sizeKb || 0), 0);
      const ccUsedMb = ccUsedKb > 0 ? Number((ccUsedKb / 1024).toFixed(1)) : undefined;
      const ccSizeMb = ccSizeKb > 0 ? Number((ccSizeKb / 1024).toFixed(1)) : undefined;

      const stackKb = j.threadStackSizeKb || 1024;
      const threadEstMb =
        j.liveThreadCount !== undefined ? Number(((j.liveThreadCount * stackKb) / 1024).toFixed(1)) : undefined;
      const directBufMb = (j.bufferPools || []).reduce((acc, b) => acc + (b.usedMb || 0), 0);
      const directBufCount = (j.bufferPools || []).reduce((acc, b) => acc + (b.count || 0), 0);

      const estProcessMb = Number(
        (heapUsedMb + (metaUsedMb || 0) + (ccUsedMb || 0) + (threadEstMb || 0) + directBufMb).toFixed(1)
      );
      const nmtTotalCommittedMb =
        j.nativeMemory && j.nativeMemory.enabled && j.nativeMemory.totalCommittedKb
          ? Number((j.nativeMemory.totalCommittedKb / 1024).toFixed(1))
          : undefined;

      const shell = document.createElement('div');
      shell.className = 'card jvm-mem-blueprint';

      // Process Header
      const header = document.createElement('div');
      header.className = 'jvm-mem-bp-head';
      const titleLeft = document.createElement('div');
      titleLeft.className = 'row';
      const h = document.createElement('h3');
      h.textContent = 'JVM Process Memory Layout';
      const totBadge = document.createElement('span');
      totBadge.className = 'pill mono';
      totBadge.style.cursor = 'default';
      totBadge.textContent = nmtTotalCommittedMb
        ? 'NMT Committed: ' + nmtTotalCommittedMb + ' MB'
        : 'Active Footprint: ~' + estProcessMb + ' MB';
      titleLeft.append(h, totBadge);
      if (mp && mp.processCpuPct !== undefined) {
        const cpuB = document.createElement('span');
        cpuB.className = 'pill mono';
        cpuB.style.cursor = 'default';
        cpuB.textContent = 'CPU ' + mp.processCpuPct + '%';
        titleLeft.appendChild(cpuB);
      }
      header.append(titleLeft, mkJvmViewModeToggle());
      shell.appendChild(header);

      // Proportional Process Memory Bar
      const segments = [
        { label: 'Java Heap', mb: heapUsedMb, color: 'var(--green)' },
        { label: 'Metaspace', mb: metaUsedMb || 0, color: 'var(--purple)' },
        { label: 'JIT CodeCache', mb: ccUsedMb || 0, color: 'var(--cyan)' },
        { label: 'Thread Stacks (est)', mb: threadEstMb || 0, color: 'var(--gold)' },
        { label: 'NIO Buffers', mb: directBufMb || 0, color: 'var(--orange)' },
      ].filter((s) => s.mb > 0);
      const segTotal = segments.reduce((a, b) => a + b.mb, 0);
      if (segTotal > 0) {
        const fpBar = document.createElement('div');
        fpBar.className = 'jvm-mem-footprint-bar';
        fpBar.setAttribute('role', 'img');
        fpBar.setAttribute('aria-label', 'Proportional JVM memory footprint across Heap, Metaspace, CodeCache, Thread Stacks, and NIO Buffers');
        for (const seg of segments) {
          const d = document.createElement('div');
          d.style.width = Math.max(2, (seg.mb / segTotal) * 100) + '%';
          d.style.background = seg.color;
          d.title = seg.label + ': ' + seg.mb + ' MB (' + Math.round((seg.mb / segTotal) * 100) + '%)';
          fpBar.appendChild(d);
        }
        const legend = document.createElement('div');
        legend.className = 'jvm-mem-legend';
        for (const seg of segments) {
          const item = document.createElement('span');
          item.className = 'jvm-mem-leg-item';
          const dot = document.createElement('span');
          dot.className = 'jvm-mem-dot';
          dot.style.background = seg.color;
          item.append(dot, document.createTextNode(seg.label + ' ' + seg.mb + ' MB'));
          legend.appendChild(item);
        }
        shell.append(fpBar, legend);
      }

      const mkBox = (opts) => {
        const box = document.createElement('div');
        box.className = 'jvm-mem-box' + (opts.onClick ? ' is-clickable' : '');
        if (opts.accent) box.style.borderTopColor = opts.accent;
        if (opts.onClick) {
          box.tabIndex = 0;
          box.setAttribute('role', 'button');
          box.addEventListener('click', (ev) => {
            if (isTooltipTriggerTarget(ev && ev.target)) return;
            hideJvmHelpPop();
            opts.onClick();
          });
          box.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              hideJvmHelpPop();
              opts.onClick();
            }
          });
        }
        const top = document.createElement('div');
        top.className = 'jvm-mem-box-head';
        const lbl = document.createElement('span');
        lbl.className = 'jvm-mem-box-title';
        lbl.textContent = opts.title;
        if (opts.helpKey) attachJvmMemoryTooltip(lbl, opts.helpKey);
        top.appendChild(lbl);
        if (opts.tag) {
          const tg = document.createElement('span');
          tg.className = 'muted mono';
          tg.style.fontSize = '10.5px';
          tg.textContent = opts.tag;
          top.appendChild(tg);
        }
        box.appendChild(top);

        const val = document.createElement('div');
        val.className = 'jvm-mem-box-val mono';
        val.textContent = opts.value;
        box.appendChild(val);

        if (opts.sub) {
          const sub = document.createElement('div');
          sub.className = 'jvm-mem-box-sub muted';
          sub.textContent = opts.sub;
          box.appendChild(sub);
        }
        if (opts.pct !== undefined) {
          box.appendChild(mkJvmMeterBar(opts.pct, opts.barColor));
        }
        return box;
      };

      // ==================== TIER 1: JAVA HEAP ====================
      const heapTier = document.createElement('div');
      heapTier.className = 'jvm-mem-tier tier-heap';
      const heapHead = document.createElement('div');
      heapHead.className = 'jvm-mem-tier-head';
      const heapTitle = document.createElement('span');
      heapTitle.className = 'jvm-mem-tier-title';
      heapTitle.textContent = 'JAVA HEAP' + (j.gcAlgorithm ? ' (' + j.gcAlgorithm + ')' : '');
      attachJvmMemoryTooltip(heapTitle, 'heap');
      const heapStats = document.createElement('span');
      heapStats.className = 'mono';
      heapStats.style.fontSize = '12px';
      heapStats.textContent =
        heapUsedMb + ' MB used' +
        (heapCommittedMb !== undefined ? '  •  ' + heapCommittedMb + ' MB committed' : '') +
        (heapMaxMb ? '  •  ' + heapMaxMb + ' MB max' : '') +
        (heapPct !== undefined ? '  (' + heapPct + '%)' : '');
      heapHead.append(heapTitle, heapStats);
      heapTier.appendChild(heapHead);
      if (heapPct !== undefined) heapTier.appendChild(mkJvmMeterBar(heapPct));

      const heapGrid = document.createElement('div');
      heapGrid.className = 'jvm-mem-grid';
      if (heapPools.length > 0) {
        for (const p of heapPools) {
          const isOld = /old|tenured/i.test(p.id);
          const isYoung = /eden|survivor|young/i.test(p.id);
          const helpKey = isOld ? 'old' : isYoung ? 'young' : 'heap';
          heapGrid.appendChild(
            mkBox({
              title: p.id,
              helpKey,
              tag: p.usedPct !== undefined ? p.usedPct + '%' : undefined,
              value: p.usedMb + ' MB' + (p.maxMb && p.maxMb > 0 ? ' / ' + p.maxMb + ' MB' : ''),
              sub: p.committedMb !== undefined ? 'Committed: ' + p.committedMb + ' MB' : 'GC-managed heap space',
              pct: p.usedPct,
              accent: isOld ? 'var(--orange)' : 'var(--green)',
              onClick: () => { subView.java = 'memory'; histogramLoading = true; vscode.postMessage({ type: 'captureHistogram' }); renderJavaWorkspace(); },
            })
          );
        }
      } else if (heapRegion) {
        heapGrid.appendChild(
          mkBox({
            title: heapRegion.name,
            helpKey: 'heap',
            tag: heapPct !== undefined ? heapPct + '%' : undefined,
            value: formatKb(heapRegion.usedKb) + (heapMaxMb ? ' / ' + heapMaxMb + ' MB' : ''),
            sub: 'Committed: ' + formatKb(heapRegion.committedKb) + ' • Click to capture Heap Histogram',
            pct: heapPct,
            accent: 'var(--green)',
            onClick: () => { subView.java = 'memory'; histogramLoading = true; vscode.postMessage({ type: 'captureHistogram' }); renderJavaWorkspace(); },
          })
        );
      } else {
        heapGrid.appendChild(
          mkBox({
            title: 'Heap Space',
            helpKey: 'heap',
            value: heapUsedMb + ' MB' + (heapMaxMb ? ' / ' + heapMaxMb + ' MB' : ''),
            sub: 'Click to inspect Heap Class Histogram',
            pct: heapPct,
            accent: 'var(--green)',
            onClick: () => { subView.java = 'memory'; histogramLoading = true; vscode.postMessage({ type: 'captureHistogram' }); renderJavaWorkspace(); },
          })
        );
      }
      heapTier.appendChild(heapGrid);

      const gcFooter = document.createElement('div');
      gcFooter.className = 'jvm-mem-tier-foot muted mono';
      gcFooter.textContent = [
        j.gcAlgorithm ? 'Collector: ' + j.gcAlgorithm : '',
        mp && mp.gcPauseCount !== undefined ? 'GC Pauses: ' + mp.gcPauseCount + ' (max ' + (mp.gcPauseMaxMs || 0) + ' ms, total ' + (mp.gcPauseTotalSec || 0) + 's)' : '',
        j.initialHeapFlagMb ? '-Xms ' + j.initialHeapFlagMb + ' MB' : '',
        j.maxHeapFlagMb ? '-Xmx ' + j.maxHeapFlagMb + ' MB' : '',
      ].filter(Boolean).join('  •  ');
      if (gcFooter.textContent) heapTier.appendChild(gcFooter);
      shell.appendChild(heapTier);

      // ==================== TIER 2: NON-HEAP (METASPACE & JIT) ====================
      const nonHeapTier = document.createElement('div');
      nonHeapTier.className = 'jvm-mem-tier tier-nonheap';
      const nhHead = document.createElement('div');
      nhHead.className = 'jvm-mem-tier-head';
      const nhTitle = document.createElement('span');
      nhTitle.className = 'jvm-mem-tier-title';
      nhTitle.textContent = 'NON-HEAP (CLASS METADATA & JIT COMPILER)';
      const nhStats = document.createElement('span');
      nhStats.className = 'mono muted';
      nhStats.style.fontSize = '12px';
      nhStats.textContent =
        (mp ? 'Non-Heap Used: ' + mp.nonHeapUsedMb + ' MB  •  ' : '') +
        (j.totalLoadedClasses !== undefined ? j.totalLoadedClasses.toLocaleString() + ' loaded classes' : '');
      nhHead.append(nhTitle, nhStats);
      nonHeapTier.appendChild(nhHead);

      const nhGrid = document.createElement('div');
      nhGrid.className = 'jvm-mem-grid';

      // Metaspace Box
      const metaPct = metaUsedMb !== undefined && metaMaxMb ? Math.min(100, Math.round((metaUsedMb / metaMaxMb) * 100)) : undefined;
      nhGrid.appendChild(
        mkBox({
          title: 'Metaspace',
          helpKey: 'metaspace',
          tag: j.classLoaders ? j.classLoaders.length + ' loaders' : undefined,
          value: metaUsedMb !== undefined ? metaUsedMb + ' MB' + (metaMaxMb ? ' / ' + metaMaxMb + ' MB' : '') : '—',
          sub:
            (metaCommittedMb !== undefined ? 'Committed: ' + metaCommittedMb + ' MB' : 'Native class metadata') +
            (j.totalLoadedClasses !== undefined ? ' • ' + j.totalLoadedClasses.toLocaleString() + ' classes' : ''),
          pct: metaPct,
          barColor: 'var(--purple)',
          accent: 'var(--purple)',
          onClick: () => {
            subView.java = 'runtime';
            renderJavaWorkspace();
            vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'runtime' });
          },
        })
      );

      // Compressed Class Space Box
      const ccsPct = ccsUsedMb !== undefined && ccsMaxMb ? Math.min(100, Math.round((ccsUsedMb / ccsMaxMb) * 100)) : undefined;
      nhGrid.appendChild(
        mkBox({
          title: 'Compressed Class Space',
          helpKey: 'compressedClass',
          tag: ccsPct !== undefined ? ccsPct + '%' : undefined,
          value: ccsUsedMb !== undefined ? ccsUsedMb + ' MB' + (ccsMaxMb ? ' / ' + ccsMaxMb + ' MB' : '') : '—',
          sub: ccsCommittedMb !== undefined ? 'Committed: ' + ccsCommittedMb + ' MB' : '32-bit Klass pointers',
          pct: ccsPct,
          barColor: 'var(--purple)',
          accent: 'var(--purple)',
          onClick: () => {
            subView.java = 'runtime';
            renderJavaWorkspace();
            vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'runtime' });
          },
        })
      );

      // JIT CodeCache Box
      const ccPct = ccUsedKb > 0 && ccSizeKb > 0 ? Math.min(100, Number(((ccUsedKb / ccSizeKb) * 100).toFixed(1))) : undefined;
      const ccSummary = (j.codeCache || [])
        .map((p) => p.name.replace(' nmethods', '') + ': ' + formatKb(p.usedKb))
        .join(' • ');
      nhGrid.appendChild(
        mkBox({
          title: 'JIT CodeCache',
          helpKey: 'codeCache',
          tag: ccPct !== undefined ? ccPct + '%' : undefined,
          value: ccUsedMb !== undefined ? ccUsedMb + ' MB' + (ccSizeMb ? ' / ' + ccSizeMb + ' MB' : '') : '—',
          sub: ccSummary || 'C1/C2 compiled native code',
          pct: ccPct,
          barColor: 'var(--cyan)',
          accent: 'var(--cyan)',
          onClick: () => {
            subView.java = 'runtime';
            renderJavaWorkspace();
            vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'runtime' });
          },
        })
      );

      nonHeapTier.appendChild(nhGrid);
      shell.appendChild(nonHeapTier);

      // ==================== TIER 3: OFF-HEAP / NATIVE MEMORY ====================
      const offTier = document.createElement('div');
      offTier.className = 'jvm-mem-tier tier-offheap';
      const offHead = document.createElement('div');
      offHead.className = 'jvm-mem-tier-head';
      const offTitle = document.createElement('span');
      offTitle.className = 'jvm-mem-tier-title';
      offTitle.textContent = 'OFF-HEAP / NATIVE OS MEMORY';
      attachJvmMemoryTooltip(offTitle, 'nativeMemory');
      const offStats = document.createElement('span');
      offStats.className = 'mono muted';
      offStats.style.fontSize = '12px';
      offStats.textContent = nmtTotalCommittedMb
        ? 'NMT Total Committed: ' + nmtTotalCommittedMb + ' MB'
        : 'Outside -Xmx (counts toward container RSS)';
      offHead.append(offTitle, offStats);
      offTier.appendChild(offHead);

      const offGrid = document.createElement('div');
      offGrid.className = 'jvm-mem-grid';

      // Thread Stacks Box
      offGrid.appendChild(
        mkBox({
          title: 'Thread Stacks',
          helpKey: 'threadStacks',
          tag: j.liveThreadCount !== undefined ? j.liveThreadCount + ' live' : undefined,
          value: threadEstMb !== undefined ? '~' + threadEstMb + ' MB' : (j.liveThreadCount !== undefined ? j.liveThreadCount + ' threads' : '—'),
          sub:
            (j.daemonThreadCount !== undefined ? j.daemonThreadCount + ' daemon • peak ' + (j.peakThreadCount ?? '?') + ' • ' : '') +
            '-Xss ' + formatKb(stackKb) + '/thread',
          accent: 'var(--gold)',
          onClick: () => { subView.concurrency = 'live'; selectSection('concurrency', false, false); },
        })
      );

      // NIO Direct Buffers Box
      offGrid.appendChild(
        mkBox({
          title: 'NIO Direct & Mapped Buffers',
          helpKey: 'directBuffers',
          tag: directBufCount ? directBufCount + ' buffers' : undefined,
          value: directBufMb > 0 ? directBufMb.toFixed(2) + ' MB' : '0 MB',
          sub: 'Netty / WebFlux / gRPC off-heap I/O buffers',
          accent: 'var(--orange)',
        })
      );

      // NMT / Native Subsystems Box
      const nmtTop = (j.nativeMemory && j.nativeMemory.enabled ? j.nativeMemory.categories || [] : [])
        .filter((c) => !/java heap/i.test(c.category))
        .slice(0, 3)
        .map((c) => c.category + ': ' + formatKb(c.committedKb))
        .join(' • ');
      offGrid.appendChild(
        mkBox({
          title: 'Native Subsystems (NMT)',
          helpKey: 'nativeMemory',
          tag: j.nativeMemory && j.nativeMemory.enabled ? 'NMT ON' : 'NMT OFF',
          value: nmtTotalCommittedMb ? nmtTotalCommittedMb + ' MB committed' : 'Not enabled',
          sub: nmtTop || 'Add -XX:NativeMemoryTracking=summary for exact RSS breakdown',
          accent: 'var(--cyan)',
          onClick: () => { subView.java = 'memory'; renderJavaWorkspace(); },
        })
      );

      offTier.appendChild(offGrid);
      shell.appendChild(offTier);

      return shell;
    }

    const JVM_JCMD_PRESETS = [
      { id: 'GC.heap_info', label: 'GC.heap_info', desc: 'Live Heap & Metaspace layout' },
      { id: 'VM.info', label: 'VM.info', desc: 'Full JVM, OS, CPU & container cgroups' },
      { id: 'VM.metaspace', label: 'VM.metaspace', desc: 'Metaspace arenas & chunks' },
      { id: 'VM.classloader_stats', label: 'VM.classloader_stats', desc: 'Loaded ClassLoaders' },
      { id: 'Compiler.codecache', label: 'Compiler.codecache', desc: 'JIT CodeCache pools' },
      { id: 'Compiler.queue', label: 'Compiler.queue', desc: 'Pending C1/C2 compile queue' },
      { id: 'VM.native_memory', label: 'VM.native_memory', desc: 'Native Memory Tracking (NMT)' },
      { id: 'VM.flags', label: 'VM.flags -all', desc: 'All ergonomic & set VM flags' },
      { id: 'Thread.print', label: 'Thread.print -l', desc: 'Thread dump with locks' },
      { id: 'GC.class_histogram', label: 'GC.class_histogram', desc: 'Live heap object histogram' },
    ];

    function formatJvmUptime(sec) {
      if (sec === undefined || sec === null) return '—';
      const s = Math.max(0, Math.floor(sec));
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      const r = s % 60;
      if (d > 0) return d + 'd ' + h + 'h ' + m + 'm';
      if (h > 0) return h + 'h ' + m + 'm ' + r + 's';
      if (m > 0) return m + 'm ' + r + 's';
      return r + 's';
    }

    function formatKb(kb) {
      if (kb === undefined || kb === null) return '—';
      if (kb >= 1024 * 1024) return (kb / (1024 * 1024)).toFixed(2) + ' GB';
      if (kb >= 1024) return (kb / 1024).toFixed(1) + ' MB';
      return kb + ' KB';
    }

    function decodeJvmType(raw) {
      const s = String(raw || '').trim();
      let dims = 0;
      let i = 0;
      while (i < s.length && s[i] === '[') { dims++; i++; }
      if (dims === 0) return s;
      const rest = s.slice(i);
      const suffix = '[]'.repeat(dims);
      const prims = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean' };
      if (rest.length === 1 && prims[rest]) return prims[rest] + suffix;
      if (rest.startsWith('L') && rest.endsWith(';')) return rest.slice(1, -1) + suffix;
      return s;
    }

    function mkJvmMeterBar(pct, color) {
      const track = document.createElement('div');
      track.style.cssText = 'height:8px;border-radius:999px;background:color-mix(in srgb, var(--border) 60%, transparent);overflow:hidden;margin-top:6px;';
      const fill = document.createElement('div');
      const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
      fill.style.cssText = 'height:100%;width:' + clamped + '%;background:' + (color || (clamped >= 85 ? 'var(--red)' : clamped >= 70 ? 'var(--orange)' : 'var(--green)')) + ';transition:width 200ms ease;';
      track.appendChild(fill);
      return track;
    }

    function mkJvmKpi(label, val, subText, color) {
      const card = document.createElement('div');
      card.className = 'metric-card';
      const k = document.createElement('div');
      k.className = 'k';
      k.textContent = label;
      const v = document.createElement('div');
      v.className = 'v';
      v.textContent = String(val);
      if (color) v.style.color = color;
      card.append(k, v);
      if (subText) {
        const sub = document.createElement('div');
        sub.className = 'muted';
        sub.style.cssText = 'font-size:11px;margin-top:3px;';
        sub.textContent = subText;
        card.appendChild(sub);
      }
      return card;
    }

    function requestJvmRefresh() {
      jvmLoading = true;
      renderJavaWorkspace();
      vscode.postMessage({ type: 'refreshJvm' });
    }

    function renderJavaWorkspace() {
      const validSubs = ['overview', 'memory', 'flags', 'runtime', 'jcmd'];
      if (!validSubs.includes(subView.java)) subView.java = 'overview';

      const j = latestJvm;
      const pidTag = j && j.online && j.pid ? ' (PID ' + j.pid + ')' : '';
      const flagCnt = j && j.flags ? j.flags.length : 0;
      const clCnt = j && j.classLoaders ? j.classLoaders.length : 0;

      renderSubBar('java-sub-bar', 'java', [
        { key: 'overview', label: 'JVM Overview' + pidTag, icon: 'cpu' },
        { key: 'memory', label: 'Heap, GC & Native Memory', icon: 'layers' },
        { key: 'flags', label: 'Flags & System Props' + (flagCnt ? ' (' + flagCnt + ')' : ''), icon: 'sliders' },
        { key: 'runtime', label: 'ClassLoaders & JIT' + (clCnt ? ' (' + clCnt + ')' : ''), icon: 'zap' },
        { key: 'jcmd', label: 'jcmd Console', icon: 'terminal' },
      ]);

      const body = document.getElementById('java-body');
      if (!body) return;
      body.textContent = '';

      // Top JVM Action & Identity Strip
      const topCard = document.createElement('div');
      topCard.className = 'card';
      const topRow = document.createElement('div');
      topRow.className = 'row';
      topRow.style.justifyContent = 'space-between';

      const idWrap = document.createElement('div');
      idWrap.className = 'row';
      if (j && j.online) {
        idWrap.appendChild(makeStatusBadge('JVM ONLINE', 'ok'));
        if (j.availableJvms && j.availableJvms.length > 1) {
          const jvmSel = document.createElement('select');
          jvmSel.setAttribute('aria-label', 'Select running workspace JVM');
          jvmSel.title = 'Switch between running JVMs in this workspace';
          for (const avail of j.availableJvms) {
            const opt = document.createElement('option');
            opt.value = avail.pid;
            const shortCmd = (avail.cmd || '').split(/\s+/)[0].split('.').pop() || avail.cmd;
            opt.textContent = 'PID ' + avail.pid + (shortCmd ? ' • ' + shortCmd : '');
            if (avail.pid === j.pid) opt.selected = true;
            jvmSel.appendChild(opt);
          }
          jvmSel.addEventListener('change', () => {
            jvmLoading = true;
            latestHistogram = null;
            histogramLoading = false;
            vscode.postMessage({ type: 'selectJvmPid', pid: jvmSel.value });
            renderJavaWorkspace();
          });
          idWrap.appendChild(jvmSel);
        }
        const meta = document.createElement('span');
        meta.className = 'mono';
        meta.style.fontWeight = '600';
        meta.textContent =
          (j.pid ? 'PID ' + j.pid : 'Actuator JVM') +
          (j.jdkVersion ? ' • JDK ' + j.jdkVersion : '') +
          (j.gcAlgorithm ? ' • ' + j.gcAlgorithm : '') +
          (j.uptimeSec !== undefined ? ' • up ' + formatJvmUptime(j.uptimeSec) : '');
        idWrap.appendChild(meta);
        const srcBadge = document.createElement('span');
        srcBadge.className = 'pill';
        srcBadge.style.cursor = 'default';
        srcBadge.textContent = j.source + ' @ ' + j.fetchedAt;
        idWrap.appendChild(srcBadge);
      } else {
        idWrap.appendChild(makeStatusBadge(jvmLoading ? 'PROBING JVM…' : 'JVM OFFLINE', 'warn'));
        const offlineNote = document.createElement('span');
        offlineNote.className = 'muted';
        const cfgJava = vizState && vizState.dependencies && vizState.dependencies.javaVersion ? ' (Project Java ' + vizState.dependencies.javaVersion + ')' : '';
        offlineNote.textContent = 'No running JVM detected for this window' + cfgJava;
        idWrap.appendChild(offlineNote);
      }

      const actions = document.createElement('div');
      actions.className = 'row';
      actions.appendChild(mkLiveWatchControls());
      const refBtn = mkPill(jvmLoading ? 'Refreshing…' : 'Refresh JVM', () => requestJvmRefresh(), 'Re-query live JVM via jcmd and Actuator', 'refresh');
      refBtn.className = 'primary';
      actions.appendChild(refBtn);

      if (j && j.online) {
        actions.appendChild(
          mkPill(histogramLoading ? 'Capturing…' : 'Heap Histogram', () => {
            subView.java = 'memory';
            histogramLoading = true;
            vscode.postMessage({ type: 'captureHistogram' });
            renderJavaWorkspace();
          }, 'Run jcmd GC.class_histogram', 'layers')
        );
        actions.appendChild(
          mkPill('Run GC', () => vscode.postMessage({ type: 'triggerJvmGc' }), 'Trigger jcmd GC.run (confirmation required)', 'zap')
        );
        actions.appendChild(
          mkPill('Live Threads', () => {
            subView.concurrency = 'live';
            selectSection('concurrency', false, false);
          }, 'Inspect live threads, virtual threads, and JFR pinning', 'activity')
        );
      } else {
        actions.appendChild(
          mkPill('Start Spring App', () => vscode.postMessage({ type: 'runSpringApp' }), 'Launch Spring Boot application in this workspace', 'play')
        );
      }

      topRow.append(idWrap, actions);
      topCard.appendChild(topRow);
      if (j && j.online && (j.vmName || j.javaCommand)) {
        const subLine = document.createElement('div');
        subLine.className = 'muted mono';
        subLine.style.cssText = 'margin-top:6px;font-size:11.5px;';
        subLine.textContent = [j.vmName, j.vmVendor, j.javaCommand ? 'Main: ' + j.javaCommand : ''].filter(Boolean).join('  •  ');
        topCard.appendChild(subLine);
      }
      body.appendChild(topCard);

      if (!j || !j.online) {
        const emptyCard = document.createElement('div');
        emptyCard.className = 'card stack';
        const h = document.createElement('h3');
        h.textContent = 'Live JVM Runtime Inspector';
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent =
          (j && j.error) ||
          'Start your Spring Boot application in this workspace (terminal, debugger, or Services sidebar), then click Refresh JVM to inspect live Heap/Metaspace regions, GC pauses, Heap Class Histogram, Native Memory (NMT), VM Flags, System Properties, ClassLoaders, JIT CodeCache, and interactive jcmd diagnostics.';
        emptyCard.append(h, p);
        body.appendChild(emptyCard);
        return;
      }

      if (subView.java === 'overview') {
        renderJvmOverview(body, j);
      } else if (subView.java === 'memory') {
        renderJvmMemory(body, j);
      } else if (subView.java === 'flags') {
        renderJvmFlagsAndProps(body, j);
      } else if (subView.java === 'runtime') {
        renderJvmRuntime(body, j);
      } else if (subView.java === 'jcmd') {
        renderJvmJcmdConsole(body, j);
      }
    }

    function renderJvmOverview(body, j) {
      const mp = j.memoryPulse;
      const heapRegion = (j.heapRegions || []).find((r) => !/metaspace|class space/i.test(r.name));
      const metaRegion = (j.heapRegions || []).find((r) => /metaspace/i.test(r.name));

      const heapUsedLabel = mp
        ? mp.heapUsedMb + ' / ' + mp.heapMaxMb + ' MB'
        : heapRegion && heapRegion.usedKb !== undefined
          ? formatKb(heapRegion.usedKb) + (j.maxHeapFlagMb ? ' / ' + j.maxHeapFlagMb + ' MB' : '')
          : '—';
      const heapPct = mp
        ? mp.heapPct
        : heapRegion && heapRegion.usedKb && j.maxHeapFlagMb
          ? Math.round((heapRegion.usedKb / (j.maxHeapFlagMb * 1024)) * 100)
          : undefined;
      const metaLabel = mp
        ? mp.nonHeapUsedMb + ' MB'
        : metaRegion && metaRegion.usedKb !== undefined
          ? formatKb(metaRegion.usedKb)
          : '—';

      const kpiGrid = document.createElement('div');
      kpiGrid.className = 'metrics-grid';

      const heapDelta = formatSeriesDelta(liveMetricHistory.map((s) => s.heapUsedMb), ' MB', 1);
      const heapCard = mkJvmKpi(
        'Heap Memory' + (heapDelta ? ' (' + heapDelta + ')' : ''),
        heapUsedLabel,
        heapPct !== undefined ? heapPct + '% used' + (mp ? ' • committed ' + mp.heapCommittedMb + ' MB' : '') : (j.maxHeapFlagMb ? '-Xmx ' + j.maxHeapFlagMb + ' MB' : 'Live via jcmd'),
        heapPct !== undefined && heapPct >= 85 ? 'var(--red)' : heapPct !== undefined && heapPct >= 70 ? 'var(--orange)' : 'var(--green)'
      );
      if (heapPct !== undefined) heapCard.appendChild(mkJvmMeterBar(heapPct));
      const heapSpark = mkSparklineSvg(
        liveMetricHistory.map((s) => s.heapPct),
        { label: 'Heap usage', unit: '%', color: heapPct !== undefined && heapPct >= 85 ? 'var(--red)' : 'var(--green)', min: 0, max: 100 }
      );
      if (heapSpark) heapCard.appendChild(heapSpark);
      heapCard.style.cursor = 'pointer';
      heapCard.title = 'Open Heap, GC & Native Memory layout';
      heapCard.addEventListener('click', () => {
        subView.java = 'memory';
        renderJavaWorkspace();
        vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'memory' });
      });
      kpiGrid.appendChild(heapCard);

      const metaCard = mkJvmKpi(
        'Non-Heap / Metaspace',
        metaLabel,
        metaRegion && metaRegion.committedKb ? 'committed ' + formatKb(metaRegion.committedKb) : 'Metaspace + CodeCache',
        'var(--purple)'
      );
      const metaSpark = mkSparklineSvg(
        liveMetricHistory.map((s) => s.nonHeapUsedMb),
        { label: 'Non-Heap usage', unit: ' MB', color: 'var(--purple)' }
      );
      if (metaSpark) metaCard.appendChild(metaSpark);
      metaCard.style.cursor = 'pointer';
      metaCard.title = 'Open Heap, GC & Native Memory layout';
      metaCard.addEventListener('click', () => {
        subView.java = 'memory';
        renderJavaWorkspace();
        vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'memory' });
      });
      kpiGrid.appendChild(metaCard);

      const cpuCard = mkJvmKpi(
        'Process CPU',
        mp && mp.processCpuPct !== undefined ? mp.processCpuPct + '%' : '—',
        mp && mp.systemCpuPct !== undefined ? 'System CPU: ' + mp.systemCpuPct + '%' : 'Expose Actuator /metrics for CPU',
        mp && mp.processCpuPct >= 80 ? 'var(--red)' : 'var(--cyan)'
      );
      const cpuSpark = mkSparklineSvg(
        liveMetricHistory.map((s) => s.processCpuPct),
        { label: 'Process CPU', unit: '%', color: 'var(--cyan)', min: 0, max: 100 }
      );
      if (cpuSpark) cpuCard.appendChild(cpuSpark);
      kpiGrid.appendChild(cpuCard);

      const gcDelta = formatSeriesDelta(liveMetricHistory.map((s) => s.gcPauseCount), '', 0);
      const gcCard = mkJvmKpi(
        'GC (' + (j.gcAlgorithm || 'Default') + ')' + (gcDelta ? ' (' + gcDelta + ')' : ''),
        mp && mp.gcPauseCount !== undefined ? mp.gcPauseCount + ' pauses' : (j.gcAlgorithm || 'Active'),
        mp && mp.gcPauseMaxMs !== undefined ? 'max ' + mp.gcPauseMaxMs + ' ms • total ' + (mp.gcPauseTotalSec || 0) + 's' : 'Inspect Heap, GC & Memory tab',
        mp && mp.gcPauseMaxMs >= 200 ? 'var(--orange)' : 'var(--blue)'
      );
      gcCard.style.cursor = 'pointer';
      gcCard.title = 'Open Heap, GC & Native Memory';
      gcCard.addEventListener('click', () => {
        subView.java = 'memory';
        renderJavaWorkspace();
        vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'memory' });
      });
      kpiGrid.appendChild(gcCard);

      const threadDelta = formatSeriesDelta(liveMetricHistory.map((s) => s.liveThreads), '', 0);
      const threadCard = mkJvmKpi(
        'Live Threads' + (threadDelta ? ' (' + threadDelta + ')' : ''),
        j.liveThreadCount !== undefined ? String(j.liveThreadCount) : '—',
        j.daemonThreadCount !== undefined ? j.daemonThreadCount + ' daemon • peak ' + (j.peakThreadCount ?? '?') : 'Open Concurrency → Live Threads',
        'var(--gold)'
      );
      const threadSpark = mkSparklineSvg(
        liveMetricHistory.map((s) => s.liveThreads),
        { label: 'Live threads', unit: '', color: 'var(--gold)' }
      );
      if (threadSpark) threadCard.appendChild(threadSpark);
      threadCard.style.cursor = 'pointer';
      threadCard.title = 'Open Concurrency → Live Threads';
      threadCard.addEventListener('click', () => { subView.concurrency = 'live'; selectSection('concurrency', false, false); });
      kpiGrid.appendChild(threadCard);

      const clsCard = mkJvmKpi(
        'Loaded Classes',
        j.totalLoadedClasses !== undefined ? j.totalLoadedClasses.toLocaleString() : '—',
        (j.classLoaders ? j.classLoaders.length + ' ClassLoaders' : '') + (j.unloadedClasses ? ' • ' + j.unloadedClasses + ' unloaded' : ''),
        'var(--blue)'
      );
      clsCard.style.cursor = 'pointer';
      clsCard.title = 'Open ClassLoaders & JIT';
      clsCard.addEventListener('click', () => {
        subView.java = 'runtime';
        renderJavaWorkspace();
        vscode.postMessage({ type: 'sectionChanged', section: 'java', sub: 'runtime' });
      });
      kpiGrid.appendChild(clsCard);

      body.appendChild(kpiGrid);

      if (liveMetricHistory.length >= 2) {
        const streamMeta = document.createElement('div');
        streamMeta.className = 'live-stream-strip';
        const firstTs = liveMetricHistory[0].fetchedAt || '';
        const lastTs = liveMetricHistory[liveMetricHistory.length - 1].fetchedAt || '';
        const info = document.createElement('span');
        info.className = 'muted mono';
        info.textContent =
          'Live telemetry window: ' + liveMetricHistory.length + ' samples' +
          (firstTs && lastTs ? ' (' + firstTs + ' → ' + lastTs + ')' : '') +
          (liveWatchEnabled ? ' • polling every ' + Math.round(liveWatchIntervalMs / 1000) + 's' : ' • paused');
        const clearBtn = mkPill('Reset Trend', () => {
          liveMetricHistory = liveMetricHistory.slice(-1);
          renderJavaWorkspace();
        }, 'Clear rolling trend sparkline history');
        streamMeta.append(info, clearBtn);
        body.appendChild(streamMeta);
      }

      // JVM Launch Arguments & Classpath summary
      const argCard = document.createElement('div');
      argCard.className = 'card';
      const ah = document.createElement('div');
      ah.className = 'row';
      ah.style.justifyContent = 'space-between';
      const at = document.createElement('h3');
      at.textContent = 'JVM Launch Arguments & Effective Flags';
      ah.append(at, mkPill('All Flags & System Props →', () => { subView.java = 'flags'; renderJavaWorkspace(); }));
      argCard.appendChild(ah);

      const metaLine = document.createElement('div');
      metaLine.className = 'muted';
      metaLine.style.margin = '6px 0';
      metaLine.textContent =
        'Active VM Flags: ' + (j.flags ? j.flags.length : 0) +
        ' • Classpath entries: ' + (j.classPathCount || 0) +
        (j.initialHeapFlagMb ? ' • -Xms ' + j.initialHeapFlagMb + ' MB' : '') +
        (j.maxHeapFlagMb ? ' • -Xmx ' + j.maxHeapFlagMb + ' MB' : '');
      argCard.appendChild(metaLine);

      if (j.jvmArgs && j.jvmArgs.length > 0) {
        const argWrap = document.createElement('div');
        argWrap.className = 'row';
        argWrap.style.cssText = 'gap:6px;padding:8px;border-radius:6px;background:color-mix(in srgb, var(--surface) 60%, var(--card));';
        for (const arg of j.jvmArgs) {
          const chip = document.createElement('span');
          chip.className = 'mono';
          chip.style.cssText = 'font-size:11.5px;padding:2px 6px;border-radius:4px;background:color-mix(in srgb, var(--border) 35%, transparent);';
          chip.textContent = arg;
          attachJvmFlagTooltip(chip, arg);
          argWrap.appendChild(chip);
        }
        argCard.appendChild(argWrap);
      }
      body.appendChild(argCard);

      // Spring Boot Startup Bottleneck Breakdown (/actuator/startup) — only shown when Actuator is on classpath (and startup is advertised or explicitly requested)
      const afJvm = (vizState && vizState.activeFeatures) || {};
      const startupExposed =
        !latestLive ||
        !latestLive.online ||
        !Array.isArray(latestLive.availableEndpoints) ||
        latestLive.availableEndpoints.length === 0 ||
        latestLive.availableEndpoints.includes('startup');
      if (latestStartup || (afJvm.extendedActuator && startupExposed)) {
        const stCard = document.createElement('div');
        stCard.className = 'card';
        const sth = document.createElement('div');
        sth.className = 'row';
        sth.style.justifyContent = 'space-between';
        const stt = document.createElement('h3');
        stt.textContent = 'Spring Boot Startup Bottlenecks (/actuator/startup)';
        const stBtn = mkPill(
          startupLoading ? 'Loading…' : 'Load /actuator/startup',
          () => {
            startupLoading = true;
            vscode.postMessage({ type: 'refreshStartup' });
            renderJavaWorkspace();
          },
          'Query /actuator/startup to rank slowest bean instantiations and context phases',
          'flame'
        );
        sth.append(stt, stBtn);
        stCard.appendChild(sth);

        if (!latestStartup) {
          const note = document.createElement('div');
          note.className = 'muted';
          note.style.marginTop = '6px';
          note.textContent =
            'Click "Load /actuator/startup" to break down bean instantiation and auto-configuration startup latency (requires BufferingApplicationStartup).';
          stCard.appendChild(note);
        } else if (!latestStartup.online) {
          const err = document.createElement('div');
          err.className = 'muted';
          err.style.marginTop = '6px';
          err.textContent = latestStartup.error || 'Startup timeline unavailable.';
          stCard.appendChild(err);
        } else {
          const sum = document.createElement('div');
          sum.className = 'muted';
          sum.style.margin = '6px 0';
          sum.textContent =
            'Total captured startup window: ' + latestStartup.totalDurationMs + ' ms • ' + latestStartup.eventCount + ' events';
          stCard.appendChild(sum);
          const rows = (latestStartup.slowestBeans && latestStartup.slowestBeans.length
            ? latestStartup.slowestBeans
            : latestStartup.slowestAll || []
          ).slice(0, 12);
          if (rows.length > 0) {
            stCard.appendChild(
              mkResponsiveTable('Slowest Spring startup steps', ['Target / Bean', 'Step', 'Duration', '% of Startup'], (tb, headers) => {
                for (const ev of rows) {
                  const tr = document.createElement('tr');
                  const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = ev.target;
                  const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono muted'; c2.textContent = ev.name;
                  const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = ev.durationMs + ' ms';
                  const c4 = document.createElement('td'); c4.dataset.label = headers[3];
                  c4.appendChild(mkJvmMeterBar(ev.pctOfTotal, ev.pctOfTotal >= 25 ? 'var(--red)' : ev.pctOfTotal >= 10 ? 'var(--orange)' : 'var(--blue)'));
                  const pctTxt = document.createElement('span'); pctTxt.className = 'muted mono'; pctTxt.style.fontSize = '11px'; pctTxt.textContent = ' ' + ev.pctOfTotal + '%';
                  c4.appendChild(pctTxt);
                  tr.append(c1, c2, c3, c4);
                  tb.appendChild(tr);
                }
              })
            );
          }
        }
        body.appendChild(stCard);
      }
    }

    function renderJvmMemory(body, j) {
      // 0. Unified Visual JVM Memory Architecture Blueprint (toggleable with classic Regions table)
      if (jvmViewMode === 'layout') {
        body.appendChild(renderJvmMemoryLayoutDiagram(j));
      } else {
        const modeBar = document.createElement('div');
        modeBar.className = 'row';
        modeBar.style.justifyContent = 'flex-end';
        modeBar.appendChild(mkJvmViewModeToggle());
        body.appendChild(modeBar);

        if (j.heapRegions && j.heapRegions.length > 0) {
          const regCard = document.createElement('div');
          regCard.className = 'card';
          const rt = document.createElement('h3');
          rt.textContent = 'Live Heap & Metaspace Regions (GC.heap_info)';
          regCard.appendChild(rt);
          regCard.appendChild(
            mkResponsiveTable('JVM Heap and Metaspace regions', ['Region', 'Used', 'Committed', 'Reserved / Max'], (tbody, headers) => {
              for (const r of j.heapRegions) {
                const tr = document.createElement('tr');
                const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = r.name;
                const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = formatKb(r.usedKb);
                const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = formatKb(r.committedKb);
                const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.textContent = formatKb(r.maxKb);
                tr.append(c1, c2, c3, c4);
                tbody.appendChild(tr);
              }
            })
          );
          body.appendChild(regCard);
        }
      }

      // 1. Live Heap Class Histogram
      const histCard = document.createElement('div');
      histCard.className = 'card stack';
      const hh = document.createElement('div');
      hh.className = 'row';
      hh.style.justifyContent = 'space-between';
      const ht = document.createElement('h3');
      ht.textContent = 'Live Heap Class Histogram (GC.class_histogram)';
      const hBtns = document.createElement('div');
      hBtns.className = 'row';
      const capBtn = mkPill(
        histogramLoading ? 'Capturing…' : 'Capture Histogram',
        () => {
          histogramLoading = true;
          vscode.postMessage({ type: 'captureHistogram' });
          renderJavaWorkspace();
        },
        'Run jcmd GC.class_histogram',
        'layers'
      );
      capBtn.className = 'primary';
      capBtn.disabled = histogramLoading;
      hBtns.appendChild(capBtn);
      if (latestHistogram && latestHistogram.dumpFilePath) {
        hBtns.appendChild(
          mkPill(
            'Open Raw Dump',
            () => vscode.postMessage({ type: 'openDumpFile', filePath: latestHistogram.dumpFilePath }),
            latestHistogram.dumpFilePath,
            'external'
          )
        );
      }
      hh.append(ht, hBtns);
      histCard.appendChild(hh);

      if (histogramLoading) {
        const loadingNote = document.createElement('div');
        loadingNote.className = 'muted';
        loadingNote.textContent = 'Capturing live heap class histogram via jcmd GC.class_histogram…';
        histCard.appendChild(loadingNote);
      } else if (latestHistogram && latestHistogram.ok && latestHistogram.entries && latestHistogram.entries.length > 0) {
        const searchIn = document.createElement('input');
        searchIn.type = 'search';
        searchIn.placeholder = 'Filter classes (e.g. byte[], String, HashMap, com.example)...';
        searchIn.value = jvmHistSearch;
        searchIn.style.maxWidth = '420px';
        histCard.appendChild(searchIn);

        const histHost = document.createElement('div');
        histCard.appendChild(histHost);

        const drawHist = () => {
          histHost.textContent = '';
          const q = (jvmHistSearch || '').trim().toLowerCase();
          const rows = latestHistogram.entries.filter((e) => !q || decodeJvmType(e.className).toLowerCase().includes(q) || e.className.toLowerCase().includes(q));
          const summary = document.createElement('div');
          summary.className = 'muted';
          summary.style.marginBottom = '6px';
          summary.textContent = 'Captured @ ' + latestHistogram.capturedAt + ' (PID ' + latestHistogram.pid + ') • Total Heap Live Objects: ' + (latestHistogram.totalMb ?? '?') + ' MB • Showing ' + rows.length + ' top classes';
          histHost.appendChild(summary);
          histHost.appendChild(
            mkResponsiveTable('Heap class histogram', ['#', 'Class', 'Instances', 'Size (MB)', '% of Heap'], (tbody, headers) => {
              const totalMb = latestHistogram.totalMb || 0;
              for (const e of rows) {
                const tr = document.createElement('tr');
                const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = '#' + e.rank;
                const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = decodeJvmType(e.className);
                const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = e.instances.toLocaleString();
                const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.style.fontWeight = '600'; c4.textContent = e.bytesMb + ' MB';
                const c5 = document.createElement('td'); c5.dataset.label = headers[4]; c5.textContent = totalMb > 0 ? ((e.bytesMb / totalMb) * 100).toFixed(1) + '%' : '—';
                tr.append(c1, c2, c3, c4, c5);
                tbody.appendChild(tr);
              }
            })
          );
        };
        searchIn.addEventListener('input', () => { jvmHistSearch = searchIn.value; drawHist(); });
        drawHist();
      } else if (latestHistogram && latestHistogram.error) {
        const errBox = document.createElement('div');
        errBox.className = 'callout warn';
        errBox.textContent = latestHistogram.error;
        histCard.appendChild(errBox);
      } else {
        const note = document.createElement('div');
        note.className = 'muted';
        note.textContent = 'Click "Capture Histogram" to inspect the top live heap object allocators via jcmd GC.class_histogram.';
        histCard.appendChild(note);
      }
      body.appendChild(histCard);

      // 2. Native Memory Tracking (NMT)
      const nmtCard = document.createElement('div');
      nmtCard.className = 'card stack';
      const nh = document.createElement('h3');
      nh.textContent = 'Native Memory Tracking (VM.native_memory summary)';
      nmtCard.appendChild(nh);

      const nmt = j.nativeMemory;
      if (nmt && nmt.enabled && nmt.categories && nmt.categories.length > 0) {
        const tot = document.createElement('div');
        tot.className = 'muted';
        tot.textContent = 'Total Native Memory — Committed: ' + formatKb(nmt.totalCommittedKb) + ' • Reserved: ' + formatKb(nmt.totalReservedKb);
        nmtCard.appendChild(tot);
        nmtCard.appendChild(
          mkResponsiveTable('Native memory tracking categories', ['Category', 'Committed', 'Reserved'], (tbody, headers) => {
            for (const c of nmt.categories) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = c.category;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.style.fontWeight = '600'; c2.textContent = formatKb(c.committedKb);
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = formatKb(c.reservedKb);
              tr.append(c1, c2, c3);
              tbody.appendChild(tr);
            }
          })
        );
      } else {
        const p = document.createElement('div');
        p.className = 'muted';
        p.textContent = (nmt && nmt.note) || 'Start your JVM with -XX:NativeMemoryTracking=summary to inspect off-heap/native memory by subsystem.';
        nmtCard.appendChild(p);
      }
      body.appendChild(nmtCard);

      // 3. Raw GC.heap_info & NIO Buffer Pools
      if (j.bufferPools && j.bufferPools.length > 0) {
        const bufCard = document.createElement('div');
        bufCard.className = 'card';
        const bh = document.createElement('h3'); bh.textContent = 'NIO Direct & Mapped Buffer Pools';
        bufCard.appendChild(bh);
        bufCard.appendChild(
          mkResponsiveTable('NIO buffer pools', ['Pool', 'Used (MB)', 'Buffer Count'], (tbody, headers) => {
            for (const bp of j.bufferPools) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = bp.id;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = bp.usedMb + ' MB';
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = bp.count !== undefined ? String(bp.count) : '—';
              tr.append(c1, c2, c3); tbody.appendChild(tr);
            }
          })
        );
        body.appendChild(bufCard);
      }

      if (j.rawHeapInfo) {
        const rawCard = document.createElement('div');
        rawCard.className = 'card';
        const rh = document.createElement('h3'); rh.textContent = 'Raw GC.heap_info Output';
        const pre = document.createElement('pre');
        pre.className = 'mono';
        pre.style.cssText = 'white-space:pre-wrap;font-size:11.5px;margin:8px 0 0;max-height:260px;overflow:auto;';
        pre.textContent = j.rawHeapInfo;
        rawCard.append(rh, pre);
        body.appendChild(rawCard);
      }
    }

    function renderJvmFlagsAndProps(body, j) {
      // 1. VM Flags
      const flagCard = document.createElement('div');
      flagCard.className = 'card stack';
      const fh = document.createElement('div');
      fh.className = 'row';
      fh.style.justifyContent = 'space-between';
      const ft = document.createElement('h3');
      ft.textContent = 'Active JVM Flags (' + (j.flags ? j.flags.length : 0) + ')';
      const fRight = document.createElement('div');
      fRight.className = 'row';
      const fSearch = document.createElement('input');
      fSearch.type = 'search';
      fSearch.placeholder = 'Filter flags (e.g. Heap, GC, Compressed, CodeCache)...';
      fSearch.value = jvmFlagSearch;
      fSearch.style.maxWidth = '320px';
      fRight.append(
        fSearch,
        mkPill('Manage Tooltips', () => vscode.postMessage({ type: 'manageTooltips' }), 'Re-enable or hide individual JVM flag help tooltips')
      );
      fh.append(ft, fRight);
      flagCard.appendChild(fh);

      const catRow = document.createElement('div');
      catRow.className = 'row';
      const cats = [
        { k: 'all', l: 'All' },
        { k: 'gc', l: 'GC' },
        { k: 'memory', l: 'Memory' },
        { k: 'jit', l: 'JIT' },
        { k: 'threads', l: 'Threads' },
        { k: 'diagnostics', l: 'Diagnostics' },
        { k: 'other', l: 'Other' },
      ];
      const flagHost = document.createElement('div');
      const drawFlags = () => {
        catRow.textContent = '';
        for (const c of cats) {
          const btn = mkPill(c.l, () => { jvmFlagCategory = c.k; drawFlags(); });
          if (jvmFlagCategory === c.k) btn.classList.add('active');
          catRow.appendChild(btn);
        }
        flagHost.textContent = '';
        const q = (jvmFlagSearch || '').trim().toLowerCase();
        const filtered = (j.flags || []).filter((f) => {
          if (jvmFlagCategory !== 'all' && f.category !== jvmFlagCategory) return false;
          if (!q) return true;
          return (f.name + ' ' + f.value + ' ' + f.raw).toLowerCase().includes(q);
        });
        if (filtered.length === 0) {
          const em = document.createElement('div');
          em.className = 'muted';
          if ((j.flags || []).length === 0) {
            em.textContent =
              j.source === 'actuator'
                ? 'Connected via Spring Actuator only (no local jcmd PID attached — e.g. OCI container/remote JVM). VM.flags requires local jcmd attach.'
                : 'No active JVM flags were returned by jcmd VM.flags (ensure jcmd is accessible for PID ' + (j.pid || '?') + ' and click Refresh or run VM.flags -all).';
            flagHost.appendChild(em);
            if (j.pid) {
              const btnRow = document.createElement('div');
              btnRow.className = 'row';
              btnRow.style.marginTop = '8px';
              btnRow.appendChild(
                mkPill('Run jcmd VM.flags -all →', () => {
                  subView.java = 'jcmd';
                  jvmCmdRunning = 'VM.flags';
                  renderJavaWorkspace();
                  vscode.postMessage({ type: 'runJvmCommand', commandId: 'VM.flags' });
                })
              );
              flagHost.appendChild(btnRow);
            }
          } else {
            em.textContent = 'No matching JVM flags.';
            flagHost.appendChild(em);
          }
          return;
        }
        flagHost.appendChild(
          mkResponsiveTable('Active JVM flags', ['Flag', 'Value', 'Category', 'Raw'], (tbody, headers) => {
            for (const f of filtered.slice(0, 120)) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.style.fontWeight = '600';
              const flagLabel = document.createElement('span');
              flagLabel.textContent = f.name;
              attachJvmFlagTooltip(flagLabel, f.name);
              c1.appendChild(flagLabel);
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = f.value || '—';
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = f.category;
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'mono muted'; c4.textContent = f.raw;
              tr.append(c1, c2, c3, c4);
              tbody.appendChild(tr);
            }
          })
        );
      };
      fSearch.addEventListener('input', () => { jvmFlagSearch = fSearch.value; drawFlags(); });
      flagCard.append(catRow, flagHost);
      drawFlags();
      body.appendChild(flagCard);

      // 2. JVM System Properties (with sensitive value redaction)
      const propCard = document.createElement('div');
      propCard.className = 'card stack';
      const ph = document.createElement('div');
      ph.className = 'row';
      ph.style.justifyContent = 'space-between';
      const pt = document.createElement('h3');
      pt.textContent = 'JVM System Properties (' + (j.systemProperties ? j.systemProperties.length : 0) + ')';
      const pSearch = document.createElement('input');
      pSearch.type = 'search';
      pSearch.placeholder = 'Search properties (e.g. java.home, os., user., file.encoding)...';
      pSearch.value = jvmPropSearch;
      pSearch.style.maxWidth = '360px';
      ph.append(pt, pSearch);
      propCard.appendChild(ph);

      const propHost = document.createElement('div');
      propCard.appendChild(propHost);

      const drawProps = () => {
        propHost.textContent = '';
        const q = (jvmPropSearch || '').trim().toLowerCase();
        const filtered = (j.systemProperties || []).filter((p) => !q || (p.key + ' ' + p.value).toLowerCase().includes(q));
        if (filtered.length === 0) {
          const em = document.createElement('div'); em.className = 'muted'; em.textContent = 'No matching system properties.';
          propHost.appendChild(em);
          return;
        }
        propHost.appendChild(
          mkResponsiveTable('JVM system properties', ['Property Key', 'Value'], (tbody, headers) => {
            for (const p of filtered.slice(0, 150)) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.style.fontWeight = '600'; c1.textContent = p.key;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono';
              if (p.redacted) c2.style.color = 'var(--orange)';
              c2.textContent = p.value;
              tr.append(c1, c2);
              tbody.appendChild(tr);
            }
          })
        );
      };
      pSearch.addEventListener('input', () => { jvmPropSearch = pSearch.value; drawProps(); });
      drawProps();
      body.appendChild(propCard);
    }

    function renderJvmRuntime(body, j) {
      // 1. JIT CodeCache Pools
      const ccCard = document.createElement('div');
      ccCard.className = 'card stack';
      const ch = document.createElement('h3');
      ch.textContent = 'JIT Compiler CodeCache (Compiler.codecache)';
      ccCard.appendChild(ch);
      if (j.codeCache && j.codeCache.length > 0) {
        ccCard.appendChild(
          mkResponsiveTable('JIT CodeCache pools', ['CodeHeap Pool', 'Used', 'Max Used', 'Free', 'Total Size', 'Usage'], (tbody, headers) => {
            for (const p of j.codeCache) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = p.name;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = formatKb(p.usedKb);
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = formatKb(p.maxUsedKb);
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.textContent = formatKb(p.freeKb);
              const c5 = document.createElement('td'); c5.dataset.label = headers[4]; c5.textContent = formatKb(p.sizeKb);
              const c6 = document.createElement('td'); c6.dataset.label = headers[5]; c6.style.fontWeight = '600'; c6.textContent = p.usedPct + '%';
              tr.append(c1, c2, c3, c4, c5, c6);
              tbody.appendChild(tr);
            }
          })
        );
      } else {
        const em = document.createElement('div');
        em.className = 'muted';
        em.textContent =
          j.source === 'actuator'
            ? 'CodeCache details require local jcmd attach (Compiler.codecache) — currently connected via Actuator only.'
            : 'CodeCache telemetry unavailable for this JVM.';
        ccCard.appendChild(em);
      }
      body.appendChild(ccCard);

      // 2. ClassLoaders
      const clCard = document.createElement('div');
      clCard.className = 'card stack';
      const clh = document.createElement('div');
      clh.className = 'row';
      clh.style.justifyContent = 'space-between';
      const clt = document.createElement('h3');
      clt.textContent = 'ClassLoader Hierarchy & Memory (' + (j.totalLoadedClasses !== undefined ? j.totalLoadedClasses.toLocaleString() + ' total classes' : (j.classLoaders ? j.classLoaders.length : 0) + ' loaders') + ')';
      const clSearch = document.createElement('input');
      clSearch.type = 'search';
      clSearch.placeholder = 'Filter ClassLoaders (e.g. AppClassLoader, RestartClassLoader)...';
      clSearch.value = jvmClSearch;
      clSearch.style.maxWidth = '360px';
      clh.append(clt, clSearch);
      clCard.appendChild(clh);

      const clHost = document.createElement('div');
      clCard.appendChild(clHost);
      const drawCl = () => {
        clHost.textContent = '';
        const q = (jvmClSearch || '').trim().toLowerCase();
        const rows = (j.classLoaders || []).filter((c) => !q || c.classLoader.toLowerCase().includes(q));
        if (rows.length === 0) {
          const em = document.createElement('div');
          em.className = 'muted';
          em.textContent =
            (j.classLoaders || []).length === 0 && j.source === 'actuator'
              ? 'ClassLoader hierarchy requires local jcmd attach (VM.classloader_stats) — currently connected via Actuator only.'
              : 'No ClassLoader entries matched.';
          clHost.appendChild(em);
          return;
        }
        clHost.appendChild(
          mkResponsiveTable('JVM ClassLoader stats', ['ClassLoader', 'Loaded Classes', 'Chunk Memory', 'Block Memory'], (tbody, headers) => {
            rows.slice(0, 200).forEach((c, idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = c.classLoader;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.style.fontWeight = '600'; c2.textContent = c.classes.toLocaleString();
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = formatKb(c.chunkKb);
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.textContent = formatKb(c.blockKb);
              tr.append(c1, c2, c3, c4);
              tbody.appendChild(tr);
            });
          })
        );
        if (rows.length > 200) {
          const capNote = document.createElement('div');
          capNote.className = 'muted';
          capNote.style.marginTop = '6px';
          capNote.textContent = 'Showing top 200 of ' + rows.length + ' ClassLoaders — refine the filter above to narrow results.';
          clHost.appendChild(capNote);
        }
      };
      clSearch.addEventListener('input', () => { jvmClSearch = clSearch.value; drawCl(); });
      drawCl();
      body.appendChild(clCard);
    }

    function renderJvmJcmdConsole(body, j) {
      const card = document.createElement('div');
      card.className = 'card stack';
      const h = document.createElement('h3');
      h.textContent = 'Live jcmd Diagnostic Console' + (j.pid ? ' (PID ' + j.pid + ')' : '');
      const sub = document.createElement('div');
      sub.className = 'muted';
      sub.textContent = 'Run safe, curated read-only jcmd diagnostic commands directly against this workspace JVM.';
      card.append(h, sub);

      const btnRow = document.createElement('div');
      btnRow.className = 'row';
      for (const preset of JVM_JCMD_PRESETS) {
        const b = mkPill(
          jvmCmdRunning === preset.id ? 'Running ' + preset.label + '…' : preset.label,
          () => {
            jvmCmdRunning = preset.id;
            renderJavaWorkspace();
            vscode.postMessage({ type: 'runJvmCommand', commandId: preset.id });
          },
          preset.desc
        );
        if (jvmCmdOutput && jvmCmdOutput.commandId === preset.id) b.classList.add('active');
        btnRow.appendChild(b);
      }
      card.appendChild(btnRow);

      if (jvmCmdOutput) {
        const hasParsed = Boolean(jvmCmdOutput.ok && jvmCmdOutput.parsed);
        const activeMode = hasParsed ? jvmCmdViewMode : 'raw';

        const outBar = document.createElement('div');
        outBar.className = 'row';
        outBar.style.justifyContent = 'space-between';
        const status = document.createElement('div');
        status.className = 'row';
        status.appendChild(makeStatusBadge(jvmCmdOutput.ok ? 'OK' : 'ERROR', jvmCmdOutput.ok ? 'ok' : 'err'));
        const lbl = document.createElement('span');
        lbl.className = 'mono muted';
        lbl.textContent = 'jcmd ' + (jvmCmdOutput.pid || '?') + ' ' + jvmCmdOutput.commandId + ' @ ' + jvmCmdOutput.capturedAt;
        status.appendChild(lbl);

        const outBtns = document.createElement('div');
        outBtns.className = 'row';
        if (hasParsed) {
          const modeGroup = document.createElement('div');
          modeGroup.className = 'jvm-view-toggle';
          const sBtn = mkPill('Structured', () => { jvmCmdViewMode = 'structured'; renderJavaWorkspace(); }, 'View parsed tables, cards, and collapsible sections', 'layers');
          if (activeMode === 'structured') sBtn.classList.add('active');
          const rBtn = mkPill('Raw', () => { jvmCmdViewMode = 'raw'; renderJavaWorkspace(); }, 'View raw jcmd stdout', 'terminal');
          if (activeMode === 'raw') rBtn.classList.add('active');
          modeGroup.append(sBtn, rBtn);
          outBtns.appendChild(modeGroup);
        }
        if (jvmCmdOutput.output) {
          outBtns.appendChild(mkPill('Copy Output', () => vscode.postMessage({ type: 'copyText', text: jvmCmdOutput.output }), 'Copy raw jcmd output to clipboard', 'copy'));
        }
        if (jvmCmdOutput.filePath) {
          outBtns.appendChild(
            mkPill('Open Full File', () => vscode.postMessage({ type: 'openDumpFile', filePath: jvmCmdOutput.filePath }), jvmCmdOutput.filePath, 'external')
          );
        }
        outBar.append(status, outBtns);
        card.appendChild(outBar);

        if (!jvmCmdOutput.ok) {
          const errBox = document.createElement('div');
          errBox.className = 'callout warn';
          errBox.textContent = jvmCmdOutput.error || 'Command failed';
          card.appendChild(errBox);
        } else {
          // Summary pills (in structured mode) + live search bar (both Structured & Raw)
          const parsed = jvmCmdOutput.parsed;
          const filterBar = document.createElement('div');
          filterBar.className = 'row';
          filterBar.style.justifyContent = 'space-between';

          const sumWrap = document.createElement('div');
          sumWrap.className = 'row';
          if (activeMode === 'structured' && parsed && Array.isArray(parsed.summary)) {
            for (const sp of parsed.summary) {
              const color = sp.tone === 'err' ? 'var(--red)' : sp.tone === 'warn' ? 'var(--orange)' : sp.tone === 'ok' ? 'var(--green)' : 'var(--blue)';
              sumWrap.appendChild(mkBadge(sp.label + ': ' + sp.value, color));
            }
          }

          const searchIn = document.createElement('input');
          searchIn.type = 'search';
          searchIn.placeholder = activeMode === 'raw' ? 'Filter output lines…' : 'Filter parsed results…';
          searchIn.value = jvmCmdSearch;
          searchIn.style.maxWidth = '320px';
          filterBar.append(sumWrap, searchIn);
          card.appendChild(filterBar);

          const outHost = document.createElement('div');
          outHost.className = 'stack';
          card.appendChild(outHost);

          const renderRawPre = (text, q) => {
            const pre = document.createElement('pre');
            pre.className = 'mono';
            pre.style.cssText = 'white-space:pre-wrap;font-size:11.5px;max-height:480px;overflow:auto;padding:10px;border-radius:6px;background:color-mix(in srgb, var(--surface) 60%, var(--card));margin:0;';
            if (!q) {
              pre.textContent = text || '(empty output)';
            } else {
              const allLines = String(text || '').split(/\r?\n/);
              const matched = allLines.filter((l) => l.toLowerCase().includes(q));
              const info = document.createElement('div');
              info.className = 'muted';
              info.textContent = 'Matching ' + matched.length + ' of ' + allLines.length + ' lines';
              outHost.appendChild(info);
              pre.textContent = matched.length ? matched.join('\n') : '(no matching lines)';
            }
            outHost.appendChild(pre);
          };

          const drawJcmdOutput = () => {
            outHost.textContent = '';
            const q = (jvmCmdSearch || '').trim().toLowerCase();

            if (activeMode === 'raw' || !parsed) {
              renderRawPre(jvmCmdOutput.output || '', q);
              return;
            }

            if (parsed.kind === 'table') {
              if (parsed.note && (!parsed.rows || parsed.rows.length === 0)) {
                const note = document.createElement('div');
                note.className = 'callout';
                note.textContent = parsed.note;
                outHost.appendChild(note);
                return;
              }
              const rows = (parsed.rows || []).filter((r) => !q || r.some((cell) => String(cell).toLowerCase().includes(q)));
              const cnt = document.createElement('div');
              cnt.className = 'muted';
              cnt.textContent = 'Showing ' + rows.length + ' of ' + (parsed.rows || []).length + ' rows';
              outHost.appendChild(cnt);
              if (rows.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'muted';
                empty.textContent = 'No rows match "' + jvmCmdSearch.trim() + '".';
                outHost.appendChild(empty);
                return;
              }
              outHost.appendChild(
                mkResponsiveTable(parsed.title || 'jcmd output table', parsed.columns || [], (tbody, headers) => {
                  for (const row of rows) {
                    const tr = document.createElement('tr');
                    row.forEach((cell, idx) => {
                      const td = document.createElement('td');
                      td.dataset.label = headers[idx] || '';
                      if (idx === 0 || idx === 1) td.className = 'mono';
                      td.textContent = cell;
                      tr.appendChild(td);
                    });
                    tbody.appendChild(tr);
                  }
                })
              );
              return;
            }

            if (parsed.kind === 'codecache') {
              const pools = (parsed.pools || []).filter((p) => !q || p.name.toLowerCase().includes(q));
              const grid = document.createElement('div');
              grid.className = 'metrics-grid';
              for (const p of pools) {
                const item = mkJvmKpi(
                  p.name,
                  formatKb(p.usedKb) + ' / ' + formatKb(p.sizeKb),
                  p.usedPct + '% used • max ' + formatKb(p.maxUsedKb) + ' • free ' + formatKb(p.freeKb)
                );
                item.appendChild(mkJvmMeterBar(p.usedPct, p.usedPct >= 85 ? 'var(--red)' : 'var(--cyan)'));
                grid.appendChild(item);
              }
              outHost.appendChild(grid);
              return;
            }

            if (parsed.kind === 'flags') {
              const rows = (parsed.flags || []).filter((f) => !q || f.raw.toLowerCase().includes(q) || f.name.toLowerCase().includes(q) || f.category.toLowerCase().includes(q));
              const cnt = document.createElement('div');
              cnt.className = 'muted';
              cnt.textContent = 'Showing ' + Math.min(rows.length, 200) + ' of ' + rows.length + ' matching flags (hover flag names for explanations)';
              outHost.appendChild(cnt);
              outHost.appendChild(
                mkResponsiveTable('Effective JVM flags', ['Flag', 'Value', 'Category', 'Raw'], (tbody, headers) => {
                  for (const f of rows.slice(0, 200)) {
                    const tr = document.createElement('tr');
                    const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono';
                    const nameSpan = document.createElement('span'); nameSpan.textContent = f.name;
                    attachJvmFlagTooltip(nameSpan, f.name);
                    c1.appendChild(nameSpan);
                    const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = f.value;
                    const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = f.category;
                    const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'mono muted'; c4.textContent = f.raw;
                    tr.append(c1, c2, c3, c4);
                    tbody.appendChild(tr);
                  }
                })
              );
              return;
            }

            if (parsed.kind === 'threads') {
              const stRow = document.createElement('div');
              stRow.className = 'row';
              const states = ['ALL', 'RUNNABLE', 'BLOCKED', 'WAITING', 'TIMED_WAITING'];
              for (const st of states) {
                const count = st === 'ALL' ? (parsed.threads || []).length : ((parsed.stateCounts && parsed.stateCounts[st]) || 0);
                if (st !== 'ALL' && count === 0) continue;
                const b = mkPill(st + ' (' + count + ')', () => { jvmCmdThreadState = st; drawJcmdOutput(); });
                if (jvmCmdThreadState === st) b.classList.add('active');
                stRow.appendChild(b);
              }
              outHost.appendChild(stRow);

              const threads = (parsed.threads || []).filter((t) => {
                if (jvmCmdThreadState !== 'ALL' && t.state !== jvmCmdThreadState) return false;
                if (!q) return true;
                return (
                  t.name.toLowerCase().includes(q) ||
                  t.state.toLowerCase().includes(q) ||
                  (t.lockName && t.lockName.toLowerCase().includes(q)) ||
                  (t.stackLines || []).some((s) => s.toLowerCase().includes(q))
                );
              });

              const cnt = document.createElement('div');
              cnt.className = 'muted';
              cnt.textContent = 'Showing ' + Math.min(threads.length, 100) + ' of ' + threads.length + ' threads';
              outHost.appendChild(cnt);

              for (const t of threads.slice(0, 100)) {
                const det = document.createElement('details');
                det.className = 'mwg-details';
                if (t.state === 'BLOCKED') det.open = true;
                const sum = document.createElement('summary');
                const stColor = t.state === 'BLOCKED' ? 'var(--red)' : t.state === 'RUNNABLE' ? 'var(--green)' : 'var(--orange)';
                const badge = mkBadge(t.state, stColor);
                const titleSpan = document.createElement('span');
                titleSpan.className = 'mono';
                titleSpan.style.marginLeft = '6px';
                titleSpan.textContent = t.name + (t.daemon ? ' (daemon)' : '') + (t.lockName ? ' • waiting on ' + t.lockName + (t.lockOwnerName ? ' (held by ' + t.lockOwnerName + ')' : '') : '');
                sum.append(badge, titleSpan);
                det.appendChild(sum);
                const pre = document.createElement('pre');
                pre.className = 'mono';
                pre.style.cssText = 'white-space:pre-wrap;font-size:11px;margin:6px 0 0;padding:8px;border-radius:5px;background:color-mix(in srgb, var(--surface) 60%, var(--card));';
                pre.textContent = (t.stackLines && t.stackLines.length) ? t.stackLines.join('\n') : '(no Java stack frames)';
                det.appendChild(pre);
                outHost.appendChild(det);
              }
              return;
            }

            if (parsed.kind === 'sections') {
              const matchedSections = (parsed.sections || []).filter((sec) => {
                if (!q) return true;
                return sec.title.toLowerCase().includes(q) || sec.body.toLowerCase().includes(q);
              });
              if (matchedSections.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'muted';
                empty.textContent = 'No sections match "' + jvmCmdSearch.trim() + '".';
                outHost.appendChild(empty);
                return;
              }
              for (const sec of matchedSections) {
                const det = document.createElement('details');
                det.className = 'mwg-details';
                if (q || sec.defaultOpen) det.open = true;
                const sum = document.createElement('summary');
                sum.textContent = sec.title + ' (' + sec.lineCount + ' lines)';
                det.appendChild(sum);

                if (sec.kvPairs && sec.kvPairs.length >= 2 && !q) {
                  det.appendChild(
                    mkResponsiveTable(sec.title + ' key metrics', ['Field', 'Value'], (tbody, headers) => {
                      for (const kv of sec.kvPairs) {
                        const tr = document.createElement('tr');
                        const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = kv.key;
                        const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = kv.value;
                        tr.append(c1, c2);
                        tbody.appendChild(tr);
                      }
                    })
                  );
                }

                const pre = document.createElement('pre');
                pre.className = 'mono';
                pre.style.cssText = 'white-space:pre-wrap;font-size:11px;max-height:300px;overflow:auto;margin:6px 0 0;padding:8px;border-radius:5px;background:color-mix(in srgb, var(--surface) 60%, var(--card));';
                pre.textContent = q
                  ? sec.body.split(/\r?\n/).filter((l) => l.toLowerCase().includes(q)).join('\n') || sec.body
                  : sec.body;
                det.appendChild(pre);
                outHost.appendChild(det);
              }
              return;
            }

            renderRawPre(jvmCmdOutput.output || '', q);
          };

          searchIn.addEventListener('input', () => { jvmCmdSearch = searchIn.value; drawJcmdOutput(); });
          drawJcmdOutput();
        }
      }

      body.appendChild(card);
    }

    function buildJavaAiContext() {
      const j = latestJvm;
      if (!j || !j.online) {
        return '# Live JVM Inspector\nStatus: Offline (no running JVM detected for this workspace window).';
      }
      const mp = j.memoryPulse;
      if (subView.java === 'flags') {
        return [
          '# JVM Flags & System Properties (PID ' + (j.pid || '?') + ', JDK ' + (j.jdkVersion || '?') + ')',
          'GC: ' + (j.gcAlgorithm || 'Default') + (j.maxHeapFlagMb ? ' | -Xmx=' + j.maxHeapFlagMb + 'MB' : ''),
          'Flags (' + (j.flags || []).length + '): ' + (j.flags || []).slice(0, 30).map((f) => f.raw).join(' '),
        ].join('\n');
      }
      if (subView.java === 'runtime') {
        return [
          '# JVM ClassLoaders & JIT CodeCache (PID ' + (j.pid || '?') + ')',
          'Total Loaded Classes: ' + (j.totalLoadedClasses ?? '?'),
          'CodeCache: ' + (j.codeCache || []).map((p) => p.name + '=' + formatKb(p.usedKb) + '/' + formatKb(p.sizeKb) + ' (' + p.usedPct + '%)').join(' | '),
          'Top ClassLoaders:',
          ...(j.classLoaders || []).slice(0, 12).map((c) => '- ' + c.classLoader + ': ' + c.classes + ' classes (' + formatKb(c.chunkKb) + ')'),
        ].join('\n');
      }
      if (subView.java === 'memory') {
        const lines = ['# JVM Heap, GC & Native Memory (PID ' + (j.pid || '?') + ')'];
        if (mp) {
          lines.push('Heap: ' + mp.heapUsedMb + '/' + mp.heapMaxMb + ' MB (' + mp.heapPct + '%) | NonHeap: ' + mp.nonHeapUsedMb + ' MB | GC Pauses: ' + (mp.gcPauseCount ?? 0) + ' (max ' + (mp.gcPauseMaxMs ?? 0) + 'ms)');
        }
        for (const r of (j.heapRegions || []).slice(0, 8)) {
          lines.push('- ' + r.rawLine);
        }
        if (latestHistogram && latestHistogram.ok) {
          lines.push('Top Heap Classes:', ...latestHistogram.entries.slice(0, 12).map((e) => '- #' + e.rank + ' ' + decodeJvmType(e.className) + ': ' + e.bytesMb + 'MB (' + e.instances + ')'));
        }
        return lines.join('\n');
      }
      if (subView.java === 'jcmd' && jvmCmdOutput && jvmCmdOutput.output) {
        return '# jcmd ' + (jvmCmdOutput.pid || '?') + ' ' + jvmCmdOutput.commandId + '\n' + jvmCmdOutput.output.slice(0, 3000);
      }
      return [
        '# Live JVM Overview (PID ' + (j.pid || '?') + ', JDK ' + (j.jdkVersion || '?') + ', ' + (j.gcAlgorithm || 'Default GC') + ')',
        'VM: ' + (j.vmName || '?') + ' | Uptime: ' + formatJvmUptime(j.uptimeSec) + ' | Main: ' + (j.javaCommand || '?'),
        mp ? 'Heap: ' + mp.heapUsedMb + '/' + mp.heapMaxMb + ' MB (' + mp.heapPct + '%) | NonHeap: ' + mp.nonHeapUsedMb + ' MB | CPU: ' + (mp.processCpuPct ?? '?') + '%' : 'Heap Regions: ' + (j.heapRegions || []).map((r) => r.name + '=' + formatKb(r.usedKb)).join(', '),
        'Threads: live=' + (j.liveThreadCount ?? '?') + ', daemon=' + (j.daemonThreadCount ?? '?') + ', peak=' + (j.peakThreadCount ?? '?') + ' | Loaded Classes: ' + (j.totalLoadedClasses ?? '?'),
      ].join('\n');
    }


    // ==================== WORKSPACE 2: SPRING MAGIC ====================
    let depViewMode = 'project'; // 'project' | 'guide'
    let depCategoryFilter = 'all';
    let depSearchQuery = '';
    let focusedDepLibId = '';
    let liveCondSearchQuery = '';
    let iocBeanOrigin = 'all'; // 'all' | 'user' | 'auto'
    let iocBeanSearch = '';
    let threadStateFilter = 'ALL'; // 'ALL' | 'RUNNABLE' | 'WAITING' | 'TIMED_WAITING' | 'BLOCKED'
    let threadActivityFilter = 'ALL'; // 'ALL' | ThreadActivityKind
    let threadOnlyApp = false;
    let threadSearchQuery = '';

    function getFilteredIocBeans() {
      if (!vizState) return [];
      const userRows = (vizState.creationOrder || []).map((b) => ({
        origin: 'user',
        order: '#' + b.step,
        typeName: b.typeName,
        beanName: b.beanName,
        source: '@' + b.stereotype,
        detail: b.dependsOn.length ? 'depends on: ' + b.dependsOn.join(', ') : '(leaf bean)',
        uri: b.uri,
        line: b.line,
        col: b.col,
      }));
      const autoRows = (vizState.autoBeans || []).map((ab) => ({
        origin: 'auto',
        order: ab.source === 'actuator-live' ? 'LIVE' : 'AUTO',
        typeName: ab.typeName,
        beanName: ab.beanName,
        fqn: ab.fqn,
        source: ab.autoConfigClass,
        detail: (ab.consumers && ab.consumers.length ? 'injected into: ' + ab.consumers.map((c) => c.enclosingClass).join(', ') : ab.description || ab.starterHint),
        uri: (ab.consumers && ab.consumers[0] ? ab.consumers[0].uri : ab.configUri) || '',
        line: (ab.consumers && ab.consumers[0] ? ab.consumers[0].line : ab.configLine) || 0,
        col: 0,
      }));
      const combined = iocBeanOrigin === 'user' ? userRows : iocBeanOrigin === 'auto' ? autoRows : [...userRows, ...autoRows];
      const q = (iocBeanSearch || '').trim().toLowerCase();
      if (!q) return combined;
      return combined.filter((r) => (r.typeName + ' ' + r.beanName + ' ' + r.source + ' ' + r.detail).toLowerCase().includes(q));
    }

    function getFilteredDepItems(depModel) {
      const sourceList = depViewMode === 'project' ? (depModel.projectDeps || []) : (depModel.catalog || []);
      const q = (depSearchQuery || '').trim().toLowerCase();
      return sourceList.filter((item) => {
        if (depCategoryFilter !== 'all' && item.category !== depCategoryFilter) return false;
        if (!q) return true;
        const hay = [
          item.name, item.nickname, item.artifactId || '', item.groupId || '',
          item.protocol || '', item.tagline || '', item.underTheHood || '',
          ...(item.gotchas || []), ...(item.commonExceptions || []), ...(item.pullsIn || []),
        ].join(' ').toLowerCase();
        return hay.includes(q);
      });
    }

    function focusDependencyLib(libId) {
      if (!libId) return;
      focusedDepLibId = libId;
      const deps = vizState && vizState.dependencies ? vizState.dependencies : null;
      if (deps && deps.projectDeps && deps.projectDeps.some((d) => d.catalogId === libId)) {
        depViewMode = 'project';
      } else {
        depViewMode = 'guide';
      }
      depCategoryFilter = 'all';
      depSearchQuery = '';
      subView.magic = 'deps';
      selectSection('magic', false, false);
      renderMagicWorkspace();
      requestAnimationFrame(() => {
        const el = document.querySelector('[data-dep-lib-id="' + libId + '"]');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }

    function renderMagicWorkspace() {
      if (!vizState) return;
      const m = vizState.magic;
      const depModel = vizState.dependencies || { projectDeps: [], catalog: [], springBootVersion: '', javaVersion: '', buildTools: [] };
      const ob = vizState.outbound || { clients: [], gatewayRoutes: [], refreshScopeBeans: [], configImports: [] };
      const msg = vizState.messaging || { channels: [], hasKafkaErrorHandler: false };
      const migs = vizState.migrations || [];
      const batch = vizState.batch || { jobs: [], steps: [], components: [] };
      const gql = vizState.graphql || { operations: [], schemaTypes: [] };
      const grpc = vizState.grpc || { services: [], rpcs: [] };
      const ai = vizState.springAi || { components: [], blockingWarnings: [] };
      const testAudit = vizState.testAudit || { suites: [], contextGroups: [], estimatedContextBoots: 0, dirtiesContextCount: 0, testcontainersCount: 0, recommendations: [] };
      const af = vizState.activeFeatures || {};
      const ecoCount = batch.jobs.length + gql.operations.length + grpc.services.length + grpc.rpcs.length + ai.components.length + testAudit.suites.length;
      const msgOutCount = ob.clients.length + ob.gatewayRoutes.length + msg.channels.length;
      const dataCount = m.entities.length + (m.cacheOps ? m.cacheOps.length : 0) + migs.length;

      const showDataTab = Boolean(af.dataAndCaching || af.migrations || dataCount > 0);
      const showMessagingTab = Boolean(af.outboundClients || af.messaging);
      const showEcoTab = Boolean(af.batch || af.graphql || af.grpc || af.springAi || af.testIntelligence || af.modulith);

      const pd = m.profileDiff || { profiles: [], rows: [], missingCount: 0, differsCount: 0, hardcodedSecretCount: 0 };
      const pdAlertCnt = (pd.missingCount || 0) + (pd.hardcodedSecretCount || 0);
      const showConditionsTab = Boolean(
        m.conditions.length > 0 ||
        (vizState.summary.profiles && vizState.summary.profiles.length > 1) ||
        (latestLive && latestLive.conditions && latestLive.conditions.length > 0)
      );
      const showProfileDiffTab = Boolean(
        subView.magic === 'profileDiff' ||
        (pd.profiles && pd.profiles.length > 1) ||
        (pd.hardcodedSecretCount && pd.hardcodedSecretCount > 0)
      );
      const showSecurityTab = Boolean(subView.magic === 'security' || af.security || m.securityRules.length > 0);
      const magicTabs = [
        { key: 'ioc', label: 'IoC & Annotations', icon: 'sparkles' },
        { key: 'deps', label: 'Deps (' + depModel.projectDeps.length + ')', icon: 'package' },
      ];
      if (showConditionsTab) {
        magicTabs.push({ key: 'conditions', label: 'Profiles & Conditions (' + m.conditions.length + ')', icon: 'layers' });
      }
      if (showProfileDiffTab) {
        magicTabs.push({ key: 'profileDiff', label: 'Profile Diff' + (pdAlertCnt > 0 ? ' (' + pdAlertCnt + '!)' : ' (' + pd.profiles.length + ')'), icon: 'diff' });
      }
      if (showSecurityTab) {
        magicTabs.push({ key: 'security', label: 'Security (' + m.securityRules.length + ')', icon: 'shield' });
      }
      if (showDataTab) {
        const hasCacheOrMig = (m.cacheOps && m.cacheOps.length > 0) || migs.length > 0 || af.migrations;
        magicTabs.push({ key: 'jpa', label: (hasCacheOrMig ? 'Data, Cache & Migrations' : 'Data & SQL') + ' (' + dataCount + ')' });
      }
      if (showMessagingTab) {
        magicTabs.push({ key: 'messaging', label: 'Outbound & Messaging (' + msgOutCount + ')' });
      }
      if (showEcoTab) {
        magicTabs.push({ key: 'ecosystem', label: 'Batch, GraphQL, AI & Tests (' + ecoCount + ')' });
      }
      if (!magicTabs.some((t) => t.key === subView.magic)) {
        subView.magic = 'ioc';
      }

      renderSubBar('magic-sub-bar', 'magic', magicTabs);
      const body = document.getElementById('magic-body');
      body.textContent = '';

      if (subView.magic === 'deps') {
        renderDependenciesExplorer(body, depModel);
        return;
      }

      if (subView.magic === 'ioc') {
        const userCnt = (vizState.creationOrder || []).length;
        const autoCnt = (vizState.autoBeans || []).length;
        const orderCard = document.createElement('div'); orderCard.className = 'card';
        const topRow = document.createElement('div'); topRow.className = 'row'; topRow.style.justifyContent = 'space-between'; topRow.style.marginBottom = '8px';
        const h2 = document.createElement('h2'); h2.style.margin = '0';
        h2.textContent = 'IoC Beans (' + (userCnt + autoCnt) + ' total: ' + userCnt + ' user • ' + autoCnt + ' auto-created)';

        const originPills = document.createElement('div'); originPills.className = 'sub-pills';
        [
          ['all', 'All (' + (userCnt + autoCnt) + ')'],
          ['user', 'User-Created (' + userCnt + ')'],
          ['auto', 'Auto-Created (' + autoCnt + ')'],
        ].forEach(([modeKey, lbl]) => {
          const b = document.createElement('button'); b.type = 'button'; b.textContent = lbl;
          if (iocBeanOrigin === modeKey) b.className = 'active';
          b.addEventListener('click', () => { iocBeanOrigin = modeKey; renderMagicWorkspace(); });
          originPills.appendChild(b);
        });
        topRow.append(h2, originPills);
        orderCard.appendChild(topRow);

        const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.width = '100%'; searchIn.style.marginBottom = '8px';
        searchIn.placeholder = 'Filter beans by name, type, @stereotype, or auto-configuration...';
        searchIn.value = iocBeanSearch;
        orderCard.appendChild(searchIn);

        const tblHost = document.createElement('div');
        orderCard.appendChild(tblHost);
        const renderIocTable = () => {
          tblHost.textContent = '';
          const rows = getFilteredIocBeans();
          if (!rows.length) {
            const empty = document.createElement('div'); empty.className = 'muted'; empty.textContent = 'No matching Spring beans.';
            tblHost.appendChild(empty); return;
          }
          tblHost.appendChild(mkResponsiveTable('Spring IoC beans', ['Origin', 'Bean Type', 'Stereotype / Auto-Config', 'Wiring / Description'], (tb, headers) => {
            rows.slice(0, 150).forEach((r, rowIdx) => {
              const tr = document.createElement('tr');
              if (r.origin === 'auto') {
                tr.style.cursor = 'pointer';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'openBeanClass', fqn: r.fqn || r.typeName, typeName: r.typeName }));
              } else if (r.uri) {
                tr.style.cursor = 'pointer';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line, col: r.col }));
              }
              if (rowIdx >= 12) tr.className = 'defer-row';
              const c1 = document.createElement('td'); c1.dataset.label = headers[0];
              c1.appendChild(mkBadge(r.origin === 'user' ? 'User ' + r.order : r.order, r.origin === 'user' ? 'var(--green)' : 'var(--blue)'));
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = r.typeName;
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.className = 'mono muted'; c3.textContent = r.source;
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'muted'; c4.textContent = r.detail;
              tr.append(c1, c2, c3, c4); tb.appendChild(tr);
            });
          }));
        };
        searchIn.addEventListener('input', () => { iocBeanSearch = searchIn.value; renderIocTable(); });
        renderIocTable();
        body.appendChild(orderCard);

        const usedAnnoCnt = (vizState.annotationGuide || []).filter((x) => x.count > 0).length;
        const gDet = document.createElement('details'); gDet.className = 'mwg-details';
        const gSum = document.createElement('summary');
        gSum.append(
          document.createTextNode('Spring Annotations Reference '),
          mkBadge(usedAnnoCnt + ' used in repo', 'var(--blue)')
        );
        gDet.appendChild(gSum);
        const gInner = document.createElement('div'); gInner.style.marginTop = '8px';
        gInner.appendChild(mkResponsiveTable('Spring annotations used in repository', ['Annotation', 'Purpose', 'Occurrences'], (gb, headers) => {
          for (const item of vizState.annotationGuide) {
            const tr = document.createElement('tr');
            const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.style.fontWeight = '700'; c1.textContent = item.name;
            const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = item.plainEnglish;
            const c3 = document.createElement('td'); c3.dataset.label = headers[2];
            if (item.count > 0 && item.exampleUri) c3.appendChild(mkPill(item.count + '×', () => vscode.postMessage({ type: 'jump', uri: item.exampleUri, line: item.exampleLine || 0 })));
            else { c3.className = 'muted'; c3.textContent = '0'; }
            tr.append(c1, c2, c3); gb.appendChild(tr);
          }
        }));
        gDet.appendChild(gInner);
        body.appendChild(gDet);

        // Adaptive Feature Detection & Toggle Overview (Modern Web Guidance <details>)
        if (vizState.features && vizState.features.length) {
          const activeCnt = vizState.features.filter((f) => f.active).length;
          const offCnt = vizState.features.filter((f) => f.mode === 'off').length;
          const idleCnt = vizState.features.length - activeCnt - offCnt;
          const det = document.createElement('details'); det.className = 'mwg-details';
          const sum = document.createElement('summary');
          sum.append(
            document.createTextNode('Auto-Detected Spring Ecosystem Features '),
            mkBadge(activeCnt + ' active', 'var(--green)'),
            mkBadge(idleCnt + ' idle (zero overhead)', 'var(--muted)'),
            ...(offCnt ? [mkBadge(offCnt + ' disabled', 'var(--orange)')] : [])
          );
          det.appendChild(sum);
          const inner = document.createElement('div'); inner.className = 'stack'; inner.style.marginTop = '8px';
          const bar = document.createElement('div'); bar.className = 'row'; bar.style.justifyContent = 'space-between';
          const note = document.createElement('span'); note.className = 'muted';
          note.textContent = 'Features in AUTO mode only activate when detected in your workspace; disable any feature to skip parsing & UI completely.';
          const cfgBtn = document.createElement('button'); cfgBtn.type = 'button'; cfgBtn.className = 'primary';
          cfgBtn.textContent = 'Configure Feature Flags…';
          cfgBtn.addEventListener('click', () => vscode.postMessage({ type: 'configureFeatures' }));
          bar.append(note, cfgBtn);
          inner.appendChild(bar);
          inner.appendChild(mkResponsiveTable('Detected Spring Ultimate feature flags', ['Feature', 'Status', 'Mode'], (tb, headers) => {
            for (const f of vizState.features) {
              const tr = document.createElement('tr');
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.textContent = f.label; td1.title = f.description;
              const td2 = document.createElement('td'); td2.dataset.label = headers[1];
              td2.appendChild(mkBadge(
                f.mode === 'off' ? 'DISABLED' : f.active ? 'ACTIVE' : 'IDLE',
                f.mode === 'off' ? 'var(--orange)' : f.active ? 'var(--green)' : 'var(--muted)'
              ));
              const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted';
              td3.textContent = f.mode + (f.mode === 'auto' ? (f.detected ? ' (detected)' : ' (not in repo)') : '');
              tr.append(td1, td2, td3); tb.appendChild(tr);
            }
          }));
          det.appendChild(inner);
          body.appendChild(det);
        }
      } else if (subView.magic === 'conditions') {
        const card = document.createElement('div'); card.className = 'card';
        const h2 = document.createElement('h2'); h2.textContent = 'Active Profile: "' + m.activeProfile + '" — @Profile & @ConditionalOn* Matrix';
        card.appendChild(h2);

        if (!m.conditions.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No @Profile or @ConditionalOn* annotations found — all ' + vizState.summary.beanCount + ' beans load unconditionally across profiles (' + vizState.summary.profiles.join(', ') + ').';
          card.appendChild(p);
        } else {
          card.appendChild(mkResponsiveTable('Workspace profile and conditional beans', ['Status', 'Target', 'Condition', 'Evaluation'], (tb, headers) => {
            m.conditions.forEach((c, rowIdx) => {
              const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
              if (rowIdx >= 12) tr.className = 'defer-row';
              tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line }));
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.appendChild(mkBadge(c.status, c.status === 'ACTIVE' ? 'var(--green)' : c.status === 'SKIPPED' ? 'var(--muted)' : 'var(--blue)'));
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = c.targetClass + (c.targetMember ? '.' + c.targetMember : '');
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.className = 'mono'; c3.textContent = '@' + c.kind + '(' + c.expression + ')';
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'muted'; c4.textContent = c.reason;
              tr.append(c1, c2, c3, c4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(card);

        // Live /actuator/conditions searchable evaluation report when app is running!
        if (latestLive && latestLive.online && latestLive.conditions && latestLive.conditions.length) {
          const liveCard = document.createElement('div'); liveCard.className = 'card';
          const lh = document.createElement('h2');
          const pos = latestLive.conditions.filter((x) => x.matched).length;
          lh.textContent = 'Live /actuator/conditions Auto-Configuration Report (' + pos + ' positive / ' + (latestLive.conditions.length - pos) + ' negative)';
          const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.width = '100%'; searchIn.style.marginBottom = '8px';
          searchIn.placeholder = 'Filter auto-configurations (e.g. DataSource, WebFlux, Security, Kafka, Cache)...';
          searchIn.value = liveCondSearchQuery;
          const host = document.createElement('div');
          const drawConds = () => {
            host.textContent = '';
            liveCondSearchQuery = searchIn.value;
            const q = liveCondSearchQuery.trim().toLowerCase();
            const list = latestLive.conditions.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 80);
            host.appendChild(mkResponsiveTable('Live Spring Boot auto-configuration conditions', ['Match', 'Auto-Configuration', 'Reason'], (tb, headers) => {
              list.forEach((c, idx) => {
                const tr = document.createElement('tr');
                if (idx >= 12) tr.className = 'defer-row';
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(c.matched ? 'MATCHED' : 'SKIPPED', c.matched ? 'var(--green)' : 'var(--muted)'));
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = c.name.split('.').pop() || c.name; td2.title = c.name;
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'muted'; td3.textContent = (c.conditions || []).map((x) => x.message).filter(Boolean).slice(0, 2).join('; ') || '—';
                tr.append(td1, td2, td3); tb.appendChild(tr);
              });
            }));
          };
          searchIn.addEventListener('input', drawConds);
          drawConds();
          liveCard.append(lh, searchIn, host);
          body.appendChild(liveCard);
        }
      } else if (subView.magic === 'profileDiff') {
        const card = document.createElement('div'); card.className = 'card';
        const head = document.createElement('div'); head.className = 'row'; head.style.justifyContent = 'space-between'; head.style.marginBottom = '8px';
        const h2 = document.createElement('h2'); h2.style.margin = '0';
        h2.textContent = 'Cross-Profile Config Diff & Secret Scanner (' + (pd.profiles.join(', ') || 'none') + ')';
        const badges = document.createElement('div'); badges.className = 'row';
        badges.append(
          mkBadge((pd.hardcodedSecretCount || 0) + ' secrets', pd.hardcodedSecretCount > 0 ? 'var(--red)' : 'var(--green)'),
          mkBadge((pd.missingCount || 0) + ' missing', pd.missingCount > 0 ? 'var(--orange)' : 'var(--muted)'),
          mkBadge((pd.differsCount || 0) + ' differs', 'var(--blue)')
        );
        head.append(h2, badges);
        card.appendChild(head);

        if (!pd.rows || pd.rows.length === 0) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No application*.yml or application*.properties keys indexed yet.';
          card.appendChild(p);
        } else {
          const ctrlRow = document.createElement('div'); ctrlRow.className = 'row'; ctrlRow.style.marginBottom = '8px';
          const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.flex = '1';
          searchIn.placeholder = 'Filter property keys (e.g. spring.datasource, jwt, server.port)...';
          searchIn.value = profileDiffFilter;
          const issuesBtn = document.createElement('button'); issuesBtn.type = 'button';
          issuesBtn.textContent = profileDiffOnlyIssues ? 'Showing: Issues Only' : 'Showing: All Keys';
          if (profileDiffOnlyIssues) issuesBtn.className = 'active';
          issuesBtn.addEventListener('click', () => {
            profileDiffOnlyIssues = !profileDiffOnlyIssues;
            renderMagicWorkspace();
          });
          ctrlRow.append(searchIn, issuesBtn);
          card.appendChild(ctrlRow);

          const tblHost = document.createElement('div');
          card.appendChild(tblHost);
          const drawProfileTable = () => {
            tblHost.textContent = '';
            const q = profileDiffFilter.trim().toLowerCase();
            const filtered = pd.rows.filter((r) => {
              if (q && !r.key.toLowerCase().includes(q)) return false;
              if (profileDiffOnlyIssues && r.status === 'same' && (!r.hardcodedSecretProfiles || !r.hardcodedSecretProfiles.length)) return false;
              return true;
            });
            if (!filtered.length) {
              const em = document.createElement('div'); em.className = 'muted'; em.textContent = 'No matching configuration keys.';
              tblHost.appendChild(em);
              return;
            }
            const cols = ['Property Key', 'Status', ...pd.profiles];
            tblHost.appendChild(mkResponsiveTable('Cross-profile configuration diff', cols, (tb, headers) => {
              filtered.slice(0, 150).forEach((r, idx) => {
                const tr = document.createElement('tr');
                if (idx >= 15) tr.className = 'defer-row';
                const cKey = document.createElement('td'); cKey.dataset.label = headers[0]; cKey.className = 'mono'; cKey.textContent = r.key;
                const cSt = document.createElement('td'); cSt.dataset.label = headers[1];
                if (r.hardcodedSecretProfiles && r.hardcodedSecretProfiles.length) {
                  cSt.appendChild(mkBadge('HARDCODED SECRET', 'var(--red)'));
                } else if (r.status === 'missing-in-profile') {
                  cSt.appendChild(mkBadge('MISSING', 'var(--orange)'));
                } else if (r.status === 'differs') {
                  cSt.appendChild(mkBadge('DIFFERS', 'var(--blue)'));
                } else {
                  cSt.appendChild(mkBadge('SAME', 'var(--muted)'));
                }
                tr.append(cKey, cSt);
                pd.profiles.forEach((prof, pIdx) => {
                  const td = document.createElement('td'); td.dataset.label = headers[pIdx + 2]; td.className = 'mono';
                  const val = r.valuesByProfile ? r.valuesByProfile[prof] : undefined;
                  if (val === undefined) {
                    td.className = 'muted';
                    td.textContent = r.missingProfiles && r.missingProfiles.includes(prof) ? '⚠ missing' : '—';
                  } else {
                    td.textContent = val;
                    if (r.hardcodedSecretProfiles && r.hardcodedSecretProfiles.includes(prof)) td.style.color = 'var(--red)';
                  }
                  tr.appendChild(td);
                });
                tb.appendChild(tr);
              });
            }));
          };
          searchIn.addEventListener('input', () => { profileDiffFilter = searchIn.value; drawProfileTable(); });
          drawProfileTable();
        }
        body.appendChild(card);
      } else if (subView.magic === 'security') {
        const secMat = m.securityAccessMatrix || { rules: [], endpoints: [], unreachableRules: [], publicMutatingCount: 0 };
        const matCard = document.createElement('div'); matCard.className = 'card';
        const mh = document.createElement('div'); mh.className = 'row'; mh.style.justifyContent = 'space-between'; mh.style.marginBottom = '8px';
        const mt = document.createElement('h2'); mt.style.margin = '0';
        mt.textContent = 'Endpoint Access Matrix (' + secMat.endpoints.length + ' endpoints evaluated)';
        const expRow = document.createElement('div'); expRow.className = 'row';
        expRow.append(
          mkPill('Export OpenAPI YAML', () => vscode.postMessage({ type: 'exportOpenApi' }), 'Generate OpenAPI 3.1 YAML for all indexed endpoints', 'download'),
          mkPill('Export .http Collection', () => vscode.postMessage({ type: 'exportHttpCollection' }), 'Generate a runnable .http file for all indexed endpoints', 'send')
        );
        mh.append(mt, expRow);
        matCard.appendChild(mh);

        for (const ur of secMat.unreachableRules || []) {
          const box = document.createElement('div'); box.className = 'callout warn';
          const t = document.createElement('strong');
          t.textContent = '⚠ Unreachable Security Rule in ' + ur.rule.sourceClass + ':' + (ur.rule.line + 1);
          const d = document.createElement('div'); d.className = 'muted';
          d.textContent = 'Rule for ' + ur.rule.patterns.join(', ') + ' is placed after anyRequest() on line ' + (ur.shadowedBy.line + 1) + ' and will never match.';
          box.append(t, d);
          matCard.appendChild(box);
        }
        if (secMat.publicMutatingCount > 0) {
          const box = document.createElement('div'); box.className = 'callout warn';
          const t = document.createElement('strong');
          t.textContent = '⚠ ' + secMat.publicMutatingCount + ' Public Mutating Endpoint' + (secMat.publicMutatingCount === 1 ? '' : 's') + ' Detected';
          const d = document.createElement('div'); d.className = 'muted';
          d.textContent = 'A POST/PUT/PATCH/DELETE route matches a permitAll() rule — verify this endpoint is intentionally public.';
          box.append(t, d);
          matCard.appendChild(box);
        }
        if (secMat.endpoints && secMat.endpoints.length > 0) {
          matCard.appendChild(mkResponsiveTable('Spring Security endpoint access matrix', ['Method', 'Endpoint Path', 'Access', 'Matched Rule', 'Controller'], (tb, headers) => {
            secMat.endpoints.forEach((row, idx) => {
              const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
              if (idx >= 15) tr.className = 'defer-row';
              tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: row.uri, line: row.line }));
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = row.httpMethod;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = row.path + (row.riskWarning ? ' ⚠' : '');
              if (row.riskWarning) c2.title = row.riskWarning;
              const c3 = document.createElement('td'); c3.dataset.label = headers[2];
              const col = row.access === 'PUBLIC' ? (row.riskWarning ? 'var(--orange)' : 'var(--green)') : row.access === 'DENY' ? 'var(--red)' : row.access === 'UNMATCHED' ? 'var(--muted)' : 'var(--blue)';
              c3.appendChild(mkBadge(row.access, col));
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'mono muted'; c4.textContent = row.accessDetail;
              const c5 = document.createElement('td'); c5.dataset.label = headers[4]; c5.className = 'mono muted'; c5.textContent = row.controllerClass + '.' + row.methodName + '()';
              tr.append(c1, c2, c3, c4, c5); tb.appendChild(tr);
            });
          }));
        } else {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No HTTP endpoints indexed yet.';
          matCard.appendChild(p);
        }
        body.appendChild(matCard);

        const card = document.createElement('div'); card.className = 'card';
        const h2 = document.createElement('h2'); h2.textContent = 'Spring Security Filter Chain & Access Rules';
        card.appendChild(h2);
        if (!m.securityRules.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No SecurityFilterChain, requestMatchers, or @PreAuthorize/@Secured rules detected in this workspace.';
          card.appendChild(p);
        } else {
          card.appendChild(mkResponsiveTable('Spring Security filter chain and access rules', ['Kind', 'Route / Method', 'Access Policy', 'Declared In'], (tb, headers) => {
            m.securityRules.forEach((r, idx) => {
              const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
              if (idx >= 12) tr.className = 'defer-row';
              tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line }));
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = r.kind;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = r.pattern;
              const c3 = document.createElement('td'); c3.dataset.label = headers[2];
              const color = /permitAll/i.test(r.access) ? 'var(--green)' : /denyAll/i.test(r.access) ? 'var(--red)' : 'var(--blue)';
              c3.appendChild(mkBadge(r.access, color));
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'mono muted'; c4.textContent = r.enclosingClass + ':' + (r.line + 1);
              tr.append(c1, c2, c3, c4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(card);
      } else if (subView.magic === 'jpa') {
        for (const ins of [...(m.jpaInsights || []), ...(m.cacheInsights || [])]) {
          const box = document.createElement('div'); box.className = 'callout' + (ins.severity === 'warn' ? ' warn' : '');
          const t = document.createElement('strong'); t.textContent = (ins.severity === 'warn' ? '⚠ ' : 'ℹ ') + ins.title;
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = ins.detail;
          box.append(t, d); body.appendChild(box);
        }
        for (const txw of (m.deepTxWarnings || []).slice(0, 8)) {
          const box = document.createElement('div'); box.className = 'callout warn'; box.style.cursor = 'pointer';
          box.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: txw.uri, line: txw.line }));
          const t = document.createElement('strong'); t.textContent = '⚠ @' + txw.annotation + ' in ' + txw.enclosingClass + '.' + txw.methodName + '()';
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = txw.detail;
          box.append(t, d); body.appendChild(box);
        }

        // 1. Multi-Store Entities (@Entity, @Document, @RedisHash, JDBC/R2DBC)
        const card = document.createElement('div'); card.className = 'card';
        const h2 = document.createElement('h2'); h2.textContent = 'Multi-Store Entities, Fetch Strategies & Derived Queries';
        card.appendChild(h2);
        if (!m.entities.length && !m.jpaQueries.length && !(m.derivedQueries && m.derivedQueries.length)) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No @Entity, @Document, @RedisHash, or repository query annotations detected in this workspace.';
          card.appendChild(p);
        } else {
          if (m.entities.length) {
            const grid = document.createElement('div'); grid.className = 'grid-auto';
            for (const ent of m.entities) {
              const box = document.createElement('div'); box.className = 'layer-box';
              const head = document.createElement('div'); head.className = 'layer-head'; head.style.borderColor = 'var(--blue)';
              const storeTag = ent.storeKind === 'mongo' ? '@Document' : ent.storeKind === 'redis' ? '@RedisHash' : ent.storeKind === 'jdbc-r2dbc' ? '@Table (JDBC/R2DBC)' : '@Entity';
              head.appendChild(mkPill(storeTag + ' ' + ent.entityName + (ent.tableName ? ' [' + ent.tableName + ']' : ''), () => vscode.postMessage({ type: 'jump', uri: ent.uri, line: ent.line })));
              box.appendChild(head);
              const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
              if (!ent.relations.length) { const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = ent.storeKind.toUpperCase() + ' model'; wrap.appendChild(sp); }
              else for (const r of ent.relations) wrap.appendChild(mkBadge('@' + r.relation + ' ' + r.fieldName + ' (' + r.fetchType + ')', r.fetchType === 'EAGER' ? 'var(--orange)' : 'var(--green)'));
              box.appendChild(wrap); grid.appendChild(box);
            }
            card.appendChild(grid);
          }
          if (m.derivedQueries && m.derivedQueries.length) {
            const dqWrap = document.createElement('div'); dqWrap.style.marginTop = '12px';
            dqWrap.appendChild(mkResponsiveTable('Derived Spring Data repository queries', ['Repository Method', 'Generated Query Breakdown'], (tb, headers) => {
              m.derivedQueries.forEach((dq, idx) => {
                const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
                if (idx >= 12) tr.className = 'defer-row';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: dq.uri, line: dq.line }));
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.textContent = dq.repositoryName + '.' + dq.methodName + '()';
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono muted'; td2.textContent = dq.breakdown;
                tr.append(td1, td2); tb.appendChild(tr);
              });
            }));
            card.appendChild(dqWrap);
          }
          if (m.jpaQueries.length) {
            const qw = document.createElement('div'); qw.className = 'pill-wrap'; qw.style.marginTop = '10px';
            for (const q of m.jpaQueries) qw.appendChild(mkPill('@' + q.kind + ' ' + q.enclosingClass + ':' + (q.line + 1), () => vscode.postMessage({ type: 'jump', uri: q.uri, line: q.line }), q.detail));
            card.appendChild(qw);
          }
        }
        body.appendChild(card);

        // 2. Spring Cache Map
        if (m.cacheOps && m.cacheOps.length) {
          const cCard = document.createElement('div'); cCard.className = 'card';
          const ch = document.createElement('h2'); ch.textContent = 'Spring Cache Operations (' + m.cacheOps.length + ')';
          cCard.appendChild(ch);
          cCard.appendChild(mkResponsiveTable('Spring cache operations', ['Annotation', 'Cache Names', 'SpEL Key', 'Location'], (tb, headers) => {
            m.cacheOps.forEach((co, idx) => {
              const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
              if (idx >= 12) tr.className = 'defer-row';
              tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: co.uri, line: co.line }));
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge('@' + co.kind, co.kind === 'CacheEvict' ? 'var(--orange)' : 'var(--purple)'));
              const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = (co.cacheNames || []).join(', ') || '—';
              const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted'; td3.textContent = co.spelKey || 'default';
              const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'mono muted'; td4.textContent = co.enclosingClass + (co.memberName ? '.' + co.memberName + '()' : '');
              tr.append(td1, td2, td3, td4); tb.appendChild(tr);
            });
          }));
          body.appendChild(cCard);
        }

        // 3. Flyway & Liquibase Schema Migrations Timeline (paired with live Actuator status!)
        const liveMigs = (latestLive && latestLive.online && latestLive.migrations) ? latestLive.migrations : [];
        if (migs.length || liveMigs.length) {
          const mCard = document.createElement('div'); mCard.className = 'card';
          const mh = document.createElement('h2'); mh.textContent = 'Schema Migrations Timeline (' + migs.length + ' workspace' + (liveMigs.length ? ' • ' + liveMigs.length + ' live Actuator' : '') + ')';
          mCard.appendChild(mh);
          const liveById = new Map(liveMigs.map((lm) => [lm.id, lm]));
          for (const mig of migs) {
            const det = document.createElement('details'); det.className = 'mwg-details';
            const sum = document.createElement('summary');
            const live = liveById.get(mig.id);
            sum.append(
              mkBadge(mig.tool.toUpperCase() + ' ' + mig.version, 'var(--cyan)'),
              document.createTextNode(' ' + mig.description + ' '),
              mkBadge(live ? live.state : (mig.ddlOps.length + ' DDL ops'), live ? (/SUCCESS|EXECUTED|APPLIED/i.test(live.state) ? 'var(--green)' : 'var(--orange)') : 'var(--muted)')
            );
            det.appendChild(sum);
            const inner = document.createElement('div'); inner.className = 'pill-wrap'; inner.style.marginTop = '8px';
            inner.appendChild(mkPill('Open ' + mig.fileName, () => vscode.postMessage({ type: 'jump', uri: mig.uri, line: mig.line })));
            for (const op of mig.ddlOps.slice(0, 12)) {
              inner.appendChild(mkPill(op.op + ' ' + op.target + ' (L' + (op.line + 1) + ')', () => vscode.postMessage({ type: 'jump', uri: mig.uri, line: op.line })));
            }
            det.appendChild(inner);
            mCard.appendChild(det);
          }
          body.appendChild(mCard);
        }
      } else if (subView.magic === 'messaging') {
        // Outbound HTTP Clients & Spring Cloud Gateway
        const obCard = document.createElement('div'); obCard.className = 'card';
        const obh = document.createElement('h2'); obh.textContent = 'Outbound HTTP Clients & Spring Cloud (' + ob.clients.length + ' clients • ' + ob.gatewayRoutes.length + ' gateway routes)';
        obCard.appendChild(obh);
        if (!ob.clients.length && !ob.gatewayRoutes.length && !ob.refreshScopeBeans.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No @FeignClient, @HttpExchange, RestClient/WebClient/RestTemplate, or Spring Cloud Gateway routes detected.';
          obCard.appendChild(p);
        } else {
          if (ob.clients.length) {
            obCard.appendChild(mkResponsiveTable('Outbound HTTP clients', ['Client Type', 'Target / Base URL', 'Declared In', 'Endpoints'], (tb, headers) => {
              ob.clients.forEach((c, idx) => {
                const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
                if (idx >= 12) tr.className = 'defer-row';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line }));
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(c.kind + (c.isLoadBalanced ? ' @LoadBalanced' : ''), 'var(--cyan)'));
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = c.targetServiceOrUrl;
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted'; td3.textContent = c.enclosingClass + (c.fallback ? ' (fallback: ' + c.fallback + ')' : '');
                const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'mono muted'; td4.textContent = c.methods.length ? c.methods.slice(0, 4).map((x) => x.httpMethod + ' ' + x.path).join(', ') : '—';
                tr.append(td1, td2, td3, td4); tb.appendChild(tr);
              });
            }));
          }
          if (ob.gatewayRoutes.length) {
            const gwh = document.createElement('h3'); gwh.style.marginTop = '12px'; gwh.style.marginBottom = '6px'; gwh.textContent = 'Spring Cloud Gateway Routes';
            obCard.appendChild(gwh);
            obCard.appendChild(mkResponsiveTable('Spring Cloud Gateway routes', ['Route ID', 'Predicates', 'Target URI', 'Filters'], (tb, headers) => {
              for (const r of ob.gatewayRoutes) {
                const tr = document.createElement('tr'); tr.style.cursor = 'pointer';
                tr.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line }));
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.textContent = r.id;
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = (r.predicates || []).join(', ') || '—';
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono'; td3.textContent = r.targetUri;
                const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'muted'; td4.textContent = (r.filters || []).join(', ') || '—';
                tr.append(td1, td2, td3, td4); tb.appendChild(tr);
              }
            }));
          }
          if (ob.refreshScopeBeans.length || ob.configImports.length) {
            const pw = document.createElement('div'); pw.className = 'pill-wrap'; pw.style.marginTop = '10px';
            for (const rs of ob.refreshScopeBeans) pw.appendChild(mkPill('@RefreshScope ' + rs.className + (rs.memberName ? '.' + rs.memberName : ''), () => vscode.postMessage({ type: 'jump', uri: rs.uri, line: rs.line })));
            for (const ci of ob.configImports) pw.appendChild(mkPill('config.import: ' + ci.value, () => vscode.postMessage({ type: 'jump', uri: ci.uri, line: ci.line })));
            obCard.appendChild(pw);
          }
        }
        body.appendChild(obCard);

        // Messaging & Events Topology (Producer <-> Channel <-> Consumer)
        const msgCard = document.createElement('div'); msgCard.className = 'card';
        const msgh = document.createElement('h2'); msgh.textContent = 'Messaging, Streams & Event Channels (' + msg.channels.length + ')';
        msgCard.appendChild(msgh);
        if (!msg.channels.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No Kafka, RabbitMQ, SQS, JMS, Spring Cloud Stream, or ApplicationEvent channels detected yet.';
          msgCard.appendChild(p);
        } else {
          msgCard.appendChild(mkResponsiveTable('Messaging producers and consumers', ['Broker', 'Topic / Queue / Event', 'Publishers', 'Consumers'], (tb, headers) => {
            msg.channels.forEach((ch, idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(ch.broker.toUpperCase(), 'var(--purple)'));
              const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = ch.channel;
              const td3 = document.createElement('td'); td3.dataset.label = headers[2];
              const pw1 = document.createElement('div'); pw1.className = 'pill-wrap';
              if (!ch.producers.length) { const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = 'External'; pw1.appendChild(sp); }
              else for (const p of ch.producers) pw1.appendChild(mkPill(p.enclosingClass + ':' + (p.line + 1), () => vscode.postMessage({ type: 'jump', uri: p.uri, line: p.line }), p.api));
              td3.appendChild(pw1);
              const td4 = document.createElement('td'); td4.dataset.label = headers[3];
              const pw2 = document.createElement('div'); pw2.className = 'pill-wrap';
              if (!ch.consumers.length) { const sp = document.createElement('span'); sp.className = 'muted'; sp.textContent = 'External'; pw2.appendChild(sp); }
              else for (const c of ch.consumers) pw2.appendChild(mkPill(c.enclosingClass + '.' + c.methodName + '()' + (c.txPhase ? ' [' + c.txPhase + ']' : ''), () => vscode.postMessage({ type: 'jump', uri: c.uri, line: c.line }), '@' + c.annotation));
              td4.appendChild(pw2);
              tr.append(td1, td2, td3, td4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(msgCard);
      } else if (subView.magic === 'ecosystem') {
        // 1. Spring Batch Visual Job -> Step -> Reader/Processor/Writer
        if (batch.jobs.length || batch.steps.length || batch.components.length) {
          const bCard = document.createElement('div'); bCard.className = 'card';
          const bh = document.createElement('h2'); bh.textContent = 'Spring Batch Jobs & Steps (' + batch.jobs.length + ' jobs • ' + batch.steps.length + ' steps)';
          bCard.appendChild(bh);
          const stepByName = new Map(batch.steps.map((s) => [s.beanMethod, s]));
          for (const j of batch.jobs) {
            const flow = document.createElement('div'); flow.className = 'batch-flow'; flow.style.marginBottom = '8px';
            flow.appendChild(mkPill('Job: ' + j.jobName, () => vscode.postMessage({ type: 'jump', uri: j.uri, line: j.line })));
            for (const stRef of j.steps) {
              const st = stepByName.get(stRef);
              flow.appendChild(document.createTextNode('→'));
              const lbl = st ? 'Step: ' + st.stepName + (st.chunkSize ? ' (chunk=' + st.chunkSize + ')' : '') : 'Step: ' + stRef;
              flow.appendChild(mkPill(lbl, () => vscode.postMessage({ type: 'jump', uri: st ? st.uri : j.uri, line: st ? st.line : j.line })));
              if (st) {
                if (st.reader) flow.appendChild(mkBadge('R: ' + st.reader, 'var(--blue)'));
                if (st.processor) flow.appendChild(mkBadge('P: ' + st.processor, 'var(--green)'));
                if (st.writer) flow.appendChild(mkBadge('W: ' + st.writer, 'var(--orange)'));
                if (st.tasklet) flow.appendChild(mkBadge('Tasklet: ' + st.tasklet, 'var(--purple)'));
              }
            }
            bCard.appendChild(flow);
          }
          if (!batch.jobs.length && batch.steps.length) {
            const pw = document.createElement('div'); pw.className = 'pill-wrap';
            for (const st of batch.steps) pw.appendChild(mkPill('Step: ' + st.stepName + (st.chunkSize ? ' chunk=' + st.chunkSize : ''), () => vscode.postMessage({ type: 'jump', uri: st.uri, line: st.line })));
            bCard.appendChild(pw);
          }
          body.appendChild(bCard);
        }

        // 2. Spring AI Pipeline, Configured Models & Tools
        const aiModels = ai.configuredModels || [];
        if (ai.components.length || ai.blockingWarnings.length || aiModels.length) {
          const aiCard = document.createElement('div'); aiCard.className = 'card';
          const aih = document.createElement('h2');
          aih.textContent = 'Spring AI Models (' + aiModels.length + '), Pipeline & @Tool Functions (' + ai.components.length + ')';
          aiCard.appendChild(aih);
          if (aiModels.length) {
            const mw = document.createElement('div'); mw.className = 'pill-wrap'; mw.style.marginBottom = '10px';
            for (const m of aiModels) {
              const label = '🤖 ' + m.provider + ' • ' + m.modelId + ' [' + m.kind + ']' + (m.deprecatedReason ? ' ⚠deprecated' : '');
              const tip = (m.propertyKey ? m.propertyKey + ' — ' : 'Code — ') + (m.deprecatedReason || 'Click to jump to configuration');
              const pill = mkPill(label, () => vscode.postMessage({ type: 'jump', uri: m.uri, line: m.line }), tip);
              if (m.deprecatedReason) pill.style.borderColor = 'var(--orange)';
              mw.appendChild(pill);
            }
            aiCard.appendChild(mw);
          }
          for (const w of ai.blockingWarnings) {
            const c = document.createElement('div'); c.className = 'callout warn'; c.style.marginBottom = '8px';
            c.textContent = '⚠ ' + w.expression + ' inside ' + w.context + ' method ' + w.enclosingClass + '.' + w.methodName + '()';
            aiCard.appendChild(c);
          }
          const pw = document.createElement('div'); pw.className = 'pill-wrap';
          for (const comp of ai.components) {
            pw.appendChild(mkPill(comp.kind + ': ' + comp.name, () => vscode.postMessage({ type: 'jump', uri: comp.uri, line: comp.line }), comp.detail));
          }
          aiCard.appendChild(pw);
          body.appendChild(aiCard);
        }

        // 3. GraphQL & gRPC
        if (gql.operations.length || gql.schemaTypes.length || grpc.services.length || grpc.rpcs.length) {
          const apiCard = document.createElement('div'); apiCard.className = 'card';
          const apih = document.createElement('h2'); apih.textContent = 'GraphQL (' + gql.operations.length + ' ops) & gRPC (' + grpc.services.length + ' services, ' + grpc.rpcs.length + ' RPCs)';
          apiCard.appendChild(apih);
          const pw = document.createElement('div'); pw.className = 'pill-wrap';
          for (const op of gql.operations) {
            pw.appendChild(mkPill(
              'GraphQL ' + op.kind + ': ' + op.parentType + '.' + op.operationName + (op.hasNPlusOneRisk ? ' ⚠N+1' : ''),
              () => {
                if (op.kind === 'Query' || op.kind === 'Mutation') vscode.postMessage({ type: 'openGraphQl', kind: op.kind, operationName: op.operationName });
                else vscode.postMessage({ type: 'jump', uri: op.uri, line: op.line });
              },
              'Click Query/Mutation to execute in Quick HTTP Drawer'
            ));
          }
          for (const s of grpc.services) pw.appendChild(mkPill('gRPC @GrpcService ' + s.className, () => vscode.postMessage({ type: 'jump', uri: s.uri, line: s.line })));
          for (const r of grpc.rpcs) pw.appendChild(mkPill('rpc ' + r.serviceName + '.' + r.rpcName + '(' + r.requestType + ')→' + r.responseType, () => vscode.postMessage({ type: 'jump', uri: r.uri, line: r.line })));
          apiCard.appendChild(pw);
          body.appendChild(apiCard);
        }

        // 4. Spring TestContext Cache Audit
        const tCard = document.createElement('div'); tCard.className = 'card';
        const th = document.createElement('h2');
        th.textContent = 'Spring TestContext Cache Intelligence (' + testAudit.suites.length + ' suites • ~' + testAudit.estimatedContextBoots + ' Spring context boots)';
        tCard.appendChild(th);
        for (const rec of testAudit.recommendations || []) {
          const box = document.createElement('div'); box.className = 'callout warn'; box.style.marginBottom = '8px';
          box.textContent = '⚠ ' + rec;
          tCard.appendChild(box);
        }
        if (!testAudit.suites.length) {
          const p = document.createElement('div'); p.className = 'muted';
          p.textContent = 'No Spring test suites (@SpringBootTest, @WebMvcTest, @DataJpaTest, etc.) detected in src/test.';
          tCard.appendChild(p);
        } else {
          tCard.appendChild(mkResponsiveTable('Spring test suites and context cache groups', ['Test Class', 'Slice', 'Mocks / Containers', 'Action'], (tb, headers) => {
            testAudit.suites.forEach((s, idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.style.cursor = 'pointer';
              td1.textContent = s.className; td1.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: s.uri, line: s.line }));
              const td2 = document.createElement('td'); td2.dataset.label = headers[1];
              td2.appendChild(mkBadge(s.sliceKind + (s.hasDirtiesContext ? ' ⚠@DirtiesContext' : ''), s.hasDirtiesContext ? 'var(--red)' : 'var(--blue)'));
              const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'muted mono';
              const bits = [];
              if (s.mockBeans.length) bits.push('mocks:' + s.mockBeans.join(','));
              if (s.containers.length) bits.push('OCI:' + s.containers.join(','));
              if (s.profiles.length) bits.push('profiles:' + s.profiles.join(','));
              td3.textContent = bits.join(' | ') || 'clean context';
              const td4 = document.createElement('td'); td4.dataset.label = headers[3];
              const runB = document.createElement('button'); runB.type = 'button'; runB.textContent = '▶ Run';
              runB.addEventListener('click', () => vscode.postMessage({ type: 'runTest', className: s.className }));
              td4.appendChild(runB);
              tr.append(td1, td2, td3, td4); tb.appendChild(tr);
            });
          }));
        }
        body.appendChild(tCard);

        // 5. Spring Modulith Modules & Interactive Architecture Diagram (#2017)
        const mod = vizState.modulith || { modules: [], edges: [], violations: [] };
        if (mod.modules.length) {
          const mCard = document.createElement('div'); mCard.className = 'card';
          const mHead = document.createElement('div'); mHead.className = 'row'; mHead.style.justifyContent = 'space-between'; mHead.style.marginBottom = '8px';
          const mh = document.createElement('h2'); mh.style.margin = '0';
          mh.textContent = 'Spring Modulith Architecture (' + mod.modules.length + ' modules • ' + (mod.edges || []).length + ' dependencies • ' + mod.violations.length + ' violations)';
          const mCopy = document.createElement('button'); mCopy.type = 'button'; mCopy.textContent = 'Copy Mermaid';
          mCopy.addEventListener('click', () => {
            const mLines = ['flowchart LR'];
            for (const md of mod.modules) {
              const id = md.moduleName.replace(/[^A-Za-z0-9_]/g, '_');
              mLines.push('  ' + id + '["' + md.moduleName + ' (' + (md.exposedCount || 0) + ' API / ' + (md.internalCount || 0) + ' internal)"]' );
            }
            for (const e of (mod.edges || [])) {
              const f = e.from.replace(/[^A-Za-z0-9_]/g, '_');
              const t = e.to.replace(/[^A-Za-z0-9_]/g, '_');
              const arrow = e.violation ? '-. "⚠ ' + e.violation + ' (' + e.count + ')" .->' : '-->|' + e.count + '|';
              mLines.push('  ' + f + ' ' + arrow + ' ' + t);
            }
            vscode.postMessage({ type: 'copyText', text: mLines.join('\n'), label: 'Spring Modulith Mermaid diagram' });
            announceStatus('Copied Spring Modulith Mermaid diagram');
          });
          mHead.append(mh, mCopy);
          mCard.appendChild(mHead);

          // Theme-aware, keyboard-accessible SVG Module Dependency Diagram
          const ns = 'http://www.w3.org/2000/svg';
          const mods = mod.modules;
          const cols = Math.min(4, Math.max(1, mods.length));
          const boxW = 196, boxH = 62, gapX = 56, gapY = 48, pad = 20;
          const rows = Math.ceil(mods.length / cols);
          const svgW = pad * 2 + cols * boxW + (cols - 1) * gapX;
          const svgH = pad * 2 + rows * boxH + (rows - 1) * gapY + 10;
          const svg = document.createElementNS(ns, 'svg');
          svg.setAttribute('viewBox', '0 0 ' + svgW + ' ' + svgH);
          svg.setAttribute('role', 'img');
          svg.setAttribute('aria-label', 'Spring Modulith dependency diagram with ' + mods.length + ' modules and ' + (mod.edges || []).length + ' dependencies');
          svg.style.width = '100%';
          svg.style.maxHeight = '320px';
          svg.style.display = 'block';
          svg.style.marginBottom = mod.violations.length ? '10px' : '0';
          svg.style.background = 'var(--surface)';
          svg.style.border = '1px solid var(--border-soft)';
          svg.style.borderRadius = '8px';

          const defs = document.createElementNS(ns, 'defs');
          const mkMarker = (id, fill) => {
            const mk = document.createElementNS(ns, 'marker');
            mk.setAttribute('id', id); mk.setAttribute('markerWidth', '8'); mk.setAttribute('markerHeight', '8');
            mk.setAttribute('refX', '7'); mk.setAttribute('refY', '4'); mk.setAttribute('orient', 'auto');
            const p = document.createElementNS(ns, 'path'); p.setAttribute('d', 'M0,1 L7,4 L0,7 Z'); p.setAttribute('fill', fill);
            mk.appendChild(p); return mk;
          };
          defs.append(mkMarker('modArrowOk', 'var(--green)'), mkMarker('modArrowErr', 'var(--red)'));
          svg.appendChild(defs);

          const posByName = {};
          mods.forEach((md, idx) => {
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const x = pad + col * (boxW + gapX);
            const y = pad + row * (boxH + gapY);
            posByName[md.moduleName] = { x, y, cx: x + boxW / 2, cy: y + boxH / 2, md };
          });

          // Draw dependency edges first
          for (const e of (mod.edges || [])) {
            const src = posByName[e.from];
            const dst = posByName[e.to];
            if (!src || !dst) continue;
            const dx = dst.cx - src.cx;
            const dy = dst.cy - src.cy;
            const x1 = src.cx + (Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? boxW / 2 : -boxW / 2) : 0);
            const y1 = src.cy + (Math.abs(dy) > Math.abs(dx) ? (dy > 0 ? boxH / 2 : -boxH / 2) : 0);
            const x2 = dst.cx - (Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? boxW / 2 : -boxW / 2) : 0);
            const y2 = dst.cy - (Math.abs(dy) > Math.abs(dx) ? (dy > 0 ? boxH / 2 : -boxH / 2) : 0);
            const mx = (x1 + x2) / 2;
            const my = (y1 + y2) / 2 - (Math.abs(dy) < 10 ? 18 : 0);
            const pathEl = document.createElementNS(ns, 'path');
            pathEl.setAttribute('d', 'M ' + x1 + ' ' + y1 + ' Q ' + mx + ' ' + my + ' ' + x2 + ' ' + y2);
            pathEl.setAttribute('fill', 'none');
            pathEl.setAttribute('stroke', e.violation ? 'var(--red)' : 'var(--green)');
            pathEl.setAttribute('stroke-width', e.violation ? '2.2' : '1.6');
            if (e.violation) pathEl.setAttribute('stroke-dasharray', '5,3');
            pathEl.setAttribute('marker-end', e.violation ? 'url(#modArrowErr)' : 'url(#modArrowOk)');
            const eTitle = document.createElementNS(ns, 'title');
            eTitle.textContent = e.from + ' → ' + e.to + ' (' + e.count + (e.violation ? ', violation: ' + e.violation : '') + ')';
            pathEl.appendChild(eTitle);
            svg.appendChild(pathEl);
          }

          // Draw keyboard-accessible module boxes (replaces duplicate module pill list)
          mods.forEach((md) => {
            const p = posByName[md.moduleName];
            const hasViolation = mod.violations.some((v) => v.targetModule === md.moduleName || v.sourcePackage.startsWith(md.basePackage));
            const g = document.createElementNS(ns, 'g');
            g.setAttribute('class', 'modulith-node');
            g.setAttribute('role', 'button');
            g.setAttribute('tabindex', '0');
            g.setAttribute('aria-label', (md.declarationKind === 'explicit' ? '@ApplicationModule ' : 'Module ') + md.moduleName + ' (' + md.basePackage + '), ' + (md.exposedCount || 0) + ' API, ' + (md.internalCount || 0) + ' internal');
            const jumpToMod = () => vscode.postMessage({ type: 'jump', uri: md.uri, line: md.line });
            g.addEventListener('click', jumpToMod);
            g.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter') { ev.preventDefault(); jumpToMod(); }
              else if (ev.key === ' ') { ev.preventDefault(); }
            });
            g.addEventListener('keyup', (ev) => {
              if (ev.key === ' ') jumpToMod();
            });
            const mTitle = document.createElementNS(ns, 'title');
            mTitle.textContent = md.basePackage + ' — Click or press Enter to jump';
            const rect = document.createElementNS(ns, 'rect');
            rect.setAttribute('x', String(p.x)); rect.setAttribute('y', String(p.y));
            rect.setAttribute('width', String(boxW)); rect.setAttribute('height', String(boxH));
            rect.setAttribute('rx', '8');
            rect.setAttribute('fill', 'var(--surface-alt)');
            rect.setAttribute('stroke', hasViolation ? 'var(--red)' : md.declarationKind === 'explicit' ? 'var(--blue)' : 'var(--border)');
            rect.setAttribute('stroke-width', '1.6');
            const t1 = document.createElementNS(ns, 'text');
            t1.setAttribute('x', String(p.x + 12)); t1.setAttribute('y', String(p.y + 24));
            t1.setAttribute('fill', 'var(--fg)'); t1.setAttribute('font-size', '12.5'); t1.setAttribute('font-weight', '700');
            t1.textContent = md.moduleName + (md.declarationKind === 'explicit' ? ' ★' : '');
            const t2 = document.createElementNS(ns, 'text');
            t2.setAttribute('x', String(p.x + 12)); t2.setAttribute('y', String(p.y + 44));
            t2.setAttribute('fill', 'var(--muted)'); t2.setAttribute('font-size', '10.5');
            t2.textContent = (md.exposedCount || 0) + ' API • ' + (md.internalCount || 0) + ' internal';
            g.append(mTitle, rect, t1, t2);
            svg.appendChild(g);
          });
          mCard.appendChild(svg);

          for (const v of mod.violations.slice(0, 8)) {
            const c = document.createElement('button'); c.type = 'button'; c.className = 'callout warn';
            c.style.width = '100%'; c.style.textAlign = 'start'; c.style.marginBottom = '6px';
            c.textContent = '⚠ [' + (v.kind || 'violation') + '] ' + v.sourceFile + ' → ' + v.importedType + ' (module ' + v.targetModule + ')';
            c.addEventListener('click', () => vscode.postMessage({ type: 'jump', uri: v.uri, line: v.line }));
            mCard.appendChild(c);
          }

          body.appendChild(mCard);
        }
      }
    }

    function renderDependenciesExplorer(body, depModel) {
      const cats = vizState.libCategories || {};
      const hero = document.createElement('div'); hero.className = 'card';
      const topRow = document.createElement('div'); topRow.className = 'row'; topRow.style.justifyContent = 'space-between';
      const hd = document.createElement('div'); hd.className = 'muted';
      const metaBits = [
        depModel.projectDeps.length + ' workspace deps',
        depModel.catalog.length + ' catalog profiles',
      ];
      if (depModel.springBootVersion) metaBits.push('Spring Boot ' + depModel.springBootVersion);
      if (depModel.javaVersion) metaBits.push('Java ' + depModel.javaVersion);
      if (depModel.buildTools && depModel.buildTools.length) metaBits.push(depModel.buildTools.join(' + ').toUpperCase());
      hd.textContent = metaBits.join(' • ');

      const modeBtns = document.createElement('div'); modeBtns.className = 'sub-pills';
      const projBtn = document.createElement('button'); projBtn.type = 'button';
      projBtn.className = depViewMode === 'project' ? 'active' : '';
      projBtn.textContent = 'My Project (' + depModel.projectDeps.length + ')';
      projBtn.addEventListener('click', () => { depViewMode = 'project'; depCategoryFilter = 'all'; renderMagicWorkspace(); });

      const guideBtn = document.createElement('button'); guideBtn.type = 'button';
      guideBtn.className = depViewMode === 'guide' ? 'active' : '';
      guideBtn.textContent = 'Field Guide (' + depModel.catalog.length + ')';
      guideBtn.addEventListener('click', () => { depViewMode = 'guide'; depCategoryFilter = 'all'; renderMagicWorkspace(); });
      modeBtns.append(projBtn, guideBtn);
      topRow.append(hd, modeBtns);

      // Search + Category Ribbon
      const controls = document.createElement('div'); controls.className = 'row'; controls.style.marginTop = '8px';
      const searchIn = document.createElement('input'); searchIn.type = 'search'; searchIn.style.flex = '1';
      searchIn.setAttribute('aria-label', 'Search dependencies and connectors');
      searchIn.placeholder = 'Search library, connector, protocol (HTTP, JDBC, Kafka, Redis, AOP), gotcha, or exception...';
      searchIn.value = depSearchQuery;
      controls.appendChild(searchIn);

      const sourceList = depViewMode === 'project' ? depModel.projectDeps : depModel.catalog;
      const catCounts = {};
      for (const item of sourceList) {
        catCounts[item.category] = (catCounts[item.category] || 0) + 1;
      }

      const ribbon = document.createElement('div'); ribbon.className = 'dep-ribbon';
      const allChip = document.createElement('button'); allChip.type = 'button';
      allChip.className = 'dep-cat-chip' + (depCategoryFilter === 'all' ? ' active' : '');
      allChip.textContent = '✨ All (' + sourceList.length + ')';
      allChip.addEventListener('click', () => { depCategoryFilter = 'all'; renderMagicWorkspace(); });
      ribbon.appendChild(allChip);

      for (const [catKey, meta] of Object.entries(cats)) {
        const cnt = catCounts[catKey] || 0;
        if (cnt === 0) continue;
        const ch = document.createElement('button'); ch.type = 'button';
        ch.className = 'dep-cat-chip' + (depCategoryFilter === catKey ? ' active' : '');
        ch.textContent = meta.emoji + ' ' + meta.label + ' (' + cnt + ')';
        ch.addEventListener('click', () => { depCategoryFilter = depCategoryFilter === catKey ? 'all' : catKey; renderMagicWorkspace(); });
        ribbon.appendChild(ch);
      }

      hero.append(topRow, controls, ribbon);
      body.appendChild(hero);

      const gridHost = document.createElement('div');
      body.appendChild(gridHost);

      const renderDepCards = () => {
        gridHost.textContent = '';
        const q = depSearchQuery.trim().toLowerCase();
        const filtered = sourceList.filter((item) => {
          if (depCategoryFilter !== 'all' && item.category !== depCategoryFilter) return false;
          if (!q) return true;
          const hay = [
            item.name, item.nickname, item.artifactId || '', item.groupId || '',
            item.protocol || '', item.tagline || '', item.underTheHood || '',
            ...(item.gotchas || []), ...(item.commonExceptions || []), ...(item.pullsIn || []),
          ].join(' ').toLowerCase();
          return hay.includes(q);
        });

        if (!filtered.length) {
          const empty = document.createElement('div'); empty.className = 'card muted';
          empty.textContent = depViewMode === 'project' && depModel.projectDeps.length === 0
            ? 'No pom.xml or build.gradle dependencies detected in this workspace yet — switch to "Field Guide" to browse all Java & Spring connectors!'
            : 'No libraries match your filter.';
          gridHost.appendChild(empty);
          return;
        }

        const grid = document.createElement('div'); grid.className = 'dep-grid';
        for (const item of filtered) {
          const libId = item.catalogId || item.id || '';
          const isFocused = Boolean(focusedDepLibId && libId === focusedDepLibId);
          const card = document.createElement('div');
          card.className = 'dep-card' + (isFocused ? ' focused' : '');
          card.style.borderTop = '2px solid ' + (item.color || 'var(--blue)');
          if (libId) card.setAttribute('data-dep-lib-id', libId);

          const head = document.createElement('div'); head.className = 'dep-card-head';
          const tw = document.createElement('div'); tw.className = 'dep-title-wrap';
          const em = document.createElement('span'); em.className = 'dep-emoji'; em.textContent = item.emoji || '📦';
          const tCol = document.createElement('div');
          const nm = document.createElement('div'); nm.className = 'dep-name'; nm.textContent = item.name;
          const nick = document.createElement('div'); nick.className = 'dep-nickname'; nick.textContent = '“' + item.nickname + '”';
          tCol.append(nm, nick);
          tw.append(em, tCol);

          const badgeCol = document.createElement('div'); badgeCol.className = 'row';
          if (depViewMode === 'project') {
            if (item.version) badgeCol.appendChild(mkBadge(item.version, 'var(--blue)'));
            if (item.scope && item.scope !== 'compile') badgeCol.appendChild(mkBadge(item.scope, 'var(--orange)'));
          } else {
            if (item.installed) badgeCol.appendChild(mkBadge('✓ In Project', 'var(--green)'));
            else badgeCol.appendChild(mkBadge(item.categoryLabel, item.color || 'var(--muted)'));
          }
          head.append(tw, badgeCol);
          card.appendChild(head);

          if (item.groupId && item.artifactId) {
            const coord = document.createElement('div'); coord.className = 'dep-coord';
            coord.textContent = item.groupId + ':' + item.artifactId;
            card.appendChild(coord);
          } else if (item.matchArtifacts && item.matchArtifacts.length) {
            const coord = document.createElement('div'); coord.className = 'dep-coord';
            coord.textContent = item.matchArtifacts.slice(0, 3).join(' • ');
            card.appendChild(coord);
          }

          if (item.protocol) {
            const pr = document.createElement('div'); pr.className = 'dep-proto';
            pr.textContent = '🔌 ' + item.protocol;
            card.appendChild(pr);
          }

          const tag = document.createElement('div'); tag.style.fontSize = '0.86em'; tag.textContent = item.tagline;
          card.appendChild(tag);

          // Live workspace telemetry strip on project cards
          const liveStrip = document.createElement('div'); liveStrip.className = 'pill-wrap';
          if (item.uri) {
            liveStrip.appendChild(mkPill(
              (item.buildTool === 'gradle' ? 'build.gradle' : 'pom.xml') + ':' + (item.line + 1),
              () => vscode.postMessage({ type: 'jump', uri: item.uri, line: item.line }),
              'Jump to dependency declaration'
            ));
          }
          if (item.matchedProps && item.matchedProps.length) {
            liveStrip.appendChild(mkBadge('⚙ ' + item.matchedProps.length + ' config keys', 'var(--cyan)'));
          }
          if (item.matchedBeans && item.matchedBeans.length) {
            liveStrip.appendChild(mkBadge('☕ ' + item.matchedBeans.length + ' files use it', 'var(--green)'));
          }
          if (item.matchedDocker && item.matchedDocker.length) {
            for (const d of item.matchedDocker) {
              liveStrip.appendChild(mkBadge('OCI: ' + d.name + (d.ports && d.ports.length ? ' :' + d.ports[0] : ''), 'var(--orange)'));
            }
          }
          if (liveStrip.childElementCount > 0) card.appendChild(liveStrip);

          // Expandable Deep-Dive Blueprint
          if (item.underTheHood || (item.gotchas && item.gotchas.length) || (item.matchedProps && item.matchedProps.length) || (item.matchedBeans && item.matchedBeans.length)) {
            const details = document.createElement('details'); details.className = 'dep-details';
            if (isFocused) details.open = true;
            const sum = document.createElement('summary');
            sum.textContent = 'Under the Hood, Auto-Config & Gotchas';
            details.appendChild(sum);

            if (item.underTheHood) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'How It Works Under the Hood';
              const p = document.createElement('div'); p.style.fontSize = '0.84em'; p.className = 'muted'; p.textContent = item.underTheHood;
              details.append(lbl, p);
            }

            if (item.pullsIn && item.pullsIn.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Transitive Stack';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const x of item.pullsIn) pw.appendChild(mkBadge(x, 'var(--fg)'));
              details.append(lbl, pw);
            }

            if (item.springAutoConfig && item.springAutoConfig.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Spring Boot Auto-Configuration';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const ac of item.springAutoConfig) pw.appendChild(mkBadge(ac, 'var(--green)'));
              details.append(lbl, pw);
            }

            if (item.matchedProps && item.matchedProps.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Configured in Your Repo';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const pr of item.matchedProps) {
                pw.appendChild(mkPill(pr.key + ' = ' + pr.value, () => vscode.postMessage({ type: 'jump', uri: pr.uri, line: pr.line })));
              }
              details.append(lbl, pw);
            }

            if (item.matchedBeans && item.matchedBeans.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Imported By Your Classes';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const b of item.matchedBeans) {
                pw.appendChild(mkPill(b.name, () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line })));
              }
              details.append(lbl, pw);
            }

            if (item.gotchas && item.gotchas.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Production Gotchas & Tuning';
              details.appendChild(lbl);
              for (const g of item.gotchas) {
                const gb = document.createElement('div'); gb.className = 'dep-gotcha'; gb.textContent = '⚠ ' + g;
                details.appendChild(gb);
              }
            }

            if (item.commonExceptions && item.commonExceptions.length) {
              const lbl = document.createElement('div'); lbl.className = 'dep-section-lbl'; lbl.textContent = 'Signature Exceptions';
              const pw = document.createElement('div'); pw.className = 'pill-wrap';
              for (const ex of item.commonExceptions) pw.appendChild(mkBadge(ex, 'var(--err)'));
              details.append(lbl, pw);
            }

            card.appendChild(details);
          }

          grid.appendChild(card);
        }
        gridHost.appendChild(grid);
      };

      searchIn.addEventListener('input', () => { depSearchQuery = searchIn.value; renderDepCards(); });
      renderDepCards();
    }

    // ==================== WORKSPACE 3: CONCURRENCY & RUNTIME ====================
    function initSimState() {
      simState = {
        tick: 0,
        carriers: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, reqId: null, mode: 'idle' })),
        reqs: Array.from({ length: simReqCount }, (_, i) => ({
          id: i + 1, phase: 'queued', remaining: 0, progress: 0, totalWork: 10, doneWork: 0, carrierId: null,
        })),
        lockOwner: null,
        dbPermits: 4,
      };
    }

    function stepSimulation() {
      if (!simState) initSimState();
      const s = simState;
      if (s.reqs.every((r) => r.phase === 'done')) { pauseAllTimers(); updateSimDom(); return; }
      s.tick++;
      for (const r of s.reqs) {
        if (r.phase === 'done' || r.phase === 'queued' || r.phase === 'lockWait') continue;
        r.remaining--; r.doneWork++;
        r.progress = Math.min(100, Math.round((r.doneWork / r.totalWork) * 100));
        if (r.remaining <= 0) {
          if (r.phase === 'cpu1') {
            if (simScenario === 'platform') {
              r.phase = 'io'; r.remaining = 6;
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) c.mode = 'blocked';
            } else if (simScenario === 'virtual') {
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) { c.reqId = null; c.mode = 'idle'; }
              r.carrierId = null; r.phase = 'io'; r.remaining = 6;
            } else if (simScenario === 'pinning') {
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) c.mode = 'pinned';
              if (s.lockOwner === null) { s.lockOwner = r.id; r.phase = 'io'; r.remaining = 6; }
              else r.phase = 'lockWait';
            } else if (simScenario === 'funnel') {
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) { c.reqId = null; c.mode = 'idle'; }
              r.carrierId = null;
              if (s.dbPermits > 0) { s.dbPermits--; r.phase = 'io'; r.remaining = 6; } else r.phase = 'lockWait';
            }
          } else if (r.phase === 'io') {
            if (simScenario === 'pinning' && s.lockOwner === r.id) s.lockOwner = null;
            if (simScenario === 'funnel') s.dbPermits++;
            if (r.carrierId !== null) {
              r.phase = 'cpu2'; r.remaining = 2;
              const c = s.carriers.find((x) => x.id === r.carrierId); if (c) c.mode = 'cpu';
            } else {
              const free = s.carriers.find((c) => c.reqId === null);
              if (free) { free.reqId = r.id; free.mode = 'cpu'; r.carrierId = free.id; r.phase = 'cpu2'; r.remaining = 2; }
              else r.remaining = 1;
            }
          } else if (r.phase === 'cpu2') {
            r.phase = 'done'; r.progress = 100;
            const c = s.carriers.find((x) => x.id === r.carrierId); if (c) { c.reqId = null; c.mode = 'idle'; }
            r.carrierId = null;
          }
        }
      }
      if (simScenario === 'pinning' && s.lockOwner === null) {
        const w = s.reqs.find((r) => r.phase === 'lockWait');
        if (w) { s.lockOwner = w.id; w.phase = 'io'; w.remaining = 6; }
      } else if (simScenario === 'funnel') {
        while (s.dbPermits > 0) {
          const w = s.reqs.find((r) => r.phase === 'lockWait');
          if (!w) break;
          s.dbPermits--; w.phase = 'io'; w.remaining = 6;
        }
      }
      for (const c of s.carriers) {
        if (c.reqId !== null) continue;
        const nextReq = s.reqs.find((r) => r.phase === 'queued');
        if (!nextReq) break;
        c.reqId = nextReq.id; c.mode = 'cpu'; nextReq.carrierId = c.id; nextReq.phase = 'cpu1'; nextReq.remaining = 2;
      }
      updateSimDom();
    }

    function buildSimStageDom() {
      const carriersEl = document.getElementById('sim-carriers');
      const lanesEl = document.getElementById('sim-lanes');
      if (!carriersEl || !lanesEl || !simState) return;
      carriersEl.textContent = ''; lanesEl.textContent = '';
      const carrierRefs = simState.carriers.map(() => {
        const slot = document.createElement('div'); slot.className = 'carrier-slot';
        const l = document.createElement('span'); const r = document.createElement('span');
        slot.append(l, r); carriersEl.appendChild(slot);
        return { slot, l, r };
      });
      const extraSlot = document.createElement('div'); extraSlot.className = 'carrier-slot'; extraSlot.hidden = true;
      carriersEl.appendChild(extraSlot);
      const laneRefs = simState.reqs.map((r) => {
        const row = document.createElement('div'); row.className = 'req-lane';
        const lbl = document.createElement('span'); lbl.textContent = 'R#' + r.id;
        const track = document.createElement('div'); track.className = 'req-track';
        const fill = document.createElement('div'); fill.className = 'req-fill';
        track.appendChild(fill);
        const st = document.createElement('span');
        row.append(lbl, track, st); lanesEl.appendChild(row);
        return { fill, st };
      });
      simDom = {
        statsBar: document.getElementById('sim-stats-bar'),
        playBtn: document.getElementById('sim-play-btn'),
        carrierRefs, extraSlot, laneRefs, reqCount: simState.reqs.length,
      };
    }

    function updateSimDom() {
      if (!simState) return;
      if (!simDom || !simDom.carrierRefs[0]?.slot.isConnected || simDom.reqCount !== simState.reqs.length) buildSimStageDom();
      if (!simDom) return;
      const s = simState;
      let done = 0, queued = 0, inIo = 0, mounted = 0;
      for (const r of s.reqs) {
        if (r.phase === 'done') done++;
        else if (r.phase === 'queued' || r.phase === 'lockWait') queued++;
        else if (r.phase === 'io') inIo++;
      }
      for (const c of s.carriers) if (c.reqId !== null) mounted++;
      if (simDom.statsBar) simDom.statsBar.textContent = 'Tick ' + s.tick + ' • Done ' + done + '/' + s.reqs.length + ' • Mounted ' + mounted + '/4 • I/O ' + inIo + ' • Queued ' + queued;
      for (let i = 0; i < s.carriers.length; i++) {
        const c = s.carriers[i]; const ref = simDom.carrierRefs[i];
        ref.slot.className = 'carrier-slot' + (c.mode === 'cpu' ? ' busy' : c.mode === 'blocked' ? ' blocked' : c.mode === 'pinned' ? ' pinned' : '');
        ref.l.textContent = (simScenario === 'platform' ? 'OS Thread #' : 'Carrier #') + c.id;
        ref.r.textContent = c.reqId === null ? 'IDLE' : c.mode === 'cpu' ? 'R#' + c.reqId + ' CPU' : c.mode === 'pinned' ? 'R#' + c.reqId + ' PIN/LOCK' : 'R#' + c.reqId + ' I/O BLK';
      }
      if (simScenario === 'funnel') {
        simDom.extraSlot.hidden = false; simDom.extraSlot.className = 'carrier-slot ' + (s.dbPermits === 0 ? 'blocked' : 'busy');
        simDom.extraSlot.textContent = 'HikariCP / Bulkhead: ' + s.dbPermits + '/4 free';
      } else if (simScenario === 'pinning') {
        simDom.extraSlot.hidden = false; simDom.extraSlot.className = 'carrier-slot ' + (s.lockOwner ? 'pinned' : '');
        simDom.extraSlot.textContent = s.lockOwner ? 'Monitor held by R#' + s.lockOwner : 'Singleton Monitor: FREE';
      } else simDom.extraSlot.hidden = true;

      for (let i = 0; i < s.reqs.length; i++) {
        const r = s.reqs[i]; const ref = simDom.laneRefs[i];
        ref.fill.style.width = r.progress + '%';
        ref.fill.style.background = r.phase === 'done' ? 'var(--green)' : r.phase === 'io' ? (simScenario === 'virtual' ? 'var(--blue)' : simScenario === 'pinning' ? 'var(--red)' : 'var(--orange)') : r.phase === 'lockWait' ? 'var(--red)' : r.phase === 'queued' ? 'var(--muted)' : 'var(--cyan)';
        ref.st.style.color = r.phase === 'done' ? 'var(--green)' : r.phase === 'lockWait' ? 'var(--red)' : 'var(--muted)';
        ref.st.textContent = r.phase === 'done' ? 'DONE' : r.phase === 'queued' ? 'QUEUED' : r.phase === 'lockWait' ? (simScenario === 'funnel' ? 'WAIT POOL' : 'BLOCKED') : r.phase === 'io' ? (simScenario === 'virtual' ? 'UNMOUNTED' : 'I/O WAIT') : 'CPU (C#' + r.carrierId + ')';
      }
      if (simDom.playBtn) simDom.playBtn.textContent = simTimer ? '⏸ Pause' : '▶ Run';
    }

    function renderConcurrencyWorkspace() {
      if (!vizState) return;
      const cm = vizState.concurrency;
      renderSubBar('conc-sub-bar', 'concurrency', [
        { key: 'topology', label: 'Pool & Lock Topology' },
        { key: 'sim', label: 'VT vs Platform Sim' },
        { key: 'live', label: 'Live Threads / jcmd / JFR' },
        { key: 'health', label: 'Health & Actuator' },
        { key: 'memory', label: 'JVM Memory & GC' },
      ]);
      const body = document.getElementById('conc-body');
      body.textContent = '';

      if (subView.concurrency === 'topology') {
        const hero = document.createElement('div'); hero.className = 'hero-card';
        hero.style.borderInlineStartColor = cm.virtualThreadsEnabled ? 'var(--cyan)' : 'var(--orange)';
        const ht = document.createElement('strong'); ht.textContent = cm.virtualThreadsEnabled ? '⚡ Virtual Threads ENABLED' : '🧵 Platform Thread Pools';
        const hd = document.createElement('div'); hd.className = 'muted';
        hd.textContent = cm.configPools.length + ' YAML pools • ' + cm.codeExecutors.length + ' code executors • ' + cm.threadHops.length + ' thread hops • ' + cm.locks.length + ' locks';
        hero.append(ht, hd); body.appendChild(hero);

        for (const f of cm.funnels || []) {
          const box = document.createElement('div'); box.className = 'callout' + (f.severity === 'warn' ? ' warn' : '');
          const t = document.createElement('strong'); t.textContent = (f.severity === 'warn' ? '⚠ ' : 'ℹ ') + f.title;
          const d = document.createElement('div'); d.className = 'muted'; d.textContent = f.detail;
          box.append(t, d); body.appendChild(box);
        }

        const grid = document.createElement('div'); grid.className = 'grid-auto';
        const mkBox = (title, color, items) => {
          const box = document.createElement('div'); box.className = 'layer-box';
          const head = document.createElement('div'); head.className = 'layer-head'; head.style.borderColor = color;
          const t = document.createElement('span'); t.textContent = title;
          const c = document.createElement('span'); c.style.color = color; c.textContent = String(items.length);
          head.append(t, c);
          const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
          if (!items.length) { const s = document.createElement('span'); s.className = 'muted'; s.textContent = 'None detected'; wrap.appendChild(s); }
          else for (const it of items) wrap.appendChild(mkPill(it.label, it.onClick, it.title));
          box.append(head, wrap); grid.appendChild(box);
        };

        mkBox('Configured Pools', 'var(--cyan)', cm.configPools.map((p) => ({ label: p.name + ': ' + p.capacity, title: p.note, onClick: () => {} })));
        mkBox('Code Executors', 'var(--gold)', cm.codeExecutors.map((e) => ({ label: e.name + ' (' + e.enclosingClass + ':' + (e.line + 1) + ')', title: e.detail, onClick: () => vscode.postMessage({ type: 'jump', uri: e.uri, line: e.line }) })));
        mkBox('Thread Hops', 'var(--green)', [
          ...cm.threadHops.map((h) => ({ label: h.label + ' (' + h.enclosingClass + ':' + (h.line + 1) + ')', onClick: () => vscode.postMessage({ type: 'jump', uri: h.uri, line: h.line }) })),
          ...cm.scheduledTriggers.map((st) => ({ label: st.label, onClick: () => vscode.postMessage({ type: 'jump', uri: st.uri, line: st.line }) })),
        ]);
        mkBox('Locks & Boundaries', 'var(--orange)', [
          ...(cm.contextBoundaries || []).map((b) => ({ label: (b.kind === 'transactionalThreadHop' ? '⚠ ' : '🧵 ') + b.enclosingClass + ':' + (b.line + 1) + ' ' + b.label, title: b.detail, onClick: () => vscode.postMessage({ type: 'jump', uri: b.uri, line: b.line }) })),
          ...cm.locks.slice(0, 14).map((l) => ({ label: (l.hasBlockingNearby ? '⚠ ' : '🔒 ') + l.enclosingClass + ':' + (l.line + 1) + ' ' + l.target, onClick: () => vscode.postMessage({ type: 'jump', uri: l.uri, line: l.line }) })),
        ]);
        body.appendChild(grid);
      } else if (subView.concurrency === 'sim') {
        const card = document.createElement('div'); card.className = 'card sim-stage';
        const row = document.createElement('div'); row.className = 'row'; row.style.marginBottom = '10px';
        const scenSel = document.createElement('select'); scenSel.setAttribute('aria-label', 'Concurrency scenario');
        [
          ['virtual', '1. Virtual Threads (M:N Unmounting)'],
          ['platform', '2. Platform Thread Pool (OS Blocked)'],
          ['pinning', '3. Singleton synchronized / Pinning'],
          ['funnel', '4. Virtual Threads → 4-Slot DB Funnel'],
        ].forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; if (v === simScenario) o.selected = true; scenSel.appendChild(o); });
        scenSel.addEventListener('change', () => { simScenario = scenSel.value; pauseAllTimers(); initSimState(); updateSimDom(); });
        const cntSel = document.createElement('select'); cntSel.setAttribute('aria-label', 'Request count');
        [8, 12, 16].forEach((n) => { const o = document.createElement('option'); o.value = String(n); o.textContent = n + ' reqs'; if (n === simReqCount) o.selected = true; cntSel.appendChild(o); });
        cntSel.addEventListener('change', () => { simReqCount = Number(cntSel.value); pauseAllTimers(); initSimState(); updateSimDom(); });
        const playBtn = document.createElement('button'); playBtn.id = 'sim-play-btn'; playBtn.type = 'button'; playBtn.className = 'primary'; playBtn.textContent = '▶ Run';
        playBtn.addEventListener('click', () => {
          if (simTimer) { pauseAllTimers(); return; }
          if (!simState || simState.reqs.every((r) => r.phase === 'done')) initSimState();
          simTimer = setInterval(stepSimulation, 240);
          updateSimDom();
        });
        const stepBtn = document.createElement('button'); stepBtn.type = 'button'; stepBtn.textContent = 'Step';
        stepBtn.addEventListener('click', () => { pauseAllTimers(); stepSimulation(); });
        const resetBtn = document.createElement('button'); resetBtn.type = 'button'; resetBtn.textContent = 'Reset';
        resetBtn.addEventListener('click', () => { pauseAllTimers(); initSimState(); updateSimDom(); });
        row.append(scenSel, cntSel, playBtn, stepBtn, resetBtn);
        const stats = document.createElement('div'); stats.id = 'sim-stats-bar'; stats.className = 'muted'; stats.style.marginBottom = '10px';
        const stage = document.createElement('div'); stage.className = 'sim-grid';
        const cCol = document.createElement('div'); cCol.id = 'sim-carriers';
        const lCol = document.createElement('div'); lCol.id = 'sim-lanes';
        stage.append(cCol, lCol);
        card.append(row, stats, stage);
        body.appendChild(card);
        if (!simState) initSimState();
        buildSimStageDom();
        updateSimDom();
      } else if (subView.concurrency === 'live') {
        const card = document.createElement('div'); card.className = 'card';
        const bar = document.createElement('div'); bar.className = 'row'; bar.style.marginBottom = '10px';
        const capBtn = document.createElement('button'); capBtn.id = 'btn-capture-td'; capBtn.type = 'button'; capBtn.className = 'primary';
        setBtnContent(capBtn, 'Capture Thread Dump', 'activity');
        capBtn.title = 'Capture thread dump via Actuator or local jcmd into a temporary file and visualize it';
        capBtn.addEventListener('click', () => { setBtnContent(capBtn, 'Capturing…', 'activity'); vscode.postMessage({ type: 'captureThreadDump' }); });
        const openBtn = document.createElement('button'); openBtn.type = 'button';
        setBtnContent(openBtn, 'Open Dump File…', 'download');
        openBtn.title = 'Visualize an existing .json or .txt thread dump file';
        openBtn.addEventListener('click', () => vscode.postMessage({ type: 'openDumpFile' }));
        const jBtn = document.createElement('button'); jBtn.id = 'btn-jcmd-vt'; jBtn.type = 'button';
        setBtnContent(jBtn, 'Virtual Threads (jcmd)', 'zap');
        jBtn.addEventListener('click', () => { setBtnContent(jBtn, 'Capturing…', 'zap'); vscode.postMessage({ type: 'captureJcmdVt' }); });
        const fBtn = document.createElement('button'); fBtn.id = 'btn-jfr-pin'; fBtn.type = 'button';
        setBtnContent(fBtn, '6s VT Pinning (JFR)', 'flame');
        fBtn.addEventListener('click', () => { setBtnContent(fBtn, 'Recording 6s…', 'flame'); fBtn.disabled = true; vscode.postMessage({ type: 'captureJfrPinning', durationSec: 6 }); });
        const diffBtn = document.createElement('button'); diffBtn.id = 'btn-thread-diff'; diffBtn.type = 'button';
        setBtnContent(diffBtn, threadDiffRunning ? 'Sampling 5s…' : 'Diff 2 Snapshots (5s)', 'diff');
        diffBtn.disabled = threadDiffRunning;
        diffBtn.title = 'Capture two thread snapshots 5 seconds apart to detect genuinely stuck threads vs transient activity';
        diffBtn.addEventListener('click', () => {
          threadDiffRunning = true;
          latestThreadDiffError = '';
          setBtnContent(diffBtn, 'Sampling 5s…', 'diff');
          diffBtn.disabled = true;
          vscode.postMessage({ type: 'diffThreadSnapshots', delayMs: 5000 });
        });
        bar.append(mkLiveWatchControls(), capBtn, openBtn, jBtn, fBtn, diffBtn); card.appendChild(bar);
        const dHost = document.createElement('div'); dHost.id = 'thread-diff-host'; dHost.style.marginBottom = '10px';
        const rHost = document.createElement('div'); rHost.id = 'live-radar-host';
        const jHost = document.createElement('div'); jHost.id = 'jcmd-vt-host'; jHost.style.marginTop = '10px';
        const fHost = document.createElement('div'); fHost.id = 'jfr-pin-host'; fHost.style.marginTop = '10px';
        card.append(dHost, rHost, jHost, fHost); body.appendChild(card);
        renderThreadDiffInto(dHost); renderThreadRadarInto(rHost); renderJcmdInto(jHost); renderJfrInto(fHost);
      } else if (subView.concurrency === 'health' || subView.concurrency === 'memory') {
        const bar = document.createElement('div'); bar.className = 'row';
        const rBtn = document.createElement('button'); rBtn.type = 'button'; rBtn.className = 'primary'; rBtn.textContent = 'Refresh Live';
        rBtn.addEventListener('click', () => vscode.postMessage({ type: 'refreshLive' }));
        const runBtn = document.createElement('button'); runBtn.type = 'button'; runBtn.textContent = '▶ Start / Attach App';
        runBtn.title = 'Attach if the app is already running, otherwise start Spring Boot in an auto-attached terminal';
        runBtn.addEventListener('click', () => vscode.postMessage({ type: 'runSpringApp' }));
        bar.append(mkLiveWatchControls(), rBtn, runBtn);
        if (subView.concurrency === 'memory') {
          const hBtn = document.createElement('button'); hBtn.id = 'btn-hist'; hBtn.type = 'button';
          setBtnContent(hBtn, histogramLoading ? 'Capturing…' : 'Heap Class Histogram (jcmd)', 'layers');
          hBtn.disabled = histogramLoading;
          hBtn.addEventListener('click', () => {
            histogramLoading = true;
            setBtnContent(hBtn, 'Capturing…', 'layers');
            hBtn.disabled = true;
            vscode.postMessage({ type: 'captureHistogram' });
          });
          bar.appendChild(hBtn);
        }
        body.appendChild(bar);

        if (subView.concurrency === 'health') {
          if (latestActuatorInspect) {
            body.appendChild(buildActuatorInspectCard(latestActuatorInspect));
          }
          const card = document.createElement('div'); card.className = 'card';
          if (latestLive === null) {
            const h2 = document.createElement('h2'); h2.textContent = 'Checking Live Actuator…';
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = 'Querying ' + vizState.summary.actuatorUrl + '…';
            card.append(h2, p); body.appendChild(card); return;
          }
          if (!latestLive.online) {
            const h2 = document.createElement('h2'); h2.textContent = 'App Offline';
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = 'Actuator not reachable at ' + (latestLive.baseUrl || vizState.summary.actuatorUrl) + '. Start your Spring Boot app to view live runtime telemetry.';
            card.append(h2, p); body.appendChild(card); return;
          }
          const st = String((latestLive.health && latestLive.health.status) || 'UP');
          const head = document.createElement('div'); head.className = 'row';
          head.append(mkBadge('HEALTH: ' + st, st === 'UP' ? 'var(--green)' : 'var(--red)'));
          const info = document.createElement('span'); info.className = 'muted';
          info.textContent = latestLive.fetchedAt + ' • ' + (latestLive.metricNames ? latestLive.metricNames.length : 0) + ' metrics' + (latestLive.beans ? ' • ' + latestLive.beans.length + ' runtime beans' : '');
          head.appendChild(info); card.appendChild(head); body.appendChild(card);

          const afLive = (vizState && vizState.activeFeatures) || {};
          const r4jGroups = [
            ['Circuit Breakers', latestLive.circuitBreakers],
            ['Retries', latestLive.retries],
            ['Rate Limiters', latestLive.rateLimiters],
            ['Bulkheads', latestLive.bulkheads],
            ['Time Limiters', latestLive.timeLimiters],
          ].filter(([, map]) => map && typeof map === 'object' && Object.keys(map).length > 0);
          if (afLive.resilience4j && r4jGroups.length > 0) {
            const cbCard = document.createElement('div'); cbCard.className = 'card';
            const ch = document.createElement('h2'); ch.textContent = 'Resilience4j Live State';
            cbCard.appendChild(ch);
            for (const [grpLabel, grpMap] of r4jGroups) {
              const subLbl = document.createElement('div'); subLbl.className = 'muted'; subLbl.style.margin = '6px 0 4px';
              subLbl.textContent = grpLabel + ' (' + Object.keys(grpMap).length + ')';
              const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
              for (const [n, v] of Object.entries(grpMap)) {
                if (grpLabel === 'Circuit Breakers' && !v.registered) {
                  const s2 = String(v.state || 'UNKNOWN');
                  wrap.appendChild(mkBadge(n + ': ' + s2 + (v.failureRate !== undefined ? ' (' + v.failureRate + ')' : ''), s2 === 'CLOSED' ? 'var(--green)' : s2 === 'HALF_OPEN' ? 'var(--orange)' : 'var(--red)'));
                } else {
                  wrap.appendChild(mkBadge(n + (v.registered ? ' (registered)' : ''), 'var(--blue)'));
                }
              }
              cbCard.append(subLbl, wrap);
            }
            body.appendChild(cbCard);
          }

          if (latestLive.caches && latestLive.caches.length) {
            const cCard = document.createElement('div'); cCard.className = 'card';
            const headRow = document.createElement('div'); headRow.className = 'row'; headRow.style.justifyContent = 'space-between'; headRow.style.marginBottom = '8px';
            const ch = document.createElement('h2'); ch.style.margin = '0'; ch.textContent = 'Live Spring Caches (' + latestLive.caches.length + ')';
            const evAll = document.createElement('button'); evAll.type = 'button'; evAll.textContent = 'Evict All Caches';
            evAll.addEventListener('click', () => vscode.postMessage({ type: 'evictCache' }));
            headRow.append(ch, evAll);
            const wrap = document.createElement('div'); wrap.className = 'pill-wrap';
            for (const c of latestLive.caches) {
              wrap.appendChild(mkPill('🗑 Evict ' + c.name + ' (' + c.cacheManager + ')', () => vscode.postMessage({ type: 'evictCache', cacheName: c.name }), 'DELETE /actuator/caches/' + c.name));
            }
            cCard.append(headRow, wrap); body.appendChild(cCard);
          }

          if (latestLive.scheduledTasks && latestLive.scheduledTasks.length) {
            const sCard = document.createElement('div'); sCard.className = 'card';
            const sh = document.createElement('h2'); sh.textContent = 'Live Scheduled Tasks (' + latestLive.scheduledTasks.length + ')';
            sCard.appendChild(sh);
            sCard.appendChild(mkResponsiveTable('Live scheduled tasks', ['Kind', 'Target', 'Schedule / Next Run'], (tb, headers) => {
              for (const t of latestLive.scheduledTasks) {
                const tr = document.createElement('tr');
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.appendChild(mkBadge(t.kind, 'var(--orange)'));
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = t.target.split('.').slice(-2).join('.');
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.className = 'mono muted'; td3.textContent = (t.expression || (t.intervalMs ? t.intervalMs + 'ms' : '')) + (t.nextExecution ? ' • next ' + t.nextExecution : '');
                tr.append(td1, td2, td3); tb.appendChild(tr);
              }
            }));
            body.appendChild(sCard);
          }

          if (latestLive.httpExchanges && latestLive.httpExchanges.length) {
            const exCard = document.createElement('div'); exCard.className = 'card';
            const exh = document.createElement('h2'); exh.textContent = 'Recent Live HTTP Exchanges (' + latestLive.httpExchanges.length + ')';
            exCard.appendChild(exh);
            exCard.appendChild(mkResponsiveTable('Recent live HTTP exchanges', ['Method', 'URI', 'Status', 'Duration'], (tb, headers) => {
              latestLive.httpExchanges.slice(0, 30).forEach((ex, idx) => {
                const tr = document.createElement('tr');
                if (idx >= 12) tr.className = 'defer-row';
                const td1 = document.createElement('td'); td1.dataset.label = headers[0]; td1.className = 'mono'; td1.textContent = ex.method;
                const td2 = document.createElement('td'); td2.dataset.label = headers[1]; td2.className = 'mono'; td2.textContent = ex.uri;
                const td3 = document.createElement('td'); td3.dataset.label = headers[2]; td3.appendChild(mkBadge(String(ex.status), ex.status >= 500 ? 'var(--red)' : ex.status >= 400 ? 'var(--orange)' : 'var(--green)'));
                const td4 = document.createElement('td'); td4.dataset.label = headers[3]; td4.className = 'mono muted'; td4.textContent = ex.timeTakenMs !== undefined ? ex.timeTakenMs + ' ms' : '—';
                tr.append(td1, td2, td3, td4); tb.appendChild(tr);
              });
            }));
            body.appendChild(exCard);
          }
        } else {
          const card = document.createElement('div'); card.className = 'card';
          if (latestMemory === null) {
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = 'Checking live JVM Heap, Metaspace & GC metrics…';
            card.appendChild(p); body.appendChild(card);
          } else if (!latestMemory.online) {
            const p = document.createElement('div'); p.className = 'muted';
            p.textContent = latestMemory.error || 'Start your Spring Boot app to inspect live Heap, Metaspace, and GC pauses.';
            card.appendChild(p); body.appendChild(card);
          } else {
            const h2 = document.createElement('h2'); h2.textContent = 'JVM Heap, Metaspace & GC (' + latestMemory.fetchedAt + ')';
            const heapLbl = document.createElement('div'); heapLbl.className = 'mono';
            heapLbl.textContent = 'Heap: ' + latestMemory.heapUsedMb + ' MB / ' + latestMemory.heapMaxMb + ' MB (' + latestMemory.heapPct + '%, committed ' + latestMemory.heapCommittedMb + ' MB)';
            const track = document.createElement('div'); track.className = 'meter-track';
            const fill = document.createElement('div'); fill.className = 'meter-fill';
            fill.style.width = latestMemory.heapPct + '%';
            fill.style.background = latestMemory.heapPct > 85 ? 'var(--red)' : latestMemory.heapPct > 65 ? 'var(--orange)' : 'var(--green)';
            track.appendChild(fill);
            const badges = document.createElement('div'); badges.className = 'pill-wrap'; badges.style.marginTop = '8px';
            badges.appendChild(mkBadge('Non-Heap/Metaspace: ' + latestMemory.nonHeapUsedMb + ' MB', 'var(--blue)'));
            if (latestMemory.gcPauseCount !== undefined) badges.appendChild(mkBadge('GC Pauses: ' + latestMemory.gcPauseCount + ' (max ' + (latestMemory.gcPauseMaxMs || 0) + ' ms)', 'var(--orange)'));
            if (latestMemory.processCpuPct !== undefined) badges.appendChild(mkBadge('Process CPU: ' + latestMemory.processCpuPct + '%', 'var(--cyan)'));
            if (latestMemory.uptimeSec !== undefined) badges.appendChild(mkBadge('Uptime: ' + latestMemory.uptimeSec + 's', 'var(--muted)'));
            card.append(h2, heapLbl, track, badges);
            if (liveMetricHistory.length >= 2) {
              const trendGrid = document.createElement('div');
              trendGrid.className = 'sparkline-grid';
              const hSpark = mkSparklineSvg(liveMetricHistory.map((s) => s.heapPct), {
                label: 'Heap utilization',
                unit: '%',
                color: latestMemory.heapPct > 85 ? 'var(--red)' : 'var(--green)',
                min: 0,
                max: 100,
              });
              if (hSpark) {
                const box = document.createElement('div'); box.className = 'sparkline-tile';
                const lbl = document.createElement('div'); lbl.className = 'muted';
                lbl.textContent = 'Heap % (' + liveMetricHistory.length + ' samples)';
                box.append(lbl, hSpark); trendGrid.appendChild(box);
              }
              const cSpark = mkSparklineSvg(liveMetricHistory.map((s) => s.processCpuPct), {
                label: 'Process CPU',
                unit: '%',
                color: 'var(--cyan)',
                min: 0,
                max: 100,
              });
              if (cSpark) {
                const box = document.createElement('div'); box.className = 'sparkline-tile';
                const lbl = document.createElement('div'); lbl.className = 'muted';
                lbl.textContent = 'Process CPU %';
                box.append(lbl, cSpark); trendGrid.appendChild(box);
              }
              if (trendGrid.children.length > 0) card.appendChild(trendGrid);
            }
            body.appendChild(card);
          }
          if (latestHistogram) {
            const hCard = document.createElement('div'); hCard.className = 'card';
            const hHead = document.createElement('div'); hHead.className = 'row'; hHead.style.justifyContent = 'space-between'; hHead.style.marginBottom = '8px';
            const hh = document.createElement('h2'); hh.style.margin = '0';
            hh.textContent = latestHistogram.ok ? 'Top Heap Allocators (jcmd PID ' + latestHistogram.pid + ' • total ' + (latestHistogram.totalMb || '?') + ' MB)' : 'Heap Class Histogram Unavailable';
            hHead.appendChild(hh);
            if (latestHistogram.ok && latestHistogram.dumpFilePath) {
              const openHistBtn = document.createElement('button'); openHistBtn.type = 'button'; openHistBtn.className = 'chip';
              openHistBtn.textContent = 'Open Temp File';
              openHistBtn.title = latestHistogram.dumpFilePath;
              openHistBtn.addEventListener('click', () => vscode.postMessage({ type: 'openDumpFile', filePath: latestHistogram.dumpFilePath }));
              hHead.appendChild(openHistBtn);
            }
            hCard.appendChild(hHead);
            if (!latestHistogram.ok) { const p = document.createElement('div'); p.className = 'muted'; p.textContent = latestHistogram.error || ''; hCard.appendChild(p); }
            else {
              hCard.appendChild(mkResponsiveTable('Top JVM heap allocators', ['Rank', 'Size', 'Instances', 'Class'], (tb, headers) => {
                latestHistogram.entries.forEach((e, idx) => {
                  const tr = document.createElement('tr');
                  if (idx >= 12) tr.className = 'defer-row';
                  ['#' + e.rank, e.bytesMb + ' MB', e.instances.toLocaleString() + ' inst', e.className].forEach((v, ci) => {
                    const td = document.createElement('td'); td.dataset.label = headers[ci]; td.className = 'mono'; td.textContent = v; tr.appendChild(td);
                  });
                  tb.appendChild(tr);
                });
              }));
            }
            body.appendChild(hCard);
          }
        }
      }
    }

    function buildActuatorInspectCard(payload) {
      const card = document.createElement('div'); card.className = 'hero-card';
      const head = document.createElement('div'); head.className = 'row'; head.style.justifyContent = 'space-between'; head.style.marginBottom = '8px';
      const left = document.createElement('div'); left.className = 'row';
      const title = document.createElement('strong'); title.textContent = payload.title || 'Actuator Payload';
      const meta = document.createElement('span'); meta.className = 'muted mono';
      const fname = payload.filePath ? payload.filePath.split(/[\\/]/).pop() : '';
      meta.textContent = (fname ? fname + ' • ' : '') + (payload.capturedAt || '');
      if (payload.filePath) meta.title = payload.filePath;
      left.append(title, meta);

      const right = document.createElement('div'); right.className = 'row';
      if (payload.filePath) {
        const openBtn = document.createElement('button'); openBtn.type = 'button'; openBtn.className = 'chip';
        openBtn.textContent = 'Open Temp File';
        openBtn.addEventListener('click', () => vscode.postMessage({ type: 'openDumpFile', filePath: payload.filePath }));
        const copyBtn = document.createElement('button'); copyBtn.type = 'button'; copyBtn.className = 'chip';
        copyBtn.textContent = 'Copy Path';
        copyBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'copyText', text: payload.filePath, label: 'Actuator temp file path' });
          announceStatus('Copied temp file path');
        });
        right.append(openBtn, copyBtn);
      }
      const closeBtn = document.createElement('button'); closeBtn.type = 'button'; closeBtn.className = 'ghost';
      closeBtn.setAttribute('aria-label', 'Close Actuator inspector');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => { latestActuatorInspect = null; renderConcurrencyWorkspace(); });
      right.appendChild(closeBtn);
      head.append(left, right);
      card.appendChild(head);

      const data = payload.data;
      const summarizeVal = (v) => {
        if (v === null || v === undefined) return '—';
        if (typeof v !== 'object') return String(v);
        if (Array.isArray(v)) return '[' + v.length + ' items]';
        if ('value' in v && Object.keys(v).length <= 3) return String(v.value);
        if ('status' in v && Object.keys(v).length <= 3) return String(v.status);
        const s = JSON.stringify(v);
        return s.length > 140 ? s.slice(0, 138) + '…' : s;
      };

      const rows = [];
      const scalarPills = [];
      if (Array.isArray(data)) {
        data.slice(0, 200).forEach((item, idx) => {
          if (item && typeof item === 'object') {
            const nameKey = ['name', 'id', 'beanName', 'uri', 'key', 'script', 'type'].find((k) => k in item);
            const label = nameKey ? String(item[nameKey]) : '#' + (idx + 1);
            const rest = Object.entries(item).filter(([k]) => k !== nameKey).map(([k, v]) => k + '=' + summarizeVal(v)).join(' • ');
            rows.push([label, rest || summarizeVal(item)]);
          } else {
            rows.push(['#' + (idx + 1), String(item)]);
          }
        });
      } else if (data && typeof data === 'object') {
        const entries = Object.entries(data);
        const nestedMap = entries.find(([, v]) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && (entries.length <= 4));
        for (const [k, v] of entries) {
          if (v === null || typeof v !== 'object') {
            scalarPills.push([k, String(v)]);
          } else if (nestedMap && k === nestedMap[0]) {
            for (const [nk, nv] of Object.entries(v).slice(0, 200)) {
              rows.push([nk, summarizeVal(nv)]);
            }
          } else if (Array.isArray(v)) {
            v.slice(0, 120).forEach((el, i) => rows.push([k + '[' + i + ']', summarizeVal(el)]));
          } else {
            rows.push([k, summarizeVal(v)]);
          }
        }
      }

      if (scalarPills.length) {
        const pw = document.createElement('div'); pw.className = 'pill-wrap'; pw.style.marginBottom = '8px';
        for (const [k, v] of scalarPills) {
          const col = k === 'status' ? (v === 'UP' ? 'var(--green)' : 'var(--red)') : 'var(--blue)';
          pw.appendChild(mkBadge(k + ': ' + v, col));
        }
        card.appendChild(pw);
      }

      if (rows.length) {
        let qStr = '';
        const tblHost = document.createElement('div');
        if (rows.length > 8) {
          const searchIn = document.createElement('input'); searchIn.type = 'search';
          searchIn.style.width = '100%'; searchIn.style.marginBottom = '6px';
          searchIn.setAttribute('aria-label', 'Filter inspected Actuator fields');
          searchIn.placeholder = 'Filter ' + rows.length + ' entries...';
          searchIn.addEventListener('input', () => { qStr = searchIn.value.trim().toLowerCase(); drawRows(); });
          card.appendChild(searchIn);
        }
        const drawRows = () => {
          tblHost.textContent = '';
          const matched = qStr ? rows.filter(([k, v]) => (k + ' ' + v).toLowerCase().includes(qStr)) : rows;
          tblHost.appendChild(mkResponsiveTable('Inspected Actuator payload', ['Key / Item', 'Value'], (tb, headers) => {
            matched.slice(0, 120).forEach(([k, v], idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono'; c1.textContent = k;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono muted'; c2.textContent = v;
              tr.append(c1, c2); tb.appendChild(tr);
            });
          }));
        };
        drawRows();
        card.appendChild(tblHost);
      }

      const rawDet = document.createElement('details'); rawDet.className = 'mwg-details'; rawDet.style.marginTop = '8px';
      const rawSum = document.createElement('summary'); rawSum.textContent = 'Raw JSON';
      const rawPre = document.createElement('pre'); rawPre.style.maxHeight = '260px';
      const jsonStr = JSON.stringify(data, null, 2) || '';
      rawPre.textContent = jsonStr.length > 18000 ? jsonStr.slice(0, 18000) + '\n…(truncated — click Open Temp File for full JSON)' : jsonStr;
      rawDet.append(rawSum, rawPre);
      card.appendChild(rawDet);
      return card;
    }

    function renderThreadRadarInto(host) {
      const capBtn = document.getElementById('btn-capture-td');
      if (capBtn) setBtnContent(capBtn, 'Capture Thread Dump', 'activity');
      if (!host) return;
      host.textContent = '';
      if (!latestRadar || !latestRadar.online) {
        const d = document.createElement('div'); d.className = 'muted';
        d.textContent = (latestRadar && latestRadar.error) || 'Click "Capture Thread Dump" to capture via Actuator or local jcmd into a temporary file and visualize threads.';
        host.appendChild(d); return;
      }

      // 1. Temp File & Capture Source Strip
      if (latestRadar.dumpFilePath) {
        const fBar = document.createElement('div'); fBar.className = 'td-file-bar';
        const srcLabel = latestRadar.source === 'jcmd'
          ? 'jcmd PID ' + (latestRadar.pid || '?')
          : latestRadar.source === 'file'
            ? 'Loaded File'
            : 'Actuator';
        const fileName = latestRadar.dumpFilePath.split(/[\\/]/).pop() || latestRadar.dumpFilePath;
        const left = document.createElement('div'); left.className = 'row';
        left.append(
          mkBadge(srcLabel, 'var(--cyan)'),
          Object.assign(document.createElement('span'), { className: 'mono muted', textContent: fileName, title: latestRadar.dumpFilePath }),
          Object.assign(document.createElement('span'), { className: 'muted', textContent: '• ' + latestRadar.fetchedAt })
        );
        const right = document.createElement('div'); right.className = 'row';
        const openRawBtn = document.createElement('button'); openRawBtn.type = 'button'; openRawBtn.className = 'chip';
        openRawBtn.textContent = 'Open Temp File';
        openRawBtn.title = 'Open ' + latestRadar.dumpFilePath + ' in VS Code editor';
        openRawBtn.addEventListener('click', () => vscode.postMessage({ type: 'openDumpFile', filePath: latestRadar.dumpFilePath }));
        const copyPathBtn = document.createElement('button'); copyPathBtn.type = 'button'; copyPathBtn.className = 'chip';
        copyPathBtn.textContent = 'Copy Path';
        copyPathBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'copyText', text: latestRadar.dumpFilePath, label: 'Thread dump path' });
          announceStatus('Copied thread dump file path');
        });
        right.append(openRawBtn, copyPathBtn);
        fBar.append(left, right);
        host.appendChild(fBar);
      }

      // 1a. Live Thread Trend Sparkline (when watching across multiple samples)
      if (liveThreadHistory.length >= 2) {
        const tStrip = document.createElement('div');
        tStrip.className = 'sparkline-grid';
        tStrip.style.marginBottom = '8px';
        const totSpark = mkSparklineSvg(liveThreadHistory.map((s) => s.totalThreads), {
          label: 'Total live threads',
          unit: '',
          color: 'var(--blue)',
        });
        const runSpark = mkSparklineSvg(liveThreadHistory.map((s) => s.runnable), {
          label: 'Runnable threads',
          unit: '',
          color: 'var(--green)',
        });
        const blkSpark = mkSparklineSvg(liveThreadHistory.map((s) => s.blocked), {
          label: 'Blocked threads',
          unit: '',
          color: 'var(--red)',
          min: 0,
        });
        if (totSpark) {
          const b1 = document.createElement('div'); b1.className = 'sparkline-tile';
          const l1 = document.createElement('div'); l1.className = 'muted';
          l1.textContent = 'Total Threads (' + liveThreadHistory.length + ' samples)';
          b1.append(l1, totSpark); tStrip.appendChild(b1);
        }
        if (runSpark) {
          const b2 = document.createElement('div'); b2.className = 'sparkline-tile';
          const l2 = document.createElement('div'); l2.className = 'muted';
          l2.textContent = 'RUNNABLE';
          b2.append(l2, runSpark); tStrip.appendChild(b2);
        }
        if (blkSpark) {
          const b3 = document.createElement('div'); b3.className = 'sparkline-tile';
          const l3 = document.createElement('div'); l3.className = 'muted';
          l3.textContent = 'BLOCKED';
          b3.append(l3, blkSpark); tStrip.appendChild(b3);
        }
        if (tStrip.children.length > 0) host.appendChild(tStrip);
      }

      // 1b. Actionable Thread Health Diagnostics (turns raw thread states into concrete findings)
      if (latestRadar.diagnostics && latestRadar.diagnostics.length > 0) {
        const diagStack = document.createElement('div');
        diagStack.className = 'td-diag-stack';
        for (const d of latestRadar.diagnostics) {
          const box = document.createElement('div');
          box.className = 'callout ' + (d.severity === 'critical' ? 'danger' : d.severity === 'warn' ? 'warn' : 'ok');
          box.style.marginBottom = '6px';
          const row = document.createElement('div');
          row.className = 'row';
          row.style.justifyContent = 'space-between';
          const left = document.createElement('div');
          const strong = document.createElement('strong');
          strong.textContent =
            (d.severity === 'critical' ? '🚨 ' : d.severity === 'warn' ? '⚠️ ' : '✅ ') + d.title;
          const desc = document.createElement('div');
          desc.className = 'muted';
          desc.style.marginTop = '2px';
          desc.textContent = d.detail;
          left.append(strong, desc);
          row.appendChild(left);

          const btns = document.createElement('div');
          btns.className = 'row';
          if (d.actionFilterActivity) {
            btns.appendChild(
              mkPill('Filter Threads', () => {
                threadActivityFilter = d.actionFilterActivity;
                threadStateFilter = 'ALL';
                renderThreadRadarInto(host);
              })
            );
          } else if (d.actionFilterState) {
            btns.appendChild(
              mkPill('Show ' + d.actionFilterState, () => {
                threadStateFilter = d.actionFilterState;
                threadActivityFilter = 'ALL';
                renderThreadRadarInto(host);
              })
            );
          } else if (d.actionSearch) {
            btns.appendChild(
              mkPill('Inspect Owner', () => {
                threadSearchQuery = d.actionSearch;
                threadStateFilter = 'ALL';
                threadActivityFilter = 'ALL';
                renderThreadRadarInto(host);
              })
            );
          }
          if (d.jumpFrame) {
            btns.appendChild(
              mkPill('Jump to Source', () => vscode.postMessage({ type: 'jumpFrame', frame: d.jumpFrame }))
            );
          }
          if (btns.childNodes.length > 0) row.appendChild(btns);
          box.appendChild(row);
          diagStack.appendChild(box);
        }
        host.appendChild(diagStack);
      }

      // 1c. Semantic Thread Activity Breakdown (clickable filter cards: WHY threads are in each state)
      if (latestRadar.activities && latestRadar.activities.length > 0) {
        const actHead = document.createElement('div');
        actHead.className = 'row';
        actHead.style.justifyContent = 'space-between';
        actHead.style.marginBottom = '6px';
        const actLbl = document.createElement('span');
        actLbl.className = 'muted';
        actLbl.textContent =
          'What threads are actually doing (click a bucket to filter)' +
          (latestRadar.httpPoolUtilization
            ? ' • HTTP Pool: ' +
              latestRadar.httpPoolUtilization.active +
              '/' +
              latestRadar.httpPoolUtilization.total +
              ' busy (' +
              latestRadar.httpPoolUtilization.busyPct +
              '%)'
            : '');
        const actBtns = document.createElement('div');
        actBtns.className = 'row';
        if (threadActivityFilter !== 'ALL' || threadStateFilter !== 'ALL' || threadOnlyApp || threadSearchQuery) {
          actBtns.appendChild(
            mkPill('Reset Filters', () => {
              threadActivityFilter = 'ALL';
              threadStateFilter = 'ALL';
              threadOnlyApp = false;
              threadSearchQuery = '';
              renderThreadRadarInto(host);
            })
          );
        }
        actBtns.appendChild(
          mkPill('Manage State Tooltips', () => vscode.postMessage({ type: 'manageTooltips' }), 'Re-enable or hide JVM Thread.State hover tooltips')
        );
        actHead.append(actLbl, actBtns);
        host.appendChild(actHead);

        const actGrid = document.createElement('div');
        actGrid.className = 'td-activity-grid';
        const actColor = (k) =>
          k === 'lock-wait' || k === 'db-pool-wait'
            ? 'var(--red)'
            : k === 'active-cpu'
              ? 'var(--green)'
              : k === 'io-wait'
                ? 'var(--cyan)'
                : k === 'sleeping'
                  ? 'var(--orange)'
                  : 'var(--blue)';
        for (const a of latestRadar.activities) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'td-activity-card' + (threadActivityFilter === a.kind ? ' is-active' : '');
          btn.setAttribute('aria-pressed', String(threadActivityFilter === a.kind));
          btn.title = a.summary + ' — Click to filter threads';
          const top = document.createElement('div');
          top.className = 'td-activity-top';
          const cnt = document.createElement('span');
          cnt.className = 'td-activity-cnt';
          cnt.style.color = actColor(a.kind);
          cnt.textContent = String(a.count);
          const pct = document.createElement('span');
          pct.className = 'muted';
          pct.textContent = a.pct + '%';
          top.append(cnt, pct);
          const lbl = document.createElement('div');
          lbl.className = 'td-activity-lbl';
          lbl.textContent = a.label;
          btn.append(top, lbl);
          btn.addEventListener('click', () => {
            threadActivityFilter = threadActivityFilter === a.kind ? 'ALL' : a.kind;
            renderThreadRadarInto(host);
          });
          actGrid.appendChild(btn);
        }
        host.appendChild(actGrid);
      }

      // 2. Proportional State Distribution Bar (with hoverable Thread.State explanations)
      const stRun = latestRadar.stateTotals.RUNNABLE || 0;
      const stWait = latestRadar.stateTotals.WAITING || 0;
      const stTimed = latestRadar.stateTotals.TIMED_WAITING || 0;
      const stBlk = latestRadar.stateTotals.BLOCKED || 0;
      const totalT = Math.max(1, latestRadar.totalThreads);
      const distBar = document.createElement('div');
      distBar.className = 'td-state-bar';
      distBar.setAttribute('role', 'img');
      distBar.setAttribute('aria-label', 'Thread state breakdown: ' + stRun + ' runnable, ' + stWait + ' waiting, ' + stTimed + ' timed waiting, ' + stBlk + ' blocked out of ' + latestRadar.totalThreads + ' threads');
      [
        ['swim-run', stRun, 'RUNNABLE'],
        ['swim-wait', stWait, 'WAITING'],
        ['swim-timed', stTimed, 'TIMED_WAITING'],
        ['swim-block', stBlk, 'BLOCKED'],
      ].forEach(([cls, cnt, lbl]) => {
        if (!cnt) return;
        const seg = document.createElement('div');
        seg.className = cls;
        seg.style.width = ((cnt / totalT) * 100) + '%';
        seg.style.cursor = 'pointer';
        seg.addEventListener('click', () => {
          hideJvmHelpPop();
          threadStateFilter = threadStateFilter === lbl ? 'ALL' : lbl;
          renderThreadRadarInto(host);
        });
        if (!attachThreadStateTooltip(seg, lbl, false, false)) {
          seg.title = lbl + ': ' + cnt + ' (' + Math.round((cnt / totalT) * 100) + '%)';
        }
        distBar.appendChild(seg);
      });
      host.appendChild(distBar);

      // 3. Interactive State Filter Chips (hover to learn each JVM Thread.State + click to filter)
      const filterRow = document.createElement('div'); filterRow.className = 'row'; filterRow.style.marginBottom = '10px';
      [
        ['ALL', 'All (' + latestRadar.totalThreads + ')', ''],
        ['RUNNABLE', 'RUNNABLE (' + stRun + ')', 'var(--green)'],
        ['WAITING', 'WAITING (' + stWait + ')', 'var(--blue)'],
        ['TIMED_WAITING', 'TIMED_WAITING (' + stTimed + ')', 'var(--orange)'],
        ['BLOCKED', 'BLOCKED (' + stBlk + ')', stBlk ? 'var(--red)' : 'var(--muted)'],
      ].forEach(([key, lbl, col]) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'chip';
        b.setAttribute('aria-pressed', String(threadStateFilter === key));
        if (col) b.style.color = col;
        b.textContent = lbl;
        if (key !== 'ALL') {
          attachThreadStateTooltip(b, key, true, false);
        }
        b.addEventListener('click', (ev) => {
          if (ev && ev.target && ev.target.classList && ev.target.classList.contains('jvm-help-badge')) return;
          hideJvmHelpPop();
          threadStateFilter = threadStateFilter === key ? 'ALL' : key;
          renderThreadRadarInto(host);
        });
        filterRow.appendChild(b);
      });
      const appOnlyBtn = document.createElement('button'); appOnlyBtn.type = 'button'; appOnlyBtn.className = 'chip';
      appOnlyBtn.setAttribute('aria-pressed', String(threadOnlyApp));
      appOnlyBtn.textContent = 'My App Frames';
      appOnlyBtn.addEventListener('click', () => { threadOnlyApp = !threadOnlyApp; renderThreadRadarInto(host); });
      const searchIn = document.createElement('input'); searchIn.type = 'search';
      searchIn.style.flex = '1'; searchIn.style.minWidth = '160px';
      searchIn.setAttribute('aria-label', 'Filter threads by name, stack frame, or lock');
      searchIn.placeholder = 'Filter threads, frames, or locks...';
      searchIn.value = threadSearchQuery;
      searchIn.addEventListener('input', () => { threadSearchQuery = searchIn.value; renderPoolsList(); });
      filterRow.append(appOnlyBtn, searchIn);
      host.appendChild(filterRow);

      const metricEntries = Object.entries(latestRadar.metrics || {});
      if (metricEntries.length) {
        const mRow = document.createElement('div'); mRow.className = 'pill-wrap'; mRow.style.marginBottom = '10px';
        for (const [k, v] of metricEntries) mRow.appendChild(mkBadge(k + ': ' + v, 'var(--cyan)'));
        host.appendChild(mRow);
      }

      // 4. Live Lock-Wait / Deadlock SVG Graph
      if (latestRadar.contention && latestRadar.contention.length) {
        const hasDl = latestRadar.deadlocks && latestRadar.deadlocks.length > 0;
        const cBox = document.createElement('div'); cBox.className = 'callout ' + (hasDl ? 'danger' : 'warn'); cBox.style.marginBottom = '10px';
        const ct = document.createElement('strong'); ct.textContent = hasDl ? '🚨 DEADLOCK DETECTED' : '🔒 Live Lock-Wait Graph (' + latestRadar.contention.length + ' blocked)';
        cBox.appendChild(ct);
        const NS = 'http://www.w3.org/2000/svg';
        const edges = latestRadar.contention.slice(0, 8);
        const svgEl = document.createElementNS(NS, 'svg');
        svgEl.setAttribute('viewBox', '0 0 680 ' + Math.max(60, edges.length * 44 + 12));
        svgEl.setAttribute('role', 'img');
        svgEl.setAttribute('aria-label', 'Live thread lock-wait graph showing ' + edges.length + ' blocked threads');
        svgEl.style.width = '100%'; svgEl.style.maxHeight = '240px'; svgEl.style.marginTop = '6px';
        const dlSet = new Set((latestRadar.deadlocks || []).flat());
        edges.forEach((e, idx) => {
          const y = 10 + idx * 44;
          const cyc = dlSet.has(e.blockedThread) && dlSet.has(e.ownerThread);
          const col = cyc ? 'var(--red)' : 'var(--orange)';
          const mkR = (x, txt, sc) => {
            const g = document.createElementNS(NS, 'g');
            if (e.appFrame) { g.style.cursor = 'pointer'; g.addEventListener('click', () => vscode.postMessage({ type: 'jumpFrame', frame: e.appFrame })); }
            const r = document.createElementNS(NS, 'rect'); r.setAttribute('x', String(x)); r.setAttribute('y', String(y)); r.setAttribute('width', '200'); r.setAttribute('height', '30'); r.setAttribute('rx', '6'); r.setAttribute('fill', 'var(--vscode-editor-background)'); r.setAttribute('stroke', sc); r.setAttribute('stroke-width', '1.5');
            const t = document.createElementNS(NS, 'text'); t.setAttribute('x', String(x + 8)); t.setAttribute('y', String(y + 19)); t.setAttribute('fill', 'var(--vscode-editor-foreground)'); t.setAttribute('font-size', '11'); t.setAttribute('font-family', 'monospace');
            t.textContent = txt.length > 25 ? txt.slice(0, 24) + '…' : txt;
            g.append(r, t); return g;
          };
          const ln = document.createElementNS(NS, 'line'); ln.setAttribute('x1', '200'); ln.setAttribute('y1', String(y + 15)); ln.setAttribute('x2', '470'); ln.setAttribute('y2', String(y + 15)); ln.setAttribute('stroke', col); ln.setAttribute('stroke-width', '2'); if (cyc) ln.setAttribute('stroke-dasharray', '5 3');
          const lbl = document.createElementNS(NS, 'text'); lbl.setAttribute('x', '335'); lbl.setAttribute('y', String(y + 10)); lbl.setAttribute('text-anchor', 'middle'); lbl.setAttribute('fill', col); lbl.setAttribute('font-size', '10'); lbl.setAttribute('font-family', 'monospace');
          lbl.textContent = (cyc ? 'DEADLOCK: ' : 'waits ') + (e.lockName.split('.').pop() || e.lockName).slice(0, 26);
          svgEl.append(mkR(0, e.blockedThread, col), ln, lbl, mkR(470, e.ownerThread, 'var(--blue)'));
        });
        cBox.appendChild(svgEl); host.appendChild(cBox);
      }

      // 5. Top Grouped Stack Hotspots
      if (latestRadar.hotStacks && latestRadar.hotStacks.length) {
        const hsWrap = document.createElement('div'); hsWrap.style.marginBottom = '10px';
        const hsLbl = document.createElement('div'); hsLbl.className = 'muted'; hsLbl.style.marginBottom = '5px';
        hsLbl.textContent = 'Top Stack Hotspots (click to filter or jump to app frame):';
        const hsPills = document.createElement('div'); hsPills.className = 'pill-wrap';
        for (const hs of latestRadar.hotStacks.slice(0, 6)) {
          const shortFrame = hs.frame.split('.').slice(-2).join('.');
          const p = mkPill(
            hs.count + '× ' + shortFrame + ' [' + hs.state + ']',
            (ev) => {
              if (hs.isAppFrame && !ev.shiftKey) {
                vscode.postMessage({ type: 'jumpFrame', frame: hs.frame });
              } else {
                threadSearchQuery = shortFrame.split(':')[0];
                searchIn.value = threadSearchQuery;
                renderPoolsList();
              }
            },
            hs.frame + (hs.isAppFrame ? ' — Click to jump (Shift+Click to filter)' : ' — Click to filter threads')
          );
          if (hs.isAppFrame) p.style.borderColor = 'var(--green)';
          else if (hs.state === 'BLOCKED') p.style.borderColor = 'var(--red)';
          hsPills.appendChild(p);
        }
        hsWrap.append(hsLbl, hsPills);
        host.appendChild(hsWrap);
      }

      // 6. Pool Swimlanes Accordion with Expandable Thread Stacks
      const poolsHost = document.createElement('div');
      host.appendChild(poolsHost);

      const renderPoolsList = () => {
        poolsHost.textContent = '';
        const q = (threadSearchQuery || '').trim().toLowerCase();
        const filteredPools = latestRadar.pools
          .map((pool) => {
            const threads = pool.threads.filter((th) => {
              if (threadStateFilter !== 'ALL' && th.state !== threadStateFilter) return false;
              if (threadActivityFilter !== 'ALL' && th.activity !== threadActivityFilter) return false;
              if (threadOnlyApp && !th.appFrame) return false;
              if (!q) return true;
              const hay = (th.name + ' ' + th.state + ' ' + (th.activityLabel || '') + ' ' + (th.appFrame || '') + ' ' + (th.topFrame || '') + ' ' + (th.lockName || '') + ' ' + (th.stackLines || []).join(' ')).toLowerCase();
              return hay.includes(q);
            });
            return { pool, threads };
          })
          .filter((x) => x.threads.length > 0);

        if (!filteredPools.length) {
          const empty = document.createElement('div'); empty.className = 'muted';
          empty.textContent = 'No threads match the active filter.';
          poolsHost.appendChild(empty);
          return;
        }

        const poolsWrap = document.createElement('div');
        if (filteredPools.length > 1) {
          const ctrlRow = document.createElement('div');
          ctrlRow.className = 'row';
          ctrlRow.style.marginBottom = '6px';
          const toggleAllBtn = document.createElement('button');
          toggleAllBtn.type = 'button';
          toggleAllBtn.setAttribute('aria-expanded', 'false');
          toggleAllBtn.textContent = 'Expand all pools';
          toggleAllBtn.addEventListener('click', () => {
            const expand = toggleAllBtn.getAttribute('aria-expanded') !== 'true';
            poolsWrap.querySelectorAll('details.pool-details').forEach((d) => { d.open = expand; });
            toggleAllBtn.setAttribute('aria-expanded', String(expand));
            toggleAllBtn.textContent = expand ? 'Collapse all pools' : 'Expand all pools';
          });
          poolsWrap.addEventListener('toggle', () => {
            const all = [...poolsWrap.querySelectorAll('details.pool-details')];
            const allOpen = all.length > 0 && all.every((d) => d.open);
            toggleAllBtn.setAttribute('aria-expanded', String(allOpen));
            toggleAllBtn.textContent = allOpen ? 'Collapse all pools' : 'Expand all pools';
          }, true);
          ctrlRow.appendChild(toggleAllBtn);
          poolsHost.appendChild(ctrlRow);
        }

        for (const { pool, threads } of filteredPools) {
          const det = document.createElement('details'); det.className = 'pool-details';
          if (filteredPools.length === 1 || q || threadStateFilter === 'BLOCKED' || threadActivityFilter !== 'ALL') det.open = true;
          const sum = document.createElement('summary');
          const nm = document.createElement('span');
          nm.textContent = pool.poolName + ' (' + (threads.length === pool.threads.length ? pool.total : threads.length + '/' + pool.total) + ')';
          const bar = document.createElement('div'); bar.className = 'swim-bar';
          [['swim-run', pool.runnable], ['swim-wait', pool.waiting], ['swim-timed', pool.timedWaiting], ['swim-block', pool.blocked]].forEach(([cls, cnt]) => {
            if (!cnt) return;
            const d = document.createElement('div'); d.className = cls; d.style.width = ((cnt / Math.max(1, pool.total)) * 100) + '%'; bar.appendChild(d);
          });
          const cnts = document.createElement('span'); cnts.className = 'muted'; cnts.style.fontWeight = '400';
          cnts.textContent = 'R:' + pool.runnable + ' W:' + pool.waiting + ' TW:' + pool.timedWaiting + (pool.blocked ? ' BLK:' + pool.blocked : '');
          sum.append(nm, bar, cnts); det.appendChild(sum);

          const tblWrap = mkResponsiveTable('Threads in ' + pool.poolName, ['Thread', 'State', 'Stack / Frame'], (tb, headers) => {
            threads.forEach((th, idx) => {
              const tr = document.createElement('tr');
              if (idx >= 12) tr.className = 'defer-row';
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.className = 'mono';
              c1.textContent = th.name + (th.lockOwnerName ? ' (waits on ' + th.lockOwnerName + ')' : '');
              const c2 = document.createElement('td'); c2.dataset.label = headers[1];
              const stCol = th.state === 'RUNNABLE' ? 'var(--green)' : th.state === 'BLOCKED' ? 'var(--red)' : th.state === 'TIMED_WAITING' ? 'var(--orange)' : 'var(--blue)';
              const stBadge = mkBadge(th.state, stCol);
              attachThreadStateTooltip(stBadge, th.state, false, true);
              c2.appendChild(stBadge);
              if (th.activityLabel) {
                const actSpan = document.createElement('div');
                actSpan.className = 'muted';
                actSpan.style.cssText = 'font-size:10.5px;margin-top:3px;';
                actSpan.textContent = th.activityLabel;
                c2.appendChild(actSpan);
              }
              const c3 = document.createElement('td'); c3.dataset.label = headers[2];
              const topRow = document.createElement('div'); topRow.className = 'row';
              const frameLabel = th.appFrame || th.topFrame || '(no stack)';
              if (th.appFrame) {
                const jmpBtn = mkPill(th.appFrame, () => vscode.postMessage({ type: 'jumpFrame', frame: th.appFrame }), 'Jump to source line');
                jmpBtn.style.borderColor = 'var(--blue)';
                topRow.appendChild(jmpBtn);
              } else {
                const sp = document.createElement('span'); sp.className = 'mono muted'; sp.textContent = frameLabel;
                topRow.appendChild(sp);
              }
              if (th.stackLines && th.stackLines.length > 1) {
                const detBtn = document.createElement('button'); detBtn.type = 'button'; detBtn.className = 'stack-detective-btn';
                detBtn.textContent = '🕵️ Detective';
                detBtn.title = 'Inspect this thread stack in Stack Trace Detective';
                detBtn.addEventListener('click', () => {
                  const syntheticTrace = 'Thread "' + th.name + '" (' + th.state + ')\n' + th.stackLines.map((fr) => '\tat ' + fr.replace(/:([^:]+)$/, '($1)')).join('\n');
                  if (typeof openInStackDetective === 'function') openInStackDetective(syntheticTrace);
                });
                topRow.appendChild(detBtn);
              }
              c3.appendChild(topRow);
              if (th.stackLines && th.stackLines.length > 1) {
                const sDet = document.createElement('details'); sDet.className = 'td-stack-details';
                const sSum = document.createElement('summary'); sSum.textContent = th.stackLines.length + ' stack frames';
                const pre = document.createElement('pre'); pre.textContent = th.stackLines.join('\n');
                sDet.append(sSum, pre);
                c3.appendChild(sDet);
              }
              tr.append(c1, c2, c3); tb.appendChild(tr);
            });
          });
          tblWrap.style.marginTop = '6px';
          det.appendChild(tblWrap);
          poolsWrap.appendChild(det);
        }
        poolsHost.appendChild(poolsWrap);
      };

      renderPoolsList();
    }

    function renderThreadDiffInto(host) {
      if (!host) return;
      host.textContent = '';
      if (latestThreadDiffError) {
        const box = document.createElement('div'); box.className = 'callout warn';
        const t = document.createElement('strong'); t.textContent = '2-Snapshot Thread Diff Unavailable';
        const m = document.createElement('div'); m.className = 'muted'; m.textContent = latestThreadDiffError;
        box.append(t, m); host.appendChild(box);
        return;
      }
      if (!latestThreadDiff) return;
      const d = latestThreadDiff;
      const stuck = d.stuckThreads || [];
      const box = document.createElement('div');
      box.className = 'callout' + (stuck.length > 0 ? ' warn' : '');
      const t = document.createElement('strong');
      t.textContent =
        '🔍 2-Snapshot Diff (' + d.capturedAtA + ' → ' + d.capturedAtB + ', ' + d.intervalSec + 's): ' +
        stuck.length + ' stuck thread' + (stuck.length === 1 ? '' : 's') +
        ' • ' + (d.newlyBlocked ? d.newlyBlocked.length : 0) + ' newly blocked' +
        ' • ' + (d.resolvedBlocked ? d.resolvedBlocked.length : 0) + ' resolved' +
        ' • ' + (d.transitions ? d.transitions.length : 0) + ' state transitions';
      box.appendChild(t);
      if (stuck.length === 0) {
        const ok = document.createElement('div'); ok.className = 'muted'; ok.style.marginTop = '4px';
        ok.textContent = 'No threads remained stuck on the same non-idle frame across both snapshots.';
        box.appendChild(ok);
      } else {
        const tblWrap = mkResponsiveTable('Stuck threads across 2 snapshots', ['Severity', 'Thread', 'State', 'Reason & Frame'], (tb, headers) => {
          for (const st of stuck.slice(0, 20)) {
            const tr = document.createElement('tr');
            const c1 = document.createElement('td'); c1.dataset.label = headers[0];
            c1.appendChild(mkBadge(st.severity.toUpperCase(), st.severity === 'critical' ? 'var(--red)' : 'var(--orange)'));
            const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = st.name;
            const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.className = 'mono'; c3.textContent = st.state;
            const c4 = document.createElement('td'); c4.dataset.label = headers[3];
            const rDiv = document.createElement('div'); rDiv.textContent = st.reason;
            const fDiv = document.createElement('div'); fDiv.className = 'mono muted'; fDiv.style.fontSize = '11px'; fDiv.textContent = st.topFrame;
            c4.append(rDiv, fDiv);
            tr.append(c1, c2, c3, c4);
            tb.appendChild(tr);
          }
        });
        tblWrap.style.marginTop = '6px';
        box.appendChild(tblWrap);
      }
      host.appendChild(box);
    }

    function renderJcmdInto(host) {
      const btn = document.getElementById('btn-jcmd-vt'); if (btn) setBtnContent(btn, 'Virtual Threads (jcmd)', 'zap');
      if (!host || !latestJcmd) return;
      host.textContent = '';
      const box = document.createElement('div'); box.className = 'callout' + (latestJcmd.ok ? '' : ' warn');
      const head = document.createElement('div'); head.className = 'row'; head.style.justifyContent = 'space-between';
      const t = document.createElement('strong');
      if (!latestJcmd.ok) { t.textContent = 'jcmd Virtual Threads Unavailable'; const m = document.createElement('div'); m.className = 'muted'; m.textContent = latestJcmd.error || ''; box.append(t, m); host.appendChild(box); return; }
      t.textContent = '⚡ Virtual Thread Containers (PID ' + latestJcmd.pid + ' • ' + latestJcmd.totalThreads + ' threads)';
      head.appendChild(t);
      if (latestJcmd.dumpFilePath) {
        const openBtn = document.createElement('button'); openBtn.type = 'button'; openBtn.className = 'chip';
        openBtn.textContent = 'Open Temp File';
        openBtn.title = latestJcmd.dumpFilePath;
        openBtn.addEventListener('click', () => vscode.postMessage({ type: 'openDumpFile', filePath: latestJcmd.dumpFilePath }));
        head.appendChild(openBtn);
      }
      box.appendChild(head);
      for (const c of latestJcmd.containers) {
        const det = document.createElement('details'); det.className = 'pool-details'; det.style.marginTop = '6px';
        const sum = document.createElement('summary'); sum.textContent = c.name + ' (' + c.threadCount + ')';
        det.appendChild(sum);
        if (c.sampleThreads.length) {
          const pre = document.createElement('pre');
          pre.textContent = c.sampleThreads.map((th) => '#' + th.tid + ' ' + th.name + ' — ' + (th.appFrame || th.topFrame)).join('\n');
          det.appendChild(pre);
        }
        box.appendChild(det);
      }
      host.appendChild(box);
    }

    function renderJfrInto(host) {
      const btn = document.getElementById('btn-jfr-pin'); if (btn) { setBtnContent(btn, '6s VT Pinning (JFR)', 'flame'); btn.disabled = false; }
      if (!host || !latestJfr) return;
      host.textContent = '';
      const box = document.createElement('div'); box.className = 'callout' + (latestJfr.ok && latestJfr.pinnedCount === 0 ? '' : ' warn');
      const t = document.createElement('strong');
      if (!latestJfr.ok) { t.textContent = 'JFR Trace Unavailable'; const m = document.createElement('div'); m.className = 'muted'; m.textContent = latestJfr.error || ''; box.append(t, m); host.appendChild(box); return; }
      t.textContent = '🔥 JFR Pinning & Contention (' + latestJfr.durationSec + 's • pinned=' + latestJfr.pinnedCount + ', monitor=' + latestJfr.monitorContentionCount + ')';
      box.appendChild(t);
      if (latestJfr.events.length) {
        const tblWrap = mkResponsiveTable('JFR virtual thread pinning and monitor contention events', ['Event', 'Duration', 'Thread', 'Frame'], (tb, headers) => {
          latestJfr.events.slice(0, 18).forEach((ev, idx) => {
            const tr = document.createElement('tr');
            if (idx >= 12) tr.className = 'defer-row';
            const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.style.color = ev.kind === 'VirtualThreadPinned' ? 'var(--red)' : 'var(--orange)'; c1.style.fontWeight = '700'; c1.textContent = ev.kind === 'VirtualThreadPinned' ? 'VT PINNED' : 'MONITOR';
            const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.className = 'mono'; c2.textContent = ev.durationMs + ' ms';
            const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.className = 'mono'; c3.textContent = ev.threadName;
            const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.className = 'mono'; c4.style.color = ev.appFrame ? 'var(--blue)' : 'var(--muted)';
            if (ev.appFrame) { c4.style.cursor = 'pointer'; c4.addEventListener('click', () => vscode.postMessage({ type: 'jumpFrame', frame: ev.appFrame })); }
            c4.textContent = ev.appFrame || ev.topFrame;
            tr.append(c1, c2, c3, c4); tb.appendChild(tr);
          });
        });
        tblWrap.style.marginTop = '6px';
        box.appendChild(tblWrap);
      }
      host.appendChild(box);
    }
  
    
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
      return text.split(/\r?\n/).map((line) => {
        const idx = line.indexOf(':');
        if (idx <= 0) return null;
        return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
      }).filter(Boolean);
    }

    function applyHttpPayload(p) {
      if (!p) return;
      methodEl.value = p.method || 'GET';
      urlEl.value = p.url || '';
      headersEl.value = (p.headers || []).map((h) => h.key + ': ' + h.value).join('\n');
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
      return lines.join('\n');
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
        drawerHeadersEl.value = (payload.headers || []).map((h) => h.key + ': ' + h.value).join('\n');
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
          const rawStack = e.stackLines.join('\n');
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
        const raw = entry.stackLines.join('\n');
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
      return lines.join('\n');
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
            ? 'Enable Live Log Tap to stream Logback/Log4j2/stdout from this attached JVM without Loki or restarting — or restart in an auto-attached terminal.'
            : (latestLogSession.detail || 'No log lines received yet. Trigger a request to see live logs stream immediately (no Loki required).');
          const actions = document.createElement('div');
          actions.className = 'row';
          if (latestLogSession.telemetryOnly) {
            const tapBtn = document.createElement('button');
            tapBtn.type = 'button'; tapBtn.className = 'primary';
            tapBtn.textContent = '📡 Enable Live Log Tap (No Restart)';
            tapBtn.title = 'Dynamically attaches a temporary Logback/Log4j2/stdout tap to this workspace JVM (no Loki needed)';
            tapBtn.addEventListener('click', () => vscode.postMessage({ type: 'enableLiveLogTap' }));
            actions.appendChild(tapBtn);
          }
          const restartBtn = document.createElement('button');
          restartBtn.type = 'button'; restartBtn.className = latestLogSession.telemetryOnly ? '' : 'primary';
          restartBtn.textContent = '🔄 Restart in Attached Terminal';
          restartBtn.title = 'Stops this workspace PID cleanly and relaunches Spring Boot in an auto-attached VS Code terminal';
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
      const text = allLogEntries.filter(matchesLogEntry).map((e) => [e.raw, ...e.stackLines].join('\n')).join('\n');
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
          if (!ep) return '# Spring Request Lifecycle\nNo endpoint selected.';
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
          if (ep.sampleBody) lines.push('Sample Body:\n' + ep.sampleBody);
          return lines.join('\n');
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
            lines.push('OCI Container Sidecars: ' + s.dockerServices.map((d) => d.name + (d.ports.length ? ':' + d.ports[0] : '')).join(', '));
          }
        }
        if (appMapBeanOrigin !== 'user' && vizState.autoBeans && vizState.autoBeans.length) {
          lines.push('Auto-Created Beans (' + vizState.autoBeans.length + '): ' + vizState.autoBeans.slice(0, 40).map((ab) => ab.typeName + (ab.consumers && ab.consumers.length ? '(in:' + ab.consumers.length + ')' : '')).join(', '));
        }
        return lines.join('\n');
      }

      // 1b. EXPERT JAVA PANEL
      if (activeSection === 'java') {
        return buildJavaAiContext() || '# Java Codebase\nNo Java files indexed.';
      }

      // 2. LOGS & STACK DETECTIVE
      if (activeSection === 'logs') {
        if (subView.logs === 'detective') {
          return buildStackDetectiveAiContext() || '# Stack Trace Detective\nNo stack trace analyzed yet.';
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
        ].join('\n');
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
          ].join('\n');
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
          return lines.join('\n');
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
          return lines.join('\n');
        }
        if (subView.magic === 'security') {
          const lines = ['# Spring Security Rules (' + s.appName + ')'];
          if (m.securityRules.length) {
            lines.push(...m.securityRules.map((r) => '- [' + r.kind + '] ' + r.pattern + ' => ' + r.access + ' (' + r.enclosingClass + ':' + (r.line + 1) + ')'));
          } else {
            lines.push('No SecurityFilterChain or @PreAuthorize rules detected.');
          }
          return lines.join('\n');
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
          return lines.join('\n');
        }
        if (subView.magic === 'messaging') {
          const ob = vizState.outbound || { clients: [], gatewayRoutes: [], refreshScopeBeans: [] };
          const msg = vizState.messaging || { channels: [] };
          const lines = ['# Spring Outbound Clients, Gateway & Messaging (' + s.appName + ')'];
          if (ob.clients.length) lines.push('Outbound Clients:', ...ob.clients.map((c) => '- [' + c.kind + '] ' + c.enclosingClass + ' -> ' + c.targetServiceOrUrl + (c.methods.length ? ' (' + c.methods.map((x) => x.httpMethod + ' ' + x.path).join(', ') + ')' : '')));
          if (ob.gatewayRoutes.length) lines.push('Gateway Routes:', ...ob.gatewayRoutes.map((r) => '- ' + r.id + ': ' + (r.predicates || []).join(',') + ' -> ' + r.targetUri));
          if (msg.channels.length) lines.push('Messaging Channels:', ...msg.channels.map((ch) => '- [' + ch.broker + ':' + ch.channel + '] pub=' + (ch.producers.map((p) => p.enclosingClass).join(',') || 'ext') + ' -> sub=' + (ch.consumers.map((c) => c.enclosingClass + '.' + c.methodName).join(',') || 'ext')));
          return lines.join('\n');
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
          return lines.join('\n');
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
          return lines.join('\n');
        }
        if (subView.concurrency === 'sim') {
          const done = simState ? simState.reqs.filter((r) => r.phase === 'done').length : 0;
          return [
            '# Virtual Thread vs Platform Thread Simulator',
            'Selected Scenario: ' + simScenario + ' | Requests: ' + simReqCount + (simState ? ' | Tick: ' + simState.tick + ' | Done: ' + done + '/' + simState.reqs.length : ''),
          ].join('\n');
        }
        if (subView.concurrency === 'live') {
          const lines = ['# Live JVM Threads / jcmd / JFR (' + s.appName + ')'];
          if (latestRadar && latestRadar.online) {
            lines.push('Thread Dump (' + (latestRadar.source || 'actuator') + ' @ ' + latestRadar.fetchedAt + '): total=' + latestRadar.totalThreads + ' RUN=' + (latestRadar.stateTotals.RUNNABLE || 0) + ' WAIT=' + (latestRadar.stateTotals.WAITING || 0) + ' TIMED=' + (latestRadar.stateTotals.TIMED_WAITING || 0) + ' BLK=' + (latestRadar.stateTotals.BLOCKED || 0));
            if (latestRadar.dumpFilePath) lines.push('Temp File: ' + latestRadar.dumpFilePath);
            for (const c of (latestRadar.contention || []).slice(0, 6)) lines.push('- BLOCKED: ' + c.blockedThread + ' -> ' + c.lockName + ' held by ' + c.ownerThread);
            for (const hs of (latestRadar.hotStacks || []).slice(0, 5)) lines.push('- HOTSPOT (' + hs.count + 'x ' + hs.state + '): ' + hs.frame);
          } else {
            lines.push('Thread Dump: not captured yet.');
          }
          if (latestJcmd && latestJcmd.ok) lines.push('jcmd VT Dump (PID ' + latestJcmd.pid + '): ' + latestJcmd.totalThreads + ' threads across ' + latestJcmd.containers.length + ' containers' + (latestJcmd.dumpFilePath ? ' (' + latestJcmd.dumpFilePath + ')' : ''));
          if (latestJfr && latestJfr.ok) lines.push('JFR Pinning (' + latestJfr.durationSec + 's): pinned=' + latestJfr.pinnedCount + ', monitor=' + latestJfr.monitorContentionCount);
          return lines.join('\n');
        }
        if (subView.concurrency === 'health') {
          const lines = ['# Live Spring Actuator Health & Telemetry (' + s.appName + ')'];
          if (!latestLive || !latestLive.online) {
            lines.push('Status: App offline (' + vizState.summary.actuatorUrl + ')');
            return lines.join('\n');
          }
          lines.push('Health: ' + String((latestLive.health && latestLive.health.status) || 'UP') + ' @ ' + latestLive.fetchedAt);
          if (latestLive.circuitBreakers) lines.push('Circuit Breakers: ' + Object.entries(latestLive.circuitBreakers).map(([k, v]) => k + '=' + v.state).join(', '));
          if (latestLive.caches && latestLive.caches.length) lines.push('Caches: ' + latestLive.caches.map((c) => c.name + '(' + c.cacheManager + ')').join(', '));
          if (latestLive.scheduledTasks && latestLive.scheduledTasks.length) lines.push('Scheduled Tasks: ' + latestLive.scheduledTasks.map((t) => t.target.split('.').slice(-2).join('.') + '[' + t.kind + ']').join(', '));
          if (latestLive.httpExchanges && latestLive.httpExchanges.length) lines.push('Recent HTTP Exchanges (' + latestLive.httpExchanges.length + '):', ...latestLive.httpExchanges.slice(0, 12).map((ex) => '- ' + ex.method + ' ' + ex.uri + ' -> ' + ex.status + (ex.timeTakenMs !== undefined ? ' (' + ex.timeTakenMs + 'ms)' : '')));
          return lines.join('\n');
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
          return lines.join('\n');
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
          ].join('\n');
        }
        if (subView.http === 'sse') {
          const q = (sseFilterEl.value || '').trim().toLowerCase();
          const matchedSse = sseEvents.filter((ev) => !q || ev.data.toLowerCase().includes(q) || ev.eventName.toLowerCase().includes(q)).slice(-30);
          return [
            '# Spring SSE Stream (' + urlEl.value + (q ? ' • filter="' + sseFilterEl.value.trim() + '"' : '') + ')',
            'Events shown: ' + matchedSse.length + ' / ' + sseEvents.length,
            ...matchedSse.map((ev) => '- [' + ev.time + '] ' + ev.eventName + ': ' + ev.data.slice(0, 200)),
          ].join('\n');
        }
        if (subView.http === 'history') {
          return [
            '# Spring HTTP History & Env (' + envStore.active + ')',
            'Env Vars: ' + Object.keys(envStore.envs[envStore.active] || {}).join(', '),
            ...historyList.slice(0, 20).map((h) => '- ' + (h.pinned ? '★ ' : '') + h.method + ' ' + h.url + ' -> ' + (h.status || 'ERR') + ' (' + h.durationMs + 'ms)'),
          ].join('\n');
        }
        // subView.http === 'single'
        const lines = [
          '# Spring HTTP Request (Env: ' + envStore.active + ')',
          methodEl.value + ' ' + urlEl.value,
        ];
        if (headersEl.value.trim()) lines.push('Headers:\n' + headersEl.value.trim());
        if (bodyEl.value.trim()) lines.push('Request Body:\n' + bodyEl.value.trim());
        if (singleStatusEl.textContent) lines.push('Status: ' + singleStatusEl.textContent.trim());
        if (latestResponseBody) lines.push('Response Body:\n' + (latestResponseBody.length > 2000 ? latestResponseBody.slice(0, 2000) + '\n…(truncated)' : latestResponseBody));
        return lines.join('\n');
      }

      if (activeSection === 'interview' && interviewController) {
        const ivCtx = interviewController.buildAiContext();
        if (ivCtx) return ivCtx;
      }

      return '# Spring Architecture (' + s.appName + ')\nPort=' + s.port + ' | Profile=' + s.activeProfile + ' | VT=' + s.virtualThreads + ' | Beans=' + s.beanCount + ' | Endpoints=' + s.endpointCount;
    }

    if (HAS_LOCAL_INTERVIEW_UI && document.getElementById('ws-interview')) {
      interviewController = createInterviewController({
        vscode,
        subView,
        renderSubBar,
        getActiveSection: () => activeSection,
      });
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
      setBtnContent(copyAiBtn, 'Copied ✓', 'copy');
      copyAiResetTimer = setTimeout(() => { setBtnContent(copyAiBtn, 'Copy AI', 'copy'); }, 1200);
    });
    const maxWbBtn = document.getElementById('btn-maximize-wb');
    if (maxWbBtn) maxWbBtn.addEventListener('click', () => vscode.postMessage({ type: 'toggleMaximize' }));
    document.getElementById('btn-quick-http').addEventListener('click', () => { hideMorePop(); void openHttpDrawer(); });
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
      } else if (msg.type === 'liveWatchState') {
        if (typeof msg.enabled === 'boolean') liveWatchEnabled = msg.enabled;
        if (typeof msg.intervalMs === 'number') liveWatchIntervalMs = msg.intervalMs;
        if (typeof msg.active === 'boolean') liveWatchActive = msg.active;
        if (activeSection === 'java') {
          redrawPreservingScroll(document.getElementById('java-body'), renderJavaWorkspace, true);
        } else if (
          activeSection === 'concurrency' &&
          (subView.concurrency === 'health' || subView.concurrency === 'memory' || subView.concurrency === 'live')
        ) {
          redrawPreservingScroll(document.getElementById('conc-body'), renderConcurrencyWorkspace, true);
        }
      } else if (msg.type === 'liveSnapshot') {
        latestLive = msg.snap;
        if (activeSection === 'concurrency' && subView.concurrency === 'health') {
          redrawPreservingScroll(document.getElementById('conc-body'), renderConcurrencyWorkspace, Boolean(msg.isWatch));
        }
      } else if (msg.type === 'actuatorInspect') {
        latestActuatorInspect = msg.payload;
        subView.concurrency = 'health';
        if (activeSection !== 'concurrency') selectSection('concurrency', false, false);
        else renderConcurrencyWorkspace();
      } else if (msg.type === 'tooltipPrefs') {
        if (msg.prefs) tooltipPrefs = msg.prefs;
        if (msg.flagHelp) jvmFlagHelpMap = msg.flagHelp;
        if (msg.threadStateHelp) threadStateHelpMap = msg.threadStateHelp;
        if (msg.memoryAreaHelp) jvmMemoryAreaHelpMap = msg.memoryAreaHelp;
        if (activeSection === 'java') renderJavaWorkspace();
        if (activeSection === 'concurrency' && subView.concurrency === 'live') {
          renderThreadRadarInto(document.getElementById('live-radar-host'));
        }
      } else if (msg.type === 'jvmSnapshot') {
        latestJvm = msg.snapshot;
        jvmLoading = false;
        recordJvmMetricSample(msg.snapshot);
        if (activeSection === 'java') {
          redrawPreservingScroll(document.getElementById('java-body'), renderJavaWorkspace, Boolean(msg.isWatch));
        }
      } else if (msg.type === 'jvmCommandResult') {
        jvmCmdOutput = msg.result;
        jvmCmdRunning = '';
        jvmCmdSearch = '';
        jvmCmdThreadState = 'ALL';
        if (activeSection === 'java' && subView.java === 'jcmd') renderJavaWorkspace();
      } else if (msg.type === 'interviewData') {
        if (interviewController) interviewController.onData(msg);
      } else if (msg.type === 'interviewMasteredUpdate') {
        if (interviewController) interviewController.onMasteredUpdate(msg.masteredIds || []);
      } else if (msg.type === 'memoryPulse') {
        latestMemory = msg.pulse;
        recordMemoryPulseSample(msg.pulse);
        if (activeSection === 'concurrency' && subView.concurrency === 'memory') {
          redrawPreservingScroll(document.getElementById('conc-body'), renderConcurrencyWorkspace, Boolean(msg.isWatch));
        }
      } else if (msg.type === 'classHistogram') {
        latestHistogram = msg.report;
        histogramLoading = false;
        if (activeSection === 'concurrency' && subView.concurrency === 'memory') renderConcurrencyWorkspace();
        if (activeSection === 'java') renderJavaWorkspace();
      } else if (msg.type === 'threadRadar') {
        latestRadar = msg.radar;
        recordThreadRadarSample(msg.radar);
        if (activeSection === 'concurrency' && subView.concurrency === 'live') {
          const rHost = document.getElementById('live-radar-host');
          redrawPreservingScroll(rHost, () => renderThreadRadarInto(rHost), Boolean(msg.isWatch));
        }
      } else if (msg.type === 'jcmdVtDump') {
        latestJcmd = msg.dump;
        if (activeSection === 'concurrency' && subView.concurrency === 'live') renderJcmdInto(document.getElementById('jcmd-vt-host'));
      } else if (msg.type === 'jfrPinningReport') {
        latestJfr = msg.report;
        if (activeSection === 'concurrency' && subView.concurrency === 'live') renderJfrInto(document.getElementById('jfr-pin-host'));
      } else if (msg.type === 'threadDiffResult') {
        threadDiffRunning = false;
        latestThreadDiff = msg.diff || null;
        latestThreadDiffError = msg.error || '';
        const btn = document.getElementById('btn-thread-diff');
        if (btn) { setBtnContent(btn, 'Diff 2 Snapshots (5s)', 'diff'); btn.disabled = false; }
        if (activeSection === 'concurrency' && subView.concurrency === 'live') renderThreadDiffInto(document.getElementById('thread-diff-host'));
      } else if (msg.type === 'startupBreakdown') {
        startupLoading = false;
        latestStartup = msg.report || null;
        if (activeSection === 'java') renderJavaWorkspace();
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
          respHeadersEl.textContent = Object.entries(r.headers).map(([k, v]) => k + ': ' + v).join('\n') || '(none)';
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
          const tHead = document.createElement('h3'); tHead.style.marginBottom = '6px'; tHead.textContent = 'Thread & Pool Snapshot Diff (Before → Mid-Burst → After)';
          const tWrap = mkResponsiveTable('Thread and pool snapshot diff', ['Phase', 't (ms)', 'Threads', 'RUN / WAIT / TIMED / BLK', 'Pool Metrics & Lock Contention'], (tbody, headers) => {
            for (const snap of s.threadSnapshots) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = snap.phase;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = snap.elapsedMs + ' ms';
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = String(snap.totalThreads);
              const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.textContent = snap.runnable + ' / ' + snap.waiting + ' / ' + snap.timedWaiting + ' / ' + snap.blocked;
              if (snap.blocked > 0) c4.style.color = 'var(--red)';
              const c5 = document.createElement('td'); c5.dataset.label = headers[4];
              const parts = Object.entries(snap.metrics || {}).map(([k, v]) => k + '=' + v);
              for (const c of snap.contention || []) parts.push('BLOCKED: ' + c.blockedThread + ' -> ' + c.lockName.split('.').pop() + ' (by ' + c.ownerThread + ')');
              c5.textContent = parts.join('  |  ') || '—';
              tr.append(c1, c2, c3, c4, c5); tbody.appendChild(tr);
            }
          });
          tWrap.style.marginBottom = '10px';
          burstTimelineWrap.append(tHead, tWrap);
        }
        if (s.timeline && s.timeline.length > 0) {
          const heading = document.createElement('h3'); heading.style.marginBottom = '6px'; heading.textContent = 'Correlated Actuator State Timeline';
          const tlWrap = mkResponsiveTable('Correlated Actuator state timeline', ['Phase', 't (ms)', 'Actuator State Snapshot'], (tbody, headers) => {
            for (const entry of s.timeline) {
              const tr = document.createElement('tr');
              const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = entry.phase;
              const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = entry.elapsedMs + ' ms';
              const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = Object.entries(entry.snapshot).map(([k, v]) => k + '=' + v).join('  |  ');
              tr.append(c1, c2, c3); tbody.appendChild(tr);
            }
          });
          burstTimelineWrap.append(heading, tlWrap);
        }

        burstTableWrap.textContent = '';
        burstTableWrap.appendChild(mkResponsiveTable('Burst request samples', ['#', 'Status', 'Latency', 'Response / Error'], (tbody, headers) => {
          s.samples.forEach((row, idx) => {
            const tr = document.createElement('tr');
            if (idx >= 12) tr.className = 'defer-row';
            const c1 = document.createElement('td'); c1.dataset.label = headers[0]; c1.textContent = String(row.index);
            const c2 = document.createElement('td'); c2.dataset.label = headers[1]; c2.textContent = row.error ? 'ERR' : String(row.status);
            const c3 = document.createElement('td'); c3.dataset.label = headers[2]; c3.textContent = row.durationMs + ' ms';
            const c4 = document.createElement('td'); c4.dataset.label = headers[3]; c4.textContent = row.error || row.snippet || '';
            tr.append(c1, c2, c3, c4); tbody.appendChild(tr);
          });
        }));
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
          const ph = document.createElement('option'); ph.value = ''; ph.textContent = 'OCI Container Logs...';
          logDockerSelectEl.appendChild(ph);
          for (const s of msg.composeServices) {
            const opt = document.createElement('option'); opt.value = s.file + '||' + s.name; opt.textContent = 'Container: ' + s.name;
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
