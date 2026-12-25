/**
 * Interview Mastery Catalog, Workspace-Grounded Interview Question Generator,
 * Spring Bean Lifecycle & Request Pipeline Models, and JVM Internals Labs.
 * Pure TypeScript (zero vscode dependency) for deterministic unit testing.
 */

export type InterviewCategoryKey =
  | 'jmm-concurrency'
  | 'jvm-gc'
  | 'generics-types'
  | 'spring-ioc-aop'
  | 'tx-jpa'
  | 'security-web'
  | 'distributed-spring';

export interface InterviewQuestionCard {
  id: string;
  level: 'Senior' | 'Staff';
  category: InterviewCategoryKey;
  categoryLabel: string;
  title: string;
  question: string;
  runtimeContext?: string;
  wrongAnswer: string;
  staffAnswer: string;
  followUp: string;
  tags: string[];
  sourceRef?: {
    label: string;
    uri: string;
    line: number;
  };
}

export interface JvmInternalsLab {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  diagram: string;
  keyFacts: string[];
  interviewTrap: string;
  staffTakeaway: string;
}

export interface LifecycleStage {
  step: number;
  name: string;
  detail: string;
  cacheNote?: string;
  pitfall?: string;
}

export interface BeanLifecycleSummary {
  beanName: string;
  typeName: string;
  stereotype: string;
  proxyStrategy: string;
  hasCircularDep: boolean;
  uri: string;
  line: number;
  notes: string[];
}

export interface RequestPipelineStage {
  order: number;
  stage: string;
  layer: 'container' | 'dispatcher' | 'aop' | 'handler' | 'advice';
  description: string;
  exceptionHandling: string;
  workspaceComponents: Array<{ name: string; detail: string; uri?: string; line?: number }>;
}

export interface WorkspaceInterviewSnapshot {
  beans: Array<{
    typeName: string;
    beanName: string;
    stereotype: string;
    uri: string;
    line: number;
    hasTransactional?: boolean;
    hasAsync?: boolean;
    hasSynchronized?: boolean;
    hasSelfInvocation?: boolean;
    isConfiguration?: boolean;
    proxyBeanMethodsFalse?: boolean;
  }>;
  cycles: string[][];
  entities: Array<{ name: string; uri: string; line: number; relationsCount: number }>;
  filters: Array<{ name: string; kind: string; uri: string; line: number }>;
  interceptors: Array<{ name: string; uri: string; line: number }>;
  advices: Array<{ name: string; uri: string; line: number }>;
  controllers: Array<{ name: string; endpointsCount: number; uri: string; line: number }>;
  locks: Array<{ enclosingClass: string; target: string; hasBlockingNearby: boolean; uri: string; line: number }>;
  txWarnings: Array<{ enclosingClass: string; methodName: string; detail: string; uri: string; line: number }>;
  virtualThreadsEnabled: boolean;
  isWebFlux: boolean;
}

export const INTERVIEW_CATEGORIES: Array<{ key: InterviewCategoryKey; label: string }> = [
  { key: 'jmm-concurrency', label: 'JMM & Concurrency' },
  { key: 'jvm-gc', label: 'GC & JVM Internals' },
  { key: 'generics-types', label: 'Generics & Type System' },
  { key: 'spring-ioc-aop', label: 'Spring IoC & AOP Proxies' },
  { key: 'tx-jpa', label: 'Transactions & JPA/Hibernate' },
  { key: 'security-web', label: 'Spring Security & Web Pipeline' },
  { key: 'distributed-spring', label: 'Distributed Spring & Messaging' },
];

export const CURATED_INTERVIEW_QUESTIONS: InterviewQuestionCard[] = [
  // ── JMM & Concurrency ──
  {
    id: 'qa:jmm-volatile-dcl',
    level: 'Senior',
    category: 'jmm-concurrency',
    categoryLabel: 'JMM & Concurrency',
    title: 'Why Double-Checked Locking Fails Without volatile',
    question: 'In a lazy singleton using Double-Checked Locking, why can another thread observe a half-constructed object if the instance field is not declared `volatile`?',
    wrongAnswer: '"Because without `volatile`, threads read a stale `null` from CPU cache and create two instances."',
    staffAnswer: '`instance = new Singleton()` is 3 steps: (1) allocate memory, (2) run constructor, (3) store reference into `instance`. The JIT/CPU can reorder (2) and (3), publishing a non-null pointer before fields are initialized. Marking `instance` `volatile` inserts a release/acquire happens-before fence preventing reordering across the write.',
    followUp: 'How does the Initialization-on-Demand Holder idiom (`private static class Holder`) avoid both `volatile` and `synchronized`?',
    tags: ['volatile', 'JMM', 'happens-before', 'reordering'],
  },
  {
    id: 'qa:jmm-vt-pinning',
    level: 'Staff',
    category: 'jmm-concurrency',
    categoryLabel: 'JMM & Concurrency',
    title: 'Virtual Threads Pinning & Carrier Starvation',
    question: 'You turned on `spring.threads.virtual.enabled=true` on JDK 21 and throughput collapsed under load. Why, and what changed in JDK 24?',
    wrongAnswer: '"Virtual threads are slower than platform threads when there are many requests."',
    staffAnswer: 'On JDK 21–23, blocking I/O inside a `synchronized` block or native JNI frame **pins** the Virtual Thread to its carrier OS thread (default ForkJoinPool size = CPU cores), preventing unmounting and starving the carrier pool. Diagnose with `-Djdk.tracePinnedThreads=short` or JFR `jdk.VirtualThreadPinned`, and replace `synchronized` around I/O with `ReentrantLock`. JEP 491 in JDK 24 eliminated `synchronized` pinning (though JNI pinning and lock serialization still apply).',
    followUp: 'Why should you use a `Semaphore` instead of a fixed thread pool to limit concurrency with Virtual Threads?',
    tags: ['Virtual Threads', 'synchronized', 'ReentrantLock', 'JEP 491'],
  },
  {
    id: 'qa:jmm-chm-internals',
    level: 'Senior',
    category: 'jmm-concurrency',
    categoryLabel: 'JMM & Concurrency',
    title: 'ConcurrentHashMap Internals & computeIfAbsent Deadlock',
    question: 'How does JDK 8+ `ConcurrentHashMap` achieve lock-free reads, why does it reject `null` keys/values, and how can `computeIfAbsent` deadlock?',
    wrongAnswer: '"It uses 16 segments like JDK 7 and locks on every get()."',
    staffAnswer: 'JDK 8+ removed `Segment` locking in favor of a `volatile Node[]` table with `volatile` `val`/`next` fields: `get()` is completely lock-free, empty-bin inserts use CAS, and collisions lock ONLY the head node of that single bin (`synchronized (f)`). `null` is forbidden so `get(k) == null` is unambiguous without extra locking. Calling `computeIfAbsent` recursively for a key hashing to the same bin throws `IllegalStateException("Recursive update")` or deadlocks across threads.',
    followUp: 'Why is `size()` only an estimate under concurrent updates, and how does `mappingCount()` / `CounterCell` work like `LongAdder`?',
    tags: ['ConcurrentHashMap', 'CAS', 'LongAdder', 'Lock Striping'],
  },
  {
    id: 'qa:jmm-threadlocal-leak',
    level: 'Senior',
    category: 'jmm-concurrency',
    categoryLabel: 'JMM & Concurrency',
    title: 'ThreadLocal Memory & Tenant Data Leaks in Tomcat',
    question: 'If `ThreadLocalMap` stores keys as `WeakReference<ThreadLocal<?>>`, why do `ThreadLocal` memory leaks STILL happen in Spring Boot?',
    wrongAnswer: '"Because WeakReferences are never garbage collected in Old Gen."',
    staffAnswer: 'Only the *key* is a `WeakReference` — the **value** in `Entry(WeakReference<ThreadLocal> k, Object v)` is a **strong reference**! When the `ThreadLocal` is GC’d, the entry becomes `(null, value)` and stays pinned inside the long-lived pooled Tomcat worker thread until that thread calls `get()`/`set()`/`remove()` or exits. Worse, before the key is GC’d, forgetting `remove()` in `finally` leaks User A’s context into User B’s request! Prefer `ScopedValue` on JDK 21+.',
    followUp: 'Why does `@Async` lose Spring Security’s `SecurityContextHolder` and SLF4J `MDC`, and how does `TaskDecorator` fix it?',
    tags: ['ThreadLocal', 'ScopedValue', 'WeakReference', 'Tomcat'],
  },
  {
    id: 'qa:jmm-cf-commonpool',
    level: 'Senior',
    category: 'jmm-concurrency',
    categoryLabel: 'JMM & Concurrency',
    title: 'CompletableFuture & parallelStream CommonPool Starvation',
    question: 'What happens when a Spring controller calls `CompletableFuture.supplyAsync(() -> restClient.get(...))` without passing an `Executor`?',
    wrongAnswer: '"Spring automatically runs it on the Tomcat request thread pool."',
    staffAnswer: 'Without an explicit `Executor`, `supplyAsync` (and `parallelStream()`) runs on `ForkJoinPool.commonPool()`, which defaults to `availableProcessors() - 1` threads. Blocking HTTP/DB I/O saturates all common-pool workers, starving unrelated async tasks across the entire JVM. Always pass a dedicated `TaskExecutor` or `Executors.newVirtualThreadPerTaskExecutor()`.',
    followUp: 'What is the exact thread-execution difference between `thenApply()` and `thenApplyAsync()`?',
    tags: ['CompletableFuture', 'ForkJoinPool', 'parallelStream'],
  },
  {
    id: 'qa:jmm-false-sharing',
    level: 'Staff',
    category: 'jmm-concurrency',
    categoryLabel: 'JMM & Concurrency',
    title: 'CPU Cache-Line False Sharing & LongAdder',
    question: 'Two threads increment two *independent* `volatile long` counters (`a` and `b`) in the same object, yet throughput scales negatively with core count. Why?',
    wrongAnswer: '"Because `volatile` acquires a global CPU bus lock across all variables."',
    staffAnswer: 'CPU caches load memory in 64-byte **cache lines** (MESI protocol). Because `a` and `b` sit adjacent on the same 64-byte cache line, writing `a` on Core 1 invalidates the entire line in Core 2’s L1 cache even though Core 2 only touches `b` (**False Sharing**). `LongAdder` solves this via `@Contended` padding on its striped `Cell` objects.',
    followUp: 'When would you still choose `AtomicLong` over `LongAdder`?',
    tags: ['False Sharing', 'LongAdder', 'L1 Cache', 'MESI'],
  },

  // ── GC & JVM Internals ──
  {
    id: 'qa:jvm-compressed-oops',
    level: 'Staff',
    category: 'jvm-gc',
    categoryLabel: 'GC & JVM Internals',
    title: 'The 32 GB Compressed OOPs Heap Cliff',
    question: 'Why can increasing `-Xmx` from `31g` to `33g` actually REDUCE the number of objects your JVM can hold and hurt CPU cache performance?',
    wrongAnswer: '"Because G1GC stops working above 32 GB."',
    staffAnswer: 'With `-XX:+UseCompressedOops` (on by default below ~32 GB), HotSpot encodes 64-bit object pointers as 32-bit offsets shifted left by 3 bits (8-byte object alignment → `2^32 × 8 = 32 GB` addressable). Crossing ~32 GB disables Compressed OOPs, doubling every object reference from 4 bytes to 8 bytes — inflating heap usage by ~20–30% and reducing CPU cache density. You typically need ~40–48 GB just to match a 31 GB heap’s effective capacity.',
    followUp: 'How does `-XX:ObjectAlignmentInBytes=16` extend Compressed OOPs to 64 GB, and what is the tradeoff?',
    tags: ['CompressedOops', 'Xmx', 'Memory Layout', 'HotSpot'],
  },
  {
    id: 'qa:jvm-g1-vs-zgc',
    level: 'Staff',
    category: 'jvm-gc',
    categoryLabel: 'GC & JVM Internals',
    title: 'G1GC vs Generational ZGC Internals',
    question: 'How does Generational ZGC achieve sub-millisecond GC pauses even on a 64 GB heap, whereas G1GC still has 50–200ms evacuation pauses?',
    wrongAnswer: '"ZGC never compacts the heap, so it doesn’t move objects."',
    staffAnswer: 'G1GC copies surviving objects out of regions during a **Stop-The-World** evacuation pause (bounded by `-XX:MaxGCPauseMillis`, tracked via Card Tables / Remembered Sets). ZGC performs marking AND **relocation/compaction concurrently** while application threads run, using **colored pointers** (metadata bits inside 64-bit references) and **load barriers** that transparently self-heal stale pointers on read. Generational ZGC (JDK 21+, default in JDK 23+) adds young/old generations to cut CPU & headroom overhead.',
    followUp: 'What is a G1GC **Humongous Allocation** (>50% of a region size) and why can it trigger premature Full GCs?',
    tags: ['G1GC', 'ZGC', 'Load Barriers', 'Humongous Objects'],
  },
  {
    id: 'qa:jvm-oomkill-container',
    level: 'Senior',
    category: 'jvm-gc',
    categoryLabel: 'GC & JVM Internals',
    title: 'Kubernetes Exit 137 OOMKill Despite Low Heap Usage',
    question: 'Your Spring Boot pod has a 1 GB memory limit and `-Xmx900m`. Grafana shows heap at 55%, yet Kubernetes keeps OOMKilling the pod (exit code 137). Why?',
    wrongAnswer: '"Linux misreports Java heap memory in containers."',
    staffAnswer: 'Container RSS = **Java Heap + Metaspace + Thread Stacks (`threads × -Xss`) + JIT CodeCache (up to 240 MB) + NIO Direct Buffers (Netty/WebFlux) + GC bitmaps + native glibc arenas**. Setting `-Xmx900m` in a 1 GB container leaves only 100 MB for all off-heap regions! Fix: use `-XX:MaxRAMPercentage=70.0`, cap `-XX:MaxMetaspaceSize` and `-XX:MaxDirectMemorySize`, and inspect off-heap growth via `-XX:NativeMemoryTracking=summary` + `jcmd VM.native_memory`.',
    followUp: 'Why is `-XX:+UseContainerSupport` critical, and what happens if both `-Xmx` and `-XX:MaxRAMPercentage` are passed?',
    tags: ['OOMKill', 'Metaspace', 'DirectMemory', 'NMT', 'Kubernetes'],
  },
  {
    id: 'qa:jvm-safepoint-ttsp',
    level: 'Staff',
    category: 'jvm-gc',
    categoryLabel: 'GC & JVM Internals',
    title: 'Safepoints & Time-To-Safepoint (TTSP) Latency Spikes',
    question: 'Your GC pause log shows a 5ms GC pause, yet your API p99 spiked by 400ms at the exact same instant. How can Time-To-Safepoint cause this?',
    wrongAnswer: '"The OS paused the entire machine for 400ms."',
    staffAnswer: 'Before a Stop-The-World operation (GC, thread dump, deoptimization) begins, EVERY Java thread must reach a **safepoint poll**. Until JDK 10+ Strip Mining, tight **counted `int` loops** omitted safepoint polls; similarly, memory-mapped file page faults or slow JNI calls can delay one thread for hundreds of milliseconds while all other threads sit frozen waiting for it (**TTSP**). Diagnose with `-Xlog:safepoint` / JFR `jdk.SafepointBegin`.',
    followUp: 'Why do `long` loops historically poll safepoints on every iteration while `int` loops didn’t?',
    tags: ['Safepoint', 'TTSP', 'JIT', 'Latency'],
  },
  {
    id: 'qa:jvm-classloader-errors',
    level: 'Senior',
    category: 'jvm-gc',
    categoryLabel: 'GC & JVM Internals',
    title: 'ClassNotFoundException vs NoClassDefFoundError',
    question: 'Explain the exact difference between `ClassNotFoundException` and `NoClassDefFoundError`, and how Parent Delegation works in ClassLoaders.',
    wrongAnswer: '"They are basically the same error thrown by different JDK versions."',
    staffAnswer: '`ClassNotFoundException` is a checked `Exception` thrown when code explicitly asks to load a class by name (`Class.forName`) and it isn’t on the classpath. `NoClassDefFoundError` is a linkage `Error` thrown when a class WAS present at compile time, but is missing at runtime — OR its `static {}` initializer previously threw `ExceptionInInitializerError`, permanently poisoning the class! ClassLoaders delegate upward (`Application → Platform → Bootstrap`) first so core JDK classes cannot be spoofed.',
    followUp: 'How does Spring Boot’s fat-JAR `LaunchedClassLoader` load nested JARs inside `BOOT-INF/lib`?',
    tags: ['ClassLoader', 'NoClassDefFoundError', 'Metaspace'],
  },

  // ── Generics & Type System ──
  {
    id: 'qa:gen-pecs-erasure',
    level: 'Senior',
    category: 'generics-types',
    categoryLabel: 'Generics & Type System',
    title: 'PECS, Invariance & Why You Cannot Add to List<? extends Number>',
    question: 'Why is `List<Integer>` NOT a subtype of `List<Number>`, and why does `list.add(1)` fail to compile on `List<? extends Number>`?',
    wrongAnswer: '"Because Java doesn’t support polymorphism inside collections."',
    staffAnswer: 'Java generics are **invariant** (unlike arrays, which are covariant and throw `ArrayStoreException` at runtime!). If `List<Integer>` were assignable to `List<Number>`, you could insert a `Double` into an `Integer` list. With `List<? extends Number>` (**Producer Extends**), the runtime list might be `List<Double>` or `List<BigDecimal>`, so reading as `Number` is safe, while adding anything except `null` is forbidden. Use `List<? super Integer>` (**Consumer Super**) when writing `Integer`s.',
    followUp: 'What is a **bridge method** generated by `javac` due to Type Erasure, and how does Jackson `TypeReference<List<Order>>` recover erased generic types at runtime?',
    tags: ['Generics', 'PECS', 'Type Erasure', 'Bridge Method'],
  },
  {
    id: 'qa:gen-equals-hashmap',
    level: 'Senior',
    category: 'generics-types',
    categoryLabel: 'Generics & Type System',
    title: 'HashMap Treeification, Mutable Keys & BigDecimal.equals()',
    question: 'What happens in a `HashMap` if 10 distinct keys collide on the same hash bucket, or if a key’s field is mutated after `put()`?',
    wrongAnswer: '"HashMap always uses a linked list so lookups become O(n), and mutating a key auto-updates its bucket."',
    staffAnswer: 'Since JDK 8, once a bucket exceeds `TREEIFY_THRESHOLD = 8` (and table capacity ≥ 64), `HashMap` converts that bucket from a linked list (`O(n)`) into a **Red-Black Tree** (`O(log n)`). If you mutate a key’s `hashCode`-relevant field after insertion, `get(key)` hashes to a different bucket — the old entry becomes an unreachable memory leak! Also remember: `new BigDecimal("1.0").equals(new BigDecimal("1.00"))` is `false` (scale differs) — use `compareTo() == 0` or `TreeMap`!',
    followUp: 'Why does `HashMap` keep its bucket array size strictly a power of 2 (`(n - 1) & hash`)?',
    tags: ['HashMap', 'hashCode', 'equals', 'BigDecimal'],
  },

  // ── Spring IoC & AOP Proxies ──
  {
    id: 'qa:spring-3level-cache',
    level: 'Staff',
    category: 'spring-ioc-aop',
    categoryLabel: 'Spring IoC & AOP Proxies',
    title: 'Spring’s 3-Level Singleton Cache & Circular Dependencies',
    question: 'How does Spring’s 3-level cache resolve circular dependencies, why do you need 3 maps instead of 2, and why can’t it break constructor cycles?',
    wrongAnswer: '"Spring creates both beans lazily on first method call."',
    staffAnswer: '`DefaultSingletonBeanRegistry` holds 3 maps: (1) `singletonObjects` (fully initialized beans), (2) `earlySingletonObjects` (raw or early-proxied beans), (3) `singletonFactories` (`ObjectFactory` lambdas). Level 3 is needed specifically for **AOP**: when Bean A needs Bean B which needs Bean A, Level 3’s factory invokes `SmartInstantiationAwareBeanPostProcessor.getEarlyBeanReference()` ONLY on cycle demand so B receives A’s **AOP proxy** (not the raw target), then caches it in Level 2. Constructor injection fails because A cannot even be instantiated before B is resolved.',
    followUp: 'Why did Spring Boot 2.6 disable circular references by default, and how do `@Lazy` or event decoupling fix them?',
    tags: ['Bean Lifecycle', '3-Level Cache', 'Circular Dependency', 'AOP'],
  },
  {
    id: 'qa:spring-aop-self-invocation',
    level: 'Senior',
    category: 'spring-ioc-aop',
    categoryLabel: 'Spring IoC & AOP Proxies',
    title: 'Spring AOP Self-Invocation Trap & JDK Proxy vs CGLIB',
    question: 'Why does calling `this.saveWithTx()` inside the same `@Service` silently skip `@Transactional`, `@Async`, and `@Cacheable`?',
    wrongAnswer: '"Because `@Transactional` only works on methods called from a `@RestController`."',
    staffAnswer: 'Spring AOP wraps beans in a **runtime proxy** (CGLIB subclass by default in Spring Boot, or JDK Dynamic Proxy for interfaces). External callers hit the proxy, which runs advice (begin TX / submit async / check cache) before delegating to the target. Inside the target, `this` is the **unwrapped real instance**, bypassing the proxy completely! Fix: extract the `@Transactional`/`@Async` method into a separate bean, inject `TransactionTemplate`, or enable AspectJ compile/load-time weaving.',
    followUp: 'Why can CGLIB NOT proxy `final` classes or `final`/`private` methods?',
    tags: ['AOP', 'CGLIB', 'JDK Proxy', 'Self-Invocation'],
  },
  {
    id: 'qa:spring-config-full-vs-lite',
    level: 'Senior',
    category: 'spring-ioc-aop',
    categoryLabel: 'Spring IoC & AOP Proxies',
    title: '@Configuration Full Mode vs Lite Mode (proxyBeanMethods)',
    question: 'What is the runtime difference between `@Bean` methods inside `@Configuration` vs `@Configuration(proxyBeanMethods = false)` or `@Component`?',
    wrongAnswer: '"There is no difference; `@Configuration` is just a marker alias for `@Component`."',
    staffAnswer: 'In **Full Mode** (`proxyBeanMethods = true`, default on `@Configuration`), Spring enhances the class with a CGLIB proxy (`ConfigurationClassEnhancer`) so calling `otherBean()` inside another `@Bean` method intercepts the call and returns the **cached singleton**. In **Lite Mode** (`proxyBeanMethods = false` or `@Bean` inside `@Component`), there is NO CGLIB interception — direct `otherBean()` calls instantiate a brand-new object every time! Always pass sibling beans as `@Bean` method parameters in Lite Mode.',
    followUp: 'Why does Spring Boot AutoConfiguration use `proxyBeanMethods = false` everywhere?',
    tags: ['@Configuration', 'proxyBeanMethods', 'CGLIB', '@Bean'],
  },
  {
    id: 'qa:spring-scope-mismatch',
    level: 'Senior',
    category: 'spring-ioc-aop',
    categoryLabel: 'Spring IoC & AOP Proxies',
    title: 'Injecting Prototype / Request-Scoped Beans Into a Singleton',
    question: 'You annotate `OrderContext` with `@Scope("prototype")` and constructor-inject it into a singleton `OrderService`. How many `OrderContext` instances are created across 10,000 requests?',
    wrongAnswer: '"10,000 instances — Spring creates a new prototype on every method call."',
    staffAnswer: '**Exactly ONE!** Dependency injection runs once when the singleton `OrderService` is constructed, pinning that single `OrderContext` forever (and causing cross-request race conditions!). Fixes: inject `ObjectProvider<OrderContext>` (`provider.getObject()`), use `@Lookup`, or set `@Scope(value = "prototype", proxyMode = ScopedProxyMode.TARGET_CLASS)`. Also remember: Spring does NOT call `@PreDestroy` on prototype beans.',
    followUp: 'How does `@RequestScope` avoid this problem automatically?',
    tags: ['@Scope', 'prototype', 'ObjectProvider', 'ScopedProxyMode'],
  },
  {
    id: 'qa:spring-boot-autoconfig',
    level: 'Senior',
    category: 'spring-ioc-aop',
    categoryLabel: 'Spring IoC & AOP Proxies',
    title: 'How Spring Boot Auto-Configuration Actually Works',
    question: 'Walk through how `@SpringBootApplication` discovers, filters, and orders auto-configuration classes without loading unused libraries.',
    wrongAnswer: '"Spring scans every JAR on the classpath for `@Component` classes."',
    staffAnswer: '`@EnableAutoConfiguration` registers `AutoConfigurationImportSelector`, which reads `META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports` (Spring Boot 3+, replacing `spring.factories`). Each candidate is evaluated lazily via bytecode metadata (ASM, without even loading missing classes!) against `@ConditionalOnClass`, `@ConditionalOnMissingBean`, and `@ConditionalOnProperty`. User `@Bean` definitions are processed BEFORE auto-configuration so `@ConditionalOnMissingBean` lets user beans win cleanly.',
    followUp: 'Why can declaring a `@ConditionalOnMissingBean` on an early `@Configuration` class behave unexpectedly if ordering (`@AutoConfigureAfter`) isn’t respected?',
    tags: ['AutoConfiguration', '@Conditional', 'ASM', 'Spring Boot 3'],
  },

  // ── Transactions & JPA/Hibernate ──
  {
    id: 'qa:tx-requires-new-deadlock',
    level: 'Staff',
    category: 'tx-jpa',
    categoryLabel: 'Transactions & JPA/Hibernate',
    title: 'Propagation.REQUIRES_NEW HikariCP Connection-Pool Deadlock',
    question: 'A service method `@Transactional` calls an audit method `@Transactional(propagation = REQUIRES_NEW)`. Under 10 concurrent requests with `maximum-pool-size=10`, the app freezes and times out. Why?',
    wrongAnswer: '"The database locked the audit table."',
    staffAnswer: 'Every outer request acquires 1 connection from HikariCP (all 10 connections are now held!). When all 10 threads reach the inner `REQUIRES_NEW` call, Spring suspends the outer TX (WITHOUT releasing connection #1!) and tries to borrow a **2nd connection** from HikariCP — zero are left! Every thread waits on every other thread (**pool starvation deadlock**). Fix: size pool > `2 × concurrency`, or move the audit write outside the outer TX / use async Outbox.',
    followUp: 'What happens if the inner method is `REQUIRED` instead, throws a `RuntimeException`, and the outer method catches it in `try/catch`?',
    tags: ['@Transactional', 'REQUIRES_NEW', 'HikariCP', 'Deadlock'],
  },
  {
    id: 'qa:tx-unexpected-rollback',
    level: 'Senior',
    category: 'tx-jpa',
    categoryLabel: 'Transactions & JPA/Hibernate',
    title: 'UnexpectedRollbackException When Catching Exceptions Inside @Transactional',
    question: 'Outer `placeOrder()` (`@Transactional`) calls `couponService.apply()` (`@Transactional`), catches its `RuntimeException`, and continues cleanly — yet `placeOrder()` fails at commit with `UnexpectedRollbackException`. Why?',
    wrongAnswer: '"Hibernate forbids `try/catch` inside `@Transactional` methods."',
    staffAnswer: 'Both methods share the SAME physical transaction (`REQUIRED`). When `couponService.apply()` throws a `RuntimeException` across its proxy boundary, Spring’s `TransactionInterceptor` marks the shared transaction **`rollback-only`**. Even though `placeOrder()` catches the exception, when `placeOrder()` returns normally and Spring attempts to commit, it detects the `rollback-only` flag and throws `UnexpectedRollbackException`. Fix: use `noRollbackFor`, check preconditions without throwing, or isolate in `REQUIRES_NEW` (carefully!).',
    followUp: 'Why does throwing a **checked** `IOException` commit the transaction instead of rolling back?',
    tags: ['@Transactional', 'UnexpectedRollbackException', 'rollback-only'],
  },
  {
    id: 'qa:jpa-osiv-nplus1',
    level: 'Staff',
    category: 'tx-jpa',
    categoryLabel: 'Transactions & JPA/Hibernate',
    title: 'Open Session In View (OSIV) & N+1 Pagination Trap',
    question: 'Why do production teams disable `spring.jpa.open-in-view`, and why does combining `JOIN FETCH` on a `@OneToMany` with `Pageable` cause OOM?',
    wrongAnswer: '"OSIV caches entities across users, and `JOIN FETCH` doesn’t work with PostgreSQL."',
    staffAnswer: 'With OSIV enabled (Spring Boot default!), the Hibernate `Session` & JDBC connection stay open through the entire HTTP request including Jackson JSON serialization — causing hidden N+1 lazy queries during serialization and holding DB connections open during slow client/HTTP I/O. For N+1 + pagination: `JOIN FETCH` on a collection multiplies SQL rows, so SQL `LIMIT` would slice child rows instead of parent rows — Hibernate logs `HHH90003004`, fetches ALL rows into JVM memory, and paginates in-RAM! Fix: 2-query ID pagination or `@BatchSize`.',
    followUp: 'Why does `@ManyToOne` default to `FetchType.EAGER` while `@OneToMany` defaults to `FetchType.LAZY`?',
    tags: ['OSIV', 'N+1', 'JOIN FETCH', 'Pageable', 'HHH90003004'],
  },
  {
    id: 'qa:jpa-entity-equals-dirty',
    level: 'Senior',
    category: 'tx-jpa',
    categoryLabel: 'Transactions & JPA/Hibernate',
    title: 'JPA Entity States, Dirty Checking & Lombok @Data Trap',
    question: 'Why should you NEVER put Lombok `@Data` on a JPA `@Entity`, and why is `repository.save(entity)` unnecessary on a managed entity?',
    wrongAnswer: '"Lombok doesn’t compile with Hibernate 6."',
    staffAnswer: '`@Data` generates `equals`/`hashCode` over ALL fields (including `@GeneratedValue` ID and lazy `@OneToMany` collections!): (1) putting a new entity into a `Set` before `persist()` hashes with `id=null`, then `persist()` assigns `id=42` — the entity is now LOST in the `Set`; (2) `toString()` / `equals()` accidentally trigger lazy-loading N+1 queries or `LazyInitializationException`. Inside `@Transactional`, Hibernate tracks **Managed** entities in the 1st-level cache and automatically flushes modified fields (**Dirty Checking**) on commit without calling `save()`.',
    followUp: 'How does `getReferenceById(id)` differ from `findById(id)` at the SQL level?',
    tags: ['@Entity', 'Dirty Checking', 'Lombok @Data', 'PersistenceContext'],
  },
  {
    id: 'qa:jpa-optimistic-pessimistic',
    level: 'Senior',
    category: 'tx-jpa',
    categoryLabel: 'Transactions & JPA/Hibernate',
    title: 'Optimistic (@Version) vs Pessimistic (FOR UPDATE) Locking',
    question: 'Two concurrent requests deduct $50 from a $100 bank balance under `READ_COMMITTED`. Both read $100 and write $50 — $50 vanishes! Compare the two locking fixes.',
    wrongAnswer: '"Just mark the Spring `@Service` method `synchronized`."',
    staffAnswer: '`synchronized` only works inside a single JVM (fails with >1 pod!). **Optimistic Locking (`@Version`)** appends `WHERE id = ? AND version = v` — the second updater updates 0 rows and gets `OptimisticLockException` (retry with `@Retryable`); great for low contention. **Pessimistic Locking (`@Lock(PESSIMISTIC_WRITE)`)** runs `SELECT ... FOR UPDATE`, serializing concurrent writers at the DB row level; best for hot rows (inventory/ledger), keeping transactions ultra-short and locking rows in sorted ID order to prevent DB deadlocks.',
    followUp: 'When can an atomic SQL update (`UPDATE account SET balance = balance - :amt WHERE id = :id AND balance >= :amt`) beat both?',
    tags: ['@Version', 'PESSIMISTIC_WRITE', 'Lost Update', 'Isolation'],
  },

  // ── Spring Security & Web Pipeline ──
  {
    id: 'qa:sec-filter-vs-advice',
    level: 'Senior',
    category: 'security-web',
    categoryLabel: 'Spring Security & Web Pipeline',
    title: 'Why @RestControllerAdvice Does Not Catch Spring Security / Filter Exceptions',
    question: 'You have a global `@RestControllerAdvice` returning RFC 7807 `ProblemDetail`, yet JWT validation errors in your `OncePerRequestFilter` return a raw 401/500 instead. Why?',
    wrongAnswer: '"You forgot to add `@Order(1)` on `@RestControllerAdvice`."',
    staffAnswer: 'Servlet `Filter`s (including Spring Security’s `DelegatingFilterProxy` → `FilterChainProxy` → `SecurityFilterChain`) execute **OUTSIDE** `DispatcherServlet`. `@RestControllerAdvice` / `@ExceptionHandler` is invoked by `HandlerExceptionResolver` **INSIDE** `DispatcherServlet` only after a request reaches a controller! Handle filter/security errors via `AuthenticationEntryPoint` & `AccessDeniedHandler` (or inject `HandlerExceptionResolver` into the filter and call `resolveException(...)`).',
    followUp: 'What is the exact execution order of `Filter`, `HandlerInterceptor.preHandle`, `@Aspect`, `Controller`, `postHandle`, and `afterCompletion`?',
    tags: ['SecurityFilterChain', 'OncePerRequestFilter', '@RestControllerAdvice', 'DispatcherServlet'],
  },
  {
    id: 'qa:web-mvc-vs-webflux',
    level: 'Senior',
    category: 'security-web',
    categoryLabel: 'Spring Security & Web Pipeline',
    title: 'Spring MVC + Virtual Threads vs Spring WebFlux (Netty)',
    question: 'When does Spring WebFlux still beat Spring MVC with JDK 21+ Virtual Threads, and what happens if you call JDBC inside a WebFlux controller?',
    wrongAnswer: '"WebFlux is always faster for every REST API."',
    staffAnswer: 'WebFlux runs on a tiny **Netty EventLoop** (typically 1 thread per CPU core) using non-blocking reactive backpressure (`Mono`/`Flux`). Calling blocking JDBC/`RestTemplate` on an EventLoop thread stalls thousands of concurrent connections! With JDK 21+ Virtual Threads, imperative Spring MVC scales to tens of thousands of blocking I/O requests with simple stack traces & standard JDBC — making MVC+VT the default for CRUD microservices, while WebFlux still shines for high-fanout streaming/SSE/API Gateways requiring reactive backpressure.',
    followUp: 'Why does `ThreadLocal` fail in WebFlux pipelines and how does Reactor `Context` solve it?',
    tags: ['WebFlux', 'Netty', 'Virtual Threads', 'EventLoop'],
  },

  // ── Distributed Spring & Messaging ──
  {
    id: 'qa:dist-dual-write-outbox',
    level: 'Staff',
    category: 'distributed-spring',
    categoryLabel: 'Distributed Spring & Messaging',
    title: 'The Dual-Write Problem & Transactional Outbox Pattern',
    question: 'Inside `@Transactional`, your service saves an `Order` to Postgres and calls `kafkaTemplate.send(...)`. List the two failure modes that corrupt consistency, and how to solve them.',
    wrongAnswer: '"Use `@Transactional` on both Postgres and Kafka — Spring rolls back Kafka automatically."',
    staffAnswer: 'Two failure modes: (1) Kafka send succeeds, then Postgres commit fails → **phantom event published** for a non-existent order! (2) Postgres commits, then Kafka broker times out or pod crashes → **lost event**! Fix with the **Transactional Outbox Pattern**: insert the event into an `outbox_events` table inside the **same DB transaction**, then publish asynchronously via Debezium CDC or a polling relay, paired with **Idempotent Consumers** (dedup table / unique constraint) for effectively-once processing.',
    followUp: 'Why does `@TransactionalEventListener(phase = AFTER_COMMIT)` writing back to a JPA repository silently fail without `Propagation.REQUIRES_NEW`?',
    tags: ['Outbox Pattern', 'Dual-Write', 'Kafka', 'Idempotency'],
  },
  {
    id: 'qa:dist-kafka-poison-pill',
    level: 'Senior',
    category: 'distributed-spring',
    categoryLabel: 'Distributed Spring & Messaging',
    title: 'Kafka Poison-Pill Messages, DLT & Consumer Rebalance Storms',
    question: 'One malformed JSON message lands on a Kafka partition and your `@KafkaListener` stops processing the entire partition forever (or triggers continuous rebalances). Why and how do you fix it?',
    wrongAnswer: '"Increase `max.poll.records` so Kafka skips the bad message."',
    staffAnswer: 'Without a configured `DefaultErrorHandler` + `DeadLetterPublishingRecoverer` (or `@RetryableTopic`) and `ErrorHandlingDeserializer`, deserialization or runtime exceptions retry the same offset indefinitely — blocking the partition! If retry backoff exceeds `max.poll.interval.ms`, Kafka evicts the consumer and triggers a **rebalance storm**. Always pair `ErrorHandlingDeserializer`, bounded non-blocking retries (`@RetryableTopic`), a Dead Letter Topic (DLT), and idempotent processing.',
    followUp: 'How does manual offset commit (`AckMode.MANUAL_IMMEDIATE`) interact with out-of-order async processing inside a `@KafkaListener`?',
    tags: ['Kafka', 'DLT', 'Poison Pill', 'Rebalance'],
  },
  {
    id: 'qa:dist-resilience-stampede',
    level: 'Staff',
    category: 'distributed-spring',
    categoryLabel: 'Distributed Spring & Messaging',
    title: 'Retry Storms, Circuit Breakers & Cache Stampede Prevention',
    question: 'A downstream payment API slows from 50ms to 8s. Your service has retries + timeouts + Caffeine/Redis cache. What causes cascading collapse and how do you order Resilience4j decorators?',
    wrongAnswer: '"Set unlimited retries with 100ms delay so requests eventually succeed."',
    staffAnswer: 'Without explicit connect/read timeouts, threads pile up until Tomcat/HikariCP exhausts; naive retries multiply traffic 3–5× onto an already dying upstream (**Retry Storm**). Order Resilience4j as `Retry (outer, with exponential backoff + jitter) → CircuitBreaker (trips OPEN to fail fast) → RateLimiter / Bulkhead (bounds concurrent slots) → TimeLimiter (inner)`. For hot cache keys expiring simultaneously (**Cache Stampede / Thundering Herd**), use single-flight coalescing (`@Cacheable(sync = true)` in Caffeine or Redis lock + probabilistic early expiration).',
    followUp: 'Why must retries ONLY wrap idempotent operations (or carry an `Idempotency-Key` header)?',
    tags: ['Resilience4j', 'CircuitBreaker', 'Retry Storm', 'Cache Stampede'],
  },
];

export const JVM_INTERNALS_LABS: JvmInternalsLab[] = [
  {
    id: 'lab:g1-vs-zgc',
    title: 'G1GC vs Generational ZGC',
    subtitle: 'Region Evacuation Pauses vs Concurrent Colored-Pointer Load Barriers',
    badge: 'Garbage Collection',
    diagram: [
      'G1GC (Default JDK 9+):',
      '  [Eden][Eden][Surv][Old][Old][Humongous...]  ──STW Evacuation Pause──▶  Copy live objs (target: MaxGCPauseMillis)',
      '',
      'Generational ZGC (JDK 21+, default gen in JDK 23+):',
      '  64-bit Ref: [ 42-bit Object Addr | Color Bits (Marked/Remapped) ]',
      '  App Read ──▶ Load Barrier checks color bits ──▶ Self-heals pointer concurrently (<1ms STW!)',
    ].join('\n'),
    keyFacts: [
      'G1GC divides heap into equal regions (1–32 MB); allocations >50% of a region become Humongous objects allocated directly in Old Gen.',
      'G1GC uses Card Tables & Remembered Sets (RSet) to track Old→Young pointers without scanning the whole Old Gen during minor GCs.',
      'Generational ZGC splits young/old generations while keeping sub-millisecond pause times independent of heap size (needs ~15–20% extra heap headroom).',
    ],
    interviewTrap: 'Setting `-XX:MaxGCPauseMillis=10` on G1GC forces tiny young generations and high GC CPU overhead — often triggering worse Full GCs!',
    staffTakeaway: 'Use G1GC for balanced throughput/RAM in containers; switch to `-XX:+UseZGC -XX:+ZGenerational` when tail latency (p99/p999) matters and heap headroom is available.',
  },
  {
    id: 'lab:safepoints',
    title: 'Safepoints & Time-To-Safepoint (TTSP)',
    subtitle: 'Why a 3ms GC Pause Can Stall Your API for 300ms',
    badge: 'Runtime Stalls',
    diagram: [
      'Thread-1 (HTTP)  ──▶ hits safepoint poll ──▶ [PARKED waiting...]',
      'Thread-2 (HTTP)  ──▶ hits safepoint poll ──▶ [PARKED waiting...]',
      'Thread-3 (Loop)  ──▶ tight loop / mmap fault (280ms!) ──▶ hits poll ──▶ [STW GC: 3ms] ──▶ ALL RESUME',
      '                     ◀──── Time-To-Safepoint (TTSP): 280ms ────▶',
    ].join('\n'),
    keyFacts: [
      'Every STW event (GC, biased-lock revocation, JIT deoptimization, jstack thread dump) requires all Java threads to reach a safepoint.',
      'HotSpot inserts safepoint polls at method exits and loop back-edges (Loop Strip Mining since JDK 10 prevents unbounded counted `int` loops from blocking safepoints).',
      'Threads already in native/JNI state are safepoint-safe until they try to transition back into Java.',
    ],
    interviewTrap: 'Looking only at GC pause duration misses TTSP stalls caused by `MappedByteBuffer` disk page faults, `System.arraycopy` of giant arrays, or aggressive JIT deopt storms.',
    staffTakeaway: 'Verify TTSP with `-Xlog:safepoint` or JFR `jdk.SafepointBegin` when p99 spikes don’t match GC pause times.',
  },
  {
    id: 'lab:classloaders',
    title: 'ClassLoader Parent Delegation & Metaspace',
    subtitle: 'Bootstrap → Platform → Application & Linkage Error Internals',
    badge: 'ClassLoading',
    diagram: [
      'Bootstrap ClassLoader (C++ / java.base)',
      '       ▲  delegates UP first',
      'Platform ClassLoader  (JDK modules)',
      '       ▲  delegates UP first',
      'Application ClassLoader (App classpath / Spring Boot LaunchedClassLoader)',
      '  Runtime Class Identity = (ClassLoader instance, Fully-Qualified Class Name)',
    ].join('\n'),
    keyFacts: [
      'Two classes loaded from identical `.class` bytes by DIFFERENT ClassLoaders are incompatible (`ClassCastException: Foo cannot be cast to Foo`).',
      'Spring Boot DevTools uses two ClassLoaders (Base for immutable JARs, Restart for workspace classes) for fast reloads.',
      'Class metadata lives off-heap in **Metaspace** — dynamic proxy generators (CGLIB/ByteBuddy/Groovy) can leak Metaspace if ClassLoaders stay referenced.',
    ],
    interviewTrap: 'A `static {}` block throwing an exception causes `ExceptionInInitializerError` on the 1st call, and `NoClassDefFoundError` on EVERY subsequent call!',
    staffTakeaway: 'Always set `-XX:MaxMetaspaceSize=256m..512m` in containers so ClassLoader/proxy leaks surface as `OutOfMemoryError: Metaspace` rather than silent OOMKill.',
  },
  {
    id: 'lab:compressed-oops',
    title: 'Compressed OOPs & The 32 GB Heap Cliff',
    subtitle: 'Object Header Layout (Mark Word + Klass Pointer) & 32-Bit Shift Addressing',
    badge: 'Memory Layout',
    diagram: [
      '64-bit Object Header (with Compressed OOPs & Compressed Class Pointers, < ~32 GB):',
      '  [ Mark Word: 8 B (hash, GC age, lock state) ][ Klass Ptr: 4 B ][ Fields... ][ Pad to 8B ]',
      '',
      'Heap ≤ 31 GB: 32-bit ref × 8-byte alignment = 32 GB addressable  (4 bytes per reference!)',
      'Heap ≥ 32 GB: Compressed OOPs OFF ──▶ 8 bytes per reference (~25% LESS usable capacity!)',
    ].join('\n'),
    keyFacts: [
      'Every Java object pays a 12-byte header (16 bytes without Compressed Class Pointers) plus 8-byte alignment padding.',
      'Because addresses are 8-byte aligned, the lowest 3 bits are always 0 — HotSpot shifts 32-bit refs left by 3 bits to reach 32 GB.',
      'Project Lilliput (JDK 24+ experimental `-XX:+UseCompactObjectHeaders`) shrinks object headers down to 8 bytes.',
    ],
    interviewTrap: 'Bumping `-Xmx` from `30g` to `32g` is a classic production footgun that *increases* GC pressure and memory usage per object.',
    staffTakeaway: 'Check `UseCompressedOops` in the JVM Flags tab — never size a heap in the dead zone between `32g` and `44g`.',
  },
  {
    id: 'lab:references-gc-roots',
    title: 'GC Roots & Java Reference Types',
    subtitle: 'Strong, Soft, Weak, Phantom & Why ThreadLocal Leaks Happen',
    badge: 'Reachability',
    diagram: [
      'GC Roots: [Thread Stacks] [Static Fields] [JNI Globals] [Active Monitors]',
      '   ├── Strong Ref  ──▶ Never GC’d while reachable from a GC Root',
      '   ├── SoftRef     ──▶ Cleared under memory pressure before OOM (memory-sensitive caches)',
      '   ├── WeakRef     ──▶ Cleared on NEXT GC cycle if no strong ref (WeakHashMap, ThreadLocalMap keys)',
      '   └── PhantomRef  ──▶ get() always null; enqueued after finalization for off-heap Cleaner',
    ].join('\n'),
    keyFacts: [
      'GC does NOT count references (unlike Python/ARC) — it traces reachability from GC Roots, so isolated object cycles (`A <-> B`) are collected effortlessly.',
      '`ThreadLocalMap.Entry` extends `WeakReference<ThreadLocal<?>>` for the key, but holds a **Strong Reference** to the value!',
      '`Object.finalize()` is deprecated for removal (unpredictable, can resurrect objects, stalls GC) — use `try-with-resources` + `java.lang.ref.Cleaner`.',
    ],
    interviewTrap: 'Using `WeakHashMap<String, Data>` with string literals (`"key"`) NEVER evicts entries because interned literals stay strongly referenced in the String Table!',
    staffTakeaway: 'Prefer bounded caches (Caffeine with `maximumSize` & TTL) over `SoftReference` caches, which interact poorly with G1GC/ZGC.',
  },
  {
    id: 'lab:jmm-happens-before',
    title: 'JMM Happens-Before & Safe Publication',
    subtitle: 'Store Buffers, Visibility Guarantees, final Field Freeze & False Sharing',
    badge: 'Memory Model',
    diagram: [
      'Core 1: write x = 42  ──▶ write volatile flag = true  [Release Store Fence]',
      '                                      │  happens-before',
      'Core 2: read volatile flag == true ◀──┘  [Acquire Load Fence] ──▶ GUARANTEED to read x == 42!',
    ].join('\n'),
    keyFacts: [
      'The 6 core JMM happens-before rules: Program Order (single thread), Monitor Lock (`unlock → lock`), `volatile` (`write → read`), `Thread.start()`, `Thread.join()`, and Transitivity.',
      '`final` fields receive a special **constructor freeze** guarantee: once the constructor exits without leaking `this`, every thread sees the initialized `final` field value even without synchronization.',
      '`volatile` guarantees visibility & ordering, NOT atomicity of compound read-modify-write (`i++` is 3 bytecode ops).',
    ],
    interviewTrap: 'Leaking `this` inside a constructor (e.g. registering an event listener or starting a thread in the constructor) breaks `final` field safe-publication guarantees!',
    staffTakeaway: 'Favor immutable objects (`record` / `private final` fields), `Atomic*`/`LongAdder`, or explicit locks over clever lock-free tricks.',
  },
];

export const SPRING_BEAN_LIFECYCLE_STAGES: LifecycleStage[] = [
  {
    step: 1,
    name: 'BeanDefinition Registration',
    detail: 'Component scan (`@Service`, `@Repository`, `@Controller`), `@Bean` methods, and `AutoConfiguration.imports` register metadata (`BeanDefinition`) into `BeanFactory` before instantiating objects.',
  },
  {
    step: 2,
    name: 'BeanFactoryPostProcessor (BFPP)',
    detail: 'Runs BEFORE any regular bean is instantiated — resolves `${...}` placeholders (`PropertySourcesPlaceholderConfigurer`) and runs `ConfigurationClassPostProcessor` (CGLIB-enhancing `@Configuration` classes).',
  },
  {
    step: 3,
    name: 'Instantiation (Constructor Call)',
    detail: 'Spring invokes the bean’s constructor (`createBeanInstance`), resolving constructor dependencies recursively.',
    cacheNote: 'Early factory lambda pushed into Level-3 cache (`singletonFactories`) immediately after instantiation.',
    pitfall: 'Constructor circular dependencies fail HERE because the instance doesn’t exist yet to put into Level-3 cache!',
  },
  {
    step: 4,
    name: 'Populate Properties (Setter / Field DI)',
    detail: 'Injects `@Autowired` fields/setters and `@Value` properties. If a setter/field circular dependency references this bean, Spring calls Level-3 `singletonFactories` → promotes early reference (or early AOP proxy!) to Level-2 `earlySingletonObjects`.',
    cacheNote: 'Level 3 (`singletonFactories`) → Level 2 (`earlySingletonObjects`) on circular demand.',
  },
  {
    step: 5,
    name: 'Aware Callbacks',
    detail: 'Invokes `BeanNameAware`, `BeanClassLoaderAware`, `BeanFactoryAware`, and `ApplicationContextAware` if implemented.',
  },
  {
    step: 6,
    name: 'BeanPostProcessor.postProcessBeforeInitialization',
    detail: 'Runs pre-init hooks (`CommonAnnotationBeanPostProcessor` triggers **`@PostConstruct`** here!).',
  },
  {
    step: 7,
    name: 'InitializingBean & Custom initMethod',
    detail: 'Calls `InitializingBean.afterPropertiesSet()` followed by `@Bean(initMethod = "...")`.',
    pitfall: 'Do NOT assume AOP proxies (`@Transactional`) are active inside `@PostConstruct` — proxies are created in Step 8!',
  },
  {
    step: 8,
    name: 'BeanPostProcessor.postProcessAfterInitialization (AOP Proxy!)',
    detail: '`AnnotationAwareAspectJAutoProxyCreator` wraps the bean in a **CGLIB subclass proxy** (Spring Boot default) or **JDK Dynamic Proxy** if matched by `@Transactional`, `@Async`, `@Cacheable`, `@Aspect`, etc.',
    pitfall: 'Self-calls (`this.method()`) bypass this proxy; `final` classes/methods cannot be subclassed by CGLIB.',
  },
  {
    step: 9,
    name: 'Ready in Level-1 Singleton Cache',
    detail: 'Final bean (or its AOP proxy) is stored in Level-1 `singletonObjects` and removed from Levels 2 & 3. Ready to serve traffic!',
    cacheNote: 'Stored in Level 1 (`singletonObjects`).',
  },
  {
    step: 10,
    name: 'Shutdown & Destruction',
    detail: 'On `ApplicationContext.close()` (SIGTERM), invokes `@PreDestroy`, `DisposableBean.destroy()`, and `@Bean(destroyMethod = "...")` (skipped for `prototype` beans!).',
  },
];

export function buildBeanLifecycleSummaries(
  snapshot: WorkspaceInterviewSnapshot
): BeanLifecycleSummary[] {
  const cycleSet = new Set(snapshot.cycles.flat());
  return snapshot.beans.slice(0, 60).map((b) => {
    const needsProxy =
      Boolean(b.hasTransactional) ||
      Boolean(b.hasAsync) ||
      (Boolean(b.isConfiguration) && !b.proxyBeanMethodsFalse);
    const proxyStrategy = b.isConfiguration
      ? b.proxyBeanMethodsFalse
        ? 'Lite Mode (No CGLIB proxy — proxyBeanMethods=false)'
        : 'Full Mode CGLIB Proxy (ConfigurationClassEnhancer)'
      : needsProxy
        ? 'CGLIB Subclass AOP Proxy (Spring Boot default; wraps @Transactional/@Async)'
        : 'Direct Singleton Instance (no AOP proxy needed unless matched by an @Aspect)';

    const notes: string[] = [];
    if (b.hasTransactional) notes.push('Wrapped at Step 8 by TransactionInterceptor AOP proxy.');
    if (b.hasAsync) notes.push('Wrapped at Step 8 by AsyncExecutionInterceptor proxy.');
    if (b.hasSelfInvocation) notes.push('WARNING: Contains internal self-invocation bypassing Step 8 proxy!');
    if (cycleSet.has(b.typeName)) notes.push('WARNING: Participates in a circular dependency cycle!');
    if (b.hasSynchronized) notes.push('Contains synchronized lock on a shared singleton instance.');

    return {
      beanName: b.beanName,
      typeName: b.typeName,
      stereotype: b.stereotype,
      proxyStrategy,
      hasCircularDep: cycleSet.has(b.typeName),
      uri: b.uri,
      line: b.line,
      notes,
    };
  });
}

export function buildRequestPipelineModel(
  snapshot: WorkspaceInterviewSnapshot
): RequestPipelineStage[] {
  return [
    {
      order: 1,
      stage: snapshot.isWebFlux ? 'Netty EventLoop & WebFilter Chain' : 'Tomcat/Undertow & Servlet Filter Chain',
      layer: 'container',
      description: snapshot.isWebFlux
        ? 'Non-blocking Netty EventLoop threads receive the request and pass it through `WebFilter`s and reactive Spring Security.'
        : 'Servlet container assigns a thread (Platform or Virtual Thread) and runs `Filter`s (`OncePerRequestFilter`, `DelegatingFilterProxy` → Spring Security `SecurityFilterChain`).',
      exceptionHandling:
        'Exceptions thrown here are OUTSIDE DispatcherServlet — NOT caught by @RestControllerAdvice! Handled by AuthenticationEntryPoint / AccessDeniedHandler / container error page.',
      workspaceComponents: snapshot.filters.slice(0, 8).map((f) => ({
        name: f.name,
        detail: f.kind,
        uri: f.uri,
        line: f.line,
      })),
    },
    {
      order: 2,
      stage: snapshot.isWebFlux ? 'DispatcherHandler (Route Resolution)' : 'DispatcherServlet (Front Controller)',
      layer: 'dispatcher',
      description:
        'Queries `HandlerMapping` (`RequestMappingHandlerMapping`) to resolve the matching `@Controller` method and builds the `HandlerExecutionChain`.',
      exceptionHandling: 'No matching route throws `NoResourceFoundException` / 404.',
      workspaceComponents: [],
    },
    {
      order: 3,
      stage: 'HandlerInterceptor.preHandle()',
      layer: 'dispatcher',
      description:
        'Runs inside Spring MVC with access to the resolved `HandlerMethod` & Spring beans (logging, tenant checks, metrics). Returning `false` short-circuits the request.',
      exceptionHandling: 'Exceptions here ARE caught by `@RestControllerAdvice`.',
      workspaceComponents: snapshot.interceptors.slice(0, 8).map((i) => ({
        name: i.name,
        detail: 'HandlerInterceptor',
        uri: i.uri,
        line: i.line,
      })),
    },
    {
      order: 4,
      stage: 'Argument Resolution, Validation & AOP Proxies',
      layer: 'aop',
      description:
        'Jackson deserializes `@RequestBody`, Bean Validation checks `@Valid`, and Spring AOP proxies execute `@Aspect`, `@PreAuthorize`, `@Transactional`, `@Cacheable`, and Resilience4j decorators.',
      exceptionHandling: '`MethodArgumentNotValidException` & AOP/service exceptions propagate to `@RestControllerAdvice`.',
      workspaceComponents: [],
    },
    {
      order: 5,
      stage: '@RestController / @Controller Method',
      layer: 'handler',
      description:
        'Executes your controller handler and delegates to singleton `@Service` / `@Repository` beans.',
      exceptionHandling: 'Uncaught exceptions unwind through AOP proxies (triggering `@Transactional` rollback on unchecked exceptions).',
      workspaceComponents: snapshot.controllers.slice(0, 8).map((c) => ({
        name: c.name,
        detail: `${c.endpointsCount} endpoint(s)`,
        uri: c.uri,
        line: c.line,
      })),
    },
    {
      order: 6,
      stage: '@RestControllerAdvice & @ExceptionHandler',
      layer: 'advice',
      description:
        '`ExceptionHandlerExceptionResolver` intercepts controller/service exceptions and maps them to structured JSON / RFC 7807 `ProblemDetail` responses.',
      exceptionHandling: 'Only sees exceptions thrown inside DispatcherServlet (Steps 2–5).',
      workspaceComponents: snapshot.advices.slice(0, 8).map((a) => ({
        name: a.name,
        detail: '@RestControllerAdvice',
        uri: a.uri,
        line: a.line,
      })),
    },
    {
      order: 7,
      stage: 'HttpMessageConverter Serialization & postHandle / afterCompletion',
      layer: 'dispatcher',
      description:
        'Serializes the return value to JSON via Jackson, invokes `postHandle` (if no exception) and `afterCompletion` (always), then unwinds back through Servlet `Filter`s.',
      exceptionHandling: 'If OSIV (`open-in-view=true`) is enabled, lazy JPA queries can unexpectedly fire during JSON serialization right here!',
      workspaceComponents: [],
    },
  ];
}

/**
 * Generates concrete, codebase-grounded Senior/Staff interview questions directly from
 * the user's open Spring workspace!
 */
export function generateWorkspaceInterviewQuestions(
  snapshot: WorkspaceInterviewSnapshot
): InterviewQuestionCard[] {
  const out: InterviewQuestionCard[] = [];

  // 1. Self-invocation trap in real bean
  for (const b of snapshot.beans.filter((x) => x.hasSelfInvocation).slice(0, 2)) {
    out.push({
      id: `ws:self-call:${b.typeName}`,
      level: 'Senior',
      category: 'spring-ioc-aop',
      categoryLabel: 'Spring IoC & AOP Proxies',
      title: `AOP Self-Invocation in ${b.typeName}`,
      question: `In your bean \`${b.typeName}\`, an internal method directly calls another AOP-annotated method on \`this\`. What happens at runtime, and why?`,
      runtimeContext: `Detected AOP self-invocation inside \`@${b.stereotype} ${b.typeName}\`.`,
      wrongAnswer: '"Spring intercepts every call to a `@Transactional` or `@Async` method regardless of where it is called from."',
      staffAnswer: `Because Spring AOP wraps \`${b.typeName}\` in a CGLIB proxy at bean post-processing, only calls arriving THROUGH the proxy trigger advice. Calling \`this.method()\` inside \`${b.typeName}\` stays on the unwrapped target instance, silently skipping \`@Transactional\` / \`@Async\` / \`@Cacheable\`. Refactor the callee into a collaborator bean or use \`TransactionTemplate\`.`,
      followUp: 'Why does AspectJ load-time weaving not suffer from this limitation?',
      tags: ['Your Code', 'AOP Proxy', b.typeName],
      sourceRef: { label: `${b.typeName}:${b.line + 1}`, uri: b.uri, line: b.line },
    });
  }

  // 2. Real @Transactional bean or warning
  if (snapshot.txWarnings.length > 0) {
    const w = snapshot.txWarnings[0];
    out.push({
      id: `ws:tx-warn:${w.enclosingClass}.${w.methodName}`,
      level: 'Staff',
      category: 'tx-jpa',
      categoryLabel: 'Transactions & JPA/Hibernate',
      title: `Transaction Trap in ${w.enclosingClass}.${w.methodName}()`,
      question: `Look at \`${w.enclosingClass}.${w.methodName}()\` in your codebase: what hidden transaction or connection-pool problem can happen under production load?`,
      runtimeContext: w.detail,
      wrongAnswer: '"Putting `@Transactional` on the method guarantees atomicity and safe resource usage."',
      staffAnswer: `${w.detail} Always keep DB transactions narrow (no external HTTP/LLM calls inside), ensure proxied methods are non-private/non-final, and explicitly configure \`rollbackFor = Exception.class\` when checked exceptions must roll back.`,
      followUp: 'How would you split an external API call out of `@Transactional` while maintaining eventual consistency?',
      tags: ['Your Code', '@Transactional', w.enclosingClass],
      sourceRef: { label: `${w.enclosingClass}:${w.line + 1}`, uri: w.uri, line: w.line },
    });
  } else {
    const txBean = snapshot.beans.find((b) => b.hasTransactional);
    if (txBean) {
      out.push({
        id: `ws:tx:${txBean.typeName}`,
        level: 'Senior',
        category: 'tx-jpa',
        categoryLabel: 'Transactions & JPA/Hibernate',
        title: `How @Transactional Works on ${txBean.typeName}`,
        question: `When a controller invokes a \`@Transactional\` method on your \`${txBean.typeName}\`, trace what Spring’s proxy does with HikariCP, \`ThreadLocal\`, and checked vs unchecked exceptions.`,
        runtimeContext: `\`${txBean.typeName}\` is a singleton \`@${txBean.stereotype}\` wrapped in a Spring TransactionInterceptor proxy.`,
        wrongAnswer: '"Spring opens a transaction per bean instance and rolls back on any Exception."',
        staffAnswer: `The proxy borrows a JDBC connection from HikariCP, disables auto-commit, binds it to the current thread via \`TransactionSynchronizationManager\` (\`ThreadLocal\`), invokes \`${txBean.typeName}\`, and commits on return. By default it rolls back ONLY on unchecked \`RuntimeException\`/\`Error\` — checked exceptions COMMIT unless \`rollbackFor\` is set, and spawning an \`@Async\` thread loses the \`ThreadLocal\` transaction!`,
        followUp: 'What happens if a method inside `'+ txBean.typeName +'` calls another bean with `Propagation.REQUIRES_NEW` when the HikariCP pool is nearly full?',
        tags: ['Your Code', '@Transactional', txBean.typeName],
        sourceRef: { label: `${txBean.typeName}:${txBean.line + 1}`, uri: txBean.uri, line: txBean.line },
      });
    }
  }

  // 3. Synchronized lock on a singleton bean
  if (snapshot.locks.length > 0) {
    const lk = snapshot.locks.find((l) => l.hasBlockingNearby) ?? snapshot.locks[0];
    out.push({
      id: `ws:lock:${lk.enclosingClass}:${lk.line}`,
      level: 'Staff',
      category: 'jmm-concurrency',
      categoryLabel: 'JMM & Concurrency',
      title: `Lock Contention & Pinning in ${lk.enclosingClass}`,
      question: `Your singleton bean \`${lk.enclosingClass}\` uses \`${lk.target}\`. What happens when 200 concurrent HTTP requests hit this path${snapshot.virtualThreadsEnabled ? ' (with Virtual Threads enabled!)' : ''}?`,
      runtimeContext: `Detected \`${lk.target}\` in singleton \`${lk.enclosingClass}\`${lk.hasBlockingNearby ? ' with blocking I/O nearby' : ''}.`,
      wrongAnswer: '"Each HTTP request gets its own bean instance, so the lock won’t contend across users."',
      staffAnswer: `Spring beans are **singletons** — all 200 HTTP threads share the exact same \`${lk.enclosingClass}\` instance and serialize on \`${lk.target}\`! ${lk.hasBlockingNearby ? 'Worse, blocking I/O inside `synchronized` holds the monitor during network/DB wait and pins carrier OS threads on JDK 21–23 Virtual Threads (fixed in JDK 24 via JEP 491). ' : ''}Use a private \`final Object\` lock (never \`this\`), \`ReentrantLock\` around I/O, or lock-free \`ConcurrentHashMap\`/\`Atomic*\` structures.`,
      followUp: 'If you scale to 4 Kubernetes pods, does `synchronized` still protect shared database state?',
      tags: ['Your Code', 'synchronized', lk.enclosingClass],
      sourceRef: { label: `${lk.enclosingClass}:${lk.line + 1}`, uri: lk.uri, line: lk.line },
    });
  }

  // 4. Circular dependency in workspace
  if (snapshot.cycles.length > 0) {
    const cycleStr = snapshot.cycles[0].join(' → ');
    out.push({
      id: `ws:cycle:${snapshot.cycles[0][0]}`,
      level: 'Staff',
      category: 'spring-ioc-aop',
      categoryLabel: 'Spring IoC & AOP Proxies',
      title: `Circular Dependency Cycle: ${cycleStr}`,
      question: `Your workspace contains a dependency cycle (${cycleStr}). Why does Spring Boot reject constructor cycles even though Spring has a 3-level singleton cache?`,
      runtimeContext: `Detected circular bean dependency: \`${cycleStr}\`.`,
      wrongAnswer: '"Spring’s 3-level cache resolves all circular dependencies automatically."',
      staffAnswer: `Spring only pushes a bean factory lambda into Level-3 cache (\`singletonFactories\`) AFTER the bean’s constructor completes. With constructor injection, neither \`${snapshot.cycles[0][0]}\` nor its dependency can finish instantiation first → \`BeanCurrentlyInCreationException\`. Fix by extracting shared logic into a 3rd service, publishing a Spring \`ApplicationEvent\`, or (last resort) \`@Lazy\` on one constructor parameter.`,
      followUp: 'Why does Spring need Level-3 (`singletonFactories`) in addition to Level-2 (`earlySingletonObjects`)?',
      tags: ['Your Code', 'Circular Dependency', '3-Level Cache'],
    });
  }

  // 5. Real JPA @Entity in workspace
  if (snapshot.entities.length > 0) {
    const ent = snapshot.entities[0];
    out.push({
      id: `ws:entity:${ent.name}`,
      level: 'Senior',
      category: 'tx-jpa',
      categoryLabel: 'Transactions & JPA/Hibernate',
      title: `JPA Entity Lifecycle & N+1 Risks on ${ent.name}`,
      question: `In your JPA entity \`${ent.name}\`, what happens if you serialize a list of \`${ent.name}\` directly from a \`@RestController\`, or put unsaved \`${ent.name}\` instances into a \`HashSet\`?`,
      runtimeContext: `Detected JPA \`@Entity ${ent.name}\`${ent.relationsCount > 0 ? ` with ${ent.relationsCount} relationship(s)` : ''}.`,
      wrongAnswer: '"Returning `@Entity` from a controller is fine because Hibernate loads everything in one query."',
      staffAnswer: `Returning \`${ent.name}\` directly from a controller either triggers N+1 lazy queries during Jackson serialization (when OSIV is ON) or throws \`LazyInitializationException\` (when OSIV is OFF) — always map to a DTO \`record\` inside a \`@Transactional(readOnly = true)\` service. For \`Set\` membership, if \`equals/hashCode\` uses a \`@GeneratedValue\` ID, the hash changes after \`persist()\`, breaking \`HashSet\` lookups.`,
      followUp: 'How do `@EntityGraph`, `JOIN FETCH`, and `@BatchSize` differ when combined with `Pageable`?',
      tags: ['Your Code', 'JPA @Entity', ent.name],
      sourceRef: { label: `${ent.name}:${ent.line + 1}`, uri: ent.uri, line: ent.line },
    });
  }

  // 6. Real @Configuration class in workspace
  const cfgBean = snapshot.beans.find((b) => b.isConfiguration);
  if (cfgBean) {
    out.push({
      id: `ws:config:${cfgBean.typeName}`,
      level: 'Senior',
      category: 'spring-ioc-aop',
      categoryLabel: 'Spring IoC & AOP Proxies',
      title: `CGLIB Interception on @Configuration ${cfgBean.typeName}`,
      question: `How does Spring instantiate \`@Bean\` methods inside your \`${cfgBean.typeName}\` differently when \`proxyBeanMethods = true\` vs \`false\`?`,
      runtimeContext: `Detected \`@Configuration\` class \`${cfgBean.typeName}\` (${cfgBean.proxyBeanMethodsFalse ? 'Lite Mode' : 'Full CGLIB Mode'}).`,
      wrongAnswer: '"Spring calls every `@Bean` method once and caches the result at the JVM bytecode level automatically."',
      staffAnswer: `In Full Mode (\`proxyBeanMethods = true\`), \`ConfigurationClassPostProcessor\` creates a CGLIB subclass of \`${cfgBean.typeName}\` that intercepts inter-\`@Bean\` method calls and returns the container singleton. In Lite Mode (\`proxyBeanMethods = false\`), no CGLIB proxy is generated — calling another \`@Bean\` method directly creates a fresh instance every time! Pass sibling beans as method parameters instead.`,
      followUp: 'Why must a Full-Mode `@Configuration` class NOT be declared `final`?',
      tags: ['Your Code', '@Configuration', cfgBean.typeName],
      sourceRef: { label: `${cfgBean.typeName}:${cfgBean.line + 1}`, uri: cfgBean.uri, line: cfgBean.line },
    });
  }

  // 7. Real Filter + Advice interaction in workspace
  if (snapshot.filters.length > 0 || snapshot.advices.length > 0) {
    const fName = snapshot.filters[0]?.name ?? 'SecurityFilterChain';
    const aName = snapshot.advices[0]?.name ?? '@RestControllerAdvice';
    out.push({
      id: `ws:pipeline:${fName}`,
      level: 'Senior',
      category: 'security-web',
      categoryLabel: 'Spring Security & Web Pipeline',
      title: `Request Pipeline: ${fName} vs ${aName}`,
      question: `If \`${fName}\` throws an exception before the request reaches your controller, will \`${aName}\` handle it? Trace the exact execution order.`,
      runtimeContext: `Workspace web pipeline includes \`${fName}\` and \`${aName}\`.`,
      wrongAnswer: '"Yes, `@RestControllerAdvice` catches every exception thrown anywhere during an HTTP request."',
      staffAnswer: `No! \`${fName}\` runs at the Servlet Filter layer **before** \`DispatcherServlet\`, whereas \`${aName}\` only runs inside \`DispatcherServlet\`’s \`HandlerExceptionResolver\`. To return consistent error JSON from filters/Security, configure \`AuthenticationEntryPoint\`/\`AccessDeniedHandler\` or delegate to \`HandlerExceptionResolver\`.`,
      followUp: 'Where do `HandlerInterceptor.preHandle()` and `afterCompletion()` fit in this chain?',
      tags: ['Your Code', 'Web Pipeline', fName],
      sourceRef: snapshot.filters[0]
        ? { label: `${fName}:${snapshot.filters[0].line + 1}`, uri: snapshot.filters[0].uri, line: snapshot.filters[0].line }
        : snapshot.advices[0]
          ? { label: `${aName}:${snapshot.advices[0].line + 1}`, uri: snapshot.advices[0].uri, line: snapshot.advices[0].line }
          : undefined,
    });
  }

  return out;
}
