import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.hoisted(() => vi.fn());
const discoverJvmsMock = vi.hoisted(() => vi.fn());
const verifyPortMock = vi.hoisted(() =>
  vi.fn(async (): Promise<{
    isLocalhost: boolean;
    port?: number;
    listeningPid?: string;
    ownedByWorkspace: boolean;
    reason: string;
  }> => ({
    isLocalhost: true,
    port: 8080,
    ownedByWorkspace: true,
    reason: 'Owned by workspace',
  }))
);
const fetchMemoryPulseMock = vi.hoisted(() => vi.fn());
const fetchMetricDetailMock = vi.hoisted(() => vi.fn());

vi.mock('../src/utils/exec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/exec')>();
  return {
    ...actual,
    execFileAsync: execFileMock,
  };
});

vi.mock('../src/runtime/workspaceJvmMatcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime/workspaceJvmMatcher')>();
  return {
    ...actual,
    discoverWorkspaceSpringJvms: discoverJvmsMock,
    verifyLocalPortOwnership: verifyPortMock,
  };
});

vi.mock('../src/actuator/memoryInspector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/actuator/memoryInspector')>();
  return {
    ...actual,
    fetchLiveMemoryPulse: fetchMemoryPulseMock,
  };
});

vi.mock('../src/actuator/actuatorClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/actuator/actuatorClient')>();
  return {
    ...actual,
    fetchMetricDetail: fetchMetricDetailMock,
  };
});

import {
  classifyMemoryPoolArea,
  decodeJvmClassName,
  fetchLiveJvmSnapshot,
  parseClassLoaderStatsOutput,
  parseCodeCacheOutput,
  parseHeapInfoOutput,
  parseNativeMemoryOutput,
  parseSystemPropertiesOutput,
  parseVmCommandLineOutput,
  parseVmFlagsOutput,
  parseVmUptimeOutput,
  parseVmVersionOutput,
} from '../src/actuator/jvmInspector';
import { clearResolvedToolCache, resolveJdkTool } from '../src/utils/exec';
import type { WorkspaceJvmIdentity } from '../src/runtime/workspaceJvmMatcher';

const DUMMY_IDENTITY: WorkspaceJvmIdentity = {
  workspaceRoots: ['/tmp/demo-app'],
  appFqns: ['com.example.DemoApplication'],
  appClassNames: ['DemoApplication'],
  appNames: ['demo-app'],
  appPackages: ['com.example'],
};

afterEach(() => {
  vi.clearAllMocks();
  verifyPortMock.mockResolvedValue({
    isLocalhost: true,
    port: 8080,
    ownedByWorkspace: true,
    reason: 'Owned by workspace',
  });
  vi.unstubAllGlobals();
  clearResolvedToolCache();
});

describe('jvmInspector parsers', () => {
  it('decodes JVM array and object descriptors', () => {
    expect(decodeJvmClassName('[B')).toBe('byte[]');
    expect(decodeJvmClassName('[C')).toBe('char[]');
    expect(decodeJvmClassName('[Ljava.lang.String;')).toBe('java.lang.String[]');
    expect(decodeJvmClassName('[[I')).toBe('int[][]');
    expect(decodeJvmClassName('java.util.HashMap')).toBe('java.util.HashMap');
  });

  it('parses VM.version, VM.uptime, and VM.command_line', () => {
    const ver = parseVmVersionOutput(
      '12345:\nOpenJDK 64-Bit Server VM version 21.0.5+11-LTS\nJDK 21.0.5'
    );
    expect(ver.jdkVersion).toBe('21.0.5+11-LTS');
    expect(ver.vmName).toContain('OpenJDK');

    expect(parseVmUptimeOutput('12345:\n342.819 s')).toBe(343);

    const cmd = parseVmCommandLineOutput(
      '12345:\nVM Arguments:\njvm_args: -Xmx512m -XX:+UseG1GC\njava_command: com.example.ShopApplication\njava_class_path (initial): /a.jar:/b.jar:/c.jar'
    );
    expect(cmd.jvmArgs).toEqual(['-Xmx512m', '-XX:+UseG1GC']);
    expect(cmd.javaCommand).toBe('com.example.ShopApplication');
    expect(cmd.classPathCount).toBe(3);
  });

  it('parses VM.flags and tabular VM.flags -all with CLI fallbacks', () => {
    const parsed = parseVmFlagsOutput(
      '12345:\n-XX:CICompilerCount=4 -XX:InitialHeapSize=268435456 -XX:MaxHeapSize=1073741824 -XX:ThreadStackSize=512 -XX:+UseG1GC -XX:+UseCompressedOops'
    );
    expect(parsed.gcAlgorithm).toBe('G1GC');
    expect(parsed.initialHeapFlagMb).toBe(256);
    expect(parsed.maxHeapFlagMb).toBe(1024);
    expect(parsed.threadStackSizeKb).toBe(512);
    expect(parsed.flags).toHaveLength(6);

    expect(classifyMemoryPoolArea('G1 Eden Space')).toBe('heap');
    expect(classifyMemoryPoolArea('G1 Old Gen')).toBe('heap');
    expect(classifyMemoryPoolArea('Metaspace')).toBe('nonheap');
    expect(classifyMemoryPoolArea('Compressed Class Space')).toBe('nonheap');
    expect(classifyMemoryPoolArea("CodeHeap 'non-profiled nmethods'")).toBe('nonheap');

    const tabular = parseVmFlagsOutput(
      '12345:\n[Global flags]\n' +
        '     bool UseZGC                                   = true                                   {product} {command line}\n' +
        '   size_t MaxHeapSize                              = 2147483648                             {product} {ergonomic}\n' +
        '     bool DefaultOnlyFlag                          = false                                  {product} {default}',
      ['-Xms256m', '-Xss512k']
    );
    expect(tabular.gcAlgorithm).toBe('ZGC');
    expect(tabular.maxHeapFlagMb).toBe(2048);
    expect(tabular.initialHeapFlagMb).toBe(256);
    expect(tabular.threadStackSizeKb).toBe(512);
    expect(tabular.flags.some((f) => f.name === 'UseZGC')).toBe(true);
    expect(tabular.flags.some((f) => f.name === 'DefaultOnlyFlag')).toBe(false);
  });

  it('parses VM.system_properties, unescapes colons/backslashes, and redacts secrets', () => {
    const props = parseSystemPropertiesOutput(
      '12345:\njava.version=25.0.5\njava.home=C\\:\\\\Program Files\\\\Java\ndb.password=super-secret-123\napi_token=abc999\nos.arch=aarch64'
    );
    expect(props.find((p) => p.key === 'java.version')?.value).toBe('25.0.5');
    expect(props.find((p) => p.key === 'java.home')?.value).toBe('C:\\Program Files\\Java');
    expect(props.find((p) => p.key === 'db.password')).toMatchObject({
      redacted: true,
      value: '•••••••• (redacted)',
    });
    expect(props.find((p) => p.key === 'api_token')?.redacted).toBe(true);
  });

  it('parses JDK 17 and JDK 21-25 GC.heap_info, CodeCache, ClassLoaders, and NMT (KB/MB)', () => {
    const regions = parseHeapInfoOutput(
      '12345:\n garbage-first heap   total 262144K, used 98432K [0x0000]\n  Metaspace       used 64120K, committed 65024K, reserved 1114112K'
    );
    expect(regions).toHaveLength(2);
    expect(regions[0]).toMatchObject({ name: 'garbage-first heap', committedKb: 262144, usedKb: 98432 });
    expect(regions[1]).toMatchObject({ name: 'Metaspace', usedKb: 64120, committedKb: 65024 });

    const jdk21Regions = parseHeapInfoOutput(
      '12345:\n garbage-first heap   total reserved 4194304K, committed 262144K, used 98432K [0x0000000700000000, 0x0000000800000000)'
    );
    expect(jdk21Regions).toHaveLength(1);
    expect(jdk21Regions[0]).toMatchObject({
      name: 'garbage-first heap',
      maxKb: 4194304,
      committedKb: 262144,
      usedKb: 98432,
    });

    const cc = parseCodeCacheOutput(
      "CodeHeap 'non-nmethods': size=5824Kb used=2100Kb max_used=2200Kb free=3724Kb\nCodeHeap 'non-profiled nmethods': size=120032Kb used=6421Kb max_used=6421Kb free=113610Kb"
    );
    expect(cc).toHaveLength(2);
    expect(cc[0].name).toBe('non-nmethods');

    const nonSegCc = parseCodeCacheOutput(
      'CodeCache: size=49152Kb used=8192Kb max_used=9000Kb free=40960Kb'
    );
    expect(nonSegCc).toHaveLength(1);
    expect(nonSegCc[0].name).toBe('CodeCache');

    const cls = parseClassLoaderStatsOutput(
      'ClassLoader         Parent              CLD*               Classes   ChunkSz   BlockSz  Type\n' +
        '0x0000000000000000  <none>              0x00007f0000000000   4100  20480000  18432000  <bootstrap>\n' +
        '                    + hidden classes                          120    512000    400000\n' +
        '0x0000000100000000  0x0000000000000000  0x00007f0000000001   12500  81920000  73400320  jdk.internal.loader.ClassLoaders$AppClassLoader\n' +
        'Total = 4  16600  102400000  91832000'
    );
    expect(cls.totalClasses).toBe(16600);
    expect(cls.loaders).toHaveLength(2);
    expect(cls.loaders[0].classes).toBe(12500);
    expect(cls.loaders[1].classLoader).toBe('<bootstrap>');

    const nmtOff = parseNativeMemoryOutput('12345:\nNative memory tracking is not enabled');
    expect(nmtOff.enabled).toBe(false);

    const nmtOn = parseNativeMemoryOutput(
      'Total: reserved=2048MB, committed=512MB\n-                 Java Heap (reserved=1024MB, committed=256MB)\n-                     Class (reserved=1048576KB, committed=65536KB)'
    );
    expect(nmtOn.enabled).toBe(true);
    expect(nmtOn.totalCommittedKb).toBe(512 * 1024);
    expect(nmtOn.categories).toHaveLength(2);
  });
});

describe('fetchLiveJvmSnapshot orchestration & resolveJdkTool', () => {
  it('batches jcmd calls (<= 3 concurrent) and retries VM.flags with VM.flags -all + ps args on failure', async () => {
    discoverJvmsMock.mockResolvedValue([
      { pid: '4242', cmd: 'com.example.DemoApplication', matchReason: 'cwd', score: 100 },
    ]);
    fetchMemoryPulseMock.mockResolvedValue(undefined);
    fetchMetricDetailMock.mockResolvedValue(undefined);

    let inFlight = 0;
    let maxInFlight = 0;
    const seenSubcommands: string[] = [];

    execFileMock.mockImplementation(async (cmd: string, args: string[]) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;

      if (cmd === 'ps') {
        return 'java -Xms128m -Xmx512m -XX:+UseG1GC com.example.DemoApplication';
      }
      const sub = args.slice(1).join(' ');
      seenSubcommands.push(sub);
      if (sub === 'VM.version') return '4242:\nOpenJDK 64-Bit Server VM version 25.0.5+2-LTS';
      if (sub === 'VM.uptime') return '4242:\n120.4 s';
      if (sub === 'VM.command_line') return '4242:\nVM Arguments:\njava_command: com.example.DemoApplication';
      if (sub === 'VM.flags') throw new Error('Simulated attach timeout on VM.flags');
      if (sub === 'VM.flags -all') {
        return (
          '4242:\n[Global flags]\n' +
          '     bool UseG1GC                                  = true                                   {product} {ergonomic}\n' +
          '   size_t MaxHeapSize                              = 536870912                              {product} {command line}\n' +
          '     bool UnusedDefault                            = false                                  {product} {default}'
        );
      }
      if (sub === 'VM.system_properties') return '4242:\njava.version=25.0.5\njava.vm.vendor=Eclipse Adoptium';
      if (sub === 'GC.heap_info') {
        return '4242:\n garbage-first heap   total reserved 524288K, committed 131072K, used 65536K [0x0]';
      }
      if (sub === 'Compiler.codecache') {
        return "4242:\nCodeHeap 'non-nmethods': size=5824Kb used=2100Kb max_used=2200Kb free=3724Kb";
      }
      if (sub === 'VM.classloader_stats') {
        return (
          'ClassLoader Parent CLD* Classes ChunkSz BlockSz Type\n' +
          '0x0000000000000000 <none> 0x0000000000000001 3500 10240000 9000000 <bootstrap>\n' +
          'Total = 1 3500 10240000 9000000'
        );
      }
      if (sub === 'VM.native_memory summary') return '4242:\nNative memory tracking is not enabled';
      return '';
    });

    const snap = await fetchLiveJvmSnapshot('http://localhost:8080/actuator', undefined, DUMMY_IDENTITY);

    expect(snap.online).toBe(true);
    expect(snap.source).toBe('jcmd');
    expect(maxInFlight).toBeLessThanOrEqual(3);
    expect(seenSubcommands).toContain('VM.flags');
    expect(seenSubcommands).toContain('VM.flags -all');
    expect(snap.flags.length).toBeGreaterThanOrEqual(3);
    expect(snap.flags.some((f) => f.name === 'UseG1GC')).toBe(true);
    expect(snap.flags.some((f) => f.name === 'MaxHeapSize')).toBe(true);
    expect(snap.flags.some((f) => f.name === 'Xms')).toBe(true);
    expect(snap.gcAlgorithm).toBe('G1GC');
    expect(snap.maxHeapFlagMb).toBe(512);
    expect(snap.heapRegions).toHaveLength(1);
    expect(snap.codeCache).toHaveLength(1);
    expect(snap.classLoaders).toHaveLength(1);
    expect(snap.jdkVersion).toBe('25.0.5');
  });

  it('populates System Properties and JDK metadata from Actuator /env when local jcmd PID is unavailable', async () => {
    discoverJvmsMock.mockResolvedValue([]);
    fetchMemoryPulseMock.mockResolvedValue({
      online: true,
      heapUsedMb: 120,
      heapMaxMb: 512,
      heapCommittedMb: 256,
      heapPct: 23,
      nonHeapUsedMb: 68,
      uptimeSec: 400,
    });
    fetchMetricDetailMock.mockResolvedValue(undefined);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          propertySources: [
            {
              name: 'systemProperties',
              properties: {
                'java.version': { value: '21.0.6' },
                'java.vm.name': { value: 'OpenJDK 64-Bit Server VM' },
                'java.vm.vendor': { value: 'Eclipse Adoptium' },
                'spring.datasource.password': { value: 'top-secret' },
              },
            },
          ],
        }),
      })
    );

    const snap = await fetchLiveJvmSnapshot('http://localhost:8080/actuator', undefined, DUMMY_IDENTITY);

    expect(snap.online).toBe(true);
    expect(snap.source).toBe('actuator');
    expect(snap.flags).toEqual([]);
    expect(snap.jdkVersion).toBe('21.0.6');
    expect(snap.vmName).toBe('OpenJDK 64-Bit Server VM');
    expect(snap.vmVendor).toBe('Eclipse Adoptium');
    expect(snap.systemProperties).toHaveLength(4);
    expect(snap.systemProperties.find((p) => p.key === 'spring.datasource.password')?.redacted).toBe(true);
  });

  it('resolves jcmd via JAVA_HOME even when GUI PATH omits JDK bin directories', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-jdk-'));
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const binName = process.platform === 'win32' ? 'jcmd.exe' : 'jcmd';
    const fakeJcmd = path.join(binDir, binName);
    fs.writeFileSync(fakeJcmd, '');

    const origPath = process.env.PATH;
    const origJavaHome = process.env.JAVA_HOME;
    try {
      process.env.PATH = '/nonexistent-dir';
      process.env.JAVA_HOME = tmpDir;
      clearResolvedToolCache();
      expect(resolveJdkTool('jcmd')).toBe(fakeJcmd);
    } finally {
      process.env.PATH = origPath;
      if (origJavaHome === undefined) delete process.env.JAVA_HOME;
      else process.env.JAVA_HOME = origJavaHome;
      clearResolvedToolCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('refuses Actuator metrics from a foreign IDE app on localhost:8080 when port is owned by another workspace', async () => {
    discoverJvmsMock.mockResolvedValue([]);
    verifyPortMock.mockResolvedValue({
      isLocalhost: true,
      port: 8080,
      listeningPid: '9999',
      ownedByWorkspace: false,
      reason: 'Port 8080 is used by another JVM (PID 9999 in /Users/dev/other-ide-app) outside this window',
    });

    const snap = await fetchLiveJvmSnapshot('http://localhost:8080/actuator', undefined, DUMMY_IDENTITY);

    expect(snap.online).toBe(false);
    expect(snap.source).toBe('offline');
    expect(snap.error).toContain('other-ide-app');
    expect(fetchMemoryPulseMock).not.toHaveBeenCalled();
    expect(fetchMetricDetailMock).not.toHaveBeenCalled();
  });

  it('rejects foreign Actuator via /actuator/env identity check when port check cannot inspect PID', async () => {
    discoverJvmsMock.mockResolvedValue([]);
    verifyPortMock.mockResolvedValue({
      isLocalhost: true,
      port: 8080,
      ownedByWorkspace: true,
      reason: 'No local listener PID resolved via lsof',
    });
    fetchMemoryPulseMock.mockResolvedValue({
      online: true,
      heapUsedMb: 200,
      heapMaxMb: 1024,
      heapCommittedMb: 512,
      heapPct: 20,
      nonHeapUsedMb: 90,
    });
    fetchMetricDetailMock.mockResolvedValue(undefined);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          propertySources: [
            {
              name: 'systemProperties',
              properties: {
                'user.dir': { value: '/Users/dev/completely-different-intellij-project' },
                'java.version': { value: '21.0.6' },
              },
            },
          ],
        }),
      })
    );

    const snap = await fetchLiveJvmSnapshot('http://localhost:8080/actuator', undefined, DUMMY_IDENTITY);

    expect(snap.online).toBe(false);
    expect(snap.source).toBe('offline');
    expect(snap.error).toContain("outside this window's loaded project");
  });

  it('never mixes Actuator metrics from a different PID into a workspace JVM jcmd snapshot', async () => {
    discoverJvmsMock.mockResolvedValue([
      { pid: '4242', cmd: 'com.example.DemoApplication', matchReason: 'workspace cwd', score: 100 },
    ]);
    verifyPortMock.mockResolvedValue({
      isLocalhost: true,
      port: 8080,
      listeningPid: '7777', // Different PID listening on 8080!
      ownedByWorkspace: true,
      reason: 'Port 8080 owned by PID 7777',
    });
    execFileMock.mockImplementation(async (_cmd: string, args: string[]) => {
      const sub = args.slice(1).join(' ');
      if (sub === 'VM.version') return '4242:\nOpenJDK 64-Bit Server VM version 21.0.6';
      if (sub === 'VM.flags') return '4242:\n-XX:+UseG1GC -XX:MaxHeapSize=536870912';
      return '';
    });

    const snap = await fetchLiveJvmSnapshot('http://localhost:8080/actuator', undefined, DUMMY_IDENTITY);

    expect(snap.online).toBe(true);
    expect(snap.source).toBe('jcmd');
    expect(snap.pid).toBe('4242');
    expect(snap.memoryPulse).toBeUndefined();
    expect(fetchMemoryPulseMock).not.toHaveBeenCalled();
  });

  it('pulse mode reuses immutable per-PID metadata and skips redundant static jcmd queries', async () => {
    discoverJvmsMock.mockResolvedValue([
      { pid: '4242', cmd: 'com.example.DemoApplication', matchReason: 'workspace cwd', score: 100 },
    ]);
    verifyPortMock.mockResolvedValue({
      isLocalhost: true,
      port: 8080,
      listeningPid: '4242',
      ownedByWorkspace: true,
      reason: 'Port 8080 owned by workspace PID 4242',
    });
    fetchMemoryPulseMock
      .mockResolvedValueOnce({
        online: true,
        fetchedAt: '12:00:00',
        heapUsedMb: 180,
        heapMaxMb: 1024,
        heapCommittedMb: 320,
        heapPct: 18,
        nonHeapUsedMb: 70,
        gcPauseCount: 4,
        gcPauseMaxMs: 12,
        processCpuPct: 8.5,
        uptimeSec: 100,
      })
      .mockResolvedValueOnce({
        online: true,
        fetchedAt: '12:00:03',
        heapUsedMb: 215,
        heapMaxMb: 1024,
        heapCommittedMb: 320,
        heapPct: 21,
        nonHeapUsedMb: 71,
        gcPauseCount: 5,
        gcPauseMaxMs: 14,
        processCpuPct: 14.2,
        uptimeSec: 103,
      });
    fetchMetricDetailMock.mockResolvedValue(undefined);

    const invokedSubcommands: string[] = [];
    execFileMock.mockImplementation(async (_cmd: string, args: string[]) => {
      const sub = args.slice(1).join(' ');
      invokedSubcommands.push(sub);
      if (sub === 'VM.version') return '4242:\nOpenJDK 64-Bit Server VM version 25.0.5+2-LTS';
      if (sub === 'VM.uptime') return '4242:\n100.0 s';
      if (sub === 'VM.command_line') return '4242:\njava_command: com.example.DemoApplication';
      if (sub === 'VM.flags') return '4242:\n-XX:+UseG1GC -XX:MaxHeapSize=1073741824';
      if (sub === 'VM.system_properties') return '4242:\njava.version=25.0.5\njava.vm.vendor=Eclipse Adoptium';
      if (sub === 'GC.heap_info') return '4242:\n garbage-first heap total 327680K, used 184320K';
      return '';
    });

    const fullSnap = await fetchLiveJvmSnapshot('http://localhost:8080/actuator', undefined, DUMMY_IDENTITY);
    expect(fullSnap.online).toBe(true);
    expect(fullSnap.gcAlgorithm).toBe('G1GC');
    expect(fullSnap.flags.length).toBeGreaterThan(0);

    invokedSubcommands.length = 0;

    // Pulse tick on Overview with Actuator online: should NOT re-run any static jcmd queries
    const pulseSnap = await fetchLiveJvmSnapshot(
      'http://localhost:8080/actuator',
      undefined,
      DUMMY_IDENTITY,
      '4242',
      { mode: 'pulse', previousSnapshot: fullSnap, includeHeapRegions: false, includeRuntimeStats: false }
    );

    expect(pulseSnap.online).toBe(true);
    expect(pulseSnap.pid).toBe('4242');
    expect(pulseSnap.jdkVersion).toBe('25.0.5');
    expect(pulseSnap.gcAlgorithm).toBe('G1GC');
    expect(pulseSnap.flags).toEqual(fullSnap.flags);
    expect(pulseSnap.memoryPulse?.heapUsedMb).toBe(215);
    expect(pulseSnap.memoryPulse?.gcPauseCount).toBe(5);
    expect(pulseSnap.uptimeSec).toBe(103);
    expect(invokedSubcommands).toEqual([]);
  });
});
