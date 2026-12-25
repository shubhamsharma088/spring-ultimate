export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

export const MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'spring_list_endpoints',
    description:
      'List all Spring MVC REST endpoints discovered in the workspace with HTTP method, full path, parameters, @RequestBody types, and file locations.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional case-insensitive substring filter on path, method, or controller name.',
        },
      },
    },
  },
  {
    name: 'spring_list_beans',
    description:
      'List Spring beans — user-created (@RestController, @Service, @Repository, @Component, @Configuration, @Bean) and/or Spring Boot auto-created beans — with injection dependencies.',
    inputSchema: {
      type: 'object',
      properties: {
        origin: {
          type: 'string',
          description:
            'Optional origin filter: "all" (default), "user" (user-created only), or "auto" (auto-created Spring Boot beans only).',
        },
        stereotype: {
          type: 'string',
          description: 'Optional stereotype filter for user beans (e.g. Service, RestController, Bean).',
        },
      },
    },
  },
  {
    name: 'spring_resolve_property',
    description:
      'Resolve a Spring property key or prefix across application*.yml / .properties files with placeholder expansion, active profile override, and Java usage locations.',
    inputSchema: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description:
            'Exact property key or prefix (e.g. server.port, spring.datasource.url, management.endpoints).',
        },
        profile: {
          type: 'string',
          description: 'Optional Spring profile name (defaults to default).',
        },
      },
      required: ['key'],
    },
  },
  {
    name: 'spring_actuator_snapshot',
    description:
      'Fetch live Spring Boot Actuator state: Health, Resilience4j (circuitbreakers, retries, ratelimiters, bulkheads), Metrics list, active profiles, and configured Loggers.',
    inputSchema: {
      type: 'object',
      properties: {
        actuatorBaseUrl: {
          type: 'string',
          description: 'Optional override for Actuator base URL (auto-detected from application.yml by default).',
        },
      },
    },
  },
  {
    name: 'spring_set_log_level',
    description:
      'Dynamically update a Spring Boot logger level at runtime via Actuator POST /actuator/loggers/{logger} without restarting the app.',
    inputSchema: {
      type: 'object',
      properties: {
        logger: { type: 'string', description: 'Logger name (e.g. ROOT, com.example.service).' },
        level: {
          type: 'string',
          description: 'Log level: TRACE, DEBUG, INFO, WARN, ERROR, OFF, or RESET.',
        },
        actuatorBaseUrl: {
          type: 'string',
          description: 'Optional override for Actuator base URL.',
        },
      },
      required: ['logger', 'level'],
    },
  },
  {
    name: 'spring_run_burst_test',
    description:
      'Execute a concurrent HTTP burst/load test against a Spring Boot endpoint and return throughput, latency percentiles (p50/p95/p99), status breakdown, and before/after Resilience4j state.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', description: 'HTTP method (GET, POST, PUT, DELETE, PATCH).' },
        url: {
          type: 'string',
          description: 'Full URL or path (relative paths automatically prepend detected base URL).',
        },
        totalRequests: {
          type: 'number',
          description: 'Total number of requests (1-300, default 20).',
        },
        concurrency: { type: 'number', description: 'Concurrent workers (1-40, default 5).' },
        body: { type: 'string', description: 'Optional JSON request body.' },
        headers: { type: 'object', description: 'Optional key-value HTTP headers.' },
        captureThreads: {
          type: 'boolean',
          description:
            'If true, also captures before/after live thread states, pool metrics, and lock contention via Actuator.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'spring_query_logs',
    description:
      'Parse and filter structured Spring Boot logs (no Loki required!) from the active VS Code attached session, Actuator /logfile, workspace log files, or optional Loki — with automatic stack trace folding, root-cause extraction, and level/search filters.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {
          type: 'string',
          description:
            'Source: "auto" (default — tries active attached session, Actuator /logfile, workspace log files, then Loki), "session", "actuator", "file", or "loki".',
        },
        filePath: {
          type: 'string',
          description: 'Relative or workspace-contained log file path when source="file".',
        },
        level: { type: 'string', description: 'Optional level filter: ERROR, WARN, INFO, DEBUG.' },
        search: { type: 'string', description: 'Optional case-insensitive substring filter.' },
        limit: { type: 'number', description: 'Max entries to return (default 50).' },
      },
    },
  },
  {
    name: 'spring_ui_flows',
    description:
      'Return a compact, token-efficient UI -> API -> Controller -> Service flow map linking frontend HTML/JS/TS/React/Vue triggers to Spring Boot endpoints and beans.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional substring filter by controller, path, or UI file name.',
        },
      },
    },
  },
  {
    name: 'spring_concurrency_map',
    description:
      'Return a token-efficient map of Spring concurrency: virtual thread mode, YAML & code thread pools, @Async/CompletableFuture/Executor thread hops, singleton synchronized locks (flagging blocking-nearby), @Transactional -> async crossings, ThreadLocal/ScopedValue usage, and bottleneck funnels.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional case-insensitive filter by class, pool, or lock name.',
        },
      },
    },
  },
  {
    name: 'spring_thread_radar',
    description:
      'Inspect live JVM threads, virtual threads, lock contention, deadlocks, and optional JFR virtual-thread pinning trace from the running Spring Boot app.',
    inputSchema: {
      type: 'object',
      properties: {
        actuatorBaseUrl: { type: 'string', description: 'Optional override for Actuator base URL.' },
        includeVirtualThreads: {
          type: 'boolean',
          description:
            'If true, runs JDK 21+ jcmd Thread.dump_to_file to include live virtual threads & StructuredTaskScope containers.',
        },
        captureJfrSeconds: {
          type: 'number',
          description:
            'Optional (2-15): runs JDK Flight Recorder to capture real jdk.VirtualThreadPinned and jdk.JavaMonitorEnter events.',
        },
      },
    },
  },
  {
    name: 'spring_magic_report',
    description:
      'Inspect hidden Spring Boot mechanics: @Profile/@ConditionalOnProperty ACTIVE vs SKIPPED matrix, Spring Security FilterChain & @PreAuthorize access rules, and JPA @Entity EAGER/LAZY & N+1 sightlines.',
    inputSchema: {
      type: 'object',
      properties: {
        profile: {
          type: 'string',
          description:
            'Optional active Spring profile to evaluate @Profile/@ConditionalOnProperty against (defaults to default).',
        },
      },
    },
  },
  {
    name: 'spring_memory_pulse',
    description:
      'Fetch live JVM Heap, Metaspace, GC pause stats, and CPU from Actuator, plus optional jcmd GC.class_histogram top memory allocators.',
    inputSchema: {
      type: 'object',
      properties: {
        actuatorBaseUrl: { type: 'string', description: 'Optional override for Actuator base URL.' },
        includeClassHistogram: {
          type: 'boolean',
          description: 'If true, runs jcmd GC.class_histogram to capture top heap-allocating classes.',
        },
      },
    },
  },
  {
    name: 'spring_dependencies_map',
    description:
      'Inspect Maven/Gradle dependencies mapped to the Java & Spring connector catalog with matched config keys, gotchas, and protocol metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional case-insensitive filter on artifactId, groupId, or category.',
        },
      },
    },
  },
  {
    name: 'spring_analyze_stacktrace',
    description:
      'Run Stack Trace Detective on any Java/Spring stack trace to uncover the root cause, blame frame, Spring AOP proxies, involved connectors, and matching workspace @ExceptionHandler.',
    inputSchema: {
      type: 'object',
      properties: {
        stackTrace: {
          type: 'string',
          description: 'Raw Java/Spring stack trace text (including Caused by: chains).',
        },
      },
      required: ['stackTrace'],
    },
  },
  {
    name: 'spring_outbound_and_messaging',
    description:
      'Return outbound HTTP clients (@FeignClient, @HttpExchange, RestClient, WebClient, RestTemplate), Spring Cloud Gateway routes, @RefreshScope beans, and Kafka/RabbitMQ/Event/SQS/JMS/Stream producer-consumer topology.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional substring filter by service, topic, queue, or class.',
        },
      },
    },
  },
  {
    name: 'spring_data_caches_migrations',
    description:
      'Return multi-store Spring Data entities (JPA/Mongo/Redis/JDBC/R2DBC), derived repository query breakdowns, Spring Cache operations/risks, deep @Transactional warnings, and Flyway/Liquibase migrations.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'spring_web_pipeline',
    description:
      'Return WebFlux reactive status, ordered Servlet/WebFlux Filters & HandlerInterceptors, global @RestControllerAdvice/@ExceptionHandler mappings, WebSocket/STOMP endpoints, GraphQL operations, gRPC services/RPCs, and reactive blocking-call warnings.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'spring_test_context_audit',
    description:
      'Audit src/test Spring test suites (@SpringBootTest, @WebMvcTest, @DataJpaTest, Testcontainers), compute TestContext cache groupings, and flag @DirtiesContext / @MockitoBean cache thrashing.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'spring_modulith_map',
    description:
      'Return Spring Modulith architectural metadata for the workspace: detected application modules (explicit @ApplicationModule and implicit top-level packages), allowedDependencies, exposed vs internal types, inter-module dependencies, event listeners, and boundary violations.',
    inputSchema: {
      type: 'object',
      properties: {
        module: {
          type: 'string',
          description: 'Optional case-insensitive filter on module name or base package.',
        },
      },
    },
  },
  {
    name: 'spring_analyze_locks',
    description:
      'Run static Java synchronized/monitor lock analysis across workspace Java files: classifies lock targets (this, Class.class, field object, local/parameter) and flags risky targets (boxed primitives, String literals, non-final lock fields, virtual-thread pinning).',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional case-insensitive substring filter on file path, class name, or lock target.',
        },
      },
    },
  },
  {
    name: 'spring_security_access_matrix',
    description:
      'Evaluate Spring Security SecurityFilterChain requestMatchers rules in order (first-match-wins) against all indexed HTTP endpoints, returning access policies (PUBLIC, AUTHENTICATED, ROLE, DENY), unreachable shadowed matcher rules, and unintentionally public mutating endpoints.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional case-insensitive substring filter on endpoint path, controller, or access policy.',
        },
      },
    },
  },
  {
    name: 'spring_profile_diff',
    description:
      'Compare Spring configuration keys across all application*.yml / .properties profiles (default, dev, staging, prod), flagging keys missing in specific profiles, differing values, and hardcoded literal secrets.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: {
          type: 'string',
          description: 'Optional case-insensitive substring filter on property key.',
        },
        onlyIssues: {
          type: 'boolean',
          description: 'If true, return only rows with missing profiles, differing values, or hardcoded secrets.',
        },
      },
    },
  },
];
