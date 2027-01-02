/**
 * Chat owners (`docs/specs/chat.md` -> "Owners"): where each agent keeps its
 * conversations, read from the agent's own files, and the chats user Tools own,
 * through `./tool-chats.ts`. Nothing here writes them.
 * The formats are the agents' own and undocumented, so an entry this does not
 * recognize is skipped, never an error.
 */

import { createReadStream } from 'node:fs';
import { open, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { processExists, spawnAndCapture } from 'dor-lib-common';
import { ownSessionMark } from 'dor-lib-common/coding-agents';
import { chatHandle, parseChatHandle, validChatId } from './commands/chat-handle.js';
import { cwdPathsEqual } from './commands/cwd.js';
import { CliError } from './commands/errors.js';
import type { AgentOwner, ChatHost, ChatListOptions, ChatMessage, ChatRecord, CliEnv, ToolOwner, ToolOwners } from './commands/types.js';
import { toolChatFind, toolChatFork, toolChatList, toolChatRead } from './tool-chats.js';
import { windowsFileHolders } from './windows-file-holders.js';

/** How `dor` reads what a process has open: every file, or only the rollouts of `env`'s Codex home; tests replace it. */
export type OpenFilesReader = (pid: number, env: CliEnv) => Promise<string[]>;

/** `NODE_HOST`'s chats, from this machine's files and the Tools that own chats. */
export function nodeChats(openFiles: OpenFilesReader = process.platform === 'win32' ? openRollouts : readOpenFiles): ChatHost {
  return {
    async liveChat(agent, env, owners) {
      const id = agent.owner === 'claude' ? await claudeLiveChat(agent.pid, env, owners) : await codexLiveChat(agent.pid, env, openFiles, owners);
      return id !== null && validChatId(id) ? chatHandle(agent.owner, id) : null;
    },
    async find(owner, id, env, owners, messages) {
      // An id names a file: never let one climb out of its owner's store.
      if (!validChatId(id)) return null;
      if (!isAgentOwner(owner)) return toolChatFind(await toolOwner(owner, owners), id, env, messages);
      const files = await byNewest((await OWNERS[owner].files(env)).filter((file) => OWNERS[owner].holds(file, id)));
      const names = codexNamesOnce(env);
      // A file name only narrows the search: the id is the one the chat records.
      for (const file of files) {
        // The newest copy decides: a claimed one hides the older copies too.
        let ours = true;
        const chat = await record(owner, file, names, async (head, mark) => head.id === id && (ours = !await claimed(owner, mark, owners)));
        if (chat || !ours) return chat;
      }
      return null;
    },
    async *list(env, options) {
      const { all, owner, cwd, handles } = options;
      // Tools' chats interleave with the files by when each last changed; asked while the files are found.
      const asked = toolChats(env, options);
      asked.catch(() => undefined);
      const wanted = handles && [...handles].flatMap((handle) => {
        const parsed = parseChatHandle(handle);
        return typeof parsed === 'string' ? [] : [parsed];
      });
      const owners = AGENT_OWNERS.filter((name) => owner === undefined || name === owner);
      const files = await Promise.all(owners.map(async (name) => (await OWNERS[name].files(env))
        .filter((path) => !wanted || wanted.some((chat) => chat.owner === name && OWNERS[name].holds(path, chat.id)))
        .map((path) => [path, name] as const)));
      const owned = new Map(files.flat());
      const names = codexNamesOnce(env);
      // Checked on what a record's head says, before an owner reads any more of its file.
      // Each chat once, from its newest file, as `find` picks it.
      const seen = new Set<string>();
      const accept = async (head: ChatHead, mark: string | null) => {
        if (seen.has(head.handle) || (handles && !handles.has(head.handle))) return false;
        // A listing leaves out what it cannot tell is a person's own; the newest copy decides for the older ones.
        if (await claimed(head.owner as AgentOwner, mark, options.owners).catch(() => true)) {
          seen.add(head.handle);
          return false;
        }
        return (all || head.user) && (cwd === undefined || cwdPathsEqual(head.cwd, cwd));
      };
      const newest = await byNewest([...owned.keys()]);
      const threads = await asked;
      for (const file of newest) {
        const chat = await record(owned.get(file.path)!, file, names, accept);
        if (chat) {
          while (threads.length > 0 && Date.parse(threads[0].updated) > Date.parse(chat.updated)) yield threads.shift()!;
          seen.add(chat.handle);
          yield chat;
        }
      }
      yield* threads;
    },
    async read(chat, env) {
      if (chat.tool) return chat.tool.messages ?? toolChatRead(chat.tool.owner, chat.id, env);
      return OWNERS[chat.owner as AgentOwner].messages(chat.transcript!);
    },
    async fork(chat, env) {
      if (!chat.tool) throw new Error(`${chat.handle} is no Tool's chat`);
      return toolChatFork(chat.tool.owner, chat.id, env);
    },
    async livePids(chat, env) {
      // A Tool drives its own chats, so no process here holds one.
      if (chat.tool) return [];
      if (chat.owner === 'claude') return claudeLivePids(chat.id, env);
      // Every copy of the rollout, archived ones too, by the path a process holds it open at.
      const copies = (await OWNERS.codex.files(env)).filter((file) => OWNERS.codex.holds(file, chat.id));
      return processesHolding(await Promise.all(copies.map((file) => realpath(file).catch(() => file))));
    },
  };
}

const AGENT_OWNERS: readonly AgentOwner[] = ['claude', 'codex'];

function isAgentOwner(owner: string): owner is AgentOwner {
  return (AGENT_OWNERS as readonly string[]).includes(owner);
}

/** The Tool that answers for `owner`; an unknown owner names those there are. */
async function toolOwner(owner: string, owners: ToolOwners): Promise<ToolOwner> {
  const tools = await owners();
  const found = tools.find((candidate) => candidate.owner === owner);
  if (found) return found;
  throw new CliError('INVALID_ARGUMENT', `unknown chat owner "${owner}"; owners are ${[...AGENT_OWNERS, ...tools.map((tool) => tool.owner)].join(', ')}`);
}

/** Whether a Tool's coordinator started the session, so it is that Tool's chat and never `owner`'s;
 *  the host is asked only for a mark `dor` does not tell itself, and its failure is the caller's. */
async function claimed(owner: AgentOwner, mark: string | null, owners: ToolOwners): Promise<boolean> {
  return !ownSessionMark(owner, mark) && (await owners()).some((tool) => tool.sessions?.[owner] === mark);
}

/** The Tools' chats newest first: among every owner's, none from a Tool that cannot answer, so it never hides the others. */
async function toolChats(env: CliEnv, { all, owner, cwd, handles, owners }: ChatListOptions): Promise<ChatRecord[]> {
  const named = (name: string) => !handles || [...handles].some((handle) => handle.startsWith(`chat:${name}_`));
  // Only a listing that may hold a Tool's chat asks the host for its Tools.
  const asked = owner !== undefined ? (isAgentOwner(owner) ? [] : [await toolOwner(owner, owners)])
    : handles && [...handles].every((handle) => AGENT_OWNERS.some((name) => handle.startsWith(`chat:${name}_`))) ? []
    : (await owners().catch(() => [])).filter((tool) => named(tool.owner));
  const listed = await Promise.all(asked.map((tool) => {
    const chats = toolChatList(tool, all, env);
    return owner === undefined ? chats.catch(() => []) : chats;
  }));
  return listed.flat()
    .filter((chat) => (!handles || handles.has(chat.handle)) && (all || chat.user) && (cwd === undefined || cwdPathsEqual(chat.cwd, cwd)))
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
}

/** What a transcript's head says, before its name is read. */
type ChatHead = Omit<ChatRecord, 'name'>;

interface OwnerStore {
  files(env: CliEnv): Promise<string[]>;
  /** Whether a history file is the one named `id`. */
  holds(path: string, id: string): boolean;
  /** What a history file's first entry says of its chat, or null when it holds none; `name` reads on.
   *  `mark` is what the session records of what started it (Claude's `entrypoint`, Codex's `originator`). */
  head(path: string, names: CodexNames): Promise<(Pick<ChatRecord, 'id' | 'cwd' | 'user' | 'parent'> & { mark: string | null; name(): Promise<string | null> }) | null>;
  messages(path: string): Promise<ChatMessage[]>;
}

/** The chat a history file holds, or null when it holds none or `accept` refuses its head. */
async function record(owner: AgentOwner, file: { path: string; mtimeMs: number }, names: CodexNames, accept: (head: ChatHead, mark: string | null) => Promise<boolean>): Promise<ChatRecord | null> {
  const found = await OWNERS[owner].head(file.path, names);
  if (!found) return null;
  const { name, mark, ...fields } = found;
  const head: ChatHead = { ...fields, handle: chatHandle(owner, fields.id), owner, transcript: file.path, updated: new Date(file.mtimeMs).toISOString() };
  return await accept(head, mark) ? { ...head, name: await name() } : null;
}

/** Codex's thread names, read at most once per call. */
type CodexNames = () => Promise<Map<string, string>>;

function codexNamesOnce(env: CliEnv): CodexNames {
  let names: Promise<Map<string, string>> | undefined;
  return () => (names ??= readFile(join(codexHome(env), 'session_index.jsonl'), 'utf8').then((text) => {
    const byId = new Map<string, string>();
    for (const entry of jsonLines(text)) {
      if (typeof entry.id === 'string' && typeof entry.thread_name === 'string') byId.set(entry.id, entry.thread_name);
    }
    return byId;
  }, () => new Map()));
}

const OWNERS: Record<AgentOwner, OwnerStore> = {
  claude: {
    files: claudeFiles,
    holds: (path, id) => basename(path) === `${id}.jsonl`,
    async head(path) {
      // The first entry with a `cwd` carries the session's metadata, however
      // large a message before it; a sidechain never has its own file here.
      const first = await firstEntry(path, (entry) => typeof entry.cwd === 'string');
      return {
        id: basename(path, '.jsonl'),
        cwd: (first?.cwd as string | undefined) ?? null,
        user: first !== undefined && !claudeHeadless(first.entrypoint),
        parent: null,
        mark: typeof first?.entrypoint === 'string' ? first.entrypoint : null,
        // Claude re-appends the title as it goes, so the tail holds the latest.
        name: async () => claudeName(jsonLines(await readTail(path))),
      };
    },
    messages: async (path) => {
      const messages: ChatMessage[] = [];
      await eachEntry(path, (entry) => messages.push(...claudeEntryMessages(entry)));
      return messages;
    },
  },
  codex: {
    files: codexFiles,
    holds: (path, id) => basename(path).endsWith(`-${id}.jsonl`),
    async head(path, names) {
      const meta = await codexRolloutMeta(path);
      if (!meta) return null;
      return {
        id: meta.id,
        cwd: meta.cwd,
        user: codexUser(meta),
        parent: meta.parent === null ? null : chatHandle('codex', meta.parent),
        mark: meta.originator,
        name: async () => (await names()).get(meta.id) ?? null,
      };
    },
    messages: codexMessages,
  },
};

// ---- Claude: `<config>/projects/<cwd slug>/<id>.jsonl`, one per session.

function claudeConfigDir(env: CliEnv): string {
  return env.CLAUDE_CONFIG_DIR || join(env.HOME ?? homedir(), '.claude');
}

/** SDK and headless runs (`sdk-*`) are no person's terminal chat; one naming no entrypoint predates
 *  the field, when every session was the CLI's. */
function claudeHeadless(entrypoint: unknown): boolean {
  return typeof entrypoint === 'string' && entrypoint.startsWith('sdk-');
}

/** Claude records each running process's session in `sessions/<pid>.json`, following `/clear` and `/resume`.
 *  A session a Tool's coordinator started stays that Tool's chat when a person resumes it here. */
async function claudeLiveChat(pid: number, env: CliEnv, owners: ToolOwners): Promise<string | null> {
  const record = await claudeSession(env, pid);
  if (!record || claudeHeadless(record.entrypoint) || !validChatId(record.sessionId)) return null;
  const path = await claudeTranscript(env, record.sessionId, record.cwd);
  const first = path === null ? undefined : await firstEntry(path, (entry) => typeof entry.cwd === 'string');
  const mark = typeof first?.entrypoint === 'string' ? first.entrypoint : null;
  return await claimed('claude', mark, owners).catch(() => true) ? null : record.sessionId;
}

/** A session's transcript: where Claude files it by the directory it started in, else wherever it is. */
async function claudeTranscript(env: CliEnv, id: string, cwd: string | null): Promise<string | null> {
  if (cwd !== null) {
    const path = join(claudeConfigDir(env), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`);
    if (await stat(path).then(() => true, () => false)) return path;
  }
  return (await claudeFiles(env)).find((path) => OWNERS.claude.holds(path, id)) ?? null;
}

/** The running Claude processes whose per-process record names this session. */
async function claudeLivePids(id: string, env: CliEnv): Promise<number[] | null> {
  const dir = join(claudeConfigDir(env), 'sessions');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /^\d+\.json$/.test(name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    return null;
  }
  const records = await Promise.all(names.map((name) => claudeSession(env, Number.parseInt(name, 10))));
  // A record outlives a process that crashed, so it counts only while its pid runs. A headless
  // process on the session writes its transcript too, so it counts as running it.
  return records.flatMap((record) => (record?.sessionId === id && processExists(record.pid) ? [record.pid] : []));
}

/** `sessions/<pid>.json`, the session a running Claude process has open, when its `pid` matches its name. */
async function claudeSession(env: CliEnv, pid: number): Promise<{ pid: number; sessionId: string; entrypoint: unknown; cwd: string | null } | null> {
  try {
    const record = JSON.parse(await readFile(join(claudeConfigDir(env), 'sessions', `${pid}.json`), 'utf8')) as Entry;
    return record.pid === pid && typeof record.sessionId === 'string'
      ? { pid, sessionId: record.sessionId, entrypoint: record.entrypoint, cwd: typeof record.cwd === 'string' ? record.cwd : null }
      : null;
  } catch {
    return null;
  }
}

/** Top-level transcripts only: a subagent's live under its session's own directory. */
async function claudeFiles(env: CliEnv): Promise<string[]> {
  const root = join(claudeConfigDir(env), 'projects');
  const projects = await readdir(root).catch(() => [] as string[]);
  const files = await Promise.all(projects.map(async (project) => (await readdir(join(root, project)).catch(() => [] as string[]))
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => join(root, project, name))));
  return files.flat();
}

/** A name the user gave (`/rename`) wins over the one Claude generated. */
function claudeName(entries: Entry[]): string | null {
  const last = (type: string, key: string) => [...entries].reverse().find((entry) => entry.type === type && typeof entry[key] === 'string')?.[key] as string | undefined;
  return last('custom-title', 'customTitle') ?? last('ai-title', 'aiTitle') ?? null;
}

function claudeEntryMessages(entry: Entry): ChatMessage[] {
  if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isSidechain === true || entry.isMeta === true) return [];
  const content = (entry.message as Entry | undefined)?.content;
  const blocks: Entry[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(isEntry) : [];
  if (entry.type === 'user') {
    // A user entry carrying tool results is the harness's, not the person's.
    if (blocks.some((block) => block.type === 'tool_result')) return [];
    const text = blockText(blocks);
    return text ? [{ role: entry.isCompactSummary === true ? 'summary' : 'user', text }] : [];
  }
  return blocks.flatMap((block): ChatMessage[] => {
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) return [{ role: 'assistant', text: block.text }];
    if (block.type === 'tool_use' && typeof block.name === 'string') return [{ role: 'tool', text: toolLine(block.name, block.input) }];
    return [];
  });
}

// ---- Codex: `<home>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`.

function codexHome(env: CliEnv): string {
  return env.CODEX_HOME || join(env.HOME ?? homedir(), '.codex');
}

const ROLLOUT_NAME = /^rollout-.+\.jsonl$/;

async function codexFiles(env: CliEnv): Promise<string[]> {
  const home = codexHome(env);
  const walk = async (dir: string, depth: number): Promise<string[]> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const nested = await Promise.all(entries.map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return depth > 0 ? walk(path, depth - 1) : [];
      return ROLLOUT_NAME.test(entry.name) ? [path] : [];
    }));
    return nested.flat();
  };
  return [...await walk(join(home, 'sessions'), 3), ...await walk(join(home, 'archived_sessions'), 0)];
}

/** Codex holds its rollouts open, its subagents' and `exec` runs' too: the newest open one a person
 *  drives, and no Tool's coordinator started. */
async function codexLiveChat(pid: number, env: CliEnv, openFiles: OpenFilesReader, owners: ToolOwners): Promise<string | null> {
  const metas = await Promise.all((await openFiles(pid, env)).filter((path) => ROLLOUT_NAME.test(basename(path))).map(codexRolloutMeta));
  let newest: RolloutMeta | null = null;
  for (const meta of metas) {
    if (meta && codexUser(meta) && (newest === null || meta.timestamp > newest.timestamp) && !await claimed('codex', meta.originator, owners).catch(() => true)) newest = meta;
  }
  return newest?.id ?? null;
}

interface RolloutMeta {
  id: string;
  timestamp: string;
  cwd: string | null;
  source: unknown;
  originator: string | null;
  parent: string | null;
}

/** A person's session: not a subagent's (`{ subagent: … }`), nor `exec`'s, nor one the Codex plugin
 *  for Claude Code starts to hand work off, which is Claude's. */
function codexUser(meta: RolloutMeta | null | undefined): boolean {
  return (meta?.source === 'cli' || meta?.source === 'vscode') && meta.originator !== 'Claude Code';
}

/** A rollout's `session_meta` from its first line, or null when it is none. */
async function codexRolloutMeta(file: string): Promise<RolloutMeta | null> {
  const entry = await firstEntry(file, () => true);
  const payload = entry?.payload as Entry | undefined;
  if (entry?.type !== 'session_meta' || !payload || typeof payload.id !== 'string') return null;
  return {
    id: payload.id,
    timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : '',
    cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
    source: payload.source,
    originator: typeof payload.originator === 'string' ? payload.originator : null,
    parent: typeof payload.parent_thread_id === 'string' ? payload.parent_thread_id : null,
  };
}

/**
 * Codex writes a message as an `event_msg` `user_message` / `agent_message`
 * event in its default (legacy) history mode, and as an `item_completed`
 * message item in paginated mode; neither writes both. Tool calls are
 * `response_item`s in both modes, and also tool items in paginated mode, so a
 * turn's tool lines come from the form its message came in. A rollout resumed
 * in another mode reads in file order.
 */
const CODEX_ROLES: Record<string, 'user' | 'assistant' | undefined> = {
  user_message: 'user', agent_message: 'assistant', UserMessage: 'user', AgentMessage: 'assistant',
};
/** Item types that are a tool call; any other unrecognized item is skipped. */
const CODEX_TOOL_ITEMS = new Set(['CommandExecution', 'McpToolCall', 'FileChange', 'WebSearch', 'ImageView', 'Extension']);

async function codexMessages(path: string): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  let paginated = false;
  await eachEntry(path, (entry) => {
    const payload = entry.payload as Entry | undefined;
    if (!payload) return;
    if (entry.type === 'response_item') {
      if (!paginated) messages.push(...codexResponseTool(payload));
      return;
    }
    if (entry.type !== 'event_msg') return;
    const eventRole = CODEX_ROLES[payload.type as string];
    if (eventRole && typeof payload.message === 'string') {
      paginated = false;
      messages.push({ role: eventRole, text: payload.message });
    }
    const item = payload.type === 'item_completed' ? payload.item as Entry | undefined : undefined;
    if (!item || typeof item.type !== 'string') return;
    const role = CODEX_ROLES[item.type];
    const text = role && Array.isArray(item.content) ? blockText(item.content) : '';
    if (text) {
      paginated = true;
      messages.push({ role: role!, text });
    } else if (paginated && CODEX_TOOL_ITEMS.has(item.type)) {
      messages.push({ role: 'tool', text: toolLine(item.type, item) });
    }
  });
  return messages;
}

/** A `response_item` tool call as its tool line: a function's JSON arguments, a shell's command, a custom tool's input, a search's query. */
function codexResponseTool(payload: Entry): ChatMessage[] {
  if (typeof payload.name === 'string' && payload.type === 'function_call') {
    let args: unknown = {};
    try { args = typeof payload.arguments === 'string' ? JSON.parse(payload.arguments) : {}; } catch { /* unparsed: the name alone */ }
    return [{ role: 'tool', text: toolLine(payload.name, args) }];
  }
  if (typeof payload.name === 'string' && payload.type === 'custom_tool_call') return [{ role: 'tool', text: toolLine(payload.name, { input: payload.input }) }];
  if (payload.type === 'local_shell_call') return [{ role: 'tool', text: toolLine('shell', (payload.action as Entry | undefined) ?? {}) }];
  if (payload.type === 'web_search_call') return [{ role: 'tool', text: toolLine('web_search', (payload.action as Entry | undefined) ?? {}) }];
  if (payload.type === 'image_generation_call') return [{ role: 'tool', text: toolLine('image_generation', { prompt: payload.revised_prompt }) }];
  return [];
}

// ---- Shared.

type Entry = Record<string, unknown>;

function jsonLines(text: string): Entry[] {
  return text.split('\n').flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return isEntry(value) ? [value] : [];
    } catch {
      return [];
    }
  });
}

async function eachEntry(path: string, visit: (entry: Entry) => void): Promise<void> {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) jsonLines(line).forEach(visit);
}

/** The first entry `test` accepts, streaming no further than it; none when the file cannot be read. */
async function firstEntry(path: string, test: (entry: Entry) => boolean): Promise<Entry | undefined> {
  const input = createReadStream(path);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const found = jsonLines(line).find(test);
      if (found) return found;
    }
  } catch {
    // Unreadable: none.
  } finally {
    input.destroy();
  }
  return undefined;
}

function isEntry(value: unknown): value is Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A message's text blocks, with `[image]` for each image so an image-only message still counts. */
function blockText(blocks: unknown[]): string {
  return blocks
    .map((block) => (!isEntry(block) ? '' : typeof block.text === 'string' ? block.text : typeof block.type === 'string' && /image/i.test(block.type) ? '[image]' : ''))
    .filter((text) => text.trim())
    .join('\n');
}

/** One line per tool call: its name and the first argument that says what it did. */
function toolLine(name: string, input: unknown): string {
  const fields = typeof input === 'object' && input !== null ? input as Entry : {};
  const parsed = Array.isArray(fields.parsed_cmd) ? (fields.parsed_cmd[0] as Entry | undefined)?.cmd : undefined;
  const detail = [parsed, fields.command, fields.description, fields.file_path, fields.path, fields.pattern, fields.url, fields.query, fields.prompt, fields.tool, fields.kind, fields.cmd, fields.input]
    .map((value) => (Array.isArray(value) ? value.join(' ') : value))
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  const line = detail === undefined ? name : `${name}: ${detail.replace(/\s+/g, ' ').trim()}`;
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** How much of a Claude transcript's end is read for its latest title. */
const TAIL_BYTES = 256 * 1024;

async function readTail(file: string): Promise<string> {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const position = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.allocUnsafe(Math.min(TAIL_BYTES, size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}

async function byNewest(paths: string[]): Promise<{ path: string; mtimeMs: number }[]> {
  const stats = await Promise.all(paths.map(async (path) => ({ path, mtimeMs: (await stat(path).catch(() => null))?.mtimeMs })));
  return stats
    .filter((file): file is { path: string; mtimeMs: number } => file.mtimeMs !== undefined)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The processes holding any of `files` open; null where that cannot be read. */
async function processesHolding(files: string[]): Promise<number[] | null> {
  if (files.length === 0) return [];
  if (process.platform === 'win32') {
    const holders = await windowsFileHolders(files);
    return holders && [...new Set(holders.flat())];
  }
  if (process.platform === 'linux') {
    const pids = (await readdir('/proc').catch(() => [] as string[])).filter((name) => /^\d+$/.test(name)).map(Number);
    const holding = await Promise.all(pids.map(async (pid) => ((await readOpenFiles(pid)).some((file) => files.includes(file)) ? pid : null)));
    return holding.filter((pid): pid is number => pid !== null);
  }
  if (process.platform !== 'darwin') return null;
  // lsof exits 1 when no process holds them; only a failure to run it leaves the answer unknown.
  const result = await spawnAndCapture('/usr/sbin/lsof', ['-t', '--', ...files], { timeoutMs: 3000 });
  return result.ok ? [...new Set(result.stdout.split('\n').filter((line) => /^\d+$/.test(line)).map(Number))] : null;
}

/** Paths a process holds open: `lsof` on macOS, `/proc` on Linux, none elsewhere. */
async function readOpenFiles(pid: number): Promise<string[]> {
  if (process.platform === 'linux') {
    const dir = `/proc/${pid}/fd`;
    const fds = await readdir(dir).catch(() => [] as string[]);
    const targets = await Promise.all(fds.map((fd) => readlink(join(dir, fd)).catch(() => '')));
    return targets.filter((target) => target.startsWith('/'));
  }
  if (process.platform !== 'darwin') return [];
  const result = await spawnAndCapture('/usr/sbin/lsof', ['-a', '-p', String(pid), '-Fn'], { timeoutMs: 3000 });
  if (!result.ok) return [];
  return result.stdout.split('\n').filter((line) => line.startsWith('n/')).map((line) => line.slice(1));
}

/** The live user-chat rollouts a process holds open on Windows. */
async function openRollouts(pid: number, env: CliEnv): Promise<string[]> {
  return (await heldRollouts(env)).flatMap(({ path, pids }) => (pids.includes(pid) ? [path] : []));
}

type HeldRollout = { path: string; pids: number[] };
const heldRolloutReads = new Map<string, Promise<HeldRollout[]>>();

/**
 * The user-chat rollouts Codex is writing, with their holders. Windows tells a
 * file's holders, not a process's files, and asking about every rollout takes
 * seconds. Codex locks `thread-writer-locks/<id>.lock` before it opens a
 * thread's rollout and removes it after, so those ids name every rollout a
 * process can hold, however long idle; one a crash left names a rollout nothing
 * holds. Lookups in flight together, one per Codex Surface of a listing, share
 * one read.
 */
function heldRollouts(env: CliEnv): Promise<HeldRollout[]> {
  const home = codexHome(env);
  let read = heldRolloutReads.get(home);
  if (!read) {
    read = (async () => {
      const locks = (await readdir(join(home, 'thread-writer-locks')).catch(() => [] as string[])).map((name) => basename(name, '.lock'));
      const written = (await codexFiles(env)).filter((path) => locks.some((id) => OWNERS.codex.holds(path, id)));
      const metas = await Promise.all(written.map(codexRolloutMeta));
      const chats = written.filter((_, i) => codexUser(metas[i]));
      return (await windowsFileHolders(chats))?.map((pids, i) => ({ path: chats[i]!, pids })) ?? [];
    })().finally(() => heldRolloutReads.delete(home));
    heldRolloutReads.set(home, read);
  }
  return read;
}
