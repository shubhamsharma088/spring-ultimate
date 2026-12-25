import { describe, expect, it, vi } from 'vitest';
vi.mock('vscode', () => ({ CodeActionKind: { QuickFix: 'quickfix' } }));
import { analyzeSpringCron, findScheduledCronSites } from '../src/navigation/springCronHelper';
import { analyzeJpaQueries } from '../src/navigation/jpaQueryValidator';
import {
  buildSecurityAccessMatrix,
  matchSpringPathPattern,
  parseSecurityMatcherRules,
} from '../src/navigation/securityMatrixHelper';
import { buildProfileConfigDiff } from '../src/navigation/profileDiffHelper';
import {
  exportEndpointsToHttpCollection,
  exportEndpointsToOpenApiYaml,
} from '../src/endpoints/endpointExporter';
import {
  addRollbackForToTransactional,
  buildMissingJavaImportEdit,
  convertSynchronizedBlockToReentrantLock,
  detectPersistenceNamespace,
  disableOpenInViewOnLine,
  fixFiveFieldSpringCron,
  rewriteAnnotationToLazyFetch,
  wrapInjectionWithObjectProvider,
} from '../src/navigation/springQuickFixHelper';
import { diffThreadDumpSnapshots } from '../src/actuator/threadDiff';
import { parseActuatorStartupPayload } from '../src/actuator/startupInspector';
import { parseClassLoaderStatsOutput, parseHeapInfoOutput } from '../src/actuator/jvmInspector';
import { parsePropertiesConfig, toCanonicalSpringPropertyKey } from '../src/index/yamlParser';
import {
  evaluateSpringBootVersion,
  FALLBACK_SPRING_BOOT_GENERATIONS,
} from '../src/diagnostics/springVersionChecker';
import { fetchActuatorSnapshot, normalizeResilienceMap } from '../src/actuator/actuatorClient';
import { DEFAULT_FEATURE_FLAGS, isFeatureEnabledByConfig } from '../src/config/featureFlags';
import {
  buildAvailableProjectModules,
  isPathInModule,
  matchJvmToModule,
  selectModuleScopedBuildFiles,
} from '../src/index/moduleScopeHelper';
import {
  parseWindowsNetstatListeningPid,
  parseWindowsNetstatPortsForPid,
} from '../src/runtime/workspaceJvmMatcher';
import { clearMcpScanCache } from '../src/mcp/mcpWorkspaceScanner';
import { renderWebviewIconSvg, WEBVIEW_ICON_PATHS, WebviewIconName } from '../src/workbench/webviewIcons';
import { clearResolvedToolCache, resolveJdkTool } from '../src/utils/exec';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

describe('springCronHelper', () => {
  const fixedNow = new Date('2026-01-05T08:00:00Z'); // Monday 08:00:00 UTC

  it('explains 6-field weekday Spring cron and computes exact next 5 fire times', () => {
    const res = analyzeSpringCron('0 30 9 * * MON-FRI', fixedNow, 5);
    expect(res.valid).toBe(true);
    expect(res.isFiveFieldMistake).toBeFalsy();
    expect(res.summary).toContain('09:30');
    expect(res.summary).toContain('Mon–Fri');
    expect(res.nextRuns).toHaveLength(5);
    expect(res.nextRuns[0]).toBe('2026-01-05 09:30:00 UTC');
    expect(res.nextRuns[4]).toBe('2026-01-09 09:30:00 UTC');
  });

  it('supports step expressions (*/15) and Spring macros (@daily, @hourly, disabled "-")', () => {
    const step = analyzeSpringCron('0 */15 * * * *', fixedNow, 3);
    expect(step.valid).toBe(true);
    expect(step.summary.toLowerCase()).toContain('every 15 minutes');
    expect(step.nextRuns).toEqual([
      '2026-01-05 08:15:00 UTC',
      '2026-01-05 08:30:00 UTC',
      '2026-01-05 08:45:00 UTC',
    ]);

    const daily = analyzeSpringCron('@daily', fixedNow, 2);
    expect(daily.valid).toBe(true);
    expect(daily.nextRuns[0]).toBe('2026-01-06 00:00:00 UTC');

    const disabled = analyzeSpringCron('-', fixedNow, 5);
    expect(disabled.valid).toBe(true);
    expect(disabled.summary).toContain('Disabled');
    expect(disabled.nextRuns).toHaveLength(0);

    const prop = analyzeSpringCron('${app.sync.cron}', fixedNow, 5);
    expect(prop.valid).toBe(true);
    expect(prop.summary).toContain('${app.sync.cron}');
  });

  it('flags 5-field Unix cron mistake with actionable 6-field fix hint', () => {
    const res = analyzeSpringCron('*/5 * * * *', fixedNow, 5);
    expect(res.valid).toBe(false);
    expect(res.isFiveFieldMistake).toBe(true);
    expect(res.error).toContain('0 */5 * * * *');
  });

  it('finds @Scheduled(cron = "...") sites with exact line and column offsets', () => {
    const src = [
      'class Jobs {',
      '  @Scheduled(cron = "0 0 2 * * *")',
      '  void nightly() {}',
      '  @Scheduled(cron = "*/10 * * * *")',
      '  void bad() {}',
      '}',
    ].join('\n');
    const sites = findScheduledCronSites(src);
    expect(sites).toHaveLength(2);
    expect(sites[0]).toMatchObject({ line: 1, expr: '0 0 2 * * *' });
    expect(sites[1]).toMatchObject({ line: 3, expr: '*/10 * * * *' });
  });
});

describe('jpaQueryValidator', () => {
  it('detects unknown named parameters, out-of-range positional parameters, and missing @Modifying', () => {
    const src = `
public interface OrderRepo extends JpaRepository<Order, Long> {
  @Query("SELECT o FROM Order o WHERE o.status = :status AND o.tenantId = :tenantId")
  List<Order> findActive(@Param("status") String status);

  @Query("SELECT o FROM Order o WHERE o.id = ?1 AND o.code = ?3")
  Optional<Order> findByIdAndCode(Long id, String code);

  @Query("UPDATE Order o SET o.status = :st WHERE o.id = :id")
  int markStatus(@Param("st") String st, @Param("id") Long id);
}
`;
    const summaries = analyzeJpaQueries(src);
    const findings = summaries.flatMap((s) => s.findings);
    expect(findings.some((f) => f.code === 'jpa-query-unknown-param' && f.message.includes(':tenantId'))).toBe(true);
    expect(findings.some((f) => f.code === 'jpa-query-unknown-param' && f.message.includes('?3'))).toBe(true);
    expect(findings.some((f) => f.code === 'jpa-query-missing-modifying')).toBe(true);
  });

  it('detects JOIN FETCH + Pageable HHH90003004 memory-pagination hazard', () => {
    const src = `
public interface OrderRepo extends JpaRepository<Order, Long> {
  @Query("SELECT o FROM Order o JOIN FETCH o.items WHERE o.status = :status")
  Page<Order> findWithItems(@Param("status") String status, Pageable pageable);
}
`;
    const findings = analyzeJpaQueries(src).flatMap((s) => s.findings);
    expect(findings.some((f) => f.code === 'jpa-query-join-fetch-pageable')).toBe(true);
  });

  it('ignores Postgres ::type casts, SpEL :#{...}, and valid @Modifying queries in text blocks', () => {
    const src = `
public interface OrderRepo extends JpaRepository<Order, Long> {
  @Modifying
  @Query(value = """
      UPDATE orders
      SET amount = (:amount)::numeric
      WHERE tenant = :#{#tenant} AND id = :id
      """, nativeQuery = true)
  int updateAmount(@Param("amount") BigDecimal amount, @Param("id") Long id);
}
`;
    const summaries = analyzeJpaQueries(src);
    expect(summaries).toHaveLength(1);
    expect(summaries[0].findings).toHaveLength(0);
  });
});

describe('securityMatrixHelper', () => {
  it('matches Spring PathPatterns accurately', () => {
    expect(matchSpringPathPattern('/api/public/**', '/api/public/health')).toBe(true);
    expect(matchSpringPathPattern('/api/orders/*', '/api/orders/{id}')).toBe(true);
    expect(matchSpringPathPattern('/api/orders/*', '/api/orders/{id}/items')).toBe(false);
    expect(matchSpringPathPattern('/admin/**', '/api/orders')).toBe(false);
  });

  it('evaluates SecurityFilterChain rules first-match-wins, detects unreachable rules, and warns on public mutating endpoints', () => {
    const secSrc = `
@Configuration
public class SecurityConfig {
  @Bean
  SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
    return http.authorizeHttpRequests(auth -> auth
      .requestMatchers("/api/public/**", "/auth/login").permitAll()
      .requestMatchers(HttpMethod.POST, "/api/orders/**").permitAll()
      .requestMatchers("/api/admin/**").hasRole("ADMIN")
      .anyRequest().authenticated()
      .requestMatchers("/api/dead-rule/**").permitAll()
    ).build();
  }
}
`;
    const rules = parseSecurityMatcherRules(secSrc, 'SecurityConfig', 'file:///SecurityConfig.java');
    expect(rules).toHaveLength(5);
    expect(rules[1].httpMethod).toBe('POST');

    const matrix = buildSecurityAccessMatrix(rules, [
      { httpMethod: 'GET', path: '/api/public/ping', controllerClass: 'PubCtrl', methodName: 'ping', uri: 'u1', line: 10 },
      { httpMethod: 'POST', path: '/auth/login', controllerClass: 'AuthCtrl', methodName: 'login', uri: 'u2', line: 12 },
      { httpMethod: 'POST', path: '/api/orders/create', controllerClass: 'OrderCtrl', methodName: 'create', uri: 'u3', line: 20 },
      { httpMethod: 'DELETE', path: '/api/admin/users/{id}', controllerClass: 'AdminCtrl', methodName: 'del', uri: 'u4', line: 30 },
      { httpMethod: 'GET', path: '/api/profile', controllerClass: 'UserCtrl', methodName: 'me', uri: 'u5', line: 40 },
    ]);

    expect(matrix.unreachableRules).toHaveLength(1);
    expect(matrix.unreachableRules[0].rule.patterns).toEqual(['/api/dead-rule/**']);

    expect(matrix.endpoints[0].access).toBe('PUBLIC');
    expect(matrix.endpoints[0].riskWarning).toBeUndefined();
    expect(matrix.endpoints[1].access).toBe('PUBLIC');
    expect(matrix.endpoints[1].riskWarning).toBeUndefined(); // /auth/login is an auth route
    expect(matrix.endpoints[2].access).toBe('PUBLIC');
    expect(matrix.endpoints[2].riskWarning).toContain('permitAll()');
    expect(matrix.publicMutatingCount).toBe(1);
    expect(matrix.endpoints[3]).toMatchObject({ access: 'ROLE', accessDetail: 'ROLE(ADMIN)' });
    expect(matrix.endpoints[4].access).toBe('AUTHENTICATED');
  });
});

describe('profileDiffHelper', () => {
  it('flags missing profile keys, differing values, and masks hardcoded secrets while allowing ${ENV}', () => {
    const report = buildProfileConfigDiff([
      { key: 'server.port', rawValue: '8080', profile: 'default', fileName: 'application.yml', uri: 'u', line: 1 },
      { key: 'server.port', rawValue: '9090', profile: 'prod', fileName: 'application-prod.yml', uri: 'u', line: 1 },
      { key: 'spring.datasource.password', rawValue: 'superSecret123!', profile: 'prod', fileName: 'application-prod.yml', uri: 'u', line: 2 },
      { key: 'spring.datasource.password', rawValue: '${DB_PASSWORD}', profile: 'dev', fileName: 'application-dev.yml', uri: 'u', line: 2 },
      { key: 'feature.beta', rawValue: 'true', profile: 'dev', fileName: 'application-dev.yml', uri: 'u', line: 5 },
    ]);

    expect(report.profiles).toEqual(['default', 'dev', 'prod']);
    expect(report.hardcodedSecretCount).toBe(1);
    expect(report.missingCount).toBe(1);
    expect(report.differsCount).toBe(2); // server.port & password

    // Hardcoded secret row is ranked first and masked
    const secretRow = report.rows[0];
    expect(secretRow.key).toBe('spring.datasource.password');
    expect(secretRow.hardcodedSecretProfiles).toEqual(['prod']);
    expect(secretRow.valuesByProfile.prod).toBe('•••••••• (literal!)');
    expect(secretRow.valuesByProfile.dev).toBe('${DB_PASSWORD}');

    const missingRow = report.rows.find((r) => r.key === 'feature.beta')!;
    expect(missingRow.status).toBe('missing-in-profile');
    expect(missingRow.missingProfiles).toEqual(['prod']);
  });
});

describe('endpointExporter', () => {
  const sampleEndpoints = [
    {
      httpMethod: 'GET',
      path: '/api/orders/{id}',
      controllerClass: 'OrderController',
      methodName: 'getOrder',
      params: [
        { name: 'id', kind: 'path' as const, javaType: 'Long' },
        { name: 'expand', kind: 'query' as const, javaType: 'Boolean', defaultValue: 'true' },
        { name: 'X-Tenant', kind: 'header' as const, javaType: 'String', defaultValue: 'acme' },
      ],
    },
    {
      httpMethod: 'POST',
      path: '/api/orders',
      controllerClass: 'OrderController',
      methodName: 'createOrder',
      params: [],
      requestBodyType: 'CreateOrderReq',
      sampleBody: { sku: 'SKU-1', qty: 2 },
    },
  ];

  it('exports valid OpenAPI 3.1.0 YAML with parameters and requestBody examples', () => {
    const yaml = exportEndpointsToOpenApiYaml('OrderService', 'http://localhost:8080', sampleEndpoints);
    expect(yaml).toContain('openapi: 3.1.0');
    expect(yaml).toContain('title: OrderService');
    expect(yaml).toContain('  /api/orders/{id}:');
    expect(yaml).toContain('format: int64');
    expect(yaml).toContain('operationId: OrderController_createOrder');
    expect(yaml).toContain('example: {"sku":"SKU-1","qty":2}');
  });

  it('exports runnable .http collection with @baseUrl, headers, query params, and JSON body', () => {
    const http = exportEndpointsToHttpCollection('OrderService', 'http://localhost:8080', sampleEndpoints);
    expect(http).toContain('@baseUrl = http://localhost:8080');
    expect(http).toContain('GET {{baseUrl}}/api/orders/sample-id?expand=true');
    expect(http).toContain('X-Tenant: acme');
    expect(http).toContain('POST {{baseUrl}}/api/orders');
    expect(http).toContain('Content-Type: application/json');
    expect(http).toContain('"sku": "SKU-1"');
  });
});

describe('springQuickFixHelper', () => {
  it('rewrites @ManyToOne / @OneToOne to FetchType.LAZY', () => {
    expect(rewriteAnnotationToLazyFetch('  @ManyToOne')).toBe('  @ManyToOne(fetch = FetchType.LAZY)');
    expect(rewriteAnnotationToLazyFetch('  @ManyToOne(optional = false)')).toBe(
      '  @ManyToOne(optional = false, fetch = FetchType.LAZY)'
    );
    expect(rewriteAnnotationToLazyFetch('  @OneToOne(fetch = FetchType.EAGER)')).toBe(
      '  @OneToOne(fetch = FetchType.LAZY)'
    );
  });

  it('adds rollbackFor = Exception.class to @Transactional', () => {
    expect(addRollbackForToTransactional('  @Transactional')).toBe(
      '  @Transactional(rollbackFor = Exception.class)'
    );
    expect(addRollbackForToTransactional('  @Transactional(readOnly = false)')).toBe(
      '  @Transactional(readOnly = false, rollbackFor = Exception.class)'
    );
    expect(addRollbackForToTransactional('  @Transactional(rollbackFor = IOException.class)')).toBeUndefined();
  });

  it('wraps prototype bean injection with ObjectProvider<T>', () => {
    expect(wrapInjectionWithObjectProvider('  private final CartContext cart;', 'CartContext')).toBe(
      '  private final ObjectProvider<CartContext> cart;'
    );
    expect(wrapInjectionWithObjectProvider('  private final ObjectProvider<CartContext> cart;', 'CartContext')).toBeUndefined();
  });

  it('disables spring.jpa.open-in-view in YAML and .properties', () => {
    expect(disableOpenInViewOnLine('    open-in-view: true')).toBe('    open-in-view: false');
    expect(disableOpenInViewOnLine('spring.jpa.open-in-view=true')).toBe('spring.jpa.open-in-view=false');
    expect(disableOpenInViewOnLine('    open-in-view: false')).toBeUndefined();
  });

  it('prefixes 5-field cron with leading seconds field', () => {
    expect(fixFiveFieldSpringCron('  @Scheduled(cron = "*/5 * * * *")')).toBe(
      '  @Scheduled(cron = "0 */5 * * * *")'
    );
  });

  it('converts synchronized (lock) block to ReentrantLock try/finally', () => {
    const out = convertSynchronizedBlockToReentrantLock(
      [
        '    synchronized (orderLock) {',
        '      processOrder();',
        '    }',
      ].join('\n')
    );
    expect(out).toBeDefined();
    expect(out!.split('\n')).toEqual([
      '    orderLock.lock();',
      '    try {',
      '      processOrder();',
      '    } finally {',
      '      orderLock.unlock();',
      '    }',
    ]);
  });
});

describe('threadDiff', () => {
  it('isolates stuck BLOCKED, blocking I/O, and CPU-spin threads while ignoring idle pool workers', () => {
    const snapA = {
      capturedAt: '10:00:00',
      threads: [
        { id: 1, name: 'http-nio-1', state: 'BLOCKED', lockName: 'java.lang.Object@1a', lockOwnerName: 'http-nio-2', topFrame: 'com.acme.OrderService.pay(OrderService.java:42)' },
        { id: 2, name: 'http-nio-2', state: 'RUNNABLE', topFrame: 'java.net.SocketInputStream.socketRead0(Native Method)' },
        { id: 3, name: 'worker-idle', state: 'WAITING', topFrame: 'java.util.concurrent.ThreadPoolExecutor.getTask(ThreadPoolExecutor.java:1070)' },
        { id: 4, name: 'cpu-spin', state: 'RUNNABLE', topFrame: 'com.acme.Parser.loop(Parser.java:88)' },
        { id: 5, name: 'was-blocked', state: 'BLOCKED', topFrame: 'com.acme.Cache.get(Cache.java:15)' },
      ],
    };
    const snapB = {
      capturedAt: '10:00:05',
      threads: [
        { id: 1, name: 'http-nio-1', state: 'BLOCKED', lockName: 'java.lang.Object@1a', lockOwnerName: 'http-nio-2', topFrame: 'com.acme.OrderService.pay(OrderService.java:42)' },
        { id: 2, name: 'http-nio-2', state: 'RUNNABLE', topFrame: 'java.net.SocketInputStream.socketRead0(Native Method)' },
        { id: 3, name: 'worker-idle', state: 'WAITING', topFrame: 'java.util.concurrent.ThreadPoolExecutor.getTask(ThreadPoolExecutor.java:1070)' },
        { id: 4, name: 'cpu-spin', state: 'RUNNABLE', topFrame: 'com.acme.Parser.loop(Parser.java:88)' },
        { id: 5, name: 'was-blocked', state: 'RUNNABLE', topFrame: 'com.acme.Cache.get(Cache.java:20)' },
        { id: 6, name: 'new-blocked', state: 'BLOCKED', topFrame: 'com.acme.OrderService.pay(OrderService.java:42)' },
      ],
    };

    const diff = diffThreadDumpSnapshots(snapA, snapB, 5);
    expect(diff.stuckThreads.map((s) => s.name)).toEqual(['http-nio-1', 'cpu-spin', 'http-nio-2']);
    expect(diff.stuckThreads[0].severity).toBe('critical');
    expect(diff.stuckThreads[1].severity).toBe('critical');
    expect(diff.stuckThreads[2].severity).toBe('warning');
    expect(diff.newlyBlocked.map((t) => t.name)).toEqual(['new-blocked']);
    expect(diff.resolvedBlocked.map((t) => t.name)).toEqual(['was-blocked']);
    expect(diff.transitions).toHaveLength(1);
  });
});

describe('startupInspector', () => {
  it('parses /actuator/startup timeline events (ISO & epoch seconds) and ranks slowest beans', () => {
    const report = parseActuatorStartupPayload({
      timeline: {
        events: [
          {
            startupStep: { id: 1, name: 'spring.context.refresh', tags: [] },
            startTime: '2026-01-05T08:00:00.000Z',
            endTime: '2026-01-05T08:00:02.000Z',
          },
          {
            startupStep: {
              id: 2,
              name: 'spring.beans.instantiate',
              tags: [{ key: 'beanName', value: 'entityManagerFactory' }],
            },
            startTime: 1767600000.1,
            endTime: 1767600001.3,
          },
          {
            startupStep: {
              id: 3,
              name: 'spring.beans.instantiate',
              tags: [{ key: 'beanName', value: 'orderService' }],
            },
            startTime: '2026-01-05T08:00:01.400Z',
            endTime: '2026-01-05T08:00:01.500Z',
          },
        ],
      },
    });

    expect(report.online).toBe(true);
    expect(report.totalDurationMs).toBe(2000);
    expect(report.slowestBeans).toHaveLength(2);
    expect(report.slowestBeans[0]).toMatchObject({
      target: 'entityManagerFactory',
      durationMs: 1200,
      pctOfTotal: 60,
      category: 'bean',
    });
    expect(report.slowestBeans[1]).toMatchObject({ target: 'orderService', durationMs: 100 });
  });

  it('returns actionable error when startup payload has no timeline events', () => {
    const empty = parseActuatorStartupPayload({});
    expect(empty.online).toBe(false);
    expect(empty.error).toContain('BufferingApplicationStartup');
  });
});

describe('version-agnostic Java, Spring, Security, and Boot compatibility', () => {
  it('supports Spring Security 4/5/6/7 and WebFlux matchers (antMatchers, pathMatchers, PathPatternRequestMatcher, anyExchange)', () => {
    const webFluxSrc = `
@Configuration
public class ReactiveSecConfig {
  @Bean
  SecurityWebFilterChain chain(ServerHttpSecurity http) {
    return http.authorizeExchange(ex -> ex
      .pathMatchers("/api/health").permitAll()
      .anyExchange().authenticated()
    ).build();
  }
}
`;
    const fluxRules = parseSecurityMatcherRules(webFluxSrc, 'ReactiveSecConfig', 'file:///ReactiveSecConfig.java');
    expect(fluxRules).toHaveLength(2);
    expect(fluxRules[0]).toMatchObject({ patterns: ['/api/health'], access: 'PUBLIC' });
    expect(fluxRules[1]).toMatchObject({ isAnyRequest: true, access: 'AUTHENTICATED' });

    const boot4Sec7Src = `
@Configuration
public class ModernSecConfig {
  @Bean
  SecurityFilterChain chain(HttpSecurity http) throws Exception {
    return http.authorizeHttpRequests(auth -> auth
      .requestMatchers(PathPatternRequestMatcher.withDefaults().matcher(HttpMethod.POST, "/api/v2/**")).hasRole("WRITER")
      .antMatchers("/legacy/**").anonymous()
      .anyRequest().fullyAuthenticated()
    ).build();
  }
}
`;
    const modernRules = parseSecurityMatcherRules(boot4Sec7Src, 'ModernSecConfig', 'file:///ModernSecConfig.java');
    expect(modernRules).toHaveLength(3);
    expect(modernRules[0]).toMatchObject({ httpMethod: 'POST', patterns: ['/api/v2/**'], access: 'ROLE' });
    expect(modernRules[1]).toMatchObject({ patterns: ['/legacy/**'], access: 'PUBLIC' });
    expect(modernRules[2]).toMatchObject({ isAnyRequest: true, access: 'AUTHENTICATED', accessDetail: 'fullyAuthenticated()' });
  });

  it('validates @Query across Java 8 concatenated strings and Kotlin repositories with SpEL', () => {
    const kotlinRepo = `
interface OrderRepo : JpaRepository<Order, Long> {
  @Query("SELECT o FROM Order o WHERE o.status = :status AND o.tenant = ?#{#tenant}")
  fun findByStatus(status: String, pageable: Pageable): Page<Order>
}
`;
    const ktSummaries = analyzeJpaQueries(kotlinRepo);
    expect(ktSummaries).toHaveLength(1);
    expect(ktSummaries[0].findings).toHaveLength(0);

    const java8Repo = `
public interface LegacyRepo extends JpaRepository<Order, Long> {
  @Query("SELECT o FROM Order o " +
         "WHERE o.code = :code AND o.missing = :nope")
  Order findLegacy(@Param("code") String code);
}
`;
    const j8Findings = analyzeJpaQueries(java8Repo).flatMap((s) => s.findings);
    expect(j8Findings.some((f) => f.code === 'jpa-query-unknown-param' && f.message.includes(':nope'))).toBe(true);
  });

  it('accepts extended Spring cron tokens (L, W, #) and SpEL expressions without false errors', () => {
    expect(analyzeSpringCron('0 0 0 L * *').valid).toBe(true);
    expect(analyzeSpringCron('0 0 9 ? * MON#1').valid).toBe(true);
    expect(analyzeSpringCron('0 0 12 15W * ?').valid).toBe(true);
    expect(analyzeSpringCron('#{@myBean.cronExpr}').valid).toBe(true);
  });

  it('supports Kotlin syntax in Quick Fix helpers', () => {
    expect(addRollbackForToTransactional('  @Transactional', true)).toBe(
      '  @Transactional(rollbackFor = [Exception::class])'
    );
    expect(wrapInjectionWithObjectProvider('  private val cart: CartContext', 'CartContext')).toBe(
      '  private val cart: ObjectProvider<CartContext>'
    );
  });

  it('parses multi-document .properties files across Spring Boot 1.x–4.x (spring.profiles & spring.config.activate.on-profile)', () => {
    const parsed = parsePropertiesConfig(
      { fsPath: '/ws/src/main/resources/application.properties' } as never,
      [
        'server.port=8080',
        '#---',
        'spring.config.activate.on-profile=prod',
        'server.port=9090',
        '!---',
        'spring.profiles=dev',
        'server.port=8081',
      ].join('\n')
    );
    const ports = parsed.properties.filter((p) => p.key === 'server.port');
    expect(ports.map((p) => [p.profile, p.rawValue])).toEqual([
      ['default', '8080'],
      ['prod', '9090'],
      ['dev', '8081'],
    ]);
  });

  it('parses JDK 8 GC.heap_info (with capacity field) and 6-column VM.classloader_stats alongside JDK 11–25+', () => {
    const jdk8Heap = parseHeapInfoOutput(
      [
        ' PSYoungGen      total 76288K, used 12456K [0x000000076ab00000, 0x0000000770000000)',
        ' ParOldGen       total 175104K, used 24500K [0x00000006c0000000, 0x00000006cab00000)',
        ' Metaspace       used 34521K, capacity 35412K, committed 35840K, reserved 1081344K',
        '  class space    used 3980K, capacity 4160K, committed 4224K, reserved 1048576K',
      ].join('\n')
    );
    expect(jdk8Heap.map((r) => r.name)).toEqual(['PSYoungGen', 'ParOldGen', 'Metaspace', 'class space']);
    expect(jdk8Heap[2]).toMatchObject({ usedKb: 34521, committedKb: 35840, maxKb: 1081344 });

    const jdk8Cl = parseClassLoaderStatsOutput(
      [
        'ClassLoader         Parent              Classes   ChunkSz   BlockSz  Type',
        '0x00000007c0060828  0x00000007c0000000     1842   8388608   7654321  sun.misc.Launcher$AppClassLoader',
        'Total = 2                                  4210  16777216  15000000',
      ].join('\n')
    );
    expect(jdk8Cl.totalClasses).toBe(4210);
    expect(jdk8Cl.loaders[0]).toMatchObject({
      classes: 1842,
      classLoader: 'sun.misc.Launcher$AppClassLoader',
    });
  });

  it('never falsely flags future Spring Boot versions (e.g. 5.0.0) as EOL when offline', () => {
    const res = evaluateSpringBootVersion('5.0.0', FALLBACK_SPRING_BOOT_GENERATIONS, '2026-12-25');
    expect(res.status).toBe('unknown');
  });

  it('normalizes Resilience4j payloads (hides empty {} / [], supports both object maps and name arrays) and gates probing by classpath', async () => {
    expect(normalizeResilienceMap({})).toBeUndefined();
    expect(normalizeResilienceMap([])).toBeUndefined();
    expect(normalizeResilienceMap(undefined)).toBeUndefined();
    expect(normalizeResilienceMap(['orderRetry', 'paymentRetry'])).toEqual({
      orderRetry: { name: 'orderRetry', registered: true },
      paymentRetry: { name: 'paymentRetry', registered: true },
    });
    expect(normalizeResilienceMap({ backendA: { state: 'CLOSED', failureRate: '0.0%' } })).toEqual({
      backendA: { state: 'CLOSED', failureRate: '0.0%' },
    });

    // Feature flag defaults to auto -> inactive when not detected on classpath
    expect(isFeatureEnabledByConfig(DEFAULT_FEATURE_FLAGS, 'resilience4j', false)).toBe(false);
    expect(isFeatureEnabledByConfig(DEFAULT_FEATURE_FLAGS, 'resilience4j', true)).toBe(true);
    expect(isFeatureEnabledByConfig(DEFAULT_FEATURE_FLAGS, 'security', false)).toBe(false);

    // When includeResilience4j is false, fetchActuatorSnapshot must NOT probe /circuitbreakers even if advertised
    const fetchedUrls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/actuator')) {
        return new Response(
          JSON.stringify({
            _links: {
              health: { href: 'http://127.0.0.1:8080/actuator/health' },
              circuitbreakers: { href: 'http://127.0.0.1:8080/actuator/circuitbreakers' },
              retries: { href: 'http://127.0.0.1:8080/actuator/retries' },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'UP' }), { status: 200 });
      }
      return new Response(JSON.stringify({ circuitBreakers: {}, retries: [] }), { status: 200 });
    }) as typeof fetch;

    try {
      const gatedSnap = await fetchActuatorSnapshot('http://127.0.0.1:8080/actuator', undefined, {
        includeExtended: false,
        includeResilience4j: false,
      });
      expect(gatedSnap.online).toBe(true);
      expect(gatedSnap.circuitBreakers).toBeUndefined();
      expect(fetchedUrls.some((u) => u.includes('circuitbreakers') || u.includes('retries'))).toBe(false);

      // Even when enabled, empty {} / [] payloads normalize to undefined so no blank UI renders
      const emptySnap = await fetchActuatorSnapshot('http://127.0.0.1:8080/actuator', undefined, {
        includeExtended: false,
        includeResilience4j: true,
      });
      expect(emptySnap.circuitBreakers).toBeUndefined();
      expect(emptySnap.retries).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('scopes multi-project workspaces cleanly without sibling prefix collisions or redundant aggregator roots', () => {
    expect(isPathInModule('/ws/order-service/src/Main.java', '/ws/order-service')).toBe(true);
    expect(isPathInModule('/ws/order-service-v2/src/Main.java', '/ws/order-service')).toBe(false);
    expect(isPathInModule('/ws/payment-service/src/Main.java', undefined)).toBe(true);

    const builds = [
      { uri: { fsPath: '/ws/pom.xml' }, name: 'root' },
      { uri: { fsPath: '/ws/order-service/pom.xml' }, name: 'order' },
      { uri: { fsPath: '/ws/payment-service/pom.xml' }, name: 'payment' },
    ];
    expect(selectModuleScopedBuildFiles(builds, '/ws/order-service').map((b) => b.name)).toEqual(['order']);
    expect(selectModuleScopedBuildFiles(builds, '/ws/shared-lib').map((b) => b.name)).toEqual(['root']);

    const mods = buildAvailableProjectModules(
      [
        { moduleDir: '/ws/order-service', moduleName: 'order-service', className: 'OrderApp' },
        { moduleDir: '/ws/payment-service', moduleName: 'payment-service', className: 'PaymentApp' },
      ],
      [
        { dir: '/ws', moduleName: 'parent-aggregator' },
        { dir: '/ws/order-service', moduleName: 'order-service' },
        { dir: '/ws/payment-service', moduleName: 'payment-service' },
      ],
      (dir) => (dir.endsWith('order-service') ? { port: '8081', appName: 'order-svc' } : { port: '8082', appName: 'payment-svc' })
    );
    expect(mods.map((m) => [m.name, m.port])).toEqual([
      ['order-service', '8081'],
      ['payment-service', '8082'],
    ]);

    expect(
      matchJvmToModule({ cwd: '/ws/payment-service', cmd: 'com.acme.PaymentApp' }, mods)?.name
    ).toBe('payment-service');
    expect(
      matchJvmToModule({ cwd: '/ws', cmd: 'com.acme.OrderApp --server.port=8081' }, mods)?.name
    ).toBe('order-service');
  });

  it('parses Windows netstat -ano -p tcp output for port ownership and PID port discovery', () => {
    const netstatOut = [
      'Active Connections',
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:8081           0.0.0.0:0              LISTENING       4512',
      '  TCP    [::]:8082              [::]:0                 LISTENING       9020',
      '  TCP    127.0.0.1:54321        127.0.0.1:8081         ESTABLISHED     4512',
      '  TCP    127.0.0.1:9001         0.0.0.0:0              LISTENING       4512',
    ].join('\r\n');

    expect(parseWindowsNetstatListeningPid(netstatOut, 8081)).toBe('4512');
    expect(parseWindowsNetstatListeningPid(netstatOut, 8082)).toBe('9020');
    expect(parseWindowsNetstatListeningPid(netstatOut, 8080)).toBeUndefined();
    expect(parseWindowsNetstatPortsForPid(netstatOut, '4512')).toEqual([8081, 9001]);
  });

  it('normalizes Spring Boot relaxed binding property keys across kebab, camel, snake, and ENV forms', () => {
    const expected = 'spring.datasource.hikari.maximumpoolsize';
    expect(toCanonicalSpringPropertyKey('spring.datasource.hikari.maximum-pool-size')).toBe(expected);
    expect(toCanonicalSpringPropertyKey('spring.datasource.hikari.maximumPoolSize')).toBe(expected);
    expect(toCanonicalSpringPropertyKey('spring.datasource.hikari.maximum_pool_size')).toBe(expected);
    expect(toCanonicalSpringPropertyKey('SERVER_PORT')).toBe('server.port');
  });

  it('parses Kotlin Spring Security DSL authorize(...) rules accurately', () => {
    const kotlinSec = `
@Configuration
class SecurityConfig {
  @Bean
  fun filterChain(http: HttpSecurity): SecurityFilterChain {
    http {
      authorizeHttpRequests {
        authorize("/api/public/**", permitAll)
        authorize(HttpMethod.POST, "/api/admin/**", hasRole("ADMIN"))
        authorize(anyRequest, authenticated)
      }
    }
    return http.build()
  }
}
`;
    const rules = parseSecurityMatcherRules(kotlinSec, 'SecurityConfig', 'file:///SecurityConfig.kt');
    expect(rules).toHaveLength(3);
    expect(rules[0]).toMatchObject({ patterns: ['/api/public/**'], access: 'PUBLIC' });
    expect(rules[1]).toMatchObject({ httpMethod: 'POST', patterns: ['/api/admin/**'], access: 'ROLE' });
    expect(rules[2]).toMatchObject({ isAnyRequest: true, access: 'AUTHENTICATED' });
  });

  it('generates jakarta/javax-aware auto-import edits without duplicating existing or wildcard imports', () => {
    const boot3Src = [
      'package com.acme;',
      'import jakarta.persistence.Entity;',
      'import jakarta.persistence.ManyToOne;',
      '@Entity class Order {}',
    ].join('\n');
    expect(detectPersistenceNamespace(boot3Src)).toBe('jakarta.persistence');
    expect(buildMissingJavaImportEdit(boot3Src, 'jakarta.persistence.FetchType')).toEqual({
      line: 3,
      text: 'import jakarta.persistence.FetchType;\n',
    });
    expect(buildMissingJavaImportEdit(boot3Src, 'jakarta.persistence.Entity')).toBeUndefined();

    const boot2Src = [
      'package com.acme;',
      'import javax.persistence.*;',
      '@Entity class Order {}',
    ].join('\n');
    expect(detectPersistenceNamespace(boot2Src)).toBe('javax.persistence');
    expect(buildMissingJavaImportEdit(boot2Src, 'javax.persistence.FetchType')).toBeUndefined();
    expect(
      buildMissingJavaImportEdit('package com.acme\nclass Svc', 'org.springframework.beans.factory.ObjectProvider', true)
    ).toEqual({
      line: 1,
      text: '\nimport org.springframework.beans.factory.ObjectProvider\n',
    });
  });

  it('resolves javac and jar via JAVA_HOME alongside jcmd, and renders safe theme-aware SVG icons', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-jdk-tools-'));
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const ext = process.platform === 'win32' ? '.exe' : '';
    fs.writeFileSync(path.join(binDir, `javac${ext}`), '');
    fs.writeFileSync(path.join(binDir, `jar${ext}`), '');
    const origPath = process.env.PATH;
    const origJavaHome = process.env.JAVA_HOME;
    try {
      process.env.PATH = '/nonexistent';
      process.env.JAVA_HOME = tmpDir;
      clearResolvedToolCache();
      expect(resolveJdkTool('javac')).toBe(path.join(binDir, `javac${ext}`));
      expect(resolveJdkTool('jar')).toBe(path.join(binDir, `jar${ext}`));
    } finally {
      process.env.PATH = origPath;
      if (origJavaHome === undefined) delete process.env.JAVA_HOME;
      else process.env.JAVA_HOME = origJavaHome;
      clearResolvedToolCache();
      clearMcpScanCache();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    for (const name of Object.keys(WEBVIEW_ICON_PATHS) as WebviewIconName[]) {
      const svg = renderWebviewIconSvg(name);
      expect(svg).toContain('viewBox="0 0 16 16"');
      expect(svg).toContain('stroke="currentColor"');
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).not.toContain('<script');
    }
  });
});
