import { vi } from 'vitest';

/**
 * Lay the Workspace strip out in jsdom, which lays nothing out, as a browser
 * would with `room()` px for its tabs and "N more…": every tab 100 wide, the
 * control 60, `+` nothing, and the host's space after the strip at its floor.
 * Other elements keep jsdom's own rects.
 */
export function mockStripLayout(room: () => number): void {
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.dataset.workspaceTab ? 100 : this.dataset.workspaceMore ? 60 : null;
    if (width === null) return rect.call(this);
    return { left: 0, right: width, width, top: 0, bottom: 24, height: 24, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.querySelector(':scope > div > [data-workspace-new]')) return room();
    return this.previousElementSibling?.matches('[data-workspace-strip]') ? 32 : 0;
  });
}
