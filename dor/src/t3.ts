/**
 * The `t3` chat owner (`docs/specs/chat.md` -> "T3"): T3 Code's threads, read and
 * driven only through its published surfaces. `dor` borrows a session from T3's own
 * CLI for one command, talks to the running server's MCP endpoint with it, and
 * revokes it; it never opens T3's database.
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { processExists, spawnAndCapture } from 'dor-lib-common';
import { chatHandle } from './commands/chat-handle.js';
import { cwdPathsEqual } from './commands/cwd.js';
import { CliError } from './commands/errors.js';
import type { ChatListOptions, ChatMessage, ChatPane, ChatRecord, CliEnv } from './commands/types.js';

/** One borrowed MCP session on the running T3 server. */
export interface T3Session {
  /** A tool's structured result; a tool's own failure throws its message. */
  call(tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

/** Opens a session on the running T3, able to change threads only with `operate`; null when T3 is not running. */
export type T3Connector = (env: CliEnv, operate: boolean) => Promise<T3Session | null>;

/** `dor`'s side of the `t3` owner, over a connector. */
export function t3Owner(connect: T3Connector) {
  /** `run` on a session, which is always revoked; OWNER_UNAVAILABLE when T3 is not running. */
  async function withSession<T>(env: CliEnv, operate: boolean, run: (session: T3Session) => Promise<T>): Promise<T> {
    const session = await connect(env, operate);
    if (!session) throw new CliError('OWNER_UNAVAILABLE', 'T3 Code is not running; start it to reach its chats');
    try {
      return await run(session);
    } finally {
      await session.close().catch(() => undefined);
    }
  }

  return {
    async find(id: string, env: CliEnv): Promise<ChatRecord | null> {
      return withSession(env, false, async (session) => {
        const read = await session.call('t3_thread_read', { threadId: id, view: 'activity', limit: 1, runLimit: 1 }).catch((error: unknown) => {
          if (error instanceof T3ToolError && error.code === 'thread_not_found') return null;
          throw error;
        });
        if (!read || !isRecord(read.thread)) return null;
        return record(read.thread, await projectRoots(session));
      });
    },
    /** Newest first. Among every owner's, none when T3 cannot be reached, so it never hides the others. */
    async list(env: CliEnv, { all, owner, cwd, handles }: ChatListOptions): Promise<ChatRecord[]> {
      if ((owner !== undefined && owner !== 't3') || (handles && ![...handles].some((handle) => handle.startsWith('chat:t3_')))) return [];
      const listed = withSession(env, false, async (session) => {
        const [roots, threads] = await Promise.all([projectRoots(session), pages(session, 't3_thread_list', 'threads', { allProjects: true, includeSubagents: all })]);
        return threads.map((thread) => record(thread, roots));
      });
      const chats = owner === 't3' ? await listed : await listed.catch(() => []);
      return chats.filter((chat) => (!handles || handles.has(chat.handle)) && (all || chat.user)
        && (cwd === undefined || cwdPathsEqual(chat.cwd, cwd)));
    },
    async read(chat: ChatRecord, env: CliEnv): Promise<ChatMessage[]> {
      return withSession(env, false, async (session) => {
        // Newest page first, each page oldest item first, back to the thread's start.
        const pages: ChatMessage[][] = [];
        let before: number | undefined;
        for (;;) {
          const read = await session.call('t3_thread_read', { threadId: chat.id, view: 'activity', limit: PAGE, runLimit: 1, maxCharsPerItem: MAX_ITEM_CHARS, ...(before === undefined ? {} : { beforePosition: before }) });
          const items = Array.isArray(read.items) ? read.items.filter(isRecord) : [];
          pages.unshift(items.flatMap(itemMessage));
          const earlier = read.earlierPosition;
          if (typeof earlier !== 'number' || (before !== undefined && earlier >= before)) break;
          before = earlier;
        }
        return pages.flat();
      });
    },
    /** The pane that shows `chat`, or with `fork`, a new branch of it that T3 makes. */
    async pane(chat: ChatRecord, fork: boolean, env: CliEnv): Promise<ChatPane> {
      return withSession(env, fork, async (session) => {
        const [environment, threadId] = await Promise.all([
          session.call('t3_environment_read', {}).then((read) => read.environmentId),
          fork ? session.call('t3_thread_transfer', { action: 'fork', threadId: chat.id }).then((forked) => forked.targetThreadId) : chat.id,
        ]);
        if (typeof environment !== 'string' || typeof threadId !== 'string') throw new Error(`T3 Code did not say where ${chat.handle} is`);
        return { args: [environment, threadId], chat: chatHandle('t3', threadId) };
      });
    },
  };
}

const PAGE = 100;
const MAX_ITEM_CHARS = 20000;
const TOOL_LINE = 200;

/** Every page of a cursor-paged list tool's `field`. */
async function pages(session: T3Session, tool: string, field: string, args: Record<string, unknown>): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  let cursor: unknown;
  for (;;) {
    const result = await session.call(tool, { ...args, limit: PAGE, ...(cursor === undefined ? {} : { cursor }) });
    if (Array.isArray(result[field])) rows.push(...result[field].filter(isRecord));
    cursor = result.nextCursor;
    // A cursor T3 gave before would page forever.
    if ((typeof cursor !== 'number' && typeof cursor !== 'string') || seen.has(cursor)) break;
    seen.add(cursor);
  }
  return rows;
}

async function projectRoots(session: T3Session): Promise<Map<string, string>> {
  const projects = await pages(session, 't3_project_list', 'projects', {});
  return new Map(projects.flatMap((project) => (typeof project.id === 'string' && typeof project.workspaceRoot === 'string' ? [[project.id, project.workspaceRoot] as const] : [])));
}

/** A thread as a chat: in its project's folder, a person's unless a provider's subagent. */
function record(thread: Record<string, unknown>, roots: Map<string, string>): ChatRecord {
  const id = String(thread.threadId);
  return {
    handle: chatHandle('t3', id),
    owner: 't3',
    id,
    cwd: (typeof thread.projectId === 'string' && roots.get(thread.projectId)) || null,
    name: typeof thread.title === 'string' && thread.title !== '' ? thread.title : null,
    transcript: null,
    updated: typeof thread.updatedAt === 'string' ? thread.updatedAt : new Date(0).toISOString(),
    user: thread.relationshipToParent !== 'subagent',
    parent: typeof thread.parentThreadId === 'string' ? chatHandle('t3', thread.parentThreadId) : null,
  };
}

const TOOL_ITEMS = new Set(['command_execution', 'dynamic_tool', 'file_change', 'file_search', 'web_search', 'subagent']);

/** A timeline item as `read` shows it: the messages, a recap, and one line per tool call. */
function itemMessage(item: Record<string, unknown>): ChatMessage[] {
  const text = typeof item.text === 'string' ? `${item.text}${item.textTruncated === true ? '…' : ''}` : null;
  if (item.type === 'user_message' && text) return [{ role: 'user', text }];
  if (item.type === 'assistant_message' && text) return [{ role: 'assistant', text }];
  if (item.type === 'compaction' && text) return [{ role: 'summary', text }];
  if (typeof item.type !== 'string' || !TOOL_ITEMS.has(item.type)) return [];
  const line = [item.title, item.commandInput, text].find((value): value is string => typeof value === 'string' && value.trim() !== '');
  return [{ role: 'tool', text: (line ?? item.type).trim().split('\n', 1)[0].slice(0, TOOL_LINE) }];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A T3 tool's own refusal, by its `OrchestratorMcpFailure` code. */
export class T3ToolError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

// ---- The connector: `t3` on PATH, the server `<T3CODE_HOME>/userdata/server-runtime.json` names.

/** How long a borrowed session lives if `dor` dies before revoking it. */
const SESSION_TTL = '10m';
const CLI_TIMEOUT_MS = 30_000;
const MCP_PROTOCOL = '2025-06-18';

/** T3's state directory: `T3CODE_HOME`, as its CLI reads it, else `~/.t3`. */
function t3StateDir(env: CliEnv): string {
  return join(env.T3CODE_HOME || join(env.HOME ?? homedir(), '.t3'), 'userdata');
}

/** The running server's origin, or null when none runs. */
/** The live server's origin, at a loopback address: dor never reaches T3 anywhere else. */
async function serverOrigin(env: CliEnv): Promise<URL | null> {
  let state: { origin?: unknown; pid?: unknown };
  try {
    state = JSON.parse(await readFile(join(t3StateDir(env), 'server-runtime.json'), 'utf8')) as typeof state;
  } catch {
    return null;
  }
  if (typeof state.origin !== 'string' || typeof state.pid !== 'number' || !processExists(state.pid)) return null;
  let origin: URL | null = null;
  try {
    origin = new URL(state.origin);
  } catch {}
  if (origin?.protocol !== 'http:' || !LOOPBACK_HOSTS.has(origin.hostname)) {
    throw new CliError('OWNER_UNAVAILABLE', `T3 Code listens at ${state.origin}; dor chat reaches only a T3 Code server on 127.0.0.1 or [::1]`);
  }
  if (origin.hostname === 'localhost') origin.hostname = '127.0.0.1';
  return origin;
}

// T3 records a wildcard or unset host as 127.0.0.1, and any other host as given.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

async function t3Cli(env: CliEnv, args: string[]): Promise<string> {
  const result = await spawnAndCapture('t3', args, { env: { ...process.env, ...env, NO_COLOR: '1' }, timeoutMs: CLI_TIMEOUT_MS });
  if (!result.ok) throw new Error(`t3 ${args.slice(0, 3).join(' ')} failed: ${result.error.message}`);
  if (result.exitCode !== 0) throw new Error(`t3 ${args.slice(0, 3).join(' ')} failed: ${result.stderr.trim() || `exit ${result.exitCode}`}`);
  return result.stdout;
}

/** Sessions from `t3 auth session issue`, revoked on close, over T3's streamable HTTP MCP endpoint. */
export const nodeT3: T3Connector = async (env, operate) => {
  const origin = await serverOrigin(env);
  if (!origin) return null;
  const scopes = ['orchestration:read', ...(operate ? ['orchestration:operate'] : [])].flatMap((scope) => ['--scope', scope]);
  const issued = JSON.parse(await t3Cli(env, ['auth', 'session', 'issue', '--json', '--subject', 'mcp-client', ...scopes, '--ttl', SESSION_TTL, '--label', 'Dormouse dor chat'])) as { sessionId?: unknown; token?: unknown };
  if (typeof issued.sessionId !== 'string' || typeof issued.token !== 'string') throw new Error('t3 auth session issue returned no session');
  const { sessionId, token } = issued;
  const endpoint = new URL('/mcp', origin);
  let mcpSession: string | null = null;
  let nextId = 1;
  const headers = () => ({
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(mcpSession ? { 'mcp-session-id': mcpSession, 'mcp-protocol-version': MCP_PROTOCOL } : {}),
  });
  const rpc = async (method: string, params: Record<string, unknown>, notify = false): Promise<Record<string, unknown>> => {
    const id = notify ? undefined : nextId++;
    const response = await fetch(endpoint, { method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, params }) });
    mcpSession ??= response.headers.get('mcp-session-id');
    if (!response.ok && response.status !== 202) throw new Error(`T3 Code's MCP endpoint answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    if (notify) return {};
    const reply = rpcReply(await response.text(), response.headers.get('content-type') ?? '', id!);
    if (isRecord(reply.error)) throw new Error(`T3 Code refused ${method}: ${String(reply.error.message)}`);
    return isRecord(reply.result) ? reply.result : {};
  };
  const revoke = () => t3Cli(env, ['auth', 'session', 'revoke', sessionId]).then(() => undefined);
  try {
    await rpc('initialize', { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: 'dormouse-dor', version: '1' } });
    await rpc('notifications/initialized', {}, true);
  } catch (error) {
    await revoke().catch(() => undefined);
    throw error;
  }
  return {
    async call(tool, args) {
      const result = await rpc('tools/call', { name: tool, arguments: args });
      const content = isRecord(result.structuredContent) ? result.structuredContent : {};
      if (result.isError === true) {
        // A refusal is an `OrchestratorMcpFailure`, structured or as the text's JSON.
        const text = Array.isArray(result.content) ? result.content.filter(isRecord).map((part) => part.text).filter((part) => typeof part === 'string').join('\n') : '';
        let failure: unknown = content.code === undefined ? null : content;
        try { failure ??= JSON.parse(text); } catch { /* plain text */ }
        const { code, message } = isRecord(failure) ? failure : {};
        throw new T3ToolError(typeof code === 'string' ? code : 'error', `T3 Code: ${typeof message === 'string' ? message : text || `${tool} failed`}`);
      }
      return content;
    },
    async close() {
      if (mcpSession) await fetch(endpoint, { method: 'DELETE', headers: headers() }).catch(() => undefined);
      await revoke();
    },
  };
};

/** The JSON-RPC response to `id`, from a JSON body or an SSE stream's `data:` events. */
function rpcReply(body: string, contentType: string, id: number): Record<string, unknown> {
  const messages = contentType.includes('text/event-stream')
    ? body.split(/\r?\n\r?\n/).map((event) => event.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n')).filter(Boolean)
    : [body];
  for (const message of messages) {
    try {
      const parsed: unknown = JSON.parse(message);
      const found = (Array.isArray(parsed) ? parsed : [parsed]).find((entry) => isRecord(entry) && entry.id === id);
      if (isRecord(found)) return found;
    } catch {
      // Not JSON: not the reply.
    }
  }
  throw new Error('T3 Code\'s MCP endpoint sent no reply');
}
