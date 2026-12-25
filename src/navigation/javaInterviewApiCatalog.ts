/**
 * High-signal Java Core, Concurrency, Collections, Virtual Threads, and JPA/Hibernate
 * API hover catalog & inline interview-trap detector.
 * Pure TypeScript (zero vscode dependency) for fast unit testing.
 */

import type { HelpMatchContext, HelpTopicCategory, HelpTopicEntry } from './jvmHelpCatalog';
import { isPositionInsideCommentOrString } from './jvmHelpCatalog';

interface RawApiTopic {
  token: string;
  category: Extract<HelpTopicCategory, 'javaApi' | 'jpaHibernate'>;
  aliases?: string[];
  title: string;
  summary: string;
  tip?: string;
  pitfall?: string;
  example?: string;
}

const RAW_API_TOPICS: RawApiTopic[] = [
  // ── JDK Concurrency & JMM ──────────────────────────────────────────────────
  {
    token: 'ReentrantLock',
    category: 'javaApi',
    title: 'ReentrantLock (Explicit AQS Mutual-Exclusion Lock)',
    summary:
      'Re-entrant lock built on `AbstractQueuedSynchronizer` (AQS) supporting `tryLock(timeout)`, `lockInterruptibly()`, multiple `Condition` queues, and optional fairness.',
    tip: 'Prefer `ReentrantLock` over `synchronized` around blocking I/O on JDK 21–23 Virtual Threads so carrier OS threads unmount cleanly instead of pinning.',
    pitfall:
      'ALWAYS unlock in a `finally` block (`lock.lock(); try { ... } finally { lock.unlock(); }`) — forgetting `unlock()` permanently deadlocks waiting threads. Fair locks (`new ReentrantLock(true)`) drastically reduce throughput under contention.',
  },
  {
    token: 'ReentrantReadWriteLock',
    category: 'javaApi',
    title: 'ReentrantReadWriteLock (Shared Read / Exclusive Write)',
    summary:
      'Allows multiple concurrent readers when no writer holds the lock, while writers get exclusive access (tracks reader count in upper 16 bits and writer count in lower 16 bits of AQS `state`).',
    tip: 'Great for read-heavy in-memory caches/registries where reads vastly outnumber writes.',
    pitfall:
      'Lock upgrade (`readLock` → `writeLock`) DEADLOCKS! You must release `readLock` before acquiring `writeLock` (downgrading `writeLock` → `readLock` is allowed).',
  },
  {
    token: 'StampedLock',
    category: 'javaApi',
    title: 'StampedLock (Optimistic Read Lock, JDK 8+)',
    summary:
      'High-throughput lock with three modes: write, pessimistic read, and zero-CAS `tryOptimisticRead()` validated via `validate(stamp)`.',
    tip: 'Ideal for tiny read-mostly coordinate/metric structs where optimistic reads avoid cache-line bouncing completely.',
    pitfall:
      'NOT reentrant (calling `writeLock()` twice on the same thread deadlocks!) and does NOT support `Condition` variables.',
  },
  {
    token: 'CompletableFuture',
    category: 'javaApi',
    title: 'CompletableFuture (Composable Async Pipeline)',
    summary:
      'Non-blocking async computation supporting chaining (`thenApply`), flat-mapping (`thenCompose`), combining (`thenCombine`, `allOf`), and error recovery (`exceptionally`, `handle`).',
    tip: 'Always pass an explicit `Executor` to `*Async` methods (`supplyAsync(fn, ioExecutor)`) — otherwise tasks run on `ForkJoinPool.commonPool()`, which is sized to CPU cores and starves under blocking HTTP/DB I/O.',
    pitfall:
      '`thenApply` runs on the completing thread (or caller thread if already done), whereas `thenApplyAsync` dispatches to a pool. Also beware unhandled exceptions inside `allOf()` unless joined or logged.',
  },
  {
    token: 'ThreadLocal',
    category: 'javaApi',
    title: 'ThreadLocal (Per-Thread Isolated Storage)',
    summary:
      'Stores thread-confined state inside each `Thread`’s `ThreadLocalMap` (weakly referenced keys, strongly referenced values). Used internally by Spring `SecurityContextHolder`, `TransactionSynchronizationManager`, and SLF4J `MDC`.',
    tip: 'On JDK 21+ Virtual Threads, prefer `ScopedValue` over `ThreadLocal` for immutable request-scoped context.',
    pitfall:
      'MEMORY LEAK & DATA LEAK in pooled Tomcat/Executor threads: if you don’t call `remove()` in `finally`, the thread survives and retains the strong value reference (and leaks previous user’s context into the next HTTP request)!',
  },
  {
    token: 'ScopedValue',
    category: 'javaApi',
    title: 'ScopedValue (Structured Immutable Context, JDK 21+)',
    summary:
      'Modern, immutable replacement for `ThreadLocal` bound strictly to a dynamic call scope (`ScopedValue.where(KEY, val).run(...)`), automatically cleaned up on exit and cheap to inherit across millions of Virtual Threads.',
    tip: 'Eliminates `ThreadLocal` pool leaks and avoids per-virtual-thread map copying overhead.',
  },
  {
    token: 'ConcurrentHashMap',
    category: 'javaApi',
    title: 'ConcurrentHashMap (Lock-Striped / Bin-CAS Concurrent Map)',
    summary:
      'Thread-safe map using lock-free CAS for empty bins and per-bin `synchronized` locking on hash collisions (plus red-black tree bins on heavy collisions) — zero global lock on reads (`get` is completely lock-free via `volatile` node fields).',
    tip: 'Use atomic compound methods (`computeIfAbsent`, `merge`, `putIfAbsent`) instead of non-atomic `if (!map.containsKey(k)) map.put(k, v)`.',
    pitfall:
      'Disallows `null` keys and `null` values (unlike `HashMap`) so `get(k) == null` unambiguously means absent in concurrent reads. Never call `computeIfAbsent` recursively on the same map — it can DEADLOCK or throw `IllegalStateException` on bin collision!',
  },
  {
    token: 'CopyOnWriteArrayList',
    category: 'javaApi',
    title: 'CopyOnWriteArrayList (Snapshot-Iterated Thread-Safe List)',
    summary:
      'Creates a fresh copy of the backing array on every write (`add`/`set`/`remove`), allowing lock-free, `ConcurrentModificationException`-free iteration over immutable snapshots.',
    tip: 'Ideal for tiny, rarely mutated listener/observer registries read by many threads.',
    pitfall:
      'Writes are `O(n)` with full array allocation — catastrophic for large or frequently updated lists.',
  },
  {
    token: 'AtomicInteger',
    category: 'javaApi',
    aliases: ['AtomicLong', 'AtomicBoolean', 'AtomicReference'],
    title: 'Atomic* (Lock-Free CAS Primitive/Reference)',
    summary:
      'Provides lock-free atomic read-modify-write operations (`incrementAndGet`, `compareAndSet`, `updateAndGet`) backed by CPU CAS instructions (`Unsafe`/`VarHandle`) with volatile happens-before semantics.',
    tip: 'For hot write-heavy counters under high thread contention, prefer `LongAdder` (striped cells avoid single cache-line CAS spin).',
    pitfall:
      'Watch out for the ABA problem with `AtomicReference` (use `AtomicStampedReference` when intermediate value changes matter).',
  },
  {
    token: 'LongAdder',
    category: 'javaApi',
    title: 'LongAdder (Striped High-Contention Counter)',
    summary:
      'Splits counter updates across multiple `Cell` slots hashed per thread to eliminate CPU cache-line contention, summing cells lazily on `sum()`.',
    tip: 'Dramatically faster than `AtomicLong` for metrics/counters with many concurrent writers (used by Micrometer/Dropwizard).',
    pitfall:
      '`sum()` is NOT an atomic snapshot under concurrent updates — use `AtomicLong` if you need strict linearizable sequence numbers.',
  },
  {
    token: 'VarHandle',
    category: 'javaApi',
    title: 'VarHandle (Fine-Grained JMM Memory Ordering, JDK 9+)',
    summary:
      'Type-safe replacement for `sun.misc.Unsafe` field/array atomics exposing explicit memory modes: Plain, Opaque, Acquire/Release, and Volatile (full fence).',
    tip: 'Acquire/Release (`getAcquire`/`setRelease`) can avoid expensive full `StoreLoad` fences on ARM/x86 when full sequential consistency isn’t needed.',
  },
  {
    token: 'ForkJoinPool',
    category: 'javaApi',
    title: 'ForkJoinPool (Work-Stealing Thread Pool)',
    summary:
      'Pool where idle worker threads steal tasks from the tail of busy workers’ double-ended queues (`Deque`). Backs `parallelStream()` and default `CompletableFuture.*Async()`.',
    pitfall:
      'Designed for CPU-bound divide-and-conquer work! Blocking network/DB I/O on `ForkJoinPool.commonPool()` starves unrelated parallel streams and `CompletableFuture`s across the entire JVM.',
  },
  {
    token: 'Semaphore',
    category: 'javaApi',
    title: 'Semaphore (Permit-Based Concurrency Limiter)',
    summary:
      'Controls how many threads may access a resource concurrently using a fixed number of permits (`acquire()` / `release()`). Unlike locks, permits have no thread ownership.',
    tip: 'The idiomatic way to bound concurrency (bulkheading downstream DB/API calls) when using JDK 21+ Virtual Threads instead of creating a fixed thread pool.',
    pitfall:
      'Always pair `acquire()` with `release()` in `finally` — and never call `release()` if `acquire()` threw `InterruptedException` before obtaining a permit!',
  },
  {
    token: 'CountDownLatch',
    category: 'javaApi',
    title: 'CountDownLatch (One-Shot Multi-Thread Barrier)',
    summary:
      'Blocks awaiting thread(s) (`await()`) until other threads call `countDown()` N times to reach zero.',
    pitfall:
      'Single-use only (cannot be reset once count reaches 0) — use `CyclicBarrier` or `Phaser` for reusable multi-phase synchronization.',
  },
  {
    token: 'CyclicBarrier',
    category: 'javaApi',
    title: 'CyclicBarrier (Reusable Rendezvous Barrier)',
    summary:
      'Pauses N participating threads at `await()` until all N arrive, optionally executes a barrier action, and automatically resets for the next cycle.',
    pitfall:
      'If any party times out or is interrupted, the barrier breaks (`BrokenBarrierException`) for all waiting threads.',
  },
  {
    token: 'Phaser',
    category: 'javaApi',
    title: 'Phaser (Dynamic Multi-Phase Synchronization Barrier)',
    summary:
      'Flexible barrier supporting dynamic party registration/deregistration (`register()`, `arriveAndDeregister()`) across multiple execution phases.',
  },
  {
    token: 'LockSupport',
    category: 'javaApi',
    title: 'LockSupport (Low-Level Permit Park / Unpark)',
    summary:
      'Foundation beneath `AbstractQueuedSynchronizer` (AQS) and Virtual Thread unmounting: `park()` suspends a thread using a binary permit; `unpark(thread)` grants it (works even if `unpark` runs before `park`!).',
    pitfall:
      '`park()` can return spuriously — always call it inside a `while (!condition)` loop.',
  },
  {
    token: 'Executors',
    category: 'javaApi',
    title: 'Executors (Thread Pool Factory — Watch Queue & Thread Bounds)',
    summary:
      'Factory for `ExecutorService` pools (`newFixedThreadPool`, `newCachedThreadPool`, `newVirtualThreadPerTaskExecutor`).',
    tip: 'In production Spring services, prefer configuring `ThreadPoolTaskExecutor` (or `ThreadPoolExecutor`) with explicit core/max size, bounded queue capacity, thread name prefix, and `RejectedExecutionHandler` — or `Executors.newVirtualThreadPerTaskExecutor()` for blocking I/O on JDK 21+.',
    pitfall:
      '`newFixedThreadPool` & `newSingleThreadExecutor` use an UNBOUNDED `LinkedBlockingQueue` (OOM risk under backpressure); `newCachedThreadPool` spawns UNBOUNDED OS threads (`Integer.MAX_VALUE`). Never pool Virtual Threads!',
  },

  // ── Collections, Equality, String & Streams Internals ──────────────────────
  {
    token: 'HashMap',
    category: 'javaApi',
    title: 'HashMap (Bucket Array + JDK 8 Red-Black Treeification)',
    summary:
      'Unsynchronized hash table (default initial capacity `16`, load factor `0.75`, power-of-2 sizing via `(n - 1) & hash`). When a bucket reaches `TREEIFY_THRESHOLD = 8` (and table capacity ≥ 64), the linked list converts into a Red-Black Tree (`O(log n)` worst-case lookup).',
    tip: 'Pre-size when element count is known (`HashMap.newHashMap(expectedSize)` in JDK 19+) to avoid resizing and rehashing.',
    pitfall:
      'NOT thread-safe (concurrent structural modification causes lost updates or corruption). Mutating a key’s `hashCode()`-affecting fields after insertion makes the entry unreachable!',
  },
  {
    token: 'LinkedHashMap',
    category: 'javaApi',
    title: 'LinkedHashMap (Insertion or LRU Access-Order Map)',
    summary:
      'Extends `HashMap` with a doubly-linked list maintaining insertion order (or access order when constructed with `accessOrder = true`), enabling a classic 10-line LRU cache via `removeEldestEntry`.',
    pitfall:
      'In `accessOrder = true` mode, even `get()` mutates the internal linked list — so concurrent reads require synchronization!',
  },
  {
    token: 'TreeMap',
    category: 'javaApi',
    title: 'TreeMap (Red-Black Tree Sorted NavigableMap)',
    summary:
      'Self-balancing Red-Black Tree offering `O(log n)` `get`/`put`/`remove` and range queries (`floorKey`, `ceilingKey`, `subMap`) sorted by natural `Comparable` order or a `Comparator`.',
    pitfall:
      'Keys must be mutually comparable (throws `ClassCastException` otherwise) and `null` keys throw `NullPointerException` with natural ordering.',
  },
  {
    token: 'WeakHashMap',
    category: 'javaApi',
    title: 'WeakHashMap (GC-Evicted Weak-Key Map)',
    summary:
      'Stores keys via `WeakReference` so entries are automatically reclaimed by GC once no strong reference to the key exists outside the map.',
    pitfall:
      'Never use interned `String` literals or boxed `Integer` (-128..127) as keys (they stay strongly referenced forever), and watch out if the *value* holds a strong reference back to its *key* (prevents GC)!',
  },
  {
    token: 'ArrayList',
    category: 'javaApi',
    title: 'ArrayList (Resizable Backing Array, 1.5× Growth)',
    summary:
      'Contiguous `Object[]` array giving `O(1)` random index access and amortized `O(1)` tail append (grows by `1.5×` on overflow via `Arrays.copyOf`), `O(n)` middle insert/delete.',
    tip: 'Faster than `LinkedList` in almost every real workload due to CPU L1/L2 cache locality (prefer `ArrayDeque` for queues/stacks).',
    pitfall:
      '`subList()` returns a *view* backed by the original list — structural modifications on the parent cause `ConcurrentModificationException`, and holding a tiny `subList` retains the entire parent array in memory!',
  },
  {
    token: 'LinkedList',
    category: 'javaApi',
    title: 'LinkedList (Doubly-Linked Node List)',
    summary:
      'Allocates a separate heap `Node` object per element (`prev`, `item`, `next`). `O(1)` head/tail insert, `O(n)` index lookup.',
    tip: 'In almost all interview & production cases, prefer `ArrayList` for lists and `ArrayDeque` for FIFO queues / LIFO stacks (less GC pressure and far better CPU cache locality).',
  },
  {
    token: 'BigDecimal',
    category: 'javaApi',
    title: 'BigDecimal (Exact Arbitrary-Precision Decimal)',
    summary:
      'Immutable decimal representation required for money/financial math where IEEE 754 `double`/`float` fails (`0.1 + 0.2 != 0.3`).',
    pitfall:
      'Two classic interview traps: (1) Construct from `String` (`new BigDecimal("0.1")`), NEVER `new BigDecimal(0.1)` (which captures binary inaccuracy!). (2) `equals()` compares scale too (`1.0` ≠ `1.00`) — use `compareTo() == 0` for numerical equality!',
  },
  {
    token: 'StringBuilder',
    category: 'javaApi',
    aliases: ['StringBuffer'],
    title: 'StringBuilder vs StringBuffer (Mutable Char Sequence)',
    summary:
      '`StringBuilder` is unsynchronized and fast for building strings in a single thread (loops). `StringBuffer` is its legacy `synchronized`-method counterpart.',
    tip: 'Single-expression concatenation (`"a" + x + "b"`) is already optimized by javac via `invokedynamic` (`StringConcatFactory` since JDK 9); use `StringBuilder` inside loops.',
  },
  {
    token: 'WeakReference',
    category: 'javaApi',
    aliases: ['SoftReference', 'PhantomReference'],
    title: 'Java Reference Types (Strong / Soft / Weak / Phantom)',
    summary:
      'Controls GC reachability: **Strong** (never collected while reachable), **Soft** (collected under memory pressure before OOM), **Weak** (collected on the very next GC cycle when no strong refs remain), **Phantom** (`get()` always returns `null`; enqueued to `ReferenceQueue` for post-mortem off-heap cleanup like `Cleaner`).',
    tip: 'Use `java.lang.ref.Cleaner` (built on `PhantomReference`) instead of deprecated `finalize()`.',
  },
  {
    token: 'ClassLoader',
    category: 'javaApi',
    title: 'ClassLoader (Parent Delegation Model)',
    summary:
      'Loads `.class` bytecode into Metaspace via **Parent Delegation**: `Application` → `Platform` → `Bootstrap` (prevents spoofing core `java.lang.*` classes). A class’s runtime identity is `(ClassLoader, FQN)`.',
    pitfall:
      'Interview classic: `ClassNotFoundException` is a checked exception from dynamic loading (`Class.forName`), whereas `NoClassDefFoundError` is a linkage `Error` when a class was present at compile time but missing or failed static initialization at runtime.',
  },
  {
    token: 'Optional',
    category: 'javaApi',
    title: 'Optional (Explicit Maybe-Absent Return Type)',
    summary:
      'Container representing an optional return value to make absence explicit in APIs (`map`, `flatMap`, `orElseGet`, `orElseThrow`).',
    pitfall:
      'Classic trap: `orElse(computeDefault())` ALWAYS evaluates `computeDefault()` even when the `Optional` is present! Use lazy `orElseGet(() -> computeDefault())` for expensive/DB calls. Avoid using `Optional` for JPA entity fields or method parameters.',
  },

  // ── JPA / Hibernate Persistence & Locking ──────────────────────────────────
  {
    token: 'EntityManager',
    category: 'jpaHibernate',
    aliases: ['PersistenceContext'],
    title: 'EntityManager / PersistenceContext (1st-Level Cache & Entity States)',
    summary:
      'Manages the **4 JPA entity states** (`Transient` → `Managed` → `Detached` → `Removed`), tracks **Dirty Checking** automatically inside a `@Transactional` boundary, and acts as the transaction-scoped **1st-Level Cache** (identity guarantee: `find` twice returns the exact same Java instance).',
    tip: 'Calling `repository.save(entity)` on an already-`Managed` entity inside `@Transactional` is redundant — Hibernate auto-flushes dirty changes before commit.',
    pitfall:
      '`EntityManager` is NOT thread-safe (Spring injects a thread-bound shared proxy). Accessing lazy associations after the persistence context closes throws `LazyInitializationException`.',
  },
  {
    token: 'EntityGraph',
    category: 'jpaHibernate',
    title: '@EntityGraph (Declarative N+1 Query Solution)',
    summary:
      'Overrides `FetchType.LAZY` per query using an SQL `LEFT OUTER JOIN` to fetch specified associations in a single round trip without changing entity-level fetch defaults.',
    tip: 'Prefer `@EntityGraph` or JPQL `JOIN FETCH` per use case rather than global `FetchType.EAGER`.',
    pitfall:
      'Pagination (`Pageable`) combined with collection `JOIN FETCH` forces Hibernate to paginate IN MEMORY (`HHH90003004`) — paginate IDs first or use `@BatchSize`!',
  },
  {
    token: 'BatchSize',
    category: 'jpaHibernate',
    title: '@BatchSize (Batched IN-Clause Lazy Loading)',
    summary:
      'Instructs Hibernate to load up to N uninitialized lazy proxies/collections at once using `WHERE fk IN (?, ?, ...)` instead of firing N separate queries.',
    tip: 'Great drop-in mitigation for N+1 queries when pagination prevents using collection `JOIN FETCH`.',
  },
  {
    token: 'Version',
    category: 'jpaHibernate',
    title: '@Version (Optimistic Locking / Lost-Update Prevention)',
    summary:
      'Adds a version column checked in `UPDATE ... SET version = v+1 WHERE id = ? AND version = v`. If another transaction updated the row concurrently (0 rows affected), Hibernate throws `OptimisticLockException` instead of silently overwriting data.',
    tip: 'Ideal for low-to-medium contention web workflows (pair with `@Retryable(OptimisticLockingFailureException.class)`).',
  },
  {
    token: 'Lock',
    category: 'jpaHibernate',
    aliases: ['LockModeType'],
    title: '@Lock / LockModeType (Optimistic vs Pessimistic DB Locking)',
    summary:
      '`PESSIMISTIC_WRITE` issues `SELECT ... FOR UPDATE` (exclusive row lock until transaction commits). `PESSIMISTIC_READ` issues a shared lock. `OPTIMISTIC` / `OPTIMISTIC_FORCE_INCREMENT` leverages `@Version`.',
    pitfall:
      'Pessimistic locks hold database row locks for the entire `@Transactional` method — keep transactions short, lock rows in deterministic ID order to avoid DB deadlocks, and configure lock timeouts.',
  },
  {
    token: 'OneToMany',
    category: 'jpaHibernate',
    aliases: ['ManyToMany'],
    title: '@OneToMany / @ManyToMany (Lazy by Default — Watch N+1 & Cascade)',
    summary:
      'Collection associations default to `FetchType.LAZY`. Iterating over children for N parent entities triggers **N+1 SQL queries** unless fetched via `JOIN FETCH`, `@EntityGraph`, or `@BatchSize`.',
    tip: 'Always prefer `mappedBy` (bidirectional) over unidirectional `@OneToMany` (which creates an extra join table or extra `UPDATE` statements). Use `Set` instead of `List` for `@ManyToMany` to avoid Hibernate deleting & reinserting all join rows on removal.',
  },
  {
    token: 'ManyToOne',
    category: 'jpaHibernate',
    aliases: ['OneToOne'],
    title: '@ManyToOne / @OneToOne (EAGER by Default — Classic Interview Trap!)',
    summary:
      'Single-ended JPA associations default to **`FetchType.EAGER`**! Every query loading parent entities eagerly joins or fires extra SELECTs for every `@ManyToOne` / `@OneToOne` association even when unused.',
    tip: 'Always declare `@ManyToOne(fetch = FetchType.LAZY)` explicitly and fetch selectively with `JOIN FETCH` / `@EntityGraph` when needed.',
  },
  {
    token: 'FetchType',
    category: 'jpaHibernate',
    title: 'FetchType (LAZY vs EAGER Loading Strategy)',
    summary:
      '`LAZY` defers loading associations via a Hibernate proxy until accessed inside an open `PersistenceContext`; `EAGER` loads immediately on every query.',
    pitfall:
      'Never set `FetchType.EAGER` to "fix" `LazyInitializationException` — it causes cascading N+1 queries and huge memory graphs. Fetch explicitly per query instead.',
  },
];

export const ALL_INTERVIEW_API_TOPICS: HelpTopicEntry[] = RAW_API_TOPICS.map((r) => ({
  id: `${r.category}:${r.token}`,
  category: r.category,
  token: r.token,
  title: r.title,
  summary: r.summary,
  tip: r.tip,
  pitfall: r.pitfall,
  example: r.example,
}));

const API_LOOKUP = new Map<string, HelpTopicEntry>();
for (const raw of RAW_API_TOPICS) {
  const entry = ALL_INTERVIEW_API_TOPICS.find((t) => t.id === `${raw.category}:${raw.token}`)!;
  API_LOOKUP.set(raw.token, entry);
  for (const alias of raw.aliases ?? []) {
    API_LOOKUP.set(alias, entry);
  }
}

// Dynamic inline trap topics (still use stable IDs so users can dismiss them individually!)
export const TRAP_TOPICS: Record<string, HelpTopicEntry> = {
  stringOrBoxedEq: {
    id: 'javaApi:equalityTrap',
    category: 'javaApi',
    token: '==',
    title: '== Reference Equality Trap (String Pool & Integer Cache)',
    summary:
      '`==` compares **object references** (memory addresses), NOT logical content! `Integer.valueOf()` caches `-128..127` (so `127 == 127` is `true`, while `128 == 128` is `false`!), and `new String("a") != "a"` despite identical text.',
    tip: 'Use `Objects.equals(a, b)` or `.equals(...)` for `String`, `Integer`, `Long`, `BigDecimal`, and value objects.',
    pitfall: 'Classic Java interview trick: `Integer a = 128, b = 128; a == b` evaluates to `false`!',
  },
  parallelStream: {
    id: 'javaApi:parallelStream',
    category: 'javaApi',
    token: 'parallelStream',
    title: 'parallelStream() (Shared ForkJoinPool.commonPool Trap)',
    summary:
      'Splits stream elements across the JVM-wide `ForkJoinPool.commonPool()` (sized to `availableProcessors() - 1`).',
    pitfall:
      'NEVER perform blocking HTTP, JDBC, or file I/O inside `parallelStream()` — it starves the shared `commonPool` used by every other `parallelStream()` and default `CompletableFuture` in the entire Spring Boot JVM!',
  },
  streamToList: {
    id: 'javaApi:streamToList',
    category: 'javaApi',
    token: 'toList',
    title: 'Stream.toList() vs Collectors.toList()',
    summary:
      'Java 16+ `Stream.toList()` returns an **unmodifiable** list (permits `null` elements, throws `UnsupportedOperationException` on `add`/`sort`). `Collectors.toList()` returns a mutable `ArrayList` (contract does not guarantee mutability). `List.copyOf()` / `Collectors.toUnmodifiableList()` reject `null` elements.',
  },
  completableFutureAsync: {
    id: 'javaApi:completableFutureAsync',
    category: 'javaApi',
    token: 'supplyAsync',
    title: 'CompletableFuture.*Async() Executor Trap',
    summary:
      'Without a second `Executor` argument, `supplyAsync`/`runAsync`/`thenApplyAsync` executes on `ForkJoinPool.commonPool()`.',
    tip: 'Pass a dedicated Spring `TaskExecutor` or `Executors.newVirtualThreadPerTaskExecutor()` for any blocking I/O work.',
  },
  executorsUnbounded: {
    id: 'javaApi:executorsFactory',
    category: 'javaApi',
    token: 'Executors',
    title: 'Executors Factory — Unbounded Queue / Thread Pool Trap',
    summary:
      '`newFixedThreadPool` / `newSingleThreadExecutor` use an unbounded `LinkedBlockingQueue` (OOM risk); `newCachedThreadPool` creates unbounded OS threads. `newVirtualThreadPerTaskExecutor()` spawns one lightweight Virtual Thread per task (never pool virtual threads!).',
    tip: 'For platform threads in Spring Boot, configure bounded `ThreadPoolTaskExecutor` with a rejection policy (`CallerRunsPolicy`).',
  },
  hashCodeEquals: {
    id: 'javaApi:hashCodeEquals',
    category: 'javaApi',
    token: 'hashCode',
    title: 'equals() / hashCode() Contract (HashMap & Set Correctness)',
    summary:
      'If `a.equals(b)` is `true`, then `a.hashCode() == b.hashCode()` MUST hold (the converse is not required — collisions are allowed).',
    pitfall:
      'Overriding `equals()` without `hashCode()` breaks `HashMap`/`HashSet` lookups. On JPA `@Entity`, never include mutable `@GeneratedValue` IDs or lazy associations in `equals`/`hashCode` if entities enter a `Set` before persisting.',
  },
  jpaSaveMethod: {
    id: 'jpaHibernate:jpaEntityMethods',
    category: 'jpaHibernate',
    token: 'EntityManager',
    title: 'JPA Entity Lifecycle: save() vs saveAndFlush() vs getReferenceById()',
    summary:
      '`save()` calls `persist()` (new/Transient) or `merge()` (Detached) — it is redundant on already-Managed entities due to Dirty Checking. `saveAndFlush()` forces immediate SQL execution. `getReferenceById()` returns a lazy proxy without hitting the DB unless a non-ID field is read.',
    tip: 'Use `getReferenceById(parentId)` when setting a foreign key on a new child entity to avoid an unnecessary `SELECT` query!',
  },
  osivConfig: {
    id: 'jpaHibernate:openInView',
    category: 'jpaHibernate',
    token: 'open-in-view',
    title: 'spring.jpa.open-in-view (OSIV — Connection Pool Exhaustion Trap!)',
    summary:
      'Spring Boot enables **Open Session In View (OSIV)** by default (`true`), keeping the Hibernate `EntityManager` and JDBC connection bound across the ENTIRE HTTP request (including controller & Jackson JSON serialization!).',
    tip: 'Set `spring.jpa.open-in-view: false` in production and fetch required data explicitly in `@Transactional(readOnly = true)` service methods via DTO projections or `@EntityGraph`.',
    pitfall:
      'With OSIV enabled, slow network clients or downstream HTTP calls inside controllers hold HikariCP database connections hostage and trigger hidden N+1 lazy queries during JSON serialization!',
  },
};

export const ALL_EXTRA_TRAP_TOPICS: HelpTopicEntry[] = Object.values(TRAP_TOPICS);

/**
 * Matches JDK Concurrency / Collections / Virtual Thread / JPA APIs and inline interview traps
 * at `(lineText, charPos)`.
 */
export function matchInterviewApiOrTrapAtPosition(
  lineText: string,
  charPos: number,
  languageId: string,
  context?: HelpMatchContext
): { topic: HelpTopicEntry; startCol: number; endCol: number } | undefined {
  if (charPos < 0 || charPos > lineText.length) return undefined;

  // 1. YAML / Properties: spring.jpa.open-in-view trap
  if (languageId === 'yaml' || languageId === 'properties') {
    const osivRe = /\b(?:spring\.jpa\.)?open-in-view\b/g;
    let m: RegExpExecArray | null;
    while ((m = osivRe.exec(lineText)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (charPos >= start && charPos <= end) {
        return { topic: TRAP_TOPICS.osivConfig, startCol: start, endCol: end };
      }
    }
    return undefined;
  }

  if (languageId !== 'java' && languageId !== 'kotlin') return undefined;

  // Skip comments & string literals
  if (context?.documentLines && context.lineIndex !== undefined) {
    if (isPositionInsideCommentOrString(context.documentLines, context.lineIndex, charPos)) {
      return undefined;
    }
  } else {
    // Lightweight single-line comment/string check
    if (/^\s*\*(?:\s|$|\/)/.test(lineText)) return undefined;
    let inD = false;
    let inS = false;
    for (let i = 0; i < Math.min(charPos, lineText.length); i++) {
      const ch = lineText[i];
      if (ch === '\\' && (inD || inS)) { i++; continue; }
      if (!inD && !inS && ch === '/' && lineText[i + 1] === '/') return undefined;
      if (ch === '"' && !inS) inD = !inD;
      else if (ch === "'" && !inD) inS = !inS;
    }
    if (inD || inS) return undefined;
  }

  // 2. Check `==` operator on String literal or likely boxed comparison
  const eqRe = /(?<![=!<>])==(?!=)/g;
  let eqM: RegExpExecArray | null;
  while ((eqM = eqRe.exec(lineText)) !== null) {
    const start = eqM.index;
    const end = start + 2;
    if (charPos >= start && charPos <= end) {
      const before = lineText.slice(0, start);
      const after = lineText.slice(end);
      // Only trigger when comparing against a String literal or boxed Integer/Long/String type on line
      if (
        /"[^"]*"\s*$/.test(before) ||
        /^\s*"[^"]*"/.test(after) ||
        /\b(?:String|Integer|Long|Short|Byte|BigDecimal)\b/.test(lineText)
      ) {
        return { topic: TRAP_TOPICS.stringOrBoxedEq, startCol: start, endCol: end };
      }
    }
  }

  // 3. Expand word at charPos
  const isIdent = (c: string | undefined) => Boolean(c && /[A-Za-z0-9_]/.test(c));
  let start = charPos;
  let end = charPos;
  while (start > 0 && isIdent(lineText[start - 1])) start--;
  while (end < lineText.length && isIdent(lineText[end])) end++;
  if (start === end) return undefined;

  const word = lineText.slice(start, end);
  const before = lineText.slice(0, start);
  const after = lineText.slice(end);

  // 3a. Specific method-level interview traps
  if (word === 'parallelStream' && /^\s*\(/.test(after)) {
    return { topic: TRAP_TOPICS.parallelStream, startCol: start, endCol: end };
  }
  if (word === 'toList' && /\.\s*$/.test(before) && /^\s*\(/.test(after)) {
    return { topic: TRAP_TOPICS.streamToList, startCol: start, endCol: end };
  }
  if (
    (word === 'supplyAsync' || word === 'runAsync' || word === 'thenApplyAsync') &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.completableFutureAsync, startCol: start, endCol: end };
  }
  if (
    (word === 'newFixedThreadPool' ||
      word === 'newCachedThreadPool' ||
      word === 'newSingleThreadExecutor' ||
      word === 'newVirtualThreadPerTaskExecutor') &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.executorsUnbounded, startCol: start, endCol: end };
  }
  if (
    (word === 'hashCode' || word === 'equals') &&
    /\b(?:public\s+)?(?:int\s+|boolean\s+)$/.test(before) &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.hashCodeEquals, startCol: start, endCol: end };
  }
  if (
    (word === 'saveAndFlush' || word === 'getReferenceById' || word === 'getById') &&
    /\.\s*$/.test(before) &&
    /^\s*\(/.test(after)
  ) {
    return { topic: TRAP_TOPICS.jpaSaveMethod, startCol: start, endCol: end };
  }

  // 3b. Direct API / JPA annotation lookup (allow `@EntityGraph`, `@Version`, `@OneToMany`, `@Lock`, `@BatchSize`, `@PersistenceContext`)
  const topic = API_LOOKUP.get(word);
  if (topic) {
    // Don't trigger on lowercase method/property names after `.` unless it's an uppercase type or annotation
    if (start > 0 && lineText[start - 1] === '.' && !/^[A-Z]/.test(word)) {
      return undefined;
    }
    return { topic, startCol: start, endCol: end };
  }

  return undefined;
}
