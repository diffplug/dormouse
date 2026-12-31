import { describe, expect, it } from 'vitest';
import { dehydrateSequence, openSequence, serveSequence, stateSequence, validToolKey, chatSequence, filesSequence } from '@dor-tools/api/osc';
import { TerminalProtocolParser, type TerminalProtocolEvent } from './terminal-protocol';
import { toolLaunchLine } from './tool-launch-line';
import type { ToolEvent } from './tool-events';
import { toolMessageBody as body } from './tool-message-test-utils';
import { ToolRunKeys } from './tool-run-keys';

const start: TerminalProtocolEvent = { kind: 'semantic', event: { type: 'commandStart', source: 'osc633_boundaries' } };
const finish: TerminalProtocolEvent = { kind: 'semantic', event: { type: 'commandFinish', exitCode: 0 } };
const promptStart: TerminalProtocolEvent = { kind: 'semantic', event: { type: 'promptStart' } };
const promptEnd: TerminalProtocolEvent = { kind: 'semantic', event: { type: 'promptEnd' } };
const OTHER = 'A'.repeat(22);

function keys() {
  const events: ToolEvent[] = [];
  const runKeys = new ToolRunKeys((event) => events.push(event));
  const serve = (key: string) => runKeys.message(body(serveSequence({ port: 6006, save: '/t/save', dehydrate: true }, key)));
  return { runKeys, events, serve, kinds: () => events.map((event) => event.kind) };
}

/** A run launched, started, and redeemed in the usual order: its key. */
function launched(runKeys: ToolRunKeys): string {
  const launch = runKeys.mint('tool');
  runKeys.fold([start]);
  return runKeys.redeem(launch)!;
}

describe('ToolRunKeys', () => {
  it('mints a one-time launch id for a fresh 128-bit key, spending any earlier one', () => {
    const { runKeys } = keys();
    const earlier = runKeys.mint('tool');
    const launch = runKeys.mint('tool');
    expect(launch).toMatch(/^[0-9a-f]{32}$/);
    expect(launch).not.toBe(earlier);
    expect(runKeys.redeem(earlier)).toBeNull();
    const key = runKeys.redeem(launch);
    expect(validToolKey(key)).toBe(true);
    expect(runKeys.redeem(launch)).toBeNull();
    expect(runKeys.redeem('0'.repeat(32))).toBeNull();
  });

  it('acts on a message only under the live run\'s key', () => {
    const { runKeys, events, serve, kinds } = keys();
    // No run, no key: nothing is heard.
    serve(OTHER);
    expect(events).toEqual([]);
    const key = launched(runKeys);
    events.length = 0;
    serve(OTHER);
    runKeys.message(body(serveSequence({ port: 6006 }, key)).replace(/;[^;]*$/, ''));
    runKeys.message(`${body(stateSequence({ dirty: true }, key))}x`);
    expect(events).toEqual([]);
    serve(key);
    runKeys.message(body(stateSequence({ dirty: true }, key)));
    runKeys.message(body(filesSequence({ files: [{ path: '/repo/a.md' }] }, key)));
    runKeys.message(body(chatSequence({ owner: 't3', id: 'thread-1' }, key)));
    runKeys.message(body(openSequence({ path: '/repo/a.md', place: 'preview', trusted: true }, key)));
    runKeys.message(body(dehydrateSequence({ x: 1 }, key)));
    expect(kinds()).toEqual(['toolAnnounce', 'toolState', 'toolFiles', 'toolChat', 'toolOpen', 'toolDehydrate']);
    expect(runKeys.reports().map((event) => event.kind)).toEqual(['toolAnnounce', 'toolState', 'toolFiles', 'toolChat']);
    expect(runKeys.saveEndpoint).toEqual({ port: 6006, path: '/t/save' });
  });

  it('retires the key at its run\'s finish, keeping the reports until the next start', () => {
    const { runKeys, events, serve } = keys();
    const key = launched(runKeys);
    serve(key);
    runKeys.fold([finish]);
    expect(runKeys.saveEndpoint).toBeNull();
    events.length = 0;
    serve(key);
    expect(events).toEqual([]);
    expect(runKeys.reports().map((event) => event.kind)).toEqual(['toolAnnounce']);
    runKeys.fold([start]);
    expect(runKeys.reports()).toEqual([]);
    expect(events).toEqual([{ kind: 'toolRunStart' }]);
  });

  it('retires the key at the next mint, where a shell reports no boundaries (cmd)', () => {
    const { runKeys, events, serve, kinds } = keys();
    const key = runKeys.redeem(runKeys.mint('tool'))!;
    serve(key);
    expect(kinds()).toEqual(['toolRunStart', 'toolAnnounce']);
    events.length = 0;
    runKeys.mint('tool');
    serve(key);
    expect(events).toEqual([]);
    expect(runKeys.saveEndpoint).toBeNull();
  });

  it('retires the key at the next command start, which no output can undo', () => {
    const { runKeys, events, serve } = keys();
    const key = launched(runKeys);
    runKeys.fold([start]);
    events.length = 0;
    serve(key);
    expect(events).toEqual([]);
  });

  it('keeps a key redeemed ahead of its run\'s start through that start alone', () => {
    const { runKeys, events, serve, kinds } = keys();
    const key = runKeys.redeem(runKeys.mint('tool'))!;
    runKeys.fold([start]);
    serve(key);
    expect(kinds()).toEqual(['toolRunStart', 'toolAnnounce']);
    runKeys.fold([start]);
    events.length = 0;
    serve(key);
    expect(events).toEqual([]);
  });

  it('retires the key at a prompt, as a run that reported no finish is over', () => {
    for (const prompt of [promptStart, promptEnd]) {
      const { runKeys, events, serve } = keys();
      const key = launched(runKeys);
      runKeys.fold([prompt]);
      events.length = 0;
      serve(key);
      expect(events).toEqual([]);
    }
  });

  it('spends a launch whose line was abandoned at its prompt, so it never keys a later run', () => {
    const { runKeys, events, serve } = keys();
    runKeys.fold([promptStart, promptEnd]);
    const abandoned = runKeys.mint('tool');
    // Ctrl+C at the prompt draws the next one; the user's own command runs.
    runKeys.fold([promptStart, promptEnd, start]);
    expect(runKeys.redeem(abandoned)).toBeNull();
    // Redeemed before it was abandoned, its key dies with the line.
    const redeemed = runKeys.redeem((runKeys.fold([finish, promptStart, promptEnd]), runKeys.mint('tool')))!;
    runKeys.fold([promptStart, promptEnd, start]);
    events.length = 0;
    serve(redeemed);
    expect(events).toEqual([]);
  });

  it('keeps a launch minted between a finish and its prompt, and one redeemed ahead of its prompt\'s end', () => {
    const { runKeys, events, serve, kinds } = keys();
    runKeys.fold([start, finish]);
    const early = runKeys.mint('tool');
    runKeys.fold([promptStart, promptEnd, start]);
    serve(runKeys.redeem(early)!);
    runKeys.fold([finish, promptStart]);
    const key = runKeys.redeem(runKeys.mint('tool'))!;
    runKeys.fold([promptEnd, start]);
    events.length = 0;
    serve(key);
    expect(kinds()).toEqual(['toolAnnounce']);
  });

  it('keeps the reports a run made ahead of the start its shell reports late', () => {
    // PowerShell without PSReadLine reports a command's E, C, and D together at the next prompt.
    const { runKeys, events, serve, kinds } = keys();
    const old = launched(runKeys);
    serve(old);
    runKeys.fold([finish, promptStart, promptEnd]);
    events.length = 0;
    const key = runKeys.redeem(runKeys.mint('tool'))!;
    serve(key);
    runKeys.message(body(stateSequence({ dirty: true }, key)));
    runKeys.fold([start, finish, promptStart]);
    expect(kinds()).toEqual(['toolRunStart', 'toolAnnounce', 'toolState']);
    expect(runKeys.reports().map((event) => event.kind)).toEqual(['toolAnnounce', 'toolState']);
    expect((runKeys.reports()[1] as { state: unknown }).state).toEqual({ dirty: true });
  });

  it('spends a launch its run never redeemed once that run is over', () => {
    for (const end of [[finish], [start]]) {
      const { runKeys } = keys();
      const launch = runKeys.mint('tool');
      runKeys.fold([start]);
      runKeys.fold(end);
      expect(runKeys.redeem(launch)).toBeNull();
    }
  });

  it('reads a command line naming the pending launch as its command, and a recalled or edited one as typed', () => {
    const { runKeys } = keys();
    const commandLine = (text: string) => runKeys.fold(new TerminalProtocolParser().process(`\x1b]633;E;${text.replace(/;/g, '\\x3b')}\x07`).events)
      .map((event) => event.kind === 'toolLaunchLine' || event.kind === 'semantic' ? event.event : null);
    const launch = runKeys.mint('pnpm dev');
    // bash with history off reports the key's statement alone.
    expect(commandLine(`export DOR_TOOL_KEY="$(dor __tool-key ${launch})"`)).toEqual([{ type: 'commandLine', commandLine: 'pnpm dev' }]);
    runKeys.fold([start, finish]);
    // Its run over, the same line recalled and edited reads as it now stands,
    // even while a later launch is pending.
    runKeys.mint('pnpm build');
    expect(commandLine(toolLaunchLine('posix', launch, 'pwd'))).toEqual([{ type: 'commandLine', commandLine: 'pwd' }]);
    expect(commandLine(`export DOR_TOOL_KEY="$(dor __tool-key ${launch})"`)).toEqual([null]);
  });
});
