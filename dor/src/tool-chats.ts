/**
 * Chats a Tool owns (`docs/specs/chat.md` -> "Tool owners"): each user Tool whose
 * entry declares `chats` answers for its owner through a command of its own, one
 * request per run, by dor-tools' chat-owner protocol. `dor` never reaches what the
 * Tool drives.
 */

import { CHAT_REPLY_LIMIT, parseChatReply, type ChatReply, type ChatRequest, type OwnedChat } from '@dor-tools/api/chats';
import { homedir } from 'node:os';
import { resolveBinaryPath, spawnAndCapture } from 'dor-lib-common';
import { chatHandle, validChatId } from './commands/chat-handle.js';
import { CliError } from './commands/errors.js';
import type { ChatMessage, ChatRecord, CliEnv, ToolOwner } from './commands/types.js';

/** Long enough for an owner to borrow a session and read a long chat. */
const OWNER_TIMEOUT_MS = 30_000;

/** The reply to one request, failing on an error reply; `unavailable` is OWNER_UNAVAILABLE. */
async function ask<R extends ChatReply>(owner: ToolOwner, request: ChatRequest, env: CliEnv): Promise<Exclude<R, { error: unknown }>> {
  // A Tool's key speaks for its run, which this is not.
  const { DOR_TOOL_KEY: _key, ...rest } = { ...process.env, ...env };
  const failed = (detail: string) => new Error(`${owner.tool}'s chats command ${detail}`);
  const [name, ...args] = owner.run;
  // `dor chat list` runs it unasked, often in a project: so from home, by its path on PATH, where
  // no planted program or project-aware launcher (`npx`, `uv run`) can stand in.
  const command = resolveBinaryPath(name, rest);
  if (command === undefined) throw failed(`cannot start: no ${name} on PATH`);
  const result = await spawnAndCapture(command, args, { cwd: homedir(), env: rest, input: JSON.stringify(request), timeoutMs: OWNER_TIMEOUT_MS, maxOutputBytes: CHAT_REPLY_LIMIT });
  if (!result.ok) throw failed(`failed: ${result.error.message}`);
  if (result.exitCode !== 0) throw failed(`failed: ${result.stderr.trim().split('\n').at(-1) || `exit ${result.exitCode}`}`);
  const reply = parseChatReply(request.verb, result.stdout);
  if (!reply) throw failed('gave no reply dor could read');
  if ('error' in reply) {
    if (reply.error.code === 'unavailable') throw new CliError('OWNER_UNAVAILABLE', reply.error.message);
    if (reply.error.code === 'not_found') throw new CliError('INVALID_ARGUMENT', reply.error.message);
    throw failed(`failed: ${reply.error.message}`);
  }
  return reply as Exclude<R, { error: unknown }>;
}

function record(owner: ToolOwner, chat: OwnedChat, messages?: ChatMessage[]): ChatRecord | null {
  // Handles name files for dor's own owners, so every owner's ids follow their rule.
  if (!validChatId(chat.id)) return null;
  return {
    handle: chatHandle(owner.owner, chat.id),
    owner: owner.owner,
    id: chat.id,
    cwd: chat.cwd,
    name: chat.title,
    transcript: null,
    updated: chat.updated,
    user: !chat.subagent,
    parent: chat.parent !== null && validChatId(chat.parent) ? chatHandle(owner.owner, chat.parent) : null,
    tool: { owner, args: chat.open, ...(messages ? { messages } : {}) },
  };
}

export async function toolChatList(owner: ToolOwner, all: boolean, env: CliEnv): Promise<ChatRecord[]> {
  const { chats } = await ask<{ chats: OwnedChat[] }>(owner, { v: 1, verb: 'list', all }, env);
  return chats.flatMap((chat) => record(owner, chat) ?? []);
}

/** With `messages`, one `read` request, whose unknown chat is none. */
export async function toolChatFind(owner: ToolOwner, id: string, env: CliEnv, messages = false): Promise<ChatRecord | null> {
  if (!messages) {
    const { chat } = await ask<{ chat: OwnedChat | null }>(owner, { v: 1, verb: 'show', id }, env);
    return chat && record(owner, chat);
  }
  const read = await ask<{ chat: OwnedChat; messages: ChatMessage[] }>(owner, { v: 1, verb: 'read', id }, env).catch((error: unknown) => {
    if (error instanceof CliError && error.code === 'INVALID_ARGUMENT') return null;
    throw error;
  });
  return read && record(owner, read.chat, read.messages);
}

export async function toolChatRead(owner: ToolOwner, id: string, env: CliEnv): Promise<ChatMessage[]> {
  const { messages } = await ask<{ chat: OwnedChat; messages: ChatMessage[] }>(owner, { v: 1, verb: 'read', id }, env);
  return messages;
}

export async function toolChatFork(owner: ToolOwner, id: string, env: CliEnv): Promise<ChatRecord> {
  const { chat } = await ask<{ chat: OwnedChat }>(owner, { v: 1, verb: 'fork', id }, env);
  const made = record(owner, chat);
  if (!made) throw new Error(`${owner.tool} named its fork of ${chatHandle(owner.owner, id)} ${chat.id}, which is no chat id`);
  return made;
}
