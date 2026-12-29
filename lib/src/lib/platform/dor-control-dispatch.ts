import type { DorControlRequestPayload, DorControlResult } from 'dor/protocol';

/**
 * The webview end of the `dor` control transport, shared by every adapter that
 * receives control requests (Tauri, the browser sidecar, VS Code). Each host
 * carries the same three events over its own wire — `dor:controlRequest`,
 * `dor:controlResponse`, `dor:controlCancel` — and needs the same bookkeeping on
 * this side, so it lives here once instead of three times.
 *
 * A control request can outlive the client that made it: a parked `dor await`
 * blocks for minutes, and its client can time out or be Ctrl-C'd at any point.
 * The control server sends `dor:controlCancel` when that happens (or when its
 * own deadline fires), and the handler learns about it through the request's
 * `AbortSignal` — its cue to release whatever it armed, since nothing it
 * responds with can reach the client any more.
 *
 * Source of truth for the wire shapes: `dor/src/protocol.ts`.
 */

/** In-flight requests, keyed by `requestId`. Module-global because a webview
 *  runs exactly one adapter, and the transport is a process-wide singleton. */
const inFlight = new Map<string, AbortController>();

/**
 * Turn a wire request into the `dormouse:control-request` CustomEvent that
 * `use-dor-control.ts` handles, with a signal the matching cancel can fire.
 * `respond` is the adapter's transport-specific reply path; the wrapper handed
 * to the handler clears the bookkeeping first, so answering a request is also
 * what forgets it.
 */
export function dispatchDorControlRequest(
  payload: DorControlRequestPayload,
  respond: (response: DorControlResult) => void,
  { oscOpen = false, oscTrusted = false, terminalLink = false }: { oscOpen?: boolean; oscTrusted?: boolean; terminalLink?: boolean } = {},
): void {
  const { requestId } = payload;
  const controller = new AbortController();
  inFlight.set(requestId, controller);

  window.dispatchEvent(new CustomEvent('dormouse:control-request', {
    detail: {
      requestId,
      surfaceId: payload.surfaceId,
      auxParentId: payload.auxParentId,
      method: payload.method,
      params: payload.params ?? {},
      // Set only for a Session's own OSC 367 `open` (`tool-open-requests.ts`);
      // nothing crossing the control socket reaches this argument.
      ...(oscOpen ? { oscOpen: true } : {}),
      // A Tool's own word that the user picked its target (`docs/specs/dor-tool.md` -> OSC 367).
      ...(oscOpen && oscTrusted ? { oscTrusted: true } : {}),
      // Set only for a terminal-link click or its confirmed fallback open.
      ...(terminalLink ? { terminalLink: true } : {}),
      signal: controller.signal,
      respond: (response: DorControlResult) => {
        // A cancelled handler can finish after its request id has been reused.
        if (inFlight.get(requestId) !== controller) return;
        inFlight.delete(requestId);
        respond(response);
      },
    },
  }));
}

/** A request the webview makes itself, resolving to its result or rejecting with the handler's error, else `fallback`. */
export function requestDorControl<T = unknown>(
  prefix: string,
  request: Omit<DorControlRequestPayload, 'requestId'>,
  fallback: string,
  options?: Parameters<typeof dispatchDorControlRequest>[2],
): Promise<T> {
  return new Promise((resolve, reject) => dispatchDorControlRequest(
    { ...request, requestId: `${prefix}-${crypto.randomUUID()}` },
    response => response.ok ? resolve(response.result as T) : reject(new Error(response.error ?? fallback)),
    options,
  ));
}

/** Abort the request's signal, if it is still in flight. Unknown ids are a
 *  no-op: the handler already responded and the cancel merely lost the race. */
export function cancelDorControlRequest(requestId: string): void {
  const controller = inFlight.get(requestId);
  if (!controller) return;
  inFlight.delete(requestId);
  controller.abort();
}
