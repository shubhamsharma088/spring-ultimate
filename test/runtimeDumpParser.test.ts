import { describe, expect, it } from 'vitest';
import { parseJfrJsonLockEvents, parseJstackLockDump } from '../src/locks/runtimeDumpParser';

describe('runtimeDumpParser', () => {
  it('parses jstack / jcmd Thread.print -l dumps into RuntimeLockObservation[]', () => {
    const dump = `
"http-nio-8080-exec-1" #21 daemon prio=5 os_prio=31 tid=0x000001 nid=0x1 runnable
   java.lang.Thread.State: RUNNABLE
\tat com.acme.OrderService.process(OrderService.java:42)
\t- locked <0x000000076b2c1234> (a java.lang.Object)

"http-nio-8080-exec-2" #22 daemon prio=5 os_prio=31 tid=0x000002 nid=0x2 waiting for monitor entry
   java.lang.Thread.State: BLOCKED (on object monitor)
\tat com.acme.OrderService.process(OrderService.java:42)
\t- waiting to lock <0x000000076b2c1234> (a java.lang.Object)

"http-nio-8080-exec-3" #23 daemon prio=5 os_prio=31 tid=0x000003 nid=0x3 waiting for monitor entry
   java.lang.Thread.State: BLOCKED (on object monitor)
\tat com.acme.OrderService.process(OrderService.java:42)
\t- waiting to lock <0x000000076b2c1234> (a java.lang.Object)
`;

    const obs = parseJstackLockDump(dump, 12345);
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({
      source: 'jstack',
      monitorId: '0x000000076b2c1234',
      objectType: 'java.lang.Object',
      ownerThread: 'http-nio-8080-exec-1',
      className: 'com.acme.OrderService',
      methodName: 'process',
      lineNumber: 42,
      contentionCount: 2,
      observedAt: 12345,
    });
    expect(obs[0].blockedThreads).toEqual(['http-nio-8080-exec-2', 'http-nio-8080-exec-3']);
  });

  it('parses and aggregates JFR JSON jdk.JavaMonitorEnter and jdk.JavaMonitorWait events', () => {
    const jfrJson = JSON.stringify({
      recording: {
        events: [
          {
            type: 'jdk.JavaMonitorEnter',
            values: {
              duration: 'PT0.05S',
              eventThread: { javaName: 'worker-2' },
              previousOwner: { javaName: 'worker-1' },
              monitorClass: { name: 'java/lang/Object' },
              address: 0x76b2c1234,
              stackTrace: {
                frames: [
                  {
                    method: { type: { name: 'com/acme/Cache' }, name: 'refresh' },
                    lineNumber: 18,
                  },
                ],
              },
            },
          },
          {
            type: 'jdk.JavaMonitorEnter',
            values: {
              duration: 25_000_000,
              eventThread: { javaName: 'worker-3' },
              previousOwner: { javaName: 'worker-1' },
              monitorClass: { name: 'java/lang/Object' },
              address: 0x76b2c1234,
              stackTrace: {
                frames: [
                  {
                    method: { type: { name: 'com/acme/Cache' }, name: 'refresh' },
                    lineNumber: 18,
                  },
                ],
              },
            },
          },
          {
            type: 'jdk.JavaMonitorWait',
            values: {
              duration: 'PT0.2S',
              eventThread: { javaName: 'worker-4' },
              monitorClass: { name: 'com/acme/Queue' },
              stackTrace: {
                frames: [
                  {
                    method: { type: { name: 'com/acme/Queue' }, name: 'take' },
                    lineNumber: 64,
                  },
                ],
              },
            },
          },
          {
            type: 'jdk.GarbageCollection',
            values: {},
          },
        ],
      },
    });

    const obs = parseJfrJsonLockEvents(jfrJson, 999);
    expect(obs).toHaveLength(2);
    expect(obs[0]).toMatchObject({
      source: 'jfr',
      monitorId: '0x76b2c1234',
      objectType: 'java.lang.Object',
      ownerThread: 'worker-1',
      className: 'com.acme.Cache',
      methodName: 'refresh',
      lineNumber: 18,
      contentionCount: 2,
      totalWaitMs: 75,
      eventKind: 'jdk.JavaMonitorEnter',
    });
    expect(obs[0].blockedThreads).toEqual(['worker-2', 'worker-3']);

    expect(obs[1]).toMatchObject({
      source: 'jfr',
      monitorId: 'jfr:com.acme.Queue',
      className: 'com.acme.Queue',
      lineNumber: 64,
      eventKind: 'jdk.JavaMonitorWait',
      totalWaitMs: 200,
    });
  });

  it('handles empty and malformed dumps gracefully without throwing', () => {
    expect(parseJstackLockDump('')).toEqual([]);
    expect(parseJstackLockDump('random garbage\n- locked broken')).toEqual([]);
    expect(parseJfrJsonLockEvents('')).toEqual([]);
    expect(parseJfrJsonLockEvents('{not valid json')).toEqual([]);
    expect(parseJfrJsonLockEvents('{}')).toEqual([]);
  });

  it('parses jstack -l parking waiters and Locked ownable synchronizers', () => {
    const dump = `
"worker-1" #11 prio=5 tid=0x01 runnable
   java.lang.Thread.State: RUNNABLE
\tat com.acme.Ledger.transfer(Ledger.java:55)

   Locked ownable synchronizers:
\t- <0x00000007a1b2c3d4> (a java.util.concurrent.locks.ReentrantLock$NonfairSync)

"worker-2" #12 prio=5 tid=0x02 waiting on condition
   java.lang.Thread.State: WAITING (parking)
\tat jdk.internal.misc.Unsafe.park(Native Method)
\t- parking to wait for  <0x00000007a1b2c3d4> (a java.util.concurrent.locks.ReentrantLock$NonfairSync)
\tat java.util.concurrent.locks.LockSupport.park(LockSupport.java:211)
\tat com.acme.Ledger.transfer(Ledger.java:42)

"worker-3" #13 prio=5 tid=0x03 waiting on condition
   java.lang.Thread.State: WAITING (parking)
\tat jdk.internal.misc.Unsafe.park(Native Method)
\t- parking to wait for  <0x00000007deadbeef> (a java.util.concurrent.Semaphore$NonfairSync)
\tat com.acme.Limiter.acquire(Limiter.java:19)
`;

    const obs = parseJstackLockDump(dump, 5000);
    const rlock = obs.find((o) => o.monitorId === '0x00000007a1b2c3d4' && o.ownerThread === 'worker-1');
    expect(rlock).toBeDefined();
    expect(rlock?.ownerKnown).toBe(true);
    expect(rlock?.blockedThreads).toContain('worker-2');

    const sem = obs.find((o) => o.monitorId === '0x00000007deadbeef');
    expect(sem).toBeDefined();
    expect(sem?.mechanism).toBe('park');
    expect(sem?.ownerThread).toBeUndefined();
    expect(sem?.ownerKnown).toBe(false);
    expect(sem?.blockedThreads).toEqual(['worker-3']);
  });

  it('parses JFR jdk.ThreadPark events and prefers the user frame over JDK park frames', () => {
    const jfrJson = JSON.stringify({
      recording: {
        events: [
          {
            type: 'jdk.ThreadPark',
            values: {
              duration: 'PT0.04S',
              eventThread: { javaName: 'http-1' },
              parkedClass: { name: 'java/util/concurrent/locks/ReentrantLock$NonfairSync' },
              address: 0x11223344,
              stackTrace: {
                frames: [
                  { method: { type: { name: 'jdk/internal/misc/Unsafe' }, name: 'park' }, lineNumber: -1 },
                  { method: { type: { name: 'java/util/concurrent/locks/LockSupport' }, name: 'park' }, lineNumber: 211 },
                  { method: { type: { name: 'com/acme/BalanceService' }, name: 'debit' }, lineNumber: 33 },
                ],
              },
            },
          },
        ],
      },
    });

    const obs = parseJfrJsonLockEvents(jfrJson, 777);
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({
      source: 'jfr',
      mechanism: 'park',
      monitorId: '0x11223344',
      objectType: 'java.util.concurrent.locks.ReentrantLock$NonfairSync',
      className: 'com.acme.BalanceService',
      methodName: 'debit',
      lineNumber: 33,
      ownerKnown: false,
      totalWaitMs: 40,
      contentionCount: 1,
      eventKind: 'jdk.ThreadPark',
    });
    expect(obs[0].ownerThread).toBeUndefined();
    expect(obs[0].blockedThreads).toEqual(['http-1']);
  });
});
