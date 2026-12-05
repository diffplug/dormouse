import type { ToolAnnounce } from '@dor-tools/api/protocol';

export type ToolSaveEndpoint = Readonly<{ port: number; path: string }>;

/** Identity lasts through equivalent announcements. A run boundary discards it,
 * so a replacement using the very same address still has a distinct endpoint. */
export function announcedSaveEndpoint(previous: ToolSaveEndpoint | null, announce: ToolAnnounce): ToolSaveEndpoint | null {
  if (announce.port === null || !announce.save) return null;
  if (previous?.port === announce.port && previous.path === announce.save) return previous;
  return { port: announce.port, path: announce.save };
}
