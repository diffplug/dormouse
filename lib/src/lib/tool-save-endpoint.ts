import type { ToolAnnounce } from 'dor-tools-lib/osc';

/** Which announced path the host's request goes to: `save` saves, `state`
 *  only reports the run's unsaved state. */
export type ToolEndpointKind = 'save' | 'state';

export type ToolSaveEndpoint = Readonly<{ port: number; path: string }>;

/** Identity lasts through equivalent announcements. A run boundary discards it,
 * so a replacement using the very same address still has a distinct endpoint. */
export function announcedEndpoint(previous: ToolSaveEndpoint | null, announce: ToolAnnounce, kind: ToolEndpointKind): ToolSaveEndpoint | null {
  const path = announce[kind];
  if (announce.port === null || !path) return null;
  if (previous?.port === announce.port && previous.path === path) return previous;
  return { port: announce.port, path };
}
