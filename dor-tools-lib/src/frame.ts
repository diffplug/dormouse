/**
 * The Tool side of the reading-position channel (`./protocol.ts`): a framed
 * page answers the host's reads and applications of its reading position.
 * Outside a frame, or before a host connects, it answers nothing.
 */

import { readHostMessage, type FrameMessage, type ToolViewAccess } from './protocol.js';

type Unaddressed<T> = T extends unknown ? Omit<T, 'dorTool' | 'connection'> : never;

/** Answers the host that frames `scope` with `view`; returns the stop. A later
 * `connect`, as after a reload, replaces the earlier connection. */
export function connectToolFrame(view: ToolViewAccess, scope: Window = window): () => void {
  let host: { origin: string; connection: string } | null = null;
  const post = (message: Unaddressed<FrameMessage>) => {
    if (host) scope.parent.postMessage({ dorTool: 1, connection: host.connection, ...message }, host.origin);
  };
  const receive = (event: MessageEvent) => {
    if (event.source !== scope.parent || scope.parent === scope) return;
    const message = readHostMessage(event.data);
    if (!message) return;
    if (message.kind === 'connect') {
      host = { origin: event.origin, connection: message.connection };
      post({ kind: 'ready' });
      return;
    }
    if (!host || event.origin !== host.origin || message.connection !== host.connection) return;
    const { request } = message;
    // A new connect (even with the same nonce) or a stop retires this
    // generation: request ids can repeat on a replacement connection.
    const asked = host;
    Promise.resolve().then(async () => {
      if (message.kind === 'view-apply') await view.apply(message.position);
      return view.read();
    }).then(position => {
      if (host === asked) post({ kind: 'view', request, position });
    }, reason => {
      if (host === asked) post({ kind: 'view', request, error: reason instanceof Error ? reason.message : String(reason) });
    });
  };
  scope.addEventListener('message', receive);
  return () => {
    scope.removeEventListener('message', receive);
    host = null;
  };
}
