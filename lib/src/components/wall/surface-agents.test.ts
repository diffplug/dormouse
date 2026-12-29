import { afterEach, expect, it, vi } from 'vitest';
import type { Surface } from 'dor/commands/types';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import type { TerminalContextRequest } from '../../lib/terminal-context-types';
import { attachSurfaceAgents } from './surface-agents';

afterEach(() => setPlatform(new FakePtyAdapter()));

const terminal = (id: string, commandLine?: string): Surface => ({
  id, kind: 'terminal', renderMode: null, title: id, focused: false, view: 'paned', cwd: '/repo',
  activity: commandLine ? 'running' : 'finished', command: commandLine ?? null, url: null,
  ringing: false, todo: false, awaited: false, program: null, ...(commandLine ? { commandLine, commandStartedAt: 7 } : {}),
});

it('asks the host only about Surfaces running an agent with chats, by its owner', async () => {
  const asked: TerminalContextRequest[] = [];
  const fake = new FakePtyAdapter();
  setPlatform(Object.assign(fake, {
    async terminalContext(request: TerminalContextRequest) {
      asked.push(request);
      return { agent: request.op === 'agent' && request.id !== 'surface:4' ? { pid: 42 } : null };
    },
  }));
  const surfaces = await attachSurfaceAgents([
    terminal('surface:1', 'CLAUDE_CONFIG_DIR=/x claude --resume abc'),
    terminal('surface:2', 'pnpm dev'),
    terminal('surface:3'),
    terminal('surface:4', 'codex'),
    terminal('surface:5', 'pi'),
    { ...terminal('surface:6', 'claude'), kind: 'tool' },
  ]);
  expect(asked).toEqual([
    { op: 'agent', id: 'surface:1', commands: ['claude'], run: 7 },
    { op: 'agent', id: 'surface:4', commands: ['codex'], run: 7 },
  ]);
  expect(surfaces.map((surface) => surface.agent ?? null)).toEqual([{ owner: 'claude', pid: 42 }, null, null, null, null, null]);
});

it('leaves a Surface without `agent` when its lookup outlasts the deadline', async () => {
  vi.useFakeTimers();
  try {
    const fake = new FakePtyAdapter();
    setPlatform(Object.assign(fake, { terminalContext: () => new Promise(() => {}) }));
    const pending = attachSurfaceAgents([terminal('surface:1', 'claude')]);
    await vi.advanceTimersByTimeAsync(2000);
    expect((await pending)[0].agent).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
