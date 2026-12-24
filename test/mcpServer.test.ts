import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { handleToolCall, TOOLS } from '../src/mcp/springMcpServer';

describe('springMcpServer tools', () => {
  let tmpWorkspace: string;

  beforeAll(() => {
    tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'spring-ultimate-mcp-test-'));
    const javaDir = path.join(tmpWorkspace, 'src/main/java/com/example/shop');
    const resDir = path.join(tmpWorkspace, 'src/main/resources');
    const logDir = path.join(tmpWorkspace, 'logs');
    fs.mkdirSync(javaDir, { recursive: true });
    fs.mkdirSync(resDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });

    fs.writeFileSync(
      path.join(tmpWorkspace, 'pom.xml'),
      `<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.4.1</version>
  </parent>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
  </dependencies>
</project>`
    );

    fs.writeFileSync(
      path.join(resDir, 'application.yml'),
      `spring:
  application:
    name: shop-service
server:
  port: 8089
app:
  currency: USD
`
    );

    fs.writeFileSync(
      path.join(javaDir, 'ProductController.java'),
      `package com.example.shop;
import org.springframework.web.bind.annotation.*;
@RestController
@RequestMapping("/api/products")
public class ProductController {
  private final ProductService productService;
  public ProductController(ProductService productService) { this.productService = productService; }
  @GetMapping("/{id}")
  public String getProduct(@PathVariable String id) { return productService.find(id); }
}
`
    );

    fs.writeFileSync(
      path.join(javaDir, 'ProductService.java'),
      `package com.example.shop;
import org.springframework.stereotype.Service;
@Service
public class ProductService {
  public String find(String id) { return id; }
}
`
    );

    fs.writeFileSync(
      path.join(logDir, 'app.log'),
      `2026-01-01T10:00:00.000Z  INFO 1001 --- [main] com.example.shop.App : Booted shop-service\n` +
        `2026-01-01T10:00:01.000Z ERROR 1001 --- [http-1] com.example.shop.ProductController : Product missing\n`
    );
  });

  afterAll(() => {
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  });

  it('exposes the full catalog of Spring Ultimate MCP tools', () => {
    expect(TOOLS.length).toBeGreaterThanOrEqual(19);
    expect(TOOLS.some((t) => t.name === 'spring_list_endpoints')).toBe(true);
    expect(TOOLS.some((t) => t.name === 'spring_modulith_map')).toBe(true);
    expect(TOOLS.some((t) => t.name === 'spring_java_code_insights')).toBe(false);
  });

  it('lists endpoints, beans, and resolves properties in the fixture workspace', async () => {
    const eps = (await handleToolCall('spring_list_endpoints', {}, tmpWorkspace)) as {
      baseUrl: string;
      count: number;
      endpoints: Array<{ method: string; path: string }>;
    };
    expect(eps.baseUrl).toBe('http://localhost:8089');
    expect(eps.count).toBe(1);
    expect(eps.endpoints[0]).toMatchObject({ method: 'GET', path: '/api/products/{id}' });

    const beans = (await handleToolCall('spring_list_beans', { origin: 'user' }, tmpWorkspace)) as {
      userCount: number;
    };
    expect(beans.userCount).toBe(2);

    const prop = (await handleToolCall('spring_resolve_property', { key: 'app.currency' }, tmpWorkspace)) as {
      resolvedValue?: string;
    };
    expect(prop.resolvedValue).toBe('USD');
  });

  it('enforces workspace path containment for spring_query_logs and blocks remote burst tests by default', async () => {
    const inside = (await handleToolCall(
      'spring_query_logs',
      { source: 'file', filePath: 'logs/app.log', level: 'ERROR' },
      tmpWorkspace
    )) as { entries: Array<{ message: string }> };
    expect(inside.entries).toHaveLength(1);
    expect(inside.entries[0].message).toContain('Product missing');

    const traversal = (await handleToolCall(
      'spring_query_logs',
      { source: 'file', filePath: '../../../etc/passwd' },
      tmpWorkspace
    )) as { ok: boolean; error: string };
    expect(traversal.ok).toBe(false);
    expect(traversal.error).toMatch(/outside the workspace/i);

    const remoteBurst = (await handleToolCall(
      'spring_run_burst_test',
      { url: 'https://example.com/api/test', totalRequests: 5 },
      tmpWorkspace
    )) as { ok: boolean; error: string };
    expect(remoteBurst.ok).toBe(false);
    expect(remoteBurst.error).toMatch(/non-loopback/i);
  });
});
