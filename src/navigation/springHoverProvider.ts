import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { buildMiniBeanGraphDataUri } from './miniBeanGraphSvg';

function jumpCmdUri(uri: vscode.Uri, line: number, col = 0): string {
  const args = encodeURIComponent(JSON.stringify([uri.toString(), line, col]));
  return `command:springUltimate.jumpToLocation?${args}`;
}

const SPRING_ANNOTATION_HELP: Record<string, string> = {
  SpringBootApplication:
    'Entry point that enables Spring Boot auto-configuration, component scanning across sub-packages, and starts the embedded server.',
  RestController:
    'Marks this class as a web controller whose return values are automatically serialized into JSON HTTP responses (combines @Controller + @ResponseBody).',
  Controller:
    'Marks this class as a Spring MVC web controller handling HTTP requests.',
  Service:
    'Registers a singleton business-logic bean in the Spring IoC Container so other beans can inject it via constructor injection.',
  Component:
    'Registers this class as a Spring-managed singleton bean discovered during component scanning.',
  Repository:
    'Marks a data-access bean and translates persistence exceptions into Spring DataAccessException.',
  Configuration:
    'Declares a Java configuration class whose @Bean methods produce Spring-managed beans at startup.',
  Bean:
    'Tells Spring to call this factory method at startup and register the returned object as a managed bean.',
  Autowired:
    'Instructs Spring to inject a matching bean from the IoC Container (prefer constructor injection on final fields).',
  RequestBody:
    'Deserializes the incoming HTTP JSON request body into this Java parameter using Jackson.',
  RequestParam:
    'Binds an HTTP query string parameter (e.g. ?key=value) to this method argument.',
  PathVariable:
    'Extracts a URI template segment (e.g. /order/{id}) into this method argument.',
  Transactional:
    'Wraps calls through the Spring AOP proxy in a database transaction (commits on return, rolls back on unchecked exceptions).',
  PreDestroy:
    'Lifecycle callback invoked by Spring before shutting down this bean—use it to close thread pools and external resources.',
  PostConstruct:
    'Lifecycle callback invoked once right after Spring finishes injecting this bean’s dependencies.',
  Async:
    'Executes calls through the Spring AOP proxy asynchronously on a background TaskExecutor thread.',
  Scheduled:
    'Runs this method automatically on a fixed rate, fixed delay, or cron schedule via Spring’s TaskScheduler.',
  CircuitBreaker:
    'Resilience4j AOP aspect that trips OPEN when failure rates exceed the threshold to stop cascading failures.',
  Retry:
    'Resilience4j AOP aspect that automatically retries failed calls with backoff.',
  RateLimiter:
    'Resilience4j AOP aspect that caps the rate of calls allowed through in a refresh period.',
  Bulkhead:
    'Resilience4j AOP aspect that limits maximum concurrent calls to isolate failures.',
  RequiredArgsConstructor:
    'Lombok generates a constructor for all final and @NonNull fields — Spring automatically uses it for constructor dependency injection.',
  AllArgsConstructor:
    'Lombok generates a constructor for every non-static field — Spring uses it for constructor DI when only one constructor exists.',
  RestControllerAdvice:
    'Global Spring MVC/WebFlux exception handler that intercepts controller exceptions and returns JSON / ProblemDetail responses.',
  ExceptionHandler:
    'Handles specific exception types thrown by controllers and maps them to HTTP status codes or ProblemDetail payloads.',
  FeignClient:
    'Declarative OpenFeign HTTP client interface wired into Spring Cloud load balancing and circuit breakers.',
  HttpExchange:
    'Spring 6 declarative HTTP Interface client backed by RestClient or WebClient without extra third-party client libraries.',
  Cacheable:
    'Caches method return values via Spring AOP proxy; configure Caffeine/Redis to avoid the unbounded default ConcurrentMapCacheManager.',
  CacheEvict:
    'Evicts one or all entries from a Spring Cache when data mutates.',
  QueryMapping:
    'Spring for GraphQL resolver binding this method to a root GraphQL Query field.',
  MutationMapping:
    'Spring for GraphQL resolver binding this method to a root GraphQL Mutation field.',
  BatchMapping:
    'Spring for GraphQL DataLoader-backed batch resolver that eliminates N+1 queries for nested fields.',
  GrpcService:
    'Registers a gRPC service implementation bean exposed by Spring gRPC.',
  Tool:
    'Spring AI annotation exposing this Java/Kotlin method as a callable tool for ChatClient LLM function calling.',
  RefreshScope:
    'Spring Cloud scope allowing beans to re-bind @Value / @ConfigurationProperties dynamically on /actuator/refresh.',
  ApplicationModule:
    'Spring Modulith annotation defining a modular boundary whose .internal packages are encapsulated from other modules.',
  ServiceConnection:
    'Spring Boot 3.1+ Testcontainers annotation that auto-wires container host/port/credentials without @DynamicPropertySource.',
  DirtiesContext:
    'Forces Spring TestContext to destroy and rebuild the cached ApplicationContext — avoid when possible to keep tests fast.',
};

export class SpringHoverProvider implements vscode.HoverProvider {
  constructor(private readonly index: SpringIndex) {}

  public provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    if (document.languageId === 'java' || document.languageId === 'kotlin') {
      return this.provideJavaHover(document, position);
    }
    if (this.index.isSpringConfigFile(document.uri)) {
      return this.provideConfigHover(document, position);
    }
    return undefined;
  }

  private provideJavaHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    // 1. Property hover (@Value / @ConfigurationProperties / env.getProperty)
    const propUsage = this.index
      .getPropertyUsagesForFile(document.uri)
      .find((u) => u.line === position.line && position.character >= u.startCol && position.character <= u.endCol);

    if (propUsage) {
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;

      if (propUsage.kind === 'configProperties') {
        const matched = this.index
          .getPropertiesByPrefix(propUsage.key)
          .filter((p) => p.rawValue !== '');
        md.appendMarkdown(`**Spring \`@ConfigurationProperties\`** — prefix \`${propUsage.key}\`\n\n`);
        if (matched.length === 0) {
          md.appendMarkdown(`_No matching keys found in workspace config files._`);
        } else {
          md.appendMarkdown(`| Key | Resolved Value | Source |\n|---|---|---|\n`);
          for (const p of matched.slice(0, 15)) {
            const resolved = this.index.resolveProperty(p.key) ?? p.rawValue;
            md.appendMarkdown(
              `| \`${p.key}\` | \`${resolved}\` | [${p.fileName}:${p.line + 1}](${jumpCmdUri(p.uri, p.line, p.startCol)}) |\n`
            );
          }
        }
        return new vscode.Hover(md, new vscode.Range(propUsage.line, propUsage.startCol, propUsage.line, propUsage.endCol));
      }

      const defs = this.index.getPropertyDefinitions(propUsage.key).filter((d) => d.rawValue !== '');
      const resolved = this.index.resolveProperty(propUsage.key);
      md.appendMarkdown(`**Spring Property** \`${propUsage.key}\`\n\n`);
      if (resolved !== undefined) {
        md.appendMarkdown(`- **Resolved Value:** \`${resolved}\`\n`);
      } else if (propUsage.defaultValue !== undefined) {
        md.appendMarkdown(`- **Using Default:** \`${propUsage.defaultValue}\`\n`);
      } else {
        md.appendMarkdown(`- **Value:** _Unresolved in workspace config_\n`);
      }
      if (propUsage.defaultValue !== undefined && resolved !== undefined) {
        md.appendMarkdown(`- **Fallback Default:** \`${propUsage.defaultValue}\`\n`);
      }
      for (const d of defs) {
        md.appendMarkdown(
          `- **Defined in:** [${d.fileName}:${d.line + 1}](${jumpCmdUri(d.uri, d.line, d.startCol)}) _(profile: ${d.profile})_ = \`${d.rawValue}\`\n`
        );
      }
      return new vscode.Hover(md, new vscode.Range(propUsage.line, propUsage.startCol, propUsage.line, propUsage.endCol));
    }

    // 2. Bean injection hover (field, constructor param, or @Bean param)
    const sameLineInjs = this.index.getInjectionsForFile(document.uri).filter((i) => i.line === position.line);
    const inj =
      sameLineInjs.find((i) => position.character >= i.startCol && position.character <= i.endCol) ??
      (sameLineInjs.length === 1 ? sameLineInjs[0] : undefined);
    if (inj) {
      const beans = this.index.getBeanByTypeOrName(inj.targetType, inj.qualifier);
      if (beans.length > 0) {
        const md = new vscode.MarkdownString(undefined, true);
        md.isTrusted = true;
        md.appendMarkdown(`**Spring Injected Bean** \`${inj.targetType}\` _(${inj.injectionKind})_\n\n`);
        for (const b of beans) {
          const primaryBadge = b.isPrimary ? ' `@Primary`' : '';
          md.appendMarkdown(
            `- \`@${b.stereotype}\`${primaryBadge} **${b.beanName}** — [Jump to ${b.typeName}:${b.line + 1}](${jumpCmdUri(b.uri, b.line, b.col)})\n`
          );
        }
        if (beans.length === 1) {
          const previewUri = buildMiniBeanGraphDataUri(this.index, beans[0]);
          const graphArgs = encodeURIComponent(JSON.stringify([beans[0].typeName]));
          md.appendMarkdown(`\n![Mini Bean Graph](${previewUri})\n\n`);
          md.appendMarkdown(`[$(type-hierarchy) Open Full Bean Graph](command:springUltimate.openBeanGraph?${graphArgs})`);
        }
        return new vscode.Hover(md, new vscode.Range(inj.line, inj.startCol, inj.line, inj.endCol));
      }
    }

    // 3. Bean class / @Bean declaration hover (bidirectional: Injected Into + Depends On + Graph)
    const beanDef = this.index.getBeansForFile(document.uri).find((b) => b.line === position.line);
    if (beanDef) {
      const usages = this.index.getInjectionsOfBean(beanDef);
      const deps = this.index.getDependenciesOfBean(beanDef);
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      const primaryBadge = beanDef.isPrimary ? ' `@Primary`' : '';
      md.appendMarkdown(`**Spring Bean** \`@${beanDef.stereotype}\`${primaryBadge} — \`${beanDef.beanName}\`\n\n`);
      const previewUri = buildMiniBeanGraphDataUri(this.index, beanDef);
      md.appendMarkdown(`![Mini Bean Graph](${previewUri})\n\n`);

      if (usages.length > 0) {
        md.appendMarkdown(`**$(arrow-left) Injected into (${usages.length}):**\n`);
        for (const u of usages.slice(0, 12)) {
          md.appendMarkdown(
            `- [${u.enclosingClass}.${u.fieldOrParamName} (line ${u.line + 1})](${jumpCmdUri(u.uri, u.line, u.startCol)})\n`
          );
        }
        md.appendMarkdown('\n');
      } else {
        md.appendMarkdown(`_No workspace beans inject this bean._\n\n`);
      }

      if (deps.length > 0) {
        md.appendMarkdown(`**$(arrow-right) Depends on (${deps.length}):**\n`);
        for (const d of deps.slice(0, 12)) {
          for (const t of d.targets) {
            md.appendMarkdown(
              `- [\`@${t.stereotype}\` ${t.typeName}](${jumpCmdUri(t.uri, t.line, t.col)}) _(as \`${d.injection.fieldOrParamName}\`)_\n`
            );
          }
        }
        md.appendMarkdown('\n');
      }

      const graphArgs = encodeURIComponent(JSON.stringify([beanDef.typeName]));
      md.appendMarkdown(`[$(type-hierarchy) Focus in Bean Dependency Graph](command:springUltimate.openBeanGraph?${graphArgs})`);
      return new vscode.Hover(md);
    }

    // 4. Endpoint hover
    const ep = this.index.getEndpointsForFile(document.uri).find((e) => e.line === position.line);
    if (ep) {
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      const fullUrl = `${this.index.getBaseUrl()}${ep.path}`;
      const runArgs = encodeURIComponent(JSON.stringify([ep]));
      md.appendMarkdown(`**Spring Endpoint:** \`${ep.httpMethod}\` \`${fullUrl}\`\n\n`);
      if (ep.params.length > 0) {
        md.appendMarkdown(
          `Parameters: ${ep.params.map((p) => `\`${p.kind}:${p.name} (${p.javaType})\``).join(', ')}\n\n`
        );
      }
      md.appendMarkdown(
        `[$(play) Run Request](command:springUltimate.openHttpRunner?${runArgs})  |  [$(zap) Burst Test](command:springUltimate.openBurstRunner?${runArgs})  |  [$(copy) Copy cURL](command:springUltimate.copyCurl?${runArgs})`
      );
      return new vscode.Hover(md);
    }

    // 4b. Derived Spring Data Repository method hover (query breakdown!)
    const parsedFile = this.index.getAllJavaFiles().find((f) => f.uri.toString() === document.uri.toString());
    const derivedQ = parsedFile?.magic.derivedQueries.find((q) => q.line === position.line);
    if (derivedQ) {
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      md.appendMarkdown(`**Spring Data Derived Query** — \`${derivedQ.repositoryName}.${derivedQ.methodName}()\`\n\n`);
      md.appendCodeblock(derivedQ.breakdown, 'sql');
      return new vscode.Hover(md);
    }

    // 5. Beginner-friendly Spring annotation hover (explains what Spring does behind the scenes)
    const wordRange = document.getWordRangeAtPosition(position, /@[A-Za-z0-9_]+/);
    if (wordRange) {
      const annToken = document.getText(wordRange).slice(1);
      const help = SPRING_ANNOTATION_HELP[annToken];
      if (help) {
        const md = new vscode.MarkdownString(undefined, true);
        md.isTrusted = true;
        md.appendMarkdown(`**Spring \`@${annToken}\`**\n\n${help}\n\n`);
        md.appendMarkdown(`[$(book) Open Spring Boot Visualizer](command:springUltimate.openVisualizer)`);
        return new vscode.Hover(md, wordRange);
      }
    }

    return undefined;
  }

  private provideConfigHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    // 1. Placeholder hover (${spring.application.name})
    const ph = this.index
      .getPlaceholdersForFile(document.uri)
      .find((p) => p.line === position.line && position.character >= p.startCol && position.character <= p.endCol);
    if (ph) {
      const resolved = this.index.resolveProperty(ph.key) ?? process.env[ph.key] ?? ph.defaultValue;
      const defs = this.index.getPropertyDefinitions(ph.key);
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      md.appendMarkdown(`**Spring Placeholder** \`\${${ph.key}}\`\n\n`);
      md.appendMarkdown(`- **Resolved Value:** \`${resolved ?? '(unresolved)'}\`\n`);
      if (ph.defaultValue !== undefined) {
        md.appendMarkdown(`- **Default Fallback:** \`${ph.defaultValue}\`\n`);
      }
      for (const d of defs) {
        md.appendMarkdown(`- **Defined in:** [${d.fileName}:${d.line + 1}](${jumpCmdUri(d.uri, d.line, d.startCol)})\n`);
      }
      return new vscode.Hover(md, new vscode.Range(ph.line, ph.startCol, ph.line, ph.endCol));
    }

    // 2. Property key hover -> show full dot-notation key, metadata, resolved value, and Java usages
    const prop = this.index.getPropertiesForFile(document.uri).find((p) => p.line === position.line);
    if (prop) {
      const resolved = this.index.resolveProperty(prop.key);
      const usages = this.index.getPropertyUsages(prop.key);
      const meta = this.index.findPropertyMetadata(prop.key);
      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = true;
      md.appendMarkdown(`**Spring Property Key:** \`${prop.key}\`\n\n`);
      if (meta?.description) {
        md.appendMarkdown(`${meta.description}\n\n`);
      }
      if (meta?.deprecation) {
        md.appendMarkdown(
          `⚠️ **Deprecated**${meta.deprecation.reason ? `: ${meta.deprecation.reason}` : ''}${
            meta.deprecation.replacement ? ` — use \`${meta.deprecation.replacement}\`` : ''
          }\n\n`
        );
      }
      if (resolved !== undefined) {
        md.appendMarkdown(`- **Resolved Value (profile \`${this.index.getActiveProfile()}\`):** \`${resolved}\`\n`);
      }
      if (meta?.type) {
        md.appendMarkdown(`- **Type:** \`${meta.type}\`\n`);
      }
      md.appendMarkdown(`- **Defined Profile:** \`${prop.profile}\`\n`);
      if (usages.length > 0) {
        md.appendMarkdown(`\n**Referenced in Java (${usages.length}):**\n`);
        for (const u of usages.slice(0, 10)) {
          md.appendMarkdown(`- [${u.enclosingClass}:${u.line + 1}](${jumpCmdUri(u.uri, u.line, u.startCol)}) (\`${u.kind}\`)\n`);
        }
      }
      return new vscode.Hover(md);
    }

    return undefined;
  }
}
