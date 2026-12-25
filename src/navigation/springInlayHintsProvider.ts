import * as vscode from 'vscode';
import { SpringIndex } from '../index/springIndex';
import { findScheduledCronSites } from './springCronHelper';

function makeActionPart(
  value: string,
  command: string,
  title: string,
  args: unknown[],
  tooltip?: string
): vscode.InlayHintLabelPart {
  const part = new vscode.InlayHintLabelPart(value);
  part.command = { command, title, arguments: args };
  part.tooltip = tooltip ?? title;
  return part;
}

export class SpringInlayHintsProvider implements vscode.InlayHintsProvider, vscode.Disposable {
  private readonly _onDidChangeInlayHints = new vscode.EventEmitter<void>();
  public readonly onDidChangeInlayHints = this._onDidChangeInlayHints.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly index: SpringIndex) {
    this.disposables.push(
      this._onDidChangeInlayHints,
      index.onDidChange(() => this._onDidChangeInlayHints.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('springUltimate.showInlayHints')) {
          this._onDidChangeInlayHints.fire();
        }
      })
    );
  }

  public dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  public provideInlayHints(
    document: vscode.TextDocument,
    range: vscode.Range
  ): vscode.InlayHint[] {
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('showInlayHints', true);
    if (!enabled) {
      return [];
    }

    const hints: vscode.InlayHint[] = [];
    const activeProfile = this.index.getActiveProfile();

    if (document.languageId === 'java' || document.languageId === 'kotlin') {
      // 1. Resolved @Value("${...}") hints (clickable to jump to application*.yml/.properties)
      for (const u of this.index.getPropertyUsagesForFile(document.uri)) {
        if (u.kind !== 'value') continue;
        if (u.line < range.start.line || u.line > range.end.line) continue;

        const resolved = this.index.resolveProperty(u.key);
        const displayVal = resolved ?? u.defaultValue;
        if (displayVal === undefined) continue;

        const truncated = displayVal.length > 42 ? displayVal.slice(0, 42) + '…' : displayVal;
        const lineText = document.lineAt(u.line).text;
        const closeQuote = lineText.indexOf('"', u.endCol);
        const col = closeQuote >= 0 ? closeQuote + 1 : u.endCol;

        const labelText = resolved !== undefined ? `→ ${truncated}` : `→ (default) ${truncated}`;
        const defs = this.index.getPropertyDefinitions(u.key);
        const label: string | vscode.InlayHintLabelPart[] =
          defs.length > 0
            ? [
                makeActionPart(
                  labelText,
                  'springUltimate.jumpToLocation',
                  `Jump to ${u.key} in ${defs[0].fileName}`,
                  [defs[0].uri, defs[0].line, defs[0].startCol],
                  `Resolved via profile '${activeProfile}': ${displayVal} (click to open ${defs[0].fileName}:${defs[0].line + 1})`
                ),
              ]
            : labelText;

        const hint = new vscode.InlayHint(
          new vscode.Position(u.line, col),
          label,
          vscode.InlayHintKind.Parameter
        );
        if (typeof label === 'string') {
          hint.tooltip = `Resolved via profile '${activeProfile}': ${displayVal}`;
        }
        hint.paddingLeft = true;
        hints.push(hint);
      }

      // 2. Concurrency & thread-hop inlay hints (@Async, CompletableFuture, @Scheduled)
      for (let ln = range.start.line; ln <= Math.min(range.end.line, document.lineCount - 1); ln++) {
        const lineText = document.lineAt(ln).text;
        if (!lineText.includes('@Scheduled')) continue;
        for (const site of findScheduledCronSites(lineText)) {
          const label = site.analysis.valid
            ? ` ⏱ ${site.analysis.summary}`
            : site.analysis.isFiveFieldMistake
              ? ' ⚠ 5-field Unix cron (needs 6 fields!)'
              : ' ⚠ invalid cron';
          const hint = new vscode.InlayHint(
            new vscode.Position(ln, Math.min(site.endCol, lineText.length)),
            label,
            vscode.InlayHintKind.Parameter
          );
          hint.tooltip = site.analysis.nextRuns.length > 0
            ? `${site.analysis.summary}\nNext runs (UTC):\n${site.analysis.nextRuns.join('\n')}`
            : site.analysis.error ?? site.analysis.summary;
          hint.paddingLeft = true;
          hints.push(hint);
        }
      }

      const vtEnabled = this.index.resolveProperty('spring.threads.virtual.enabled') === 'true';
      const schedSize = this.index.resolveProperty('spring.task.scheduling.pool.size') || '1';
      const conc = this.index.getConcurrencyForFile(document.uri);
      for (const hop of conc.threadHops) {
        if (hop.line < range.start.line || hop.line > range.end.line) continue;
        if (hop.kind === 'springAsync') {
          const poolLabel =
            hop.targetPool === 'applicationTaskExecutor' && vtEnabled
              ? 'Virtual Thread (Spring @Async)'
              : hop.targetPool;
          const hint = new vscode.InlayHint(
            new vscode.Position(hop.line, Math.min(hop.endCol, document.lineAt(hop.line).text.length)),
            ` 🔀 runs on: ${poolLabel}`,
            vscode.InlayHintKind.Parameter
          );
          hint.tooltip = `Spring @Async dispatches onto ${poolLabel}`;
          hint.paddingLeft = true;
          hints.push(hint);
        } else if (hop.kind === 'completableFuture') {
          const hint = new vscode.InlayHint(
            new vscode.Position(hop.line, Math.min(hop.endCol, document.lineAt(hop.line).text.length)),
            hop.usesCommonPool ? ' ⚠ ForkJoinPool.commonPool()' : ` 🔀 pool: ${hop.targetPool}`,
            vscode.InlayHintKind.Parameter
          );
          hint.tooltip = hop.usesCommonPool
            ? 'No explicit Executor passed — executes on JVM global ForkJoinPool.commonPool()'
            : `Dispatches async task onto ${hop.targetPool}`;
          hint.paddingLeft = true;
          hints.push(hint);
        }
      }
      for (const tr of this.index.getAsyncTriggersForFile(document.uri)) {
        if (tr.kind !== 'scheduled') continue;
        if (tr.line < range.start.line || tr.line > range.end.line) continue;
        const lineLen = document.lineAt(tr.line).text.length;
        const schedLabel = vtEnabled
          ? ' ⚡ Virtual Thread scheduler'
          : ` ⏱ scheduler (pool=${schedSize})`;
        const hint = new vscode.InlayHint(
          new vscode.Position(tr.line, lineLen),
          schedLabel,
          vscode.InlayHintKind.Parameter
        );
        hint.tooltip = vtEnabled
          ? 'spring.threads.virtual.enabled=true: @Scheduled runs on virtual threads'
          : `spring.task.scheduling.pool.size=${schedSize}`;
        hint.paddingLeft = true;
        hints.push(hint);
      }
    } else if (this.index.isSpringConfigFile(document.uri)) {
      for (const ph of this.index.getPlaceholdersForFile(document.uri)) {
        if (ph.line < range.start.line || ph.line > range.end.line) continue;
        const resolved = this.index.resolveProperty(ph.key) ?? process.env[ph.key] ?? ph.defaultValue;
        if (resolved === undefined) continue;

        const lineText = document.lineAt(ph.line).text;
        const closeBrace = lineText.indexOf('}', ph.endCol);
        const col = closeBrace >= 0 ? closeBrace + 1 : ph.endCol;
        const truncated = resolved.length > 42 ? resolved.slice(0, 42) + '…' : resolved;

        const hint = new vscode.InlayHint(
          new vscode.Position(ph.line, col),
          ` = ${truncated}`,
          vscode.InlayHintKind.Parameter
        );
        hint.tooltip = `Resolved \${${ph.key}} (profile: ${activeProfile})`;
        hint.paddingLeft = true;
        hints.push(hint);
      }

      // Clickable inline usage jumps on application*.yml / .properties keys used in code
      for (const prop of this.index.getPropertiesForFile(document.uri)) {
        if (prop.rawValue === '') continue;
        if (prop.line < range.start.line || prop.line > range.end.line) continue;
        if (prop.line >= document.lineCount) continue;
        const usages = this.index.getPropertyUsages(prop.key);
        if (usages.length === 0) continue;

        const lineLen = document.lineAt(prop.line).text.length;
        const u0 = usages[0];
        const part =
          usages.length === 1
            ? makeActionPart(
                `↗ ${u0.enclosingClass}:${u0.line + 1}`,
                'springUltimate.jumpToLocation',
                `Jump to ${u0.enclosingClass}`,
                [u0.uri, u0.line, u0.startCol],
                `Used in ${u0.enclosingClass}:${u0.line + 1} (${u0.kind})`
              )
            : makeActionPart(
                `↗ ${usages.length} usages`,
                'springUltimate.showPropertyUsages',
                `Show ${usages.length} usages of ${prop.key}`,
                [prop.key],
                `Click to jump to any of ${usages.length} Java/Kotlin usages of '${prop.key}'`
              );

        const hint = new vscode.InlayHint(
          new vscode.Position(prop.line, lineLen),
          [part],
          vscode.InlayHintKind.Parameter
        );
        hint.paddingLeft = true;
        hints.push(hint);
      }
    }

    return hints;
  }
}
