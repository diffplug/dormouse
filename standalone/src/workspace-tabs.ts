import type { WorkspaceId } from "dormouse-lib/lib/session-types";
import { workspaceStripElement, workspaceTabElement, workspaceTabElements } from "dormouse-lib/components/workspace-tab-elements";

/**
 * One scan of this window's Workspace strip, shared by everything that has to
 * measure it: the drop index an arriving Workspace takes, the caret another
 * window's drag draws, and where a torn-out tab should sit under the cursor
 * (`docs/specs/standalone.md` → "Dragging a Workspace between windows").
 *
 * The strip renders in the AppBar, outside every Wall, so the DOM is the only
 * thing all three of them share.
 */

export interface WorkspaceDropTarget {
  /** The index a drop takes. Undefined appends, which is also what a drop past
   *  the last tab means. */
  index: number | undefined;
  /** The box the caret draws against: the tab the drop goes before, else the
   *  last tab, else — no tabs at all — the strip's start. Null with no strip. */
  rect: DOMRect | null;
  /** Which edge of `rect` the caret takes. */
  edge: "left" | "right";
}

/** Where a drop at viewport `x` lands in this window's strip. */
export function workspaceDropTarget(x: number): WorkspaceDropTarget {
  const elements = workspaceTabElements();
  const index = elements.findIndex((tab) => {
    const rect = tab.getBoundingClientRect();
    return x < rect.left + rect.width / 2;
  });
  if (index !== -1) return { index, rect: elements[index].getBoundingClientRect(), edge: "left" };
  const last = elements[elements.length - 1];
  if (last) return { index: undefined, rect: last.getBoundingClientRect(), edge: "right" };
  return { index: undefined, rect: workspaceStripElement()?.getBoundingClientRect() ?? null, edge: "left" };
}

/** One Workspace's tab box, or null when it is not rendered. */
export function workspaceTabRect(workspaceId: WorkspaceId): DOMRect | null {
  return workspaceTabElement(workspaceId)?.getBoundingClientRect() ?? null;
}
