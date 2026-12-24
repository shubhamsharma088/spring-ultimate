import * as vscode from 'vscode';
import * as path from 'path';
import { writeTempArtifact } from '../utils/tempFileStore';
import { logger } from '../utils/logger';

export async function writeMergedMcpJson(
  target: vscode.Uri,
  rootKey: 'servers' | 'mcpServers',
  entry: Record<string, unknown>
): Promise<void> {
  let existing: Record<string, unknown> = {};
  try {
    const raw = await vscode.workspace.fs.readFile(target);
    const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    // File does not exist or is invalid JSON; start fresh
  }
  const prevBucket =
    existing[rootKey] && typeof existing[rootKey] === 'object' && !Array.isArray(existing[rootKey])
      ? (existing[rootKey] as Record<string, unknown>)
      : {};
  const merged = {
    ...existing,
    [rootKey]: {
      ...prevBucket,
      'spring-ultimate': entry,
    },
  };
  await vscode.workspace.fs.writeFile(
    target,
    Buffer.from(JSON.stringify(merged, null, 2) + '\n', 'utf8')
  );
}

export function tryRegisterNativeMcpProvider(context: vscode.ExtensionContext): void {
  try {
    const lmAny = (vscode as unknown as { lm?: Record<string, unknown> }).lm;
    const McpStdioCtor = (
      vscode as unknown as {
        McpStdioServerDefinition?: new (
          label: string,
          command: string,
          args?: string[],
          env?: Record<string, string | number | null>,
          version?: string
        ) => unknown;
      }
    ).McpStdioServerDefinition;
    if (lmAny && typeof lmAny.registerMcpServerDefinitionProvider === 'function' && McpStdioCtor) {
      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      const didChange = new vscode.EventEmitter<void>();
      const disposable = (
        lmAny.registerMcpServerDefinitionProvider as (
          id: string,
          provider: {
            onDidChangeMcpServerDefinitions?: vscode.Event<void>;
            provideMcpServerDefinitions: () => unknown[];
          }
        ) => vscode.Disposable
      )('springUltimate.mcp', {
        onDidChangeMcpServerDefinitions: didChange.event,
        provideMcpServerDefinitions: () => {
          const enabled = vscode.workspace
            .getConfiguration('springUltimate')
            .get<boolean>('autoConfigureMcp', true);
          if (!enabled) return [];
          const wsPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
          return [
            new McpStdioCtor(
              'Spring Ultimate MCP',
              process.execPath,
              [mcpScript, '--workspace', wsPath],
              { ELECTRON_RUN_AS_NODE: '1' },
              '1.0.0'
            ),
          ];
        },
      });
      context.subscriptions.push(
        didChange,
        disposable,
        vscode.workspace.onDidChangeWorkspaceFolders(() => didChange.fire()),
        vscode.workspace.onDidChangeConfiguration((e) => {
          if (e.affectsConfiguration('springUltimate.autoConfigureMcp')) {
            didChange.fire();
          }
        })
      );
    }
  } catch (err) {
    logger.debug('mcpConfig', 'Native vscode.lm MCP registration unavailable', err);
  }
}

export async function tryOfferCursorMcpAutoConfig(context: vscode.ExtensionContext): Promise<void> {
  try {
    if (!vscode.env.appName.toLowerCase().includes('cursor')) return;
    const enabled = vscode.workspace
      .getConfiguration('springUltimate')
      .get<boolean>('autoConfigureMcp', true);
    if (!enabled) return;
    if (context.globalState.get<boolean>('springUltimate.cursorMcpPromptDismissed', false)) return;
    const wsFolder = vscode.workspace.workspaceFolders?.[0];
    if (!wsFolder) return;

    const cursorMcpUri = vscode.Uri.joinPath(wsFolder.uri, '.cursor', 'mcp.json');
    try {
      const raw = await vscode.workspace.fs.readFile(cursorMcpUri);
      const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as {
        mcpServers?: Record<string, unknown>;
      };
      if (parsed?.mcpServers && 'spring-ultimate' in parsed.mcpServers) return;
    } catch {
      // Not configured yet
    }

    const choice = await vscode.window.showInformationMessage(
      'Configure Spring Ultimate MCP Server (19 Spring tools) in .cursor/mcp.json for this workspace?',
      'Configure Now',
      "Don't Ask Again"
    );
    if (choice === 'Configure Now') {
      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      await writeMergedMcpJson(cursorMcpUri, 'mcpServers', {
        command: 'node',
        args: [mcpScript, '--workspace', wsFolder.uri.fsPath],
      });
      void vscode.window.showInformationMessage(
        'Configured Spring Ultimate MCP server in .cursor/mcp.json.'
      );
    } else if (choice === "Don't Ask Again") {
      await context.globalState.update('springUltimate.cursorMcpPromptDismissed', true);
    }
  } catch (err) {
    logger.debug('mcpConfig', 'Cursor MCP auto-config skipped', err);
  }
}

export function registerMcpConfigCommands(context: vscode.ExtensionContext): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('springUltimate.copyMcpConfig', async () => {
      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      const wsPath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
      const mcpConfig = {
        mcpServers: {
          'spring-ultimate': {
            command: 'node',
            args: [mcpScript, '--workspace', wsPath],
          },
        },
      };
      const jsonText = JSON.stringify(mcpConfig, null, 2);
      await vscode.env.clipboard.writeText(jsonText);

      const action = await vscode.window.showInformationMessage(
        'Copied Spring Ultimate MCP server config (19 tools) to clipboard (works in VS Code, Antigravity, Cursor, Windsurf).',
        'Write .vscode/mcp.json',
        'Write .cursor/mcp.json',
        'Preview Config'
      );

      if (action === 'Write .vscode/mcp.json') {
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (!wsFolder) return;
        const target = vscode.Uri.joinPath(wsFolder.uri, '.vscode', 'mcp.json');
        await writeMergedMcpJson(target, 'servers', {
          type: 'stdio',
          command: 'node',
          args: [mcpScript, '--workspace', '${workspaceFolder}'],
        });
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
      } else if (action === 'Write .cursor/mcp.json') {
        const wsFolder = vscode.workspace.workspaceFolders?.[0];
        if (!wsFolder) return;
        const target = vscode.Uri.joinPath(wsFolder.uri, '.cursor', 'mcp.json');
        await writeMergedMcpJson(target, 'mcpServers', {
          command: 'node',
          args: [mcpScript, '--workspace', wsFolder.uri.fsPath],
        });
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
      } else if (action === 'Preview Config') {
        const filePath = writeTempArtifact('spring-ultimate-mcp-config', 'json', jsonText + '\n');
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
        await vscode.window.showTextDocument(doc, {
          viewColumn: vscode.ViewColumn.Beside,
          preview: true,
        });
      }
    }),
  ];
}
