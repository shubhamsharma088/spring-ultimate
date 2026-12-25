/**
 * Live Java debug session correlation via `vscode.debug` and Debug Adapter Protocol (DAP).
 * Strictly emits `RuntimeLockObservation` records (`source: 'jdwp'`) and never mutates static sites.
 */

import * as vscode from 'vscode';
import { RuntimeLockObservation } from './types';
import { logger } from '../utils/logger';

interface DapThread {
  id: number;
  name: string;
}

interface DapStackFrame {
  id: number;
  name?: string;
  line?: number;
  source?: { name?: string; path?: string };
}

interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference?: number;
}

interface DapScope {
  name: string;
  variablesReference: number;
}

function isJavaDebugSession(session: vscode.DebugSession | undefined): session is vscode.DebugSession {
  if (!session) return false;
  return (session.type || '').toLowerCase() === 'java';
}

function inferClassNameFromSource(frame: DapStackFrame): string {
  const rawName = frame.name ?? '';
  // Java DAP frame names often look like `OrderService.process(int):42` or `com.acme.OrderService.process()`
  const paren = rawName.indexOf('(');
  const sig = paren >= 0 ? rawName.slice(0, paren) : rawName;
  const lastDot = sig.lastIndexOf('.');
  if (lastDot > 0) {
    return sig.slice(0, lastDot).trim();
  }
  const srcName = frame.source?.name ?? frame.source?.path?.split(/[\\/]/).pop() ?? '';
  return srcName.endsWith('.java') ? srcName.slice(0, -5) : srcName;
}

function inferMethodName(frame: DapStackFrame): string | undefined {
  const rawName = frame.name ?? '';
  const paren = rawName.indexOf('(');
  const sig = paren >= 0 ? rawName.slice(0, paren) : rawName;
  const lastDot = sig.lastIndexOf('.');
  return lastDot >= 0 ? sig.slice(lastDot + 1).trim() : sig.trim() || undefined;
}

function extractObjectIdentity(value: string): string | undefined {
  // java-debug often formats object values like `Object@12345 (id=42)` or `java.lang.Object@76b2c1234`
  const atIdx = value.indexOf('@');
  if (atIdx < 0) return undefined;
  const after = value.slice(atIdx + 1).trim();
  let end = 0;
  while (end < after.length) {
    const ch = after[end];
    if (
      (ch >= '0' && ch <= '9') ||
      (ch >= 'a' && ch <= 'f') ||
      (ch >= 'A' && ch <= 'F')
    ) {
      end++;
    } else {
      break;
    }
  }
  if (end === 0) return undefined;
  return `0x${after.slice(0, end)}`;
}

export class DebugLockCorrelator implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly _onDidUpdate = new vscode.EventEmitter<RuntimeLockObservation[]>();
  public readonly onDidUpdate = this._onDidUpdate.event;
  private activeObservations: RuntimeLockObservation[] = [];
  private enabled = false;
  private refreshSeq = 0;
  private trackerDisposable: vscode.Disposable | undefined;

  constructor() {
    this.disposables.push(
      this._onDidUpdate,
      vscode.debug.onDidChangeActiveDebugSession((session) => {
        if (!this.enabled) return;
        if (isJavaDebugSession(session)) {
          void this.captureFromSession(session);
        } else {
          this.clear();
        }
      }),
      vscode.debug.onDidTerminateDebugSession((session) => {
        if (isJavaDebugSession(session)) {
          this.clear();
        }
      }),
      vscode.debug.onDidChangeActiveStackItem((item) => {
        if (!this.enabled || !item) return;
        if (isJavaDebugSession(item.session)) {
          void this.captureFromSession(item.session, item.threadId);
        }
      })
    );
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.ensureTrackerRegistered();
      if (isJavaDebugSession(vscode.debug.activeDebugSession)) {
        void this.captureFromSession(vscode.debug.activeDebugSession);
      }
    } else {
      this.disposeTracker();
      this.clear();
    }
  }

  public getObservations(): RuntimeLockObservation[] {
    return this.activeObservations;
  }

  public clear(): void {
    if (this.activeObservations.length === 0) return;
    this.activeObservations = [];
    this._onDidUpdate.fire([]);
  }

  private ensureTrackerRegistered(): void {
    if (this.trackerDisposable) return;
    try {
      this.trackerDisposable = vscode.debug.registerDebugAdapterTrackerFactory('java', {
        createDebugAdapterTracker: (session) => ({
          onDidSendMessage: (msg: { type?: string; event?: string; body?: { threadId?: number } }) => {
            if (!this.enabled) return;
            if (msg?.type === 'event' && msg.event === 'stopped') {
              void this.captureFromSession(session, msg.body?.threadId);
            } else if (msg?.type === 'event' && msg.event === 'continued') {
              this.clear();
            }
          },
          onWillStopSession: () => {
            this.clear();
          },
        }),
      });
    } catch (err) {
      logger.debug('locks', 'Failed to register Java debug adapter tracker', err);
    }
  }

  private disposeTracker(): void {
    this.trackerDisposable?.dispose();
    this.trackerDisposable = undefined;
  }

  public async captureFromSession(
    session: vscode.DebugSession,
    focusedThreadId?: number
  ): Promise<RuntimeLockObservation[]> {
    const seq = ++this.refreshSeq;
    const observedAt = Date.now();
    try {
      const threadsResp = (await session.customRequest('threads')) as { threads?: DapThread[] };
      if (seq !== this.refreshSeq) return this.activeObservations;

      const threads = Array.isArray(threadsResp?.threads) ? threadsResp.threads : [];
      if (threads.length === 0) return [];

      // Probe focused thread first, plus up to 16 other threads so paused debugging stays fast
      const ordered = focusedThreadId
        ? [
            ...threads.filter((t) => t.id === focusedThreadId),
            ...threads.filter((t) => t.id !== focusedThreadId),
          ]
        : threads;
      const sample = ordered.slice(0, 16);

      const observations: RuntimeLockObservation[] = [];

      for (const thread of sample) {
        if (seq !== this.refreshSeq) return this.activeObservations;

        let frames: DapStackFrame[] = [];
        try {
          const stResp = (await session.customRequest('stackTrace', {
            threadId: thread.id,
            startFrame: 0,
            levels: 3,
          })) as { stackFrames?: DapStackFrame[] };
          frames = Array.isArray(stResp?.stackFrames) ? stResp.stackFrames : [];
        } catch (err) {
          logger.debug('locks', `DAP stackTrace skipped for thread ${thread.name}`, err);
          continue;
        }

        const topFrame = frames[0];
        if (!topFrame || !topFrame.line || topFrame.line <= 0) continue;

        const className = inferClassNameFromSource(topFrame);
        const methodName = inferMethodName(topFrame);
        if (!className) continue;

        const isFocused = focusedThreadId !== undefined && thread.id === focusedThreadId;
        const isLikelyBlocked =
          thread.name.toUpperCase().includes('BLOCKED') ||
          (topFrame.name ?? '').toUpperCase().includes('BLOCKED');

        let monitorId = `jdwp:thread-${thread.id}`;
        let objectType = 'java.lang.Object';
        let ownerThread: string | undefined = isLikelyBlocked ? undefined : thread.name;
        let ownerKnown = !isLikelyBlocked;
        let mechanism: RuntimeLockObservation['mechanism'] = 'monitor';

        // Try inspecting local/this or ReentrantLock variable identity for the focused paused frame (best-effort via DAP)
        if (isFocused) {
          try {
            const scopesResp = (await session.customRequest('scopes', {
              frameId: topFrame.id,
            })) as { scopes?: DapScope[] };
            const localScope = scopesResp?.scopes?.find(
              (s) => s.name.toLowerCase().includes('local') || s.name.toLowerCase().includes('variable')
            );
            if (localScope && localScope.variablesReference > 0) {
              const varsResp = (await session.customRequest('variables', {
                variablesReference: localScope.variablesReference,
              })) as { variables?: DapVariable[] };
              const vars = varsResp?.variables ?? [];
              const lockVar = vars.find(
                (v) =>
                  (v.type ?? '').includes('ReentrantLock') ||
                  (v.type ?? '').includes('ReadWriteLock') ||
                  (v.type ?? '').includes('StampedLock') ||
                  (v.type ?? '').includes('Semaphore')
              );
              const chosenVar = lockVar ?? vars.find((v) => v.name === 'this');
              if (chosenVar) {
                const id = extractObjectIdentity(chosenVar.value);
                if (id) monitorId = id;
                if (chosenVar.type) objectType = chosenVar.type;
                if (lockVar) {
                  mechanism = 'ownable-synchronizer';
                  if (
                    (lockVar.type ?? '').includes('StampedLock') ||
                    (lockVar.type ?? '').includes('Semaphore')
                  ) {
                    ownerKnown = false;
                    ownerThread = undefined;
                  } else if (lockVar.variablesReference && lockVar.variablesReference > 0) {
                    // Best-effort probe of ReentrantLock.sync.exclusiveOwnerThread
                    const fieldsResp = (await session.customRequest('variables', {
                      variablesReference: lockVar.variablesReference,
                    })) as { variables?: DapVariable[] };
                    const syncField = fieldsResp?.variables?.find((f) => f.name === 'sync');
                    if (syncField?.variablesReference) {
                      const syncFieldsResp = (await session.customRequest('variables', {
                        variablesReference: syncField.variablesReference,
                      })) as { variables?: DapVariable[] };
                      const ownerField = syncFieldsResp?.variables?.find(
                        (f) => f.name === 'exclusiveOwnerThread'
                      );
                      if (ownerField && ownerField.value && ownerField.value !== 'null') {
                        ownerThread = ownerField.value;
                        ownerKnown = true;
                      }
                    }
                  }
                }
              }
            }
          } catch (err) {
            logger.debug('locks', 'DAP variable identity probe skipped', err);
          }
        }

        observations.push({
          source: 'jdwp',
          mechanism,
          monitorId,
          objectType,
          ownerThread,
          ownerKnown,
          blockedThreads: isLikelyBlocked ? [thread.name] : [],
          className,
          lineNumber: topFrame.line,
          methodName,
          contentionCount: isLikelyBlocked ? 1 : 0,
          eventKind: isLikelyBlocked ? 'BLOCKED' : 'PAUSED',
          observedAt,
        });
      }

      if (seq !== this.refreshSeq) return this.activeObservations;
      this.activeObservations = observations;
      this._onDidUpdate.fire(observations);
      return observations;
    } catch (err) {
      logger.debug('locks', 'Java debug session lock capture failed', err);
      return [];
    }
  }

  public dispose(): void {
    this.disposeTracker();
    this.disposables.forEach((d) => d.dispose());
  }
}
