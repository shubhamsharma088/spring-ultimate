import { describe, expect, it } from 'vitest';
import {
  classifyMemoryPoolArea,
  decodeJvmClassName,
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

  it('parses VM.flags and extracts GC algorithm, heap sizes, and thread stack size', () => {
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
  });

  it('parses VM.system_properties and redacts secrets', () => {
    const props = parseSystemPropertiesOutput(
      '12345:\njava.version=21.0.5\ndb.password=super-secret-123\napi_token=abc999\nos.arch=aarch64'
    );
    expect(props.find((p) => p.key === 'java.version')?.value).toBe('21.0.5');
    expect(props.find((p) => p.key === 'db.password')).toMatchObject({
      redacted: true,
      value: '•••••••• (redacted)',
    });
    expect(props.find((p) => p.key === 'api_token')?.redacted).toBe(true);
  });

  it('parses GC.heap_info, Compiler.codecache, VM.classloader_stats, and VM.native_memory', () => {
    const regions = parseHeapInfoOutput(
      '12345:\n garbage-first heap   total 262144K, used 98432K [0x0000]\n  Metaspace       used 64120K, committed 65024K, reserved 1114112K'
    );
    expect(regions).toHaveLength(2);
    expect(regions[0]).toMatchObject({ name: 'garbage-first heap', committedKb: 262144, usedKb: 98432 });
    expect(regions[1]).toMatchObject({ name: 'Metaspace', usedKb: 64120, committedKb: 65024 });

    const cc = parseCodeCacheOutput(
      "CodeHeap 'non-nmethods': size=5824Kb used=2100Kb max_used=2200Kb free=3724Kb\nCodeHeap 'non-profiled nmethods': size=120032Kb used=6421Kb max_used=6421Kb free=113610Kb"
    );
    expect(cc).toHaveLength(2);
    expect(cc[0].name).toBe('non-nmethods');

    const cls = parseClassLoaderStatsOutput(
      'ClassLoader         Parent              CLD*               Classes   ChunkSz   BlockSz  Type\n' +
        '0x0000000100000000  0x0000000000000000  0x00007f0000000001   12500  81920000  73400320  jdk.internal.loader.ClassLoaders$AppClassLoader\n' +
        'Total = 4  15200  90000000  80000000'
    );
    expect(cls.totalClasses).toBe(15200);
    expect(cls.loaders).toHaveLength(1);
    expect(cls.loaders[0].classes).toBe(12500);

    const nmtOff = parseNativeMemoryOutput('12345:\nNative memory tracking is not enabled');
    expect(nmtOff.enabled).toBe(false);

    const nmtOn = parseNativeMemoryOutput(
      'Total: reserved=2097152KB, committed=524288KB\n-                 Java Heap (reserved=1048576KB, committed=262144KB)\n-                     Class (reserved=1048576KB, committed=65536KB)'
    );
    expect(nmtOn.enabled).toBe(true);
    expect(nmtOn.totalCommittedKb).toBe(524288);
    expect(nmtOn.categories).toHaveLength(2);
  });
});
