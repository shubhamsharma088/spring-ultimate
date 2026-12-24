import * as vscode from 'vscode';
import { validateHttpUrl } from './urlSecurity';

/**
 * Validates an HTTP(S) URL and prompts for explicit confirmation when targeting a non-loopback host
 * (unless `springUltimate.security.allowRemoteHosts` is enabled).
 */
export async function confirmTargetUrlIfRemote(
  rawUrl: string,
  actionLabel: string
): Promise<{ allowed: boolean; error?: string }> {
  const check = validateHttpUrl(rawUrl);
  if (!check.valid) {
    return { allowed: false, error: check.error };
  }
  if (check.isLoopback) {
    return { allowed: true };
  }
  const allowRemote = vscode.workspace
    .getConfiguration('springUltimate')
    .get<boolean>('security.allowRemoteHosts', false);
  if (allowRemote) {
    return { allowed: true };
  }
  const choice = await vscode.window.showWarningMessage(
    `Spring Ultimate is about to ${actionLabel} on a non-loopback host (${check.host}). Continue?`,
    { modal: true },
    'Continue',
    'Always Allow Remote Hosts'
  );
  if (choice === 'Always Allow Remote Hosts') {
    await vscode.workspace
      .getConfiguration('springUltimate')
      .update('security.allowRemoteHosts', true, vscode.ConfigurationTarget.Workspace);
    return { allowed: true };
  }
  return { allowed: choice === 'Continue', error: choice === 'Continue' ? undefined : 'Cancelled by user.' };
}

/**
 * Prompts the user to confirm a mutating Actuator operation (such as evicting caches).
 */
export async function confirmMutatingAction(summary: string): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    summary,
    { modal: true },
    'Confirm'
  );
  return choice === 'Confirm';
}
