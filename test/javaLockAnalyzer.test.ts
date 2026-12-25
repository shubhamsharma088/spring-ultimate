import { describe, expect, it } from 'vitest';
import { analyzeJavaLocks, correlateLocks } from '../src/locks/javaLockAnalyzer';
import { RuntimeLockObservation } from '../src/locks/types';

describe('javaLockAnalyzer', () => {
  it('resolves instance and static synchronized methods with appropriate warnings', () => {
    const src = `
package com.acme;

public class OrderService {
  public synchronized void update() {}
  public static synchronized void reset() {}
}
`;
    const result = analyzeJavaLocks('file:///OrderService.java', src);
    expect(result.sites).toHaveLength(2);

    const inst = result.sites[0];
    expect(inst.kind).toBe('instance-method');
    expect(inst.targetLabel).toBe('this');
    expect(inst.symbolId).toBe('com.acme.OrderService#this');
    expect(inst.scope).toBe('instance');
    expect(inst.warnings.some((w) => w.code === 'this-lock')).toBe(true);

    const stat = result.sites[1];
    expect(stat.kind).toBe('static-method');
    expect(stat.targetLabel).toBe('OrderService.class');
    expect(stat.symbolId).toBe('com.acme.OrderService.class');
    expect(stat.scope).toBe('class');
    expect(stat.warnings.some((w) => w.code === 'class-lock')).toBe(true);
  });

  it('handles inner classes, anonymous classes, and Outer.this resolution', () => {
    const src = `
package com.acme;

public class Outer {
  private final Object outerLock = new Object();

  class Inner {
    void work() {
      synchronized (Outer.this) {
        Runnable r = new Runnable() {
          public void run() {
            synchronized (outerLock) {}
          }
        };
      }
    }
  }
}
`;
    const result = analyzeJavaLocks('file:///Outer.java', src);
    expect(result.sites).toHaveLength(2);

    const outerThis = result.sites[0];
    expect(outerThis.targetLabel).toBe('Outer.this');
    expect(outerThis.symbolId).toBe('com.acme.Outer#this');
    expect(outerThis.enclosingType).toBe('com.acme.Outer.Inner');
    expect(outerThis.warnings.some((w) => w.code === 'this-lock')).toBe(true);

    const anonLock = result.sites[1];
    expect(anonLock.targetLabel).toBe('outerLock');
    expect(anonLock.symbolId).toBe('com.acme.Outer#outerLock');
    expect(anonLock.enclosingType).toContain('Runnable$anon');
    expect(anonLock.isFinalTarget).toBe(true);
  });

  it('distinguishes final, constructor-initialized, non-final, and reassigned lock fields', () => {
    const src = `
package com.acme;

public class LockFields {
  private final Object goodLock = new Object();
  private final Object ctorLock;
  private Object mutableLock = new Object();
  private Object reassignedLock = new Object();

  public LockFields() {
    this.ctorLock = new Object();
  }

  public void run() {
    synchronized (goodLock) {}
    synchronized (ctorLock) {}
    synchronized (mutableLock) {}
    reassignedLock = new Object();
    synchronized (reassignedLock) {}
  }
}
`;
    const result = analyzeJavaLocks('file:///LockFields.java', src);
    const byLabel = new Map(result.sites.map((s) => [s.targetLabel, s]));

    expect(byLabel.get('goodLock')?.isFinalTarget).toBe(true);
    expect(byLabel.get('goodLock')?.warnings).toHaveLength(0);

    expect(byLabel.get('ctorLock')?.isFinalTarget).toBe(true);
    expect(byLabel.get('ctorLock')?.warnings).toHaveLength(0);

    const mutable = byLabel.get('mutableLock')!;
    expect(mutable.warnings.some((w) => w.code === 'non-final-field')).toBe(true);
    expect(mutable.warnings.some((w) => w.code === 'reassigned-lock')).toBe(false);

    const reassigned = byLabel.get('reassignedLock')!;
    expect(reassigned.isFinalTarget).toBe(false);
    expect(reassigned.warnings.some((w) => w.code === 'reassigned-lock')).toBe(true);
  });

  it('warns on String literals, String vars, boxed primitives, and fresh local objects', () => {
    const src = `
package com.acme;

public class BadLocks {
  private final String strField = "abc";
  private final Integer intField = 1;

  public void test() {
    var localStr = "lit";
    Object fresh = new Object();
    synchronized ("GLOBAL_KEY") {}
    synchronized (strField) {}
    synchronized (localStr) {}
    synchronized (intField) {}
    synchronized (Integer.valueOf(5)) {}
    synchronized (Boolean.TRUE) {}
    synchronized (fresh) {}
    synchronized (new Object()) {}
  }
}
`;
    const result = analyzeJavaLocks('file:///BadLocks.java', src);
    const codes = (label: string) =>
      result.sites.find((s) => s.targetLabel === label)?.warnings.map((w) => w.code) ?? [];

    expect(codes('"GLOBAL_KEY"')).toContain('string-literal-lock');
    expect(codes('strField')).toContain('string-literal-lock');
    expect(codes('localStr')).toContain('string-literal-lock');
    expect(codes('intField')).toContain('boxed-primitive-lock');
    expect(codes('Integer.valueOf(5)')).toContain('boxed-primitive-lock');
    expect(codes('Boolean.TRUE')).toContain('boxed-primitive-lock');
    expect(codes('fresh')).toContain('local-variable-lock');
    expect(codes('new Object()')).toContain('local-variable-lock');
  });

  it('detects nested synchronized lock-order inversions in the same class', () => {
    const src = `
package com.acme;

public class DeadlockRisk {
  private final Object lockA = new Object();
  private final Object lockB = new Object();

  public void first() {
    synchronized (lockA) {
      synchronized (lockB) {}
    }
  }

  public void second() {
    synchronized (lockB) {
      synchronized (lockA) {}
    }
  }

  public void reentrant() {
    synchronized (lockA) {
      synchronized (lockA) {}
    }
  }
}
`;
    const result = analyzeJavaLocks('file:///DeadlockRisk.java', src);
    expect(result.inversions).toHaveLength(1);
    const invertedSites = result.sites.filter((s) =>
      s.warnings.some((w) => w.code === 'lock-order-inversion')
    );
    expect(invertedSites.length).toBeGreaterThanOrEqual(2);
  });

  it('ignores synchronized inside comments, strings, and text blocks', () => {
    const src = `
public class Clean {
  // synchronized (this) {}
  /* synchronized (Clean.class) {} */
  String s = "synchronized (s) {}";
  String t = """
      synchronized (t) {}
      """;
}
`;
    const result = analyzeJavaLocks('file:///Clean.java', src);
    expect(result.sites).toHaveLength(0);
  });

  it('correlates static sites and runtime observations without conflating them, including stale lines', () => {
    const src = `package com.acme;
public class Worker {
  private final Object lock = new Object();
  public void process() {
    synchronized (lock) {
      doWork();
    }
  }
}`;
    const staticRes = analyzeJavaLocks('file:///Worker.java', src);
    const runtime: RuntimeLockObservation[] = [
      {
        source: 'jstack',
        monitorId: '0x76b2c1234',
        objectType: 'java.lang.Object',
        ownerThread: 'worker-1',
        blockedThreads: ['worker-2', 'worker-3'],
        className: 'com.acme.Worker',
        methodName: 'process',
        lineNumber: 5, // exact synchronized line
        contentionCount: 2,
        observedAt: 1000,
      },
      {
        source: 'jfr',
        monitorId: '0x76b2c9999',
        objectType: 'java.lang.Object',
        blockedThreads: ['worker-4'],
        className: 'com.acme.Worker',
        methodName: 'process',
        lineNumber: 99, // shifted/stale line in same method
        contentionCount: 5,
        observedAt: 2000,
      },
    ];

    const correlated = correlateLocks(staticRes.sites, runtime);
    expect(correlated).toHaveLength(1);
    expect(correlated[0].staticSite?.targetLabel).toBe('lock');
    expect(correlated[0].runtimeObservations).toHaveLength(2);
    expect(correlated[0].isStaleLineMatch).toBe(true);
    // Static site remains unmutated
    expect(correlated[0].staticSite?.resolvedBy).toBe('ast');
  });

  it('analyzes ReentrantLock finally-unlock pairing, non-final fields, and fresh local locks', () => {
    const src = `
package com.acme;
import java.util.concurrent.locks.ReentrantLock;

public class ReentrantDemo {
  private final ReentrantLock good = new ReentrantLock();
  private final ReentrantLock leaky = new ReentrantLock();

  public void safeMethod() {
    good.lock();
    try {
      doWork();
    } finally {
      good.unlock();
    }
  }

  public void leakyMethod() {
    leaky.lock();
    doWork();
  }

  public void tryLockMethod() {
    ReentrantLock local = new ReentrantLock();
    if (local.tryLock()) {
      try {
        doWork();
      } finally {
        local.unlock();
      }
    }
  }
}
`;
    const result = analyzeJavaLocks('file:///ReentrantDemo.java', src);
    const goodSite = result.sites.find((s) => s.targetLabel === 'good.lock()')!;
    expect(goodSite.kind).toBe('reentrant-lock');
    expect(goodSite.mechanism).toBe('aqs-lock');
    expect(goodSite.warnings).toHaveLength(0);

    const leakySite = result.sites.find((s) => s.targetLabel === 'leaky.lock()')!;
    expect(leakySite.warnings.some((w) => w.code === 'missing-unlock-finally')).toBe(true);

    const localSite = result.sites.find((s) => s.targetLabel === 'local.tryLock()')!;
    expect(localSite.warnings.some((w) => w.code === 'local-variable-lock')).toBe(true);
    expect(localSite.warnings.some((w) => w.code === 'missing-unlock-finally')).toBe(false);
  });

  it('detects ReentrantReadWriteLock read-to-write upgrade deadlocks including aliased views', () => {
    const src = `
package com.acme;
import java.util.concurrent.locks.Lock;
import java.util.concurrent.locks.ReentrantReadWriteLock;

public class RwDemo {
  private final ReentrantReadWriteLock rw = new ReentrantReadWriteLock();

  public void upgrade() {
    Lock rl = rw.readLock();
    rl.lock();
    try {
      rw.writeLock().lock();
      try {
        mutate();
      } finally {
        rw.writeLock().unlock();
      }
    } finally {
      rl.unlock();
    }
  }
}
`;
    const result = analyzeJavaLocks('file:///RwDemo.java', src);
    const readSite = result.sites.find((s) => s.targetLabel === 'rl.lock()')!;
    const writeSite = result.sites.find((s) => s.targetLabel === 'rw.writeLock().lock()')!;

    expect(readSite.kind).toBe('read-lock');
    expect(readSite.symbolId).toBe('com.acme.RwDemo#rw');
    expect(writeSite.kind).toBe('write-lock');
    expect(writeSite.symbolId).toBe('com.acme.RwDemo#rw');
    expect(writeSite.warnings.some((w) => w.code === 'rw-lock-upgrade')).toBe(true);
  });

  it('validates StampedLock stamp unlock and non-reentrancy, plus sequential blocks', () => {
    const src = `
package com.acme;
import java.util.concurrent.locks.StampedLock;

public class StampDemo {
  private final StampedLock sl = new StampedLock();

  public void sequentialOk() {
    long s1 = sl.readLock();
    try {
      read();
    } finally {
      sl.unlockRead(s1);
    }
    long s2 = sl.writeLock();
    try {
      write();
    } finally {
      sl.unlockWrite(s2);
    }
  }

  public void badReentrant() {
    long a = sl.writeLock();
    try {
      long b = sl.readLock();
      try {
        read();
      } finally {
        sl.unlockRead(b);
      }
    } finally {
      sl.unlockWrite(a);
    }
  }

  public void missingUnlock() {
    long stamp = sl.writeLock();
    mutate();
  }
}
`;
    const result = analyzeJavaLocks('file:///StampDemo.java', src);
    const seqSites = result.sites.filter((s) => s.enclosingMethod === 'sequentialOk');
    expect(seqSites).toHaveLength(2);
    expect(seqSites.every((s) => s.warnings.length === 0)).toBe(true);

    const reentSites = result.sites.filter((s) => s.enclosingMethod === 'badReentrant');
    expect(reentSites.some((s) => s.warnings.some((w) => w.code === 'non-reentrant-lock'))).toBe(true);

    const missingSites = result.sites.filter((s) => s.enclosingMethod === 'missingUnlock');
    expect(missingSites[0].warnings.some((w) => w.code === 'missing-stamp-unlock')).toBe(true);
  });

  it('tracks Semaphore, CountDownLatch, and Condition held/unheld paired locks', () => {
    const src = `
package com.acme;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Semaphore;
import java.util.concurrent.locks.Condition;
import java.util.concurrent.locks.ReentrantLock;

public class SyncDemo {
  private final ReentrantLock lock = new ReentrantLock();
  private final Condition notEmpty = lock.newCondition();
  private final Semaphore sem = new Semaphore(4);
  private final CountDownLatch latch = new CountDownLatch(1);

  public void awaitWithLock() throws InterruptedException {
    lock.lock();
    try {
      notEmpty.await();
    } finally {
      lock.unlock();
    }
  }

  public void signalWithoutLock() {
    notEmpty.signalAll();
  }

  public void useSyncs() throws InterruptedException {
    sem.acquire();
    latch.await();
  }
}
`;
    const result = analyzeJavaLocks('file:///SyncDemo.java', src);
    const awaitOk = result.sites.find((s) => s.targetLabel === 'notEmpty.await()')!;
    expect(awaitOk.kind).toBe('condition');
    expect(awaitOk.warnings.some((w) => w.code === 'condition-outside-lock')).toBe(false);

    const signalBad = result.sites.find((s) => s.targetLabel === 'notEmpty.signalAll()')!;
    expect(signalBad.warnings.some((w) => w.code === 'condition-outside-lock')).toBe(true);

    const semSite = result.sites.find((s) => s.targetLabel === 'sem.acquire()')!;
    expect(semSite.kind).toBe('semaphore');
    expect(semSite.warnings.some((w) => w.code === 'missing-unlock-finally')).toBe(true);

    const latchSite = result.sites.find((s) => s.targetLabel === 'latch.await()')!;
    expect(latchSite.kind).toBe('latch-barrier');
    expect(latchSite.warnings).toHaveLength(0);
  });

  it('detects mixed synchronized and ReentrantLock lock-order inversions', () => {
    const src = `
package com.acme;
import java.util.concurrent.locks.ReentrantLock;

public class MixedOrder {
  private final Object monitor = new Object();
  private final ReentrantLock reLock = new ReentrantLock();

  public void pathOne() {
    synchronized (monitor) {
      reLock.lock();
      try {
        work();
      } finally {
        reLock.unlock();
      }
    }
  }

  public void pathTwo() {
    reLock.lock();
    try {
      synchronized (monitor) {
        work();
      }
    } finally {
      reLock.unlock();
    }
  }
}
`;
    const result = analyzeJavaLocks('file:///MixedOrder.java', src);
    expect(result.inversions).toHaveLength(1);
    const inverted = result.sites.filter((s) =>
      s.warnings.some((w) => w.code === 'lock-order-inversion')
    );
    expect(inverted.length).toBeGreaterThanOrEqual(2);
  });
});
