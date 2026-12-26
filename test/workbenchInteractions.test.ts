import * as cp from 'child_process';
import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { beforeAll, describe, expect, it } from 'vitest';
import { clearResolvedToolCache, resolveJdkTool } from '../src/utils/exec';
import { parseClassHistogramOutput } from '../src/actuator/memoryInspector';
import {
  describeMissingLocalJvmError,
  verifyActuatorMatchesWorkspace,
} from '../src/runtime/workspaceJvmMatcher';
import {
  buildOciComposeShellCommand,
  buildOciComposeSpawnArgs,
  OCI_CONTAINER_PROXY_PATTERN,
  resolveOciComposeRuntime,
} from '../src/runtime/containerRuntime';
import { formatBytesCompact, sweepStaleTempData } from '../src/utils/staleDataJanitor';
import { SpringLogStreamParser } from '../src/logs/logParser';
import { buildWorkbenchHtml } from '../src/workbench/workbenchHtml';
import { parseWebviewMessage } from '../src/workbench/workbenchProtocol';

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
  title: string;
  open: boolean;
  scrollTop: number;
  scrollHeight: number;
  scrollLeft: number;
  clientWidth: number;
  clientHeight: number;
  offsetWidth: number;
  offsetHeight: number;
  children: MockNode[];
  parentNode: MockNode | null;
  parentElement: MockNode | null;
  attrs: Map<string, string>;
  dataset: Record<string, string>;
  style: Record<string, unknown>;
  listeners: Map<string, Array<(ev: unknown) => void>>;
  classList: {
    add: (...cls: string[]) => void;
    remove: (...cls: string[]) => void;
    toggle: (cls: string, force?: boolean) => boolean;
    contains: (cls: string) => boolean;
  };
  append: (...nodes: Array<MockNode | string>) => void;
  appendChild: (node: MockNode) => MockNode;
  insertBefore: (node: MockNode, ref: MockNode | null) => MockNode;
  moveBefore: (node: MockNode, ref: MockNode | null) => MockNode;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  hasAttribute: (k: string) => boolean;
  removeAttribute: (k: string) => void;
  toggleAttribute: (k: string, force?: boolean) => boolean;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  click: () => void;
  focus: () => void;
  scrollIntoView: () => void;
  scrollTo: () => void;
  showModal: () => void;
  close: () => void;
  showPopover: () => void;
  hidePopover: () => void;
  matches: () => boolean;
  closest: (sel: string) => MockNode | null;
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number; right: number; bottom: number };
  querySelector: (sel: string) => MockNode | null;
  querySelectorAll: (sel: string) => MockNode[];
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
      if (node.children.length === 0) return (node as unknown as { _ownText: string })._ownText;
      return node.children.map((c) => c.textContent).join('');
    },
    set textContent(v: string) {
      node.children = [];
      (node as unknown as { _ownText: string })._ownText = String(v ?? '');
    },
    get childElementCount(): number {
      return node.children.filter((c) => !c.tagName.startsWith('#')).length;
    },
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    tabIndex: 0,
    type: '',
    title: '',
    open: false,
    scrollTop: 0,
    scrollHeight: 0,
    scrollLeft: 0,
    clientWidth: 1000,
    clientHeight: 600,
    offsetWidth: 400,
    offsetHeight: 40,
    children: [],
    parentNode: null,
    parentElement: null,
    attrs: new Map<string, string>(),
    dataset: {},
    style: { setProperty() {} },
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
      if (child.parentNode && child.parentNode !== node) {
        child.parentNode.children = child.parentNode.children.filter((c) => c !== child);
      }
      child.parentNode = node;
      child.parentElement = node;
      node.children.push(child);
      return child;
    },
    insertBefore: (child: MockNode) => node.appendChild(child),
    moveBefore: (child: MockNode) => node.appendChild(child),
    setAttribute: (k: string, v: string) => {
      if (k === 'class') node.className = v;
      else if (k === 'id') node.id = v;
      else node.attrs.set(k, String(v));
    },
    getAttribute: (k: string) => (k === 'id' ? node.id : node.attrs.get(k) ?? null),
    hasAttribute: (k: string) => node.attrs.has(k),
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
      for (const fn of node.listeners.get('click') ?? []) {
        fn({ target: node, currentTarget: node, preventDefault() {}, stopPropagation() {} });
      }
    },
    focus: () => {},
    scrollIntoView: () => {},
    scrollTo: () => {},
    showModal: () => {
      node.open = true;
    },
    close: () => {
      node.open = false;
    },
    showPopover: () => {},
    hidePopover: () => {},
    matches: () => false,
    closest: (sel: string) => {
      if (sel.includes('button') && node.tagName === 'BUTTON') return node;
      return null;
    },
    getBoundingClientRect: () => ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600 }),
    querySelector: () => null,
    querySelectorAll: () => [],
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

describe('JDK tool resolution & macOS /usr/bin stub avoidance', () => {
  it('prefers JAVA_HOME over /usr/bin stub when PATH only has system directories', () => {
    const tmpJdk = fs.mkdtempSync(path.join(os.tmpdir(), 'su-fake-jdk-'));
    const binDir = path.join(tmpJdk, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const ext = process.platform === 'win32' ? '.exe' : '';
    for (const tool of ['jcmd', 'java', 'javac', 'jar']) {
      fs.writeFileSync(path.join(binDir, `${tool}${ext}`), '', 'utf8');
    }

    const origPath = process.env.PATH;
    const origJavaHome = process.env.JAVA_HOME;
    try {
      process.env.PATH = process.platform === 'win32' ? '' : '/usr/bin:/bin:/usr/sbin:/sbin';
      process.env.JAVA_HOME = tmpJdk;
      clearResolvedToolCache();

      for (const tool of ['jcmd', 'java', 'javac', 'jar']) {
        expect(resolveJdkTool(tool)).toBe(path.join(binDir, `${tool}${ext}`));
      }
    } finally {
      process.env.PATH = origPath;
      if (origJavaHome === undefined) delete process.env.JAVA_HOME;
      else process.env.JAVA_HOME = origJavaHome;
      clearResolvedToolCache();
      fs.rmSync(tmpJdk, { recursive: true, force: true });
    }
  });

  if (process.platform === 'darwin') {
    it('defers macOS /usr/bin Java stubs even when JAVA_HOME is unset under GUI PATH', () => {
      const origPath = process.env.PATH;
      const origJavaHome = process.env.JAVA_HOME;
      try {
        process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
        delete process.env.JAVA_HOME;
        clearResolvedToolCache();

        const resolvedJcmd = resolveJdkTool('jcmd');
        const resolvedJavac = resolveJdkTool('javac');
        // On any macOS machine with a real JDK (SDKMAN/Homebrew/Library), /usr/bin stub must NOT be picked
        if (fs.existsSync(path.join(os.homedir(), '.sdkman', 'candidates', 'java', 'current', 'bin', 'jcmd'))) {
          expect(resolvedJcmd).not.toBe('/usr/bin/jcmd');
          expect(resolvedJavac).not.toBe('/usr/bin/javac');
        }
        expect(resolveJdkTool('lsof')).toBe('/usr/sbin/lsof');
      } finally {
        process.env.PATH = origPath;
        if (origJavaHome === undefined) delete process.env.JAVA_HOME;
        else process.env.JAVA_HOME = origJavaHome;
        clearResolvedToolCache();
      }
    });
  }
});

describe('Window-isolated Actuator verification & live log tap parsing', () => {
  it('accepts the application loaded in this window while rejecting apps from other windows/IDEs', () => {
    const identity = {
      workspaceRoots: ['/repo/order-service'],
      appFqns: ['com.acme.order.OrderApplication'],
      appClassNames: ['OrderApplication'],
      appNames: ['order-service'],
      appPackages: ['com.acme.order'],
    };

    const sameWindow = verifyActuatorMatchesWorkspace(
      {
        online: true,
        env: {
          propertySources: [
            {
              name: 'systemProperties',
              properties: { 'user.dir': { value: '/repo/order-service' } },
            },
            {
              name: 'applicationConfig',
              properties: { 'spring.application.name': { value: 'order-service' } },
            },
          ],
        },
        beans: [{ name: 'orderApplication', type: 'com.acme.order.OrderApplication' }],
      },
      identity
    );
    expect(sameWindow.matches).toBe(true);

    const foreignLaunch = verifyActuatorMatchesWorkspace(
      {
        online: true,
        env: {
          propertySources: [
            {
              name: 'systemProperties',
              properties: { 'user.dir': { value: '/other-ide/unrelated-app' } },
            },
          ],
        },
      },
      identity
    );
    expect(foreignLaunch.matches).toBe(false);
  });

  it('parses both live Logback tap lines (without PID) and classic Spring Boot lines (with PID)', () => {
    const parser = new SpringLogStreamParser(['com.acme.']);
    const { added } = parser.parseLines([
      '2026-12-25T21:30:00.123+05:30  INFO --- [http-nio-8080-exec-1] com.acme.OrderService                    : Order #42 created',
      '2026-12-25T21:30:00.250Z ERROR --- [main] org.springframework.web.Dispatcher       : Failure',
      '2026-12-25T21:30:01.000Z  WARN 6718 --- [orders] [http-nio-8080-exec-2] com.acme.OrderController : Slow request',
    ]);
    expect(added).toHaveLength(3);
    expect(added[0]).toMatchObject({
      level: 'INFO',
      thread: 'http-nio-8080-exec-1',
      logger: 'com.acme.OrderService',
      loggerSimple: 'OrderService',
      message: 'Order #42 created',
      isAppLogger: true,
    });
    expect(added[1]).toMatchObject({
      level: 'ERROR',
      logger: 'org.springframework.web.Dispatcher',
      isAppLogger: false,
    });
    expect(added[2]).toMatchObject({
      level: 'WARN',
      thread: 'http-nio-8080-exec-2',
      logger: 'com.acme.OrderController',
      message: 'Slow request',
      isAppLogger: true,
    });
  });

  it('guards live Logback tap agent against stale detach races, unstarted appenders, non-additive loggers, and JDK 8-25 compile errors', () => {
    const tapSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/runtime/jvmLogTap.ts'), 'utf8');
    const rtSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/runtime/springRuntimeManager.ts'), 'utf8');
    expect(tapSrc).toContain('activeLogPath');
    expect(tapSrc).toContain('isStarted');
    expect(tapSrc).toContain('isAdditive');
    expect(tapSrc).toContain('findLoadedClasses');
    expect(tapSrc).not.toContain('true, StandardCharsets.UTF_8)');
    expect(rtSrc).toContain('await this.detachActiveLogTapAsync()');

    // If a real JDK javac is installed on this host, actually compile the embedded Java agent source
    const javacBin = resolveJdkTool('javac');
    if (javacBin && javacBin !== 'javac' && fs.existsSync(javacBin)) {
      const m = tapSrc.match(/const AGENT_JAVA_SOURCE = String\.raw`([\s\S]*?)`;/);
      expect(m).toBeTruthy();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-agent-test-'));
      try {
        const javaFile = path.join(tmpDir, 'SpringUltimateLogTapAgent.java');
        fs.writeFileSync(javaFile, m![1], 'utf8');
        const res = cp.spawnSync(javacBin, ['-d', tmpDir, javaFile], { encoding: 'utf8' });
        expect(res.status, res.stderr).toBe(0);
        expect(fs.existsSync(path.join(tmpDir, 'SpringUltimateLogTapAgent.class'))).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it('explains remote Actuator targets clearly when local jcmd cannot attach', async () => {
    const msg = await describeMissingLocalJvmError(
      {
        workspaceRoots: ['/repo/app'],
        actuatorUrl: 'https://staging.example.com/actuator',
        appFqns: [],
        appClassNames: [],
        appNames: [],
        appPackages: [],
      },
      'GC.class_histogram'
    );
    expect(msg).toContain('remote host');
    expect(msg).toContain('GC.class_histogram');
  });
});

describe('Workbench webview Live Logs & toolbar click contracts', () => {
  let compiledWebviewCode = '';

  beforeAll(async () => {
    const built = await esbuild.build({
      entryPoints: [path.resolve(process.cwd(), 'src/webview/workbenchClient.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'chrome114',
      plugins: [
        {
          name: 'stub-interview-ui',
          setup(build) {
            build.onResolve({ filter: /^virtual:local-interview-ui$/ }, (args) => ({
              path: args.path,
              namespace: 'stub',
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
              contents: 'export const HAS_LOCAL_INTERVIEW_UI = false; export function createInterviewController() { return null; }',
              loader: 'js',
            }));
          },
        },
      ],
    });
    compiledWebviewCode = built.outputFiles[0].text;
  });

  function bootWorkbench(initialSection: 'logs' | 'arch' = 'logs') {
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
      { section: initialSection, sub: initialSection === 'logs' ? 'stream' : 'graph' },
      { cspSource: 'https://test', styleUri: 'style.css', scriptUri: 'script.js' },
      false
    );

    const byId = new Map<string, MockNode>();
    const idRe = /<([a-z0-9-]+)[^>]*\bid="([^"]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = idRe.exec(html)) !== null) {
      byId.set(m[2], makeNode(m[1], m[2]));
    }
    const bootM = html.match(/<script id="wb-bootstrap"[^>]*>([\s\S]*?)<\/script>/i);
    if (bootM) {
      const bootEl = byId.get('wb-bootstrap') ?? makeNode('script', 'wb-bootstrap');
      bootEl.textContent = bootM[1];
      byId.set('wb-bootstrap', bootEl);
    }

    const postedMessages: unknown[] = [];
    const winListeners = new Map<string, Array<(ev: unknown) => void>>();
    const shellEl = makeNode('div');
    shellEl.className = 'wb-shell';

    const ctx: Record<string, unknown> = {
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL,
      Map,
      Set,
      RegExp,
      JSON,
      Math,
      Date,
      Number,
      String,
      Array,
      Object,
      Boolean,
      Error,
      Promise,
      CSS: { supports: () => true },
      Element: { prototype: { moveBefore() {} } },
      HTMLElement: { prototype: {} },
      HTMLButtonElement: { prototype: {} },
      IntersectionObserver: class {
        observe() {}
        disconnect() {}
      },
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      requestAnimationFrame: (cb: (t: number) => void) => {
        cb(0);
        return 1;
      },
      cancelAnimationFrame: () => {},
      getComputedStyle: () => ({ direction: 'ltr' }),
      acquireVsCodeApi: () => ({
        postMessage: (msg: unknown) => postedMessages.push(msg),
        getState: () => ({}),
        setState: () => {},
      }),
      document: {
        body: makeNode('body'),
        visibilityState: 'visible',
        getElementById: (id: string) => byId.get(id) ?? null,
        createElement: (tag: string) => makeNode(tag),
        createElementNS: (_ns: string, tag: string) => makeNode(tag),
        createTextNode: (txt: string) => {
          const n = makeNode('#text');
          n.textContent = txt;
          return n;
        },
        createDocumentFragment: () => makeNode('#frag'),
        querySelector: (sel: string) => (sel === '.wb-shell' ? shellEl : null),
        querySelectorAll: () => [],
        addEventListener: () => {},
      },
      window: {
        innerWidth: 1280,
        innerHeight: 900,
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          const list = winListeners.get(ev) ?? [];
          list.push(fn);
          winListeners.set(ev, list);
        },
        matchMedia: () => ({ matches: false }),
      },
    };
    ctx.globalThis = ctx;
    ctx.self = ctx;

    vm.runInNewContext(compiledWebviewCode, ctx);

    const dispatchHostMessage = (data: unknown) => {
      for (const fn of winListeners.get('message') ?? []) {
        fn({ data });
      }
    };

    return { byId, postedMessages, dispatchHostMessage };
  }

  it('wires every Live Logs attach, source, dock, and header action to valid protocol messages', () => {
    const { byId, postedMessages, dispatchHostMessage } = bootWorkbench('logs');
    expect(postedMessages).toEqual([{ type: 'ready' }]);
    postedMessages.length = 0;

    // 1. Static Logs toolbar & source menu buttons
    const buttonChecks: Array<[string, string]> = [
      ['log-btn-run-spring', 'startSpringAppLogs'],
      ['log-btn-attach', 'attachRunningApp'],
      ['log-btn-actuator-file', 'startActuatorLogfile'],
      ['log-btn-open-file', 'openLogFile'],
      ['log-btn-active-editor', 'loadActiveEditorLogs'],
      ['log-btn-clear', 'logClear'],
      ['btn-refresh', 'refresh'],
      ['btn-configure-features', 'configureFeatures'],
      ['btn-pop-out', 'popOut'],
    ];

    for (const [btnId, expectedType] of buttonChecks) {
      postedMessages.length = 0;
      const btn = byId.get(btnId);
      expect(btn, `Expected button #${btnId} to exist`).toBeTruthy();
      btn!.click();
      expect(postedMessages.length).toBeGreaterThan(0);
      const msg = postedMessages[0] as Record<string, unknown>;
      expect(msg.type).toBe(expectedType);
      expect(parseWebviewMessage(msg)).toBeTruthy();
    }

    // 2. Telemetry-only attached JVM renders Live Log Tap + Restart + File + Actuator buttons
    dispatchHostMessage({
      type: 'logSession',
      session: {
        attached: true,
        source: 'external',
        sourceLabel: 'Workspace JVM (PID 4242)',
        detail: 'Attached to PID 4242',
        status: 'running',
        pid: 4242,
        telemetryOnly: true,
        canDetach: true,
      },
    });

    const logList = byId.get('log-list')!;
    const cardButtons = logList.findButtons();
    expect(cardButtons.map((b) => b.textContent)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Enable Live Log Tap'),
        expect.stringContaining('Restart in Attached Terminal'),
        expect.stringContaining('Tail Log File'),
        expect.stringContaining('Try Actuator /logfile'),
      ])
    );

    postedMessages.length = 0;
    cardButtons.forEach((b) => b.click());
    const types = postedMessages.map((m) => (m as { type: string }).type);
    expect(types).toEqual(
      expect.arrayContaining([
        'enableLiveLogTap',
        'restartInAttachedTerminal',
        'openLogFile',
        'startActuatorLogfile',
      ])
    );
    for (const m of postedMessages) {
      expect(parseWebviewMessage(m)).toBeTruthy();
    }

    // 3. Copy AI button preserves its SVG icon after click
    const copyBtn = byId.get('btn-copy-ai')!;
    copyBtn.click();
    expect(copyBtn.children.some((c) => c.tagName === 'SVG')).toBe(true);
  });

  it('handles Capture Histogram loading, class table rendering, and error display in JVM Memory view', () => {
    const { byId, postedMessages, dispatchHostMessage } = bootWorkbench('arch');
    byId.get('tab-java')!.click();
    dispatchHostMessage({
      type: 'jvmSnapshot',
      snapshot: {
        online: true,
        source: 'jcmd',
        fetchedAt: '14:10:00',
        pid: '5150',
        jdkVersion: '25.0.5',
        gcAlgorithm: 'G1 GC',
        heapRegions: [],
        memoryPools: [],
        gcCollectors: [],
        flags: [],
        systemProperties: [],
        classLoaders: [],
        availableJvms: [{ pid: '5150', cmd: 'com.acme.DemoApplication', matchReason: 'workspace cwd' }],
      },
    });

    // Click "Heap Histogram" in top JVM actions -> switches to memory subview, posts captureHistogram, shows Capturing…
    const javaBody = byId.get('java-body')!;
    const histTrigger = javaBody.findButtons().find((b) => b.textContent.includes('Heap Histogram'));
    expect(histTrigger).toBeTruthy();
    postedMessages.length = 0;
    histTrigger!.click();
    expect(postedMessages.some((m) => (m as { type: string }).type === 'captureHistogram')).toBe(true);
    expect(javaBody.textContent).toContain('Capturing live heap class histogram');

    // Deliver histogram payload -> renders class rows & Open Raw Dump button
    dispatchHostMessage({
      type: 'classHistogram',
      report: {
        ok: true,
        capturedAt: '14:10:02',
        pid: '5150',
        totalMb: 128.5,
        dumpFilePath: '/tmp/heap-histogram-pid5150.txt',
        entries: [
          { rank: 1, instances: 42000, bytesMb: 32.4, className: '[B' },
          { rank: 2, instances: 18500, bytesMb: 1.45, className: 'com.acme.OrderService' },
        ],
      },
    });
    expect(javaBody.textContent).toContain('128.5 MB');
    expect(javaBody.textContent).toContain('com.acme.OrderService');

    const openDumpBtn = javaBody.findButtons().find((b) => b.textContent.includes('Open Raw Dump'));
    expect(openDumpBtn).toBeTruthy();
    postedMessages.length = 0;
    openDumpBtn!.click();
    expect(postedMessages[0]).toEqual({ type: 'openDumpFile', filePath: '/tmp/heap-histogram-pid5150.txt' });
    expect(parseWebviewMessage(postedMessages[0])).toBeTruthy();

    // Deliver error payload -> renders error message clearly instead of silent reset
    dispatchHostMessage({
      type: 'classHistogram',
      report: {
        ok: false,
        capturedAt: '14:10:05',
        entries: [],
        error: 'jcmd GC.class_histogram returned no classes for PID 5150',
      },
    });
    expect(javaBody.textContent).toContain('jcmd GC.class_histogram returned no classes for PID 5150');
  });
});

describe('GC.class_histogram parser across JDK 8-25', () => {
  it('parses JDK 11-25 module-annotated rows, sub-1MB sizes, and indented Total lines', () => {
    const sample = [
      '5150:',
      ' num     #instances         #bytes  class name (module)',
      '-------------------------------------------------------',
      '   1:         45123        8388608  [B (java.base@25.0.5.1)',
      '   2:          1200         524288  com.acme.OrderEntity',
      '   Total     46323        8912896',
    ].join('\n');
    const parsed = parseClassHistogramOutput(sample);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toEqual({ rank: 1, instances: 45123, bytesMb: 8, className: '[B' });
    expect(parsed.entries[1]).toEqual({ rank: 2, instances: 1200, bytesMb: 0.5, className: 'com.acme.OrderEntity' });
    expect(parsed.totalMb).toBe(8.5);
  });

  it('returns empty entries for jcmd error output so caller surfaces a failure', () => {
    const errOut = '5150:\njava.io.IOException: Unable to open socket file /tmp/.java_pid5150';
    const parsed = parseClassHistogramOutput(errOut);
    expect(parsed.entries).toHaveLength(0);
    expect(parsed.totalMb).toBeUndefined();
  });
});

describe('Bottom Panel WebviewView manifest & wiring', () => {
  it('contributes Spring Ultimate to the VS Code bottom panel alongside Terminal/Output and defaults workbenchOpenMode to panel', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      contributes: {
        viewsContainers: { panel?: Array<{ id: string; title: string; icon: string }> };
        views: Record<string, Array<{ id: string; name: string; type?: string }>>;
        configuration: { properties: Record<string, { default?: string; enum?: string[] }> };
      };
    };

    const panelContainers = pkg.contributes.viewsContainers.panel ?? [];
    expect(panelContainers).toContainEqual(
      expect.objectContaining({ id: 'spring-ultimate-panel', title: 'Spring Ultimate' })
    );

    const panelViews = pkg.contributes.views['spring-ultimate-panel'] ?? [];
    expect(panelViews).toContainEqual(
      expect.objectContaining({
        id: 'springUltimate.workbenchView',
        type: 'webview',
        name: 'Spring Ultimate',
      })
    );

    const openMode = pkg.contributes.configuration.properties['springUltimate.workbenchOpenMode'];
    expect(openMode.default).toBe('panel');
    expect(openMode.enum).toContain('panel');
    expect(openMode.enum).toContain('active');
  });

  it('registers WebviewViewProvider with retainContextWhenHidden, focuses bottom panel by default, and toggles maximized panel', () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/workbench/springWorkbenchPanel.ts'),
      'utf8'
    );
    const extSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/extension.ts'), 'utf8');

    expect(panelSrc).toContain("export const WORKBENCH_VIEW_ID = 'springUltimate.workbenchView'");
    expect(panelSrc).toContain('registerWebviewViewProvider(WORKBENCH_VIEW_ID');
    expect(panelSrc).toContain('retainContextWhenHidden: true');
    expect(panelSrc).toContain('`${WORKBENCH_VIEW_ID}.focus`');
    expect(panelSrc).toContain("workbench.action.toggleMaximizedPanel");
    expect(panelSrc).toContain("workbench.action.toggleMaximizeEditorGroup");
    expect(extSrc).toContain('SpringWorkbenchPanel.registerViewProvider(context, index)');
  });

  it('exposes every user-facing feature in Command Palette (Cmd+Shift+P) under the spcli prefix and registers every declared command', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      contributes: {
        commands: Array<{ command: string; title: string; category?: string }>;
        menus: { commandPalette?: Array<{ command: string; when?: string }> };
      };
    };

    const hiddenInPalette = new Set(
      (pkg.contributes.menus.commandPalette ?? [])
        .filter((m) => m.when === 'false')
        .map((m) => m.command)
    );

    const visibleCommands = pkg.contributes.commands.filter((c) => !hiddenInPalette.has(c.command));
    expect(visibleCommands.length).toBeGreaterThanOrEqual(60);

    // Every visible Command Palette entry must match "spcli" cleanly
    for (const cmd of visibleCommands) {
      const display = `${cmd.category ?? ''} ${cmd.title}`.toLowerCase();
      expect(display, `Command ${cmd.command} must match "spcli" in Command Palette`).toContain('spcli');
      expect(cmd.title).not.toMatch(/^Spring Ultimate:/i);
    }

    // Core features across every subsystem must be visible under spcli
    const visibleIds = new Set(visibleCommands.map((c) => c.command));
    for (const required of [
      'springUltimate.openWorkbench',
      'springUltimate.openJavaPanel',
      'springUltimate.openJcmdConsole',
      'springUltimate.openJvmMemory',
      'springUltimate.openJvmFlags',
      'springUltimate.captureClassHistogram',
      'springUltimate.openActuatorDashboard',
      'springUltimate.openRequestLifecycle',
      'springUltimate.popOutWorkbench',
      'springUltimate.enableLiveLogTap',
      'springUltimate.restartInAttachedTerminal',
      'springUltimate.openBeanGraph',
      'springUltimate.openLogExplorer',
      'springUltimate.openHttpRunner',
      'springUltimate.openBurstRunner',
      'springUltimate.openSseRunner',
      'springUltimate.openGraphQlRunner',
      'springUltimate.runTest',
      'springUltimate.showBeanConsumers',
      'springUltimate.showBeanDependencies',
      'springUltimate.showPropertyUsages',
      'springUltimate.openStackDetective',
      'springUltimate.openDependenciesExplorer',
      'springUltimate.openVisualizer',
      'springUltimate.openMagicVisualizer',
      'springUltimate.openConcurrencyVisualizer',
      'springUltimate.openMemoryVisualizer',
      'springUltimate.copyMcpConfig',
      'springUltimate.manageTooltips',
      'springUltimate.locks.toggleStatic',
      'springUltimate.locks.toggleRuntime',
      'springUltimate.cleanupStaleData',
    ]) {
      expect(visibleIds.has(required), `Missing required spcli command: ${required}`).toBe(true);
    }

    // Verify every contributed command ID in package.json is actually registered in src/
    const srcRoot = path.resolve(process.cwd(), 'src');
    const allSrc: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) allSrc.push(fs.readFileSync(full, 'utf8'));
      }
    };
    walk(srcRoot);
    const joinedSrc = allSrc.join('\n');
    for (const cmd of pkg.contributes.commands) {
      expect(
        joinedSrc.includes(`'${cmd.command}'`) || joinedSrc.includes(`"${cmd.command}"`),
        `Declared command ${cmd.command} is not registered in src/`
      ).toBe(true);
    }
  });
});

describe('CNCF / OCI container runtime detection & vendor-neutral terminology', () => {
  it('auto-detects Podman, nerdctl/containerd, Finch, Docker, and honors CONTAINER_RUNTIME override', () => {
    const podman = resolveOciComposeRuntime({
      env: {},
      hasBinary: (b) => b === 'podman',
    });
    expect(podman.id).toBe('podman');
    expect(buildOciComposeShellCommand(podman, 'compose.yml', ['up', '-d'])).toBe(
      'podman compose -f "compose.yml" up -d'
    );

    const nerdctl = resolveOciComposeRuntime({
      env: {},
      hasBinary: (b) => b === 'nerdctl',
    });
    expect(nerdctl.id).toBe('nerdctl');
    expect(buildOciComposeSpawnArgs(nerdctl, 'compose.yaml', ['logs', '-f', 'postgres'])).toEqual({
      bin: 'nerdctl',
      args: ['compose', '-f', 'compose.yaml', 'logs', '-f', 'postgres'],
    });

    const podmanStandalone = resolveOciComposeRuntime({
      env: {},
      hasBinary: (b) => b === 'podman-compose',
    });
    expect(buildOciComposeShellCommand(podmanStandalone, 'podman-compose.yml', ['down'])).toBe(
      'podman-compose -f "podman-compose.yml" down'
    );

    const forced = resolveOciComposeRuntime({
      env: { CONTAINER_RUNTIME: 'finch' },
      hasBinary: (b) => b === 'docker',
    });
    expect(forced.id).toBe('finch');
  });

  it('recognizes port-forwarding proxies across Podman, containerd, Finch, Lima, Colima, OrbStack, Rancher, and Docker', () => {
    for (const proc of [
      '/usr/bin/gvproxy --listen-qemu',
      '/usr/bin/rootlessport --net=pasta',
      '/usr/libexec/podman/conmon -c abc',
      '/opt/homebrew/bin/nerdctl compose up',
      '/Applications/Finch.app/finch',
      '/usr/local/bin/lima-guestagent',
      '/Applications/OrbStack.app/Contents/MacOS/orbstack-helper',
      'com.docker.backend',
    ]) {
      expect(OCI_CONTAINER_PROXY_PATTERN.test(proc), `Should match OCI proxy: ${proc}`).toBe(true);
    }
    expect(OCI_CONTAINER_PROXY_PATTERN.test('/usr/bin/java -jar order-service.jar')).toBe(false);
  });

  it('uses CNCF/OCI terminology instead of Docker branding in manifest views and commands', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as {
      contributes: {
        views: Record<string, Array<{ id: string; name: string }>>;
        commands: Array<{ command: string; title: string }>;
      };
    };
    const servicesView = pkg.contributes.views['spring-ultimate'].find((v) => v.id === 'springUltimate.services');
    expect(servicesView?.name).toBe('Services & OCI Containers');

    for (const cmd of pkg.contributes.commands) {
      expect(cmd.title).not.toMatch(/\bDocker\b/i);
    }
  });
});

describe('Stale data janitor (disk & cache retention)', () => {
  it('sweeps expired artifacts, dumps, orphaned run/jfr/logtap files, and obsolete agent hashes while preserving active files', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'su-janitor-test-'));
    try {
      const now = Date.now();
      const setAge = (filePath: string, ageMs: number) => {
        const t = new Date(now - ageMs);
        fs.utimesSync(filePath, t, t);
      };
      const writeAged = (relPath: string, content: string, ageMs: number) => {
        const full = path.join(tmpRoot, relPath);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content, 'utf8');
        setAge(full, ageMs);
        return full;
      };

      const oldArtifact = writeAged('spring-ultimate-tmp/old-jcmd.txt', 'old-data', 36 * 60 * 60 * 1000);
      const freshArtifact = writeAged('spring-ultimate-tmp/fresh-jcmd.txt', 'fresh', 60 * 1000);
      const oldDump = writeAged('spring-ultimate-dumps/old-dump.txt', 'dump', 30 * 60 * 60 * 1000);
      const oldTap = writeAged('spring-ultimate-logtaps/spring-ultimate-logtap-pid1-1.log', 'tap', 20 * 60 * 60 * 1000);
      const activeTap = writeAged('spring-ultimate-logtaps/spring-ultimate-logtap-pid2-2.log', 'active', 20 * 60 * 60 * 1000);
      const oldSession = writeAged('spring-ultimate-sessions/dead-ws.log', 'session', 10 * 24 * 60 * 60 * 1000);
      const activeSession = writeAged('spring-ultimate-sessions/live-ws.log', 'live', 10 * 24 * 60 * 60 * 1000);
      const oldRun = writeAged('spring-ultimate-run-123-1.log', 'run', 20 * 60 * 60 * 1000);
      const oldJfr = writeAged('spring-ultimate-pin-123-1.jfr', 'jfr', 20 * 60 * 60 * 1000);
      const unrelated = writeAged('other-tool-important.log', 'keep-me', 90 * 24 * 60 * 60 * 1000);

      const obsoleteAgentJar = writeAged('spring-ultimate-agent/oldhash111111/agent.jar', 'old-jar', 1000);
      const activeAgentJar = writeAged('spring-ultimate-agent/curhash222222/agent.jar', 'cur-jar', 1000);

      const stats = await sweepStaleTempData({
        tmpRoot,
        nowMs: now,
        activeAgentHash: 'curhash222222',
        preservePaths: [activeTap, activeSession],
      });

      expect(stats.filesRemoved).toBe(6);
      expect(stats.dirsRemoved).toBe(1);
      expect(stats.bytesFreed).toBeGreaterThan(0);
      expect(formatBytesCompact(stats.bytesFreed)).toMatch(/\d/);

      expect(fs.existsSync(oldArtifact)).toBe(false);
      expect(fs.existsSync(oldDump)).toBe(false);
      expect(fs.existsSync(oldTap)).toBe(false);
      expect(fs.existsSync(oldSession)).toBe(false);
      expect(fs.existsSync(oldRun)).toBe(false);
      expect(fs.existsSync(oldJfr)).toBe(false);
      expect(fs.existsSync(obsoleteAgentJar)).toBe(false);

      // Fresh, preserved, active-hash, and unrelated files MUST remain intact
      expect(fs.existsSync(freshArtifact)).toBe(true);
      expect(fs.existsSync(activeTap)).toBe(true);
      expect(fs.existsSync(activeSession)).toBe(true);
      expect(fs.existsSync(activeAgentJar)).toBe(true);
      expect(fs.existsSync(unrelated)).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
