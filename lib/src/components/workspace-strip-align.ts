import { useLayoutEffect, type RefObject } from 'react';
import type { WorkspaceSidebar } from '../lib/workspace-store';

/**
 * Floors the sidebar's slot in the strip at the main column's edge plus the
 * pane gutter while the sidebar is expanded. The strip renders in the host's
 * bar, sharing no containing block with the Window's grid, so it reads the
 * edge from the grid as drawn: the column's width keeps one source. Main's box
 * starts a gutter inside the sidebar's (`WorkspaceWindow`), so the sidebar's
 * box ends where main's panes begin.
 *
 * Writes a style, never React state: a resize re-lays out the bar without
 * rendering the strip.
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
      const edge = grid.getBoundingClientRect().left + parseFloat(getComputedStyle(wall).width);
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
