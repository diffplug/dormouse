import { afterEach, describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { ReplayBuffer } from '../../../standalone/sidecar/replay-buffer.js';
import { attachKeyboardProtocolArbiter } from '../lib/keyboard-protocol-arbiter';
import { readTerminalModes } from '../lib/terminal-modes';
import { TerminalProtocolParser } from '../lib/terminal-protocol';
import { sliceSince } from './replay-buffer';

function buffer(cap: number) {
  const output = new ReplayBuffer(cap);
  return {
    write(data: string) { output.append(data); },
    get received() { return output.received; },
    since(mark: number) { return sliceSince(output.chunks, output.chars, output.received, mark); },
  };
}

describe('sliceSince', () => {
  it('answers everything after the mark', () => {
    const buf = buffer(200_000);
    const mark = buf.received;
    buf.write('hello');
    expect(buf.since(mark)).toBe('hello');
  });

  it('joins only the chunks that span the mark', () => {
    const buf = buffer(200_000);
    buf.write('before ');
    const mark = buf.received;
    buf.write('one ');
    buf.write('two');
    expect(buf.since(mark)).toBe('one two');
  });

  it('slices into the chunk the mark falls inside', () => {
    const buf = buffer(200_000);
    buf.write('abcdef');
    expect(buf.since(2)).toBe('cdef');
  });

  it('clamps a mark evicted off the front to what is still held', () => {
    const buf = buffer(200_000);
    const before = buf.received;
    for (let i = 0; i < 30; i++) buf.write('x'.repeat(10_000));
    expect(buf.received).toBe(before + 300_000);

    // Less than the pane printed, never stale bytes offered as fresh.
    const since = buf.since(before);
    expect(since.length).toBeLessThanOrEqual(200_000);
    expect(since.length).toBeGreaterThan(0);
    expect(since).toBe('x'.repeat(since.length));
  });

  it('answers empty for a mark at or past the head', () => {
    const buf = buffer(200_000);
    buf.write('hello');
    expect(buf.since(buf.received)).toBe('');
    expect(buf.since(buf.received + 10)).toBe('');
  });

  it('answers empty for an empty buffer', () => {
    expect(sliceSince([], 0, 0, 0)).toBe('');
  });
});

const live: Terminal[] = [];
afterEach(() => { for (const terminal of live.splice(0)) terminal.dispose(); });
const write = (t: Terminal, data: string) => new Promise<void>(resolve => t.write(data, resolve));

async function render(raw: string, windows = false) {
  const terminal = new Terminal({
    allowProposedApi: true,
    vtExtensions: { kittyKeyboard: true, win32InputMode: windows, colorSchemeQuery: true },
  });
  live.push(terminal);
  if (windows) attachKeyboardProtocolArbiter(terminal);
  await write(terminal, new TerminalProtocolParser().process(raw).visibleData);
  return terminal;
}

function enter(terminal: Terminal, shiftKey: boolean) {
  // Exercise the same encoder as a physical key press, down to the bytes sent to the PTY.
  const { _keyboardService } = (terminal as unknown as {
    _core: { _keyboardService: { evaluateKeyDown(event: KeyboardEvent): { key: string } } };
  })._core;
  return _keyboardService.evaluateKeyDown({ type: 'keydown', key: 'Enter', code: 'Enter', keyCode: 13, shiftKey } as KeyboardEvent).key;
}

describe('live PTY replay into a fresh xterm', () => {
  it('keeps Codex Shift+Enter distinct after its startup has scrolled out and drops it on exit', async () => {
    const output = new ReplayBuffer(200_000);
    output.append('\x1b[?2004h\x1b[>5u\x1b[?1004h');
    output.append('x'.repeat(200_000));
    const terminal = await render(output.replay(true));
    expect(enter(terminal, true)).toBe('\x1b[13;2u');
    expect(enter(terminal, false)).toBe('\r');
    expect(terminal.modes.bracketedPasteMode).toBe(true);
    expect(terminal.modes.sendFocusMode).toBe(true);
    await write(terminal, '\x1b[<u');
    expect(enter(terminal, true)).toBe('\r');
  });

  it('plays each mode once across every cutoff, including a control split between reads', async () => {
    const input = '\x1b[>1u\x1b[?1049h\x9b>3u\x1b[=4;2u\x1b[?1002;1006;1004;2004htext';
    const modes = readTerminalModes(await render(input));
    for (let cut = 0; cut < input.length; cut++) {
      const buffer = new ReplayBuffer(input.length - cut);
      for (const char of input) buffer.append(char);
      const restored = await render(buffer.replay(true));
      expect(readTerminalModes(restored), 'cut at ' + cut).toEqual(modes);
      await write(restored, '\x1b[<u\x1b[?1049l');
      expect(readTerminalModes(restored).kittyKeyboard.main).toEqual([1]);
    }
  });

  it.each([
    '\x1b[>5u\x1b[>3u\x1b[<2u',
    '\x1b[>5u\x1b[=4;3u\x1b[?1;2031h\x1b=',
    '\x1b[>5u\x1b[?1004;2004h\x1b[?2004;1004l\x1b[<u',
    '\x1b[?1049h\x1b[>5u\x1b[?1003h\x1b[!p',
    '\x1b[?1049h\x1b[>5u\x1b[?1003h\x1bc',
    '\x1b[>5u\x1b[?1049l',
    '\x1b[>5u\x1b[?1049l\x1b[?1049h\x1b[<u',
    '\x1b[=5u\x1b[?1000;1006h\x1b[?1002;1016l',
    '\x1b[>1u'.repeat(18) + '\x1b[>3u',
  ])('matches the uninterrupted terminal after evicting %j', async input => {
    const output = new ReplayBuffer(4);
    output.append(input + 'text');
    const restored = await render(output.replay(true));
    const original = await render(input + 'text');
    expect(readTerminalModes(restored)).toEqual(readTerminalModes(original));
    // xterm swaps saved flags even if an app selects the same screen twice.
    for (const switchScreen of ['\x1b[?1049h', '\x1b[?1049l']) {
      await Promise.all([write(original, switchScreen), write(restored, switchScreen)]);
      expect(readTerminalModes(restored)).toEqual(readTerminalModes(original));
    }
  });

  it('restores Windows input beneath kitty until the last nested pop', async () => {
    const output = new ReplayBuffer(5);
    output.append('\x1b[?9001h\x1b[>1u\x1b[>5u\x1b[<u.');
    const terminal = await render(output.replay(true), true);
    expect(terminal.options.vtExtensions?.win32InputMode).toBe(false);
    await write(terminal, '\x1b[<u');
    expect(terminal.options.vtExtensions?.win32InputMode).toBe(true);
    expect(terminal.modes.win32InputMode).toBe(true);
  });

  it('never reissues an evicted query or string and bounds pending parameters and stacks', () => {
    const output = new ReplayBuffer(4);
    output.append('\x1b[?u\x1b]2;[>5u\x07\x1b[>' + '1'.repeat(8192) + 'text');
    expect(output.replay(true)).toBe('text');
    output.append('\x1b[>5u'.repeat(1000) + 'text');
    expect(output.replay(true)).toBe('\x1b[>5u'.repeat(16) + 'text');
  });
});
