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

function claudeConfigDir(env: CliEnv): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

/** How `dor` reads what a process has open; tests replace it. */
export type OpenFilesReader = (pid: number) => Promise<string[]>;

/** `NODE_HOST`'s chats, from this machine's files. */
export function nodeChats(openFiles: OpenFilesReader = readOpenFiles): ChatHost {
  return {
    async liveChat(agent, env) {
      const id = agent.owner === 'claude' ? await claudeLiveChat(agent.pid, env) : await codexLiveChat(agent.pid, openFiles);
      return id === null ? null : chatHandle(agent.owner, id);
    },
  };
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

const ROLLOUT_FILE = /[\\/]rollout-[^\\/]+\.jsonl$/;

/** Codex holds its rollouts open, its subagents' too: the newest open one that is not a subagent's. */
async function codexLiveChat(pid: number, openFiles: OpenFilesReader): Promise<string | null> {
  let newest: { id: string; timestamp: string } | null = null;
  for (const file of (await openFiles(pid)).filter((path) => ROLLOUT_FILE.test(path))) {
    const meta = await codexRolloutMeta(file);
    if (meta && !meta.subagent && (newest === null || meta.timestamp > newest.timestamp)) newest = meta;
  }
  return newest?.id ?? null;
}

interface RolloutMeta {
  id: string;
  timestamp: string;
  /** Spawned by another Codex thread (its `source` names a subagent), not by a person. */
  subagent: boolean;
}

/** A rollout's first line, its `session_meta`, or null when it is not one. */
async function codexRolloutMeta(file: string): Promise<RolloutMeta | null> {
  const line = await readFirstLine(file);
  try {
    const entry = JSON.parse(line ?? '') as { type?: unknown; payload?: Record<string, unknown> };
    const payload = entry.payload;
    if (entry.type !== 'session_meta' || !payload || typeof payload.id !== 'string') return null;
    const source = payload.source;
    return {
      id: payload.id,
      timestamp: typeof payload.timestamp === 'string' ? payload.timestamp : '',
      subagent: typeof source === 'object' && source !== null && 'subagent' in source,
    };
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
    const buffer = Buffer.alloc(FIRST_LINE_LIMIT);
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
