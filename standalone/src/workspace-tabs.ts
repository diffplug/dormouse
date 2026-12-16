import type { WorkspaceId } from "dormouse-lib/lib/session-types";
import { workspaceTabElement, workspaceTabElements } from "dormouse-lib/components/workspace-tab-elements";
import { getWorkspacesSnapshot } from "dormouse-lib/lib/workspace-store";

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
  /** The box the caret draws against — the tab at `index`, or the last one when
   *  appending. Null when the strip has no tabs at all. */
  rect: DOMRect | null;
}

/** Where a drop at viewport `x` lands in this window's strip: never before its
 *  sidebar, as the store clamps the drop itself. */
export function workspaceDropTarget(x: number): WorkspaceDropTarget {
  // The tabs on screen, in store order with the sidebar's first; a tab in the
  // "N more…" dropdown is not among them, so a drop takes the store index of
  // the tab it lands before.
  const elements = workspaceTabElements();
  const { sidebar, workspaces } = getWorkspacesSnapshot();
  const first = sidebar ? 1 : 0;
  const found = elements.findIndex((tab) => {
    const rect = tab.getBoundingClientRect();
    return x < rect.left + rect.width / 2;
  });
  const at = found === -1 ? -1 : Math.max(found, first);
  if (at !== -1 && at < elements.length) {
    const index = workspaces.findIndex((workspace) => workspace.id === elements[at].dataset.workspaceTab);
    return { index, rect: elements[at].getBoundingClientRect() };
  }
  const last = elements[elements.length - 1];
  return { index: undefined, rect: last ? last.getBoundingClientRect() : null };
}

/** One Workspace's tab box, or null when it is not rendered. */
export function workspaceTabRect(workspaceId: WorkspaceId): DOMRect | null {
  return workspaceTabElement(workspaceId)?.getBoundingClientRect() ?? null;
}
