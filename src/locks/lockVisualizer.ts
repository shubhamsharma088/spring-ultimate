/**
 * Decoupled VS Code rendering layer for Java `synchronized` lock visualization.
 * Strictly distinguishes compile-time STATIC inferences from observed RUNTIME monitors
 * in decorations, gutters, CodeLenses, diagnostics, and hover cards.
 */

import * as vscode from 'vscode';
import {
  CorrelatedLockEntry,
  LockRange,
  RuntimeLockObservation,
  StaticLockSite,
} from './types';
import { correlateLocks } from './javaLockAnalyzer';

const LOCK_GROUP_PALETTE = [
  '#3B82F6', // blue
  '#10B981', // emerald
  '#F59E0B', // amber
  '#8B5CF6', // violet
  '#EC4899', // pink
  '#06B6D4', // cyan
  '#F97316', // orange
  '#84CC16', // lime
];

function hashSymbolId(symbolId: string): number {
  let h = 2166136261;
  for (let i = 0; i < symbolId.length; i++) {
    h ^= symbolId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % LOCK_GROUP_PALETTE.length;
}

function toVsRange(range: LockRange): vscode.Range {
  return new vscode.Range(
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character
  );
}

function commandLink(command: string, args: unknown[]): string {
  return `command:${command}?${encodeURIComponent(JSON.stringify(args))}`;
}

function buildStaticHoverSection(site: StaticLockSite): string {
  const scopeLabel =
    site.scope === 'class'
      ? 'Class monitor (JVM-wide per ClassLoader)'
      : site.scope === 'instance'
        ? 'Instance monitor'
        : site.scope === 'object'
          ? 'Object monitor'
          : 'Unknown scope';

  const finalLabel =
    site.isFinalTarget === true
      ? 'final / effectively final'
      : site.isFinalTarget === false
        ? 'NOT final / mutable'
        : 'unknown';

  const mechanismLabel =
    site.mechanism === 'aqs-lock'
      ? 'AQS Lock (ReentrantLock / Lock)'
      : site.mechanism === 'read-write-lock'
        ? 'Read/Write Lock'
        : site.mechanism === 'stamped-lock'
          ? 'StampedLock (non-reentrant)'
          : site.mechanism === 'synchronizer'
            ? 'Synchronizer (Semaphore / Latch / Barrier)'
            : site.mechanism === 'condition'
              ? 'Condition (requires owning lock)'
              : site.kind === 'block' && site.scope === 'object'
                ? `Object monitor lock (synchronized on \`${site.targetLabel}\`)`
                : site.scope === 'class'
                  ? `Class monitor lock (synchronized on \`${site.targetLabel}\`)`
                  : `Instance monitor lock (synchronized on \`${site.targetLabel}\`)`;

  const lines: string[] = [
    `### 🔒 Static Analysis *(compile-time inference)*`,
    `- **Target:** \`${site.targetLabel}\`${site.targetType ? ` (\`${site.targetType}\`)` : ''}`,
    `- **Mechanism:** ${mechanismLabel}`,
    `- **Kind:** \`${site.kind}\`${site.operation ? ` • op: \`${site.operation}\`` : ''}`,
    `- **Scope:** ${scopeLabel}`,
    `- **Mutability:** ${finalLabel}`,
    `- **Resolver:** ${site.resolvedBy === 'lsp' ? 'Java LSP (JDT LS)' : 'Local Java AST'}`,
  ];

  if (site.symbolId) {
    lines.push(`- **Group ID:** \`${site.symbolId}\``);
  }

  if (site.declarationUri && site.declarationRange) {
    const lineNum = site.declarationRange.start.line + 1;
    const link = commandLink('springUltimate.jumpToLocation', [
      site.declarationUri,
      site.declarationRange.start.line,
      site.declarationRange.start.character,
    ]);
    lines.push(`- **Declaration:** [Jump to line ${lineNum}](${link})`);
  }

  if (site.warnings.length > 0) {
    lines.push('', `**Warnings (${site.warnings.length}):**`);
    for (const w of site.warnings) {
      const icon = w.severity === 'error' ? '$(error)' : w.severity === 'warning' ? '$(warning)' : '$(info)';
      lines.push(`- ${icon} \`${w.code}\`: ${w.message}`);
    }
  }

  lines.push(
    '',
    `> *Aliasing caveat:* Static labels identify the compile-time expression/symbol, NOT a unique heap monitor. Distinct expressions can alias the same object at runtime, and mutable/reassigned fields can point to different objects.`
  );

  return lines.join('\n');
}

function buildRuntimeHoverSection(
  observations: RuntimeLockObservation[],
  isStaleLineMatch: boolean
): string {
  const lines: string[] = [
    `### ⚡ Runtime Observations *(observed heap monitors)*`,
  ];

  if (isStaleLineMatch) {
    lines.push(
      `> $(warning) **Stale/shifted line match:** Stack frame line numbers did not match the exact ` +
        `\`synchronized\` header — matched via enclosing method/class.`
    );
  }

  for (const obs of observations.slice(0, 8)) {
    const srcBadge = obs.source.toUpperCase();
    const mechBadge =
      obs.mechanism === 'park'
        ? ' • PARK'
        : obs.mechanism === 'ownable-synchronizer'
          ? ' • OWNABLE SYNC'
          : obs.mechanism === 'monitor'
            ? ' • MONITOR'
            : '';
    lines.push(`- **\`${srcBadge}${mechBadge}\`** \`${obs.monitorId}\` (\`${obs.objectType}\`)`);
    if (obs.ownerThread) {
      lines.push(`  - Owner thread: \`${obs.ownerThread}\``);
    } else if (obs.ownerKnown === false) {
      lines.push(`  - Owner thread: *not exposed by JVM (${obs.eventKind ?? srcBadge})*`);
    }
    if (obs.blockedThreads.length > 0) {
      const preview = obs.blockedThreads.slice(0, 5).map((t) => `\`${t}\``).join(', ');
      const extra = obs.blockedThreads.length > 5 ? ` (+${obs.blockedThreads.length - 5} more)` : '';
      lines.push(`  - BLOCKED/parked (${obs.blockedThreads.length}): ${preview}${extra}`);
    }
    if (obs.contentionCount !== undefined && obs.contentionCount > 0) {
      const waitStr = obs.totalWaitMs ? ` • ${obs.totalWaitMs}ms total` : '';
      lines.push(`  - Contention events: **${obs.contentionCount}**${waitStr}`);
    }
    lines.push(`  - Frame: \`${obs.className}${obs.methodName ? `.${obs.methodName}` : ''}:${obs.lineNumber}\``);
  }

  if (observations.length > 8) {
    lines.push(`- *…and ${observations.length - 8} more runtime observation(s).*`);
  }

  return lines.join('\n');
}

function formatRuntimeBadge(observations: RuntimeLockObservation[], stale: boolean): string {
  const primary = observations[0];
  const allBlocked = new Set<string>();
  let totalContention = 0;
  for (const o of observations) {
    for (const b of o.blockedThreads) allBlocked.add(b);
    totalContention += o.contentionCount ?? 0;
  }
  const parts: string[] = [`runtime(${primary.source}): ${primary.monitorId}`];
  if (allBlocked.size > 0) {
    parts.push(`${allBlocked.size} blocked`);
  } else if (totalContention > 0) {
    parts.push(`${totalContention}x contended`);
  } else if (primary.ownerThread) {
    parts.push(`owner: ${primary.ownerThread}`);
  }
  if (stale) parts.push('stale line');
  return `⚡ ${parts.join(' | ')}`;
}

export class LockVisualizer implements vscode.HoverProvider, vscode.CodeLensProvider, vscode.Disposable {
  private readonly groupDecorations: vscode.TextEditorDecorationType[];
  private readonly runtimeDecoration: vscode.TextEditorDecorationType;
  private readonly diagnosticCollection: vscode.DiagnosticCollection;
  private readonly _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;

  private readonly staticSitesByUri = new Map<string, StaticLockSite[]>();
  private runtimeObservations: RuntimeLockObservation[] = [];
  private staticEnabled = false;
  private runtimeEnabled = false;
  private showCodeLens = true;

  constructor() {
    this.groupDecorations = LOCK_GROUP_PALETTE.map((color) =>
      vscode.window.createTextEditorDecorationType({
        borderWidth: '0 0 0 3px',
        borderStyle: 'solid',
        borderColor: color,
        isWholeLine: false,
        overviewRulerColor: color,
        overviewRulerLane: vscode.OverviewRulerLane.Left,
      })
    );

    this.runtimeDecoration = vscode.window.createTextEditorDecorationType({
      borderWidth: '1px',
      borderStyle: 'dashed',
      borderColor: '#EF4444',
      after: {
        margin: '0 0 0 12px',
        color: '#F87171',
        fontWeight: 'bold',
      },
      overviewRulerColor: '#EF4444',
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    });

    this.diagnosticCollection = vscode.languages.createDiagnosticCollection('spring-ultimate-locks');
  }

  public setFlags(staticEnabled: boolean, runtimeEnabled: boolean, showCodeLens: boolean): void {
    this.staticEnabled = staticEnabled;
    this.runtimeEnabled = runtimeEnabled;
    this.showCodeLens = showCodeLens;
    this._onDidChangeCodeLenses.fire();
    this.updateAllVisibleEditors();
    this.refreshDiagnostics();
  }

  public setStaticSites(uri: vscode.Uri, sites: StaticLockSite[]): void {
    this.staticSitesByUri.set(uri.toString(), sites);
    this._onDidChangeCodeLenses.fire();
    this.refreshDiagnosticsForUri(uri, sites);
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uri.toString()) {
        this.applyDecorations(editor);
      }
    }
  }

  public clearStaticSites(uri: vscode.Uri): void {
    this.staticSitesByUri.delete(uri.toString());
    this.diagnosticCollection.delete(uri);
    this._onDidChangeCodeLenses.fire();
  }

  public setRuntimeObservations(obs: RuntimeLockObservation[]): void {
    this.runtimeObservations = obs;
    this._onDidChangeCodeLenses.fire();
    this.updateAllVisibleEditors();
  }

  public getStaticSites(uri: vscode.Uri): StaticLockSite[] {
    return this.staticSitesByUri.get(uri.toString()) ?? [];
  }

  public updateAllVisibleEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.languageId === 'java') {
        this.applyDecorations(editor);
      }
    }
  }

  public clearAllDecorations(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      for (const dec of this.groupDecorations) editor.setDecorations(dec, []);
      editor.setDecorations(this.runtimeDecoration, []);
    }
    this.diagnosticCollection.clear();
  }

  private getCorrelated(uri: vscode.Uri): CorrelatedLockEntry[] {
    const sites = this.staticEnabled ? this.staticSitesByUri.get(uri.toString()) ?? [] : [];
    const runtime = this.runtimeEnabled ? this.runtimeObservations : [];
    if (sites.length === 0 && runtime.length === 0) return [];
    return correlateLocks(sites, runtime);
  }

  public applyDecorations(editor: vscode.TextEditor): void {
    const buckets: vscode.DecorationOptions[][] = LOCK_GROUP_PALETTE.map(() => []);
    const runtimeOpts: vscode.DecorationOptions[] = [];

    if (this.staticEnabled) {
      const sites = this.staticSitesByUri.get(editor.document.uri.toString()) ?? [];
      for (const site of sites) {
        const idx = hashSymbolId(site.symbolId ?? site.targetLabel);
        const targetRange = site.bodyRange ? toVsRange(site.bodyRange) : toVsRange(site.range);
        buckets[idx].push({ range: targetRange });
      }
    }

    if (this.runtimeEnabled && this.runtimeObservations.length > 0) {
      const correlated = this.getCorrelated(editor.document.uri);
      for (const entry of correlated) {
        if (entry.runtimeObservations.length === 0) continue;
        const badge = formatRuntimeBadge(entry.runtimeObservations, entry.isStaleLineMatch);
        let range: vscode.Range;
        if (entry.staticSite) {
          range = toVsRange(entry.staticSite.range);
        } else {
          const line1 = entry.runtimeObservations[0].lineNumber;
          const clampedLine = Math.max(0, Math.min(editor.document.lineCount - 1, line1 - 1));
          range = new vscode.Range(clampedLine, 0, clampedLine, editor.document.lineAt(clampedLine).text.length);
        }
        runtimeOpts.push({
          range,
          renderOptions: {
            after: {
              contentText: badge,
            },
          },
        });
      }
    }

    for (let i = 0; i < this.groupDecorations.length; i++) {
      editor.setDecorations(this.groupDecorations[i], buckets[i]);
    }
    editor.setDecorations(this.runtimeDecoration, runtimeOpts);
  }

  private refreshDiagnostics(): void {
    this.diagnosticCollection.clear();
    if (!this.staticEnabled) return;
    for (const [uriStr, sites] of this.staticSitesByUri.entries()) {
      this.refreshDiagnosticsForUri(vscode.Uri.parse(uriStr), sites);
    }
  }

  private refreshDiagnosticsForUri(uri: vscode.Uri, sites: StaticLockSite[]): void {
    if (!this.staticEnabled) {
      this.diagnosticCollection.delete(uri);
      return;
    }
    const diags: vscode.Diagnostic[] = [];
    for (const site of sites) {
      for (const w of site.warnings) {
        const severity =
          w.severity === 'error'
            ? vscode.DiagnosticSeverity.Error
            : w.severity === 'warning'
              ? vscode.DiagnosticSeverity.Warning
              : vscode.DiagnosticSeverity.Information;
        const d = new vscode.Diagnostic(toVsRange(site.range), w.message, severity);
        d.source = 'Spring Ultimate (Static Locks)';
        d.code = w.code;
        if (w.relatedRange && w.relatedMessage) {
          d.relatedInformation = [
            new vscode.DiagnosticRelatedInformation(
              new vscode.Location(uri, toVsRange(w.relatedRange)),
              w.relatedMessage
            ),
          ];
        }
        diags.push(d);
      }
    }
    this.diagnosticCollection.set(uri, diags);
  }

  public provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    if (document.languageId !== 'java') return undefined;
    if (!this.staticEnabled && !this.runtimeEnabled) return undefined;

    const correlated = this.getCorrelated(document.uri);
    const matching = correlated.find((entry) => {
      if (entry.staticSite) {
        const header = toVsRange(entry.staticSite.range);
        if (header.contains(position)) return true;
      }
      if (entry.runtimeObservations.length > 0 && !entry.staticSite) {
        return entry.runtimeObservations.some((o) => o.lineNumber - 1 === position.line);
      }
      return false;
    });
    if (!matching) return undefined;

    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = true;
    const sections: string[] = [];

    if (matching.staticSite && this.staticEnabled) {
      sections.push(buildStaticHoverSection(matching.staticSite));
    }
    if (matching.runtimeObservations.length > 0 && this.runtimeEnabled) {
      sections.push(buildRuntimeHoverSection(matching.runtimeObservations, matching.isStaleLineMatch));
    }
    if (sections.length === 0) return undefined;

    md.appendMarkdown(sections.join('\n\n---\n\n'));
    const hoverRange = matching.staticSite ? toVsRange(matching.staticSite.range) : undefined;
    return new vscode.Hover(md, hoverRange);
  }

  public provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.languageId !== 'java' || !this.showCodeLens) return [];
    if (!this.staticEnabled && !this.runtimeEnabled) return [];

    const lenses: vscode.CodeLens[] = [];
    const correlated = this.getCorrelated(document.uri);

    for (const entry of correlated) {
      if (entry.staticSite && this.staticEnabled) {
        const site = entry.staticSite;
        const warnSuffix = site.warnings.length > 0 ? ` (${site.warnings.length}⚠)` : '';
        const title = `🔒 static: ${site.targetLabel}${warnSuffix}`;
        lenses.push(
          new vscode.CodeLens(toVsRange(site.range), {
            title,
            tooltip: `Compile-time inferred lock target (${site.scope}) — click for details`,
            command: 'springUltimate.locks.inspectSite',
            arguments: [site, entry.runtimeObservations],
          })
        );
      }

      if (entry.runtimeObservations.length > 0 && this.runtimeEnabled) {
        const badge = formatRuntimeBadge(entry.runtimeObservations, entry.isStaleLineMatch);
        let range: vscode.Range;
        if (entry.staticSite) {
          range = toVsRange(entry.staticSite.range);
        } else {
          const line1 = entry.runtimeObservations[0].lineNumber;
          const clamped = Math.max(0, Math.min(document.lineCount - 1, line1 - 1));
          range = new vscode.Range(clamped, 0, clamped, 0);
        }
        lenses.push(
          new vscode.CodeLens(range, {
            title: badge,
            tooltip: `Observed runtime monitor (${entry.runtimeObservations[0].source.toUpperCase()})`,
            command: 'springUltimate.locks.inspectSite',
            arguments: [entry.staticSite, entry.runtimeObservations],
          })
        );
      }
    }

    return lenses;
  }

  public dispose(): void {
    this.clearAllDecorations();
    for (const dec of this.groupDecorations) dec.dispose();
    this.runtimeDecoration.dispose();
    this.diagnosticCollection.dispose();
    this._onDidChangeCodeLenses.dispose();
  }
}
