import * as vscode from 'vscode';
import {
  ALL_HELP_TOPICS,
  getHelpTopicById,
  HELP_CATEGORY_LABELS,
  HelpTopicCategory,
  HelpTopicEntry,
  isPositionInsideCommentOrString,
  matchHelpTopicAtPosition,
} from './jvmHelpCatalog';
import { explainGenericInDocument } from './javaGenericsExplainer';
import {
  ALL_EXTRA_TRAP_TOPICS,
  ALL_INTERVIEW_API_TOPICS,
  matchInterviewApiOrTrapAtPosition,
} from './javaInterviewApiCatalog';

const COMBINED_HELP_TOPICS: HelpTopicEntry[] = [
  ...ALL_HELP_TOPICS,
  ...ALL_INTERVIEW_API_TOPICS,
  ...ALL_EXTRA_TRAP_TOPICS,
];

function findAnyHelpTopicById(id: string): HelpTopicEntry | undefined {
  return getHelpTopicById(id) ?? COMBINED_HELP_TOPICS.find((t) => t.id === id);
}

const DISMISSED_TOPICS_KEY = 'springUltimate.dismissedHelpTopics';
const DISMISSED_CATEGORIES_KEY = 'springUltimate.dismissedHelpCategories';

export interface TooltipPrefsSnapshot {
  enabled: boolean;
  dismissedIds: string[];
  dismissedCategories: HelpTopicCategory[];
}

export class TooltipDismissStore implements vscode.Disposable {
  private readonly _onDidChange = new vscode.EventEmitter<void>();
  public readonly onDidChange = this._onDidChange.event;

  constructor(private readonly context: vscode.ExtensionContext) {}

  public isGloballyEnabled(): boolean {
    return vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('showLearningTooltips', true);
  }

  public getDismissedIds(): Set<string> {
    return new Set(this.context.globalState.get<string[]>(DISMISSED_TOPICS_KEY, []));
  }

  public getDismissedCategories(): Set<HelpTopicCategory> {
    return new Set(
      this.context.globalState.get<HelpTopicCategory[]>(DISMISSED_CATEGORIES_KEY, [])
    );
  }

  public isTopicHidden(topic: HelpTopicEntry): boolean {
    if (!this.isGloballyEnabled()) return true;
    return (
      this.getDismissedCategories().has(topic.category) ||
      this.getDismissedIds().has(topic.id)
    );
  }

  public getSnapshot(): TooltipPrefsSnapshot {
    return {
      enabled: this.isGloballyEnabled(),
      dismissedIds: [...this.getDismissedIds()],
      dismissedCategories: [...this.getDismissedCategories()],
    };
  }

  public async dismissTopic(topicId: string): Promise<void> {
    const set = this.getDismissedIds();
    if (set.has(topicId)) return;
    set.add(topicId);
    await this.context.globalState.update(DISMISSED_TOPICS_KEY, [...set]);
    this._onDidChange.fire();
  }

  public async restoreTopic(topicId: string): Promise<void> {
    const set = this.getDismissedIds();
    if (!set.delete(topicId)) return;
    await this.context.globalState.update(DISMISSED_TOPICS_KEY, [...set]);
    this._onDidChange.fire();
  }

  public async dismissCategory(category: HelpTopicCategory): Promise<void> {
    const set = this.getDismissedCategories();
    if (set.has(category)) return;
    set.add(category);
    await this.context.globalState.update(DISMISSED_CATEGORIES_KEY, [...set]);
    this._onDidChange.fire();
  }

  public async restoreCategory(category: HelpTopicCategory): Promise<void> {
    const set = this.getDismissedCategories();
    if (!set.delete(category)) return;
    await this.context.globalState.update(DISMISSED_CATEGORIES_KEY, [...set]);
    this._onDidChange.fire();
  }

  public async resetAll(): Promise<void> {
    await this.context.globalState.update(DISMISSED_TOPICS_KEY, []);
    await this.context.globalState.update(DISMISSED_CATEGORIES_KEY, []);
    this._onDidChange.fire();
  }

  public dispose(): void {
    this._onDidChange.dispose();
  }
}

function cmdUri(command: string, args: unknown[]): string {
  return `command:${command}?${encodeURIComponent(JSON.stringify(args))}`;
}

export class JvmHelpTooltipProvider implements vscode.HoverProvider {
  constructor(private readonly store: TooltipDismissStore) {}

  public provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): vscode.Hover | undefined {
    if (!this.store.isGloballyEnabled()) return undefined;

    const lineText = document.lineAt(position.line).text;
    const isJavaOrKotlin = document.languageId === 'java' || document.languageId === 'kotlin';
    const documentLines = isJavaOrKotlin ? document.getText().split(/\r?\n/) : undefined;

    // 1. Java generics explainer (single-arg, nested, wildcards, bounds, PECS, diamond, type params, multi-line)
    if (
      document.languageId === 'java' &&
      documentLines &&
      !this.store.getDismissedCategories().has('javaGenerics') &&
      !isPositionInsideCommentOrString(documentLines, position.line, position.character)
    ) {
      const gen = explainGenericInDocument(documentLines, position.line, position.character);
      if (gen) {
        const md = new vscode.MarkdownString(undefined, true);
        md.isTrusted = true;
        md.supportThemeIcons = true;

        const safeRaw = gen.rawDisplay.replace(/`/g, '\\`');
        md.appendMarkdown(`$(symbol-type-parameter) **Java Generics:** \`${safeRaw}\`\n\n`);
        md.appendMarkdown(`${gen.summary}\n\n`);
        md.appendMarkdown(`\`\`\`text\n${gen.treeLines.join('\n')}\n\`\`\`\n\n`);
        if (gen.pecsNotes.length > 0) {
          for (const note of gen.pecsNotes) {
            md.appendMarkdown(`$(sparkle) ${note}\n\n`);
          }
        }
        const dismissCat = cmdUri('springUltimate.dismissTooltipCategory', ['javaGenerics']);
        const manageCmd = 'command:springUltimate.manageTooltips';
        md.appendMarkdown(
          `---\n[$(eye-closed) Hide all Java Generics](${dismissCat} "Hide Java Generics tooltips") &nbsp;·&nbsp; [$(settings-gear) Manage](${manageCmd} "Re-enable hidden tooltips")`
        );
        const range = new vscode.Range(gen.startLine, gen.startCol, gen.endLine, gen.endCol);
        return new vscode.Hover(md, range);
      }
    }

    const matchContext = documentLines ? { documentLines, lineIndex: position.line } : undefined;
    const matched =
      matchHelpTopicAtPosition(lineText, position.character, document.languageId, matchContext) ??
      matchInterviewApiOrTrapAtPosition(lineText, position.character, document.languageId, matchContext);
    if (!matched) return undefined;

    const { topic, startCol, endCol } = matched;
    if (this.store.isTopicHidden(topic)) return undefined;

    const catLabel = HELP_CATEGORY_LABELS[topic.category];
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = true;
    md.supportThemeIcons = true;

    md.appendMarkdown(`$(lightbulb) **${topic.title}**  \`${catLabel}\`\n\n`);
    md.appendMarkdown(`${topic.summary}\n\n`);
    if (topic.tip) {
      md.appendMarkdown(`$(sparkle) **Tip:** ${topic.tip}\n\n`);
    }
    if (topic.pitfall) {
      md.appendMarkdown(`$(warning) **Watch out:** ${topic.pitfall}\n\n`);
    }
    if (topic.example) {
      md.appendMarkdown(`\`${topic.example}\`\n\n`);
    }

    const dismissOne = cmdUri('springUltimate.dismissTooltip', [topic.id]);
    const dismissCat = cmdUri('springUltimate.dismissTooltipCategory', [topic.category]);
    const manageCmd = 'command:springUltimate.manageTooltips';
    md.appendMarkdown(
      `---\n[$(check) I know this — hide](${dismissOne} "Hide tooltip for ${topic.token}") &nbsp;·&nbsp; [$(eye-closed) Hide all ${catLabel}](${dismissCat} "Hide all ${catLabel} tooltips") &nbsp;·&nbsp; [$(settings-gear) Manage](${manageCmd} "Re-enable hidden tooltips")`
    );

    const range = new vscode.Range(position.line, startCol, position.line, endCol);
    return new vscode.Hover(md, range);
  }
}

export function registerTooltipCommands(store: TooltipDismissStore): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('springUltimate.dismissTooltip', async (topicId?: string) => {
      if (!topicId || typeof topicId !== 'string') return;
      await store.dismissTopic(topicId);
      const topic = findAnyHelpTopicById(topicId);
      const label = topic ? topic.token : topicId;
      const choice = await vscode.window.showInformationMessage(
        `Hidden help tooltip for '${label}'. You can re-enable it anytime via "Spring Ultimate: Manage Help Tooltips".`,
        'Undo'
      );
      if (choice === 'Undo') {
        await store.restoreTopic(topicId);
      }
    }),

    vscode.commands.registerCommand(
      'springUltimate.dismissTooltipCategory',
      async (category?: HelpTopicCategory) => {
        if (!category || !(category in HELP_CATEGORY_LABELS)) return;
        await store.dismissCategory(category);
        const label = HELP_CATEGORY_LABELS[category];
        const choice = await vscode.window.showInformationMessage(
          `Hidden all '${label}' help tooltips.`,
          'Undo'
        );
        if (choice === 'Undo') {
          await store.restoreCategory(category);
        }
      }
    ),

    vscode.commands.registerCommand('springUltimate.manageTooltips', async () => {
      const dismissedIds = [...store.getDismissedIds()];
      const dismissedCats = [...store.getDismissedCategories()];
      const enabled = store.isGloballyEnabled();

      type PickItem = vscode.QuickPickItem & {
        action: 'toggleGlobal' | 'restoreCat' | 'restoreTopic' | 'resetAll' | 'dismissTopic';
        value?: string;
      };

      const picks: PickItem[] = [
        {
          label: enabled
            ? '$(eye-closed) Disable All Learning Tooltips'
            : '$(eye) Enable Learning Tooltips',
          description: enabled ? 'Currently ON' : 'Currently OFF',
          detail: 'Toggles springUltimate.showLearningTooltips',
          action: 'toggleGlobal',
        },
      ];

      if (dismissedIds.length > 0 || dismissedCats.length > 0) {
        picks.push({
          label: '$(refresh) Restore All Hidden Tooltips',
          description: `${dismissedIds.length} topic(s), ${dismissedCats.length} category(ies) hidden`,
          action: 'resetAll',
        });
      }

      for (const cat of dismissedCats) {
        picks.push({
          label: `$(eye) Re-enable category: ${HELP_CATEGORY_LABELS[cat]}`,
          description: 'Hidden category',
          action: 'restoreCat',
          value: cat,
        });
      }

      for (const id of dismissedIds) {
        const t = findAnyHelpTopicById(id);
        picks.push({
          label: `$(eye) Re-enable: ${t ? t.token : id}`,
          description: t ? `${HELP_CATEGORY_LABELS[t.category]} • ${t.title}` : 'Hidden topic',
          action: 'restoreTopic',
          value: id,
        });
      }

      const activeTopics = COMBINED_HELP_TOPICS.filter((t) => !store.isTopicHidden(t));
      for (const t of activeTopics) {
        picks.push({
          label: `$(check) Hide: ${t.token}`,
          description: `${HELP_CATEGORY_LABELS[t.category]} • ${t.title}`,
          action: 'dismissTopic',
          value: t.id,
        });
      }

      const chosen = await vscode.window.showQuickPick(picks, {
        placeHolder: 'Manage Spring Ultimate JVM Flag & Java/Kotlin Help Tooltips (re-enable or hide)',
      });
      if (!chosen) return;

      if (chosen.action === 'toggleGlobal') {
        await vscode.workspace
          .getConfiguration('springUltimate')
          .update('showLearningTooltips', !enabled, vscode.ConfigurationTarget.Global);
        void vscode.window.showInformationMessage(
          `Spring Ultimate learning tooltips ${!enabled ? 'enabled' : 'disabled'}.`
        );
      } else if (chosen.action === 'resetAll') {
        await store.resetAll();
        void vscode.window.showInformationMessage('Restored all hidden Spring Ultimate help tooltips.');
      } else if (chosen.action === 'restoreCat' && chosen.value) {
        await store.restoreCategory(chosen.value as HelpTopicCategory);
        void vscode.window.showInformationMessage(
          `Re-enabled '${HELP_CATEGORY_LABELS[chosen.value as HelpTopicCategory]}' tooltips.`
        );
      } else if (chosen.action === 'restoreTopic' && chosen.value) {
        await store.restoreTopic(chosen.value);
        const t = findAnyHelpTopicById(chosen.value);
        void vscode.window.showInformationMessage(`Re-enabled tooltip for '${t?.token ?? chosen.value}'.`);
      } else if (chosen.action === 'dismissTopic' && chosen.value) {
        await store.dismissTopic(chosen.value);
      }
    }),
  ];
}
