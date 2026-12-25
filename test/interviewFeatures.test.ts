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
import {
  buildBeanLifecycleSummaries,
  buildRequestPipelineModel,
  CURATED_INTERVIEW_QUESTIONS,
  generateWorkspaceInterviewQuestions,
  JVM_INTERNALS_LABS,
  SPRING_BEAN_LIFECYCLE_STAGES,
  WorkspaceInterviewSnapshot,
} from '../src/workbench/interviewPrepCatalog';
import { parseWebviewMessage } from '../src/workbench/workbenchProtocol';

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

describe('interviewPrepCatalog & protocol', () => {
  it('generates workspace-grounded interview questions, bean lifecycles, request pipeline, and validates protocol', () => {
    expect(CURATED_INTERVIEW_QUESTIONS.length).toBeGreaterThanOrEqual(25);
    expect(new Set(CURATED_INTERVIEW_QUESTIONS.map((q) => q.id)).size).toBe(CURATED_INTERVIEW_QUESTIONS.length);
    expect(JVM_INTERNALS_LABS.length).toBeGreaterThanOrEqual(6);
    expect(SPRING_BEAN_LIFECYCLE_STAGES).toHaveLength(10);

    const snap: WorkspaceInterviewSnapshot = {
      beans: [
        {
          typeName: 'OrderService',
          beanName: 'orderService',
          stereotype: 'Service',
          uri: 'file:///OrderService.java',
          line: 12,
          hasTransactional: true,
          hasSelfInvocation: true,
          hasSynchronized: true,
        },
        {
          typeName: 'AppConfig',
          beanName: 'appConfig',
          stereotype: 'Configuration',
          uri: 'file:///AppConfig.java',
          line: 5,
          isConfiguration: true,
        },
      ],
      cycles: [['OrderService', 'PaymentService', 'OrderService']],
      entities: [{ name: 'Order', uri: 'file:///Order.java', line: 8, relationsCount: 2 }],
      filters: [{ name: 'JwtAuthFilter', kind: 'filter', uri: 'file:///JwtAuthFilter.java', line: 6 }],
      interceptors: [{ name: 'TenantInterceptor', uri: 'file:///TenantInterceptor.java', line: 4 }],
      advices: [{ name: 'GlobalErrorAdvice', uri: 'file:///GlobalErrorAdvice.java', line: 3 }],
      controllers: [{ name: 'OrderController', endpointsCount: 4, uri: 'file:///OrderController.java', line: 9 }],
      locks: [
        {
          enclosingClass: 'OrderService',
          target: 'synchronized(this)',
          hasBlockingNearby: true,
          uri: 'file:///OrderService.java',
          line: 40,
        },
      ],
      txWarnings: [],
      virtualThreadsEnabled: true,
      isWebFlux: false,
    };

    const wsQuestions = generateWorkspaceInterviewQuestions(snap);
    expect(wsQuestions.length).toBeGreaterThanOrEqual(6);
    expect(wsQuestions.some((q) => q.title.includes('OrderService'))).toBe(true);
    expect(wsQuestions.some((q) => q.title.includes('Cycle'))).toBe(true);
    expect(wsQuestions.some((q) => q.title.includes('JwtAuthFilter'))).toBe(true);

    const lifecycles = buildBeanLifecycleSummaries(snap);
    expect(lifecycles[0].proxyStrategy).toContain('CGLIB');
    expect(lifecycles[0].hasCircularDep).toBe(true);

    const pipeline = buildRequestPipelineModel(snap);
    expect(pipeline).toHaveLength(7);
    expect(pipeline[0].workspaceComponents[0].name).toBe('JwtAuthFilter');
    expect(pipeline[5].workspaceComponents[0].name).toBe('GlobalErrorAdvice');

    expect(parseWebviewMessage({ type: 'sectionChanged', section: 'interview', sub: 'bank' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'toggleInterviewMastered', questionId: 'qa:jvm-g1-vs-zgc' })).toBeDefined();
    expect(parseWebviewMessage({ type: 'toggleInterviewMastered' })).toBeUndefined();
    expect(parseWebviewMessage({ type: 'resetInterviewProgress' })).toBeDefined();
  });
});
