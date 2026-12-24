import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { classifyThreadActivity, parseThreadDumpFile } from '../src/actuator/threadInspector';

describe('threadInspector semantic activity & diagnostics', () => {
  it('classifies RUNNABLE I/O vs CPU, ReentrantLock contention, DB pool wait, and idle pool workers', () => {
    expect(
      classifyThreadActivity(
        'RUNNABLE',
        'http',
        ['java.net.SocketInputStream.socketRead0(Native Method)', 'com.example.OrderClient.call(OrderClient.java:42)'],
        true
      )
    ).toBe('io-wait');

    expect(
      classifyThreadActivity(
        'RUNNABLE',
        'http',
        ['com.example.PricingEngine.calculate(PricingEngine.java:88)'],
        true
      )
    ).toBe('active-cpu');

    expect(
      classifyThreadActivity(
        'WAITING',
        'http',
        [
          'jdk.internal.misc.Unsafe.park(Native Method)',
          'java.util.concurrent.locks.AbstractQueuedSynchronizer.acquire(AbstractQueuedSynchronizer.java:754)',
          'java.util.concurrent.locks.ReentrantLock.lock(ReentrantLock.java:322)',
          'com.example.CacheService.refresh(CacheService.java:30)',
        ],
        true
      )
    ).toBe('lock-wait');

    expect(
      classifyThreadActivity(
        'TIMED_WAITING',
        'http',
        ['com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:181)', 'com.example.OrderRepo.find(OrderRepo.java:14)'],
        true
      )
    ).toBe('db-pool-wait');

    expect(
      classifyThreadActivity(
        'WAITING',
        'http',
        ['java.util.concurrent.ThreadPoolExecutor.getTask(ThreadPoolExecutor.java:1070)'],
        false
      )
    ).toBe('idle-worker');
  });

  it('produces actionable diagnostics, HTTP utilization, and activity buckets from a thread dump file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'su-td-'));
    const dumpPath = path.join(tmpDir, 'sample-dump.json');
    try {
      const threads = [
        {
          threadId: 1,
          threadName: 'http-nio-8080-exec-1',
          threadState: 'RUNNABLE',
          daemon: true,
          stackTrace: [
            { className: 'java.net.SocketInputStream', methodName: 'socketRead0', fileName: 'SocketInputStream.java', lineNumber: -2 },
            { className: 'com.example.OrderController', methodName: 'list', fileName: 'OrderController.java', lineNumber: 22 },
          ],
        },
        {
          threadId: 2,
          threadName: 'http-nio-8080-exec-2',
          threadState: 'TIMED_WAITING',
          daemon: true,
          stackTrace: [
            { className: 'com.zaxxer.hikari.pool.HikariPool', methodName: 'getConnection', fileName: 'HikariPool.java', lineNumber: 181 },
            { className: 'com.example.OrderService', methodName: 'save', fileName: 'OrderService.java', lineNumber: 55 },
          ],
        },
        {
          threadId: 3,
          threadName: 'http-nio-8080-exec-3',
          threadState: 'BLOCKED',
          daemon: true,
          lockName: 'com.example.InventoryLock@1a2b',
          lockOwnerName: 'http-nio-8080-exec-1',
          stackTrace: [
            { className: 'com.example.InventoryService', methodName: 'reserve', fileName: 'InventoryService.java', lineNumber: 40 },
          ],
        },
        {
          threadId: 4,
          threadName: 'http-nio-8080-exec-4',
          threadState: 'WAITING',
          daemon: true,
          stackTrace: [
            { className: 'java.util.concurrent.ThreadPoolExecutor', methodName: 'getTask', fileName: 'ThreadPoolExecutor.java', lineNumber: 1070 },
          ],
        },
      ];
      fs.writeFileSync(dumpPath, JSON.stringify({ threads }), 'utf8');

      const radar = parseThreadDumpFile(dumpPath, ['com.example']);
      expect(radar.online).toBe(true);
      expect(radar.httpPoolUtilization).toEqual({ active: 3, idle: 1, total: 4, busyPct: 75 });
      expect(radar.topBlockers?.[0]).toMatchObject({
        ownerThread: 'http-nio-8080-exec-1',
        blockedCount: 1,
      });
      expect(radar.activities?.some((a) => a.kind === 'db-pool-wait' && a.count === 1)).toBe(true);
      expect(radar.activities?.some((a) => a.kind === 'io-wait' && a.count === 1)).toBe(true);
      expect(radar.diagnostics?.some((d) => /DB connections/i.test(d.title))).toBe(true);
      expect(radar.diagnostics?.some((d) => /blocking 1 thread/i.test(d.title))).toBe(true);
      expect(radar.diagnostics?.some((d) => /HTTP worker pool 75% saturated/i.test(d.title))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
