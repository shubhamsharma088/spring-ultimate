/**
 * Lazy-activated controller orchestrating static Java lock analysis, optional LSP enrichment,
 * live debug session correlation, JFR / jstack ingestion, and decoupled UI rendering.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import { analyzeJavaLocks } from './javaLockAnalyzer';
import { enrichSitesWithLsp } from './lspLockResolver';
import { parseJfrJsonLockEvents, parseJstackLockDump } from './runtimeDumpParser';
import { DebugLockCorrelator } from './debugLockCorrelator';
import { LockVisualizer } from './lockVisualizer';
import { LockSettings, RuntimeLockObservation, StaticLockSite } from './types';
import { execFileAsync } from '../utils/exec';
import { logger } from '../utils/logger';

const JAVA_SELECTOR: vscode.DocumentSelector = { language: 'java', scheme: 'file' };

function readLockSettings(): LockSettings {
  const cfg = vscode.workspace.getConfiguration('springUltimate.locks');
  return {
    staticEnabled: cfg.get<boolean>('staticEnabled', false),
    runtimeEnabled: cfg.get<boolean>('runtimeEnabled', false),
    showCodeLens: cfg.get<boolean>('showCodeLens', true),
    jfrPath: cfg.get<string>('jfrPath', '').trim(),
  };
}

export class LockController implements vscode.Disposable {
  private readonly visualizer = new LockVisualizer();
  private readonly debugCorrelator = new DebugLockCorrelator();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly analyzeTimers = new Map<string, NodeJS.Timeout>();
  private readonly analyzeCts = new Map<string, vscode.CancellationTokenSource>();

  private importedRuntimeObs: RuntimeLockObservation[] = [];
  private debugRuntimeObs: RuntimeLockObservation[] = [];
  private providersRegistered = false;
  private providerDisposables: vscode.Disposable[] = [];
  private settings: LockSettings = readLockSettings();

  constructor() {
    this.disposables.push(
      this.visualizer,
      this.debugCorrelator,
      this.debugCorrelator.onDidUpdate((obs) => {
        this.debugRuntimeObs = obs;
        this.syncRuntimeObservations();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('springUltimate.locks')) {
          this.onSettingsChanged();
        }
      }),
      vscode.workspace.onDidOpenTextDocument((doc) => {
        if (doc.languageId === 'java') {
          this.ensureProvidersIfNeeded();
          if (this.settings.staticEnabled) {
            this.scheduleAnalyze(doc, 50);
          }
        }
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.languageId === 'java' && this.settings.staticEnabled) {
          this.scheduleAnalyze(e.document, 220);
        }
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        if (doc.languageId === 'java') {
          const key = doc.uri.toString();
          this.cancelPendingAnalysis(key);
          this.visualizer.clearStaticSites(doc.uri);
        }
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && editor.document.languageId === 'java') {
          this.ensureProvidersIfNeeded();
          if (this.settings.staticEnabled && this.visualizer.getStaticSites(editor.document.uri).length === 0) {
            this.scheduleAnalyze(editor.document, 30);
          } else {
            this.visualizer.applyDecorations(editor);
          }
        }
      }),
      ...this.registerCommands()
    );

    this.applySettings();
  }

  private registerCommands(): vscode.Disposable[] {
    return [
      vscode.commands.registerCommand('springUltimate.locks.toggleStatic', async () => {
        const cfg = vscode.workspace.getConfiguration('springUltimate.locks');
        const next = !cfg.get<boolean>('staticEnabled', false);
        await cfg.update('staticEnabled', next, vscode.ConfigurationTarget.Workspace);
        void vscode.window.showInformationMessage(
          `Spring Ultimate: Static synchronized lock visualization ${next ? 'enabled' : 'disabled'}.`
        );
      }),

      vscode.commands.registerCommand('springUltimate.locks.toggleRuntime', async () => {
        const cfg = vscode.workspace.getConfiguration('springUltimate.locks');
        const next = !cfg.get<boolean>('runtimeEnabled', false);
        await cfg.update('runtimeEnabled', next, vscode.ConfigurationTarget.Workspace);
        void vscode.window.showInformationMessage(
          `Spring Ultimate: Runtime lock correlation ${next ? 'enabled' : 'disabled'}.`
        );
      }),

      vscode.commands.registerCommand('springUltimate.locks.clearRuntime', () => {
        this.importedRuntimeObs = [];
        this.debugCorrelator.clear();
        this.debugRuntimeObs = [];
        this.syncRuntimeObservations();
        void vscode.window.showInformationMessage('Spring Ultimate: Cleared runtime lock observations.');
      }),

      vscode.commands.registerCommand('springUltimate.locks.importJstack', async () => {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'Import jstack / Thread.print dump',
          filters: { 'Thread Dumps': ['txt', 'log', 'jstack', 'dump', 'tdump'], 'All Files': ['*'] },
        });
        if (!picked || picked.length === 0) return;

        try {
          const raw = await fs.promises.readFile(picked[0].fsPath, 'utf8');
          const obs = parseJstackLockDump(raw);
          if (obs.length === 0) {
            void vscode.window.showWarningMessage(
              `No monitor lock records found in ${picked[0].fsPath}.`
            );
            return;
          }
          await this.enableRuntimeIfNeeded();
          this.importedRuntimeObs = obs;
          this.syncRuntimeObservations();
          void vscode.window.showInformationMessage(
            `Imported ${obs.length} runtime monitor observation(s) from jstack dump.`
          );
        } catch (err) {
          logger.error('locks', 'Failed to import jstack dump', err);
          void vscode.window.showErrorMessage(
            `Failed to import jstack dump: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }),

      vscode.commands.registerCommand('springUltimate.locks.importJfr', async () => {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'Import JFR recording or JSON',
          filters: { 'JFR / JSON': ['jfr', 'json'], 'All Files': ['*'] },
        });
        if (!picked || picked.length === 0) return;

        const filePath = picked[0].fsPath;
        try {
          let jsonText: string;
          if (filePath.toLowerCase().endsWith('.json')) {
            jsonText = await fs.promises.readFile(filePath, 'utf8');
          } else {
            const jfrBin = this.settings.jfrPath || 'jfr';
            jsonText = await execFileAsync(
              jfrBin,
              ['print', '--json', '--events', 'jdk.JavaMonitorEnter,jdk.JavaMonitorWait,jdk.ThreadPark', filePath],
              15000
            );
          }

          const obs = parseJfrJsonLockEvents(jsonText);
          if (obs.length === 0) {
            void vscode.window.showWarningMessage(
              `No jdk.JavaMonitorEnter / jdk.JavaMonitorWait / jdk.ThreadPark events found in ${filePath}.`
            );
            return;
          }
          await this.enableRuntimeIfNeeded();
          this.importedRuntimeObs = obs;
          this.syncRuntimeObservations();
          void vscode.window.showInformationMessage(
            `Imported ${obs.length} runtime monitor observation(s) from JFR.`
          );
        } catch (err) {
          logger.error('locks', 'Failed to import JFR file', err);
          void vscode.window.showErrorMessage(
            `Failed to import JFR file: ${err instanceof Error ? err.message : String(err)}. Ensure 'jfr' is on PATH or set springUltimate.locks.jfrPath.`
          );
        }
      }),

      vscode.commands.registerCommand(
        'springUltimate.locks.inspectSite',
        async (site?: StaticLockSite, runtimeObs?: RuntimeLockObservation[]) => {
          type PickItem = vscode.QuickPickItem & { action?: () => Thenable<unknown> };
          const items: PickItem[] = [];

          if (site) {
            items.push({ label: 'Static (Compile-Time Inference)', kind: vscode.QuickPickItemKind.Separator });
            items.push({
              label: `🔒 ${site.targetLabel}`,
              description: `${site.kind} • scope=${site.scope} • ${site.isFinalTarget === false ? 'mutable' : site.isFinalTarget === true ? 'final/effectively-final' : 'unknown'}`,
              detail: site.symbolId ? `Group: ${site.symbolId} (alias caveat: heap identity may differ at runtime)` : undefined,
            });
            if (site.declarationUri && site.declarationRange) {
              const uri = site.declarationUri;
              const range = site.declarationRange;
              items.push({
                label: '$(go-to-file) Jump to lock target declaration',
                description: `line ${range.start.line + 1}`,
                action: () =>
                  vscode.commands.executeCommand(
                    'springUltimate.jumpToLocation',
                    uri,
                    range.start.line,
                    range.start.character
                  ),
              });
            }
            for (const w of site.warnings) {
              items.push({
                label: `$(warning) ${w.code}`,
                description: w.severity,
                detail: w.message,
              });
            }
          }

          if (runtimeObs && runtimeObs.length > 0) {
            items.push({ label: 'Runtime (Observed Heap Monitors)', kind: vscode.QuickPickItemKind.Separator });
            for (const o of runtimeObs.slice(0, 12)) {
              items.push({
                label: `⚡ [${o.source.toUpperCase()}] ${o.monitorId}`,
                description: `${o.objectType} • ${o.blockedThreads.length} blocked`,
                detail: `owner=${o.ownerThread ?? 'unknown'} • ${o.className}:${o.lineNumber}`,
              });
            }
          }

          if (items.length === 0) return;
          const choice = await vscode.window.showQuickPick(items, {
            placeHolder: 'Monitor lock inspection (static vs. runtime separated)',
          });
          if (choice?.action) {
            await choice.action();
          }
        }
      ),
    ];
  }

  private async enableRuntimeIfNeeded(): Promise<void> {
    if (!this.settings.runtimeEnabled) {
      this.settings.runtimeEnabled = true;
      await vscode.workspace
        .getConfiguration('springUltimate.locks')
        .update('runtimeEnabled', true, vscode.ConfigurationTarget.Workspace);
      this.applySettings();
    }
  }

  private onSettingsChanged(): void {
    this.settings = readLockSettings();
    this.applySettings();
  }

  private applySettings(): void {
    this.visualizer.setFlags(
      this.settings.staticEnabled,
      this.settings.runtimeEnabled,
      this.settings.showCodeLens
    );
    this.debugCorrelator.setEnabled(this.settings.runtimeEnabled);

    if (this.settings.staticEnabled || this.settings.runtimeEnabled) {
      this.ensureProvidersIfNeeded();
      if (this.settings.staticEnabled) {
        for (const doc of vscode.workspace.textDocuments) {
          if (doc.languageId === 'java') {
            this.scheduleAnalyze(doc, 20);
          }
        }
      }
    } else {
      this.disposeProviders();
      this.cancelAllPending();
      this.visualizer.clearAllDecorations();
    }
  }

  private ensureProvidersIfNeeded(): void {
    if (this.providersRegistered) return;
    if (!this.settings.staticEnabled && !this.settings.runtimeEnabled) return;
    this.providersRegistered = true;
    this.providerDisposables = [
      vscode.languages.registerHoverProvider(JAVA_SELECTOR, this.visualizer),
      vscode.languages.registerCodeLensProvider(JAVA_SELECTOR, this.visualizer),
    ];
  }

  private disposeProviders(): void {
    if (!this.providersRegistered) return;
    this.providersRegistered = false;
    for (const d of this.providerDisposables) d.dispose();
    this.providerDisposables = [];
  }

  private syncRuntimeObservations(): void {
    // Combine JDWP live observations + imported JFR/jstack observations without conflating provenance
    const combined = [...this.debugRuntimeObs, ...this.importedRuntimeObs];
    this.visualizer.setRuntimeObservations(combined);
  }

  private scheduleAnalyze(doc: vscode.TextDocument, delayMs: number): void {
    const key = doc.uri.toString();
    this.cancelPendingAnalysis(key);

    const timer = setTimeout(() => {
      this.analyzeTimers.delete(key);
      void this.analyzeDocument(doc);
    }, delayMs);
    this.analyzeTimers.set(key, timer);
  }

  private async analyzeDocument(doc: vscode.TextDocument): Promise<void> {
    if (doc.isClosed || !this.settings.staticEnabled) return;
    const key = doc.uri.toString();
    const cts = new vscode.CancellationTokenSource();
    this.analyzeCts.set(key, cts);

    try {
      const result = analyzeJavaLocks(key, doc.getText());
      if (cts.token.isCancellationRequested) return;
      this.visualizer.setStaticSites(doc.uri, result.sites);

      // Optional non-blocking JDT LS enrichment for cross-file / unresolved lock targets
      const enriched = await enrichSitesWithLsp(doc, result.sites, cts.token);
      if (!cts.token.isCancellationRequested && this.settings.staticEnabled) {
        this.visualizer.setStaticSites(doc.uri, enriched);
      }
    } catch (err) {
      logger.debug('locks', `Lock analysis failed for ${key}`, err);
    } finally {
      if (this.analyzeCts.get(key) === cts) {
        this.analyzeCts.delete(key);
      }
      cts.dispose();
    }
  }

  private cancelPendingAnalysis(key: string): void {
    const timer = this.analyzeTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.analyzeTimers.delete(key);
    }
    const cts = this.analyzeCts.get(key);
    if (cts) {
      cts.cancel();
      cts.dispose();
      this.analyzeCts.delete(key);
    }
  }

  private cancelAllPending(): void {
    for (const timer of this.analyzeTimers.values()) clearTimeout(timer);
    this.analyzeTimers.clear();
    for (const cts of this.analyzeCts.values()) {
      cts.cancel();
      cts.dispose();
    }
    this.analyzeCts.clear();
  }

  public dispose(): void {
    this.cancelAllPending();
    this.disposeProviders();
    this.disposables.forEach((d) => d.dispose());
  }
}
