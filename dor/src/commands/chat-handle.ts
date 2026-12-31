/** The `chat:<owner>_<id>` handle (`docs/specs/chat.md` -> "Chat"). */

import type { ChatOwner } from './types.js';

export const CHAT_OWNERS: readonly ChatOwner[] = ['claude', 'codex', 't3'];

/** An owner's id as it can appear in a handle: one printable token, never a hidden file's name.
 *  `:` is T3's (`mcp:<uuid>`, `import:codex:<id>`). */
export function validChatId(id: string): boolean {
  return /^[\w.:-]+$/.test(id) && !id.startsWith('.');
}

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

/** Whether a handle a host reports, from a Tool's output, names a known owner's chat. */
export function validChatHandle(handle: unknown): handle is string {
  if (typeof handle !== 'string' || !handle.startsWith('chat:')) return false;
  const parsed = parseChatHandle(handle);
  return typeof parsed !== 'string' && validChatId(parsed.id);
}
