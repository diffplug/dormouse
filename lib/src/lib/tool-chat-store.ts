/**
 * Per-Session record of the one chat a Tool says its page shows: the latest
 * OSC 367 `chat` report (`docs/specs/chat.md` -> "Which chat a Surface shows").
 * Renderer-only state, fed by `recordToolEvents` in `./tool-events.ts`.
 */
import type { ToolChat } from '@dor-tools/api/osc';
import type { Surface } from 'dor/commands/types';

const chats = new Map<string, ToolChat>();

/** Replaces the chat; null forgets it. */
export function recordToolChat(id: string, chat: ToolChat | null): void {
  if (chat) chats.set(id, chat);
  else chats.delete(id);
}

/** The `dor list` field naming the Session's chat, which `dor` checks as it does every host's. */
export function toolChatField(id: string): Pick<Surface, 'chat'> {
  const chat = chats.get(id);
  return chat ? { chat: `chat:${chat.owner}_${chat.id}` } : {};
}
