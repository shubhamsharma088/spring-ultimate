import { describe, expect, it } from 'vitest';
import {
  ALL_EXTRA_TRAP_TOPICS,
  ALL_INTERVIEW_API_TOPICS,
  matchInterviewApiOrTrapAtPosition,
} from '../src/navigation/javaInterviewApiCatalog';
import {
  detectDeclaredBeanScopes,
  explainConfigurationAnnotation,
  explainScopeAnnotation,
  explainTransactionalAnnotation,
  explainWebPipelineSymbol,
  findBeanScopeMismatches,
  findEqualsHashCodeImbalances,
  findJpaEagerRelationTraps,
  findLiteConfigInterBeanCalls,
} from '../src/navigation/springInternalsHelper';
import { parseWebviewMessage } from '../src/workbench/workbenchProtocol';
import { buildWorkbenchHtml } from '../src/workbench/workbenchHtml';

describe('javaInterviewApiCatalog', () => {
  it('matches JDK concurrency, collections, virtual threads, and JPA APIs with unique IDs', () => {
    const all = [...ALL_INTERVIEW_API_TOPICS, ...ALL_EXTRA_TRAP_TOPICS];
    expect(new Set(all.map((t) => t.id)).size).toBe(all.length);

    const chm = 'private final ConcurrentHashMap<String, Order> cache = new ConcurrentHashMap<>();';
    expect(matchInterviewApiOrTrapAtPosition(chm, chm.indexOf('ConcurrentHashMap') + 3, 'java')?.topic.id).toBe(
      'javaApi:ConcurrentHashMap'
    );

    const lock = 'private final ReentrantLock lock = new ReentrantLock();';
    expect(matchInterviewApiOrTrapAtPosition(lock, lock.indexOf('ReentrantLock') + 2, 'java')?.topic.id).toBe(
      'javaApi:ReentrantLock'
    );

    const tl = 'private static final ThreadLocal<String> TENANT = new ThreadLocal<>();';
    expect(matchInterviewApiOrTrapAtPosition(tl, tl.indexOf('ThreadLocal') + 2, 'java')?.topic.id).toBe(
      'javaApi:ThreadLocal'
    );

    const jpa = '@ManyToOne private Customer customer;';
    expect(matchInterviewApiOrTrapAtPosition(jpa, jpa.indexOf('ManyToOne') + 2, 'java')?.topic.id).toBe(
      'jpaHibernate:ManyToOne'
    );

    const osivYaml = '    open-in-view: true';
    expect(matchInterviewApiOrTrapAtPosition(osivYaml, osivYaml.indexOf('open-in-view') + 3, 'yaml')?.topic.id).toBe(
      'jpaHibernate:openInView'
    );
  });

  it('detects inline Java interview traps (== on String/Integer, parallelStream, supplyAsync, Stream.toList)', () => {
    const eqLine = 'if (status == "PAID") return true;';
    expect(matchInterviewApiOrTrapAtPosition(eqLine, eqLine.indexOf('=='), 'java')?.topic.id).toBe(
      'javaApi:equalityTrap'
    );

    const psLine = 'orders.parallelStream().map(this::callHttp).toList();';
    expect(matchInterviewApiOrTrapAtPosition(psLine, psLine.indexOf('parallelStream') + 2, 'java')?.topic.id).toBe(
      'javaApi:parallelStream'
    );
    expect(matchInterviewApiOrTrapAtPosition(psLine, psLine.indexOf('toList') + 2, 'java')?.topic.id).toBe(
      'javaApi:streamToList'
    );

    const cfLine = 'CompletableFuture.supplyAsync(() -> fetchOrder());';
    expect(matchInterviewApiOrTrapAtPosition(cfLine, cfLine.indexOf('supplyAsync') + 2, 'java')?.topic.id).toBe(
      'javaApi:completableFutureAsync'
    );

    // Must ignore inside comments & strings
    expect(matchInterviewApiOrTrapAtPosition('// ConcurrentHashMap ReentrantLock', 6, 'java')).toBeUndefined();
    expect(matchInterviewApiOrTrapAtPosition('String s = "ConcurrentHashMap";', 16, 'java')).toBeUndefined();
  });
});

describe('springInternalsHelper', () => {
  it('explains @Transactional propagation, HikariCP REQUIRES_NEW deadlock, and isolation matrix', () => {
    const info = explainTransactionalAnnotation(
      '@Transactional(propagation = Propagation.REQUIRES_NEW, isolation = Isolation.REPEATABLE_READ, readOnly = true)'
    );
    expect(info.markdown).toContain('REQUIRES_NEW');
    expect(info.markdown).toContain('HikariCP');
    expect(info.markdown).toContain('**`REPEATABLE_READ` ◀**');
    expect(info.markdown).toContain('readOnly = true');
  });

  it('explains @Configuration Full vs Lite mode, @Scope prototype trap, and Web Pipeline order', () => {
    expect(explainConfigurationAnnotation('@Configuration').markdown).toContain('Full Mode');
    expect(explainConfigurationAnnotation('@Configuration(proxyBeanMethods = false)').markdown).toContain(
      'Lite Mode'
    );
    expect(explainScopeAnnotation('Scope', '@Scope("prototype")').markdown).toContain('ObjectProvider');
    expect(explainWebPipelineSymbol('OncePerRequestFilter')?.markdown).toContain('NOT caught');
    expect(explainWebPipelineSymbol('HandlerInterceptor')?.markdown).toContain('preHandle');
    expect(explainWebPipelineSymbol('Aspect')?.markdown).toContain('CGLIB');
  });

  it('detects equals/hashCode imbalance, JPA default-EAGER traps, Lite @Configuration inter-bean calls, and scope mismatches', () => {
    const badEq = `
      public class OrderKey {
        private String id;
        public boolean equals(Object o) { return true; }
      }
    `;
    expect(findEqualsHashCodeImbalances(badEq).map((w) => w.code)).toContain('java-equals-hashcode-contract');

    const goodEq = `
      public class OrderKey {
        public boolean equals(Object o) { return true; }
        public int hashCode() { return 1; }
      }
    `;
    expect(findEqualsHashCodeImbalances(goodEq)).toHaveLength(0);

    const entitySrc = `
      @Entity
      public class Order {
        @ManyToOne
        private Customer customer;
        @OneToMany(fetch = FetchType.EAGER)
        private List<LineItem> items;
      }
    `;
    expect(findJpaEagerRelationTraps(entitySrc)).toHaveLength(2);

    const liteCfg = `
      @Configuration(proxyBeanMethods = false)
      public class AppConfig {
        @Bean
        public Helper helper() { return new Helper(); }
        @Bean
        public Service svc() { return new Service(helper()); }
      }
    `;
    expect(findLiteConfigInterBeanCalls(liteCfg).map((w) => w.code)).toContain('spring-config-lite-interbean');

    const protoSrc = `
      @Component
      @Scope("prototype")
      public class RequestTracker {}
    `;
    const scopes = detectDeclaredBeanScopes(protoSrc);
    const mismatches = findBeanScopeMismatches(scopes, [
      { enclosingClass: 'OrderService', targetType: 'RequestTracker', fieldOrParamName: 'tracker', line: 10 },
      { enclosingClass: 'SafeService', targetType: 'ObjectProvider<RequestTracker>', fieldOrParamName: 'tracker', line: 15 },
    ]);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].code).toBe('spring-bean-scope-mismatch');
  });
});

describe('workbench interview protocol & optional HTML rendering', () => {
  it('validates interview section and mastery messages safely', () => {
    expect(parseWebviewMessage({ type: 'sectionChanged', section: 'interview', sub: 'bank' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'toggleInterviewMastered', questionId: 'qa:jvm-g1-vs-zgc' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'toggleInterviewMastered' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'resetInterviewProgress' })).toBeDefined();
  });

  it('omits Interview Lab tab and panel when local module is absent and includes them when present', () => {
    const dummyHttp = {
      mode: 'single' as const,
      method: 'GET' as const,
      url: 'http://localhost:8080/health',
      headers: [],
      body: '',
      endpointLabel: 'Health',
      history: [],
      envStore: { active: 'local', envs: { local: {} } },
    };
    const dummyAssets = { cspSource: 'https://test', styleUri: 'style.css', scriptUri: 'script.js' };

    const withoutLocal = buildWorkbenchHtml(dummyHttp, { section: 'interview', sub: 'workspace' }, dummyAssets, false);
    expect(withoutLocal).not.toContain('id="tab-interview"');
    expect(withoutLocal).not.toContain('id="ws-interview"');
    expect(withoutLocal).toContain('"section":"arch"');

    const withLocal = buildWorkbenchHtml(dummyHttp, { section: 'interview', sub: 'workspace' }, dummyAssets, true);
    expect(withLocal).toContain('id="tab-interview"');
    expect(withLocal).toContain('id="ws-interview"');
    expect(withLocal).toContain('"section":"interview"');
  });
});
