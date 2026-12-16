import { createWorkspace, getActiveWorkspaceId, getWorkspacesSnapshot } from '../../../lib/workspace-store';
import { activateWorkspaceTab, enterWorkspace, requestWorkspaceClose, requestWorkspaceRename } from '../workspace-lifecycle';
import { commandKey, type WallKeyboardCtx } from './types';
import { isWorkspaceSelection } from '../wall-types';
import { getWorkspaceUiSnapshot, openOverflowMenu } from '../../../lib/workspace-ui-store';

/** Command-mode Workspace navigation, close, and rename. Bare Walls leave these keys unbound. */
export function handleWorkspaceShortcuts(e: KeyboardEvent, ctx: WallKeyboardCtx): boolean {
  if (ctx.workspaceId === undefined) return false;
  // Bare keys only: a modified key is a clipboard or host chord.
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  const key = commandKey(e);
  if ((key === 'x' || key === 'k') && ctx.selectedTypeRef.current === 'workspace') {
    e.preventDefault();
    e.stopPropagation();
    const id = ctx.selectedIdRef.current;
    if (id) requestWorkspaceClose(id);
    return true;
  }
  if (e.key === ',' && ctx.selectedTypeRef.current === 'workspace') {
    e.preventDefault();
    e.stopPropagation();
    const id = ctx.selectedIdRef.current;
    if (id) requestWorkspaceRename(id);
    return true;
  }
  if (e.key === 'Enter') {
    const kind = ctx.selectedTypeRef.current;
    if (isWorkspaceSelection(kind)) {
      e.preventDefault();
      e.stopPropagation();
      if (kind === 'workspace-more') openOverflowMenu();
      else if (kind === 'workspace-new') void enterWorkspace(createWorkspace().id);
      else {
        const id = ctx.selectedIdRef.current;
        if (id === getActiveWorkspaceId()) void enterWorkspace(id);
        else if (id) void activateWorkspaceTab(id);
      }
      return true;
    }
  }
  if (!/^[1-9]$/.test(e.key)) return false;

  e.preventDefault();
  e.stopPropagation();
  // The nth tab on screen, the sidebar's first, with its tab selected; a tab
  // in the "N more…" dropdown has no number, and out of range does nothing.
  const hidden = new Set(getWorkspaceUiSnapshot().overflowIds);
  const target = getWorkspacesSnapshot().workspaces.filter((workspace) => !hidden.has(workspace.id))[Number(e.key) - 1];
  if (target) void activateWorkspaceTab(target.id);
  return true;
}
