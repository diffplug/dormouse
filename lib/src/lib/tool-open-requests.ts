import { PREVIEW_SUPERSEDED_ERROR } from 'dor/commands/types';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import type { ToolOpen } from '@dor-tools/api/osc';
import { dispatchDorControlRequest } from './platform/dor-control-dispatch';
import type { TerminalProtocolEvent } from './terminal-protocol';
import { getInheritableCwd } from './terminal-state-store';

/** Each Session's newest OSC 367 `open`, so a failed activate's retry never
 *  overtakes a newer request from the same Tool. */
const newest = new Map<string, number>();

/**
 * Act on a Session's OSC 367 `open` requests as `dor open` from that Session,
 * in stream order (`docs/specs/dor-tool.md` -> OSC 367). Called for live output
 * only: replay never re-opens anything. The Tool gets no reply. Only the run
 * the host launched in that PTY gets here (`ToolLaunchLatch`, at the PTY
 * owner's parse); the request's handler refuses a Session that is not a Tool.
 */
export function dispatchToolOpens(id: string, events: readonly TerminalProtocolEvent[]): void {
  for (const event of events) if (event.kind === 'toolOpen') dispatchToolOpen(id, event.open);
}

function dispatchToolOpen(id: string, { path, place, trusted, fragment, proof }: ToolOpen): void {
  const sequence = (newest.get(id) ?? 0) + 1;
  newest.set(id, sequence);
  // A document link resolves from here only for a Tool showing no document.
  const cwd = getInheritableCwd(id) ?? directoryOf(path);
  // A document link, one replacing its Tool or one the user did not pick (no
  // `trusted` with a proof, which the handler checks), reports its own
  // failure (docs/specs/dor-tool.md -> Document navigation).
  const claim = trusted ? proof : undefined;
  if (place === 'self' || (place === 'new' && claim === undefined)) {
    return requestOpen(id, { file: path, link: place === 'self' ? 'current' : 'new', fragment, cwd }, claim);
  }
  const open = (preview: boolean, settled?: (failed: boolean) => void) =>
    requestOpen(id, { file: path, preview, fragment, cwd }, claim, settled);
  open(place === 'preview', (failed) => {
    // A failed activate shows its failure in the slot as a failed select does.
    if (failed && place === 'new' && newest.get(id) === sequence) open(true);
  });
}

/** `proof` is the one a `trusted` open carried, which the handler checks. */
function requestOpen(id: string, params: Record<string, unknown>, proof: string | undefined, settled?: (failed: boolean) => void): void {
  dispatchDorControlRequest({
    requestId: `osc-open-${crypto.randomUUID()}`,
    surfaceId: id,
    method: SURFACE_CONTROL_METHODS.tool,
    params: { ...params, fresh: false, minimized: false },
  }, (response) => settled?.(!response.ok && response.error !== PREVIEW_SUPERSEDED_ERROR), { oscOpen: true, oscProof: proof });
}

/** The parent of an absolute native path; a root keeps its separator. */
export function directoryOf(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const dir = path.slice(0, cut);
  return /^([A-Za-z]:)?$/.test(dir) ? path.slice(0, cut + 1) : dir;
}
