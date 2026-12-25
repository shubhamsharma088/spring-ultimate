export type HelpTopicCategory =
  | 'jvmFlag'
  | 'javaKeyword'
  | 'kotlinKeyword'
  | 'threadState'
  | 'jvmMemory'
  | 'javaGenerics';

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
    title: 'synchronized (Intrinsic Monitor Lock)',
    summary: 'Acquires a mutual-exclusion monitor lock on `this` (instance method), the `Class` object (static method), or a lock object, providing both atomicity and visibility.',
    pitfall: 'On JDK 21–23 Virtual Threads, blocking I/O inside `synchronized` pins the carrier OS thread! Prefer `ReentrantLock` around I/O or lock-free structures.',
  },
  {
    token: 'transient',
    title: 'transient (Exclude from Java Serialization)',
    summary: 'Prevents a field from being serialized by Java `ObjectOutputStream` (and ignored by JPA/persistence frameworks when using `@Transient`).',
    pitfall: 'Jackson JSON serialization ignores the `transient` keyword unless configured — use `@JsonIgnore` for REST DTOs.',
  },
  {
    token: 'final',
    title: 'final (Immutability / Non-Overridable)',
    summary: 'On a field/variable: assigned once. On a method: cannot be overridden. On a class: cannot be subclassed.',
    tip: 'In Spring beans, `private final` fields enable clean constructor DI and safe publication across threads.',
    pitfall: 'Avoid `final` on Spring `@Service` classes or `@Transactional`/`@Async` methods because CGLIB proxies subclass them at runtime.',
  },
  {
    token: 'static',
    title: 'static (Class-Level Member)',
    summary: 'Belongs to the class itself rather than any object instance — shared across the entire ClassLoader.',
    pitfall: 'Mutable `static` fields in Spring singletons cause cross-request data leaks and thread-safety bugs.',
  },
  {
    token: 'record',
    title: 'record (Java 16+ Immutable Data Carrier)',
    summary: 'Concise immutable class that auto-generates canonical constructor, accessor methods, `equals()`, `hashCode()`, and `toString()`.',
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
  },
  {
    token: 'yield',
    title: 'yield (Switch Expression Return Value)',
    summary: 'Produces the resulting value from a multi-statement block inside a Java 14+ `switch` expression.',
  },
  {
    token: 'default',
    title: 'default (Interface Default Method / Switch Fallback)',
    summary: 'In interfaces: provides a concrete method implementation without breaking existing implementers. In `switch`: fallback branch.',
  },
  {
    token: 'abstract',
    title: 'abstract (Incomplete Base Class or Method)',
    summary: 'Declares a class that cannot be instantiated directly or a method that subclasses must implement.',
  },
  {
    token: 'interface',
    title: 'interface (Contract / Pure Abstraction)',
    summary: 'Defines a behavioral contract supporting multiple implementation, default/static methods, and functional SAM lambdas.',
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
    summary: 'Tests whether an object is an instance of a type (always `false` for `null`). Java 16+ supports pattern bindings like `if (obj instanceof Order o)`.',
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
  },
  {
    token: 'assert',
    title: 'assert (Runtime Invariant Check)',
    summary: 'Evaluates a boolean invariant and throws `AssertionError` ONLY when the JVM runs with `-ea` (`-enableassertions`).',
    pitfall: 'Disabled by default in production JVMs — never use `assert` for input validation or side-effecting expressions.',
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
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < Math.min(col, line.length); i++) {
    const ch = line[i];
    if (ch === '\\' && (inDouble || inSingle)) {
      i++;
      continue;
    }
    if (!inDouble && !inSingle && ch === '/' && line[i + 1] === '/') {
      return true;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
  }
  return inDouble || inSingle;
}

/**
 * Detects a JVM flag (in any file) or a Java/Kotlin reserved keyword under `charPos` on `lineText`.
 */
export function matchHelpTopicAtPosition(
  lineText: string,
  charPos: number,
  languageId: string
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
  if (isInsideSingleLineCommentOrString(lineText, charPos)) return undefined;

  // Expand token (including hyphen for Java's `non-sealed`)
  const isWordChar = (c: string | undefined) => Boolean(c && /[A-Za-z0-9_-]/.test(c));
  let start = charPos;
  let end = charPos;
  while (start > 0 && isWordChar(lineText[start - 1])) start--;
  while (end < lineText.length && isWordChar(lineText[end])) end++;
  if (start === end) return undefined;

  // Ignore annotations (@Service) and member access (.class / foo.var)
  if (start > 0 && (lineText[start - 1] === '@' || lineText[start - 1] === '.')) {
    return undefined;
  }

  const word = lineText.slice(start, end);
  const topic = languageId === 'kotlin' ? KOTLIN_KW_LOOKUP.get(word) : JAVA_KW_LOOKUP.get(word);
  if (!topic) return undefined;

  return { topic, startCol: start, endCol: end };
}
