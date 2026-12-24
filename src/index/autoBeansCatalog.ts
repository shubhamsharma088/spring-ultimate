export type BeanOrigin = 'user' | 'auto';
export type BeanFilterMode = 'all' | 'user' | 'auto';

export interface AutoCreatedBeanDef {
  beanName: string;
  typeName: string;
  fqn: string;
  origin: 'auto';
  source: 'actuator-live' | 'inferred';
  autoConfigClass: string;
  starterHint: string;
  scope: string;
  description: string;
  category: 'core' | 'web' | 'data' | 'security' | 'observability' | 'messaging' | 'resilience' | 'ai' | 'other';
  /** Simple type names / interfaces that workspace code may inject to receive this bean */
  matchTypes: string[];
  configUri?: string;
  configLine?: number;
}

interface BuiltinAutoBeanTemplate {
  beanName: string;
  typeName: string;
  fqn: string;
  autoConfigClass: string;
  starterHint: string;
  description: string;
  category: AutoCreatedBeanDef['category'];
  matchTypes: string[];
  /** Empty means always present in any Spring Boot app; otherwise matches dependency artifactId/groupId substrings */
  depTriggers: string[];
}

const BUILTIN_AUTO_BEANS: BuiltinAutoBeanTemplate[] = [
  // Core Spring Boot infrastructure (always auto-created)
  {
    beanName: 'applicationContext',
    typeName: 'ApplicationContext',
    fqn: 'org.springframework.context.ApplicationContext',
    autoConfigClass: 'SpringApplication',
    starterHint: 'spring-boot',
    description: 'Central Spring IoC container managing bean lifecycle and lookup.',
    category: 'core',
    matchTypes: ['ApplicationContext', 'ConfigurableApplicationContext', 'BeanFactory'],
    depTriggers: [],
  },
  {
    beanName: 'environment',
    typeName: 'Environment',
    fqn: 'org.springframework.core.env.Environment',
    autoConfigClass: 'SpringApplication',
    starterHint: 'spring-boot',
    description: 'Active Spring profiles and merged property sources (YAML, env vars, CLI args).',
    category: 'core',
    matchTypes: ['Environment', 'ConfigurableEnvironment'],
    depTriggers: [],
  },
  {
    beanName: 'applicationEventPublisher',
    typeName: 'ApplicationEventPublisher',
    fqn: 'org.springframework.context.ApplicationEventPublisher',
    autoConfigClass: 'AbstractApplicationContext',
    starterHint: 'spring-boot',
    description: 'Publishes in-process Spring application events to @EventListener / @TransactionalEventListener beans.',
    category: 'core',
    matchTypes: ['ApplicationEventPublisher'],
    depTriggers: [],
  },
  {
    beanName: 'applicationTaskExecutor',
    typeName: 'AsyncTaskExecutor',
    fqn: 'org.springframework.core.task.AsyncTaskExecutor',
    autoConfigClass: 'TaskExecutionAutoConfiguration',
    starterHint: 'spring-boot-autoconfigure',
    description: 'Default Spring @Async executor (auto-switches to virtual threads when spring.threads.virtual.enabled=true).',
    category: 'core',
    matchTypes: ['TaskExecutor', 'AsyncTaskExecutor', 'ThreadPoolTaskExecutor', 'SimpleAsyncTaskExecutor'],
    depTriggers: [],
  },
  {
    beanName: 'taskScheduler',
    typeName: 'TaskScheduler',
    fqn: 'org.springframework.scheduling.TaskScheduler',
    autoConfigClass: 'TaskSchedulingAutoConfiguration',
    starterHint: 'spring-boot-autoconfigure',
    description: 'Default scheduler executing @Scheduled cron, fixedRate, and fixedDelay jobs.',
    category: 'core',
    matchTypes: ['TaskScheduler', 'ThreadPoolTaskScheduler'],
    depTriggers: [],
  },
  {
    beanName: 'jacksonObjectMapper',
    typeName: 'ObjectMapper',
    fqn: 'com.fasterxml.jackson.databind.ObjectMapper',
    autoConfigClass: 'JacksonAutoConfiguration',
    starterHint: 'spring-boot-starter-json',
    description: 'Auto-configured Jackson JSON serializer/deserializer shared across HTTP and messaging.',
    category: 'web',
    matchTypes: ['ObjectMapper'],
    depTriggers: ['spring-boot-starter-web', 'spring-boot-starter-webflux', 'spring-boot-starter-json', 'jackson'],
  },
  // Web MVC
  {
    beanName: 'dispatcherServlet',
    typeName: 'DispatcherServlet',
    fqn: 'org.springframework.web.servlet.DispatcherServlet',
    autoConfigClass: 'DispatcherServletAutoConfiguration',
    starterHint: 'spring-boot-starter-web',
    description: 'Spring MVC front controller dispatching incoming Servlet HTTP requests to @RestController handlers.',
    category: 'web',
    matchTypes: ['DispatcherServlet'],
    depTriggers: ['spring-boot-starter-web'],
  },
  {
    beanName: 'tomcatServletWebServerFactory',
    typeName: 'TomcatServletWebServerFactory',
    fqn: 'org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory',
    autoConfigClass: 'ServletWebServerFactoryAutoConfiguration',
    starterHint: 'spring-boot-starter-web',
    description: 'Embedded Apache Tomcat HTTP server factory configured from server.* properties.',
    category: 'web',
    matchTypes: ['TomcatServletWebServerFactory', 'ServletWebServerFactory'],
    depTriggers: ['spring-boot-starter-web'],
  },
  {
    beanName: 'restClientBuilder',
    typeName: 'RestClient.Builder',
    fqn: 'org.springframework.web.client.RestClient$Builder',
    autoConfigClass: 'RestClientAutoConfiguration',
    starterHint: 'spring-boot-starter-web',
    description: 'Pre-configured Spring 6 fluent RestClient.Builder with Jackson converters & Micrometer observation.',
    category: 'web',
    matchTypes: ['RestClient.Builder', 'RestClient', 'RestTemplateBuilder'],
    depTriggers: ['spring-boot-starter-web'],
  },
  {
    beanName: 'basicErrorController',
    typeName: 'BasicErrorController',
    fqn: 'org.springframework.boot.autoconfigure.web.servlet.error.BasicErrorController',
    autoConfigClass: 'ErrorMvcAutoConfiguration',
    starterHint: 'spring-boot-starter-web',
    description: 'Default /error handler returning structured JSON error attributes for unhandled exceptions.',
    category: 'web',
    matchTypes: ['ErrorController', 'BasicErrorController'],
    depTriggers: ['spring-boot-starter-web'],
  },
  // WebFlux
  {
    beanName: 'webHandler',
    typeName: 'DispatcherHandler',
    fqn: 'org.springframework.web.reactive.DispatcherHandler',
    autoConfigClass: 'WebFluxAutoConfiguration',
    starterHint: 'spring-boot-starter-webflux',
    description: 'Reactive WebFlux front controller routing non-blocking Mono/Flux requests on Netty EventLoops.',
    category: 'web',
    matchTypes: ['DispatcherHandler', 'WebHandler'],
    depTriggers: ['spring-boot-starter-webflux'],
  },
  {
    beanName: 'webClientBuilder',
    typeName: 'WebClient.Builder',
    fqn: 'org.springframework.web.reactive.function.client.WebClient$Builder',
    autoConfigClass: 'WebClientAutoConfiguration',
    starterHint: 'spring-boot-starter-webflux',
    description: 'Auto-configured reactive non-blocking WebClient.Builder with codecs and observability.',
    category: 'web',
    matchTypes: ['WebClient.Builder', 'WebClient'],
    depTriggers: ['spring-boot-starter-webflux'],
  },
  // Actuator & Micrometer
  {
    beanName: 'meterRegistry',
    typeName: 'MeterRegistry',
    fqn: 'io.micrometer.core.instrument.MeterRegistry',
    autoConfigClass: 'MetricsAutoConfiguration',
    starterHint: 'spring-boot-starter-actuator',
    description: 'Micrometer metrics registry collecting JVM, HTTP, HikariCP, and custom counters/timers.',
    category: 'observability',
    matchTypes: ['MeterRegistry', 'PrometheusMeterRegistry', 'SimpleMeterRegistry'],
    depTriggers: ['spring-boot-starter-actuator', 'micrometer'],
  },
  {
    beanName: 'observationRegistry',
    typeName: 'ObservationRegistry',
    fqn: 'io.micrometer.observation.ObservationRegistry',
    autoConfigClass: 'ObservationAutoConfiguration',
    starterHint: 'spring-boot-starter-actuator',
    description: 'Unified Micrometer Observation API powering metrics and distributed tracing spans.',
    category: 'observability',
    matchTypes: ['ObservationRegistry'],
    depTriggers: ['spring-boot-starter-actuator', 'micrometer'],
  },
  {
    beanName: 'healthEndpoint',
    typeName: 'HealthEndpoint',
    fqn: 'org.springframework.boot.actuate.health.HealthEndpoint',
    autoConfigClass: 'HealthEndpointAutoConfiguration',
    starterHint: 'spring-boot-starter-actuator',
    description: 'Aggregates all HealthIndicator beans behind /actuator/health (liveness & readiness probes).',
    category: 'observability',
    matchTypes: ['HealthEndpoint'],
    depTriggers: ['spring-boot-starter-actuator'],
  },
  // Data / JPA / JDBC / Redis / Mongo
  {
    beanName: 'dataSource',
    typeName: 'DataSource',
    fqn: 'com.zaxxer.hikari.HikariDataSource',
    autoConfigClass: 'DataSourceAutoConfiguration',
    starterHint: 'spring-boot-starter-jdbc / data-jpa',
    description: 'HikariCP pooled JDBC DataSource configured via spring.datasource.* properties.',
    category: 'data',
    matchTypes: ['DataSource', 'HikariDataSource'],
    depTriggers: ['spring-boot-starter-data-jpa', 'spring-boot-starter-jdbc', 'hikaricp', 'postgresql', 'mysql', 'h2'],
  },
  {
    beanName: 'jdbcTemplate',
    typeName: 'JdbcTemplate',
    fqn: 'org.springframework.jdbc.core.JdbcTemplate',
    autoConfigClass: 'JdbcTemplateAutoConfiguration',
    starterHint: 'spring-boot-starter-jdbc',
    description: 'Auto-configured synchronous JDBC helper executing SQL queries and mapping ResultSets.',
    category: 'data',
    matchTypes: ['JdbcTemplate', 'NamedParameterJdbcTemplate', 'JdbcClient'],
    depTriggers: ['spring-boot-starter-data-jpa', 'spring-boot-starter-jdbc'],
  },
  {
    beanName: 'entityManagerFactory',
    typeName: 'EntityManagerFactory',
    fqn: 'jakarta.persistence.EntityManagerFactory',
    autoConfigClass: 'HibernateJpaAutoConfiguration',
    starterHint: 'spring-boot-starter-data-jpa',
    description: 'Hibernate JPA EntityManagerFactory managing @Entity persistence context and SQL dialect.',
    category: 'data',
    matchTypes: ['EntityManagerFactory', 'EntityManager'],
    depTriggers: ['spring-boot-starter-data-jpa'],
  },
  {
    beanName: 'transactionManager',
    typeName: 'PlatformTransactionManager',
    fqn: 'org.springframework.transaction.PlatformTransactionManager',
    autoConfigClass: 'TransactionAutoConfiguration',
    starterHint: 'spring-boot-starter-data-jpa / jdbc',
    description: 'Transaction manager backing @Transactional boundaries and TransactionTemplate.',
    category: 'data',
    matchTypes: ['PlatformTransactionManager', 'TransactionTemplate', 'JpaTransactionManager'],
    depTriggers: ['spring-boot-starter-data-jpa', 'spring-boot-starter-jdbc'],
  },
  {
    beanName: 'redisTemplate',
    typeName: 'RedisTemplate',
    fqn: 'org.springframework.data.redis.core.RedisTemplate',
    autoConfigClass: 'RedisAutoConfiguration',
    starterHint: 'spring-boot-starter-data-redis',
    description: 'Auto-configured Lettuce/Jedis RedisTemplate & StringRedisTemplate.',
    category: 'data',
    matchTypes: ['RedisTemplate', 'StringRedisTemplate', 'ReactiveRedisTemplate', 'RedisConnectionFactory'],
    depTriggers: ['spring-boot-starter-data-redis'],
  },
  {
    beanName: 'mongoTemplate',
    typeName: 'MongoTemplate',
    fqn: 'org.springframework.data.mongodb.core.MongoTemplate',
    autoConfigClass: 'MongoDataAutoConfiguration',
    starterHint: 'spring-boot-starter-data-mongodb',
    description: 'Auto-configured MongoDB template and driver client.',
    category: 'data',
    matchTypes: ['MongoTemplate', 'ReactiveMongoTemplate', 'MongoClient'],
    depTriggers: ['spring-boot-starter-data-mongodb'],
  },
  {
    beanName: 'cacheManager',
    typeName: 'CacheManager',
    fqn: 'org.springframework.cache.CacheManager',
    autoConfigClass: 'CacheAutoConfiguration',
    starterHint: 'spring-boot-starter-cache',
    description: 'Spring Cache abstraction manager backing @Cacheable / @CacheEvict / @CachePut.',
    category: 'data',
    matchTypes: ['CacheManager'],
    depTriggers: ['spring-boot-starter-cache', 'caffeine'],
  },
  // Security
  {
    beanName: 'springSecurityFilterChain',
    typeName: 'SecurityFilterChain',
    fqn: 'org.springframework.security.web.SecurityFilterChain',
    autoConfigClass: 'SecurityAutoConfiguration',
    starterHint: 'spring-boot-starter-security',
    description: 'Spring Security filter chain enforcing authentication, CSRF, and authorization policies.',
    category: 'security',
    matchTypes: ['SecurityFilterChain', 'AuthenticationManager', 'PasswordEncoder'],
    depTriggers: ['spring-boot-starter-security'],
  },
  // Validation
  {
    beanName: 'defaultValidator',
    typeName: 'Validator',
    fqn: 'jakarta.validation.Validator',
    autoConfigClass: 'ValidationAutoConfiguration',
    starterHint: 'spring-boot-starter-validation',
    description: 'Hibernate Bean Validation engine evaluating @Valid, @NotNull, @Size, and custom constraints.',
    category: 'web',
    matchTypes: ['Validator', 'SmartValidator'],
    depTriggers: ['spring-boot-starter-validation'],
  },
  // Messaging
  {
    beanName: 'kafkaTemplate',
    typeName: 'KafkaTemplate',
    fqn: 'org.springframework.kafka.core.KafkaTemplate',
    autoConfigClass: 'KafkaAutoConfiguration',
    starterHint: 'spring-kafka',
    description: 'Auto-configured Apache Kafka producer template.',
    category: 'messaging',
    matchTypes: ['KafkaTemplate', 'ProducerFactory', 'ConsumerFactory'],
    depTriggers: ['spring-kafka'],
  },
  {
    beanName: 'rabbitTemplate',
    typeName: 'RabbitTemplate',
    fqn: 'org.springframework.amqp.rabbit.core.RabbitTemplate',
    autoConfigClass: 'RabbitAutoConfiguration',
    starterHint: 'spring-boot-starter-amqp',
    description: 'Auto-configured AMQP/RabbitMQ producer and message converter template.',
    category: 'messaging',
    matchTypes: ['RabbitTemplate', 'AmqpTemplate'],
    depTriggers: ['spring-boot-starter-amqp', 'spring-rabbit'],
  },
  // Resilience4j
  {
    beanName: 'circuitBreakerRegistry',
    typeName: 'CircuitBreakerRegistry',
    fqn: 'io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry',
    autoConfigClass: 'CircuitBreakerAutoConfiguration',
    starterHint: 'resilience4j-spring-boot',
    description: 'Manages Resilience4j CircuitBreaker instances configured under resilience4j.circuitbreaker.*.',
    category: 'resilience',
    matchTypes: ['CircuitBreakerRegistry'],
    depTriggers: ['resilience4j'],
  },
  {
    beanName: 'retryRegistry',
    typeName: 'RetryRegistry',
    fqn: 'io.github.resilience4j.retry.RetryRegistry',
    autoConfigClass: 'RetryAutoConfiguration',
    starterHint: 'resilience4j-spring-boot',
    description: 'Manages Resilience4j Retry policies configured under resilience4j.retry.*.',
    category: 'resilience',
    matchTypes: ['RetryRegistry'],
    depTriggers: ['resilience4j'],
  },
  {
    beanName: 'rateLimiterRegistry',
    typeName: 'RateLimiterRegistry',
    fqn: 'io.github.resilience4j.ratelimiter.RateLimiterRegistry',
    autoConfigClass: 'RateLimiterAutoConfiguration',
    starterHint: 'resilience4j-spring-boot',
    description: 'Manages Resilience4j RateLimiter instances configured under resilience4j.ratelimiter.*.',
    category: 'resilience',
    matchTypes: ['RateLimiterRegistry'],
    depTriggers: ['resilience4j'],
  },
  {
    beanName: 'bulkheadRegistry',
    typeName: 'BulkheadRegistry',
    fqn: 'io.github.resilience4j.bulkhead.BulkheadRegistry',
    autoConfigClass: 'BulkheadAutoConfiguration',
    starterHint: 'resilience4j-spring-boot',
    description: 'Manages Resilience4j Semaphore & ThreadPool Bulkhead registries.',
    category: 'resilience',
    matchTypes: ['BulkheadRegistry', 'ThreadPoolBulkheadRegistry'],
    depTriggers: ['resilience4j'],
  },
  // Spring AI
  {
    beanName: 'chatClientBuilder',
    typeName: 'ChatClient.Builder',
    fqn: 'org.springframework.ai.chat.client.ChatClient$Builder',
    autoConfigClass: 'ChatClientAutoConfiguration',
    starterHint: 'spring-ai',
    description: 'Auto-configured Spring AI ChatClient.Builder backed by the active LLM starter.',
    category: 'ai',
    matchTypes: ['ChatClient.Builder', 'ChatClient', 'ChatModel'],
    depTriggers: ['spring-ai'],
  },
];

export function inferAutoCreatedBeans(
  depCoords: Array<{ coord: string; uri?: string; line?: number }>,
  userBeanTypeNames: Set<string>
): AutoCreatedBeanDef[] {
  const lowered = depCoords.map((d) => ({ ...d, lower: d.coord.toLowerCase() }));
  const out: AutoCreatedBeanDef[] = [];

  for (const tpl of BUILTIN_AUTO_BEANS) {
    let matchedDep: { coord: string; uri?: string; line?: number } | undefined;
    if (tpl.depTriggers.length > 0) {
      matchedDep = lowered.find((d) => tpl.depTriggers.some((t) => d.lower.includes(t)));
      if (!matchedDep) continue;
    }
    // Skip if user explicitly declared a custom @Bean of the exact same type & name
    if (userBeanTypeNames.has(tpl.typeName) && tpl.category !== 'core') {
      continue;
    }
    out.push({
      beanName: tpl.beanName,
      typeName: tpl.typeName,
      fqn: tpl.fqn,
      origin: 'auto',
      source: 'inferred',
      autoConfigClass: tpl.autoConfigClass,
      starterHint: matchedDep ? matchedDep.coord : tpl.starterHint,
      scope: 'singleton',
      description: tpl.description,
      category: tpl.category,
      matchTypes: tpl.matchTypes,
      configUri: matchedDep?.uri,
      configLine: matchedDep?.line,
    });
  }
  return out;
}

export function classifyLiveBeanCategory(fqn: string): AutoCreatedBeanDef['category'] {
  const lower = fqn.toLowerCase();
  if (/web|servlet|mvc|tomcat|netty|jackson|http|cors|filter/.test(lower)) return 'web';
  if (/data|jpa|jdbc|hibernate|hikari|sql|redis|mongo|cache|transaction/.test(lower)) return 'data';
  if (/security|oauth|jwt|auth/.test(lower)) return 'security';
  if (/actuate|micrometer|metrics|health|observation|trace|prometheus/.test(lower)) return 'observability';
  if (/kafka|rabbit|amqp|jms|sqs|stream|messaging/.test(lower)) return 'messaging';
  if (/resilience4j/.test(lower)) return 'resilience';
  if (/springframework\.ai/.test(lower)) return 'ai';
  return 'core';
}
