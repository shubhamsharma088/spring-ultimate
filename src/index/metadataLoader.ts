export interface SpringPropertyMetadata {
  name: string;
  type?: string;
  description?: string;
  defaultValue?: unknown;
  source: 'workspace-metadata' | 'config-properties' | 'builtin';
  deprecation?: { reason?: string; replacement?: string };
}

export const BUILTIN_SPRING_METADATA: SpringPropertyMetadata[] = [
  { name: 'server.port', type: 'java.lang.Integer', defaultValue: 8080, description: 'Server HTTP port.', source: 'builtin' },
  { name: 'server.address', type: 'java.net.InetAddress', defaultValue: '0.0.0.0', description: 'Network address to which the server should bind.', source: 'builtin' },
  { name: 'server.servlet.context-path', type: 'java.lang.String', defaultValue: '/', description: 'Context path of the application.', source: 'builtin' },
  { name: 'server.shutdown', type: 'java.lang.String', defaultValue: 'immediate', description: 'Type of shutdown (immediate or graceful).', source: 'builtin' },
  { name: 'server.compression.enabled', type: 'java.lang.Boolean', defaultValue: false, description: 'Whether HTTP response compression is enabled.', source: 'builtin' },
  { name: 'server.max-http-request-header-size', type: 'DataSize', defaultValue: '8KB', description: 'Maximum size of the HTTP message header.', source: 'builtin' },
  { name: 'server.tomcat.threads.max', type: 'java.lang.Integer', defaultValue: 200, description: 'Maximum amount of Tomcat worker threads.', source: 'builtin' },
  { name: 'server.tomcat.threads.min-spare', type: 'java.lang.Integer', defaultValue: 10, description: 'Minimum amount of worker threads.', source: 'builtin' },
  { name: 'server.tomcat.max-connections', type: 'java.lang.Integer', defaultValue: 8192, description: 'Maximum number of connections Tomcat accepts and processes.', source: 'builtin' },
  { name: 'server.tomcat.accept-count', type: 'java.lang.Integer', defaultValue: 100, description: 'Maximum queue length for incoming connection requests when all threads are busy.', source: 'builtin' },
  { name: 'server.tomcat.connection-timeout', type: 'Duration', defaultValue: '20s', description: 'Amount of time connectors wait for another HTTP request before closing.', source: 'builtin' },
  { name: 'spring.application.name', type: 'java.lang.String', defaultValue: 'application', description: 'Application name used in observability, Actuator, and service discovery.', source: 'builtin' },
  { name: 'spring.profiles.active', type: 'java.lang.String', defaultValue: 'default', description: 'Comma-separated list of active Spring profiles.', source: 'builtin' },
  { name: 'spring.main.banner-mode', type: 'java.lang.String', defaultValue: 'console', description: 'Mode used to display the banner when the application runs (off, console, log).', source: 'builtin' },
  { name: 'spring.main.lazy-initialization', type: 'java.lang.Boolean', defaultValue: false, description: 'Whether initialization should be performed lazily.', source: 'builtin' },
  { name: 'spring.main.allow-circular-references', type: 'java.lang.Boolean', defaultValue: false, description: 'Whether to allow circular references between beans.', source: 'builtin' },
  { name: 'spring.threads.virtual.enabled', type: 'java.lang.Boolean', defaultValue: false, description: 'Whether to use Java virtual threads (Project Loom).', source: 'builtin' },
  { name: 'spring.output.ansi.enabled', type: 'java.lang.String', defaultValue: 'DETECT', description: 'Configure the ANSI output (ALWAYS, DETECT, NEVER).', source: 'builtin' },
  { name: 'spring.lifecycle.timeout-per-shutdown-phase', type: 'Duration', defaultValue: '30s', description: 'Timeout for the shutdown of any lifecycle phase (graceful shutdown).', source: 'builtin' },
  { name: 'spring.datasource.url', type: 'java.lang.String', description: 'JDBC URL of the database.', source: 'builtin' },
  { name: 'spring.datasource.username', type: 'java.lang.String', description: 'Login username of the database.', source: 'builtin' },
  { name: 'spring.datasource.password', type: 'java.lang.String', description: 'Login password of the database.', source: 'builtin' },
  { name: 'spring.datasource.hikari.maximum-pool-size', type: 'java.lang.Integer', defaultValue: 10, description: 'Maximum size that the HikariCP connection pool is allowed to reach.', source: 'builtin' },
  { name: 'spring.datasource.hikari.connection-timeout', type: 'java.lang.Long', defaultValue: 30000, description: 'Maximum milliseconds a client waits for a connection from the pool.', source: 'builtin' },
  { name: 'spring.jpa.hibernate.ddl-auto', type: 'java.lang.String', defaultValue: 'none', description: 'DDL mode (none, validate, update, create, create-drop).', source: 'builtin' },
  { name: 'spring.jpa.open-in-view', type: 'java.lang.Boolean', defaultValue: true, description: 'Register OpenEntityManagerInViewInterceptor (binds JPA EntityManager to request thread).', source: 'builtin' },
  { name: 'spring.jpa.show-sql', type: 'java.lang.Boolean', defaultValue: false, description: 'Enable logging of SQL statements.', source: 'builtin' },
  { name: 'spring.jackson.serialization.write-dates-as-timestamps', type: 'java.lang.Boolean', defaultValue: true, description: 'Write dates as numeric timestamps instead of ISO-8601.', source: 'builtin' },
  { name: 'spring.jackson.deserialization.fail-on-unknown-properties', type: 'java.lang.Boolean', defaultValue: true, description: 'Fail JSON deserialization when unknown properties are encountered.', source: 'builtin' },
  { name: 'spring.task.execution.pool.core-size', type: 'java.lang.Integer', defaultValue: 8, description: 'Core number of threads for TaskExecutor.', source: 'builtin' },
  { name: 'spring.task.execution.pool.max-size', type: 'java.lang.Integer', defaultValue: 'Integer.MAX_VALUE', description: 'Maximum allowed number of threads for TaskExecutor.', source: 'builtin' },
  { name: 'spring.task.execution.pool.queue-capacity', type: 'java.lang.Integer', defaultValue: 'Integer.MAX_VALUE', description: 'Queue capacity for TaskExecutor.', source: 'builtin' },
  { name: 'spring.task.scheduling.pool.size', type: 'java.lang.Integer', defaultValue: 1, description: 'Maximum allowed number of threads for TaskScheduler.', source: 'builtin' },
  { name: 'spring.servlet.multipart.max-file-size', type: 'DataSize', defaultValue: '1MB', description: 'Max file size for multipart uploads.', source: 'builtin' },
  { name: 'spring.servlet.multipart.max-request-size', type: 'DataSize', defaultValue: '10MB', description: 'Max request size for multipart uploads.', source: 'builtin' },
  { name: 'management.server.port', type: 'java.lang.Integer', defaultValue: 'same as server.port', description: 'Management HTTP port (defaults to server.port).', source: 'builtin' },
  { name: 'management.endpoints.web.base-path', type: 'java.lang.String', defaultValue: '/actuator', description: 'Base path for Web Actuator endpoints.', source: 'builtin' },
  { name: 'management.endpoints.web.exposure.include', type: 'java.lang.String', defaultValue: 'health', description: 'Endpoint IDs to expose over HTTP (e.g. health,info,metrics,prometheus,loggers,circuitbreakers).', source: 'builtin' },
  { name: 'management.endpoint.health.show-details', type: 'java.lang.String', defaultValue: 'never', description: 'When to show full health details (never, when-authorized, always).', source: 'builtin' },
  { name: 'management.health.circuitbreakers.enabled', type: 'java.lang.Boolean', defaultValue: false, description: 'Expose Resilience4j circuit breaker states in /actuator/health.', source: 'builtin' },
  { name: 'management.health.ratelimiters.enabled', type: 'java.lang.Boolean', defaultValue: false, description: 'Expose Resilience4j rate limiter states in /actuator/health.', source: 'builtin' },
  { name: 'logging.level.root', type: 'java.lang.String', defaultValue: 'INFO', description: 'Root logger severity level (TRACE, DEBUG, INFO, WARN, ERROR, OFF).', source: 'builtin' },
  { name: 'logging.pattern.console', type: 'java.lang.String', defaultValue: 'Spring Boot default ANSI pattern', description: 'Appender pattern for console log output.', source: 'builtin' },
  { name: 'logging.structured.format.console', type: 'java.lang.String', defaultValue: 'none', description: 'Structured log format for console (ecs, gelf, logstash).', source: 'builtin' },
  { name: 'resilience4j.circuitbreaker.instances', type: 'java.util.Map', description: 'Named Resilience4j CircuitBreaker configurations.', source: 'builtin' },
  { name: 'resilience4j.retry.instances', type: 'java.util.Map', description: 'Named Resilience4j Retry configurations.', source: 'builtin' },
  { name: 'resilience4j.ratelimiter.instances', type: 'java.util.Map', description: 'Named Resilience4j RateLimiter configurations.', source: 'builtin' },
  { name: 'resilience4j.bulkhead.instances', type: 'java.util.Map', description: 'Named Resilience4j Bulkhead configurations.', source: 'builtin' },
  { name: 'resilience4j.timelimiter.instances', type: 'java.util.Map', description: 'Named Resilience4j TimeLimiter configurations.', source: 'builtin' },
];

export function camelToKebab(input: string): string {
  return input.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

export function parseConfigurationMetadataJson(rawJson: string): SpringPropertyMetadata[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      properties?: Array<{
        name?: string;
        type?: string;
        description?: string;
        defaultValue?: unknown;
        deprecation?: { reason?: string; replacement?: string };
      }>;
    };
    const out: SpringPropertyMetadata[] = [];
    for (const p of parsed.properties ?? []) {
      if (!p.name) continue;
      out.push({
        name: p.name,
        type: p.type,
        description: p.description,
        defaultValue: p.defaultValue,
        deprecation: p.deprecation,
        source: 'workspace-metadata',
      });
    }
    return out;
  } catch {
    return [];
  }
}
