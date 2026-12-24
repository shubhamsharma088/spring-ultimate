import { describe, expect, it } from 'vitest';
import {
  ALL_HELP_TOPICS,
  buildWebviewJvmFlagHelpMap,
  buildWebviewJvmMemoryHelpMap,
  buildWebviewThreadStateHelpMap,
  lookupJvmFlagHelp,
  lookupThreadStateHelp,
  matchHelpTopicAtPosition,
} from '../src/navigation/jvmHelpCatalog';

describe('jvmHelpCatalog', () => {
  it('looks up JVM flags across CLI and jcmd formats', () => {
    expect(lookupJvmFlagHelp('-Xmx512m')?.id).toBe('jvmFlag:Xmx');
    expect(lookupJvmFlagHelp('MaxHeapSize')?.id).toBe('jvmFlag:Xmx');
    expect(lookupJvmFlagHelp('-XX:+UseG1GC')?.id).toBe('jvmFlag:UseG1GC');
    expect(lookupJvmFlagHelp('-XX:-UseCompressedOops')?.id).toBe('jvmFlag:UseCompressedOops');
    expect(lookupJvmFlagHelp('-XX:MaxRAMPercentage=75.0')?.id).toBe('jvmFlag:MaxRAMPercentage');
    expect(lookupJvmFlagHelp('-Djdk.tracePinnedThreads=short')?.id).toBe('jvmFlag:TracePinnedThreads');
    expect(lookupJvmFlagHelp('-XX:+SomeUnknownCustomFlag')).toBeUndefined();
  });

  it('matches JVM flags in Dockerfiles and Java/Kotlin reserved keywords in source files', () => {
    const dockerLine = 'ENTRYPOINT ["java", "-XX:+UseZGC", "-XX:MaxRAMPercentage=75.0", "-jar", "app.jar"]';
    const zgcIdx = dockerLine.indexOf('-XX:+UseZGC') + 4;
    expect(matchHelpTopicAtPosition(dockerLine, zgcIdx, 'dockerfile')?.topic.id).toBe('jvmFlag:UseZGC');

    const javaLine = '  private volatile boolean running = true;';
    const volIdx = javaLine.indexOf('volatile') + 2;
    expect(matchHelpTopicAtPosition(javaLine, volIdx, 'java')?.topic.id).toBe('javaKeyword:volatile');

    const sealedLine = 'public non-sealed class CustomPayment extends Payment {}';
    const nsIdx = sealedLine.indexOf('non-sealed') + 4;
    expect(matchHelpTopicAtPosition(sealedLine, nsIdx, 'java')?.topic.id).toBe('javaKeyword:non-sealed');

    const ktLine = '  suspend inline fun <reified T> fetch(): T';
    expect(matchHelpTopicAtPosition(ktLine, ktLine.indexOf('suspend') + 1, 'kotlin')?.topic.id).toBe(
      'kotlinKeyword:suspend'
    );
    expect(matchHelpTopicAtPosition(ktLine, ktLine.indexOf('reified') + 1, 'kotlin')?.topic.id).toBe(
      'kotlinKeyword:reified'
    );
  });

  it('ignores keywords inside comments, strings, annotations, and member access', () => {
    const commentLine = '// volatile synchronized record';
    expect(matchHelpTopicAtPosition(commentLine, 6, 'java')).toBeUndefined();

    const strLine = 'String s = "volatile";';
    expect(matchHelpTopicAtPosition(strLine, 14, 'java')).toBeUndefined();

    const propLine = 'order.val();';
    expect(matchHelpTopicAtPosition(propLine, 7, 'kotlin')).toBeUndefined();
  });

  it('exports webview help maps for JVM flags, thread states, and memory areas with unique IDs', () => {
    const ids = new Set(ALL_HELP_TOPICS.map((t) => t.id));
    expect(ids.size).toBe(ALL_HELP_TOPICS.length);

    const map = buildWebviewJvmFlagHelpMap();
    expect(map['xmx']?.id).toBe('jvmFlag:Xmx');
    expect(map['maxheapsize']?.id).toBe('jvmFlag:Xmx');
    expect(map['useg1gc']?.id).toBe('jvmFlag:UseG1GC');

    const stMap = buildWebviewThreadStateHelpMap();
    expect(stMap['RUNNABLE']?.id).toBe('threadState:RUNNABLE');
    expect(stMap['BLOCKED']?.id).toBe('threadState:BLOCKED');
    expect(lookupThreadStateHelp('TIMED_WAITING')?.id).toBe('threadState:TIMED_WAITING');

    const dumpLine = '   java.lang.Thread.State: BLOCKED (on object monitor)';
    expect(
      matchHelpTopicAtPosition(dumpLine, dumpLine.indexOf('BLOCKED') + 2, 'plaintext')?.topic.id
    ).toBe('threadState:BLOCKED');

    const memMap = buildWebviewJvmMemoryHelpMap();
    expect(memMap['heap']?.id).toBe('jvmMemory:heap');
    expect(memMap['metaspace']?.id).toBe('jvmMemory:metaspace');
    expect(memMap['codeCache']?.id).toBe('jvmMemory:codeCache');
    expect(memMap['threadStacks']?.id).toBe('jvmMemory:threadStacks');
  });
});
