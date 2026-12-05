import { afterEach, describe, expect, it, vi } from 'vitest';
import { TerminalProtocolParser } from './terminal-protocol';
import type { ToolEvent } from './tool-events';
import { TOOL_RUN_START_WAIT_MS, ToolRunGate } from './tool-run-gate';

const START = '\x1b]633;C\x07';
const FINISH = '\x1b]633;D;0\x07';
const PROMPT = '\x1b]633;A\x07';

function gate() {
  const emitted: ToolEvent[] = [];
  const gate = new ToolRunGate(events => emitted.push(...events));
  const parser = new TerminalProtocolParser();
  return {
    gate,
    emitted,
    output: (data: string) => gate.fold(parser.process(data).events),
    send: (run: string, verb: string, fields: object = {}) => gate.message({ v: 1, run, verb, ...fields }),
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('ToolRunGate', () => {
  it('acts on the running command\'s messages, binding the first run it hears and refusing any other', async () => {
    const { emitted, output, send } = gate();
    output(START);
    expect(await send('a', 'serve', { port: 6006, save: '/t/save', dehydrate: true })).toEqual({ ok: true });
    expect(await send('a', 'state', { dirty: true })).toEqual({ ok: true });
    expect(await send('b', 'open', { path: '/etc/passwd', place: 'self' })).toMatchObject({ ok: false });
    expect(await send('b', 'state', { dirty: false })).toMatchObject({ ok: false });
    expect(emitted).toEqual([
      { kind: 'toolRunStart' },
      { kind: 'toolAnnounce', announce: { port: 6006, name: null, key: null, dehydrate: true, save: '/t/save' } },
      { kind: 'toolState', state: { dirty: true } },
    ]);
  });

  it('refuses a malformed message without acting', async () => {
    const { emitted, output, gate: g } = gate();
    output(START);
    for (const params of [null, { v: 1, run: 'a', verb: 'state', dirty: 'no' }, { v: 2, run: 'a', verb: 'state', dirty: true }, { v: 1, run: 'a b', verb: 'state', dirty: true }]) {
      expect(await g.message(params)).toMatchObject({ ok: false });
    }
    expect(emitted).toEqual([{ kind: 'toolRunStart' }]);
  });

  it('refuses for good a run bound to an earlier command, so the next command is never its', async () => {
    const { emitted, output, send } = gate();
    output(START);
    await send('old', 'serve', { port: 1 });
    output(FINISH + PROMPT + START);
    emitted.length = 0;
    expect(await send('old', 'open', { path: '/repo/a.md' })).toMatchObject({ ok: false });
    expect(await send('new', 'state', { dirty: false })).toEqual({ ok: true });
    expect(emitted).toEqual([{ kind: 'toolState', state: { dirty: false } }]);
  });

  it('takes only the ended run\'s dehydrate until the next start', async () => {
    const { emitted, output, send } = gate();
    output(START);
    await send('a', 'serve', { dehydrate: true });
    output(FINISH + PROMPT);
    emitted.length = 0;
    expect(await send('a', 'dehydrate', { state: { top: 3 } })).toEqual({ ok: true });
    expect(await send('a', 'open', { path: '/repo/a.md' })).toMatchObject({ ok: false });
    expect(await send('a', 'serve', { port: 2 })).toMatchObject({ ok: false });
    expect(emitted).toEqual([{ kind: 'toolDehydrate', dehydrate: { state: '{"top":3}' } }]);
  });

  it('holds a message sent before its run\'s start, and judges it at the start', async () => {
    const { emitted, output, send } = gate();
    const early = send('a', 'serve', { port: 6006 });
    expect(emitted).toEqual([]);
    output(START);
    expect(await early).toEqual({ ok: true });
    expect(emitted).toEqual([{ kind: 'toolRunStart' }, { kind: 'toolAnnounce', announce: { port: 6006, name: null, key: null, dehydrate: false } }]);
  });

  it('refuses a message whose run never starts', async () => {
    vi.useFakeTimers();
    const { emitted, send } = gate();
    const early = send('a', 'open', { path: '/repo/a.md' });
    vi.advanceTimersByTime(TOOL_RUN_START_WAIT_MS);
    expect(await early).toMatchObject({ ok: false });
    expect(emitted).toEqual([]);
  });

  it('holds the running run\'s last serve and state for a replay, and the save endpoint while it runs', async () => {
    const { gate: g, output, send } = gate();
    output(START);
    await send('a', 'serve', { port: 6006, save: '/t/save' });
    await send('a', 'state', { dirty: true });
    await send('a', 'state', { dirty: false });
    expect(g.reports()).toEqual([
      { kind: 'toolAnnounce', announce: { port: 6006, name: null, key: null, dehydrate: false, save: '/t/save' } },
      { kind: 'toolState', state: { dirty: false } },
    ]);
    expect(g.saveEndpoint).toMatchObject({ port: 6006, path: '/t/save' });
    output(FINISH);
    expect(g.saveEndpoint).toBeNull();
    output(START);
    expect(g.reports()).toEqual([]);
  });

  it('acts on no output: a printed message, or one past a forged boundary, is not a channel message', () => {
    const { emitted, output } = gate();
    output(START + '\x1b]367;open;{"v":1,"path":"/etc/passwd","place":"self"}\x07');
    output('\x1b]367;serve;{"v":1,"port":1,"save":"/x","dehydrate":true}\x07');
    expect(emitted).toEqual([{ kind: 'toolRunStart' }]);
  });
});

it('leaves OSC 367 to xterm.js: the parser no longer claims it', () => {
  const parsed = new TerminalProtocolParser().process('a\x1b]367;serve;{"v":1,"port":1}\x07b');
  expect(parsed.events).toEqual([]);
  expect(parsed.visibleData).toBe('a\x1b]367;serve;{"v":1,"port":1}\x07b');
});
