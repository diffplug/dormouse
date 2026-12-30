/**
 * Chat owners (`docs/specs/chat.md` -> "Owners"): where each agent keeps its
 * conversations, read from the agent's own files. Nothing here writes them.
 */

import { open, readdir, readFile, readlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { spawnAndCapture } from 'dor-lib-common';
import type { ChatHost, CliEnv, SurfaceAgent } from './commands/types.js';

export function chatHandle(owner: SurfaceAgent['owner'], id: string): string {
  return `chat:${owner}_${id}`;
}

/** How `dor` reads what a process has open; tests replace it. */
export type OpenFilesReader = (pid: number) => Promise<string[]>;

/** An owner's id as it can appear in a handle: one printable token. */
const CHAT_ID = /^[\w.-]+$/;

/** `NODE_HOST`'s chats, from this machine's files. */
export function nodeChats(openFiles: OpenFilesReader = readOpenFiles): ChatHost {
  return {
    async liveChat(agent, env) {
      const id = agent.owner === 'claude' ? await claudeLiveChat(agent.pid, env) : await codexLiveChat(agent.pid, openFiles);
      return id !== null && CHAT_ID.test(id) ? chatHandle(agent.owner, id) : null;
    },
  };
}

/** Claude records each running process's session in `sessions/<pid>.json`, following `/clear` and `/resume`;
 *  a headless one (`--print`, the SDK, T3) names its `entrypoint`. */
async function claudeLiveChat(pid: number, env: CliEnv): Promise<string | null> {
  try {
    const dir = env.CLAUDE_CONFIG_DIR || join(env.HOME ?? homedir(), '.claude');
    const record = JSON.parse(await readFile(join(dir, 'sessions', `${pid}.json`), 'utf8')) as { pid?: unknown; sessionId?: unknown; entrypoint?: unknown };
    const headless = typeof record.entrypoint === 'string' && (record.entrypoint.startsWith('sdk-') || record.entrypoint === 't3-code');
    return record.pid === pid && !headless && typeof record.sessionId === 'string' ? record.sessionId : null;
  } catch {
    return null;
  }
}

const ROLLOUT_FILE = /[\\/]rollout-[^\\/]+\.jsonl$/;

/** Codex holds its rollouts open, its subagents' and `exec` runs' too: the newest open one a person drives. */
async function codexLiveChat(pid: number, openFiles: OpenFilesReader): Promise<string | null> {
  const metas = await Promise.all((await openFiles(pid)).filter((path) => ROLLOUT_FILE.test(path)).map(codexRolloutMeta));
  let newest: RolloutMeta | null = null;
  for (const meta of metas) if (meta && (newest === null || meta.timestamp > newest.timestamp)) newest = meta;
  return newest?.id ?? null;
}

interface RolloutMeta {
  id: string;
  timestamp: string;
}

/** A rollout's `session_meta` from its first line, or null when it is none or
 *  its `source` is not a person's (`cli`, `vscode`): a subagent's, `exec`'s. */
async function codexRolloutMeta(file: string): Promise<RolloutMeta | null> {
  const line = await readFirstLine(file);
  try {
    const entry = JSON.parse(line ?? '') as { type?: unknown; payload?: Record<string, unknown> };
    const payload = entry.payload;
    if (entry.type !== 'session_meta' || !payload || typeof payload.id !== 'string') return null;
    if (payload.source !== 'cli' && payload.source !== 'vscode') return null;
    return { id: payload.id, timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : '' };
  } catch {
    return null;
  }
}

/** A rollout's first line holds Codex's base instructions, tens of KB. */
const FIRST_LINE_LIMIT = 1024 * 1024;

async function readFirstLine(file: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.allocUnsafe(FIRST_LINE_LIMIT);
    const { bytesRead } = await handle.read(buffer, 0, FIRST_LINE_LIMIT, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const end = text.indexOf('\n');
    return end === -1 ? (bytesRead < FIRST_LINE_LIMIT ? text : null) : text.slice(0, end);
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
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
