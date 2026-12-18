import { PREVIEW_SUPERSEDED_ERROR } from 'dor/commands/types';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import type { ToolOpen } from '@dor-tools/api/osc';
import { dispatchDorControlRequest } from './platform/dor-control-dispatch';
import type { ToolEvent } from './tool-events';
import { getInheritableCwd } from './terminal-state-store';

/** Each Session's newest OSC 367 `open`, so a failed activate's retry never
 *  overtakes a newer request from the same Tool. */
const newest = new Map<string, number>();

/**
 * Act on a Session's OSC 367 `open` requests as `dor open` from that Session,
 * in stream order (`docs/specs/dor-tool.md` -> OSC 367). Called for live events
 * only: replay never re-opens anything. The Tool gets no reply. Only a message
 * under the run's live key gets here (`ToolRunKeys`, at the PTY owner); the
 * request's handler refuses a Session that is not a Tool.
 */
export function dispatchToolOpens(id: string, events: readonly ToolEvent[]): void {
  for (const event of events) if (event.kind === 'toolOpen') dispatchToolOpen(id, event.open);
}

function dispatchToolOpen(id: string, { path, place, trusted, fragment, slot }: ToolOpen): void {
  const sequence = (newest.get(id) ?? 0) + 1;
  newest.set(id, sequence);
  // A document link resolves from here only for a Tool showing no document.
  const cwd = getInheritableCwd(id) ?? directoryOf(path);
  // A document link, one replacing its Tool or one the user did not pick,
  // reports its own failure (docs/specs/dor-tool.md -> Document navigation).
  if (place === 'self' || (place === 'new' && !trusted)) {
    return requestOpen(id, { file: path, link: place === 'self' ? 'current' : 'new', fragment, cwd }, trusted);
  }
  // A slot names which preview pane, read only on a `preview` place: a failed
  // `new` retries in the unkeyed slot.
  const keyed = place === 'preview' && slot !== undefined ? { slot } : {};
  const open = (preview: boolean, settled?: (failed: boolean) => void) =>
    requestOpen(id, { file: path, preview, fragment, cwd, ...(preview ? keyed : {}) }, trusted, settled);
  open(place === 'preview', (failed) => {
    // A failed activate shows its failure in the slot as a failed select does.
    if (failed && place === 'new' && newest.get(id) === sequence) open(true);
  });
}

function requestOpen(id: string, params: Record<string, unknown>, trusted: boolean, settled?: (failed: boolean) => void): void {
  dispatchDorControlRequest({
    requestId: `osc-open-${crypto.randomUUID()}`,
    surfaceId: id,
    method: SURFACE_CONTROL_METHODS.tool,
    params: { ...params, fresh: false, minimized: false },
  }, (response) => settled?.(!response.ok && response.error !== PREVIEW_SUPERSEDED_ERROR), { oscOpen: true, oscTrusted: trusted });
}

/** Roots keep their separator. In a decoded URI, a backslash is filename data. */
export function directoryOf(path: string, syntax: 'native' | 'uri' = 'native'): string {
  const slash = path.lastIndexOf('/');
  const cut = syntax === 'uri' ? slash : Math.max(slash, path.lastIndexOf('\\'));
  const dir = path.slice(0, cut);
  return /^([A-Za-z]:)?$/.test(dir) ? path.slice(0, cut + 1) : dir;
}
