/**
 * `dor chat` — agent conversations by `chat:` handle (`docs/specs/chat.md`).
 * One command with a leading action, as `dor workspace` is, so the generated
 * help stays one page per top-level command. History comes from
 * `CliHost.chats`; which Surfaces show a chat comes from the host's listing.
 */

import { buildCommand } from '@stricli/core';
import { agentCommand, CODING_AGENTS } from 'dor-lib-common/coding-agents';
import { parseChatHandle, validChatOwner } from './chat-handle.js';
import { CliError, commandError } from './errors.js';
import { withChats } from './list.js';
import type {
  ChatHost,
  ChatOwner,
  ChatMessage,
  ChatRecord,
  CliHost,
  CliOptions,
  Command,
  ControlClient,
  DorCommandContext,
  Surface,
  ToolOwner,
  ToolOwners,
} from './types.js';
import { callerWorkingDirectory, cwdParser, parsePositiveInt, requireControlClient, stringParser, workspaceFlag, workspaceParam, writeStdout } from './shared.js';
import { printable, renderPrintableJson } from './terminal-text.js';

interface ChatFlags {
  readonly json?: boolean;
  readonly all?: boolean;
  readonly owner?: ChatOwner;
  readonly cwd?: string;
  readonly live?: boolean;
  readonly limit?: number;
  readonly turns?: number;
  readonly full?: boolean;
  readonly noStart?: boolean;
  readonly focus?: boolean;
  readonly workspace?: string;
}

const ACTIONS = {
  list: '[--all] [--owner name] [--cwd path] [--live] [--limit n] [--json]',
  show: '<chat|surface> [--json]',
  read: '<chat|surface> [--turns n|--full] [--json]',
  open: '<chat> [--no-start] [--workspace ref] [--json]',
  fork: '<chat|surface> [--focus] [--workspace ref] [--json]',
} as const;

type ChatAction = keyof typeof ACTIONS;
const ACTION_NAMES = Object.keys(ACTIONS) as ChatAction[];

/** Which flags each action takes, so a misplaced one is refused rather than ignored. */
const ACTION_FLAGS: Record<ChatAction, readonly (keyof ChatFlags)[]> = {
  list: ['json', 'all', 'owner', 'cwd', 'live', 'limit'],
  show: ['json'],
  read: ['json', 'turns', 'full'],
  open: ['json', 'noStart', 'workspace'],
  fork: ['json', 'focus', 'workspace'],
};


const DEFAULT_LIMIT = 20;

/** The user's Tools that own chats, the first to declare each; none without a host
 *  (`docs/specs/chat.md` -> "Tool owners"). */
async function toolOwners(options: CliOptions): Promise<ToolOwner[]> {
  const client = requireControlClient(options);
  if (client instanceof Error) return [];
  const { tools } = await client.toolList({ cwd: callerWorkingDirectory(undefined, options), global: true });
  const owners: ToolOwner[] = [];
  for (const tool of tools) {
    const chats = 'run' in tool ? tool.chats : undefined;
    if (chats && !owners.some(({ owner }) => owner === chats.owner)) owners.push({ owner: chats.owner, tool: tool.name, run: chats.run, ...(chats.sessions ? { sessions: chats.sessions } : {}) });
  }
  return owners;
}

function ownerParser(input: string): ChatOwner {
  if (!validChatOwner(input)) throw new SyntaxError(`"${input}" is no chat owner's name`);
  return input;
}
const DEFAULT_TURNS = 10;
/** A Surface showing no chat reads as this much of its screen and scrollback, unless --full. */
const SCREEN_LINES = 200;

export const chatCommand: Command = {
  name: 'chat',
  helpPatches: [
    {
      scope: 'root',
      findReplace: [
        // Only the prefix, so a new flag never leaves the raw usage line in place.
        '  dor chat [--json]<TO-EOL>',
        `  dor chat ${ACTION_NAMES.join('|')} [args...] [flags...]\n`,
      ],
    },
  ],
  command: buildCommand<ChatFlags, string[], DorCommandContext>({
    docs: {
      brief: 'List, show, read, open, or fork agent chats.',
      customUsage: ACTION_NAMES.map((name) => `${name} ${ACTIONS[name]}`),
      fullDescription: `A chat is one agent conversation, named chat:<owner>_<id> by its owner's own id, so the handle outlives every Surface that shows it and Dormouse itself: a Claude Code or Codex session, read from the agent's own files and never written, or a chat a user Tool owns, such as dor-ttt's T3 Code threads (chat:t3_<thread>), which that Tool answers for. dor list names the chat each terminal runs and each Tool shows. While a Tool cannot reach what drives its chats, they fail with OWNER_UNAVAILABLE and list leaves them out.

A <chat|surface> target is a chat handle, or any Surface target dor read takes, meaning the chat that Surface shows. A terminal showing none fails with NO_CHAT, except for read.

list prints chats newest first: those a person started, of every owner; --all adds SDK and headless runs and subagents. --owner keeps one owner's (claude, codex, or a Tool's), --cwd those started in a directory (resolved like dor list --cwd), --live those a Surface shows, and --limit caps the rows (default ${DEFAULT_LIMIT}). Each row names the Surfaces showing that chat when a host answers.

show prints a chat's owner, id, name, cwd, last update, transcript file (none for a Tool's), parent chat, and the Surfaces showing it, most recently focused first, as list does.

read prints the chat's latest ${DEFAULT_TURNS} turns (--turns n, or --full for all): each person's message, then the agent's replies, with one line per tool call. Tool output and reasoning are left out; the transcript file has them. read on a Surface that shows no chat prints its screen and scrollback instead (the last ${SCREEN_LINES} lines, or all with --full), its first line saying so, so "read surface:N" works whatever runs there.

open reveals the Surface showing the chat that most recently had focus; when none does, it resumes the chat in a new terminal Surface beside the caller (--workspace to place it in another Workspace), in the directory the chat started in, since that is where an agent finds its sessions. A live chat never gets a second process. A Tool's chat opens in a Surface of that Tool instead. --no-start only reveals, failing when no Surface shows the chat. fork starts a new Surface on a branch of the chat, with the same agent (a Tool's owner makes its chat's branch, as a new chat), leaving focus where it is unless --focus; the original is left as it was. Either prints the new Surface with command_state unconfirmed: the agent may not have started yet.

Every other dor command's Surface target (read, send, kill, split --from, ...) takes a chat handle too, meaning the one Surface that shows it; none or several fail, naming them.

JSON output: open gives { status (revealed or opened), surface_id, chat }, and fork { status: forked, surface_id, source_chat, plus chat for a Tool's fork }, each new Surface with command_state; list gives { chats: [...] }; show gives the chat; read gives { chat, turns, total_turns, messages: [{ role, text }] }, role one of user, assistant, tool, or summary (a compaction's recap), or { chat: null, surface_id, text } for a Surface's screen. A chat is { chat, owner, id, name, cwd, updated, transcript, parent, user, surfaces }.`,
    },
    parameters: {
      flags: {
        json: { kind: 'boolean', brief: 'Print a JSON result or error object.', optional: true, withNegated: false },
        all: { kind: 'boolean', brief: 'list: include chats no person started.', optional: true, withNegated: false },
        owner: { kind: 'parsed', parse: ownerParser, brief: 'list: only this owner\'s chats.', optional: true, placeholder: 'name' },
        cwd: { kind: 'parsed', parse: cwdParser, brief: 'list: only chats started in this directory.', optional: true, placeholder: 'path' },
        live: { kind: 'boolean', brief: 'list: only chats a Surface shows.', optional: true, withNegated: false },
        limit: { kind: 'parsed', parse: (value) => parsePositiveInt(value, '--limit'), brief: 'list: at most this many chats.', optional: true, placeholder: 'n' },
        turns: { kind: 'parsed', parse: (value) => parsePositiveInt(value, '--turns'), brief: 'read: this many of the latest turns.', optional: true, placeholder: 'n' },
        full: { kind: 'boolean', brief: 'read: the whole chat.', optional: true, withNegated: false },
        noStart: { kind: 'boolean', brief: 'open: only reveal a Surface already showing the chat.', optional: true, withNegated: false },
        focus: { kind: 'boolean', brief: 'fork: focus the new Surface.', optional: true, withNegated: false },
        workspace: { ...workspaceFlag, brief: 'open, fork: the Workspace a new Surface goes in.' },
      },
      positional: {
        kind: 'array',
        minimum: 0,
        parameter: { parse: stringParser, brief: 'Action, then its target.', placeholder: 'args' },
      },
    },
    func: runChatCommand,
  }),
};

async function runChatCommand(this: DorCommandContext, flags: ChatFlags, ...args: string[]): Promise<void | Error> {
  const [action, ...rest] = args;
  if (action === undefined || !(ACTION_NAMES as string[]).includes(action)) {
    return new Error(`dor chat takes an action: ${ACTION_NAMES.join(', ')}`);
  }
  const name = action as ChatAction;
  const misplaced = (Object.keys(flags) as (keyof ChatFlags)[]).find((flag) => flags[flag] !== undefined && !ACTION_FLAGS[name].includes(flag));
  if (misplaced) return new Error(`--${misplaced} does not apply to dor chat ${name}`);
  if (flags.turns !== undefined && flags.full === true) return new Error('--turns and --full are mutually exclusive');
  if (rest.length !== (name === 'list' ? 0 : 1)) {
    return new Error(name === 'list' ? 'dor chat list takes no target' : `dor chat ${name} takes one chat or Surface`);
  }
  const chats = this.options.host.chats;
  if (!chats) return new Error('chats cannot be read here');
  // A host too old to list Tools' chats has none.
  let loaded: Promise<ToolOwner[]> | undefined;
  const owners: ToolOwners = () => (loaded ??= toolOwners(this.options).catch(() => []));

  try {
    if (name === 'list') {
      writeStdout(this, await listChats(chats, owners, flags, this.options));
      return undefined;
    }
    // `open` must never read a failed listing as "no Surface shows it"; `fork` needs no listing.
    const target = await resolveTarget(rest[0], chats, owners, this.options, name === 'open' ? 'strict' : name === 'fork' ? 'none' : 'lenient', name === 'read');
    if (name === 'open' || name === 'fork') {
      if (!target.chat) throw noChat(target.surface);
      writeStdout(this, await openChat(name, chats, target.chat, target.surfaces, flags, this.options));
      return undefined;
    }
    if (name === 'show') {
      if (!target.chat) throw noChat(target.surface);
      const shown = toJson(target.chat, target.surfaces);
      writeStdout(this, flags.json === true ? renderPrintableJson(shown) : renderShow(shown));
      return undefined;
    }
    writeStdout(this, target.chat
      ? await readChat(chats, target.chat, target.surfaces, flags, this.options)
      : await readScreen(target.surface, flags, this.options));
    return undefined;
  } catch (error) {
    return commandError(error);
  }
}

/** A chat with the Surfaces showing it, or the named Surface that shows none. */
type Target = { chat: ChatRecord; surfaces: string[] } | { chat: null; surface: string };

/** How a chat handle's Surfaces are listed: failing with the host (`strict`), as none without it (`lenient`), or not at all. */
type Listing = 'strict' | 'lenient' | 'none';

/** With `messages`, a Tool's chat is read as it is found. */
async function resolveTarget(target: string, chats: ChatHost, owners: ToolOwners, options: CliOptions, listing: Listing, messages: boolean): Promise<Target> {
  const env = options.env ?? {};
  if (target.startsWith('chat:')) {
    const parsed = parseChatHandle(target);
    if (typeof parsed === 'string') throw new CliError('INVALID_ARGUMENT', parsed);
    const shown = listing === 'none' ? new Map<string, string[]>() : listing === 'strict' ? shownHere(options, parsed.owner) : showing(options, parsed.owner);
    const [chat, surfaces] = await Promise.all([chats.find(parsed.owner, parsed.id, env, owners, messages), shown]);
    if (!chat) throw new Error(`${target}: no such chat in ${parsed.owner}'s history`);
    return { chat, surfaces: surfaces.get(chat.handle) ?? [] };
  }
  const client = requireControlClient(options);
  if (client instanceof Error) throw client;
  // The host resolves every other target (`surface:self`, `title:`, a refused
  // `3`), so `dor chat` takes exactly what the other Surface verbs take.
  const { surfaceId } = await client.readSurface({ surface: target, scrollback: false, lines: 1 });
  const shown = await shownBy(client, options);
  const handle = [...shown].find(([, surfaces]) => surfaces.includes(surfaceId))?.[0];
  if (handle === undefined) return { chat: null, surface: surfaceId };
  const parsed = parseChatHandle(handle) as { owner: ChatOwner; id: string };
  const chat = await chats.find(parsed.owner, parsed.id, env, owners, messages);
  if (!chat) throw new Error(`${surfaceId} shows ${handle}, which has no history yet`);
  return { chat, surfaces: shown.get(handle)! };
}

/** `options` whose control client reads a chat handle in any request's Surface target
 *  (`surface`, `surfaces`, `from`) as the one Surface showing that chat, listing the Window's
 *  Surfaces once per request and only for a request that names one
 *  (`docs/specs/chat.md` -> "Handles in Surface verbs"). */
export function withChatTargets(options: CliOptions): CliOptions {
  const wrap = (client: ControlClient): ControlClient => new Proxy(client, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      return async (request: unknown, ...rest: unknown[]) => value.call(target, await chatTargets(request, target, options), ...rest);
    },
  });
  const { host, client } = options;
  return {
    ...options,
    ...(client ? { client: wrap(client) } : {}),
    host: Object.assign(Object.create(host) as CliHost, { connect: (params: Parameters<CliHost['connect']>[0]) => wrap(host.connect(params)) }),
  };
}

async function chatTargets(request: unknown, client: ControlClient, options: CliOptions): Promise<unknown> {
  if (typeof request !== 'object' || request === null) return request;
  const fields = request as { surface?: unknown; from?: unknown; surfaces?: unknown };
  const isHandle = (value: unknown): value is string => typeof value === 'string' && value.startsWith('chat:');
  const handles = [fields.surface, fields.from, ...(Array.isArray(fields.surfaces) ? fields.surfaces : [])].filter(isHandle);
  if (handles.length === 0) return request;
  const parsed = handles.map((handle) => {
    const chat = parseChatHandle(handle);
    if (typeof chat === 'string') throw new CliError('INVALID_ARGUMENT', chat);
    return chat;
  });
  const owners = new Set(parsed.map((chat) => chat.owner));
  const shown = await shownBy(client, options, owners.size === 1 ? parsed[0].owner : undefined);
  const resolve = (value: unknown) => {
    if (!isHandle(value)) return value;
    const ids = shown.get(value) ?? [];
    if (ids.length === 0) throw new Error(`no Surface in this Window shows ${value}; dor chat open ${value} brings it here`);
    if (ids.length > 1) throw new Error(`several Surfaces show ${value}: ${ids.join(', ')}`);
    return ids[0];
  };
  return {
    ...request,
    ...(fields.surface === undefined ? {} : { surface: resolve(fields.surface) }),
    ...(fields.from === undefined ? {} : { from: resolve(fields.from) }),
    ...(Array.isArray(fields.surfaces) ? { surfaces: fields.surfaces.map(resolve) } : {}),
  };
}

/** The focused Surface first, then the rest by when each last had focus. */
function byRecentFocus(surfaces: Surface[]): Surface[] {
  const recency = (surface: Surface) => (surface.focused ? Number.MAX_SAFE_INTEGER : surface.focusedAt ?? -1);
  return [...surfaces].sort((a, b) => recency(b) - recency(a));
}

function noChat(surface: string): CliError {
  return new CliError('NO_CHAT', `${surface} shows no chat; dor list names the chat each terminal runs`);
}

/** Each chat handle any Surface of this window shows, with those Surfaces, most recently focused
 *  first; with `owner`, only that owner's chats, so no other agent's live chat is read. */
async function shownBy(client: ControlClient, options: CliOptions, owner?: ChatOwner): Promise<Map<string, string[]>> {
  // VS Code answers for one Workspace only, so its listing is all it has.
  const all = await client.listSurfaces(options.env?.DORMOUSE_HOST === 'vscode' ? {} : { scope: 'all' });
  // A Tool's chat costs no read, so only another owner's agents are left out.
  const ours = (surface: Surface) => (surface.agent ? surface.agent.owner === owner : surface.chat !== undefined);
  const listed = await withChats(owner === undefined ? all : { ...all, surfaces: all.surfaces.filter(ours) }, options);
  const shown = new Map<string, string[]>();
  for (const surface of byRecentFocus(listed.surfaces)) {
    if (surface.chat) shown.set(surface.chat, [...shown.get(surface.chat) ?? [], surface.id]);
  }
  return shown;
}

/** `shownBy` through this window's host, failing when none answers: `open` and `--live` must
 *  never read a failed listing as "no Surface shows it". */
async function shownHere(options: CliOptions, owner?: ChatOwner): Promise<Map<string, string[]>> {
  const client = requireControlClient(options);
  if (client instanceof Error) throw client;
  return shownBy(client, options, owner);
}

/** `shownBy`, or empty when no host answers. */
async function showing(options: CliOptions, owner?: ChatOwner): Promise<Map<string, string[]>> {
  return shownHere(options, owner).catch(() => new Map());
}

async function listChats(chats: ChatHost, owners: ToolOwners, flags: ChatFlags, options: CliOptions): Promise<string> {
  const cwd = flags.cwd === undefined ? undefined : callerWorkingDirectory(flags.cwd, options);
  // --live must ask a host, and reads only the chats it names.
  const shown = flags.live === true ? shownHere(options) : showing(options);
  const handles = flags.live === true ? new Set((await shown).keys()) : undefined;
  const limit = flags.limit ?? DEFAULT_LIMIT;
  const rows: ChatJson[] = [];
  for await (const chat of chats.list(options.env ?? {}, { all: flags.all === true, owner: flags.owner, cwd, handles, owners })) {
    rows.push(toJson(chat, (await shown).get(chat.handle) ?? []));
    if (rows.length >= limit) break;
  }
  if (flags.json === true) return renderPrintableJson({ chats: rows });
  return rows.map((row) => printable([
    row.chat,
    localMinute(row.updated),
    row.cwd ?? '-',
    row.name === null ? '' : JSON.stringify(row.name),
    ...row.surfaces.map((surface) => `[${surface}]`),
  ].filter(Boolean).join('  '))).map((line) => `${line}\n`).join('');
}

type ChatJson = Omit<ChatRecord, 'handle'> & { chat: string; surfaces: string[] };

function toJson(chat: ChatRecord, surfaces: string[]): ChatJson {
  return {
    chat: chat.handle,
    owner: chat.owner,
    id: chat.id,
    name: chat.name,
    cwd: chat.cwd,
    updated: chat.updated,
    transcript: chat.transcript,
    parent: chat.parent,
    user: chat.user,
    surfaces,
  };
}

function renderShow(chat: ChatJson): string {
  const rows: [string, string][] = [
    ['chat', chat.chat],
    ['owner', chat.owner],
    ['id', chat.id],
    ['name', chat.name ?? '-'],
    ['cwd', chat.cwd ?? '-'],
    ['updated', chat.updated],
    ['transcript', chat.transcript ?? '-'],
    ['parent', chat.parent ?? '-'],
    ['surfaces', chat.surfaces.join(' ') || '-'],
  ];
  return rows.map(([key, value]) => `${key}: ${printable(value)}\n`).join('');
}

/** A turn starts at each message from the person, or at a compaction's recap. */
function turnsOf(messages: ChatMessage[]): ChatMessage[][] {
  const turns: ChatMessage[][] = [];
  for (const message of messages) {
    if (turns.length === 0 || message.role === 'user' || message.role === 'summary') turns.push([]);
    turns[turns.length - 1].push(message);
  }
  return turns;
}

async function readChat(chats: ChatHost, chat: ChatRecord, surfaces: string[], flags: ChatFlags, options: CliOptions): Promise<string> {
  const turns = turnsOf(await chats.read(chat, options.env ?? {}));
  const shown = flags.full === true ? turns : turns.slice(-(flags.turns ?? DEFAULT_TURNS));
  const messages = shown.flat();
  if (flags.json === true) {
    return renderPrintableJson({ chat: toJson(chat, surfaces), turns: shown.length, total_turns: turns.length, messages });
  }
  const header = [
    `${chat.handle}${chat.name === null ? '' : `  ${JSON.stringify(chat.name)}`}`,
    `cwd: ${chat.cwd ?? '-'}`,
    `transcript: ${chat.transcript ?? '-'}`,
    shown.length < turns.length ? `showing the latest ${shown.length} of ${turns.length} turns (--full for all)` : `${turns.length} turns`,
  ];
  // Tool calls are the agent's, so they sit under its heading.
  let previous: string | null = null;
  const body = messages.map((message) => {
    const speaker = message.role === 'tool' ? 'assistant' : message.role;
    const heading = speaker === previous ? '' : `\n── ${speaker} ──\n`;
    previous = speaker;
    return `${heading}${message.role === 'tool' ? `→ ${message.text}` : message.text}\n`;
  });
  return printableLines(`${header.join('\n')}\n${body.join('')}`);
}

async function openChat(action: 'open' | 'fork', chats: ChatHost, chat: ChatRecord, surfaces: string[], flags: ChatFlags, options: CliOptions): Promise<string> {
  const client = requireControlClient(options);
  if (client instanceof Error) throw client;
  if (action === 'open' && surfaces[0] !== undefined) {
    await client.setSurface({ surfaces: [surfaces[0]], focus: true });
    return flags.json === true
      ? renderPrintableJson({ status: 'revealed', surface_id: surfaces[0], chat: chat.handle })
      : `revealed ${surfaces[0]}  ${chat.handle}\n`;
  }
  if (action === 'open' && flags.noStart === true) throw new Error(`no Surface in this Window shows ${chat.handle}; dor chat open without --no-start resumes it`);
  const status = action === 'open' ? 'opened' : 'forked';
  const focus = action === 'open' || flags.focus === true;
  if (chat.tool) {
    // The Tool drives the chat, so a second pane on it is no second process.
    const target = action === 'fork' ? await chats.fork(chat, options.env ?? {}) : chat;
    const { owner, args } = target.tool!;
    const cwd = target.cwd !== null && options.host.isDirectory(target.cwd) ? target.cwd : callerWorkingDirectory(undefined, options);
    const { surfaceId, commandState } = await client.toolSurface({ name: owner.tool, args, global: true, fresh: false, minimized: false, focus, cwd, ...workspaceParam(flags.workspace) });
    const from = action === 'open' ? { chat: chat.handle } : { source_chat: chat.handle, chat: target.handle };
    return flags.json === true
      ? renderPrintableJson({ status, command_state: commandState, surface_id: surfaceId, ...from })
      : `${status} ${surfaceId}  ${action === 'open' ? chat.handle : `${target.handle} from ${chat.handle}`}\n`;
  }
  if (action === 'open') {
    // A Surface in another Window, or a terminal outside Dormouse, can be running it.
    const live = await chats.livePids(chat, options.env ?? {});
    if (live === null) throw new Error(`cannot tell whether a process here runs ${chat.handle}, so not resuming it; dor chat fork branches it`);
    if (live.length > 0) {
      throw new Error(`${chat.handle} is already running (pid ${live.join(', ')}) where no Surface in this Window shows it; not resuming a second copy. dor chat fork branches it`);
    }
  }
  // Claude finds a session only from the directory that made it.
  if (chat.cwd !== null && !options.host.isDirectory(chat.cwd)) throw new Error(`${chat.handle} started in ${chat.cwd}, which no longer exists`);
  const { surfaceId, commandState } = await client.splitSurface({
    command: agentCommand(CODING_AGENTS.find((agent) => agent.chat === chat.owner)!, chat.id, action === 'fork'),
    cwd: chat.cwd ?? callerWorkingDirectory(undefined, options),
    direction: 'auto',
    minimized: false,
    focus,
    ...workspaceParam(flags.workspace),
  });
  // A fork's own handle is known only once its agent writes it.
  const from = action === 'open' ? { chat: chat.handle } : { source_chat: chat.handle };
  return flags.json === true
    ? renderPrintableJson({ status, command_state: commandState, surface_id: surfaceId, ...from })
    : `${status} ${surfaceId}  ${action === 'open' ? '' : 'from '}${chat.handle}\n`;
}

/** `printable` line by line: the agents' text is theirs to wrap. */
function printableLines(text: string): string {
  return text.split('\n').map(printable).join('\n');
}

/** Local `YYYY-MM-DD HH:MM`. */
function localMinute(iso: string): string {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function readScreen(surface: string, flags: ChatFlags, options: CliOptions): Promise<string> {
  const client = requireControlClient(options);
  if (client instanceof Error) throw client;
  const response = await client.readSurface({
    surface,
    scrollback: true,
    ...(flags.full === true ? {} : { lines: SCREEN_LINES }),
  });
  if (flags.json === true) return renderPrintableJson({ chat: null, surface_id: response.surfaceId, text: response.text });
  return `${surface} shows no chat; its screen and scrollback follow.\n${printableLines(response.text)}\n`;
}
