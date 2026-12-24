import { describe, expect, it } from 'vitest';
import { parseGradleBuild, parseMavenPom } from '../src/index/dependencyParser';
import { parseDockerCompose } from '../src/index/composeParser';
import { normalizeServerRoute, parseUiFlows } from '../src/index/uiFlowParser';
import { parseFlywayMigration, parseLiquibaseChangelog } from '../src/index/migrationParser';
import { parseGraphQlCodeFacts, parseGraphQlSchemaFile } from '../src/index/graphqlParser';
import { parseGrpcCodeFacts, parseProtoFile } from '../src/index/grpcParser';
import { explainDerivedQueryMethod, parseSpringMagicFacts } from '../src/index/springMagicParser';
import { parseWebPipelineFacts } from '../src/index/webPipelineParser';
import { parseOutboundClientFacts } from '../src/index/outboundClientParser';
import { parseMessagingFacts } from '../src/index/messagingParser';
import { parseBatchFacts } from '../src/index/batchParser';
import { parseSpringAiFacts } from '../src/index/springAiParser';
import { parseConcurrencyFacts } from '../src/index/concurrencyParser';
import { computeTestContextAudit, parseSpringTestFile } from '../src/index/testParser';
import { mockUri } from './helpers';

describe('ecosystem parsers', () => {
  it('parses Maven pom.xml and Gradle build.gradle.kts', () => {
    const pom = `
<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.4.2</version>
  </parent>
  <properties>
    <java.version>21</java.version>
  </properties>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
    <dependency>
      <groupId>org.springframework.kafka</groupId>
      <artifactId>spring-kafka</artifactId>
    </dependency>
  </dependencies>
</project>`;
    const parsedPom = parseMavenPom(mockUri('/ws/pom.xml'), pom);
    expect(parsedPom.springBootVersion).toBe('3.4.2');
    expect(parsedPom.javaVersion).toBe('21');
    expect(parsedPom.dependencies.map((d) => d.artifactId)).toContain('spring-kafka');

    const gradle = `
plugins {
  id("org.springframework.boot") version "3.3.5"
}
dependencies {
  implementation("org.springframework.boot:spring-boot-starter-webflux")
  testImplementation("org.testcontainers:postgresql:1.20.1")
}`;
    const parsedGradle = parseGradleBuild(mockUri('/ws/build.gradle.kts'), gradle);
    expect(parsedGradle.springBootVersion).toBe('3.3.5');
    expect(parsedGradle.dependencies.map((d) => d.artifactId)).toContain('spring-boot-starter-webflux');
  });

  it('parses docker-compose services and ports', () => {
    const yml = `
services:
  postgres:
    image: postgres:16
    ports:
      - "5432:5432"
  redis:
    image: redis:7-alpine
`;
    const parsed = parseDockerCompose(mockUri('/ws/compose.yml'), yml);
    expect(parsed.services.map((s) => s.name)).toEqual(['postgres', 'redis']);
  });

  it('parses UI API calls and normalizes routes', () => {
    expect(normalizeServerRoute('/api/orders/{id}/')).toBe('/api/orders/{*}');
    const tsx = `
export async function loadOrder(id: string) {
  return fetch(\`/api/orders/\${id}\`, { method: 'GET' });
}`;
    const calls = parseUiFlows(mockUri('/ws/ui/orders.ts'), tsx);
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls[0].normalizedPath).toBe('/api/orders/{*}');
  });

  it('parses Flyway and Liquibase migrations', () => {
    const sql = 'CREATE TABLE orders (id BIGINT PRIMARY KEY, total NUMERIC);';
    const flyway = parseFlywayMigration(mockUri('/ws/src/main/resources/db/migration/V1__init_orders.sql'), sql);
    expect(flyway).toMatchObject({ tool: 'flyway', version: 'V1' });

    const lb = `
<databaseChangeLog>
  <changeSet id="2025-01" author="alice">
    <createTable tableName="audit_log"/>
  </changeSet>
</databaseChangeLog>`;
    const liquibase = parseLiquibaseChangelog(
      mockUri('/ws/src/main/resources/db/changelog/db.changelog-master.xml'),
      lb
    );
    expect(liquibase).toHaveLength(1);
    expect(liquibase[0].version).toBe('2025-01');
  });

  it('parses GraphQL schemas/resolvers and gRPC proto/services', () => {
    const schema = parseGraphQlSchemaFile(
      mockUri('/ws/src/main/resources/graphql/schema.graphqls'),
      `type Query {\n  orderById(id: ID!): Order\n}\ntype Order {\n  id: ID!\n}`
    );
    expect(schema.some((t) => t.typeName === 'Query')).toBe(true);

    const gqlJava = parseGraphQlCodeFacts(
      mockUri('/ws/OrderGraphQlController.java'),
      `@Controller\npublic class OrderGraphQlController {\n  @QueryMapping\n  public Order orderById(@Argument String id) { return null; }\n}`
    );
    expect(gqlJava.operations).toHaveLength(1);

    const rpcs = parseProtoFile(
      mockUri('/ws/src/main/proto/order.proto'),
      `service OrderGrpc {\n  rpc GetOrder (OrderReq) returns (OrderRes);\n}`
    );
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0].rpcName).toBe('GetOrder');

    const grpcImpl = parseGrpcCodeFacts(
      mockUri('/ws/OrderGrpcImpl.java'),
      `@GrpcService\npublic class OrderGrpcImpl extends OrderGrpcGrpc.OrderGrpcImplBase {}`
    );
    expect(grpcImpl.services).toHaveLength(1);
  });

  it('parses Spring Magic, Web Pipeline, Outbound, Messaging, Batch, Spring AI, Concurrency, and Test Audit', () => {
    expect(explainDerivedQueryMethod('findByStatusAndCustomerIdOrderByCreatedAtDesc')).toBeTruthy();

    const magic = parseSpringMagicFacts(
      mockUri('/ws/OrderRepo.java'),
      `@Entity\npublic class OrderEntity {}\npublic interface OrderRepo extends JpaRepository<OrderEntity, Long> {\n  List<OrderEntity> findByStatus(String status);\n}`
    );
    expect(magic.entities).toHaveLength(1);
    expect(magic.derivedQueries).toHaveLength(1);

    const pipeline = parseWebPipelineFacts(
      mockUri('/ws/GlobalAdvice.java'),
      `@RestControllerAdvice\npublic class GlobalAdvice {\n  @ExceptionHandler(IllegalArgumentException.class)\n  @ResponseStatus(HttpStatus.BAD_REQUEST)\n  public ProblemDetail handleBad(IllegalArgumentException ex) { return null; }\n}`
    );
    expect(pipeline.exceptionHandlers).toHaveLength(1);

    const outbound = parseOutboundClientFacts(
      mockUri('/ws/InventoryClient.java'),
      `@FeignClient(name = "inventory-service", url = "\${inventory.url}")\npublic interface InventoryClient {\n  @GetMapping("/stock/{sku}")\n  StockDto getStock(String sku);\n}`
    );
    expect(outbound.clients).toHaveLength(1);

    const messaging = parseMessagingFacts(
      mockUri('/ws/OrderEvents.java'),
      `@Service\npublic class OrderEvents {\n  @KafkaListener(topics = "orders.created", groupId = "billing")\n  public void onOrder(String payload) {}\n}`
    );
    expect(messaging.consumers).toHaveLength(1);

    const batch = parseBatchFacts(
      mockUri('/ws/ImportJobConfig.java'),
      `@Configuration\npublic class ImportJobConfig {\n  @Bean\n  public Job importJob(JobRepository repo, Step step1) { return new JobBuilder("importJob", repo).start(step1).build(); }\n}`
    );
    expect(batch.jobs).toHaveLength(1);

    const ai = parseSpringAiFacts(
      mockUri('/ws/AssistantService.java'),
      `@Service\npublic class AssistantService {\n  private final ChatClient chatClient;\n  @Tool(description = "Lookup order")\n  public String lookupOrder(String id) { return id; }\n}`
    );
    expect(ai.components.length).toBeGreaterThanOrEqual(1);

    const conc = parseConcurrencyFacts(
      mockUri('/ws/PoolConfig.java'),
      `@Service\npublic class PoolConfig {\n  private static final ThreadLocal<String> CTX = new ThreadLocal<>();\n  public synchronized void critical() { Thread.sleep(10); }\n}`
    );
    expect(conc.locks.length).toBeGreaterThanOrEqual(1);
    expect(conc.contextBoundaries.length).toBeGreaterThanOrEqual(1);

    const suite = parseSpringTestFile(
      mockUri('/ws/src/test/java/com/example/OrderIT.java'),
      `@SpringBootTest\n@DirtiesContext\n@ActiveProfiles("test")\nclass OrderIT {\n  @Test void loads() {}\n}`
    );
    expect(suite).toBeDefined();
    const audit = computeTestContextAudit(suite ? [suite] : []);
    expect(audit.dirtiesContextCount).toBe(1);
  });
});
