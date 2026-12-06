/**
 * A brief flash of a Surface's pane header, keyed by Surface id: raised on a
 * pane `dor webview` or `dor iframe` reused, so the eye finds where the page
 * went. The header, not the body: a pane webview paints over its body.
 */
import { useSyncExternalStore } from 'react';

/** Outlasts `.animate-surface-flash` in `wall.css`, which then has ended. */
const SURFACE_FLASH_MS = 1000;

const flashes = new Map<string, number>();
const listeners = new Set<() => void>();
let next = 0;

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Flash the Surface's header: a header mounting within the flash shows it too. */
export function flashSurface(id: string): void {
  const flash = ++next;
  flashes.set(id, flash);
  notify();
  setTimeout(() => {
    if (flashes.get(id) !== flash) return;
    flashes.delete(id);
    notify();
  }, SURFACE_FLASH_MS);
}

/** The Surface's flash in progress, a key that changes per flash, else null. */
export function useSurfaceFlash(id: string): number | null {
  return useSyncExternalStore(subscribe, () => flashes.get(id) ?? null);
}
