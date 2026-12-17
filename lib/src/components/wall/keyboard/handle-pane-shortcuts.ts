import { acknowledgeSession, dismissSessionAlert, toggleSessionTodo } from '../../../lib/terminal-registry';
import { hasTerminal } from 'dor/commands/types';
import { surfaceKindFromParams } from '../browser-surface';
import type { TabCommand } from '../../../lib/platform/types';
import { runTabCommand } from '../browser-tabs';
import { isWorkspaceSelection } from '../wall-types';
import { requestWorkspaceMenu } from '../workspace-lifecycle';
import { openOverflowMenu } from '../../../lib/workspace-ui-store';
import type { ContextMode } from '../wall-context';
import { ARROW_OPPOSITES, commandKey, isArrowKey, type NavHistoryRef, type WallKeyboardCtx } from './types';

/** Open the context in `mode`, revealed from the pane header's bottom-left corner. */
function openHeaderContext(ctx: WallKeyboardCtx, id: string, mode: ContextMode): void {
  const header = document.querySelector<HTMLElement>(`[data-pane-header-for="${CSS.escape(id)}"]`);
  if (!header) return;
  const rect = header.getBoundingClientRect();
  ctx.openTerminalContext(id, { origin: { x: rect.left, y: rect.bottom }, mode });
}

/** The command keys that open the terminal context, each in its mode. */
const CONTEXT_OPEN_KEYS: Readonly<Record<string, ContextMode>> = { '?': 'properties', '!': 'aux' };
/** The command keys that drive the selected browser pane's tabs
 *  (docs/specs/dor-browser.md → "Tabs"). */
const TAB_KEYS: Readonly<Record<string, TabCommand>> = { ']': 'next', '[': 'prev' };
/** Bindings Option or AltGr may print on non-US keyboards. */
const SYMBOL_KEYS = ['|', '%', '"', '[', ']', ...Object.keys(CONTEXT_OPEN_KEYS)];

/** Keep aligned with the pane handlers below. Workspace selections consume
 *  these keys; an omitted key returns unhandled without dispatching a pane action,
 *  and a printable one raises the stray-key prompt.
 *  Pinned by the independent key list in handle-pane-navigation.test.ts. */
export const PANE_VERB_KEYS: ReadonlySet<string> = new Set(['Enter', '|', '%', '-', '"', 'k', 'x', ',', 'm', 'd', 't', 'a', 'z', ...Object.keys(CONTEXT_OPEN_KEYS), ...Object.keys(TAB_KEYS)]);

/** Command-mode shortcuts acting on the selected pane or Door. The binding
 *  table is `docs/specs/shortcuts.md`; the behavior is `docs/specs/layout.md`. */
export function handlePaneShortcuts(
  e: KeyboardEvent,
  ctx: WallKeyboardCtx,
  navHistory: NavHistoryRef,
): boolean {
  // Option and AltGr can print the symbol bindings on non-US keyboards.
  // Plain host chords still do not become pane actions; Cmd/Ctrl arrows are explicit.
  const printedSymbol = e.altKey && SYMBOL_KEYS.includes(e.key);
  if ((e.altKey && !printedSymbol) || ((e.metaKey || (e.ctrlKey && !printedSymbol)) && !isArrowKey(e.key))) return false;
  const sid = ctx.selectedIdRef.current;
  const key = commandKey(e);
  // Reopen acts on the Window, so it answers whatever is selected.
  if (key === 'u') {
    e.preventDefault();
    e.stopPropagation();
    ctx.reopenClosed();
    return true;
  }
  // Workspace chrome never dispatches pane verbs; `?` opens a tab's menu as
  // it opens a pane's context, focus staying where command mode has it.
  if (isWorkspaceSelection(ctx.selectedTypeRef.current)) {
    if (!PANE_VERB_KEYS.has(key) && !(isArrowKey(key) && (e.metaKey || e.ctrlKey))) return false;
    e.preventDefault();
    e.stopPropagation();
    if (key === '?' && sid && ctx.selectedTypeRef.current === 'workspace') requestWorkspaceMenu(sid, false);
    else if (key === '?' && ctx.selectedTypeRef.current === 'workspace-more') openOverflowMenu();
    return true;
  }

  // Entering passthrough, from a pane or through its Door, is a human gesture
  // that acknowledges the Session (`docs/specs/alert.md` -> Engagement).
  if (key === 'Enter' && sid) {
    e.preventDefault();
    e.stopPropagation();
    if (ctx.selectedTypeRef.current === 'door') {
      const item = ctx.doorsRef.current.find((d) => d.id === sid);
      if (!item) return true;
      ctx.handleReattachRef.current(item);
    } else {
      ctx.enterPassthrough(sid);
    }
    acknowledgeSession(sid);
    return true;
  }

  if (key === '|' || key === '%') {
    e.preventDefault();
    e.stopPropagation();
    ctx.wallActionsRef.current.onSplitH(sid, 'keyboard');
    return true;
  }

  if (key === '-' || key === '"') {
    e.preventDefault();
    e.stopPropagation();
    ctx.wallActionsRef.current.onSplitV(sid, 'keyboard');
    return true;
  }

  if (isArrowKey(key) && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    e.stopPropagation();
    if (!sid || ctx.selectedTypeRef.current !== 'pane') return true;

    const dir = key;
    const hist = navHistory.current;
    let targetId: string | null = null;
    if (hist && hist.at === sid && ARROW_OPPOSITES[dir] === hist.direction && ctx.nav.hasPane(hist.fromId)) {
      targetId = hist.fromId;
    } else {
      targetId = ctx.nav.findInDirection(sid, dir);
    }
    if (!targetId) return true;

    // Swap leaf identities (meta follows ids), so the two panes trade places.
    ctx.swapWithNeighbor(sid, targetId);
    ctx.fireEvent({ type: 'move', fromId: sid, toId: targetId });

    // Selection stays on the moved pane, so the breadcrumb records the swap
    // partner — the pane now holding the old slot. The opposite Cmd+Arrow then
    // swaps back exactly, and a plain opposite arrow selects that partner;
    // `fromId: sid` here would make both resolve to the selected pane itself.
    navHistory.current = { direction: dir, fromId: targetId, at: sid };
    ctx.selectPane(sid);
    return true;
  }

  if ((key === 'k' || key === 'x') && sid) {
    e.preventDefault();
    e.stopPropagation();
    ctx.requestKill(sid);
    return true;
  }

  if (key === ',' && sid) {
    e.preventDefault();
    e.stopPropagation();
    // Only a visible terminal or Tool header mounts the rename editor. Setting the
    // global rename gate for a Door/browser would strand keyboard dispatch.
    if (ctx.selectedTypeRef.current !== 'pane' || !hasTerminal(surfaceKindFromParams(ctx.nav.paneParams(sid)))) return true;
    ctx.setRenamingPaneId(sid);
    return true;
  }

  if ((key === 'm' || key === 'd') && sid) {
    e.preventDefault();
    e.stopPropagation();
    if (ctx.selectedTypeRef.current === 'door') {
      const item = ctx.doorsRef.current.find((d) => d.id === sid);
      if (item) ctx.handleReattachRef.current(item, { enterPassthrough: false });
    } else {
      ctx.minimizePane(sid);
    }
    return true;
  }

  if (key === 't' && sid && ctx.selectedTypeRef.current === 'pane') {
    e.preventDefault();
    e.stopPropagation();
    toggleSessionTodo(sid);
    return true;
  }

  if (key === 'a' && sid && ctx.selectedTypeRef.current === 'pane') {
    e.preventDefault();
    e.stopPropagation();
    dismissSessionAlert(sid);
    // A browser Surface has no alert to explain.
    if (hasTerminal(surfaceKindFromParams(ctx.nav.paneParams(sid)))) openHeaderContext(ctx, sid, 'properties');
    return true;
  }

  if (key === 'z' && sid) {
    e.preventDefault();
    e.stopPropagation();
    ctx.wallActionsRef.current.onZoom(sid);
    return true;
  }

  const tabCommand = TAB_KEYS[key];
  if (tabCommand && sid) {
    e.preventDefault();
    e.stopPropagation();
    // A Door, or a pane without tabs (a terminal, an iframe), consumes it.
    if (ctx.selectedTypeRef.current === 'pane') runTabCommand(sid, tabCommand);
    return true;
  }

  const contextMode = CONTEXT_OPEN_KEYS[key];
  if (contextMode && sid && ctx.selectedTypeRef.current === 'pane') {
    e.preventDefault();
    e.stopPropagation();
    openHeaderContext(ctx, sid, contextMode);
    return true;
  }

  return false;
}
