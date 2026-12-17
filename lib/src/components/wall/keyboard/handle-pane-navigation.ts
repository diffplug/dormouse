import { ARROW_OPPOSITES, isArrowKey, type ArrowKey, type NavHistoryRef, type WallKeyboardCtx } from './types';
import { getWorkspacesSnapshot } from '../../../lib/workspace-store';
import { isWorkspaceSelection, stripTargetOfSelection } from '../wall-types';
import { getWorkspaceUiSnapshot } from '../../../lib/workspace-ui-store';
import { WORKSPACE_MORE, type WorkspaceStripTarget } from '../../workspace-tab-elements';
import { getWallHandle, type WallHandle } from '../wall-handles';
import { nearestInDirection } from '../../../lib/lath/layout';
import { directionForArrow } from '../lath-wall-engine';
import type { WorkspaceId } from '../../../lib/session-types';

/** The other shown column an arrow leads into from this Wall's edge: main's
 *  left is the expanded sidebar, the sidebar's right is main. */
function wallAcross(workspaceId: WorkspaceId | undefined, dir: ArrowKey): WallHandle | null {
  const { mainId, sidebar } = getWorkspacesSnapshot();
  if (!sidebar || sidebar.collapsed) return null;
  const to = dir === 'ArrowLeft' && workspaceId === mainId ? sidebar.id
    : dir === 'ArrowRight' && workspaceId === sidebar.id ? mainId : null;
  return to === null ? null : getWallHandle(to);
}

/**
 * Plain arrow navigation: across panes (tiled), or across doors (in the
 * baseboard), with backtracking via the NavHistoryRef.
 */
export function handlePaneNavigation(
  e: KeyboardEvent,
  ctx: WallKeyboardCtx,
  navHistory: NavHistoryRef,
): boolean {
  if (!isArrowKey(e.key) || e.metaKey || e.ctrlKey || e.altKey) {
    return false;
  }
  e.preventDefault();
  e.stopPropagation();

  const sid = ctx.selectedIdRef.current;
  if (!sid) return true;

  const dir = e.key;
  const currentType = ctx.selectedTypeRef.current;
  const currentDoors = ctx.doorsRef.current;

  if (isWorkspaceSelection(currentType)) {
    if (dir === 'ArrowDown') ctx.returnToPane();
    else if (dir === 'ArrowLeft' || dir === 'ArrowRight') {
      // The strip as drawn: the tabs on screen, then "N more…" while it shows.
      const { overflowIds } = getWorkspaceUiSnapshot();
      const targets: WorkspaceStripTarget[] = [
        ...getWorkspacesSnapshot().workspaces.map(workspace => workspace.id).filter(id => !overflowIds.includes(id)),
        ...(overflowIds.length > 0 ? [WORKSPACE_MORE] as const : []),
        null,
      ];
      const index = targets.indexOf(stripTargetOfSelection(currentType, sid));
      const next = index + (dir === 'ArrowLeft' ? -1 : 1);
      if (index >= 0 && next >= 0 && next < targets.length) ctx.selectWorkspace(targets[next]);
    }
    return true;
  }

  if (currentType === 'door') {
    if (dir === 'ArrowUp') {
      const panes = ctx.nav.panes();
      if (panes.length > 0) ctx.selectPane(panes[panes.length - 1]);
      return true;
    }
    const doorIdx = currentDoors.findIndex((d) => d.id === sid);
    if (dir === 'ArrowLeft' && doorIdx > 0) ctx.selectDoor(currentDoors[doorIdx - 1].id);
    else if (dir === 'ArrowRight' && doorIdx < currentDoors.length - 1) ctx.selectDoor(currentDoors[doorIdx + 1].id);
    else wallAcross(ctx.workspaceId, dir)?.arriveByArrow(dir, null);
    return true;
  }

  const hist = navHistory.current;
  const origin = hist && hist.at === sid && ARROW_OPPOSITES[dir] === hist.direction ? hist.fromId : undefined;
  // Past this Wall's edge, or from its zoomed pane, the other column's panes
  // continue the plane; an origin there is the breadcrumb a crossing left.
  const across = wallAcross(ctx.workspaceId, dir);
  if (across) {
    const rects = ctx.nav.windowRects();
    const from = rects.get(sid);
    if (from && !nearestInDirection(rects, from, directionForArrow(dir), sid)
      && across.arriveByArrow(dir, { id: sid, rect: from, origin })) return true;
  }

  if (origin && ctx.nav.hasPane(origin)) {
    navHistory.current = { direction: dir, fromId: sid, at: origin };
    ctx.selectPane(origin);
    return true;
  }

  const targetId = ctx.nav.findInDirection(sid, dir);
  if (targetId) {
    navHistory.current = { direction: dir, fromId: sid, at: targetId };
    ctx.selectPane(targetId);
  } else if (dir === 'ArrowDown' && currentDoors.length > 0) {
    ctx.selectDoor(currentDoors[0].id);
  } else if (dir === 'ArrowUp' && ctx.workspaceId !== undefined) {
    ctx.selectWorkspace(getWorkspacesSnapshot().activeId);
  }
  return true;
}
