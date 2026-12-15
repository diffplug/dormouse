/** The strip itself, whose bounds a pane drag over the tabs claims. */
export function workspaceStripElement(): HTMLElement | null {
  return document.querySelector('[data-workspace-strip]');
}

/** The strip's "N more…" control among its selection targets. */
export const WORKSPACE_MORE = Symbol('workspace-more');

/** What a selection in the strip rests on: a tab's Workspace id, the "N more…"
 *  control, or null for the New Workspace button. */
export type WorkspaceStripTarget = string | typeof WORKSPACE_MORE | null;

/** A Workspace tab on screen: one in the "N more…" dropdown stays mounted,
 *  unseen, for measuring. */
export const SHOWN_TAB_SELECTOR = '[data-workspace-tab]:not([data-workspace-tab-overflow])';
/** "N more…" while anything is hidden. */
export const SHOWN_MORE_SELECTOR = '[data-workspace-more="shown"]';

/** Every Workspace tab on screen, in strip order. The strip renders outside
 *  every Wall, so the DOM is what its measurers share. */
export function workspaceTabElements(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(SHOWN_TAB_SELECTOR)];
}

/** The strip lives outside the Wall; keyboard selection and its ring resolve
 *  the same rendered target. Null when it is not on screen. */
export function workspaceTabElement(target: WorkspaceStripTarget): HTMLElement | null {
  if (target === null) return document.querySelector('[data-workspace-new]');
  if (target === WORKSPACE_MORE) return document.querySelector(SHOWN_MORE_SELECTOR);
  // Scanned rather than selected: a Workspace id is generated, not escaped, and
  // an attribute selector over one is a needless way to throw.
  return workspaceTabElements().find(element => element.dataset.workspaceTab === target) ?? null;
}
