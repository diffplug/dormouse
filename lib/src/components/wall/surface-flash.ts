/**
 * A brief flash of a Surface's pane header, keyed by Surface id: raised on a
 * pane `dor webview` or `dor iframe` reused, so the eye finds where the page
 * went. The header, not the body: a pane webview paints over its body.
 */
import { useSyncExternalStore } from 'react';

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

/** Flash the Surface's header, until its animation ends. */
export function flashSurface(id: string): void {
  flashes.set(id, ++next);
  notify();
}

/** The Surface's flash in progress, a key that changes per flash, else null;
 *  `end` clears it once its animation has played. */
export function useSurfaceFlash(id: string): { flash: number | null; end(): void } {
  const flash = useSyncExternalStore(subscribe, () => flashes.get(id) ?? null);
  return {
    flash,
    end: () => {
      if (flashes.get(id) !== flash) return;
      flashes.delete(id);
      notify();
    },
  };
}
