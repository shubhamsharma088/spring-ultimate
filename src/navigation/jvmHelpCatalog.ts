export type HelpTopicCategory =
  | 'jvmFlag'
  | 'javaKeyword'
  | 'kotlinKeyword'
  | 'threadState'
  | 'jvmMemory'
  | 'javaGenerics'
  | 'javaApi'
  | 'jpaHibernate'
  | 'springInternals';

export interface HelpTopicEntry {
  id: string;
  category: HelpTopicCategory;
  token: string;
  title: string;
  summary: string;
  tip?: string;
  pitfall?: string;
  example?: string;
}

export const HELP_CATEGORY_LABELS: Record<HelpTopicCategory, string> = {
  jvmFlag: 'JVM Flags',
  javaKeyword: 'Java Keywords',
  kotlinKeyword: 'Kotlin Keywords',
  threadState: 'JVM Thread States',
  jvmMemory: 'JVM Memory Areas',
  javaGenerics: 'Java Generics',
  javaApi: 'Java Concurrency & Core APIs',
  jpaHibernate: 'JPA & Hibernate Internals',
  springInternals: 'Spring Internals',
};

const JVM_FLAGS: Array<Omit<HelpTopicEntry, 'id' | 'category'> & { aliases?: string[] }> = [
  {
    token: 'Xmx',
    aliases: ['MaxHeapSize'],
    title: 'Maximum Java Heap Size (-Xmx / MaxHeapSize)',
    summary: 'Caps the maximum memory the JVM can allocate for the Java object heap.',
    tip: 'In containers (Docker/K8s), prefer -XX:MaxRAMPercentage=75.0 over hardcoded -Xmx so heap scales with container limits.',
    pitfall: 'Leave 25–30% of container RAM outside the heap for Metaspace, thread stacks, JIT CodeCache, and direct NIO buffers to avoid Linux OOMKill (exit 137).',
    example: '-Xmx1g  or  -XX:MaxRAMPercentage=75.0',
  },
  {
    token: 'Xms',
    aliases: ['InitialHeapSize'],
    title: 'Initial Java Heap Size (-Xms / InitialHeapSize)',
    summary: 'Sets the starting size of the Java heap when the JVM boots.',
    tip: 'Setting -Xms equal to -Xmx avoids heap resizing pauses under bursty production traffic.',
    pitfall: 'Setting -Xms too high in dev wastes RAM and slows container startup.',
    example: '-Xms512m -Xmx512m',
  },
  {
    token: 'Xss',
    aliases: ['ThreadStackSize'],
    title: 'Per-Thread Stack Size (-Xss / ThreadStackSize)',
    summary: 'Controls the native stack memory reserved for each platform OS thread (default ~1 MB on 64-bit Linux/macOS).',
    tip: 'With 200 Tomcat platform threads, 1 MB stack = ~200 MB native RAM; lowering to -Xss256k or -Xss512k can save native memory if recursion is shallow.',
    pitfall: 'Too small causes StackOverflowError on deep Spring AOP/Jackson call chains. Virtual threads use dynamically sized heap continuations instead.',
    example: '-Xss512k',
  },
  {
    token: 'MaxRAMPercentage',
    title: 'Container Max Heap Percentage (-XX:MaxRAMPercentage)',
    summary: 'Sets max heap as a percentage of available container cgroup memory (or host RAM).',
    tip: '70.0–75.0 is a solid default for Spring Boot microservices in Kubernetes.',
    pitfall: 'Ignored if -Xmx is also explicitly passed on the command line.',
    example: '-XX:MaxRAMPercentage=75.0',
  },
  {
    token: 'InitialRAMPercentage',
    title: 'Container Initial Heap Percentage (-XX:InitialRAMPercentage)',
    summary: 'Sets the initial heap size as a percentage of container/host memory.',
    example: '-XX:InitialRAMPercentage=50.0',
  },
  {
    token: 'MaxMetaspaceSize',
    title: 'Maximum Metaspace Size (-XX:MaxMetaspaceSize)',
    summary: 'Caps native memory used for loaded class metadata, method bytecode, and Spring/Hibernate generated proxies.',
    tip: 'Unbounded by default — setting an explicit cap (e.g. 256m–512m) helps surface ClassLoader leaks early instead of OOMKilling the container.',
    example: '-XX:MaxMetaspaceSize=256m',
  },
  {
    token: 'MaxDirectMemorySize',
    title: 'Maximum NIO Direct Buffer Memory (-XX:MaxDirectMemorySize)',
    summary: 'Caps off-heap memory allocated via ByteBuffer.allocateDirect() (heavily used by Netty/WebFlux and gRPC).',
    tip: 'Defaults to roughly -Xmx if unset — cap explicitly in WebFlux/Netty containers so off-heap buffers do not trigger OOMKill.',
    example: '-XX:MaxDirectMemorySize=256m',
  },
  {
    token: 'UseG1GC',
    title: 'Garbage-First Collector (-XX:+UseG1GC)',
    summary: 'Default balanced GC since JDK 9. Divides the heap into regions and prioritizes collecting regions with the most garbage first.',
    tip: 'Pair with -XX:MaxGCPauseMillis=100..200 for predictable API tail latency.',
    example: '-XX:+UseG1GC -XX:MaxGCPauseMillis=150',
  },
  {
    token: 'UseZGC',
    title: 'Z Garbage Collector (-XX:+UseZGC)',
    summary: 'Ultra-low-latency concurrent collector with sub-millisecond GC pauses independent of heap size.',
    tip: 'On JDK 21+, combine with -XX:+ZGenerational (default in JDK 23+) for lower CPU & allocation overhead.',
    pitfall: 'Needs slightly more heap headroom (~15–20%) than G1GC to avoid allocation stalls under high allocation rates.',
    example: '-XX:+UseZGC -XX:+ZGenerational',
  },
  {
    token: 'ZGenerational',
    title: 'Generational ZGC (-XX:+ZGenerational)',
    summary: 'Splits ZGC heap into young and old generations for dramatically lower CPU and memory overhead on short-lived objects (typical of Spring HTTP requests).',
    example: '-XX:+UseZGC -XX:+ZGenerational',
  },
  {
    token: 'UseShenandoahGC',
    title: 'Shenandoah GC (-XX:+UseShenandoahGC)',
    summary: 'Low-pause concurrent compacting garbage collector that performs evacuation concurrently with application threads.',
  },
  {
    token: 'UseParallelGC',
    title: 'Parallel Throughput GC (-XX:+UseParallelGC)',
    summary: 'Maximizes raw batch throughput using multi-threaded stop-the-world collections.',
    tip: 'Best for offline Spring Batch / ETL jobs where pause latency does not matter.',
    pitfall: 'Causes longer stop-the-world pauses than G1GC or ZGC on interactive REST APIs.',
  },
  {
    token: 'UseSerialGC',
    title: 'Serial GC (-XX:+UseSerialGC)',
    summary: 'Single-threaded collector with the smallest memory footprint and minimal GC metadata overhead.',
    tip: 'Often auto-selected by JVM ergonomics on 1-vCPU containers or tiny heaps (<1.8 GB).',
  },
  {
    token: 'MaxGCPauseMillis',
    title: 'Target Max GC Pause (-XX:MaxGCPauseMillis)',
    summary: 'Soft pause-time goal (in milliseconds, default 200ms) that G1GC uses to size young generation and collection sets.',
    pitfall: 'Setting this unrealistically low (e.g. 10ms) can cause G1GC to spend excessive CPU collecting tiny sets or trigger Full GCs.',
    example: '-XX:MaxGCPauseMillis=100',
  },
  {
    token: 'UseCompressedOops',
    title: 'Compressed Object Pointers (-XX:+UseCompressedOops)',
    summary: 'Uses 32-bit offsets instead of 64-bit pointers for heaps under ~32 GB, cutting object reference memory overhead nearly in half.',
    pitfall: 'Automatically turns OFF once -Xmx crosses ~32 GB — a 32 GB heap can actually hold fewer objects than a 31 GB heap!',
  },
  {
    token: 'UseCompressedClassPointers',
    title: 'Compressed Class Pointers (-XX:+UseCompressedClassPointers)',
    summary: 'Stores 32-bit class metadata pointers in every object header (saving 4 bytes per object instance).',
  },
  {
    token: 'AlwaysPreTouch',
    title: 'Pre-Touch Heap Pages at Startup (-XX:+AlwaysPreTouch)',
    summary: 'Zeroes and commits all initial heap OS pages during JVM startup instead of lazily on first allocation.',
    tip: 'Eliminates latency spikes during early production traffic at the cost of slightly slower boot.',
  },
  {
    token: 'NativeMemoryTracking',
    title: 'Native Memory Tracking (-XX:NativeMemoryTracking)',
    summary: 'Tracks JVM internal off-heap allocations (Class, Thread, CodeCache, GC, Symbol, Internal) inspectable via `jcmd <pid> VM.native_memory summary`.',
    tip: 'Use `summary` mode (~5% overhead) when investigating container RSS growth or OOMKills.',
    example: '-XX:NativeMemoryTracking=summary',
  },
  {
    token: 'HeapDumpOnOutOfMemoryError',
    title: 'Auto Heap Dump on OOM (-XX:+HeapDumpOnOutOfMemoryError)',
    summary: 'Automatically writes an `.hprof` heap snapshot to disk if the JVM throws `OutOfMemoryError`.',
    tip: 'Always pair with `-XX:HeapDumpPath=/tmp/dumps` pointing to a writable volume with enough disk space.',
  },
  {
    token: 'HeapDumpPath',
    title: 'OOM Heap Dump Destination (-XX:HeapDumpPath)',
    summary: 'Directory or filename where `-XX:+HeapDumpOnOutOfMemoryError` writes the `.hprof` file.',
  },
  {
    token: 'ExitOnOutOfMemoryError',
    title: 'Fail-Fast on OOM (-XX:+ExitOnOutOfMemoryError)',
    summary: 'Immediately terminates the JVM process on the first `OutOfMemoryError` so Kubernetes/orchestrators restart the unhealthy pod cleanly.',
  },
  {
    token: 'TieredCompilation',
    title: 'Tiered JIT Compilation (-XX:+TieredCompilation)',
    summary: 'Combines fast C1 startup compilation with aggressive C2 peak optimization (enabled by default).',
  },
  {
    token: 'CICompilerCount',
    title: 'JIT Compiler Threads (-XX:CICompilerCount)',
    summary: 'Number of background C1/C2 JIT compiler threads (auto-sized from available CPU cores).',
  },
  {
    token: 'ReservedCodeCacheSize',
    title: 'JIT CodeCache Limit (-XX:ReservedCodeCacheSize)',
    summary: 'Maximum native memory reserved for JIT-compiled machine code (default 240 MB with tiered compilation).',
    pitfall: 'If CodeCache fills up, the JVM stops JIT-compiling new hot methods and falls back to slow interpreter mode.',
  },
  {
    token: 'UseContainerSupport',
    title: 'Container Cgroup Awareness (-XX:+UseContainerSupport)',
    summary: 'Makes the JVM read Docker/Kubernetes CPU and memory cgroup limits instead of host specs (enabled by default).',
  },
  {
    token: 'ActiveProcessorCount',
    title: 'Override Visible CPU Cores (-XX:ActiveProcessorCount)',
    summary: 'Overrides `Runtime.getRuntime().availableProcessors()`, controlling ForkJoinPool, GC threads, and Netty EventLoop thread counts.',
  },
  {
    token: 'TracePinnedThreads',
    title: 'Log Virtual Thread Pinning (-Djdk.tracePinnedThreads)',
    summary: 'Prints stack traces whenever a JDK 21+ Virtual Thread pins its carrier OS thread (typically inside a `synchronized` block doing I/O).',
    example: '-Djdk.tracePinnedThreads=short',
  },
  {
    token: 'EnableDynamicAgentLoading',
    title: 'Dynamic Java Agent Loading (-XX:+EnableDynamicAgentLoading)',
    summary: 'Allows attaching Java instrumentation agents at runtime without JDK 21+ warning messages (used by profilers and mockito/ByteBuddy).',
  },
  {
    token: 'StartFlightRecording',
    title: 'JVM Flight Recorder (-XX:StartFlightRecording)',
    summary: 'Starts low-overhead (<1%) continuous JDK Flight Recorder profiling for CPU, allocations, locks, GC, and VirtualThreadPinned events.',
  },
  {
    token: 'UnlockDiagnosticVMOptions',
    title: 'Unlock Diagnostic VM Options (-XX:+UnlockDiagnosticVMOptions)',
    summary: 'Enables diagnostic `-XX:` flags used for deep GC, JIT, and safepoint troubleshooting.',
  },
];

const JAVA_KEYWORDS: Array<Omit<HelpTopicEntry, 'id' | 'category'>> = [
  {
    token: 'volatile',
    title: 'volatile (Java Memory Model Visibility)',
    summary: 'Guarantees reads/writes go directly to main memory (happens-before visibility) and prevents instruction reordering across threads.',
    tip: 'Ideal for simple status flags (`private volatile boolean running = true;`) or double-checked locking.',
    pitfall: 'Does NOT make compound operations like `count++` atomic — use `AtomicInteger` or `LongAdder` for counters.',
  },
  {
    token: 'synchronized',
    title: 'synchronized (Monitor Lock)',
    summary: 'Acquires a mutual-exclusion monitor lock on `this` (instance method), the enclosing `Class` object (static method), or an explicit lock object (`synchronized (lock)`), providing both atomicity and happens-before memory visibility.',
    tip: 'Prefer `synchronized (lock)` on a `private final Object` field over `synchronized` methods so external callers holding a reference to `this` cannot contend on the same monitor.',
    pitfall: 'On JDK 21–23 Virtual Threads, blocking I/O inside `synchronized` pins the carrier OS thread (fixed in JDK 24 via JEP 491). Prefer `ReentrantLock` around blocking I/O on JDK 21–23.',
  },
  {
    token: 'transient',
    title: 'transient (Exclude from Serialization & Persistence)',
    summary: 'Excludes a field from Java `ObjectOutputStream` serialization and from JPA/Hibernate entity persistence (same persistence effect as `@Transient`).',
    pitfall: 'Jackson JSON serialization ignores the Java `transient` keyword by default unless `MapperFeature.PROPAGATE_TRANSIENT_MARKER` is enabled — use `@JsonIgnore` for REST DTOs.',
  },
  {
    token: 'final',
    title: 'final (Single-Assignment / Non-Overridable)',
    summary: 'On a field/variable: assigned once (with safe publication for `final` fields). On a method: cannot be overridden. On a class: cannot be subclassed.',
    tip: 'In Spring beans, `private final` fields enable clean constructor DI and safe publication across threads.',
    pitfall: '`final` freezes the reference, not a mutable object’s internal contents; also avoid `final` on Spring `@Service` classes or `@Transactional`/`@Async` methods because CGLIB proxies subclass them at runtime.',
  },
  {
    token: 'static',
    title: 'static (Class-Level Member)',
    summary: 'Belongs to the class itself rather than any object instance — shared across the entire ClassLoader.',
    tip: 'Use `static class` for nested classes that do not need a reference to the enclosing instance.',
    pitfall: 'Mutable `static` fields in Spring singletons cause cross-request data leaks and thread-safety bugs.',
  },
  {
    token: 'public',
    title: 'public (Unrestricted Visibility)',
    summary: 'Accessible from any class in any package (subject to JPMS module exports if using `module-info.java`).',
    tip: 'Prefer package-private (no modifier) for Spring `@Service`/`@Component`/`@Configuration` classes and JUnit 5 tests to keep module internals encapsulated.',
  },
  {
    token: 'protected',
    title: 'protected (Package + Subclass Visibility)',
    summary: 'Accessible within the same package AND by subclasses in other packages.',
    pitfall: 'In Java, `protected` is MORE permissive than package-private (it grants access to every class in the same package, not just subclasses).',
  },
  {
    token: 'private',
    title: 'private (Class-Private Visibility)',
    summary: 'Accessible only within the declaring top-level class (and its nested classes via JVM nestmates).',
    pitfall: 'Spring AOP proxies (`@Transactional`, `@Async`, `@Cacheable`) cannot intercept `private` methods — use package-private or `public` methods invoked through the Spring bean proxy.',
  },
  {
    token: 'class',
    title: 'class (Reference Type Declaration)',
    summary: 'Declares a blueprint for heap-allocated objects containing fields, constructors, methods, and nested types.',
    tip: 'Favor small, cohesive classes with constructor-injected `private final` dependencies and immutable `record`s for pure data carriers.',
  },
  {
    token: 'extends',
    title: 'extends (Inheritance / Generic Upper Bound)',
    summary: 'Inherits from a single superclass (`class A extends B`), extends one or more parent interfaces (`interface A extends B, C`), or declares an upper bound in generics (`<T extends Number>`, `? extends Order`).',
    tip: 'Java allows single class inheritance and multiple interface inheritance — prefer composition over deep inheritance hierarchies.',
  },
  {
    token: 'implements',
    title: 'implements (Interface Contract Implementation)',
    summary: 'Declares that a `class`, `enum`, or `record` fulfills one or more `interface` contracts.',
    tip: 'Programming to interfaces lets Spring inject alternate implementations (e.g. via `@Profile` or `@Primary`) and simplifies unit testing.',
  },
  {
    token: 'package',
    title: 'package (Namespace & Visibility Boundary)',
    summary: 'Groups related classes into a namespace matching the directory layout and defines the boundary for package-private (`default`) and `protected` access.',
    tip: 'Place your `@SpringBootApplication` class in the root package so component scanning discovers all sub-packages automatically.',
  },
  {
    token: 'import',
    title: 'import (Compile-Time Type Reference)',
    summary: 'Brings types (or `import static` members) from other packages into scope so you can refer to them by simple name.',
    tip: 'Imports are purely a compile-time convenience and have zero runtime memory or classloading overhead.',
  },
  {
    token: 'record',
    title: 'record (Java 16+ Immutable Data Carrier)',
    summary: 'Concise implicitly `final` class that auto-generates canonical constructor, accessor methods, `equals()`, `hashCode()`, and `toString()`.',
    tip: 'Ideal for Spring REST DTOs, `@ConfigurationProperties`, and Kafka/event payloads.',
    pitfall: 'Do NOT use `record` for JPA `@Entity` classes — Hibernate requires mutable no-arg constructors and proxyable classes.',
  },
  {
    token: 'sealed',
    title: 'sealed (Java 17+ Restricted Hierarchy)',
    summary: 'Restricts which classes/interfaces may extend or implement a type via `permits`, enabling exhaustive pattern-matching `switch` without a `default` branch.',
    example: 'public sealed interface PaymentResult permits Success, Declined {}',
  },
  {
    token: 'non-sealed',
    title: 'non-sealed (Re-Open a Sealed Subtype)',
    summary: 'Explicitly opts a subclass of a `sealed` parent back into open inheritance so arbitrary classes can extend it.',
  },
  {
    token: 'permits',
    title: 'permits (Allowed Subtypes of a Sealed Type)',
    summary: 'Lists the exact classes or interfaces allowed to directly extend or implement a `sealed` type.',
  },
  {
    token: 'var',
    title: 'var (Java 10+ Local Variable Type Inference)',
    summary: 'Infers the static compile-time type of a local variable from its initializer (still 100% strongly typed, not dynamic).',
    tip: 'Great when the right-hand side makes the type obvious (`var orders = new ArrayList<Order>()`).',
    pitfall: 'Only valid for initialized local variables, `for` loops, and `try-with-resources` — not fields, method parameters, return types, or bare `null`.',
  },
  {
    token: 'yield',
    title: 'yield (Switch Expression Return Value)',
    summary: 'Produces the resulting value from a multi-statement block inside a Java 14+ `switch` expression.',
  },
  {
    token: 'when',
    title: 'when (Java 21+ Switch Pattern Guard)',
    summary: 'Adds a boolean guard condition to a pattern-matching `case` branch in a `switch` (e.g. `case String s when !s.isBlank() -> ...`).',
    tip: 'Guarded patterns do not count toward sealed/type exhaustiveness unless paired with an unguarded fallback case.',
  },
  {
    token: 'default',
    title: 'default (Interface Default Method / Switch Fallback / Annotation Default)',
    summary: 'In interfaces: provides a concrete method implementation. In `switch`: fallback branch. In `@interface` annotations: default attribute value.',
  },
  {
    token: 'abstract',
    title: 'abstract (Incomplete Base Class or Method)',
    summary: 'Declares a class that cannot be instantiated directly or a method without a body that concrete subclasses must implement.',
    pitfall: 'An `abstract` method cannot be `private`, `static`, or `final`.',
  },
  {
    token: 'interface',
    title: 'interface (Contract / Pure Abstraction)',
    summary: 'Defines a behavioral contract supporting multiple implementation, `default`/`static`/`private` methods, and functional SAM lambdas.',
    tip: 'Spring JDK dynamic proxies proxy interfaces directly; Spring Data repositories are declared as interfaces.',
  },
  {
    token: 'enum',
    title: 'enum (Fixed Set of Type-Safe Constants)',
    summary: 'Special class representing a fixed, compile-time set of singleton instances (can have fields, constructors, and methods).',
    tip: 'In JPA entities, annotate enum columns with `@Enumerated(EnumType.STRING)` instead of the fragile default `ORDINAL`.',
  },
  {
    token: 'instanceof',
    title: 'instanceof (Runtime Type Check & Pattern Matching)',
    summary: 'Tests whether an object is an instance of a type (always `false` for `null`). Java 16+ supports pattern bindings (`if (obj instanceof Order o)`) and Java 21+ supports record deconstruction (`obj instanceof Point(int x, int y)`).',
  },
  {
    token: 'new',
    title: 'new (Heap Object / Array Allocation)',
    summary: 'Allocates memory for a new object or array on the Java Heap and invokes its constructor.',
    pitfall: 'Never instantiate a Spring-managed bean with `new` — dependencies won’t be injected and AOP annotations (`@Transactional`, `@Async`) won’t run.',
  },
  {
    token: 'this',
    title: 'this (Current Instance Reference)',
    summary: 'References the current object instance inside an instance method, constructor, or initializer, or chains to another constructor via `this(...)`.',
    pitfall: 'In Spring beans, calling `this.otherMethod()` bypasses the Spring AOP proxy — `@Transactional`, `@Async`, and `@Cacheable` on `otherMethod` will NOT run (self-invocation trap).',
  },
  {
    token: 'super',
    title: 'super (Superclass Reference / Generic Lower Bound)',
    summary: 'Invokes a superclass constructor (`super(...)`), accesses an overridden superclass member (`super.method()`), or defines a generic lower-bounded wildcard (`? super T`).',
  },
  {
    token: 'null',
    title: 'null (Absent Object Reference Literal)',
    summary: 'Special literal representing the absence of any object reference (assignable to any reference type, never to primitives).',
    tip: 'Prefer `Optional<T>` for return types that may be absent, `Objects.requireNonNull(...)`, and `@Nullable`/`@NonNull` annotations to prevent `NullPointerException`.',
  },
  {
    token: 'true',
    title: 'true (Boolean True Literal)',
    summary: 'Primitive `boolean` literal representing logical truth.',
  },
  {
    token: 'false',
    title: 'false (Boolean False Literal)',
    summary: 'Primitive `boolean` literal representing logical falsehood.',
  },
  {
    token: 'boolean',
    title: 'boolean (Primitive Logical Type)',
    summary: 'Primitive type holding `true` or `false` (default field value: `false`).',
    pitfall: 'Auto-unboxing a `null` boxed `Boolean` in `if (flag)` throws `NullPointerException` — use `Boolean.TRUE.equals(flag)` when nullable.',
  },
  {
    token: 'byte',
    title: 'byte (8-Bit Signed Primitive Integer)',
    summary: 'Signed 8-bit two’s-complement integer ranging from `-128` to `127` (default: `0`).',
    tip: 'Use `Byte.toUnsignedInt(b)` when working with unsigned network/binary protocol bytes.',
  },
  {
    token: 'short',
    title: 'short (16-Bit Signed Primitive Integer)',
    summary: 'Signed 16-bit integer ranging from `-32,768` to `32,767` (default: `0`). Useful mainly for large compact arrays or binary protocols.',
  },
  {
    token: 'int',
    title: 'int (32-Bit Signed Primitive Integer)',
    summary: 'Signed 32-bit integer ranging from `-2,147,483,648` to `2,147,483,647` (default: `0`).',
    pitfall: 'Arithmetic silently overflows (wraps around) — use `Math.addExact`/`Math.multiplyExact` or `long` when overflow matters.',
  },
  {
    token: 'long',
    title: 'long (64-Bit Signed Primitive Integer)',
    summary: 'Signed 64-bit integer ranging from `-9.22×10^18` to `9.22×10^18` (literal suffix `L`, e.g. `100L`; default: `0L`).',
    tip: 'Standard choice for database primary keys, epoch timestamps, and byte/memory sizes.',
  },
  {
    token: 'char',
    title: 'char (16-Bit UTF-16 Code Unit)',
    summary: 'Unsigned 16-bit UTF-16 code unit (`\\u0000` to `\\uFFFF`, `0` to `65,535`).',
    pitfall: 'Supplementary Unicode characters (like emojis) require TWO `char`s (a surrogate pair) — use `String.codePoints()` for true Unicode character processing.',
  },
  {
    token: 'float',
    title: 'float (32-Bit IEEE 754 Floating-Point)',
    summary: 'Single-precision 32-bit IEEE 754 floating-point number (literal suffix `f`, e.g. `3.14f`, ~7 decimal digits of precision).',
    pitfall: 'Never use `float` or `double` for money/currency — binary floating-point cannot represent `0.1` exactly; use `BigDecimal` or integer minor units (cents).',
  },
  {
    token: 'double',
    title: 'double (64-Bit IEEE 754 Floating-Point)',
    summary: 'Double-precision 64-bit IEEE 754 floating-point number (~15–17 decimal digits of precision; default floating-point literal type).',
    pitfall: '`0.1 + 0.2 != 0.3` in binary floating point — always use `BigDecimal` (constructed from `String`, not `double`) for financial calculations.',
  },
  {
    token: 'void',
    title: 'void (No Return Value)',
    summary: 'Indicates that a method returns no value (cannot be used as a variable type; use wrapper `Void` in generics like `CompletableFuture<Void>`).',
  },
  {
    token: 'if',
    title: 'if (Conditional Branch)',
    summary: 'Executes a statement or block only when its `boolean` condition evaluates to `true`.',
    tip: 'Java requires a strict `boolean` condition — integers and object references are not implicitly truthy.',
  },
  {
    token: 'else',
    title: 'else (Alternative Conditional Branch)',
    summary: 'Executes when the preceding `if` (or `else if`) condition evaluates to `false`.',
    tip: 'Using early-return guard clauses (`if (!valid) return;`) reduces nested `else` pyramids and improves readability.',
  },
  {
    token: 'switch',
    title: 'switch (Multi-Way Branch / Expression)',
    summary: 'Dispatches on primitives, `String`, `enum`, or (Java 21+) type/record patterns. Arrow syntax (`case X ->`) prevents accidental fall-through and can return a value directly.',
    tip: 'Combine `switch` expressions with `sealed` interfaces in Java 21+ for compile-time exhaustiveness checking.',
  },
  {
    token: 'case',
    title: 'case (Switch Branch Label)',
    summary: 'Matches a constant, comma-separated constants (`case A, B ->`), `null` (Java 21+), or a type/record pattern inside a `switch`.',
    pitfall: 'Classic colon syntax (`case X:`) falls through to the next case unless terminated by `break`, `return`, `throw`, or `yield` — prefer arrow syntax (`case X ->`).',
  },
  {
    token: 'for',
    title: 'for (Loop / Enhanced For-Each)',
    summary: 'Repeats a block via classic index control (`for (int i = 0; i < n; i++)`) or enhanced for-each (`for (var item : collection)` over any `Iterable` or array).',
    pitfall: 'Adding or removing elements from a `Collection` directly inside a for-each loop throws `ConcurrentModificationException` — use `Iterator.remove()` or `removeIf(...)`.',
  },
  {
    token: 'while',
    title: 'while (Pre-Test Loop)',
    summary: 'Repeats a block as long as the `boolean` condition evaluates to `true` (checked before each iteration, so the body may run 0 times).',
    tip: 'For loops waiting on a shared flag across threads, mark the flag `volatile` or use `AtomicBoolean` so updates are visible.',
  },
  {
    token: 'do',
    title: 'do (Post-Test Loop)',
    summary: 'Starts a `do { ... } while (condition);` loop whose body always executes at least once before evaluating the loop condition.',
  },
  {
    token: 'break',
    title: 'break (Exit Loop or Switch)',
    summary: 'Immediately exits the innermost enclosing loop or `switch` (or an outer labeled block/loop via `break label;`).',
  },
  {
    token: 'continue',
    title: 'continue (Skip to Next Loop Iteration)',
    summary: 'Skips the remaining statements in the current loop iteration and proceeds to the next iteration (or an outer labeled loop via `continue label;`).',
  },
  {
    token: 'return',
    title: 'return (Exit Method)',
    summary: 'Exits the current method (or lambda) immediately and passes the optional return value back to the caller.',
    pitfall: 'Avoid `return` inside a `finally` block — it silently discards any exception thrown by `try` or `catch`!',
  },
  {
    token: 'try',
    title: 'try (Exception-Guarded Block)',
    summary: 'Encloses code that may throw exceptions (`try { ... } catch / finally`) or manages `AutoCloseable` resources (`try (var r = ...) { ... }`).',
    tip: 'Prefer try-with-resources (`try (var conn = ...)`) for I/O streams and JDBC resources to guarantee closing and preserve suppressed exceptions.',
  },
  {
    token: 'catch',
    title: 'catch (Exception Handler)',
    summary: 'Handles matching exception types thrown from the associated `try` block; supports multi-catch (`catch (IOException | SQLException e)`).',
    pitfall: 'When catching `InterruptedException`, ALWAYS restore the interrupt flag via `Thread.currentThread().interrupt()` unless rethrowing.',
  },
  {
    token: 'throw',
    title: 'throw (Raise an Exception)',
    summary: 'Explicitly throws a `Throwable` instance, unwinding the call stack until a matching `catch` handler or the thread’s uncaught exception handler is reached.',
    tip: 'When wrapping a lower-level exception, pass the original cause (`new OrderException("msg", cause)`) so stack traces are preserved.',
  },
  {
    token: 'native',
    title: 'native (JNI / Foreign Native Method)',
    summary: 'Declares a method implemented outside Java in C/C++ via JNI (or consider Java 22+ Foreign Function & Memory API for new native interop).',
  },
  {
    token: 'strictfp',
    title: 'strictfp (Strict IEEE 754 Floating-Point)',
    summary: 'Historically enforced platform-independent IEEE 754 floating-point math. Since Java 17 (JEP 306), all floating-point operations are always strict, making `strictfp` redundant.',
  },
  {
    token: 'throws',
    title: 'throws (Checked Exception Declaration)',
    summary: 'Declares checked exceptions a method may propagate to callers.',
    pitfall: 'Spring `@Transactional` rolls back ONLY on unchecked (`RuntimeException`/`Error`) by default — add `rollbackFor = Exception.class` if throwing checked exceptions!',
  },
  {
    token: 'finally',
    title: 'finally (Guaranteed Cleanup Block)',
    summary: 'Always executes after `try`/`catch` (unless the JVM halts via `System.exit`), even when returning or throwing.',
    tip: 'Prefer `try-with-resources` (`try (var conn = ...)`) for `AutoCloseable` resources to preserve suppressed exceptions.',
    pitfall: 'Returning or throwing inside `finally` silently suppresses any exception thrown in the `try` or `catch` block.',
  },
  {
    token: 'assert',
    title: 'assert (Runtime Invariant Check)',
    summary: 'Evaluates a boolean invariant and throws `AssertionError` ONLY when the JVM runs with `-ea` (`-enableassertions`).',
    pitfall: 'Disabled by default in production JVMs — never use `assert` for input validation or side-effecting expressions.',
  },
  {
    token: 'const',
    title: 'const (Reserved — Unused in Java)',
    summary: 'Reserved keyword in Java that cannot be used as an identifier and has no runtime meaning.',
    tip: 'Declare compile-time constants in Java using `public static final` (or `private static final`) instead.',
  },
  {
    token: 'goto',
    title: 'goto (Reserved — Unused in Java)',
    summary: 'Reserved keyword in Java that cannot be used as an identifier; unstructured jumps are intentionally omitted from the language.',
    tip: 'Use labeled `break outer;` or `continue outer;` when exiting nested loops.',
  },
];

const KOTLIN_KEYWORDS: Array<Omit<HelpTopicEntry, 'id' | 'category'>> = [
  {
    token: 'suspend',
    title: 'suspend (Kotlin Coroutine Suspension Point)',
    summary: 'Marks a function that can pause execution without blocking an OS thread and resume later on a dispatcher.',
    tip: 'Spring WebFlux controllers natively support `suspend fun` endpoints and `Flow<T>` streaming responses!',
    pitfall: 'Never call blocking JDBC/RestTemplate directly inside a `suspend` function on an EventLoop dispatcher — wrap with `withContext(Dispatchers.IO)` or use R2DBC/WebClient.',
  },
  {
    token: 'inline',
    title: 'inline (Zero-Overhead Higher-Order Function)',
    summary: 'Copies the function body and lambda parameters directly into the call site at compile time, avoiding lambda object allocation and enabling `reified` generics.',
    pitfall: 'Only use `inline` on small functions taking lambda parameters — inlining huge functions bloats bytecode.',
  },
  {
    token: 'reified',
    title: 'reified (Runtime-Preserved Generic Type)',
    summary: 'Used with `inline fun <reified T>` to bypass JVM generic type erasure so you can inspect `T::class` or `obj is T` at runtime.',
    example: 'inline fun <reified T> ObjectMapper.read(json: String): T = readValue(json, T::class.java)',
  },
  {
    token: 'noinline',
    title: 'noinline (Opt Lambda Out of Inlining)',
    summary: 'Marks a specific lambda parameter of an `inline` function as a regular function object so it can be stored in a field or passed to another non-inline function.',
  },
  {
    token: 'crossinline',
    title: 'crossinline (Disallow Non-Local Returns in Inline Lambda)',
    summary: 'Allows an inlined lambda to be invoked from another execution context (like a callback or nested object) by forbidding non-local `return`.',
  },
  {
    token: 'lateinit',
    title: 'lateinit (Deferred Non-Null Initialization)',
    summary: 'Declares a non-null `var` property initialized after construction (e.g. `@Autowired` or `@BeforeEach` in tests).',
    tip: 'In Spring services, prefer primary constructor injection (`private val svc: MyService`) over `@Autowired lateinit var`.',
    pitfall: 'Reading before initialization throws `UninitializedPropertyAccessException`.',
  },
  {
    token: 'companion',
    title: 'companion object (Class-Scoped Singleton)',
    summary: 'Kotlin’s replacement for Java `static` members — a singleton object tied to the class that can even implement interfaces.',
    tip: 'Annotate members with `@JvmStatic` if Java callers need direct `MyClass.method()` syntax.',
  },
  {
    token: 'object',
    title: 'object (Thread-Safe Singleton or Anonymous Expression)',
    summary: 'Declares a lazy, thread-safe singleton class (`object Registry`) or an anonymous class instance (`object : Runnable { ... }`).',
  },
  {
    token: 'data',
    title: 'data class (Value Object with Copy & Destructuring)',
    summary: 'Auto-generates `equals()`, `hashCode()`, `toString()`, `copy()`, and `componentN()` destructuring from primary constructor properties.',
    pitfall: 'Avoid `data class` on JPA `@Entity` — generated `equals`/`hashCode` and `toString` can trigger lazy-loading N+1 queries or break `Set` membership after ID assignment.',
  },
  {
    token: 'value',
    title: 'value class (Inline Zero-Allocation Wrapper)',
    summary: 'Paired with `@JvmInline`, wraps a single domain value (e.g. `OrderId(val raw: String)`) for compile-time type safety without heap wrapper allocation at runtime.',
  },
  {
    token: 'sealed',
    title: 'sealed (Closed Algebraic Type Hierarchy)',
    summary: 'Restricts all direct subclasses to the same package/module, enabling exhaustive `when` expressions checked by the compiler.',
  },
  {
    token: 'internal',
    title: 'internal (Module-Scoped Visibility)',
    summary: 'Visible everywhere inside the same Gradle/Maven module, hidden from other modules (mangled in JVM bytecode).',
  },
  {
    token: 'open',
    title: 'open (Allow Inheritance / Overriding)',
    summary: 'Kotlin classes and methods are `final` by default; `open` allows subclassing and overriding.',
    tip: 'Spring Boot uses the `kotlin-spring` (`all-open`) compiler plugin to automatically open `@Service`, `@Component`, `@Configuration`, and `@Transactional` classes for CGLIB proxies.',
  },
  {
    token: 'by',
    title: 'by (Property & Interface Delegation)',
    summary: 'Delegates property getter/setter (`val x by lazy { ... }`) or entire interface implementation (`class A(b: B) : B by b`) with zero boilerplate.',
  },
  {
    token: 'init',
    title: 'init (Primary Constructor Initializer Block)',
    summary: 'Runs in declaration order immediately during primary constructor execution.',
  },
  {
    token: 'tailrec',
    title: 'tailrec (Tail-Call Recursion Optimization)',
    summary: 'Compiles a tail-recursive function into an allocation-free loop, preventing `StackOverflowError`.',
  },
  {
    token: 'operator',
    title: 'operator (Operator Overloading)',
    summary: 'Allows a function with a conventional name (`plus`, `get`, `invoke`, `contains`) to be called using operator syntax (`+`, `[]`, `()`, `in`).',
  },
  {
    token: 'infix',
    title: 'infix (DSL-Style Space-Separated Call)',
    summary: 'Lets a single-parameter member/extension function be called without dots or parentheses (e.g. `"key" to "value"`).',
  },
  {
    token: 'vararg',
    title: 'vararg (Variable Number of Arguments)',
    summary: 'Accepts zero or more arguments as an array (use the spread operator `*arr` to forward an existing array).',
  },
  {
    token: 'const',
    title: 'const val (Compile-Time Constant)',
    summary: 'Inlines primitive or `String` constants directly at call sites (like Java `public static final`). Only allowed at top-level or inside `object`/`companion object`.',
  },
  {
    token: 'val',
    title: 'val (Read-Only Reference)',
    summary: 'Declares an immutable reference (like Java `final`). Prefer `val` over `var` whenever reassignment is not required.',
  },
  {
    token: 'when',
    title: 'when (Exhaustive Pattern-Matching Expression)',
    summary: 'Kotlin’s expression-oriented replacement for `switch`, supporting type checks (`is`), ranges (`in 1..10`), sealed exhaustiveness, and arbitrary conditions.',
  },
];

const THREAD_STATES: Array<Omit<HelpTopicEntry, 'id' | 'category'>> = [
  {
    token: 'RUNNABLE',
    title: 'RUNNABLE (Executing CPU or Blocking I/O)',
    summary:
      'Thread is runnable in the JVM: either actively burning CPU on a core, waiting in the OS run queue, or blocked inside native socket/file I/O (JDBC, HTTP client, epoll).',
    tip: 'Always check the top stack frame! A RUNNABLE thread in `socketRead0` or `EPoll.wait` is waiting on network/DB I/O (0% CPU), whereas one in your app code is actively using CPU.',
    pitfall:
      'Many RUNNABLE threads in your own app code = CPU saturation; many RUNNABLE threads in `socketRead0` = slow downstream API or database query.',
  },
  {
    token: 'WAITING',
    title: 'WAITING (Indefinitely Parked Until Signaled)',
    summary:
      'Thread is parked with no timeout (`Object.wait()`, `LockSupport.park()`, `Thread.join()`, or `ThreadPoolExecutor.getTask()`) until another thread signals it.',
    tip: 'Idle HTTP/executor pool workers parked in `getTask()` or `awaitWork()` are completely normal and healthy.',
    pitfall:
      'Watch out for WAITING threads inside `ReentrantLock` / `AbstractQueuedSynchronizer` or `HikariPool.getConnection()` — that is real lock or DB-pool contention even though the JVM does not label it BLOCKED!',
  },
  {
    token: 'TIMED_WAITING',
    title: 'TIMED_WAITING (Parked With a Timeout)',
    summary:
      'Thread is waiting up to a fixed deadline via `Thread.sleep(ms)`, `Object.wait(ms)`, `LockSupport.parkNanos()`, `CountDownLatch.await(timeout)`, or a keep-alive pool poll.',
    tip: 'Normal for `@Scheduled` timers, HikariCP housekeeper, idle keep-alive workers, and retry backoff.',
    pitfall:
      'If many HTTP request workers are in TIMED_WAITING inside `Thread.sleep` or `HikariPool.getConnection(timeout)`, requests are stalling and pool exhaustion / timeouts are imminent.',
  },
  {
    token: 'BLOCKED',
    title: 'BLOCKED (Waiting for a synchronized Monitor Lock)',
    summary:
      'Thread is stalled trying to enter a `synchronized` block or method whose monitor lock is currently held by another thread.',
    tip: 'Inspect the Lock-Wait Graph to find the single owner thread holding the monitor — fixing that owner unblocks every waiting thread.',
    pitfall:
      'Persistent BLOCKED threads cause tail-latency spikes, carrier-thread pinning on JDK 21–23 Virtual Threads, and can form circular deadlocks.',
  },
  {
    token: 'NEW',
    title: 'NEW (Created, Not Yet Started)',
    summary: 'Thread object has been instantiated (`new Thread(...)`) but `start()` has not yet been invoked.',
  },
  {
    token: 'TERMINATED',
    title: 'TERMINATED (Execution Completed)',
    summary: 'Thread has finished running or exited via an uncaught exception and cannot be restarted.',
  },
];

const JVM_MEMORY_AREAS: Array<Omit<HelpTopicEntry, 'id' | 'category'>> = [
  {
    token: 'heap',
    title: 'Java Heap (Objects, Eden / Survivor / Old Gen)',
    summary:
      'Shared garbage-collected memory where all Java object instances and arrays are allocated (sized by -Xms / -Xmx / -XX:MaxRAMPercentage).',
    tip: 'Click Heap Histogram to see which classes dominate live heap bytes.',
    pitfall: 'Sustained >85% Old Gen usage after GC signals a memory leak or undersized -Xmx.',
  },
  {
    token: 'young',
    title: 'Young Generation (Eden & Survivor Spaces)',
    summary:
      'Short-lived objects (HTTP DTOs, Jackson buffers, Streams) are allocated in Eden; survivors are copied through Survivor spaces before promotion to Old Gen.',
    tip: 'Healthy Spring APIs allocate and reclaim 95%+ of objects right in Young Gen with fast minor GCs.',
  },
  {
    token: 'old',
    title: 'Old / Tenured Generation',
    summary:
      'Stores long-lived objects (Spring singleton beans, caches, session maps) promoted out of Young Gen.',
    pitfall: 'Steady sawtooth rise in Old Gen floor across GCs indicates an unbounded cache or leaking static collection.',
  },
  {
    token: 'metaspace',
    title: 'Metaspace (Native Class Metadata)',
    summary:
      'Off-heap native memory storing loaded class definitions, method bytecode, and Spring/Hibernate/CGLIB dynamic proxy classes.',
    tip: 'Cap with -XX:MaxMetaspaceSize=256m..512m in containers to catch ClassLoader leaks before OOMKill.',
  },
  {
    token: 'compressedClass',
    title: 'Compressed Class Space',
    summary:
      'Dedicated native memory region inside Metaspace holding 32-bit compressed Klass metadata pointers (enabled by -XX:+UseCompressedClassPointers).',
  },
  {
    token: 'codeCache',
    title: 'JIT CodeCache (C1/C2 Compiled Machine Code)',
    summary:
      'Native memory holding hot methods compiled into native CPU instructions (segmented into non-nmethods, profiled nmethods, and non-profiled nmethods).',
    pitfall: 'If CodeCache reaches 100%, HotSpot disables JIT compilation and throughput drops sharply.',
  },
  {
    token: 'threadStacks',
    title: 'Thread Stacks (Per-Thread Native Call Stacks)',
    summary:
      'Each live platform OS thread reserves native stack memory (default ~1 MB via -Xss) for call frames and local primitive variables.',
    tip: '200 platform threads ≈ 200 MB off-heap RAM. Virtual threads store lightweight continuations on the heap instead.',
  },
  {
    token: 'directBuffers',
    title: 'NIO Direct & Mapped Buffers (Off-Heap I/O)',
    summary:
      'Zero-copy off-heap byte buffers allocated outside the Java Heap by Netty (WebFlux), gRPC, Kafka clients, and FileChannel.',
    pitfall: 'Not counted in -Xmx! Cap with -XX:MaxDirectMemorySize in Netty/WebFlux containers.',
  },
  {
    token: 'nativeMemory',
    title: 'Native / Off-Heap Memory (NMT)',
    summary:
      'All OS RSS memory outside the Java Heap (Class metadata, Thread stacks, CodeCache, GC bitmaps, Symbol tables, Internal/Arena).',
    tip: 'Launch with -XX:NativeMemoryTracking=summary to get exact committed vs reserved KB per subsystem.',
  },
];

export const ALL_HELP_TOPICS: HelpTopicEntry[] = [
  ...JVM_FLAGS.map((f) => ({
    id: `jvmFlag:${f.token}`,
    category: 'jvmFlag' as const,
    token: f.token,
    title: f.title,
    summary: f.summary,
    tip: f.tip,
    pitfall: f.pitfall,
    example: f.example,
  })),
  ...JAVA_KEYWORDS.map((k) => ({
    id: `javaKeyword:${k.token}`,
    category: 'javaKeyword' as const,
    token: k.token,
    title: k.title,
    summary: k.summary,
    tip: k.tip,
    pitfall: k.pitfall,
    example: k.example,
  })),
  ...KOTLIN_KEYWORDS.map((k) => ({
    id: `kotlinKeyword:${k.token}`,
    category: 'kotlinKeyword' as const,
    token: k.token,
    title: k.title,
    summary: k.summary,
    tip: k.tip,
    pitfall: k.pitfall,
    example: k.example,
  })),
  ...THREAD_STATES.map((s) => ({
    id: `threadState:${s.token}`,
    category: 'threadState' as const,
    token: s.token,
    title: s.title,
    summary: s.summary,
    tip: s.tip,
    pitfall: s.pitfall,
    example: s.example,
  })),
  ...JVM_MEMORY_AREAS.map((m) => ({
    id: `jvmMemory:${m.token}`,
    category: 'jvmMemory' as const,
    token: m.token,
    title: m.title,
    summary: m.summary,
    tip: m.tip,
    pitfall: m.pitfall,
    example: m.example,
  })),
];

const JVM_FLAG_LOOKUP = new Map<string, HelpTopicEntry>();
for (const raw of JVM_FLAGS) {
  const entry = ALL_HELP_TOPICS.find((t) => t.id === `jvmFlag:${raw.token}`)!;
  JVM_FLAG_LOOKUP.set(raw.token.toLowerCase(), entry);
  for (const alias of raw.aliases ?? []) {
    JVM_FLAG_LOOKUP.set(alias.toLowerCase(), entry);
  }
}

const JAVA_KW_LOOKUP = new Map<string, HelpTopicEntry>(
  ALL_HELP_TOPICS.filter((t) => t.category === 'javaKeyword').map((t) => [t.token, t])
);

const KOTLIN_KW_LOOKUP = new Map<string, HelpTopicEntry>(
  ALL_HELP_TOPICS.filter((t) => t.category === 'kotlinKeyword').map((t) => [t.token, t])
);

const THREAD_STATE_LOOKUP = new Map<string, HelpTopicEntry>(
  ALL_HELP_TOPICS.filter((t) => t.category === 'threadState').map((t) => [t.token.toUpperCase(), t])
);

export function getHelpTopicById(id: string): HelpTopicEntry | undefined {
  return ALL_HELP_TOPICS.find((t) => t.id === id);
}

export function lookupThreadStateHelp(state: string): HelpTopicEntry | undefined {
  return THREAD_STATE_LOOKUP.get(state.trim().toUpperCase());
}

/**
 * Returns a serializable lookup map of JVM Thread.State names -> HelpTopicEntry for the webview.
 */
export function buildWebviewThreadStateHelpMap(): Record<string, HelpTopicEntry> {
  const out: Record<string, HelpTopicEntry> = {};
  for (const [k, v] of THREAD_STATE_LOOKUP.entries()) {
    out[k] = v;
  }
  return out;
}

export function buildWebviewJvmMemoryHelpMap(): Record<string, HelpTopicEntry> {
  const out: Record<string, HelpTopicEntry> = {};
  for (const t of ALL_HELP_TOPICS) {
    if (t.category === 'jvmMemory') out[t.token] = t;
  }
  return out;
}

/**
 * Looks up educational help for any JVM flag syntax:
 * `-Xmx512m`, `-XX:+UseG1GC`, `-XX:-UseCompressedOops`, `-XX:MaxRAMPercentage=75.0`, `-Djdk.tracePinnedThreads=short`, or bare `MaxHeapSize`.
 */
export function lookupJvmFlagHelp(rawFlag: string): HelpTopicEntry | undefined {
  const cleaned = rawFlag.trim();
  if (!cleaned) return undefined;

  // -Xmx512m / -Xms256m / -Xss512k
  const xmM = cleaned.match(/^-?(Xm[xs]|Xss)(?:[0-9]+[kKmMgG]?)?$/);
  if (xmM) {
    return JVM_FLAG_LOOKUP.get(xmM[1].toLowerCase());
  }

  // -XX:+Flag / -XX:-Flag / -XX:Flag=value
  const xxM = cleaned.match(/^(?:-XX:)?[+-]?([A-Za-z0-9_]+)(?:=.*)?$/);
  if (xxM) {
    const found = JVM_FLAG_LOOKUP.get(xxM[1].toLowerCase());
    if (found) return found;
  }

  // -Djdk.tracePinnedThreads=...
  if (/jdk\.tracePinnedThreads/i.test(cleaned)) {
    return JVM_FLAG_LOOKUP.get('tracepinnedthreads');
  }

  return undefined;
}

/**
 * Returns a serializable lookup map of normalized JVM flag keys -> HelpTopicEntry for the JVM webview panel.
 */
export function buildWebviewJvmFlagHelpMap(): Record<string, HelpTopicEntry> {
  const out: Record<string, HelpTopicEntry> = {};
  for (const [k, v] of JVM_FLAG_LOOKUP.entries()) {
    out[k] = v;
  }
  return out;
}

function isInsideSingleLineCommentOrString(line: string, col: number): boolean {
  // Leading Javadoc / block-comment continuation line (e.g. ` * Returns the final value`)
  if (/^\s*\*(?:\s|$|\/)/.test(line)) {
    return true;
  }
  let inDouble = false;
  let inSingle = false;
  let inBlock = false;
  const limit = Math.min(col, line.length);
  for (let i = 0; i < limit; i++) {
    const ch = line[i];
    if (inBlock) {
      if (ch === '*' && line[i + 1] === '/') {
        inBlock = false;
        i++;
      }
      continue;
    }
    if (ch === '\\' && (inDouble || inSingle)) {
      i++;
      continue;
    }
    if (!inDouble && !inSingle) {
      if (ch === '/' && line[i + 1] === '/') return true;
      if (ch === '/' && line[i + 1] === '*') {
        inBlock = true;
        i++;
        continue;
      }
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
  }
  return inDouble || inSingle || inBlock;
}

export function isPositionInsideCommentOrString(
  lines: string[],
  targetLine: number,
  targetCol: number
): boolean {
  return isInsideDocumentCommentOrString(lines, targetLine, targetCol);
}

function isInsideDocumentCommentOrString(
  lines: string[],
  targetLine: number,
  targetCol: number
): boolean {
  let inBlockComment = false;
  let inTextBlock = false;

  for (let lineIdx = 0; lineIdx <= targetLine && lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const limit = lineIdx === targetLine ? Math.min(targetCol, line.length) : line.length;
    let inDouble = false;
    let inSingle = false;

    for (let i = 0; i < limit; i++) {
      const ch = line[i];

      if (inBlockComment) {
        if (ch === '*' && line[i + 1] === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }

      if (inTextBlock) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '"' && line[i + 1] === '"' && line[i + 2] === '"') {
          inTextBlock = false;
          i += 2;
        }
        continue;
      }

      if (inDouble || inSingle) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (inDouble && ch === '"') inDouble = false;
        else if (inSingle && ch === "'") inSingle = false;
        continue;
      }

      if (ch === '/' && line[i + 1] === '/') {
        if (lineIdx === targetLine) return true;
        break;
      }
      if (ch === '/' && line[i + 1] === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === '"' && line[i + 1] === '"' && line[i + 2] === '"') {
        inTextBlock = true;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      }
    }

    if (lineIdx === targetLine) {
      return inBlockComment || inTextBlock || inDouble || inSingle;
    }
  }

  return false;
}

function extractBalancedParenExpr(source: string, openParenIdx: number): string | undefined {
  if (source[openParenIdx] !== '(') return undefined;
  let depth = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = openParenIdx; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\\' && (inDouble || inSingle)) {
      i++;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (inDouble || inSingle) continue;
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return source
          .slice(openParenIdx + 1, i)
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
  }
  return undefined;
}

export interface HelpMatchContext {
  documentLines?: string[];
  lineIndex?: number;
}

function getSurroundingLinesText(
  lineText: string,
  endCol: number,
  context?: HelpMatchContext
): { before: string; after: string } {
  const beforeOnLine = lineText.slice(0, endCol);
  const afterOnLine = lineText.slice(endCol);
  if (!context?.documentLines || context.lineIndex === undefined) {
    return { before: beforeOnLine, after: afterOnLine };
  }
  const prevLine = context.lineIndex > 0 ? context.documentLines[context.lineIndex - 1] : '';
  const nextLine =
    context.lineIndex + 1 < context.documentLines.length
      ? context.documentLines[context.lineIndex + 1]
      : '';
  return {
    before: `${prevLine}\n${beforeOnLine}`,
    after: `${afterOnLine}\n${nextLine}`,
  };
}

function isJavaContextualKeywordValid(
  word: string,
  lineText: string,
  start: number,
  end: number,
  context?: HelpMatchContext
): boolean {
  const before = lineText.slice(0, start);
  const after = lineText.slice(end);
  const afterTrimmed = after.trimStart();

  if (word === 'when') {
    const prevLine =
      context?.documentLines && context.lineIndex && context.lineIndex > 0
        ? context.documentLines[context.lineIndex - 1]
        : '';
    return /\bcase\b/.test(before) || /\bcase\b/.test(prevLine);
  }
  if (word === 'permits') {
    const prevLine =
      context?.documentLines && context.lineIndex && context.lineIndex > 0
        ? context.documentLines[context.lineIndex - 1]
        : '';
    return /\b(?:class|interface|sealed|extends|implements)\b/.test(`${prevLine} ${before}`);
  }
  if (word === 'record') {
    // Must declare a record type: `record Name(...)` or `record Name<T>(...)`
    return /^[A-Za-z_$][A-Za-z0-9_$]*\s*(?:<|\()/.test(afterTrimmed);
  }
  if (word === 'var') {
    // Must declare a local variable: `var name` (not `var =`, `var)`, `var;`, `var.`)
    return /^[A-Za-z_$][A-Za-z0-9_$]*\b/.test(afterTrimmed);
  }
  if (word === 'yield') {
    // Exclude method call `yield()` or assignment `yield =`
    return !/^(?:\(|=|;|,|\)|\.)/.test(afterTrimmed) && afterTrimmed.length > 0;
  }
  return true;
}

function resolveJavaKeywordContext(
  base: HelpTopicEntry,
  lineText: string,
  start: number,
  end: number,
  context?: HelpMatchContext
): HelpTopicEntry {
  const beforeOnLine = lineText.slice(0, start);
  const afterOnLine = lineText.slice(end);
  const afterTrimmed = afterOnLine.trimStart();

  if (base.token === 'synchronized') {
    const { after } = getSurroundingLinesText(lineText, end, context);
    const afterFullTrimmed = after.trimStart();
    if (afterFullTrimmed.startsWith('(')) {
      const expr = extractBalancedParenExpr(afterFullTrimmed, 0);
      if (expr) {
        if (expr === 'this' || /^[A-Za-z_$][A-Za-z0-9_$]*\.this$/.test(expr)) {
          return {
            ...base,
            title: `synchronized (${expr}) — Instance Monitor Lock`,
            summary: `Acquires the monitor lock on \`${expr}\` (the current object instance) for this block, providing mutual exclusion and happens-before memory visibility.`,
            tip: 'Prefer a `private final Object lock = new Object();` field over locking on `this` so external callers holding a reference to this instance cannot accidentally contend on the same monitor.',
            pitfall: 'On JDK 21–23 Virtual Threads, blocking I/O inside `synchronized` pins the carrier OS thread (fixed in JDK 24 via JEP 491). Prefer `ReentrantLock` around blocking I/O on JDK 21–23.',
          };
        }
        if (/\.class$/.test(expr)) {
          return {
            ...base,
            title: `synchronized (${expr}) — Class-Level Monitor Lock`,
            summary: `Acquires the class-level monitor lock on \`${expr}\`, shared across all instances in the same ClassLoader.`,
            tip: 'Use a `private static final Object LOCK = new Object();` field for class-wide locking without exposing the public `Class` monitor to unrelated code.',
            pitfall: 'Serializes all instances globally and pins JDK 21–23 Virtual Thread carriers on blocking I/O (fixed in JDK 24 via JEP 491).',
          };
        }
        return {
          ...base,
          title: `synchronized (${expr}) — Object Monitor Lock`,
          summary: `Acquires the monitor lock on the lock object \`${expr}\` (NOT on \`this\` or the enclosing class), providing mutual exclusion and happens-before memory visibility across threads sharing that object.`,
          tip: `Keep \`${expr}\` declared \`private final\` and never reassign it — reassigning a lock field breaks mutual exclusion. Never lock on \`String\` literals, boxed primitives (\`Integer\`), or value-based classes.`,
          pitfall: 'On JDK 21–23 Virtual Threads, blocking I/O inside `synchronized` pins the carrier OS thread (fixed in JDK 24 via JEP 491). Prefer `ReentrantLock` around blocking I/O on JDK 21–23.',
        };
      }
    }

    // Method modifier form: check whether `static` is part of the same method header
    const prevLine =
      context?.documentLines && context.lineIndex && context.lineIndex > 0
        ? context.documentLines[context.lineIndex - 1]
        : '';
    const prevModHeader = /^\s*(?:(?:public|protected|private|static|final|strictfp|native|abstract)\s+)*$/.test(
      prevLine
    )
      ? prevLine
      : '';
    const methodModsBefore = `${prevModHeader} ${beforeOnLine}`;
    const methodModsAfter = afterOnLine.split(/[({;=]/)[0] ?? '';
    const isStaticMethod = /\bstatic\b/.test(methodModsBefore) || /^\s*(?:(?:public|protected|private|final|strictfp|native)\s+)*static\b/.test(methodModsAfter);

    if (isStaticMethod) {
      return {
        ...base,
        title: 'static synchronized — Class-Level Monitor Lock',
        summary: 'Acquires the class-level monitor lock on the enclosing `Class` object for the entire method body, serializing calls across all instances in the ClassLoader.',
        tip: 'To narrow lock scope and avoid exposing the public `Class` monitor, use `synchronized (STATIC_LOCK)` with a `private static final Object` field.',
        pitfall: 'Contends with every other `static synchronized` method on this class, and pins JDK 21–23 Virtual Thread carriers on blocking I/O (fixed in JDK 24 via JEP 491).',
      };
    }

    return {
      ...base,
      title: 'synchronized — Instance Method Monitor Lock',
      summary: 'Acquires the monitor lock on `this` (the current object instance) for the entire method body, providing mutual exclusion and happens-before memory visibility.',
      tip: 'To narrow lock scope or prevent external callers from contending on `this`, use a `synchronized (lock)` block with a `private final Object` field.',
      pitfall: 'Contends with every other instance `synchronized` method on `this`, and pins JDK 21–23 Virtual Thread carriers on blocking I/O (fixed in JDK 24 via JEP 491).',
    };
  }

  if (base.token === 'static') {
    if (/\bimport\s+$/.test(beforeOnLine)) {
      return {
        ...base,
        title: 'import static (Static Member Import)',
        summary: 'Imports static methods, fields, or enum constants so they can be referenced directly without qualifying with the class name.',
        tip: 'Great for JUnit assertions (`assertEquals`), Mockito (`when`, `verify`), and `Collectors` — prefer explicit imports over `.*` in large files.',
        pitfall: undefined,
      };
    }
    if (afterTrimmed.startsWith('{')) {
      return {
        ...base,
        title: 'static { ... } (Static Initializer Block)',
        summary: 'Executes once when the JVM initializes the class (in declaration order with static field initializers), before any instance is created or static method runs.',
        tip: undefined,
        pitfall: 'An uncaught exception inside a static initializer throws `ExceptionInInitializerError` and permanently marks the class unusable in that ClassLoader.',
      };
    }
    if (/^(?:(?:final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record)\b/.test(afterTrimmed)) {
      return {
        ...base,
        title: 'static (Static Nested Type)',
        summary: 'Declares a nested class/interface/enum/record that does NOT hold an implicit reference to an enclosing outer-class instance.',
        tip: 'Prefer `static class` over non-static inner classes whenever outer instance fields are not needed — it avoids accidental outer-object memory leaks.',
        pitfall: undefined,
      };
    }
  }

  if (base.token === 'final') {
    if (/^(?:(?:sealed|non-sealed|strictfp)\s+)*(?:class|record)\b/.test(afterTrimmed)) {
      return {
        ...base,
        title: 'final class (Non-Subclassable Class)',
        summary: 'Prevents any other class from extending this class.',
        tip: 'Useful for immutable value types and security-sensitive classes.',
        pitfall: 'Avoid `final` on Spring `@Service`, `@Configuration`, or `@Transactional` classes because CGLIB proxies must subclass them at runtime.',
      };
    }
    const beforeAssign = afterOnLine.split(/[=;]/)[0] ?? '';
    if (
      !/\b(?:class|record|interface|enum)\b/.test(afterOnLine) &&
      /[A-Za-z0-9_>\]]\s+[A-Za-z_$][A-Za-z0-9_$]*\s*\(/.test(beforeAssign) &&
      !beforeOnLine.includes('(')
    ) {
      return {
        ...base,
        title: 'final method (Non-Overridable Method)',
        summary: 'Prevents subclasses from overriding this method.',
        tip: undefined,
        pitfall: 'Spring AOP (`@Transactional`, `@Async`, `@Cacheable`) cannot intercept `final` methods via CGLIB proxies — the annotation will silently not run.',
      };
    }
    return {
      ...base,
      title: 'final (Single-Assignment Variable / Field)',
      summary: 'Ensures the variable, parameter, or field is assigned only once. For `final` fields, the Java Memory Model also guarantees safe publication after construction completes.',
      tip: 'In Spring beans, `private final` fields enable clean constructor DI and safe publication across threads.',
      pitfall: '`final` freezes the **reference**, not the object’s internal contents — a `final List<String>` can still be mutated unless wrapped in `List.of()` / `List.copyOf()`.',
    };
  }

  if (base.token === 'default') {
    if (/^(?::|->)/.test(afterTrimmed)) {
      return {
        ...base,
        title: 'default (Switch Fallback Branch)',
        summary: 'Fallback branch in a `switch` statement or expression executed when no `case` matches.',
        tip: 'When switching over a `sealed` hierarchy or complete `enum` in Java 21+, omitting `default` lets the compiler flag missing cases if a new subtype is added later.',
      };
    }
    if (/\)\s*$/.test(beforeOnLine)) {
      return {
        ...base,
        title: 'default (Annotation Attribute Default Value)',
        summary: 'Specifies a compile-time constant default value for an `@interface` annotation attribute so callers can omit it.',
      };
    }
    return {
      ...base,
      title: 'default (Interface Default Method)',
      summary: 'Provides a concrete method implementation directly inside an `interface` without breaking existing implementing classes.',
      pitfall: 'If a class implements two interfaces with conflicting `default` methods of the same signature, it must explicitly override the method to disambiguate.',
    };
  }

  if (base.token === 'try') {
    if (afterTrimmed.startsWith('(')) {
      return {
        ...base,
        title: 'try-with-resources (Automatic Resource Cleanup)',
        summary: 'Automatically closes every declared `AutoCloseable` resource in reverse declaration order when the block exits — even if an exception is thrown.',
        tip: 'If both the body and `close()` throw, the body exception is propagated and the close exception is attached via `getSuppressed()`.',
      };
    }
  }

  if (base.token === 'this') {
    if (afterTrimmed.startsWith('(')) {
      return {
        ...base,
        title: 'this(...) (Constructor Chaining)',
        summary: 'Delegates initialization to another overloaded constructor in the same class.',
        pitfall: undefined,
      };
    }
  }

  if (base.token === 'super') {
    if (afterTrimmed.startsWith('(')) {
      return {
        ...base,
        title: 'super(...) (Superclass Constructor Call)',
        summary: 'Invokes a constructor of the immediate superclass (the compiler inserts `super()` implicitly when omitted).',
      };
    }
    if (afterTrimmed.startsWith('.')) {
      return {
        ...base,
        title: 'super (Superclass Member Reference)',
        summary: 'Accesses an overridden method or hidden field from the immediate superclass (or `InterfaceName.super.method()` for a specific interface default method).',
      };
    }
  }

  return base;
}

/**
 * Detects a JVM flag (in any file) or a Java/Kotlin reserved keyword under `charPos` on `lineText`.
 */
export function matchHelpTopicAtPosition(
  lineText: string,
  charPos: number,
  languageId: string,
  context?: HelpMatchContext
): { topic: HelpTopicEntry; startCol: number; endCol: number } | undefined {
  if (charPos < 0 || charPos > lineText.length) return undefined;

  // 1. Check JVM flags anywhere on the line (Dockerfiles, pom.xml, gradle, compose, scripts, Java/Kotlin)
  const flagRe = /(?:-(?:XX:[+-]?[A-Za-z0-9_]+(?:=[^\s"',;)]+)?|Xm[xs][0-9]+[kKmMgG]?|Xss[0-9]+[kKmMgG]?|Djdk\.tracePinnedThreads(?:=[^\s"',;)]+)?))/g;
  let m: RegExpExecArray | null;
  while ((m = flagRe.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (charPos >= start && charPos <= end) {
      const topic = lookupJvmFlagHelp(m[0]);
      if (topic) return { topic, startCol: start, endCol: end };
    }
  }

  // 2. Check JVM Thread.State tokens (in Java/Kotlin code like Thread.State.BLOCKED AND in opened thread dump/log files)
  const stateRe = /\b(RUNNABLE|TIMED_WAITING|WAITING|BLOCKED|TERMINATED)\b/g;
  let sm: RegExpExecArray | null;
  while ((sm = stateRe.exec(lineText)) !== null) {
    const start = sm.index;
    const end = start + sm[0].length;
    if (charPos >= start && charPos <= end) {
      const topic = THREAD_STATE_LOOKUP.get(sm[1]);
      if (topic) return { topic, startCol: start, endCol: end };
    }
  }

  // 3. Check Java / Kotlin reserved keywords (only in Java/Kotlin files and outside strings/comments)
  if (languageId !== 'java' && languageId !== 'kotlin') return undefined;
  const inCommentOrString =
    context?.documentLines && context.lineIndex !== undefined
      ? isInsideDocumentCommentOrString(context.documentLines, context.lineIndex, charPos)
      : isInsideSingleLineCommentOrString(lineText, charPos);
  if (inCommentOrString) return undefined;

  // Expand identifier token (`[A-Za-z0-9_]`), then special-case Java's hyphenated `non-sealed`
  const isIdentChar = (c: string | undefined) => Boolean(c && /[A-Za-z0-9_]/.test(c));
  let start = charPos;
  let end = charPos;
  if (languageId === 'java' && lineText[charPos] === '-') {
    if (
      lineText.slice(charPos - 3, charPos) === 'non' &&
      !isIdentChar(lineText[charPos - 4]) &&
      lineText.slice(charPos + 1, charPos + 7) === 'sealed' &&
      !isIdentChar(lineText[charPos + 7])
    ) {
      start = charPos - 3;
      end = charPos + 7;
    } else {
      return undefined;
    }
  } else {
    while (start > 0 && isIdentChar(lineText[start - 1])) start--;
    while (end < lineText.length && isIdentChar(lineText[end])) end++;
    if (start === end) return undefined;

    if (languageId === 'java') {
      const baseWord = lineText.slice(start, end);
      if (
        baseWord === 'non' &&
        lineText.slice(end, end + 7) === '-sealed' &&
        !isIdentChar(lineText[end + 7])
      ) {
        end += 7;
      } else if (
        baseWord === 'sealed' &&
        start >= 4 &&
        lineText.slice(start - 4, start) === 'non-' &&
        !isIdentChar(lineText[start - 5])
      ) {
        start -= 4;
      }
    }
  }

  // Ignore annotations (@Service) and member access (.class / foo.var)
  if (start > 0 && (lineText[start - 1] === '@' || lineText[start - 1] === '.')) {
    return undefined;
  }

  const word = lineText.slice(start, end);
  const rawTopic = languageId === 'kotlin' ? KOTLIN_KW_LOOKUP.get(word) : JAVA_KW_LOOKUP.get(word);
  if (!rawTopic) return undefined;

  if (languageId === 'java') {
    if (!isJavaContextualKeywordValid(word, lineText, start, end, context)) {
      return undefined;
    }
    const topic = resolveJavaKeywordContext(rawTopic, lineText, start, end, context);
    return { topic, startCol: start, endCol: end };
  }

  return { topic: rawTopic, startCol: start, endCol: end };
}
