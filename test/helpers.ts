import type * as vscode from 'vscode';

export function mockUri(fsPath: string): vscode.Uri {
  return {
    scheme: 'file',
    authority: '',
    path: fsPath,
    query: '',
    fragment: '',
    fsPath,
    with: () => mockUri(fsPath),
    toJSON: () => ({ fsPath }),
    toString: () => `file://${fsPath}`,
  } as unknown as vscode.Uri;
}
