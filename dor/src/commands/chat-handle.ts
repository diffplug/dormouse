/** The `chat:<owner>_<id>` handle (`docs/specs/chat.md` -> "Chat"). */

import type { ChatOwner } from './types.js';

export const CHAT_OWNERS: readonly ChatOwner[] = ['claude', 'codex'];

export function chatHandle(owner: ChatOwner, id: string): string {
  return `chat:${owner}_${id}`;
}

/** A handle's owner and id, split at the first `_`; an error message when it is not one. */
export function parseChatHandle(handle: string): { owner: ChatOwner; id: string } | string {
  const body = handle.slice('chat:'.length);
  const split = body.indexOf('_');
  if (split <= 0 || split === body.length - 1) {
    return `${handle} names no owner: a chat handle is chat:<owner>_<id>, with owner one of ${CHAT_OWNERS.join(', ')}`;
  }
  const owner = body.slice(0, split);
  if (!(CHAT_OWNERS as readonly string[]).includes(owner)) {
    return `${handle}: unknown chat owner "${owner}"; owners are ${CHAT_OWNERS.join(', ')}`;
  }
  return { owner: owner as ChatOwner, id: body.slice(split + 1) };
}
