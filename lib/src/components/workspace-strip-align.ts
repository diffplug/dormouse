import { useLayoutEffect, type RefObject } from 'react';
import { PANE_GUTTER_PX } from './design';
import type { WorkspaceSidebar } from '../lib/workspace-store';

/**
 * Starts the main tabs over the main column while the sidebar is expanded: the
 * sidebar's slot in the strip (its tab, then empty space) gets a min-width
 * reaching the main column's left edge plus the pane gutter, so the first main
 * tab lines up with the main Wall's panes.
 *
 * The edge is read from the Window's grid as drawn — its left plus the sidebar
 * Wall's laid-out width — so the column's width has one source, wherever it is
 * set. The strip renders in the host's bar, sharing no containing block with
 * that grid, so it measures rather than computes.
 *
 * Writes a style, never React state: a resize re-lays out the bar without
 * rendering the strip. A sidebar tab wider than its column overflows the
 * min-width and the main tabs follow it; a collapsed sidebar, or no Window on
 * the page (strip-only stories), leaves it unset.
 */
export function useMainColumnAlignment(slotRef: RefObject<HTMLElement | null>, sidebar: WorkspaceSidebar | null): void {
  const expanded = sidebar && !sidebar.collapsed ? sidebar.id : null;
  useLayoutEffect(() => {
    const slot = slotRef.current;
    // Scanned rather than selected: a Workspace id is not escaped for a selector.
    const wall = expanded === null ? undefined
      : [...document.querySelectorAll<HTMLElement>('[data-workspace-wall]')].find((element) => element.dataset.workspaceWall === expanded);
    const grid = wall?.parentElement;
    if (!slot || !wall || !grid) return;
    const align = () => {
      // The computed width, not the box: the Wall's presentation transforms.
      const edge = grid.getBoundingClientRect().left + parseFloat(getComputedStyle(wall).width) + PANE_GUTTER_PX;
      slot.style.minWidth = `${Math.max(0, edge - slot.getBoundingClientRect().left)}px`;
    };
    align();
    // The column's own width changes as the window does past its cap; the
    // window's resize also covers a grid that moves without resizing.
    const observer = new ResizeObserver(align);
    observer.observe(wall);
    window.addEventListener('resize', align);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', align);
      slot.style.minWidth = '';
    };
  }, [slotRef, expanded]);
}
