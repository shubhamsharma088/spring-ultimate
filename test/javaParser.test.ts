import { describe, expect, it } from 'vitest';
import { parseJavaFile } from '../src/index/javaParser';
import { mockUri } from './helpers';

describe('parseJavaFile', () => {
  it('extracts @RestController endpoints, parameters, @RequestBody, and constructor injections', () => {
    const code = `
package com.example.orders;

import org.springframework.web.bind.annotation.*;
import org.springframework.beans.factory.annotation.Value;

/**
 * Manages customer orders.
 */
@RestController
@RequestMapping("/api/v1/orders")
public class OrderController {
  private final OrderService orderService;

  @Value("\${orders.max-items:50}")
  private int maxItems;

  public OrderController(OrderService orderService) {
    this.orderService = orderService;
  }

  @GetMapping("/{id}")
  public OrderDto getOrder(
      @PathVariable("id") Long id,
      @RequestParam(name = "expand", required = false, defaultValue = "false") boolean expand) {
    return orderService.findById(id);
  }

  @PostMapping
  public OrderDto createOrder(@RequestBody CreateOrderRequest req) {
    return orderService.create(req);
  }
}
`;
    const parsed = parseJavaFile(mockUri('/workspace/src/main/java/com/example/orders/OrderController.java'), code);

    expect(parsed.beans).toHaveLength(1);
    expect(parsed.beans[0]).toMatchObject({
      typeName: 'OrderController',
      fqn: 'com.example.orders.OrderController',
      stereotype: 'RestController',
    });

    expect(parsed.endpoints).toHaveLength(2);
    expect(parsed.endpoints[0]).toMatchObject({
      httpMethod: 'GET',
      path: '/api/v1/orders/{id}',
      controllerClass: 'OrderController',
      methodName: 'getOrder',
    });
    expect(parsed.endpoints[0].params.map((p) => ({ kind: p.kind, name: p.name }))).toEqual([
      { kind: 'path', name: 'id' },
      { kind: 'query', name: 'expand' },
    ]);

    expect(parsed.endpoints[1]).toMatchObject({
      httpMethod: 'POST',
      path: '/api/v1/orders',
      methodName: 'createOrder',
      requestBodyType: 'CreateOrderRequest',
    });

    expect(parsed.injections.some((i) => i.targetType === 'OrderService')).toBe(true);
    expect(parsed.propertyUsages).toContainEqual(
      expect.objectContaining({
        kind: 'value',
        key: 'orders.max-items',
        defaultValue: '50',
      })
    );
  });

  it('extracts @Configuration @Bean methods, @Primary, @Qualifier, and @SpringBootApplication', () => {
    const code = `
package com.example.app;

import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.*;

@SpringBootApplication
@Configuration
public class DemoApplication {
  @Bean
  @Primary
  public PaymentGateway stripeGateway(MetricsService metrics) {
    return new PaymentGateway(metrics);
  }
}
`;
    const parsed = parseJavaFile(mockUri('/workspace/src/main/java/com/example/app/DemoApplication.java'), code);

    expect(parsed.springBootApps).toHaveLength(1);
    expect(parsed.springBootApps[0].className).toBe('DemoApplication');

    const beanMethod = parsed.beans.find((b) => b.stereotype === 'Bean');
    expect(beanMethod).toBeDefined();
    expect(beanMethod?.beanName).toBe('stripeGateway');
    expect(beanMethod?.typeName).toBe('PaymentGateway');
    expect(beanMethod?.isPrimary).toBe(true);

    expect(parsed.injections).toContainEqual(
      expect.objectContaining({
        targetType: 'MetricsService',
        injectionKind: 'beanMethodParam',
      })
    );
  });

  it('detects Lombok @RequiredArgsConstructor DI and @Async / @Scheduled triggers and AOP self-invocation', () => {
    const code = `
package com.example.svc;

import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.annotation.Transactional;

@Service
@RequiredArgsConstructor
public class BillingService {
  private final InvoiceRepository invoiceRepository;

  public void processBatch() {
    this.chargeOne();
  }

  @Transactional
  public void chargeOne() {}

  @Async("billingExecutor")
  public void sendReceipt() {}

  @Scheduled(cron = "0 0 * * * *")
  public void reconcile() {}
}
`;
    const parsed = parseJavaFile(mockUri('/workspace/src/main/java/com/example/svc/BillingService.java'), code);

    expect(parsed.injections).toContainEqual(
      expect.objectContaining({
        targetType: 'InvoiceRepository',
        injectionKind: 'lombokConstructor',
      })
    );
    expect(parsed.asyncTriggers.some((t) => t.kind === 'scheduled')).toBe(true);
    expect(parsed.aopSelfCalls.some((c) => c.calleeMethod === 'chargeOne')).toBe(true);
  });

  it('extracts Java records and @ConfigurationProperties schemas', () => {
    const code = `
package com.example.dto;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "app.mail")
public record MailProperties(String host, int port, boolean tlsEnabled) {}
`;
    const parsed = parseJavaFile(mockUri('/workspace/src/main/java/com/example/dto/MailProperties.java'), code);
    expect(parsed.schemas).toHaveLength(1);
    expect(parsed.schemas[0]).toMatchObject({
      typeName: 'MailProperties',
      kind: 'record',
      configPropertiesPrefix: 'app.mail',
    });
    expect(parsed.schemas[0].fields.map((f) => f.name)).toEqual(['host', 'port', 'tlsEnabled']);
  });
});
