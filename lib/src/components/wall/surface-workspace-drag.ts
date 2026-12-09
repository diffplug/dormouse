import { workspaceStripElement, workspaceTabElement, workspaceTabElements } from '../workspace-tab-elements';
import { getWallHandle, wallHandleOwning, type WallHandle } from './wall-handles';
import { requestSurfaceMove, surfaceMoveRefusal } from './surface-move';
import type { DropTarget } from '../../lib/lath/ops';

/** A pane press owns this path; only a tab press owns reorder/tear-out. It
 *  claims the strip's bounds and every other shown Wall's (a sidebar beside
 *  main), leaving the source Wall's own layout to the source's drag. */
export interface SurfaceWorkspaceDrag {
  hover(id: string, x: number, y: number): boolean;
  drop(id: string, x: number, y: number): boolean;
  end(): void;
}

let highlighted: HTMLElement | null = null;
/** The other Wall showing a drop preview. */
let previewing: WallHandle | null = null;

const inside = (r: DOMRect, x: number, y: number) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
/** Read live bounds: titles, tab scrolling and CLI reorders can change them mid-drag. */
function targetAt(x: number, y: number): HTMLElement | null {
  const strip = workspaceStripElement();
  if (!strip || !inside(strip.getBoundingClientRect(), x, y)) return null;
  const targets = [...workspaceTabElements(), workspaceTabElement(null)];
  return targets.find(target => target && inside(target.getBoundingClientRect(), x, y)) ?? strip;
}
/** The shown Wall under the point other than the source's. */
function wallAt(source: WallHandle | null, x: number, y: number): WallHandle | null {
  for (const element of document.querySelectorAll<HTMLElement>('[data-workspace-wall][data-workspace-shown="true"]')) {
    const handle = getWallHandle(element.dataset.workspaceWall!);
    if (handle && handle !== source && inside(element.getBoundingClientRect(), x, y)) return handle;
  }
  return null;
}
/** The drop's destination, or null for the strip's gaps. */
function destinationOf(target: HTMLElement): { workspace: string } | { new: true } | null {
  if (target.hasAttribute('data-workspace-new')) return { new: true };
  return target.dataset.workspaceTab ? { workspace: target.dataset.workspaceTab } : null;
}
function eligible(id: string, target: HTMLElement): boolean {
  const destination = destinationOf(target);
  return !!destination && !surfaceMoveRefusal(wallHandleOwning(id), destination);
}
function highlight(target: HTMLElement | null): void {
  if (target === highlighted) return;
  highlighted?.removeAttribute('data-surface-drop');
  target?.setAttribute('data-surface-drop', '');
  highlighted = target;
}
/** Preview `id`'s drop in `wall` at the point, clearing any other Wall's;
 *  none where the move would be refused. Answers where it would land. */
function preview(id: string, wall: WallHandle | null, x: number, y: number): DropTarget | null {
  if (previewing !== wall) previewing?.previewSurfaceDrop(null);
  previewing = wall;
  if (!wall) return null;
  const refused = surfaceMoveRefusal(wallHandleOwning(id), { workspace: wall.workspaceId });
  return wall.previewSurfaceDrop(refused ? null : { x, y });
}
/** The strip target under the point, else the other shown Wall. */
function at(id: string, x: number, y: number): { target: HTMLElement | null; wall: WallHandle | null } {
  const target = targetAt(x, y);
  return { target, wall: target ? null : wallAt(wallHandleOwning(id), x, y) };
}
function end(): void {
  highlight(null);
  previewing?.previewSurfaceDrop(null);
  previewing = null;
}
export const surfaceWorkspaceDrag: SurfaceWorkspaceDrag = {
  hover(id, x, y) {
    const { target, wall } = at(id, x, y);
    highlight(target && eligible(id, target) ? target : null);
    preview(id, wall, x, y);
    // Strip gaps, disabled targets, and another Wall's misses consume the drop too.
    return target !== null || wall !== null;
  },
  drop(id, x, y) {
    const { target, wall } = at(id, x, y);
    // Read again here: the release's `end()` has already cleared the preview.
    const placement = preview(id, wall, x, y);
    end();
    if (wall) {
      if (placement) requestSurfaceMove(id, { workspace: wall.workspaceId }, placement);
      return true;
    }
    if (!target) return false;
    if (eligible(id, target)) requestSurfaceMove(id, destinationOf(target)!);
    return true;
  },
  end,
};
