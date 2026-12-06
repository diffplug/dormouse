import { getToolDirty, resetToolDirty } from '../tool-dirty-store';
import { stateSequence } from '@dor-tools/api/osc';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakePtyAdapter, type FakeScenario } from './fake-adapter';
import { ITERM2_DEVICE_ATTRIBUTES_RESPONSE } from '../terminal-protocol';
import { applyTerminalSemanticEvents, getTerminalPaneState, removeTerminalPaneState } from '../terminal-state-store';

describe('FakePtyAdapter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    removeTerminalPaneState('pane-a');
    resetToolDirty();
    vi.useRealTimers();
  });

  function createAdapter() {
    const adapter = new FakePtyAdapter();
    const dataEvents: { id: string; data: string }[] = [];
    const exitEvents: { id: string; exitCode: number }[] = [];
    adapter.onPtyData((detail) => dataEvents.push(detail));
    adapter.onPtyExit((detail) => exitEvents.push(detail));
    return { adapter, dataEvents, exitEvents };
  }

  it('delivers ordered automation events only to a live fake PTY', async () => {
    const { adapter } = createAdapter();
    const input = vi.fn();
    adapter.spawnPty('pane-a');
    adapter.setInputHandler('pane-a', input);
    await adapter.sendPtyInput('pane-a', [{ kind: 'text', data: 'hello' }, { kind: 'key', data: '\r' }]);
    expect(input.mock.calls).toEqual([['hello'], ['\r']]);
    adapter.killPty('pane-a');
    await expect(adapter.sendPtyInput('pane-a', [{ kind: 'text', data: 'late' }])).rejects.toThrow(/not running/);
    expect(input).toHaveBeenCalledTimes(2);
  });

  // --- Core ---

  it('takes OSC 367 out of the output, hearing it only under the run\'s live key, without inferring clean on exit', async () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.spawnPty('dirty-fake');
    const launch = (await adapter.mintToolLaunch('dirty-fake'))!;
    adapter.writePty('dirty-fake', '\x1b]633;C\x07');
    const key = adapter.redeemToolLaunch('dirty-fake', launch)!;
    // A message cut short leaves no key in the output.
    adapter.writePty('dirty-fake', `cut;${key}\x07`);
    expect(dataEvents.map((event) => event.data).join('')).not.toContain(key);
    adapter.writePty('dirty-fake', stateSequence({ dirty: true }, 'A'.repeat(22)));
    expect(getToolDirty('dirty-fake')).toBeNull();
    adapter.writePty('dirty-fake', stateSequence({ dirty: false }, key));
    expect(getToolDirty('dirty-fake')).toBe(false);
    adapter.writePty('dirty-fake', `${stateSequence({ dirty: true }, key)}\x1b]633;D;0\x07`);
    expect(getToolDirty('dirty-fake')).toBe(true);
    // Retired with its run.
    adapter.writePty('dirty-fake', stateSequence({ dirty: false }, key));
    expect(getToolDirty('dirty-fake')).toBe(true);
  });

  it('init resolves without error', async () => {
    const { adapter } = createAdapter();
    await expect(adapter.init()).resolves.toBeUndefined();
  });

  it('spawnPty registers terminal', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.spawnPty('t1');
    adapter.writePty('t1', 'hello');
    expect(dataEvents).toEqual([{ id: 't1', data: 'hello' }]);
  });

  it('writePty echoes data back via onPtyData', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.spawnPty('t1');
    adapter.writePty('t1', 'a');
    adapter.writePty('t1', 'b');
    expect(dataEvents).toEqual([
      { id: 't1', data: 'a' },
      { id: 't1', data: 'b' },
    ]);
  });

  it('writePty to non-spawned terminal does nothing', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.writePty('nope', 'hello');
    expect(dataEvents).toEqual([]);
  });

  it('parses OSC notification output into alert state without forwarding the OSC sequence', () => {
    const { adapter, dataEvents } = createAdapter();
    const alertEvents: unknown[] = [];
    adapter.onAlertState((detail) => alertEvents.push(detail));
    adapter.spawnPty('t1');

    adapter.sendOutput('t1', '\x1b]9;Build finished\x07');

    expect(dataEvents).toEqual([]);
    expect(alertEvents.at(-1)).toMatchObject({
      id: 't1',
      status: 'ALERT_RINGING',
      todo: false,
      notification: { source: 'OSC 9', title: null, body: 'Build finished' },
    });
  });

  it('counts only output that paints as the program working', () => {
    const { adapter } = createAdapter();
    const alertEvents: { phase: string | null }[] = [];
    adapter.onAlertState((detail) => alertEvents.push(detail));
    adapter.spawnPty('t1');
    adapter.sendOutput('t1', '\x1b]633;E;claude\x07\x1b]633;C\x07');
    for (let elapsed = 0; elapsed < 1_200; elapsed += 100) {
      vi.advanceTimersByTime(100);
      adapter.sendOutput('t1', 'working');
    }
    expect(alertEvents.at(-1)).toMatchObject({ phase: 'working' });
    // Polling the cursor is not the program working.
    for (let elapsed = 0; elapsed < 10_000; elapsed += 200) {
      vi.advanceTimersByTime(200);
      adapter.sendOutput('t1', '\x1b[?6n');
    }
    expect(alertEvents.at(-1)).toMatchObject({ phase: null });
  });

  it('renders chrome output without counting it as the program working', () => {
    const { adapter, dataEvents } = createAdapter();
    const alertEvents: { status: string }[] = [];
    adapter.onAlertState((detail) => alertEvents.push(detail));
    adapter.spawnPty('t1');
    adapter.writePty('t1', 'make\r');
    adapter.sendOutput('t1', 'working');
    vi.advanceTimersByTime(1_600);
    adapter.sendOutput('t1', 'still working');
    adapter.sendOutput('t1', 'more');
    adapter.sendOutput('t1', '\x1b]9;Build finished\x07');
    for (let elapsed = 0; elapsed < 10_000; elapsed += 200) {
      vi.advanceTimersByTime(200);
      adapter.sendOutput('t1', 'menu frame', { skipActivity: true });
    }
    expect(dataEvents.at(-1)).toMatchObject({ id: 't1', data: 'menu frame' });
    expect(alertEvents.at(-1)).toMatchObject({ status: 'ALERT_RINGING' });
  });

  it('judges a report after the command boundary written before it', async () => {
    const { adapter } = createAdapter();
    adapter.spawnPty('t1');
    adapter.sendOutput('t1', '\x1b]633;E;./build.sh\x07\x1b]633;C\x07');
    const handle = adapter.alertAwait('t1', { until: 'rest', timeoutMs: 600_000 });

    // A precmd hook reports after the shell's finish, in the same read.
    adapter.sendOutput('t1', '\x1b]633;D;0\x07\x1b]777;notify;Command completed;./build.sh\x1b\\');

    await expect(handle.promise).resolves.toMatchObject({ kind: 'resolved', cause: 'exit' });
  });

  it('parses terminal bell output into alert state without forwarding the bell byte', () => {
    const { adapter, dataEvents } = createAdapter();
    const alertEvents: unknown[] = [];
    adapter.onAlertState((detail) => alertEvents.push(detail));
    adapter.spawnPty('t1');

    adapter.sendOutput('t1', '\x07');

    expect(dataEvents).toEqual([]);
    expect(alertEvents.at(-1)).toMatchObject({
      id: 't1',
      status: 'ALERT_RINGING',
      todo: false,
      notification: { source: 'BEL', title: 'Terminal bell', body: null },
    });
  });

  it('responds to iTerm2 device attribute queries through the PTY input path', () => {
    const { adapter, dataEvents } = createAdapter();
    const received: string[] = [];
    adapter.spawnPty('t1');
    adapter.setInputHandler('t1', (data) => received.push(data));

    adapter.sendOutput('t1', '\x1b[>q');

    expect(dataEvents).toEqual([]);
    expect(received).toEqual([ITERM2_DEVICE_ATTRIBUTES_RESPONSE]);
  });

  it('killPty fires onPtyExit with code 0', () => {
    const { adapter, exitEvents } = createAdapter();
    adapter.spawnPty('t1');
    adapter.killPty('t1');
    expect(exitEvents).toEqual([{ id: 't1', exitCode: 0 }]);
  });

  it('killPty on non-spawned terminal reports no exit', () => {
    const { adapter, exitEvents } = createAdapter();
    adapter.killPty('nope');
    expect(exitEvents).toEqual([]);
  });

  it('retains semantic state when its PTY exits', () => {
    const { adapter } = createAdapter();
    applyTerminalSemanticEvents('pane-a', [
      { type: 'cwd', cwd: {
        path: '/Users/me/project',
        pathKind: 'posix',
        isRemote: false,
        source: 'manual',
        updatedAt: 1,
      } },
    ]);
    adapter.spawnPty('pane-a');

    adapter.killPty('pane-a');

    expect(getTerminalPaneState('pane-a').cwd).toMatchObject({
      path: '/Users/me/project',
      source: 'manual',
    });
  });

  it('echo stops after kill', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.spawnPty('t1');
    adapter.killPty('t1');
    adapter.writePty('t1', 'hello');
    expect(dataEvents).toEqual([]);
  });

  it('handler removal prevents firing', () => {
    const adapter = new FakePtyAdapter();
    const events1: string[] = [];
    const events2: string[] = [];
    const h1 = (d: { id: string; data: string }) => events1.push(d.data);
    const h2 = (d: { id: string; data: string }) => events2.push(d.data);
    adapter.onPtyData(h1);
    adapter.onPtyData(h2);
    adapter.spawnPty('t1');
    adapter.writePty('t1', 'x');
    expect(events1).toEqual(['x']);
    expect(events2).toEqual(['x']);

    adapter.offPtyData(h1);
    adapter.writePty('t1', 'y');
    expect(events1).toEqual(['x']);
    expect(events2).toEqual(['x', 'y']);
  });

  it('tracks default PTY size on spawn', () => {
    const { adapter } = createAdapter();
    adapter.spawnPty('t1');
    expect(adapter.getPtySize('t1')).toEqual({ cols: 80, rows: 30 });
  });

  it('tracks requested PTY size on spawn', () => {
    const { adapter } = createAdapter();
    adapter.spawnPty('t1', { cols: 132, rows: 43 });
    expect(adapter.getPtySize('t1')).toEqual({ cols: 132, rows: 43 });
  });

  it('tracks resizePty and notifies resize subscribers', () => {
    const { adapter } = createAdapter();
    const resizes: { id: string; cols: number; rows: number }[] = [];
    adapter.spawnPty('t1');
    adapter.onPtyResize((detail) => resizes.push(detail));

    adapter.resizePty('t1', 120, 40);
    adapter.resizePty('t1', 120, 40);
    adapter.resizePty('t1', 121, 40);

    expect(adapter.getPtySize('t1')).toEqual({ cols: 121, rows: 40 });
    expect(resizes).toEqual([
      { id: 't1', cols: 120, rows: 40 },
      { id: 't1', cols: 121, rows: 40 },
    ]);
  });

  it('unsubscribes resize subscribers', () => {
    const { adapter } = createAdapter();
    const resizes: { id: string; cols: number; rows: number }[] = [];
    adapter.spawnPty('t1');
    const unsubscribe = adapter.onPtyResize((detail) => resizes.push(detail));

    adapter.resizePty('t1', 120, 40);
    unsubscribe();
    adapter.resizePty('t1', 121, 41);

    expect(resizes).toEqual([{ id: 't1', cols: 120, rows: 40 }]);
  });

  it('ignores resizePty for non-spawned terminals', () => {
    const { adapter } = createAdapter();
    const resizes: { id: string; cols: number; rows: number }[] = [];
    adapter.onPtyResize((detail) => resizes.push(detail));

    adapter.resizePty('nope', 120, 40);

    expect(adapter.getPtySize('nope')).toEqual({ cols: 80, rows: 30 });
    expect(resizes).toEqual([]);
  });

  it('clears tracked size on kill', () => {
    const { adapter } = createAdapter();
    adapter.spawnPty('t1', { cols: 132, rows: 43 });
    adapter.killPty('t1');
    expect(adapter.getPtySize('t1')).toEqual({ cols: 80, rows: 30 });
  });

  it('clears input handlers on kill', () => {
    const { adapter, dataEvents } = createAdapter();
    const handled: string[] = [];
    adapter.spawnPty('t1');
    adapter.setInputHandler('t1', (data) => handled.push(data));

    adapter.writePty('t1', 'before');
    adapter.killPty('t1');
    adapter.spawnPty('t1');
    adapter.writePty('t1', 'after');

    expect(handled).toEqual(['before']);
    expect(dataEvents).toEqual([{ id: 't1', data: 'after' }]);
  });

  it('clears configured open ports on kill', async () => {
    const { adapter } = createAdapter();
    const ports = [
      {
        protocol: 'tcp' as const,
        family: 'IPv4' as const,
        address: '127.0.0.1',
        port: 5173,
        pid: 1234,
        processName: 'vite',
      },
    ];
    adapter.spawnPty('t1');
    adapter.setOpenPorts('t1', ports);

    await expect(adapter.getOpenPorts('t1')).resolves.toEqual(ports);

    adapter.killPty('t1');
    await expect(adapter.getOpenPorts('t1')).resolves.toEqual([]);

    adapter.spawnPty('t1');
    await expect(adapter.getOpenPorts('t1')).resolves.toEqual([]);
  });

  it('clears input handlers on reset', () => {
    const { adapter, dataEvents } = createAdapter();
    const handled: string[] = [];
    adapter.spawnPty('t1');
    adapter.setInputHandler('t1', (data) => handled.push(data));

    adapter.reset();
    adapter.onPtyData((detail) => dataEvents.push(detail));
    adapter.spawnPty('t1');
    adapter.writePty('t1', 'after-reset');

    expect(handled).toEqual([]);
    expect(dataEvents).toEqual([{ id: 't1', data: 'after-reset' }]);
  });

  // --- Scenario Playback ---

  const twoChunkScenario: FakeScenario = {
    name: 'two-chunks',
    chunks: [
      { delay: 100, data: 'first' },
      { delay: 200, data: 'second' },
    ],
  };

  const exitScenario: FakeScenario = {
    name: 'with-exit',
    chunks: [
      { delay: 50, data: 'done' },
    ],
    exitCode: 1,
  };

  it('default scenario plays on spawn', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.spawnPty('t1');

    vi.advanceTimersByTime(100);
    expect(dataEvents).toEqual([{ id: 't1', data: 'first' }]);

    vi.advanceTimersByTime(200);
    expect(dataEvents).toEqual([
      { id: 't1', data: 'first' },
      { id: 't1', data: 'second' },
    ]);
  });

  it('per-ID scenario overrides default', () => {
    const { adapter, dataEvents } = createAdapter();
    const override: FakeScenario = {
      name: 'override',
      chunks: [{ delay: 10, data: 'custom' }],
    };
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.setScenario('t1', override);
    adapter.spawnPty('t1');

    vi.advanceTimersByTime(10);
    expect(dataEvents).toEqual([{ id: 't1', data: 'custom' }]);
  });

  it('scenario with exitCode fires onPtyExit after last chunk', () => {
    const { adapter, dataEvents, exitEvents } = createAdapter();
    adapter.setDefaultScenario(exitScenario);
    adapter.spawnPty('t1');

    vi.advanceTimersByTime(50);
    expect(dataEvents).toEqual([{ id: 't1', data: 'done' }]);
    expect(exitEvents).toEqual([]);

    vi.advanceTimersByTime(100);
    expect(exitEvents).toEqual([{ id: 't1', exitCode: 1 }]);
  });

  it('a kill after the scenario exited reports nothing more', () => {
    const { adapter, exitEvents } = createAdapter();
    adapter.setDefaultScenario(exitScenario);
    adapter.spawnPty('t1');
    vi.advanceTimersByTime(150);

    adapter.killPty('t1');

    expect(exitEvents).toEqual([{ id: 't1', exitCode: 1 }]);
  });

  it('a spawn over a live id drops the displaced scenario\'s output and exit', () => {
    const { adapter, dataEvents, exitEvents } = createAdapter();
    adapter.setDefaultScenario(exitScenario);
    adapter.spawnPty('t1');
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.spawnPty('t1');

    vi.advanceTimersByTime(10000);

    expect(dataEvents.map((event) => event.data)).toEqual(['first', 'second']);
    expect(exitEvents).toEqual([]);
  });

  it('scenario without exitCode does not fire onPtyExit', () => {
    const { adapter, exitEvents } = createAdapter();
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.spawnPty('t1');

    vi.advanceTimersByTime(10000);
    expect(exitEvents).toEqual([]);
  });

  it('killPty cancels in-progress scenario', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.spawnPty('t1');

    vi.advanceTimersByTime(100);
    expect(dataEvents).toEqual([{ id: 't1', data: 'first' }]);

    adapter.killPty('t1');
    vi.advanceTimersByTime(10000);
    // 'second' should never fire
    expect(dataEvents).toEqual([{ id: 't1', data: 'first' }]);
  });

  it('multiple terminals play different scenarios concurrently', () => {
    const { adapter, dataEvents } = createAdapter();
    const fast: FakeScenario = {
      name: 'fast',
      chunks: [{ delay: 50, data: 'fast' }],
    };
    const slow: FakeScenario = {
      name: 'slow',
      chunks: [{ delay: 200, data: 'slow' }],
    };
    adapter.setScenario('t1', fast);
    adapter.setScenario('t2', slow);
    adapter.spawnPty('t1');
    adapter.spawnPty('t2');

    vi.advanceTimersByTime(50);
    expect(dataEvents).toEqual([{ id: 't1', data: 'fast' }]);

    vi.advanceTimersByTime(150);
    expect(dataEvents).toEqual([
      { id: 't1', data: 'fast' },
      { id: 't2', data: 'slow' },
    ]);
  });

  it('echo is disabled during scenario playback', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.spawnPty('t1');

    adapter.writePty('t1', 'should-be-ignored');
    expect(dataEvents).toEqual([]);
  });

  it('echo resumes after scenario finishes (no exitCode)', () => {
    const { adapter, dataEvents } = createAdapter();
    adapter.setDefaultScenario(twoChunkScenario);
    adapter.spawnPty('t1');

    // Advance past all chunks + cleanup timer
    vi.advanceTimersByTime(400);
    dataEvents.length = 0;

    adapter.writePty('t1', 'echo-works');
    expect(dataEvents).toEqual([{ id: 't1', data: 'echo-works' }]);
  });

  // --- Bulk cleanup ---

  it('killing all spawned terminals fires exit for each', () => {
    const { adapter, exitEvents } = createAdapter();
    adapter.spawnPty('t1');
    adapter.spawnPty('t2');
    adapter.spawnPty('t3');

    adapter.killPty('t1');
    adapter.killPty('t2');
    adapter.killPty('t3');

    expect(exitEvents).toEqual([
      { id: 't1', exitCode: 0 },
      { id: 't2', exitCode: 0 },
      { id: 't3', exitCode: 0 },
    ]);
  });

  it('re-killing a terminal reports its exit once', () => {
    const { adapter, exitEvents } = createAdapter();
    adapter.spawnPty('t1');
    adapter.killPty('t1');
    adapter.killPty('t1');

    expect(exitEvents).toEqual([{ id: 't1', exitCode: 0 }]);
  });
});
