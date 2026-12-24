import type * as vscode from 'vscode';

export type ExecutorKind =
  | 'virtual'
  | 'threadPool'
  | 'scheduled'
  | 'springTaskExecutor'
  | 'structuredScope';

export interface ExecutorDef {
  name: string;
  kind: ExecutorKind;
  isVirtual: boolean;
  detail: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export type ThreadHopKind =
  | 'springAsync'
  | 'completableFuture'
  | 'executorDispatch'
  | 'virtualThread';

export interface ThreadHopDef {
  kind: ThreadHopKind;
  targetPool: string;
  usesCommonPool: boolean;
  label: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
  endCol: number;
}

export type LockKind =
  | 'synchronizedMethod'
  | 'synchronizedBlock'
  | 'reentrantLock'
  | 'semaphore'
  | 'latchOrBarrier'
  | 'synchronizedCollection';

export interface LockUsageDef {
  kind: LockKind;
  target: string;
  enclosingClass: string;
  hasBlockingNearby: boolean;
  uri: vscode.Uri;
  line: number;
}

export type ContextBoundaryKind =
  | 'transactional'
  | 'transactionalThreadHop'
  | 'threadLocal'
  | 'scopedValue';

export interface ContextBoundaryDef {
  kind: ContextBoundaryKind;
  label: string;
  detail: string;
  enclosingClass: string;
  uri: vscode.Uri;
  line: number;
}

export interface FileConcurrencyFacts {
  executors: ExecutorDef[];
  threadHops: ThreadHopDef[];
  locks: LockUsageDef[];
  contextBoundaries: ContextBoundaryDef[];
}

function stripLineComment(line: string): string {
  let inStr = false;
  let quote = '';
  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];
    if (inStr) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        inStr = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
    } else if (ch === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
}

function collectCallSnippet(lines: string[], startLine: number, maxLines = 8): string {
  let buf = '';
  let depth = 0;
  let started = false;
  for (let i = startLine; i < Math.min(lines.length, startLine + maxLines); i++) {
    const code = stripLineComment(lines[i]);
    buf += (i === startLine ? '' : ' ') + code.trim();
    for (const ch of code) {
      if (ch === '(') {
        depth++;
        started = true;
      } else if (ch === ')') {
        depth--;
        if (started && depth <= 0) return buf;
      }
    }
  }
  return buf;
}

function hasSecondTopLevelArg(callArgs: string): string | undefined {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let inStr = false;
  let quote = '';
  let commaIdx = -1;

  for (let i = 0; i < callArgs.length; i++) {
    const ch = callArgs[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      quote = ch;
      continue;
    }
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '{') brace++;
    else if (ch === '}') brace--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === ',' && paren === 0 && brace === 0 && bracket === 0) {
      commaIdx = i;
    }
  }
  if (commaIdx < 0) return undefined;
  const second = callArgs.slice(commaIdx + 1).trim();
  return second || undefined;
}

function extractParenInner(snippet: string, methodName: string): string {
  const idx = snippet.indexOf(methodName);
  if (idx < 0) return '';
  const open = snippet.indexOf('(', idx + methodName.length);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < snippet.length; i++) {
    if (snippet[i] === '(') depth++;
    else if (snippet[i] === ')') {
      depth--;
      if (depth === 0) return snippet.slice(open + 1, i);
    }
  }
  return snippet.slice(open + 1);
}

export function parseConcurrencyFacts(uri: vscode.Uri, content: string): FileConcurrencyFacts {
  const executors: ExecutorDef[] = [];
  const threadHops: ThreadHopDef[] = [];
  const locks: LockUsageDef[] = [];
  const contextBoundaries: ContextBoundaryDef[] = [];

  const lines = content.split(/\r?\n/);
  let inBlockComment = false;
  const fileBaseClass = uri.fsPath.split(/[/\\]/).pop()?.replace(/\.(java|kt)$/, '') || 'Unknown';
  let currentClass = fileBaseClass;
  let braceDepth = 0;
  let classIsTransactional = false;
  let methodTransactionalDepth = -1;
  let pendingTransactionalLine = -1;
  const knownExecutors = new Set<string>();

  // Pre-scan for executor field names so dispatch calls like `scatterExecutor.submit(...)` resolve cleanly
  for (const raw of lines) {
    const fm = raw.match(
      /\b(?:ExecutorService|ScheduledExecutorService|ThreadPoolExecutor|ThreadPoolTaskExecutor|TaskExecutor|Executor|SimpleAsyncTaskExecutor)\s+(\w+)\b/
    );
    if (fm) knownExecutors.add(fm[1]);
    const ktm = raw.match(
      /\b(?:val|var)\s+(\w+)\s*:\s*(?:ExecutorService|ScheduledExecutorService|ThreadPoolExecutor|ThreadPoolTaskExecutor|TaskExecutor|Executor)\b/
    );
    if (ktm) knownExecutors.add(ktm[1]);
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    let code = raw;

    if (inBlockComment) {
      const end = code.indexOf('*/');
      if (end < 0) continue;
      code = code.slice(end + 2);
      inBlockComment = false;
    }
    const startBlock = code.indexOf('/*');
    if (startBlock >= 0) {
      const endBlock = code.indexOf('*/', startBlock + 2);
      if (endBlock >= 0) {
        code = code.slice(0, startBlock) + code.slice(endBlock + 2);
      } else {
        code = code.slice(0, startBlock);
        inBlockComment = true;
      }
    }

    code = stripLineComment(code);
    const trimmed = code.trim();
    if (!trimmed) continue;

    // Track top-level class (braceDepth === 0) so inner records/helper classes stay attributed to their Spring bean
    if (braceDepth === 0) {
      const clsM = trimmed.match(/\b(?:class|interface|record|object)\s+(\w+)/);
      if (clsM && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
        currentClass = clsM[1];
        if (pendingTransactionalLine >= 0 && i - pendingTransactionalLine <= 4) {
          classIsTransactional = true;
          contextBoundaries.push({
            kind: 'transactional',
            label: `@Transactional class ${currentClass}`,
            detail: 'Class-level transaction boundary (ThreadLocal-bound)',
            enclosingClass: currentClass,
            uri,
            line: pendingTransactionalLine,
          });
          pendingTransactionalLine = -1;
        }
      }
    }

    // Track @Transactional annotations & ThreadLocal / ScopedValue state
    if (/@Transactional\b/.test(trimmed)) {
      pendingTransactionalLine = i;
      if (braceDepth >= 1) {
        methodTransactionalDepth = braceDepth;
        contextBoundaries.push({
          kind: 'transactional',
          label: `@Transactional method`,
          detail: 'Method runs inside a ThreadLocal-bound transaction',
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    }

    const tlM = trimmed.match(/\b(ThreadLocal|InheritableThreadLocal|ScopedValue)\s*<[^>]*>\s+(\w+)/);
    if (tlM) {
      const isScoped = tlM[1] === 'ScopedValue';
      contextBoundaries.push({
        kind: isScoped ? 'scopedValue' : 'threadLocal',
        label: `${tlM[1]} ${tlM[2]}`,
        detail: isScoped
          ? 'Immutable ScopedValue — virtual-thread safe & auto-inherited by StructuredTaskScope'
          : `${tlM[1]} — watch memory pooling/retention on virtual threads and non-propagation across executors`,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    // 1. Executors & Thread Pools
    if (/\bnew\s+ThreadPoolExecutor\s*\(/.test(trimmed)) {
      const snippet = collectCallSnippet(lines, i, 12);
      const varM = trimmed.match(/(\w+)\s*=\s*new\s+ThreadPoolExecutor/);
      const policyM = snippet.match(/\b(CallerRunsPolicy|AbortPolicy|DiscardPolicy|DiscardOldestPolicy)\b/);
      const inner = extractParenInner(snippet, 'ThreadPoolExecutor');
      const args = inner.split(',').map((s) => s.trim()).filter(Boolean);
      const sizing = args.length >= 2 ? `core=${args[0]}, max=${args[1]}` : 'custom pool';
      const detail = policyM ? `ThreadPoolExecutor (${sizing}, ${policyM[1]})` : `ThreadPoolExecutor (${sizing})`;
      const name = varM ? varM[1] : `${currentClass}.threadPool`;
      knownExecutors.add(name);
      executors.push({
        name,
        kind: 'threadPool',
        isVirtual: false,
        detail,
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    } else if (/\bExecutors\s*\.\s*(newVirtualThreadPerTaskExecutor|newThreadPerTaskExecutor)\s*\(/.test(trimmed)) {
      const varM = trimmed.match(/(\w+)\s*=\s*Executors\./);
      const name = varM ? varM[1] : `${currentClass}.virtualExecutor`;
      knownExecutors.add(name);
      executors.push({
        name,
        kind: 'virtual',
        isVirtual: true,
        detail: 'Virtual Thread Per-Task Executor (unbounded virtual threads)',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    } else if (
      /\bExecutors\s*\.\s*(newFixedThreadPool|newCachedThreadPool|newSingleThreadExecutor|newScheduledThreadPool|newSingleThreadScheduledExecutor|newWorkStealingPool)\s*\(/.test(
        trimmed
      )
    ) {
      const m = trimmed.match(
        /\bExecutors\s*\.\s*(newFixedThreadPool|newCachedThreadPool|newSingleThreadExecutor|newScheduledThreadPool|newSingleThreadScheduledExecutor|newWorkStealingPool)\s*\(([^)]*)/
      );
      if (m) {
        const factory = m[1];
        const arg0 = m[2].split(',')[0]?.trim();
        const varM = trimmed.match(/(\w+)\s*=\s*Executors\./);
        const name = varM ? varM[1] : `${currentClass}.${factory.replace(/^new/, '')}`;
        knownExecutors.add(name);
        const isSched = factory.includes('Scheduled');
        executors.push({
          name,
          kind: isSched ? 'scheduled' : 'threadPool',
          isVirtual: false,
          detail: arg0 ? `Executors.${factory}(${arg0})` : `Executors.${factory}()`,
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    } else if (/\bnew\s+(ThreadPoolTaskExecutor|SimpleAsyncTaskExecutor|ThreadPoolTaskScheduler)\s*\(/.test(trimmed)) {
      const m = trimmed.match(/\bnew\s+(ThreadPoolTaskExecutor|SimpleAsyncTaskExecutor|ThreadPoolTaskScheduler)\s*\(/);
      if (m) {
        const kindWord = m[1];
        const lookAhead = lines.slice(i, Math.min(lines.length, i + 12)).join('\n');
        const isVirtual = /setVirtualThreads\s*\(\s*true\s*\)/.test(lookAhead);
        const varM = trimmed.match(/(\w+)\s*=\s*new\s+/);
        const name = varM ? varM[1] : `${currentClass}.${kindWord}`;
        knownExecutors.add(name);
        executors.push({
          name,
          kind: kindWord.includes('Scheduler') ? 'scheduled' : isVirtual ? 'virtual' : 'springTaskExecutor',
          isVirtual,
          detail: isVirtual ? `${kindWord} (virtual threads enabled)` : `Spring ${kindWord}`,
          enclosingClass: currentClass,
          uri,
          line: i,
        });
      }
    } else if (/\bStructuredTaskScope\b/.test(trimmed) && /\b(new\s+StructuredTaskScope|StructuredTaskScope\.open)\b/.test(trimmed)) {
      executors.push({
        name: `${currentClass}.structuredScope`,
        kind: 'structuredScope',
        isVirtual: true,
        detail: 'JDK StructuredTaskScope (virtual thread structured concurrency)',
        enclosingClass: currentClass,
        uri,
        line: i,
      });
    }

    const prevHopCount = threadHops.length;
    // 2. Thread Hops / Async Dispatch
    const asyncAnn = trimmed.match(/@Async(?:\s*\(\s*(?:value\s*=\s*)?"([^"]+)"\s*\))?/);
    if (asyncAnn) {
      const pool = asyncAnn[1] || 'applicationTaskExecutor';
      threadHops.push({
        kind: 'springAsync',
        targetPool: pool,
        usesCommonPool: false,
        label: `@Async → ${pool}`,
        enclosingClass: currentClass,
        uri,
        line: i,
        endCol: raw.indexOf('@Async') + asyncAnn[0].length,
      });
    }

    const cfM = trimmed.match(/\bCompletableFuture\s*\.\s*(supplyAsync|runAsync)\s*\(/);
    if (cfM) {
      const snippet = collectCallSnippet(lines, i, 12);
      const inner = extractParenInner(snippet, cfM[1]);
      const execArg = hasSecondTopLevelArg(inner);
      const targetPool = execArg ? execArg.replace(/\s+/g, ' ').slice(0, 32) : 'ForkJoinPool.commonPool()';
      const idx = raw.indexOf(cfM[1]);
      threadHops.push({
        kind: 'completableFuture',
        targetPool,
        usesCommonPool: !execArg,
        label: `CompletableFuture.${cfM[1]} → ${targetPool}`,
        enclosingClass: currentClass,
        uri,
        line: i,
        endCol: idx >= 0 ? idx + cfM[1].length + 1 : raw.length,
      });
    }

    const vtStartM = trimmed.match(/\bThread\s*\.\s*(?:startVirtualThread|ofVirtual\s*\(\s*\)\s*(?:\.[^;]+)?\.start)\s*\(/);
    if (vtStartM) {
      threadHops.push({
        kind: 'virtualThread',
        targetPool: 'VirtualThread',
        usesCommonPool: false,
        label: 'Spawns Virtual Thread',
        enclosingClass: currentClass,
        uri,
        line: i,
        endCol: raw.length,
      });
    }

    const dispatchM = trimmed.match(/\b(\w+)\s*\.\s*(submit|execute|schedule|scheduleAtFixedRate|scheduleWithFixedDelay)\s*\(/);
    if (dispatchM) {
      const target = dispatchM[1];
      const method = dispatchM[2];
      if (
        knownExecutors.has(target) ||
        /(?:Executor|Pool|Scheduler|Worker)$/i.test(target)
      ) {
        const idx = raw.indexOf(dispatchM[0]);
        threadHops.push({
          kind: 'executorDispatch',
          targetPool: target,
          usesCommonPool: false,
          label: `${target}.${method}()`,
          enclosingClass: currentClass,
          uri,
          line: i,
          endCol: idx >= 0 ? idx + dispatchM[0].length : raw.length,
        });
      }
    }

    // Detect @Transactional -> thread hop context-loss crossings
    if (threadHops.length > prevHopCount && (classIsTransactional || methodTransactionalDepth >= 0)) {
      for (let hIdx = prevHopCount; hIdx < threadHops.length; hIdx++) {
        const hop = threadHops[hIdx];
        contextBoundaries.push({
          kind: 'transactionalThreadHop',
          label: `@Transactional → ${hop.label}`,
          detail:
            'Thread hop inside @Transactional scope: Spring ThreadLocal transaction & SecurityContext will NOT propagate to the target thread.',
          enclosingClass: currentClass,
          uri,
          line: hop.line,
        });
      }
    }

    // 3. Locks & Synchronization
    const BLOCKING_CALL_RE =
      /\b(Thread\.sleep|TimeUnit\.\w+\.sleep|\.join\s*\(|CompletableFuture|Future\.get|\.get\s*\([^,)]+,\s*TimeUnit|RestClient|WebClient|HttpClient|JdbcTemplate|\.await\s*\(|\.acquire\s*\(|Socket|HttpURLConnection)\b/;
    const syncMethodM = trimmed.match(
      /^(?:(?:public|protected|private|static|final)\s+)*synchronized\s+(?:[\w.<>,\[\]?\s]+?)\s+(\w+)\s*\(/
    );
    if (syncMethodM) {
      const lookAhead = lines.slice(i, Math.min(lines.length, i + 30)).join('\n');
      const hasBlockingNearby = BLOCKING_CALL_RE.test(lookAhead);
      locks.push({
        kind: 'synchronizedMethod',
        target: `${syncMethodM[1]}() [monitor: this]`,
        enclosingClass: currentClass,
        hasBlockingNearby,
        uri,
        line: i,
      });
    } else {
      const syncBlockM = trimmed.match(/\bsynchronized\s*\(\s*([^)]+)\s*\)/);
      if (syncBlockM) {
        const lookAhead = lines.slice(i, Math.min(lines.length, i + 25)).join('\n');
        const hasBlockingNearby = BLOCKING_CALL_RE.test(lookAhead);
        locks.push({
          kind: 'synchronizedBlock',
          target: `synchronized(${syncBlockM[1].trim()})`,
          enclosingClass: currentClass,
          hasBlockingNearby,
          uri,
          line: i,
        });
      }
    }

    if (/\bnew\s+(ReentrantLock|ReentrantReadWriteLock|StampedLock)\s*\(/.test(trimmed)) {
      const m = trimmed.match(/\bnew\s+(ReentrantLock|ReentrantReadWriteLock|StampedLock)\s*\(/);
      if (m) {
        locks.push({
          kind: 'reentrantLock',
          target: m[1],
          enclosingClass: currentClass,
          hasBlockingNearby: false,
          uri,
          line: i,
        });
      }
    } else if (/\bnew\s+Semaphore\s*\(([^)]*)\)/.test(trimmed)) {
      const m = trimmed.match(/\bnew\s+Semaphore\s*\(([^)]*)\)/);
      locks.push({
        kind: 'semaphore',
        target: `Semaphore(${m?.[1]?.trim() || ''})`,
        enclosingClass: currentClass,
        hasBlockingNearby: false,
        uri,
        line: i,
      });
    } else if (/\bnew\s+(CountDownLatch|CyclicBarrier|Phaser)\s*\(/.test(trimmed)) {
      const m = trimmed.match(/\bnew\s+(CountDownLatch|CyclicBarrier|Phaser)\s*\(/);
      if (m) {
        locks.push({
          kind: 'latchOrBarrier',
          target: m[1],
          enclosingClass: currentClass,
          hasBlockingNearby: false,
          uri,
          line: i,
        });
      }
    } else if (/\bCollections\s*\.\s*synchronized(List|Map|Set|Collection)\s*\(/.test(trimmed)) {
      const m = trimmed.match(/\bCollections\s*\.\s*(synchronized\w+)\s*\(/);
      if (m) {
        locks.push({
          kind: 'synchronizedCollection',
          target: `Collections.${m[1]}`,
          enclosingClass: currentClass,
          hasBlockingNearby: false,
          uri,
          line: i,
        });
      }
    }

    for (const ch of trimmed) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1);
        if (methodTransactionalDepth >= 0 && braceDepth <= methodTransactionalDepth) {
          methodTransactionalDepth = -1;
        }
      }
    }
  }

  return { executors, threadHops, locks, contextBoundaries };
}
