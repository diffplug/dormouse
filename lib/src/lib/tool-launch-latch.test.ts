import { describe, expect, it } from 'vitest';
import { openSequence, serveSequence } from 'dor-tools-lib/osc';
import { TerminalProtocolParser } from './terminal-protocol';
import { ToolLaunchLatch } from './tool-launch-latch';

const osc = (body: string) => `\x1b]${body}\x07`;
const open = (path: string) => openSequence({ path });
const start = (line: string) => osc(`633;E;${line}`) + osc('633;C');
const finish = osc('633;D;0') + osc('633;A') + osc('633;B');

/** A PTY whose output the owner parses, chunk by chunk: the paths of the
 *  `open` requests the latch admits. */
function pty() {
  const parser = new TerminalProtocolParser();
  const latch = new ToolLaunchLatch();
  return {
    latch,
    admitted(...chunks: string[]): string[] {
      return chunks.flatMap(chunk => latch.admit(parser.process(chunk).events)
        .flatMap(event => event.kind === 'toolOpen' ? [event.open.path] : []));
    },
  };
}

describe('ToolLaunchLatch', () => {
  it('admits the launched run\'s opens, including one in the chunk that reports its start', () => {
    const { latch, admitted } = pty();
    latch.arm('view /a\r');
    expect(admitted(start('view /a') + open('/a'), open('/b'))).toEqual(['/a', '/b']);
  });

  it('keeps a launch armed across the prompt the typed line waits on, admitting nothing before its start', () => {
    const { latch, admitted } = pty();
    latch.arm('view /a');
    expect(admitted(osc('633;A') + open('/x') + osc('633;B'), start('view /a'), open('/a'))).toEqual(['/a']);
  });

  it('counts only a command line the shell reports after the launch', () => {
    const { latch, admitted } = pty();
    expect(admitted(osc('633;E;view /a'))).toEqual([]);
    latch.arm('view /a');
    expect(admitted(osc('633;C') + open('/a'), open('/b'))).toEqual([]);
  });

  it('admits nothing from a start the host never launched, whatever command line it reports', () => {
    const { admitted } = pty();
    expect(admitted(finish + start('view /a'), open('/a'))).toEqual([]);
    expect(admitted(start('view /a') + open('/b'))).toEqual([]);
  });

  it('ends a launch at a start reporting another line, never binding a later one', () => {
    const { latch, admitted } = pty();
    latch.arm('view /a');
    expect(admitted(start('cat notes.txt') + open('/a'), finish + start('view /a') + open('/b'))).toEqual([]);
  });

  it('admits nothing once the launched run is over, though a later start reports the same command', () => {
    const { latch, admitted } = pty();
    latch.arm('view /a');
    expect(admitted(start('view /a'), finish + start('view /a') + open('/a'), open('/b'))).toEqual([]);
  });

  it('admits the launched run whose reported line the parser rewrote: a whitespace run, U+202F, or past the length cap', () => {
    for (const typed of ["dor builtin-file '/x/a  b.md'", "dor builtin-file '/x/3.05.12\u202fPM.png'", `dor builtin-file '/x/${'a'.repeat(2100)}'`]) {
      const { latch, admitted } = pty();
      latch.arm(`${typed}\r`);
      expect(admitted(start(typed) + open('/a')), typed.slice(0, 40)).toEqual(['/a']);
    }
  });

  it('ends the launched run at a second start or a prompt, never resuming it', () => {
    for (const ending of [start('view /a'), osc('133;C'), osc('633;A'), osc('133;D;0')]) {
      const { latch, admitted } = pty();
      latch.arm('view /a');
      expect(admitted(start('view /a'), ending + open('/a'), open('/b')), JSON.stringify(ending)).toEqual([]);
    }
  });

  it('retains only the live launched run’s save endpoint, stable through a re-announcement', () => {
    const { latch, admitted } = pty();
    const serve = serveSequence({ port: 8000, save: '/save' });
    admitted(serve);
    expect(latch.endpoint('save')).toBeNull();
    latch.arm('view');
    admitted(start('view') + serve);
    const first = latch.endpoint('save');
    expect(first).toEqual({ port: 8000, path: '/save' });
    admitted(serve);
    expect(latch.endpoint('save')).toBe(first);
    admitted(serveSequence({ port: 8000 }));
    expect(latch.endpoint('save')).toBeNull();
    admitted(serve + finish + serve);
    expect(latch.endpoint('save')).toBeNull();
    latch.arm('view');
    admitted(start('view') + serve);
    expect(latch.endpoint('save')).toEqual(first);
    expect(latch.endpoint('save')).not.toBe(first);
    admitted(start('next') + serve);
    expect(latch.endpoint('save')).toBeNull();
  });

  it('offers the state endpoint, apart from save, only inside the launched run', () => {
    const { latch, admitted } = pty();
    const serve = serveSequence({ port: 8000, save: '/save', state: '/state' });
    admitted(serve);
    expect(latch.endpoint('state')).toBeNull();
    latch.arm('view');
    admitted(start('view') + serve);
    const first = latch.endpoint('state');
    expect(first).toEqual({ port: 8000, path: '/state' });
    admitted(serve);
    expect(latch.endpoint('state')).toBe(first);
    admitted(serve + finish);
    expect(latch.endpoint('state')).toBeNull();
    latch.arm('view');
    admitted(start('view') + serve);
    expect(latch.endpoint('state')).toEqual(first);
    expect(latch.endpoint('state'), 'a new run\'s endpoint, though at the same address').not.toBe(first);
    admitted(serveSequence({ port: 8000, save: '/save' }));
    expect(latch.endpoint('state')).toBeNull();
    expect(latch.endpoint('save')).toEqual({ port: 8000, path: '/save' });
    admitted(start('next') + serve);
    expect(latch.endpoint('state')).toBeNull();
  });

  it('passes every other event through in order', () => {
    const { latch } = pty();
    const parser = new TerminalProtocolParser();
    const events = parser.process(osc('367;state;{"v":1,"dirty":true}') + open('/a') + start('x')).events;
    expect(latch.admit(events).map(event => event.kind)).toEqual(['toolState', 'semantic', 'semantic']);
  });
});
