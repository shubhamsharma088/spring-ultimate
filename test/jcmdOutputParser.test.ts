import { describe, expect, it } from 'vitest';
import {
  parseCompilerQueue,
  parseJcmdCommandOutput,
  parseMetaspaceSections,
  parseVmInfoSections,
} from '../src/actuator/jcmdOutputParser';
import {
  decodeJvmClassName,
  parseClassLoaderStatsOutput,
  parseCodeCacheOutput,
  parseHeapInfoOutput,
  parseNativeMemoryOutput,
  parseVmFlagsOutput,
} from '../src/actuator/jvmInspector';

const baseParsers = {
  parseHeapInfoOutput,
  parseClassLoaderStatsOutput,
  parseCodeCacheOutput,
  parseNativeMemoryOutput,
  parseVmFlagsOutput,
  decodeJvmClassName,
};

describe('jcmd structured output parser', () => {
  it('parses VM.info into collapsible HotSpot sections with CPU/RAM/Container highlights', () => {
    const sample = [
      '4242:',
      '#',
      '# JRE version: OpenJDK Runtime Environment (21.0.2)',
      '---------------  S U M M A R Y ------------',
      'Command Line: -Xmx1g com.acme.DemoApplication',
      'Host: MacBookPro, arm64',
      '---------------  P R O C E S S  ---------------',
      'Threads class SMR info: _java_thread_list=0x123',
      '---------------  S Y S T E M  ---------------',
      'OS: macOS 15.1',
      'CPU: total 12 (initial active 12)',
      'Memory: 16k page, physical 36G(12G free)',
      'container (cgroup) information:',
      '  memory_limit_in_bytes: 2147483648',
    ].join('\n');

    const res = parseVmInfoSections(sample);
    expect(res).toBeDefined();
    expect(res!.kind).toBe('sections');
    expect(res!.sections.map((s) => s.title)).toContain('Summary');
    expect(res!.sections.map((s) => s.title)).toContain('Process');
    expect(res!.sections.map((s) => s.title)).toContain('System');
    expect(res!.summary.some((p) => p.label === 'CPUs' && p.value === '12')).toBe(true);
    expect(res!.summary.some((p) => p.label === 'Physical RAM' && p.value === '36G')).toBe(true);
    expect(res!.summary.some((p) => p.label === 'Container Limit')).toBe(true);
  });

  it('parses VM.metaspace for both JDK 17+ Elastic Metaspace and JDK 8-11 Classic Metaspace', () => {
    const jdk21 = [
      '4242:',
      'Usage:',
      '  Non-Class:     48.20 MB capacity,    46.10 MB ( 96%) used,     1.80 MB (  4%) free+waste',
      '      Class:      6.50 MB capacity,     5.20 MB ( 80%) used,     1.10 MB ( 17%) free+waste',
      '       Both:     54.70 MB capacity,    51.30 MB ( 94%) used,     2.90 MB (  5%) free+waste',
      'Virtual space:',
      '  Non-class space:       64.00 MB reserved,      48.50 MB ( 76%) committed',
      'Chunk freelists:',
      '   Non-Class:  1.20 MB',
    ].join('\n');

    const r21 = parseMetaspaceSections(jdk21);
    expect(r21).toBeDefined();
    expect(r21!.summary.some((s) => s.label === 'Both' && s.value.includes('51.30 MB'))).toBe(true);
    expect(r21!.sections.length).toBeGreaterThanOrEqual(2);

    const jdk11 = [
      '4242:',
      'Total Usage - 120 loaders, 8200 classes: capacity: 52.00 MB, committed: 50.50 MB, used: 48.10 MB',
      'Virtual space:',
      '  Non-class space: 64.00 MB reserved, 44.00 MB committed',
    ].join('\n');
    const r11 = parseMetaspaceSections(jdk11);
    expect(r11).toBeDefined();
    expect(r11!.summary.some((s) => s.label === 'Metaspace' && s.value.includes('48.10 MB'))).toBe(true);
  });

  it('parses Compiler.queue for both active compilations and idle empty queues', () => {
    const active = [
      '4242:',
      'Current compiles:',
      'C2: 1423 4 com.acme.OrderService::calculateTotal (182 bytes)',
      'C1 compile queue:',
      '  1424   3       java.lang.String::hashCode (55 bytes)',
      'C2 compile queue:',
      'Empty',
    ].join('\n');
    const parsedActive = parseCompilerQueue(active);
    expect(parsedActive).toBeDefined();
    expect(parsedActive!.rows).toHaveLength(2);
    expect(parsedActive!.rows[0][3]).toContain('OrderService::calculateTotal');

    const idle = [
      '4242:',
      'Current compiles:',
      'C1 compile queue:',
      'Empty',
      'C2 compile queue:',
      'Empty',
    ].join('\n');
    const parsedIdle = parseCompilerQueue(idle);
    expect(parsedIdle).toBeDefined();
    expect(parsedIdle!.rows).toHaveLength(0);
    expect(parsedIdle!.note).toContain('idle');
  });

  it('dispatches all existing jcmd commands to structured views and falls back to undefined on unknown output', () => {
    const hist = parseJcmdCommandOutput(
      'GC.class_histogram',
      [
        '4242:',
        ' num     #instances         #bytes  class name (module)',
        '   1:         10000        2097152  [B (java.base@21)',
        'Total         10000        2097152',
      ].join('\n'),
      baseParsers
    );
    expect(hist?.kind).toBe('table');
    if (hist?.kind === 'table') {
      expect(hist.rows[0][1]).toBe('byte[]');
      expect(hist.rows[0][3]).toBe('2 MB');
    }

    const threads = parseJcmdCommandOutput(
      'Thread.print',
      [
        '4242:',
        '"http-nio-8080-exec-1" #31 daemon prio=5 tid=0x01 runnable',
        '   java.lang.Thread.State: RUNNABLE',
        '        at com.acme.OrderController.list(OrderController.java:42)',
        '',
        '"worker-2" #32 prio=5 tid=0x02 waiting for monitor entry',
        '   java.lang.Thread.State: BLOCKED (on object monitor)',
        '        at com.acme.InventoryLock.reserve(InventoryLock.java:19)',
        '        - waiting to lock <0x000000070a1b2c3d> (a java.lang.Object)',
      ].join('\n'),
      baseParsers
    );
    expect(threads?.kind).toBe('threads');
    if (threads?.kind === 'threads') {
      expect(threads.threads).toHaveLength(2);
      expect(threads.blockedCount).toBe(1);
    }

    const flags = parseJcmdCommandOutput(
      'VM.flags',
      '4242:\n-XX:+UseG1GC -XX:MaxHeapSize=1073741824',
      baseParsers
    );
    expect(flags?.kind).toBe('flags');

    const nmtOff = parseJcmdCommandOutput(
      'VM.native_memory',
      '4242:\nNative memory tracking is not enabled',
      baseParsers
    );
    expect(nmtOff?.kind).toBe('table');
    if (nmtOff?.kind === 'table') {
      expect(nmtOff.note).toContain('NativeMemoryTracking');
    }

    // Unrecognized / custom vendor output -> returns undefined so webview automatically shows Raw
    expect(parseJcmdCommandOutput('GC.heap_info', 'CustomVendorJVM: opaque output', baseParsers)).toBeUndefined();
    expect(parseJcmdCommandOutput('Compiler.codecache', 'unrecognized output', baseParsers)).toBeUndefined();
  });
});
