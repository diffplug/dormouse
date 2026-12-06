import { describe, expect, it } from 'vitest';
import { dehydrateSequence, openSequence, serveSequence, stateSequence, validToolKey } from '@dor-tools/api/osc';
import type { TerminalProtocolEvent } from './terminal-protocol';
import type { ToolEvent } from './tool-events';
import { TOOL_LAUNCH_ID, ToolRunKeys } from './tool-run-keys';

const start: TerminalProtocolEvent = { kind: 'semantic', event: { type: 'commandStart', source: 'osc633_boundaries' } };
const finish: TerminalProtocolEvent = { kind: 'semantic', event: { type: 'commandFinish', exitCode: 0 } };
/** What the splitter hands the owner: the sequence's body after `367;`. */
const body = (sequence: string) => /^\x1b\]367;(.*)\x07$/s.exec(sequence)![1];
const OTHER = 'A'.repeat(22);

function keys() {
  const events: ToolEvent[] = [];
  const runKeys = new ToolRunKeys((event) => events.push(event));
  const serve = (key: string) => runKeys.message(body(serveSequence({ port: 6006, save: '/t/save', dehydrate: true }, key)));
  return { runKeys, events, serve, kinds: () => events.map((event) => event.kind) };
}

/** A run launched, started, and redeemed in the usual order: its key. */
function launched(runKeys: ToolRunKeys): string {
  const launch = runKeys.mint();
  runKeys.fold([start]);
  return runKeys.redeem(launch)!;
}

describe('ToolRunKeys', () => {
  it('mints a one-time launch id for a fresh 128-bit key', () => {
    const { runKeys } = keys();
    const launch = runKeys.mint();
    expect(launch).toMatch(TOOL_LAUNCH_ID);
    expect(runKeys.mint()).not.toBe(launch);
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
    runKeys.message(body(openSequence({ path: '/repo/a.md', place: 'preview', trusted: true }, key)));
    runKeys.message(body(dehydrateSequence({ x: 1 }, key)));
    expect(kinds()).toEqual(['toolAnnounce', 'toolState', 'toolOpen', 'toolDehydrate']);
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
    const key = runKeys.redeem(runKeys.mint())!;
    runKeys.fold([start]);
    serve(key);
    expect(kinds()).toEqual(['toolRunStart', 'toolAnnounce']);
    runKeys.fold([start]);
    events.length = 0;
    serve(key);
    expect(events).toEqual([]);
  });

  it('spends a launch its run never redeemed once that run is over', () => {
    for (const end of [[finish], [start]]) {
      const { runKeys } = keys();
      const launch = runKeys.mint();
      runKeys.fold([start]);
      runKeys.fold(end);
      expect(runKeys.redeem(launch)).toBeNull();
    }
  });
});
