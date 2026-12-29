import { listenToWindow } from "./window-label";
import { workspaceDropTarget } from "./workspace-tabs";

/**
 * The caret another window's drag draws in this window's strip
 * (`docs/specs/standalone.md` → "Dragging a Workspace between windows"). Rust
 * pushes the hovered point, and clears it in the window the pointer left, so a
 * caret can never be stranded.
 *
 * Its whole job is to make the hit test's guess visible before the release:
 * the OS exposes no z-order, so a drag over stacked windows picks the most
 * recently focused, and this is where a wrong guess shows.
 */

/** Viewport x of the insertion line, or null while nothing is hovering. */
let caretX: number | null = null;
const listeners = new Set<() => void>();

export function subscribeDropCaret(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function getDropCaretX(): number | null {
  return caretX;
}

export function initDropCaret(): void {
  void listenToWindow<{ x: number; y: number } | null>("dormouse://workspace-drop-hover", (event) => {
    let next: number | null = null;
    if (event.payload) {
      const { index, rect } = workspaceDropTarget(event.payload.x);
      if (rect) next = index === undefined ? rect.right : rect.left;
    }
    if (next === caretX) return;
    caretX = next;
    for (const listener of listeners) listener();
  });
}
