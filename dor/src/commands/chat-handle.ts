/** The `chat:<owner>_<id>` handle (`docs/specs/chat.md` -> "Chat"). */

import type { ChatOwner } from './types.js';

/** An owner's name, `dor`'s own or a Tool's: as OSC 367 `state`'s `chat.owner`. */
export function validChatOwner(owner: string): boolean {
  return /^[a-z][a-z0-9]{0,31}$/.test(owner);
}

/** An owner's id as it can appear in a handle: one printable token, never a hidden file's name.
 *  `:` is T3's (`mcp:<uuid>`, `import:codex:<id>`). */
export function validChatId(id: string): boolean {
  return /^[\w.:-]{1,256}$/.test(id) && !id.startsWith('.');
}

export function chatHandle(owner: ChatOwner, id: string): string {
  return `chat:${owner}_${id}`;
}

/** A handle's owner and id, split at the first `_`; an error message when it is not one. Whether
 *  the owner exists is for whoever asks it. */
export function parseChatHandle(handle: string): { owner: ChatOwner; id: string } | string {
  const body = handle.slice('chat:'.length);
  const split = body.indexOf('_');
  if (split <= 0 || split === body.length - 1) return `${handle} names no owner: a chat handle is chat:<owner>_<id>`;
  const owner = body.slice(0, split);
  if (!validChatOwner(owner)) return `${handle}: "${owner}" is no chat owner's name`;
  return { owner, id: body.slice(split + 1) };
}

/** Whether a handle a host reports, from a Tool's output, is a well-formed one. */
export function validChatHandle(handle: unknown): handle is string {
  if (typeof handle !== 'string' || !handle.startsWith('chat:')) return false;
  const parsed = parseChatHandle(handle);
  return typeof parsed !== 'string' && validChatId(parsed.id);
}
