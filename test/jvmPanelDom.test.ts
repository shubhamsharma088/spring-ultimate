import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildWorkbenchHtml } from '../src/workbench/workbenchHtml';

interface MockNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  checked: boolean;
  hidden: boolean;
  disabled: boolean;
  tabIndex: number;
  type: string;
  placeholder: string;
  title: string;
  children: MockNode[];
  parentNode: MockNode | null;
  attrs: Map<string, string>;
  dataset: Record<string, string>;
  style: Record<string, string>;
  listeners: Map<string, Array<(ev: unknown) => void>>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };
  append: (...nodes: Array<MockNode | string>) => void;
  appendChild: (node: MockNode) => MockNode;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  toggleAttribute: (k: string, force?: boolean) => boolean;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  click: () => void;
  focus: () => void;
  scrollIntoView: () => void;
  matches: () => boolean;
  closest: () => null;
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number; right: number; bottom: number };
  querySelector: (sel: string) => MockNode | null;
  querySelectorAll: (sel: string) => MockNode[];
  collectText: () => string;
  findButtons: () => MockNode[];
}

function makeNode(tagName: string, id = ''): MockNode {
  const classes = new Set<string>();
  const node: MockNode = {
    tagName: tagName.toUpperCase(),
    id,
    get className() {
      return [...classes].join(' ');
    },
    set className(val: string) {
      classes.clear();
      for (const c of String(val || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    _ownText: '',
    get textContent(): string {
      const own = (node as unknown as { _ownText: string })._ownText || '';
      if (node.children.length === 0) return own;
      return own + node.children.map((c) => c.textContent).join('');
    },
    set textContent(v: string) {
      node.children = [];
      (node as unknown as { _ownText: string })._ownText = String(v ?? '');
    },
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    tabIndex: 0,
    type: '',
    placeholder: '',
    title: '',
    children: [],
    parentNode: null,
    attrs: new Map<string, string>(),
    dataset: {},
    style: {},
    listeners: new Map(),
    classList: {
      add: (...cls: string[]) => cls.forEach((c) => c && classes.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => classes.delete(c)),
      toggle: (cls: string, force?: boolean) => {
        const shouldAdd = force === undefined ? !classes.has(cls) : Boolean(force);
        if (shouldAdd) classes.add(cls);
        else classes.delete(cls);
        return shouldAdd;
      },
      contains: (cls: string) => classes.has(cls),
    },
    append: (...items: Array<MockNode | string>) => {
      for (const it of items) {
        if (typeof it === 'string') {
          const t = makeNode('#text');
          t.textContent = it;
          node.appendChild(t);
        } else if (it) {
          node.appendChild(it);
        }
      }
    },
    appendChild: (child: MockNode) => {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    setAttribute: (k: string, v: string) => {
      if (k === 'class') node.className = v;
      else if (k === 'id') node.id = v;
      else node.attrs.set(k, String(v));
    },
    getAttribute: (k: string) => (k === 'id' ? node.id : node.attrs.get(k) ?? null),
    removeAttribute: (k: string) => {
      node.attrs.delete(k);
      if (k === 'hidden') node.hidden = false;
    },
    toggleAttribute: (k: string, force?: boolean) => {
      const has = node.attrs.has(k);
      const next = force === undefined ? !has : Boolean(force);
      if (next) node.attrs.set(k, '');
      else node.attrs.delete(k);
      return next;
    },
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = node.listeners.get(ev) ?? [];
      list.push(fn);
      node.listeners.set(ev, list);
    },
    click: () => {
      let stopped = false;
      const ev = {
        target: node,
        currentTarget: node,
        preventDefault() {},
        stopPropagation() {
          stopped = true;
        },
      };
      let cur: MockNode | null = node;
      while (cur && !stopped) {
        ev.currentTarget = cur;
        for (const fn of cur.listeners.get('click') ?? []) {
          fn(ev);
        }
        cur = cur.parentNode;
      }
    },
    focus: () => {},
    scrollIntoView: () => {},
    matches: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600 }),
    querySelector: (sel: string) => node.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel: string) => {
      const out: MockNode[] = [];
      const walk = (cur: MockNode) => {
        for (const ch of cur.children) {
          if (sel.startsWith('.') && ch.classList.contains(sel.slice(1))) out.push(ch);
          else if (sel.startsWith('#') && ch.id === sel.slice(1)) out.push(ch);
          else if (ch.tagName.toLowerCase() === sel.toLowerCase()) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    collectText: () => {
      const parts: string[] = [];
      const walk = (cur: MockNode) => {
        const own = ((cur as unknown as { _ownText: string })._ownText || '').trim();
        if (own) parts.push(own);
        for (const ch of cur.children) walk(ch);
      };
      walk(node);
      return parts.join(' | ');
    },
    findButtons: () => {
      const out: MockNode[] = [];
      const walk = (cur: MockNode) => {
        if (cur.tagName === 'BUTTON') out.push(cur);
        for (const ch of cur.children) walk(ch);
      };
      walk(node);
      return out;
    },
  } as MockNode & { _ownText: string };
  return node;
}

let compiledWebviewCode = '';

function bootWorkbenchDom(initialRoute: { section: 'java'; sub: string }) {
  const html = buildWorkbenchHtml(
    {
      mode: 'single',
      method: 'GET',
      url: 'http://localhost:8080/actuator/health',
      headers: [],
      body: '',
      endpointLabel: 'Health',
      history: [],
      envStore: { active: 'local', envs: { local: {} } },
    },
    initialRoute,
    { cspSource: 'https://test', styleUri: 'style.css', scriptUri: 'script.js' },
    false
  );

  // Register every element ID declared in the real HTML shell
  const byId = new Map<string, MockNode>();
  const idRe = /<([a-z0-9-]+)[^>]*\bid="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = idRe.exec(html)) !== null) {
    byId.set(m[2], makeNode(m[1], m[2]));
  }
  // Extract bootstrap JSON script content from the generated HTML
  const bootM = html.match(/<script id="wb-bootstrap"[^>]*>([\s\S]*?)<\/script>/i);
  if (bootM) {
    const bootEl = byId.get('wb-bootstrap') ?? makeNode('script', 'wb-bootstrap');
    bootEl.textContent = bootM[1];
    byId.set('wb-bootstrap', bootEl);
  }

  const postedMessages: unknown[] = [];
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docBody = makeNode('body');
  const shellEl = makeNode('div');
  shellEl.className = 'wb-shell';

  const mockDoc = {
    body: docBody,
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => makeNode(tag),
    createElementNS: (_ns: string, tag: string) => makeNode(tag),
    createTextNode: (txt: string) => {
      const n = makeNode('#text');
      n.textContent = txt;
      return n;
    },
    querySelector: (sel: string) => (sel === '.wb-shell' ? shellEl : null),
    querySelectorAll: () => [],
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = docListeners.get(ev) ?? [];
      list.push(fn);
      docListeners.set(ev, list);
    },
    startViewTransition: undefined,
  };

  const mockWin = {
    innerWidth: 1280,
    innerHeight: 900,
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = winListeners.get(ev) ?? [];
      list.push(fn);
      winListeners.set(ev, list);
    },
    matchMedia: () => ({ matches: false }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (fn: () => void) => {
      fn();
      return 1;
    },
  };

  const sandbox = {
    window: mockWin,
    document: mockDoc,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: mockWin.requestAnimationFrame,
    CSS: { supports: () => false },
    Element: class {},
    Node: class {},
    HTMLElement: class {},
    HTMLButtonElement: class {},
    HTMLInputElement: class {},
    HTMLSelectElement: class {},
    HTMLTextAreaElement: class {},
    HTMLDialogElement: class {},
    SVGElement: class {},
    Event: class {
      constructor(public type: string) {}
    },
    navigator: { clipboard: { writeText: async () => {} } },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
    acquireVsCodeApi: () => ({
      postMessage: (msg: unknown) => postedMessages.push(msg),
      getState: () => ({}),
      setState: () => {},
    }),
  };

  vm.runInNewContext(compiledWebviewCode, sandbox);

  const sendFromHost = (data: unknown) => {
    for (const fn of winListeners.get('message') ?? []) {
      fn({ data });
    }
  };

  const dispatchDocEvent = (ev: string, payload: unknown) => {
    for (const fn of docListeners.get(ev) ?? []) {
      fn(payload);
    }
  };

  return { byId, docBody, postedMessages, sendFromHost, dispatchDocEvent };
}

beforeAll(async () => {
  const rootDir = process.cwd();
  const res = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'webview', 'workbenchClient.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'chrome114',
    plugins: [
      {
        name: 'stub-local-ui',
        setup(build) {
          build.onResolve({ filter: /^virtual:local-interview-ui$/ }, (a) => ({
            path: a.path,
            namespace: 'stub',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents:
              'export const HAS_LOCAL_INTERVIEW_UI = false; export function createInterviewController() { return null; }',
            loader: 'js',
          }));
        },
      },
    ],
  });
  expect(res.outputFiles.length).toBe(1);
  compiledWebviewCode = res.outputFiles[0].text;
  expect(fs.existsSync(path.join(rootDir, 'src', 'webview', 'workbenchClient.ts'))).toBe(true);
});

describe('JVM panel webview DOM regressions', () => {
  const fullSnapshot = {
    online: true,
    fetchedAt: '11:20:00',
    source: 'jcmd+actuator',
    pid: '4242',
    processName: 'com.example.DemoApplication',
    jdkVersion: '25.0.5',
    vmName: 'OpenJDK 64-Bit Server VM',
    vmVendor: 'Eclipse Adoptium',
    uptimeSec: 185,
    gcAlgorithm: 'G1GC',
    maxHeapFlagMb: 1024,
    initialHeapFlagMb: 256,
    threadStackSizeKb: 512,
    javaCommand: 'com.example.DemoApplication',
    jvmArgs: ['-Xms256m', '-Xmx1g', '-XX:+UseG1GC'],
    classPathCount: 42,
    flags: [
      { raw: '-XX:+UseG1GC', name: 'UseG1GC', value: 'true', category: 'gc' },
      { raw: '-XX:MaxHeapSize=1073741824', name: 'MaxHeapSize', value: '1073741824', category: 'memory' },
      { raw: '-XX:+UseCompressedOops', name: 'UseCompressedOops', value: 'true', category: 'memory' },
    ],
    systemProperties: [
      { key: 'java.version', value: '25.0.5', redacted: false },
      { key: 'db.password', value: '•••••••• (redacted)', redacted: true },
    ],
    memoryPulse: {
      online: true,
      heapUsedMb: 180,
      heapMaxMb: 1024,
      heapCommittedMb: 320,
      heapPct: 18,
      nonHeapUsedMb: 72,
      processCpuPct: 12,
      gcPauseCount: 4,
      gcPauseMaxMs: 9,
      gcPauseTotalSec: 0.02,
      uptimeSec: 185,
    },
    memoryPools: [
      { id: 'G1 Eden Space', area: 'heap', usedMb: 60, committedMb: 128, maxMb: 512, usedPct: 12 },
      { id: 'Metaspace', area: 'nonheap', usedMb: 54, committedMb: 60, maxMb: 256, usedPct: 21 },
    ],
    heapRegions: [
      { name: 'garbage-first heap', usedKb: 184320, committedKb: 327680, maxKb: 1048576, rawLine: 'garbage-first heap total reserved 1048576K' },
      { name: 'Metaspace', usedKb: 55296, committedKb: 61440, maxKb: 262144, rawLine: 'Metaspace used 55296K' },
    ],
    rawHeapInfo: 'garbage-first heap total reserved 1048576K, committed 327680K, used 184320K',
    codeCache: [
      { name: 'non-nmethods', sizeKb: 5824, usedKb: 2100, maxUsedKb: 2200, freeKb: 3724, usedPct: 36.1 },
      { name: 'non-profiled nmethods', sizeKb: 120032, usedKb: 6421, maxUsedKb: 6421, freeKb: 113610, usedPct: 5.3 },
    ],
    classLoaders: [
      { classLoader: '<bootstrap>', parent: '<none>', classes: 4100, chunkKb: 20000, blockKb: 18000 },
      { classLoader: 'jdk.internal.loader.ClassLoaders$AppClassLoader', parent: '0x0', classes: 12500, chunkKb: 80000, blockKb: 72000 },
    ],
    totalLoadedClasses: 16600,
    liveThreadCount: 34,
    daemonThreadCount: 30,
    peakThreadCount: 40,
    bufferPools: [{ id: 'NIO Buffers (Direct + Mapped)', usedMb: 4.5, count: 12 }],
    nativeMemory: {
      enabled: true,
      totalReservedKb: 2097152,
      totalCommittedKb: 524288,
      categories: [{ category: 'Java Heap', reservedKb: 1048576, committedKb: 327680 }],
    },
    availableJvms: [],
  };

  it('renders Active JVM Flags, System Properties, and ClassLoaders & JIT CodeCache in default Visual Layout mode', () => {
    const { byId, sendFromHost } = bootWorkbenchDom({ section: 'java', sub: 'runtime' });
    sendFromHost({ type: 'jvmSnapshot', snapshot: fullSnapshot });

    const javaBody = byId.get('java-body')!;
    const runtimeText = javaBody.collectText();
    // Regression check: CodeCache MUST render in default `layout` mode (previously gated behind `widgets`!)
    expect(runtimeText).toContain('non-nmethods');
    expect(runtimeText).toContain('non-profiled nmethods');
    expect(runtimeText).not.toContain('CodeCache telemetry unavailable');
    expect(runtimeText).toContain('<bootstrap>');
    expect(runtimeText).toContain('AppClassLoader');

    // Switch to Flags & System Props sub-tab
    const subBar = byId.get('java-sub-bar')!;
    const flagsTabBtn = subBar.findButtons().find((b) => b.textContent.includes('Flags & System Props'));
    expect(flagsTabBtn).toBeDefined();
    flagsTabBtn!.click();

    const flagsText = javaBody.collectText();
    expect(flagsText).toContain('Active JVM Flags (3)');
    expect(flagsText).toContain('UseG1GC');
    expect(flagsText).toContain('MaxHeapSize');
    expect(flagsText).toContain('UseCompressedOops');
    expect(flagsText).toContain('JVM System Properties (2)');
    expect(flagsText).toContain('25.0.5');
    expect(flagsText).toContain('•••••••• (redacted)');
  });

  it('shows clear Actuator-only guidance when flags are empty and offers 1-click VM.flags -all when PID is attached', () => {
    const { byId, postedMessages, sendFromHost } = bootWorkbenchDom({ section: 'java', sub: 'flags' });

    // Case 1: Actuator-only (Docker/remote, no jcmd PID)
    sendFromHost({
      type: 'jvmSnapshot',
      snapshot: {
        ...fullSnapshot,
        source: 'actuator',
        pid: undefined,
        flags: [],
        codeCache: [],
        classLoaders: [],
      },
    });
    const actText = byId.get('java-body')!.collectText();
    expect(actText).toContain('Active JVM Flags (0)');
    expect(actText).toContain('Connected via Spring Actuator only');
    expect(actText).toContain('JVM System Properties (2)');

    // Case 2: Local PID attached, but flags came back empty -> 1-click Run jcmd VM.flags -all button
    sendFromHost({
      type: 'jvmSnapshot',
      snapshot: {
        ...fullSnapshot,
        source: 'jcmd',
        pid: '4242',
        flags: [],
      },
    });
    const runAllBtn = byId
      .get('java-body')!
      .findButtons()
      .find((b) => b.textContent.includes('Run jcmd VM.flags -all'));
    expect(runAllBtn).toBeDefined();
    runAllBtn!.click();
    expect(postedMessages).toContainEqual({ type: 'runJvmCommand', commandId: 'VM.flags' });
  });

  it('renders JVM Overview, Heap/GC/Native Memory, and jcmd Console sub-tabs end-to-end', () => {
    const { byId, postedMessages, sendFromHost } = bootWorkbenchDom({ section: 'java', sub: 'overview' });
    sendFromHost({ type: 'jvmSnapshot', snapshot: fullSnapshot });

    const javaBody = byId.get('java-body')!;
    const overviewText = javaBody.collectText();
    expect(overviewText).toContain('JVM ONLINE');
    expect(overviewText).toContain('PID 4242');
    expect(overviewText).toContain('JDK 25.0.5');
    expect(overviewText).toContain('Heap Memory');
    expect(overviewText).toContain('180 / 1024 MB');
    expect(overviewText).toContain('Active VM Flags: 3');
    expect(overviewText).toContain('-Xmx1g');
    // Overview must not duplicate the full 3-tier memory architecture blueprint owned by Heap, GC & Native Memory
    expect(overviewText).not.toContain('JAVA HEAP (G1GC)');

    // Switch to Heap, GC & Native Memory sub-tab
    const subBar = byId.get('java-sub-bar')!;
    const memBtn = subBar.findButtons().find((b) => b.textContent.includes('Heap, GC & Native Memory'));
    expect(memBtn).toBeDefined();
    memBtn!.click();

    const memText = javaBody.collectText();
    expect(memText).toContain('JAVA HEAP (G1GC)');
    expect(memText).toContain('Native Memory Tracking');
    expect(memText).toContain('Java Heap');
    expect(memText).toContain('NIO Direct & Mapped Buffer Pools');
    expect(memText).toContain('total reserved 1048576K');

    // Switch to jcmd Console sub-tab, run GC.heap_info, and receive output
    const jcmdBtn = subBar.findButtons().find((b) => b.textContent.includes('jcmd Console'));
    expect(jcmdBtn).toBeDefined();
    jcmdBtn!.click();

    const heapPreset = javaBody.findButtons().find((b) => b.textContent === 'GC.heap_info');
    expect(heapPreset).toBeDefined();
    heapPreset!.click();
    expect(postedMessages).toContainEqual({ type: 'runJvmCommand', commandId: 'GC.heap_info' });

    sendFromHost({
      type: 'jvmCommandResult',
      result: {
        ok: true,
        commandId: 'GC.heap_info',
        pid: '4242',
        capturedAt: '11:25:00',
        output: 'garbage-first heap total reserved 1048576K, committed 327680K, used 184320K',
        parsed: {
          kind: 'table',
          title: 'Heap & Metaspace Regions (GC.heap_info)',
          summary: [{ label: 'Regions', value: '1', tone: 'info' }],
          columns: ['Region', 'Used', 'Committed', 'Reserved / Max'],
          rows: [['garbage-first heap', '180.0 MB', '320.0 MB', '1.00 GB']],
        },
      },
    });
    expect(javaBody.collectText()).toContain('garbage-first heap');
    expect(javaBody.collectText()).toContain('180.0 MB');
    const rawToggle = javaBody.findButtons().find((b) => b.textContent === 'Raw');
    expect(rawToggle).toBeDefined();
    rawToggle!.click();
    expect(javaBody.collectText()).toContain('total reserved 1048576K');
  });

  it('provides Live Watch toggle, cadence selector, rolling sparklines, and live deltas across JVM updates', () => {
    const { byId, postedMessages, sendFromHost } = bootWorkbenchDom({ section: 'java', sub: 'overview' });

    // Initial snapshot + second live watch pulse with changed Heap, CPU, GC, and Threads
    sendFromHost({ type: 'jvmSnapshot', snapshot: fullSnapshot, isWatch: false });
    sendFromHost({
      type: 'jvmSnapshot',
      isWatch: true,
      snapshot: {
        ...fullSnapshot,
        fetchedAt: '11:20:03',
        uptimeSec: 3603,
        liveThreadCount: 38,
        memoryPulse: {
          ...fullSnapshot.memoryPulse,
          fetchedAt: '11:20:03',
          heapUsedMb: 220,
          heapPct: 21,
          gcPauseCount: 16,
          processCpuPct: 19.4,
          uptimeSec: 3603,
        },
      },
    });

    const javaBody = byId.get('java-body')!;
    const text = javaBody.collectText();
    expect(text).toContain('220 / 1024 MB');
    expect(text).toContain('+40.0 MB');
    expect(text).toContain('16 pauses');
    expect(text).toContain('(+12)');
    expect(text).toContain('Live Threads (+4)');
    expect(text).toContain('Live telemetry window: 2 samples');

    // Accessible inline SVG sparklines rendered with role="img" and descriptive aria-label
    const sparklines = javaBody.querySelectorAll('.wb-sparkline');
    expect(sparklines.length).toBeGreaterThanOrEqual(3);
    expect(sparklines[0].getAttribute('role')).toBe('img');
    expect(sparklines[0].getAttribute('aria-label')).toContain('2 samples');

    // Live Watch toggle button toggles enabled state and posts setLiveWatch
    const watchBtn = javaBody.querySelector('.watch-toggle');
    expect(watchBtn).not.toBeNull();
    expect(watchBtn!.getAttribute('aria-pressed')).toBe('true');
    expect(watchBtn!.textContent).toContain('Live');
    watchBtn!.click();
    expect(postedMessages).toContainEqual({
      type: 'setLiveWatch',
      enabled: false,
      intervalMs: 3000,
    });
    const pausedBtn = javaBody.querySelector('.watch-toggle');
    expect(pausedBtn!.getAttribute('aria-pressed')).toBe('false');
    expect(pausedBtn!.textContent).toContain('Paused');

    // Changing refresh cadence select posts updated interval and resumes watch
    const intervalSel = javaBody.querySelector('.watch-interval');
    expect(intervalSel).not.toBeNull();
    intervalSel!.value = '1000';
    for (const fn of intervalSel!.listeners.get('change') ?? []) {
      fn({ target: intervalSel });
    }
    expect(postedMessages).toContainEqual({
      type: 'setLiveWatch',
      enabled: true,
      intervalMs: 1000,
    });
  });

  it('clicking Metaspace or other memory tooltips does not navigate the background view or leave the tooltip stuck', () => {
    const { byId, docBody, dispatchDocEvent, sendFromHost } = bootWorkbenchDom({
      section: 'java',
      sub: 'memory',
    });

    sendFromHost({
      type: 'tooltipPrefs',
      prefs: { enabled: true, dismissedIds: [], dismissedCategories: [] },
      memoryAreaHelp: {
        metaspace: {
          id: 'jvmMemory:metaspace',
          title: 'Metaspace',
          summary: 'Stores loaded class metadata in native memory.',
          tip: 'Set -XX:MaxMetaspaceSize to cap growth.',
        },
        heap: {
          id: 'jvmMemory:heap',
          title: 'Java Heap',
          summary: 'GC-managed object allocation space.',
        },
      },
    });
    sendFromHost({ type: 'jvmSnapshot', snapshot: fullSnapshot });

    const javaBody = byId.get('java-body')!;
    expect(javaBody.collectText()).toContain('NON-HEAP (CLASS METADATA & JIT COMPILER)');

    // Click directly on the Metaspace "?" tooltip badge inside the clickable Metaspace box
    const triggers = javaBody.querySelectorAll('.jvm-help-trigger');
    const metaTrigger = triggers.find((t) => t.textContent.includes('Metaspace'));
    expect(metaTrigger).toBeDefined();
    const metaBadge = metaTrigger!.querySelector('.jvm-help-badge');
    expect(metaBadge).not.toBeNull();
    metaBadge!.click();

    // Background view MUST remain on Heap, GC & Native Memory (not jump to ClassLoaders & JIT)
    expect(javaBody.collectText()).toContain('NON-HEAP (CLASS METADATA & JIT COMPILER)');
    expect(javaBody.collectText()).not.toContain('JIT Compiler CodeCache (Compiler.codecache)');

    // Tooltip popover is open and shows Metaspace explanation + close button
    const pop = docBody.querySelector('#jvm-help-pop');
    expect(pop).not.toBeNull();
    expect(pop!.hidden).toBe(false);
    expect(pop!.collectText()).toContain('Stores loaded class metadata in native memory.');

    // Background Live Watch tick while tooltip is open must NOT clobber the view or detach tooltip
    sendFromHost({
      type: 'jvmSnapshot',
      isWatch: true,
      snapshot: { ...fullSnapshot, fetchedAt: '11:20:06' },
    });
    expect(pop!.hidden).toBe(false);

    // Pressing Escape dismisses the pinned tooltip cleanly
    dispatchDocEvent('keydown', { key: 'Escape', preventDefault() {} });
    expect(pop!.hidden).toBe(true);

    // Re-open via click, then dismiss via outside pointerdown
    metaTrigger!.click();
    expect(pop!.hidden).toBe(false);
    dispatchDocEvent('pointerdown', { target: javaBody });
    expect(pop!.hidden).toBe(true);

    // Re-open via click, then dismiss via the explicit × close button
    metaTrigger!.click();
    expect(pop!.hidden).toBe(false);
    const closeBtn = pop!.querySelector('.jvm-help-pop-close');
    expect(closeBtn).not.toBeNull();
    closeBtn!.click();
    expect(pop!.hidden).toBe(true);

    // Clicking the Metaspace card itself (outside the tooltip trigger) still navigates cleanly and keeps tooltip hidden
    const memBoxes = javaBody.querySelectorAll('.jvm-mem-box');
    const metaBox = memBoxes.find((b) => b.collectText().includes('Metaspace'));
    expect(metaBox).toBeDefined();
    metaBox!.click();
    expect(javaBody.collectText()).toContain('JIT Compiler CodeCache (Compiler.codecache)');
    expect(pop!.hidden).toBe(true);
  });
});
