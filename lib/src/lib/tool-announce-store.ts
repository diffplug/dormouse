/**
 * Per-Session record of the latest `serve` announcement
 * (`docs/specs/dor-tool.md` -> Serving, Tool channel).
 *
 * The PTY owner's live events and a replay's held reports feed this store
 * through `recordToolEvents` in `./tool-events.ts`.
 * Renderer state: the save endpoint kept here only matches a save reply to
 * its run; the PTY owner's `ToolRunGate` holds the one the host POSTs to.
 *
 * **Recording is not acting.** An announcement from an ordinary terminal lands
 * here and does nothing — only a tool-designated Session reads it, and even
 * then it only *selects among* the ports the scan found. A message alone never
 * creates surfaces.
 */
import type { ToolAnnounce } from '@dor-tools/api/protocol';
import { announcedSaveEndpoint, type ToolSaveEndpoint } from './tool-save-endpoint';

const announces = new Map<string, { announce: ToolAnnounce; saveEndpoint: ToolSaveEndpoint | null }>();
const listeners = new Set<(id: string) => void>();

/** Last-write-wins: the announcement is re-emittable, so a tool that changes
 *  its port or its name simply says so again. */
export function recordToolAnnounce(id: string, announce: ToolAnnounce): void {
  const previous = announces.get(id);
  announces.set(id, { announce, saveEndpoint: announcedSaveEndpoint(previous?.saveEndpoint ?? null, announce) });
  // The serving poll retries an unchanged destination; only a new one is news.
  if ((previous?.announce.port ?? null) === announce.port && previous?.announce.path === announce.path) return;
  for (const listener of listeners) listener(id);
}

/** Called with the Session id when a recorded announcement names a port or
 *  path the stored one did not, never on a clear. */
export function subscribeToToolAnnounces(listener: (id: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Drop a Session's announcement when it dies, so a recycled pane id cannot
 *  inherit the previous tenant's port hint. */
export function clearToolAnnounce(id: string): void {
  announces.delete(id);
}

export function getToolAnnounce(id: string): ToolAnnounce | null {
  return announces.get(id)?.announce ?? null;
}

export function getToolSaveEndpoint(id: string): ToolSaveEndpoint | null {
  return announces.get(id)?.saveEndpoint ?? null;
}

/** Test seam. */
export function resetToolAnnounces(): void {
  announces.clear();
}
