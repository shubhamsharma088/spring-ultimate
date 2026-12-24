import { describe, expect, it } from 'vitest';
import {
  detectSpringRuntimeSignal,
  SpringLogStreamParser,
  stripAnsi,
} from '../src/logs/logParser';
import { analyzeStackTrace } from '../src/logs/stackTraceAnalyzer';
import { mockUri } from './helpers';

describe('logParser', () => {
  it('strips ANSI sequences and extracts Spring Boot runtime signals', () => {
    const colored = '\u001b[32m2026-01-01T12:00:00.000Z  INFO 42100 --- [main] c.e.DemoApp : Starting DemoApp using Java 21.0.4 with PID 42100 (/app/classes started by dev in /app)\u001b[0m';
    expect(stripAnsi(colored)).not.toContain('\u001b');

    const startSig = detectSpringRuntimeSignal(colored);
    expect(startSig).toMatchObject({
      isSpringSignature: true,
      appClass: 'DemoApp',
      javaVersion: '21.0.4',
      pid: 42100,
    });

    const portSig = detectSpringRuntimeSignal(
      'Tomcat started on port 8081 (http) with context path \'/api\''
    );
    expect(portSig).toMatchObject({
      port: 8081,
      scheme: 'http',
      contextPath: '/api',
    });

    const profSig = detectSpringRuntimeSignal(
      'The following 2 profiles are active: "dev", "local"'
    );
    expect(profSig?.activeProfiles).toEqual(['dev', 'local']);
  });

  it('parses multi-line Spring logs and attaches stack trace lines', () => {
    const parser = new SpringLogStreamParser(['com.example']);
    const res = parser.parseLines([
      '2026-01-01T12:00:01.100Z  INFO 1234 --- [main] com.example.App : Started App in 1.4 seconds',
      '2026-01-01T12:00:02.200Z ERROR 1234 --- [http-nio-8080-exec-1] com.example.OrderController : Request failed',
      'java.lang.NullPointerException: Cannot invoke "String.length()" because "sku" is null',
      '\tat com.example.OrderService.validate(OrderService.java:42)',
      '\tat org.springframework.web.servlet.FrameworkServlet.service(FrameworkServlet.java:885)',
    ]);

    expect(res.added).toHaveLength(2);
    expect(res.added[1].level).toBe('ERROR');
    expect(res.added[1].stackFrames.length).toBeGreaterThanOrEqual(2);
    expect(res.added[1].stackFrames[0].isAppFrame).toBe(true);
  });
});

describe('stackTraceAnalyzer', () => {
  it('identifies root cause, blame frame, and matched @ExceptionHandler', () => {
    const trace = `
org.springframework.web.util.NestedServletException: Request processing failed
\tat org.springframework.web.servlet.FrameworkServlet.processRequest(FrameworkServlet.java:1014)
Caused by: java.lang.IllegalArgumentException: Invalid order quantity: -5
\tat com.example.orders.OrderService.createOrder(OrderService.java:88)
\tat com.example.orders.OrderController.create(OrderController.java:31)
\tat java.base/jdk.internal.reflect.DirectMethodHandleAccessor.invoke(DirectMethodHandleAccessor.java:103)
`;
    const analyzed = analyzeStackTrace(
      trace,
      ['com.example'],
      [
        {
          adviceClass: 'GlobalErrorAdvice',
          isRestAdvice: true,
          methodName: 'handleIllegalArg',
          handledExceptions: ['IllegalArgumentException'],
          httpStatus: 'BAD_REQUEST',
          returnsProblemDetail: true,
          uri: mockUri('/ws/GlobalErrorAdvice.java'),
          line: 15,
        },
      ]
    );

    expect(analyzed.ok).toBe(true);
    expect(analyzed.rootCause?.simpleException).toBe('IllegalArgumentException');
    expect(analyzed.blameFrame?.simpleClass).toBe('OrderService');
    expect(analyzed.matchedErrorHandlers).toHaveLength(1);
    expect(analyzed.matchedErrorHandlers[0].adviceClass).toBe('GlobalErrorAdvice');
  });
});
