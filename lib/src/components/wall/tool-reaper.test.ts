// @vitest-environment jsdom
/**
 * Reaping (`docs/specs/dor-tool.md` -> Reaping): who may be stopped, what a
 * stop keeps, and how a rehydrate degrades. The hook's timing is pinned by
 * `use-tool-reaper.test.tsx`; a real PTY by
 * `standalone/sidecar/tool-reap.test.js`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import type { SpawnPtyOptions } from '../../lib/platform/types';
import { disposeSession, getOrCreateTerminal } from '../../lib/terminal-registry';
import { registry } from '../../lib/terminal-store';
import { applyTerminalSemanticEvents, getTerminalPaneState, subscribeToTerminalPaneState } from '../../lib/terminal-state-store';
import { parseToolMessage } from '@dor-tools/api/protocol';
import { getToolAnnounce, recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import { recordToolDirty, resetToolDirty } from '../../lib/tool-dirty-store';
import { applyLiveToolEvents, recordToolEvents, type ToolEvent } from '../../lib/tool-events';
import { hasToolDehydrate, takeToolReap, isToolReaped, isToolStopping, markToolReaped, resetToolReaps } from '../../lib/tool-reap-store';
import { createLathWallEngine, toolLeafMeta } from './lath-wall-engine';
import { _resetPendingKillsForTesting, addPendingKill } from '../../lib/pending-kills';
import { rehydrateTool, stopTool, TOOL_STOP_GRACE_MS, toolReapBlocker } from './tool-reaper';
import { toolRunEnded } from './use-tool-run-end';

vi.mock('@xterm/xterm', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-fit', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-unicode-graphemes', () => import('../../lib/xterm-test-mock'));
vi.mock('./agent-browser-surface-controller', () => ({ closeBrowserSurface: vi.fn() }));

const ID = 'tool';
const COMMAND = 'viewer --serve';
const PAYLOAD = '{"v":1,"state":{"expanded":["src"]}}';

let fake: FakePtyAdapter;
let writes: string[];
let spawns: Array<SpawnPtyOptions | undefined>;
let kills: string[];

const announce = (patch: Partial<{ dehydrate: boolean }> = {}) =>
  recordToolAnnounce(ID, { port: 6006, name: null, key: null, dehydrate: true, ...patch });

function startRun(command = COMMAND): void {
  applyTerminalSemanticEvents(ID, [
    { type: 'cwd', cwd: { path: '/repo', source: 'osc633' } as never },
    { type: 'commandLine', commandLine: command },
    { type: 'commandStart', source: 'osc633_boundaries' },
  ]);
}

/** A Tool leaf running its designated command, which declared itself safe to stop. */
function servingTool(params: Record<string, unknown> = {}) {
  const lath = createLathWallEngine();
  lath.store.addLeaf(ID, toolLeafMeta('Viewer', { surfaceType: 'tool', command: COMMAND, cwd: '/repo', toolPort: 'announced', ...params }), null);
  getOrCreateTerminal(ID);
  startRun();
  announce();
  return lath;
}

/** A `dehydrate` message (`json`, without its run and verb) as the PTY owner forwards it. */
const dehydrateEvent = (json: string): ToolEvent => {
  const message = parseToolMessage({ ...JSON.parse(json), run: 'r', verb: 'dehydrate' });
  if (message?.verb !== 'dehydrate') throw new Error(`not a dehydrate: ${json}`);
  return { kind: 'toolDehydrate', dehydrate: message.dehydrate };
};
function dehydrate(json: string): void {
  applyLiveToolEvents(ID, [dehydrateEvent(json)]);
}

async function finishStop(): Promise<void> {
  await vi.advanceTimersByTimeAsync(TOOL_STOP_GRACE_MS + 500);
}

beforeEach(() => {
  vi.useFakeTimers();
  fake = new FakePtyAdapter();
  writes = [];
  spawns = [];
  kills = [];
  const write = fake.writePty.bind(fake);
  fake.writePty = (id, data, options) => { if (id === ID) writes.push(data); write(id, data, options); };
  const spawn = fake.spawnPty.bind(fake);
  fake.spawnPty = (id, options) => { if (id === ID) spawns.push(options); spawn(id, options); };
  const kill = fake.killPty.bind(fake);
  fake.killPty = (id) => { kills.push(id); kill(id); };
  setPlatform(fake);
});

afterEach(() => {
  disposeSession(ID);
  resetToolAnnounces();
  resetToolDirty();
  resetToolReaps();
  vi.useRealTimers();
});

describe('toolReapBlocker', () => {
  it('admits a running Tool that declared dehydrate, whether its state is clean or unreported', () => {
    const lath = servingTool();
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toBeNull();
    recordToolDirty(ID, false);
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toBeNull();
  });

  it('never admits clean or unknown state alone: the Tool must declare itself', () => {
    const lath = servingTool();
    announce({ dehydrate: false });
    recordToolDirty(ID, false);
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/never declared/);
  });

  it('refuses unsaved changes even when dehydrate is declared', () => {
    const lath = servingTool();
    recordToolDirty(ID, true);
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/unsaved/);
  });

  it('refuses a Tool that took over its caller, however safe it declared itself: the shell is the user\'s', () => {
    const lath = servingTool({ toolSharesCallerShell: true });
    recordToolDirty(ID, false);
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/shares the shell/);
  });

  it('refuses a Tool whose browser is popped out, which is in sight in its own window', () => {
    const lath = servingTool({ renderMode: 'agent-browser-popout' });
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/popped out/);
  });

  it('refuses a pending kill, whose restore must bring back the same process', () => {
    const lath = servingTool();
    addPendingKill(
      { kind: 'surface', id: ID, workspaceId: 'workspace:1' as never, title: 't', label: 'Tool' },
      { restore: () => {}, finalize: () => {} },
    );
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/pending kill/);
    _resetPendingKillsForTesting();
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toBeNull();
  });

  it('refuses a pending document navigation', () => {
    const lath = servingTool({ toolNavigating: 'request' });
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/navigation/);
  });

  it('refuses a preview slot, and a command other than the designated one', () => {
    const slot = servingTool({ toolPreview: true });
    expect(toolReapBlocker(ID, slot.getMeta(ID)?.params)).toMatch(/preview/);
    const lath = servingTool();
    startRun('ls');
    announce();
    expect(toolReapBlocker(ID, lath.getMeta(ID)?.params)).toMatch(/not running/);
  });
});

describe('stopTool', () => {
  it('interrupts, keeps the payload emitted on the way out, then kills the PTY', async () => {
    const lath = servingTool();
    // Emitted before the stop: not the run's word on how to restore it.
    dehydrate('{"v":1,"state":"early"}');
    const silenced = vi.spyOn(fake, 'alertSilenceRun');
    const stopped = stopTool(lath, ID);
    // Before the interrupt: the stop's own exit is no news, never a ring or a push.
    expect(silenced).toHaveBeenCalledWith(ID);
    expect(writes).toEqual(['\x03']);
    expect(isToolStopping(ID)).toBe(true);
    dehydrate(PAYLOAD);
    applyTerminalSemanticEvents(ID, [{ type: 'commandFinish', exitCode: 130 }]);
    await vi.advanceTimersByTimeAsync(200);
    expect(await stopped).toBe(true);
    expect(kills).toEqual([ID]);
    expect(takeToolReap(ID)).toEqual({ state: '{"expanded":["src"]}', alert: expect.anything() });
    expect(registry.get(ID)?.exited).toBe(true);
    // The run is over: its announcement no longer speaks for the Session.
    expect(getToolAnnounce(ID)).toBeNull();
  });

  it('keeps the designation through its own kill, which a Session exiting on its own ends', async () => {
    const lath = servingTool();
    const params = () => lath.getMeta(ID)?.params;
    const ended: boolean[] = [];
    const unsubscribe = subscribeToTerminalPaneState(() => { ended.push(toolRunEnded(ID, params())); });
    try {
      const stopped = stopTool(lath, ID);
      await finishStop();
      expect(await stopped).toBe(true);
      expect(ended.length).toBeGreaterThan(0);
      expect(ended.includes(true)).toBe(false);
    } finally {
      unsubscribe();
    }
    resetToolReaps();
    disposeSession(ID);
    const crashed = servingTool();
    // As the PTY's exit leaves it (`handleExit`).
    registry.get(ID)!.exited = true;
    applyTerminalSemanticEvents(ID, [{ type: 'commandFinish', exitCode: 1 }]);
    expect(toolRunEnded(ID, crashed.getMeta(ID)?.params)).toBe(true);
  });

  it('takes a dehydrate with no state as the run\'s word that it kept nothing, ending the wait for one', async () => {
    const lath = servingTool();
    const stopped = stopTool(lath, ID);
    dehydrate(PAYLOAD);
    // The last one counts: a later word that it kept nothing replaces the state.
    dehydrate('{"v":1}');
    expect(hasToolDehydrate(ID)).toBe(true);
    applyTerminalSemanticEvents(ID, [{ type: 'commandFinish', exitCode: 130 }]);
    await vi.advanceTimersByTimeAsync(200);
    expect(await stopped).toBe(true);
    expect(takeToolReap(ID)?.state).toBeNull();
    rehydrateTool(lath, ID);
    expect(lath.getMeta(ID)?.params?.toolRehydrate).toBeUndefined();
  });

  it('kills a Tool that ignores the interrupt after the grace, keeping no payload', async () => {
    const lath = servingTool();
    const stopped = stopTool(lath, ID);
    await vi.advanceTimersByTimeAsync(TOOL_STOP_GRACE_MS - 200);
    expect(kills).toEqual([]);
    await finishStop();
    expect(await stopped).toBe(true);
    expect(kills).toEqual([ID]);
    expect(takeToolReap(ID)?.state).toBeNull();
  });

  it('never reconstructs a payload from replay', async () => {
    const lath = servingTool();
    const stopped = stopTool(lath, ID);
    recordToolEvents(ID, [dehydrateEvent(PAYLOAD)]);
    await finishStop();
    await stopped;
    expect(takeToolReap(ID)?.state).toBeNull();
  });

  it('leaves a Tool closed mid-stop to its closure', async () => {
    const lath = servingTool();
    const stopped = stopTool(lath, ID);
    disposeSession(ID);
    await finishStop();
    expect(await stopped).toBe(false);
    expect(isToolReaped(ID)).toBe(false);
  });

  it('never kills a replacement Session that reused the id mid-stop', async () => {
    const lath = servingTool();
    const stopped = stopTool(lath, ID);
    disposeSession(ID);
    getOrCreateTerminal(ID);
    startRun();
    kills.length = 0;
    await finishStop();
    expect(await stopped).toBe(false);
    expect(kills).toEqual([]);
    expect(registry.get(ID)?.exited).not.toBe(true);
    expect(isToolReaped(ID)).toBe(false);
  });

  it('stops nothing that is not eligible', async () => {
    const lath = servingTool();
    announce({ dehydrate: false });
    expect(await stopTool(lath, ID)).toBe(false);
    expect(writes).toEqual([]);
  });
});

describe('rehydrateTool', () => {
  async function reaped(params: Record<string, unknown> = {}, payload: string | null = PAYLOAD) {
    const lath = servingTool(params);
    const stopped = stopTool(lath, ID);
    if (payload) dehydrate(payload);
    applyTerminalSemanticEvents(ID, [{ type: 'commandFinish', exitCode: 130 }]);
    await finishStop();
    await stopped;
    writes = [];
    return lath;
  }

  /** The fresh shell's first integrated prompt, which the command waits for. */
  async function prompt(): Promise<void> {
    applyTerminalSemanticEvents(ID, [{ type: 'promptStart' }]);
    await vi.advanceTimersByTimeAsync(200);
  }

  it('spawns a fresh shell in the run directory, holds the payload for its first page load, and types the command at its prompt', async () => {
    const lath = await reaped();
    expect(rehydrateTool(lath, ID)).toEqual({ command: COMMAND, cwd: '/repo' });
    expect(spawns.at(-1)).toMatchObject({ cwd: '/repo' });
    expect(lath.getMeta(ID)?.params?.toolRehydrate).toEqual({ state: '{"expanded":["src"]}' });
    expect(registry.get(ID)?.exited).toBe(false);
    await prompt();
    expect(writes).toEqual([`${COMMAND}\r`]);
    // One rehydrate per reap: the payload goes to one run alone.
    expect(isToolReaped(ID)).toBe(false);
    expect(rehydrateTool(lath, ID)).toBeNull();
  });

  it('starts in the directory the host launched it in, never one its terminal reported', async () => {
    const lath = servingTool();
    // Output can report any directory, before or during the run.
    applyTerminalSemanticEvents(ID, [
      { type: 'cwd', cwd: { path: '/elsewhere', source: 'osc7' } as never },
      { type: 'commandLine', commandLine: COMMAND },
      { type: 'commandStart', source: 'osc633_boundaries' },
    ]);
    const stopped = stopTool(lath, ID);
    applyTerminalSemanticEvents(ID, [{ type: 'commandFinish', exitCode: 130 }]);
    await finishStop();
    await stopped;
    expect(rehydrateTool(lath, ID)).toEqual({ command: COMMAND, cwd: '/repo' });
    expect(spawns.at(-1)).toMatchObject({ cwd: '/repo' });
  });

  it('keeps a Tool reaped when it has no terminal to start in', async () => {
    const lath = await reaped();
    registry.delete(ID);
    expect(rehydrateTool(lath, ID)).toBeNull();
    expect(isToolReaped(ID)).toBe(true);
  });

  it('starts from bare args when no payload was captured', async () => {
    const lath = await reaped({}, null);
    rehydrateTool(lath, ID);
    expect(lath.getMeta(ID)?.params?.toolRehydrate).toBeUndefined();
  });

  it('re-quotes an argument-list command for the shell it gets', async () => {
    const lath = await reaped({ toolArgv: ['viewer', 'a b.md'] });
    // A Tool saved with another shell's quoting.
    lath.store.updateParams(ID, { command: 'viewer "a b.md"' });
    rehydrateTool(lath, ID);
    expect(lath.getMeta(ID)?.params?.command).toBe("viewer 'a b.md'");
  });
});

it('keeps the Session state a reap does not end: the rename and the cwd', async () => {
  const lath = servingTool();
  applyTerminalSemanticEvents(ID, [{ type: 'title', title: { title: 'Docs', source: 'user', updatedAt: 1 } }]);
  markToolReaped(ID, { state: null, alert: null });
  rehydrateTool(lath, ID);
  expect(getTerminalPaneState(ID).titleCandidates.user?.title).toBe('Docs');
  expect(getTerminalPaneState(ID).cwd?.path).toBe('/repo');
});
