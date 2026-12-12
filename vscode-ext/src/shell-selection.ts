import type * as vscode from 'vscode';
import { shellIdentityKey } from '../../lib/src/lib/shell-defaults';
import type { ShellEntry } from './pty-manager';

const KEY = 'dormouse.selectedShellPath';

export async function setSelectedShell(
  context: vscode.ExtensionContext,
  shell: ShellEntry,
  scope: 'workspace' | 'global',
): Promise<void> {
  if (scope === 'global') await context.workspaceState.update(KEY, undefined);
  await (scope === 'workspace' ? context.workspaceState : context.globalState).update(KEY, shellIdentityKey(shell));
}

export function resolveSelectedShell(
  context: vscode.ExtensionContext,
  shells: ShellEntry[],
): ShellEntry | undefined {
  const saved = context.workspaceState.get<string>(KEY) ?? context.globalState.get<string>(KEY);
  // Older selections stored the executable alone, choosing its first entry.
  return shells.find(s => s.path === saved || shellIdentityKey(s) === saved) ?? shells[0];
}
