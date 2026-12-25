/**
 * Pure Spring Internals hover explainers and interview-grade static trap detectors:
 * - @Transactional Propagation & Isolation Matrix + proxy traps
 * - @Configuration Full vs Lite mode (proxyBeanMethods)
 * - @Scope / singleton-injecting-prototype scope mismatch detection
 * - Servlet Filter vs HandlerInterceptor vs AOP vs @RestControllerAdvice pipeline order
 * - equals() / hashCode() imbalance & JPA default-EAGER association traps
 */

export interface RichSpringHoverInfo {
  title: string;
  markdown: string;
  topicId: string;
}

export interface StaticInterviewWarning {
  code:
    | 'spring-bean-scope-mismatch'
    | 'java-equals-hashcode-contract'
    | 'jpa-eager-fetch-trap'
    | 'spring-config-lite-interbean'
    | 'jpa-osiv-enabled';
  line: number;
  message: string;
  severity: 'warning' | 'info';
}

const PROPAGATION_DETAILS: Record<string, { behavior: string; trap: string }> = {
  REQUIRED: {
    behavior: 'Joins the caller’s active transaction, or starts a new one if none exists *(default)*.',
    trap: 'If an inner `REQUIRED` method throws a `RuntimeException` and the outer method catches it, Spring ALREADY marked the shared physical transaction `rollback-only` → outer commit throws **`UnexpectedRollbackException`**!',
  },
  REQUIRES_NEW: {
    behavior: 'Suspends any active outer transaction and ALWAYS starts a brand-new independent physical transaction.',
    trap: '**HikariCP Connection-Pool Deadlock Trap:** opens a **2nd JDBC connection** while the outer transaction still holds the 1st! If all pool connections are busy in outer transactions waiting for inner `REQUIRES_NEW` connections, the entire pool deadlocks until connection timeout.',
  },
  NESTED: {
    behavior: 'Creates a JDBC **`SAVEPOINT`** inside the existing transaction so the inner method can roll back partially without rolling back the outer transaction.',
    trap: 'Works cleanly with JDBC (`DataSourceTransactionManager`), but standard **`JpaTransactionManager` (Hibernate) does NOT support `NESTED` savepoints** by default.',
  },
  SUPPORTS: {
    behavior: 'Joins an existing transaction if one exists; otherwise runs non-transactionally.',
    trap: 'Non-transactional reads can still hit DB autocommit per query — avoid for multi-statement consistency.',
  },
  MANDATORY: {
    behavior: 'Requires an active transaction from the caller; throws `IllegalTransactionStateException` if called without one.',
    trap: 'Great for enforcing that an internal helper is never accidentally invoked outside a service transaction.',
  },
  NOT_SUPPORTED: {
    behavior: 'Suspends any active transaction and runs non-transactionally (useful around slow external HTTP calls).',
    trap: 'Remember the outer transaction STILL holds its JDBC connection open while suspended unless refactored outside the transaction boundary.',
  },
  NEVER: {
    behavior: 'Throws `IllegalTransactionStateException` if an active transaction already exists.',
    trap: 'Useful to guard operations that must never run inside a DB transaction.',
  },
};

const ISOLATION_MATRIX: Array<{
  level: string;
  dirty: string;
  nonRepeatable: string;
  phantom: string;
  note: string;
}> = [
  {
    level: 'READ_UNCOMMITTED',
    dirty: 'Possible',
    nonRepeatable: 'Possible',
    phantom: 'Possible',
    note: 'Reads uncommitted changes (Postgres treats this as READ_COMMITTED).',
  },
  {
    level: 'READ_COMMITTED',
    dirty: 'Prevented',
    nonRepeatable: 'Possible',
    phantom: 'Possible',
    note: 'Default in PostgreSQL & Oracle; each SELECT sees latest committed snapshot.',
  },
  {
    level: 'REPEATABLE_READ',
    dirty: 'Prevented',
    nonRepeatable: 'Prevented',
    phantom: 'Prevented (MVCC) / Possible (SQL std)',
    note: 'Default in MySQL InnoDB; Postgres MVCC prevents phantoms too (watch for serialization errors on concurrent updates).',
  },
  {
    level: 'SERIALIZABLE',
    dirty: 'Prevented',
    nonRepeatable: 'Prevented',
    phantom: 'Prevented',
    note: 'Strictest isolation; high contention / serialization retries required under concurrent load.',
  },
];

/**
 * Builds a rich interview-grade Markdown explanation for a `@Transactional(...)` annotation block.
 */
export function explainTransactionalAnnotation(annotationText: string): RichSpringHoverInfo {
  const propMatch = annotationText.match(/propagation\s*=\s*(?:Propagation\.)?([A-Z_]+)/);
  const isoMatch = annotationText.match(/isolation\s*=\s*(?:Isolation\.)?([A-Z_]+)/);
  const readOnly = /\breadOnly\s*=\s*true\b/.test(annotationText);
  const hasRollbackFor = /\brollbackFor(?:ClassName)?\s*=/.test(annotationText);
  const timeoutMatch = annotationText.match(/\btimeout\s*=\s*(\d+)/);

  const propagation = propMatch ? propMatch[1] : 'REQUIRED';
  const isolation = isoMatch ? isoMatch[1] : 'DEFAULT';
  const propInfo = PROPAGATION_DETAILS[propagation] ?? PROPAGATION_DETAILS.REQUIRED;

  const lines: string[] = [
    `$(database) **Spring \`@Transactional\` Internals**  \`${propagation}\` · \`${isolation}\`${readOnly ? ' · `readOnly`' : ''}${timeoutMatch ? ` · \`timeout=${timeoutMatch[1]}s\`` : ''}`,
    '',
    `- **Propagation (\`${propagation}\`):** ${propInfo.behavior}`,
    `- **Watch out:** ${propInfo.trap}`,
  ];

  if (readOnly) {
    lines.push(
      `- **\`readOnly = true\` Optimization:** Skips Hibernate dirty-checking snapshots (lower CPU/RAM) and allows read-replica routing or \`FlushMode.MANUAL\`.`
    );
  }
  if (!hasRollbackFor) {
    lines.push(
      `- **Rollback Rule (Default):** Rolls back ONLY on unchecked \`RuntimeException\` / \`Error\` — checked \`Exception\`s **COMMIT** unless you specify \`rollbackFor = Exception.class\`!`
    );
  }

  lines.push(
    '',
    '**Isolation Anomaly Matrix:**',
    '| Level | Dirty Read | Non-Repeatable | Phantom Read |',
    '|---|---|---|---|'
  );
  for (const row of ISOLATION_MATRIX) {
    const mark = row.level === isolation ? `**\`${row.level}\` ◀**` : `\`${row.level}\``;
    lines.push(`| ${mark} | ${row.dirty} | ${row.nonRepeatable} | ${row.phantom} |`);
  }

  lines.push(
    '',
    '$(warning) **4 Classic `@Transactional` Interview Traps:** (1) Self-invocation (`this.m()`) bypasses the Spring AOP proxy; (2) `private` / `final` methods cannot be proxied; (3) Checked exceptions commit by default; (4) `@Async` / new threads do NOT inherit the `ThreadLocal` transaction context.'
  );

  return {
    title: `Spring @Transactional (${propagation} / ${isolation})`,
    markdown: lines.join('\n'),
    topicId: 'springInternals:Transactional',
  };
}

/**
 * Builds a rich explanation for `@Configuration` (Full CGLIB mode vs Lite `proxyBeanMethods = false` mode).
 */
export function explainConfigurationAnnotation(annotationText: string): RichSpringHoverInfo {
  const isLite = /\bproxyBeanMethods\s*=\s*false\b/.test(annotationText);
  const lines: string[] = isLite
    ? [
        `$(gear) **Spring \`@Configuration(proxyBeanMethods = false)\` — Lite Mode**`,
        '',
        'Spring does **NOT** generate a CGLIB subclass proxy for this configuration class (faster startup, lower Metaspace footprint — used across Spring Boot AutoConfiguration).',
        '',
        '$(warning) **Interview Trap:** Calling another `@Bean` method directly (`return new A(otherBean());`) invokes a plain Java method and creates a **BRAND-NEW instance** instead of returning the singleton from the IoC container! Always receive sibling beans as **method parameters** (`@Bean A a(B b)`).',
      ]
    : [
        `$(gear) **Spring \`@Configuration\` — Full Mode (\`proxyBeanMethods = true\`)**`,
        '',
        'Spring enhances this class with a **CGLIB subclass proxy** (`ConfigurationClassEnhancer`) that intercepts inter-`@Bean` method calls so calling `otherBean()` inside another `@Bean` method returns the **same managed singleton** instead of instantiating a new object.',
        '',
        '$(sparkle) **Interview Compare:** Putting `@Bean` inside a plain `@Component` (or `@Configuration(proxyBeanMethods = false)`) runs in **Lite Mode** — no CGLIB interception, faster boot, and sibling dependencies must be injected via method parameters.',
      ];

  return {
    title: isLite ? '@Configuration (Lite Mode)' : '@Configuration (Full CGLIB Mode)',
    markdown: lines.join('\n'),
    topicId: 'springInternals:Configuration',
  };
}

/**
 * Builds a rich explanation for `@Scope`, `@RequestScope`, `@SessionScope` and the singleton-injecting-prototype trap.
 */
export function explainScopeAnnotation(annName: string, annotationText: string): RichSpringHoverInfo {
  const isProxyConfigured = /\bproxyMode\s*=\s*ScopedProxyMode\.(?:TARGET_CLASS|INTERFACES)\b/.test(
    annotationText
  );
  const isPrototype = annName === 'Scope' && /prototype/i.test(annotationText);
  const isWebScope =
    annName === 'RequestScope' ||
    annName === 'SessionScope' ||
    (annName === 'Scope' && /\b(?:request|session|websocket)\b/i.test(annotationText));

  const lines: string[] = [
    `$(symbol-event) **Spring Bean Scope (\`@${annName}\`)**`,
    '',
  ];

  if (isPrototype) {
    lines.push(
      'Creates a **fresh instance every time** the container resolves this bean. Note: Spring does **NOT** manage `@PreDestroy` cleanup for `prototype` beans!',
      '',
      '$(warning) **Classic Interview Trap (Scope Mismatch):** Injecting a `prototype` bean directly into a default `singleton` `@Service` injects it **ONLY ONCE** at startup — it silently behaves like a singleton!',
      '$(sparkle) **Fixes:** Inject `ObjectProvider<MyProto>` (call `provider.getObject()`), use `@Lookup`, or set `proxyMode = ScopedProxyMode.TARGET_CLASS`.'
    );
  } else if (isWebScope) {
    lines.push(
      `Binds one bean instance per HTTP ${annName === 'SessionScope' || /session/i.test(annotationText) ? 'session' : 'request'}.` +
        (annName === 'RequestScope' || annName === 'SessionScope'
          ? ' (`@RequestScope` / `@SessionScope` automatically set `proxyMode = ScopedProxyMode.TARGET_CLASS` so singletons can inject a thread-safe proxy!)'
          : isProxyConfigured
            ? ' `proxyMode` is configured so singleton beans safely receive a scoped proxy.'
            : ' **Warning:** Injecting this into a singleton requires `proxyMode = ScopedProxyMode.TARGET_CLASS` or `ObjectProvider<T>`.')
    );
  } else {
    lines.push(
      'Spring’s default scope is **`singleton`** (one shared instance per `ApplicationContext`, NOT per JVM). Keep singleton beans **stateless** — never store per-request data in instance fields!'
    );
  }

  return {
    title: `Spring @${annName}`,
    markdown: lines.join('\n'),
    topicId: 'springInternals:Scope',
  };
}

/**
 * Rich hover explaining exact Spring Web Request execution order when hovering on
 * Filter / HandlerInterceptor / SecurityFilterChain / @RestControllerAdvice / @Aspect.
 */
export function explainWebPipelineSymbol(symbol: string): RichSpringHoverInfo | undefined {
  const pipeline =
    '`HTTP` → **1. Servlet Filter (`SecurityFilterChain`)** → **2. `DispatcherServlet`** → **3. `HandlerInterceptor.preHandle`** → **4. AOP Proxy (`@Aspect`/`@Transactional`)** → **5. `@Controller`** → **6. `@RestControllerAdvice`** → **7. `postHandle` / `afterCompletion`**';

  if (symbol === 'OncePerRequestFilter' || symbol === 'Filter' || symbol === 'SecurityFilterChain') {
    return {
      title: `Spring Web Pipeline: ${symbol}`,
      markdown: [
        `$(layers) **Request Pipeline Stage 1 — Servlet Filter (\`${symbol}\`)**`,
        '',
        pipeline,
        '',
        `- Runs **OUTSIDE** \`DispatcherServlet\` (Servlet container level, before Spring MVC knows which \`@Controller\` handles the request).`,
        `- \`OncePerRequestFilter\` guarantees single execution even on internal \`FORWARD\`/\`ERROR\` dispatches.`,
        '',
        `$(warning) **Classic Interview Trap:** Exceptions thrown inside a Servlet \`Filter\` (including Spring Security auth filters) are **NOT caught by \`@RestControllerAdvice\` / \`@ExceptionHandler\`**! Handle them via \`AuthenticationEntryPoint\` / \`AccessDeniedHandler\` or delegate to \`HandlerExceptionResolver\`.`,
      ].join('\n'),
      topicId: 'springInternals:WebPipeline',
    };
  }

  if (symbol === 'HandlerInterceptor') {
    return {
      title: 'Spring Web Pipeline: HandlerInterceptor',
      markdown: [
        `$(layers) **Request Pipeline Stage 3 — \`HandlerInterceptor\`**`,
        '',
        pipeline,
        '',
        '- Runs **INSIDE** `DispatcherServlet` with full access to the resolved `HandlerMethod` (controller class, method, annotations) and Spring beans.',
        '- `preHandle` (before controller; returning `false` short-circuits), `postHandle` (after controller, skipped on exception), `afterCompletion` (always runs after view/response, ideal for cleanup).',
      ].join('\n'),
      topicId: 'springInternals:WebPipeline',
    };
  }

  if (symbol === 'RestControllerAdvice' || symbol === 'ControllerAdvice' || symbol === 'ExceptionHandler') {
    return {
      title: `Spring Web Pipeline: @${symbol}`,
      markdown: [
        `$(layers) **Request Pipeline Stage 6 — \`@${symbol}\`**`,
        '',
        pipeline,
        '',
        '- Intercepts exceptions thrown from `@Controller` / `@RestController` methods (and nested services) via `ExceptionHandlerExceptionResolver`.',
        '- $(warning) **Interview Trap:** Does **NOT** catch exceptions thrown earlier in Servlet `Filter`s or Spring Security’s `SecurityFilterChain`!',
      ].join('\n'),
      topicId: 'springInternals:WebPipeline',
    };
  }

  if (symbol === 'Aspect') {
    return {
      title: 'Spring AOP Proxy (@Aspect — JDK Dynamic Proxy vs CGLIB)',
      markdown: [
        `$(layers) **Spring AOP Proxy (\`@Aspect\`)**`,
        '',
        pipeline,
        '',
        '- **Spring Boot Default:** Uses **CGLIB subclass proxies** (`spring.aop.proxy-target-class=true`) so both interfaces and concrete classes can be proxied. Classic Spring Framework defaulted to JDK Dynamic Proxies for interface-backed beans.',
        '- **Limitations (Runtime Proxy AOP, NOT AspectJ bytecode weaving):** Cannot intercept `private`/`final` methods, `final` classes, or internal self-calls (`this.method()`).',
      ].join('\n'),
      topicId: 'springInternals:Aspect',
    };
  }

  return undefined;
}

// ── Pure Static Interview-Trap Detectors (for SpringDiagnosticsManager) ──────

/**
 * Detects top-level/nested Java classes that override `equals(Object)` without `hashCode()`
 * or `hashCode()` without `equals()`.
 */
export function findEqualsHashCodeImbalances(source: string): StaticInterviewWarning[] {
  const warnings: StaticInterviewWarning[] = [];
  // Skip records (javac auto-generates both) and Lombok @Data/@Value/@EqualsAndHashCode classes
  if (/@(?:Data|Value|EqualsAndHashCode)\b/.test(source)) return warnings;

  const lines = source.split(/\r?\n/);
  let equalsLine = -1;
  let hashCodeLine = -1;
  let isRecordOrInterface = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:public\s+)?(?:sealed\s+|non-sealed\s+|final\s+|abstract\s+)?(?:record|interface)\s+\w+/.test(line)) {
      isRecordOrInterface = true;
    }
    if (/\bpublic\s+boolean\s+equals\s*\(\s*(?:final\s+)?Object\s+\w+\s*\)/.test(line)) {
      equalsLine = i;
    }
    if (/\bpublic\s+int\s+hashCode\s*\(\s*\)/.test(line)) {
      hashCodeLine = i;
    }
  }

  if (isRecordOrInterface) return warnings;

  if (equalsLine >= 0 && hashCodeLine < 0) {
    warnings.push({
      code: 'java-equals-hashcode-contract',
      line: equalsLine,
      severity: 'warning',
      message:
        'Class overrides `equals(Object)` without overriding `hashCode()` — violates the Java Object contract and breaks `HashMap` / `HashSet` lookups.',
    });
  } else if (hashCodeLine >= 0 && equalsLine < 0) {
    warnings.push({
      code: 'java-equals-hashcode-contract',
      line: hashCodeLine,
      severity: 'warning',
      message:
        'Class overrides `hashCode()` without overriding `equals(Object)` — violates the Java Object contract for hash-based collections.',
    });
  }

  return warnings;
}

/**
 * Detects JPA `@ManyToOne` / `@OneToOne` associations that default to `FetchType.EAGER`
 * (or explicit `FetchType.EAGER` on `@OneToMany` / `@ManyToMany`).
 */
export function findJpaEagerRelationTraps(source: string): StaticInterviewWarning[] {
  if (!/@Entity\b/.test(source)) return [];
  const warnings: StaticInterviewWarning[] = [];
  const lines = source.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const singleM = line.match(/@(ManyToOne|OneToOne)\b([^;]*)/);
    if (singleM) {
      const args = singleM[2] ?? '';
      if (!/FetchType\.LAZY/.test(args)) {
        warnings.push({
          code: 'jpa-eager-fetch-trap',
          line: i,
          severity: 'info',
          message: `JPA @${singleM[1]} defaults to FetchType.EAGER — can trigger hidden N+1 queries and unnecessary joins. Prefer @${singleM[1]}(fetch = FetchType.LAZY) + @EntityGraph / JOIN FETCH when needed.`,
        });
      }
      continue;
    }

    const collM = line.match(/@(OneToMany|ManyToMany)\b([^;]*)/);
    if (collM && /FetchType\.EAGER/.test(collM[2] ?? '')) {
      warnings.push({
        code: 'jpa-eager-fetch-trap',
        line: i,
        severity: 'warning',
        message: `Explicit FetchType.EAGER on @${collM[1]} eagerly loads the entire collection on every query (N+1 & Cartesian product risk). Switch to FetchType.LAZY and use @EntityGraph or @BatchSize.`,
      });
    }
  }

  return warnings;
}

/**
 * Detects `@Configuration(proxyBeanMethods = false)` (Lite Mode) classes where one `@Bean`
 * method directly invokes another `@Bean` method — bypassing singleton caching.
 */
export function findLiteConfigInterBeanCalls(source: string): StaticInterviewWarning[] {
  if (!/@Configuration\s*\([^)]*proxyBeanMethods\s*=\s*false[^)]*\)/.test(source)) {
    return [];
  }
  const lines = source.split(/\r?\n/);
  const beanMethodNames = new Set<string>();
  const beanMethodLines = new Map<string, number>();

  for (let i = 0; i < lines.length; i++) {
    if (/@Bean\b/.test(lines[i])) {
      for (let j = i; j <= Math.min(lines.length - 1, i + 4); j++) {
        const m = lines[j].match(
          /(?:public|protected|private)?\s*(?:static\s+)?[\w<>?.,[\]\s]+\s+([a-zA-Z_$][\w$]*)\s*\(/
        );
        if (m && !lines[j].trimStart().startsWith('@')) {
          beanMethodNames.add(m[1]);
          beanMethodLines.set(m[1], j);
          break;
        }
      }
    }
  }

  if (beanMethodNames.size < 2) return [];
  const warnings: StaticInterviewWarning[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\/\//.test(line)) continue;
    for (const name of beanMethodNames) {
      if (beanMethodLines.get(name) === i) continue;
      // Direct call `otherBean()` (not `obj.otherBean()` and not method declaration)
      const callRe = new RegExp(`(?<![.\\w])${name}\\s*\\(`);
      if (callRe.test(line)) {
        warnings.push({
          code: 'spring-config-lite-interbean',
          line: i,
          severity: 'warning',
          message: `Direct inter-@Bean call \`${name}()\` inside \`@Configuration(proxyBeanMethods = false)\` (Lite Mode) creates a NEW instance instead of returning the Spring singleton! Inject it as a @Bean method parameter instead.`,
        });
      }
    }
  }
  return warnings;
}

export interface ScopeBeanMeta {
  typeName: string;
  scope: 'singleton' | 'prototype' | 'request' | 'session';
  hasScopedProxy: boolean;
}

/**
 * Extracts explicit Spring bean scope metadata from a Java/Kotlin source file.
 */
export function detectDeclaredBeanScopes(source: string): Map<string, ScopeBeanMeta> {
  const out = new Map<string, ScopeBeanMeta>();
  const lines = source.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const clsM = lines[i].match(/\b(?:class|record)\s+([A-Z][A-Za-z0-9_]*)\b/);
    if (!clsM) continue;
    const typeName = clsM[1];
    // Look up to 6 lines above the class declaration for @Scope / @RequestScope / @SessionScope
    const header = lines.slice(Math.max(0, i - 6), i + 1).join('\n');
    if (/@RequestScope\b/.test(header)) {
      out.set(typeName, { typeName, scope: 'request', hasScopedProxy: true });
    } else if (/@SessionScope\b/.test(header)) {
      out.set(typeName, { typeName, scope: 'session', hasScopedProxy: true });
    } else {
      const scopeM = header.match(/@Scope\s*\(([^)]*)\)/);
      if (scopeM) {
        const args = scopeM[1];
        const hasScopedProxy = /ScopedProxyMode\.(?:TARGET_CLASS|INTERFACES)/.test(args);
        if (/prototype/i.test(args)) {
          out.set(typeName, { typeName, scope: 'prototype', hasScopedProxy });
        } else if (/request/i.test(args)) {
          out.set(typeName, { typeName, scope: 'request', hasScopedProxy });
        } else if (/session/i.test(args)) {
          out.set(typeName, { typeName, scope: 'session', hasScopedProxy });
        }
      }
    }
  }

  return out;
}

/**
 * Detects singleton beans directly injecting a narrower-scoped (`prototype`/`request`/`session`)
 * bean without `ObjectProvider<T>`, `Provider<T>`, or `ScopedProxyMode`.
 */
export function findBeanScopeMismatches(
  scopesByType: Map<string, ScopeBeanMeta>,
  injections: Array<{ enclosingClass: string; targetType: string; fieldOrParamName: string; line: number }>
): StaticInterviewWarning[] {
  const warnings: StaticInterviewWarning[] = [];
  for (const inj of injections) {
    const cleanTarget = inj.targetType.replace(/<.*>$/, '').trim();
    // Safe wrappers: ObjectProvider<T>, ObjectFactory<T>, Provider<T>
    if (/^(?:ObjectProvider|ObjectFactory|Provider)$/.test(cleanTarget)) continue;

    const targetMeta = scopesByType.get(cleanTarget);
    if (!targetMeta || targetMeta.scope === 'singleton' || targetMeta.hasScopedProxy) continue;

    const enclosingMeta = scopesByType.get(inj.enclosingClass);
    const enclosingScope = enclosingMeta?.scope ?? 'singleton';
    if (enclosingScope !== 'singleton') continue;

    warnings.push({
      code: 'spring-bean-scope-mismatch',
      line: inj.line,
      severity: 'warning',
      message: `Spring scope mismatch: singleton bean '${inj.enclosingClass}' directly injects @Scope("${targetMeta.scope}") bean '${cleanTarget}' ('${inj.fieldOrParamName}'). It will be instantiated ONLY ONCE! Use ObjectProvider<${cleanTarget}>, @Lookup, or proxyMode = ScopedProxyMode.TARGET_CLASS.`,
    });
  }
  return warnings;
}
