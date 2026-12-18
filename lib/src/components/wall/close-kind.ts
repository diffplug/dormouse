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

export function closeKind(id: string, params: unknown): CloseKind {
  switch (surfaceKindFromParams(params)) {
    case 'terminal': {
      if (!isUntouched(id) || getTerminalPaneState(id).activity.kind === 'running') return 'confirm';
      const aux = getAux(id);
      if (!aux) return 'trivial';
      // Unknown aux state is not idle.
      const entry = registry.get(aux.id);
      return entry && isUntouched(aux.id) && !auxMayBeBusy(entry) ? 'trivial' : 'confirm';
    }
    // A closed tab reopens at its URL, reloaded.
    case 'browser': return isAgentBrowserParams(params) ? 'confirm' : 'reopenable';
    case 'tool':
      // Reopenable when its run vouches its args alone restart it, never by name
      // or scope. A takeover's shell is the user's own; a reaped Tool vouched
      // before it stopped.
      if (!isToolParams(params) || params.toolSharesCallerShell === true) return 'confirm';
      return isToolReaped(id) || toolRunUnvouched(id, params) === null ? 'reopenable' : 'confirm';
  }
}

/** Even an untouched aux terminal belongs to the user when replacing a shell. */
export function isReplaceableShell(id: string, params: unknown): boolean {
  return !getAux(id) && closeKind(id, params) === 'trivial';
}
