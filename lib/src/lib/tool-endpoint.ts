import type { ToolAnnounce } from 'dor-tools-lib/osc';

/** Which announced path the host's request goes to: `save` saves, `state`
 *  only reports the run's unsaved state. */
export type ToolEndpointKind = 'save' | 'state';

export type ToolEndpoint = Readonly<{ port: number; path: string }>;
export type ToolEndpoints = Readonly<Record<ToolEndpointKind, ToolEndpoint | null>>;

/** Identity lasts through equivalent announcements. A run boundary discards it,
 * so a replacement using the very same address still has a distinct endpoint. */
function announcedEndpoint(previous: ToolEndpoint | null, announce: ToolAnnounce, kind: ToolEndpointKind): ToolEndpoint | null {
  const path = announce[kind];
  if (announce.port === null || !path) return null;
  if (previous?.port === announce.port && previous.path === path) return previous;
  return { port: announce.port, path };
}

/** Each kind's endpoint after `announce`, keeping `previous`'s identities where it repeats them. */
export const announcedEndpoints = (previous: ToolEndpoints | undefined, announce: ToolAnnounce): ToolEndpoints => ({
  save: announcedEndpoint(previous?.save ?? null, announce, 'save'),
  state: announcedEndpoint(previous?.state ?? null, announce, 'state'),
});
