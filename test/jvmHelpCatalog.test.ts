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

    const blockCommentLine = '/* public final synchronized */ int x;';
    expect(matchHelpTopicAtPosition(blockCommentLine, 5, 'java')).toBeUndefined();
    expect(matchHelpTopicAtPosition(blockCommentLine, blockCommentLine.indexOf('int') + 1, 'java')?.topic.id).toBe(
      'javaKeyword:int'
    );

    const javadocLine = ' * Returns the final value if null.';
    expect(matchHelpTopicAtPosition(javadocLine, javadocLine.indexOf('final') + 1, 'java')).toBeUndefined();

    const multiLineDoc = [
      '/**',
      ' * synchronized final public',
      ' */',
      'String sql = """',
      '  select final from public',
      '""";',
      'return-1;',
    ];
    expect(
      matchHelpTopicAtPosition(multiLineDoc[1], 5, 'java', { documentLines: multiLineDoc, lineIndex: 1 })
    ).toBeUndefined();
    expect(
      matchHelpTopicAtPosition(multiLineDoc[4], 10, 'java', { documentLines: multiLineDoc, lineIndex: 4 })
    ).toBeUndefined();
    // Hyphen after keyword (e.g. `return-1;`) still matches `return`
    expect(
      matchHelpTopicAtPosition(multiLineDoc[6], 2, 'java', { documentLines: multiLineDoc, lineIndex: 6 })?.topic.id
    ).toBe('javaKeyword:return');

    const strLine = 'String s = "volatile";';
    expect(matchHelpTopicAtPosition(strLine, 14, 'java')).toBeUndefined();

    const propLine = 'order.val();';
    expect(matchHelpTopicAtPosition(propLine, 7, 'kotlin')).toBeUndefined();
  });

  it('provides context-aware synchronized tooltips distinguishing field locks, this, class locks, and methods', () => {
    const fieldLock = '    synchronized (lockObj) {';
    const fieldHit = matchHelpTopicAtPosition(fieldLock, fieldLock.indexOf('synchronized') + 2, 'java');
    expect(fieldHit?.topic.id).toBe('javaKeyword:synchronized');
    expect(fieldHit?.topic.title).toContain('synchronized (lockObj)');
    expect(fieldHit?.topic.title).toContain('Object Monitor Lock');
    expect(fieldHit?.topic.title).not.toContain('Intrinsic');
    expect(fieldHit?.topic.summary).toContain('`lockObj`');
    expect(fieldHit?.topic.summary).toContain('NOT on `this`');

    const thisLock = '    synchronized (this) {';
    const thisHit = matchHelpTopicAtPosition(thisLock, thisLock.indexOf('synchronized') + 2, 'java');
    expect(thisHit?.topic.title).toContain('synchronized (this)');
    expect(thisHit?.topic.title).toContain('Instance Monitor Lock');

    const classLock = '    synchronized (OrderService.class) {';
    const classHit = matchHelpTopicAtPosition(classLock, classLock.indexOf('synchronized') + 2, 'java');
    expect(classHit?.topic.title).toContain('OrderService.class');
    expect(classHit?.topic.title).toContain('Class-Level Monitor Lock');

    const staticMethod = '  public static synchronized void resetAll() {';
    const staticHit = matchHelpTopicAtPosition(staticMethod, staticMethod.indexOf('synchronized') + 2, 'java');
    expect(staticHit?.topic.title).toContain('Class-Level Monitor Lock');

    const instanceMethod = '  public synchronized void increment() {';
    const instHit = matchHelpTopicAtPosition(instanceMethod, instanceMethod.indexOf('synchronized') + 2, 'java');
    expect(instHit?.topic.title).toContain('Instance Method Monitor Lock');
  });

  it('covers all Java reserved keywords and context-aware modifiers without false positives on contextual names', () => {
    const reservedSamples: Array<[string, string]> = [
      ['public class Order extends Base implements Serializable {', 'public'],
      ['public class Order extends Base implements Serializable {', 'class'],
      ['public class Order extends Base implements Serializable {', 'extends'],
      ['public class Order extends Base implements Serializable {', 'implements'],
      ['protected void handle(int a, long b, double c, boolean ok) {', 'protected'],
      ['protected void handle(int a, long b, double c, boolean ok) {', 'void'],
      ['protected void handle(int a, long b, double c, boolean ok) {', 'int'],
      ['protected void handle(int a, long b, double c, boolean ok) {', 'long'],
      ['protected void handle(int a, long b, double c, boolean ok) {', 'double'],
      ['protected void handle(int a, long b, double c, boolean ok) {', 'boolean'],
      ['byte b; short s; char c; float f;', 'byte'],
      ['byte b; short s; char c; float f;', 'short'],
      ['byte b; short s; char c; float f;', 'char'],
      ['byte b; short s; char c; float f;', 'float'],
      ['package com.acme.orders;', 'package'],
      ['import java.util.List;', 'import'],
      ['import static org.junit.jupiter.api.Assertions.assertEquals;', 'static'],
      ['try (var in = open()) { } catch (Exception e) { throw e; }', 'try'],
      ['try (var in = open()) { } catch (Exception e) { throw e; }', 'catch'],
      ['try (var in = open()) { } catch (Exception e) { throw e; }', 'throw'],
      ['if (x == null) return false; else return true;', 'if'],
      ['if (x == null) return false; else return true;', 'null'],
      ['if (x == null) return false; else return true;', 'return'],
      ['if (x == null) return false; else return true;', 'false'],
      ['if (x == null) return false; else return true;', 'else'],
      ['if (x == null) return false; else return true;', 'true'],
      ['switch (x) { case String s when !s.isBlank() -> yield s; default -> ""; }', 'switch'],
      ['switch (x) { case String s when !s.isBlank() -> yield s; default -> ""; }', 'case'],
      ['switch (x) { case String s when !s.isBlank() -> yield s; default -> ""; }', 'when'],
      ['switch (x) { case String s when !s.isBlank() -> yield s; default -> ""; }', 'yield'],
      ['switch (x) { case String s when !s.isBlank() -> yield s; default -> ""; }', 'default'],
      ['for (var item : items) { while (ok) { do { continue; } while (false); break; } }', 'for'],
      ['for (var item : items) { while (ok) { do { continue; } while (false); break; } }', 'while'],
      ['for (var item : items) { while (ok) { do { continue; } while (false); break; } }', 'do'],
      ['for (var item : items) { while (ok) { do { continue; } while (false); break; } }', 'continue'],
      ['for (var item : items) { while (ok) { do { continue; } while (false); break; } }', 'break'],
      ['Order o = new Order(); super.init(); this.save();', 'new'],
      ['Order o = new Order(); super.init(); this.save();', 'super'],
      ['Order o = new Order(); super.init(); this.save();', 'this'],
    ];

    for (const [line, kw] of reservedSamples) {
      const idx = line.indexOf(kw) + 1;
      const hit = matchHelpTopicAtPosition(line, idx, 'java');
      expect(hit?.topic.id, `expected ${kw} in "${line}"`).toBe(`javaKeyword:${kw}`);
    }

    // Context-aware static / try / default / final
    expect(
      matchHelpTopicAtPosition('import static foo.Bar.baz;', 9, 'java')?.topic.title
    ).toContain('Static Member Import');
    expect(matchHelpTopicAtPosition('static {', 2, 'java')?.topic.title).toContain('Static Initializer Block');
    expect(matchHelpTopicAtPosition('private static class Node {}', 10, 'java')?.topic.title).toContain(
      'Static Nested Type'
    );
    expect(matchHelpTopicAtPosition('try (var conn = ds.getConnection()) {', 1, 'java')?.topic.title).toContain(
      'try-with-resources'
    );
    expect(matchHelpTopicAtPosition('default -> "other";', 2, 'java')?.topic.title).toContain(
      'Switch Fallback Branch'
    );
    expect(matchHelpTopicAtPosition('String value() default "";', 17, 'java')?.topic.title).toContain(
      'Annotation Attribute Default'
    );
    expect(matchHelpTopicAtPosition('public final class Config {}', 9, 'java')?.topic.title).toContain(
      'Non-Subclassable Class'
    );

    // Contextual keywords should NOT fire when used as normal identifiers
    expect(matchHelpTopicAtPosition('Instant when = Instant.now();', 9, 'java')).toBeUndefined();
    expect(matchHelpTopicAtPosition('process(record);', 10, 'java')).toBeUndefined();
    expect(matchHelpTopicAtPosition('Thread.yield();', 9, 'java')).toBeUndefined();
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
