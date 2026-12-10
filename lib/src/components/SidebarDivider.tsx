import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { PANE_GUTTER_PX, SASH_HIT_PX } from './design';
import { shieldFrames } from '../lib/frame-shield';
import { subscribeDragCancel } from '../lib/drag-cancel';
import { setSidebarWidth } from '../lib/workspace-store';

/** The drag's width, in CSS pixels, while one is live; `SIDEBAR_WIDTH` reads it
 *  ahead of the stored width, and the clamp still applies. */
export const SIDEBAR_DRAG_VAR = '--sidebar-drag-px';

let resizing = false;
let deadline: ReturnType<typeof setTimeout> | undefined;
const settled = new Set<() => void>();

/** Whether the sidebar's edge is moving, by a divider drag or the collapse
 *  and expand slide: terminals fit once it stops, as they do at a sash's
 *  release. */
export function sidebarResizing(): boolean {
  return resizing;
}

/** The edge stopped, on its last width: wake the fits it held off, which no
 *  resize would. */
export function subscribeSidebarSettled(listener: () => void): () => void {
  settled.add(listener);
  return () => { settled.delete(listener); };
}

/** `deadlineMs`: settle by then whatever happens, so a slide whose end event
 *  never comes cannot hold fits off for good. */
export function setSidebarResizing(next: boolean, deadlineMs?: number): void {
  clearTimeout(deadline);
  resizing = next;
  if (next && deadlineMs !== undefined) deadline = setTimeout(() => setSidebarResizing(false), deadlineMs);
  if (!next) settled.forEach((listener) => listener());
}

/**
 * The divider between the sidebar and main, dragged as a split's sash is: the
 * same hit target over the gutter and cursor, Escape or a real blur reverting,
 * iframes shielded. The width follows the pointer through a CSS variable on
 * the grid, so neither the Window nor the strip renders per frame, and lands
 * in the store once, at release, as the width CSS showed. A drag lives no
 * longer than its divider: whatever collapses, unpins, or replaces the
 * sidebar under it unmounts the divider, which reverts the drag.
 */
export function SidebarDivider() {
  const cancelDrag = useRef<(() => void) | null>(null);
  // A layout cleanup, which React runs before it restyles the grid in the
  // same commit, so the Window's own transition is the one that stays.
  useLayoutEffect(() => () => cancelDrag.current?.(), []);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || resizing) return;
    const grid = e.currentTarget.parentElement!;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    // The sidebar's column ends one gutter short of its width.
    const shown = () => parseFloat(getComputedStyle(grid).gridTemplateColumns) + PANE_GUTTER_PX;
    const start = shown();
    const startX = e.clientX;
    const transition = grid.style.transition;
    grid.style.transition = 'none';
    setSidebarResizing(true);
    const onMove = (move: PointerEvent) => grid.style.setProperty(SIDEBAR_DRAG_VAR, `${start + move.clientX - startX}px`);
    const end = (commit: boolean) => {
      cancelDrag.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      unsubscribeCancel();
      releaseShield();
      const width = Math.round(shown());
      if (commit) flushSync(() => setSidebarWidth(width));
      grid.style.removeProperty(SIDEBAR_DRAG_VAR);
      // Lay out the released width before the slide's transition returns.
      void getComputedStyle(grid).gridTemplateColumns;
      grid.style.transition = transition;
      setSidebarResizing(false);
    };
    const onUp = (up: PointerEvent) => { onMove(up); end(true); };
    const onCancel = () => end(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    const unsubscribeCancel = subscribeDragCancel(onCancel);
    const releaseShield = shieldFrames();
    cancelDrag.current = onCancel;
  };
  return (
    <div
      data-sidebar-divider
      className="relative z-20 col-start-2 row-start-1 cursor-col-resize touch-none justify-self-start"
      style={{ width: SASH_HIT_PX, marginLeft: (PANE_GUTTER_PX - SASH_HIT_PX) / 2 }}
      onPointerDown={onPointerDown}
    />
  );
}
