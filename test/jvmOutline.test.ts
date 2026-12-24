import { describe, expect, it } from 'vitest';
import { extractJvmOutline } from '../src/navigation/jvmOutlineParser';

describe('extractJvmOutline (Java & Kotlin enhanced markers)', () => {
  it('builds nested Java outline with HTTP routes, DI, @Value, @Tx, @Async, sync, JPA, and nested types', () => {
    const javaCode = `
package com.example.orders;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/orders")
public class OrderController {
  private static final int MAX_RETRY = 3;

  private final OrderService orderService;

  @Value("\${orders.limit:25}")
  private int limit;

  public OrderController(OrderService orderService) {
    this.orderService = orderService;
  }

  @GetMapping("/{id}")
  @PreAuthorize("hasRole('USER')")
  public Mono<OrderDto> getOrder(@PathVariable Long id) {
    return orderService.find(id);
  }

  @PostMapping
  @Transactional(readOnly = true)
  @Async("orderExec")
  public synchronized OrderDto createOrder(@RequestBody CreateOrder req) {
    return null;
  }

  @Deprecated
  @KafkaListener(topics = "orders.events")
  public void onEvent(String payload) {}

  public enum Status {
    PENDING,
    PAID;
  }

  public record OrderSummary(String id, long total) {}
}
`;
    const roots = extractJvmOutline(javaCode, 'java', {
      resolveProperty: (k) => (k === 'orders.limit' ? '100' : undefined),
      isKnownSpringBeanType: (t) => t === 'OrderService',
    });

    expect(roots[0]).toMatchObject({ kind: 'package', name: 'com.example.orders' });
    const ctrl = roots[1];
    expect(ctrl.kind).toBe('class');
    expect(ctrl.name).toBe('OrderController');
    expect(ctrl.markers).toContain('🌐 RestController');
    expect(ctrl.markers).toContain('/api/v1/orders');

    const maxRetry = ctrl.children.find((c) => c.name === 'MAX_RETRY');
    expect(maxRetry?.kind).toBe('constant');

    const svcField = ctrl.children.find((c) => c.name === 'orderService');
    expect(svcField?.markers).toContain('💉 DI');

    const limitField = ctrl.children.find((c) => c.name === 'limit');
    expect(limitField?.markers).toContain('🔑 orders.limit=100');

    const ctor = ctrl.children.find((c) => c.kind === 'constructor');
    expect(ctor?.name).toBe('OrderController(OrderService)');
    expect(ctor?.markers).toContain('💉 DI constructor');

    const getOrder = ctrl.children.find((c) => c.name.startsWith('getOrder('));
    expect(getOrder?.markers).toEqual(
      expect.arrayContaining(['🌐 GET /api/v1/orders/{id}', '🔐 @PreAuthorize', '⚡ reactive'])
    );

    const createOrder = ctrl.children.find((c) => c.name.startsWith('createOrder('));
    expect(createOrder?.markers).toEqual(
      expect.arrayContaining(['🌐 POST /api/v1/orders', '🔁 @Tx(RO)', '⚡ @Async(orderExec)', '🔒 sync'])
    );

    const onEvent = ctrl.children.find((c) => c.name.startsWith('onEvent('));
    expect(onEvent?.deprecated).toBe(true);
    expect(onEvent?.markers).toContain('📨 @Kafka(orders.events)');

    const statusEnum = ctrl.children.find((c) => c.name === 'Status' && c.kind === 'enum');
    expect(statusEnum?.children.map((e) => e.name)).toEqual(['PENDING', 'PAID']);

    const summaryRec = ctrl.children.find((c) => c.name === 'OrderSummary' && c.kind === 'record');
    expect(summaryRec?.markers).toContain('record');
  });

  it('builds nested Kotlin outline with data/sealed classes, companion object, suspend fun, and Spring markers', () => {
    const ktCode = `
package com.example.kt

@Service
class BillingService {
  @Autowired
  lateinit var invoiceRepo: InvoiceRepo

  @Transactional
  suspend fun charge(orderId: String): Flow<Receipt> {
    return emptyFlow()
  }

  companion object {
    const val CURRENCY = "USD"
    fun defaultTax(): Int = 5
  }
}

data class Receipt(val id: String)

fun topLevelHelper(x: Int): String = x.toString()
`;
    const roots = extractJvmOutline(ktCode, 'kotlin');
    expect(roots[0]).toMatchObject({ kind: 'package', name: 'com.example.kt' });

    const svc = roots.find((r) => r.name === 'BillingService');
    expect(svc?.markers).toContain('⚙️ Service');

    const repoProp = svc?.children.find((c) => c.name === 'invoiceRepo');
    expect(repoProp?.kind).toBe('property');
    expect(repoProp?.markers).toContain('💉 DI');

    const chargeFn = svc?.children.find((c) => c.name === 'charge(String)');
    expect(chargeFn?.markers).toEqual(expect.arrayContaining(['🔁 @Tx', '⚡ suspend', '⚡ reactive']));

    const comp = svc?.children.find((c) => c.kind === 'object' && c.name === 'companion object');
    expect(comp?.children.find((c) => c.name === 'CURRENCY')?.kind).toBe('constant');
    expect(comp?.children.find((c) => c.name === 'defaultTax()')?.kind).toBe('method');

    const rec = roots.find((r) => r.name === 'Receipt');
    expect(rec?.kind).toBe('record');
    expect(rec?.markers).toContain('data');

    const topFn = roots.find((r) => r.name === 'topLevelHelper(Int)');
    expect(topFn?.kind).toBe('function');
  });
});
