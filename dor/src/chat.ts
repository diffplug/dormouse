/**
 * Chat owners (`docs/specs/chat.md` -> "Owners"): where each agent keeps its
 * conversations, read from the agent's own files. Nothing here writes them.
 * The formats are the agents' own and undocumented, so an entry this does not
 * recognize is skipped, never an error.
 */

import { createReadStream } from 'node:fs';
import { open, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { spawnAndCapture } from 'dor-lib-common';
import { chatHandle } from './commands/chat-handle.js';
import { cwdPathsEqual } from './commands/cwd.js';
import type { ChatHost, ChatMessage, ChatOwner, ChatRecord, CliEnv } from './commands/types.js';

/** How `dor` reads what a process has open; tests replace it. */
export type OpenFilesReader = (pid: number) => Promise<string[]>;

/** `NODE_HOST`'s chats, from this machine's files. */
export function nodeChats(openFiles: OpenFilesReader = readOpenFiles): ChatHost {
  return {
    async liveChat(agent, env) {
      const id = agent.owner === 'claude' ? await claudeLiveChat(agent.pid, env) : await codexLiveChat(agent.pid, openFiles);
      return id === null ? null : chatHandle(agent.owner, id);
    },
    async find(owner, id, env) {
      // An id names a file: never let one climb out of its owner's store.
      if (!/^[\w.-]+$/.test(id) || id.startsWith('.')) return null;
      const files = owner === 'claude'
        ? (await claudeFiles(env)).filter((file) => basename(file) === `${id}.jsonl`)
        : (await codexFiles(env)).filter((file) => basename(file).endsWith(`-${id}.jsonl`));
      const [newest] = await byNewest(files);
      if (!newest) return null;
      return OWNERS[owner].record(newest.path, newest.mtimeMs, env, new Names());
    },
    async *list(env, { all, owner, cwd }) {
      const owners = (Object.entries(OWNERS) as [ChatOwner, OwnerStore][]).filter(([name]) => owner === undefined || name === owner);
      const files = await Promise.all(owners.map(async ([name, store]) => (await store.files(env)).map((path) => ({ owner: name, path }))));
      const owned = new Map(files.flat().map((file) => [file.path, file.owner]));
      const names = new Names();
      // Checked on what a record's head says, before an owner reads any more of its file.
      const accept = (record: ChatHead) => (all || record.user) && (cwd === undefined || cwdPathsEqual(record.cwd, cwd));
      for (const file of await byNewest([...owned.keys()])) {
        const record = await OWNERS[owned.get(file.path)!].record(file.path, file.mtimeMs, env, names, accept);
        if (record) yield record;
      }
    },
    async read(chat) {
      return OWNERS[chat.owner].messages(chat.transcript);
    },
    async livePids(chat, env) {
      return chat.owner === 'claude' ? claudeLivePids(chat.id, env) : processesHolding(chat.transcript);
    },
  };
}

/** What a transcript's head says, before its name is read. */
type ChatHead = Omit<ChatRecord, 'name'>;

interface OwnerStore {
  files(env: CliEnv): Promise<string[]>;
  /** The chat a history file holds, or null when it holds none or `accept` refuses its head. */
  record(path: string, mtimeMs: number, env: CliEnv, names: Names, accept?: (head: ChatHead) => boolean): Promise<ChatRecord | null>;
  messages(path: string): Promise<ChatMessage[]>;
}

/** Codex's thread names, read once per listing. */
class Names {
  private codex: Promise<Map<string, string>> | null = null;
  codexNames(env: CliEnv): Promise<Map<string, string>> {
    this.codex ??= readFile(join(codexHome(env), 'session_index.jsonl'), 'utf8').then((text) => {
      const names = new Map<string, string>();
      for (const entry of jsonLines(text)) {
        if (typeof entry.id === 'string' && typeof entry.thread_name === 'string') names.set(entry.id, entry.thread_name);
      }
      return names;
    }, () => new Map());
    return this.codex;
  }
}

const OWNERS: Record<ChatOwner, OwnerStore> = {
  claude: {
    files: claudeFiles,
    async record(path, mtimeMs, _env, _names, accept = () => true) {
      const head = jsonLines(await readSlice(path, 'head'));
      const first = head.find((entry) => typeof entry.entrypoint === 'string');
      const entrypoint = first?.entrypoint as string | undefined;
      const chat: ChatHead = {
        handle: chatHandle('claude', basename(path, '.jsonl')),
        owner: 'claude',
        id: basename(path, '.jsonl'),
        cwd: typeof first?.cwd === 'string' ? first.cwd : null,
        transcript: path,
        updated: new Date(mtimeMs).toISOString(),
        // SDK and headless runs (`sdk-*`) and T3's sessions (`t3-code`) are no person's terminal chat.
        user: entrypoint !== undefined && !entrypoint.startsWith('sdk-') && entrypoint !== 't3-code' && first?.isSidechain !== true,
        parent: null,
      };
      // The latest title sits at the end of a transcript of any length.
      return accept(chat) ? { ...chat, name: claudeName([...head, ...jsonLines(await readSlice(path, 'tail'))]) } : null;
    },
    messages: (path) => collect(path, claudeEntryMessages),
  },
  codex: {
    files: codexFiles,
    async record(path, mtimeMs, env, names, accept = () => true) {
      const meta = await codexRolloutMeta(path);
      if (!meta) return null;
      const chat: ChatHead = {
        handle: chatHandle('codex', meta.id),
        owner: 'codex',
        id: meta.id,
        cwd: meta.cwd,
        transcript: path,
        updated: new Date(mtimeMs).toISOString(),
        user: meta.source === 'cli' || meta.source === 'vscode',
        parent: meta.parent === null ? null : chatHandle('codex', meta.parent),
      };
      return accept(chat) ? { ...chat, name: (await names.codexNames(env)).get(meta.id) ?? null } : null;
    },
    messages: codexMessages,
  },
};

// ---- Claude: `<config>/projects/<cwd slug>/<id>.jsonl`, one per session.

function claudeConfigDir(env: CliEnv): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

/** Claude records each running process's session in `sessions/<pid>.json`, following `/clear` and `/resume`. */
async function claudeLiveChat(pid: number, env: CliEnv): Promise<string | null> {
  try {
    const record = JSON.parse(await readFile(join(claudeConfigDir(env), 'sessions', `${pid}.json`), 'utf8')) as { pid?: unknown; sessionId?: unknown };
    return record.pid === pid && typeof record.sessionId === 'string' ? record.sessionId : null;
  } catch {
    return null;
  }
}

/** The running Claude processes whose per-process record names this session. */
async function claudeLivePids(id: string, env: CliEnv): Promise<number[]> {
  const dir = join(claudeConfigDir(env), 'sessions');
  const names = await readdir(dir).catch(() => [] as string[]);
  const records = await Promise.all(names.filter((name) => name.endsWith('.json')).map(async (name) => {
    try {
      return JSON.parse(await readFile(join(dir, name), 'utf8')) as { pid?: unknown; sessionId?: unknown };
    } catch {
      return null;
    }
  }));
  return records
    .filter((record) => record?.sessionId === id && typeof record.pid === 'number' && processAlive(record.pid))
    .map((record) => record!.pid as number);
}

/** A record outlives a process that crashed, so it counts only while its pid runs. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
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
  const blocks: Entry[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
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
  return env.CODEX_HOME || join(homedir(), '.codex');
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

/** Codex holds its rollouts open, its subagents' too: the newest open one that is not a subagent's. */
async function codexLiveChat(pid: number, openFiles: OpenFilesReader): Promise<string | null> {
  let newest: RolloutMeta | null = null;
  for (const file of (await openFiles(pid)).filter((path) => ROLLOUT_NAME.test(basename(path)))) {
    const meta = await codexRolloutMeta(file);
    if (meta && !isSubagent(meta.source) && (newest === null || meta.timestamp > newest.timestamp)) newest = meta;
  }
  return newest?.id ?? null;
}

interface RolloutMeta {
  id: string;
  timestamp: string;
  cwd: string | null;
  /** `cli` or `vscode` for a person's session; `{ subagent: … }` for one another thread spawned. */
  source: unknown;
  parent: string | null;
}

function isSubagent(source: unknown): boolean {
  return typeof source === 'object' && source !== null && 'subagent' in source;
}

/** A rollout's first line, its `session_meta`, or null when it is not one. */
async function codexRolloutMeta(file: string): Promise<RolloutMeta | null> {
  const [entry] = jsonLines(await readSlice(file, 'head'));
  const payload = entry?.payload as Entry | undefined;
  if (entry?.type !== 'session_meta' || !payload || typeof payload.id !== 'string') return null;
  return {
    id: payload.id,
    timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : '',
    cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
    source: payload.source,
    parent: typeof payload.parent_thread_id === 'string' ? payload.parent_thread_id : null,
  };
}

/**
 * Current Codex records each finished item (`event_msg` `item_completed`);
 * older rollouts carry only `user_message` / `agent_message` events. Both can
 * share a file, so the items win when there are any.
 */
async function codexMessages(path: string): Promise<ChatMessage[]> {
  const items: ChatMessage[] = [];
  const events: ChatMessage[] = [];
  await eachEntry(path, (entry) => {
    const payload = entry.payload as Entry | undefined;
    if (entry.type !== 'event_msg' || !payload) return;
    if (payload.type === 'user_message' && typeof payload.message === 'string') events.push({ role: 'user', text: payload.message });
    if (payload.type === 'agent_message' && typeof payload.message === 'string') events.push({ role: 'assistant', text: payload.message });
    const item = payload.type === 'item_completed' ? payload.item as Entry | undefined : undefined;
    if (!item || typeof item.type !== 'string' || item.type === 'Reasoning') return;
    const text = Array.isArray(item.content) ? blockText(item.content) : '';
    if (item.type === 'UserMessage') { if (text) items.push({ role: 'user', text }); }
    else if (item.type === 'AgentMessage') { if (text) items.push({ role: 'assistant', text }); }
    else items.push({ role: 'tool', text: toolLine(item.type, item) });
  });
  return items.length > 0 ? items : events;
}

// ---- Shared.

type Entry = Record<string, unknown>;

function jsonLines(text: string): Entry[] {
  return text.split('\n').flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? [value as Entry] : [];
    } catch {
      return [];
    }
  });
}

async function eachEntry(path: string, visit: (entry: Entry) => void): Promise<void> {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of lines) jsonLines(line).forEach(visit);
}

async function collect(path: string, toMessages: (entry: Entry) => ChatMessage[]): Promise<ChatMessage[]> {
  const messages: ChatMessage[] = [];
  await eachEntry(path, (entry) => messages.push(...toMessages(entry)));
  return messages;
}

function blockText(blocks: unknown[]): string {
  return blocks
    .map((block) => (typeof block === 'object' && block !== null && typeof (block as Entry).text === 'string' ? (block as Entry).text as string : ''))
    .filter((text) => text.trim())
    .join('\n');
}

/** One line per tool call: its name and the first argument that says what it did. */
function toolLine(name: string, input: unknown): string {
  const fields = typeof input === 'object' && input !== null ? input as Entry : {};
  const parsed = Array.isArray(fields.parsed_cmd) ? (fields.parsed_cmd[0] as Entry | undefined)?.cmd : undefined;
  const detail = [parsed, fields.command, fields.description, fields.file_path, fields.path, fields.pattern, fields.url, fields.query, fields.prompt]
    .map((value) => (Array.isArray(value) ? value.join(' ') : value))
    .find((value): value is string => typeof value === 'string' && value.trim() !== '');
  const line = detail === undefined ? name : `${name}: ${detail.replace(/\s+/g, ' ').trim()}`;
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** A transcript's head holds its metadata (a Codex rollout's first line is tens of KB); its tail, a Claude chat's latest title. */
const SLICE_BYTES = 256 * 1024;

async function readSlice(file: string, end: 'head' | 'tail'): Promise<string> {
  let handle;
  try {
    handle = await open(file, 'r');
    const { size } = await handle.stat();
    const position = end === 'head' ? 0 : Math.max(0, size - SLICE_BYTES);
    const buffer = Buffer.alloc(Math.min(SLICE_BYTES, size));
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

/** The processes holding a file open (Codex holds its rollout): `lsof` on macOS, `/proc` on Linux, none elsewhere. */
async function processesHolding(file: string): Promise<number[]> {
  if (process.platform === 'linux') {
    const pids = (await readdir('/proc').catch(() => [] as string[])).filter((name) => /^\d+$/.test(name)).map(Number);
    const holding = await Promise.all(pids.map(async (pid) => ((await readOpenFiles(pid)).includes(file) ? pid : null)));
    return holding.filter((pid): pid is number => pid !== null);
  }
  if (process.platform !== 'darwin') return [];
  const result = await spawnAndCapture('/usr/sbin/lsof', ['-t', '--', file], { timeoutMs: 3000 });
  return result.ok ? result.stdout.split('\n').filter((line) => /^\d+$/.test(line)).map(Number) : [];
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
