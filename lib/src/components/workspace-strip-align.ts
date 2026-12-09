import { useLayoutEffect, type RefObject } from 'react';
import { PANE_GUTTER_PX } from './design';
import type { WorkspaceSidebar } from '../lib/workspace-store';

/**
 * Floors the sidebar's slot in the strip at the main column's edge plus the
 * pane gutter while the sidebar is expanded. The strip renders in the host's
 * bar, sharing no containing block with the Window's grid, so it reads the
 * edge from the grid as drawn: the column's width keeps one source. Main's box
 * starts a gutter inside the sidebar's (`WorkspaceWindow`), so the sidebar's
 * box ends where main's panes begin.
 * The same edge breaks the host's join band (`TabWallJoin`) across the gutter.
 *
 * Writes styles, never React state: a resize re-lays out the bar without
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
    const band = document.querySelector<HTMLElement>('[data-tab-wall-join]');
    const align = () => {
      // The computed width, not the box: the Wall's presentation transforms.
      const edge = grid.getBoundingClientRect().left + parseFloat(getComputedStyle(wall).width);
      const slotLeft = slot.getBoundingClientRect().left;
      const bandLeft = band?.getBoundingClientRect().left ?? 0;
      // Every read before either write, so neither forces a second layout.
      slot.style.minWidth = `${Math.max(0, edge - slotLeft)}px`;
      if (!band) return;
      const end = edge - bandLeft;
      const start = end - PANE_GUTTER_PX;
      band.style.maskImage = `linear-gradient(to right, #000 ${start}px, transparent ${start}px, transparent ${end}px, #000 ${end}px)`;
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
      if (band) band.style.maskImage = '';
    };
  }, [slotRef, expanded]);
}
