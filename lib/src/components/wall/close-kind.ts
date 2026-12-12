import { getAux } from '../../lib/aux-terminal';
import { getTerminalPaneState, isUntouched } from '../../lib/terminal-registry';
import { auxMayBeBusy, registry } from '../../lib/terminal-store';
import { isAgentBrowserParams, isToolParams, surfaceKindFromParams } from './browser-surface';
import { isToolReaped } from '../../lib/tool-reap-store';
import { toolRunUnvouched } from './tool-reaper';

/**
 * What a user close of one Surface does, decided at the close from state
 * already in memory (`docs/specs/reopen.md` → "Reopenable kinds"):
 *
 * - `trivial` closes at once and leaves no trace;
 * - `reopenable` closes at once onto the reopen stack;
 * - `confirm` asks first.
 */
export type CloseKind = 'trivial' | 'reopenable' | 'confirm';

/**
 * An untouched shell that is not running and owns no aux terminal with user work.
 * Pending or unknown state is not idle: an aux terminal the host has not yet answered
 * for confirms.
 */
function isTrivialShell(id: string): boolean {
  if (!isUntouched(id)) return false;
  if (getTerminalPaneState(id).activity.kind === 'running') return false;
  const aux = getAux(id);
  if (!aux) return true;
  const auxEntry = registry.get(aux.id);
  return isUntouched(aux.id) && !!auxEntry && !auxMayBeBusy(auxEntry);
}

/**
 * A Tool whose run vouches that its args alone restart it, whatever its name
 * or scope, in a shell it was given: a take-over's shell is the user's own.
 * A reaped Tool vouched before it was stopped, and runs nothing now.
 */
function isReopenableTool(id: string, params: unknown): boolean {
  return isToolParams(params) && params.toolSharesCallerShell !== true && (isToolReaped(id) || toolRunUnvouched(id, params) === null);
}

export function closeKind(id: string, params: unknown): CloseKind {
  switch (surfaceKindFromParams(params)) {
    case 'terminal': return isTrivialShell(id) ? 'trivial' : 'confirm';
    // A closed tab reopens at its URL, reloaded.
    case 'browser': return isAgentBrowserParams(params) ? 'confirm' : 'reopenable';
    case 'tool': return isReopenableTool(id, params) ? 'reopenable' : 'confirm';
  }
}

/** Even an untouched aux terminal belongs to the user when replacing a shell. */
export function isReplaceableShell(id: string, params: unknown): boolean {
  return !getAux(id) && closeKind(id, params) === 'trivial';
}
