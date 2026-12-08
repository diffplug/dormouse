import { afterEach, describe, expect, it } from 'vitest';
import { parseReplay } from './replay-parse';
import { getTerminalPaneState } from '../terminal-state-store';
import { getToolAnnounce, recordToolAnnounce, resetToolAnnounces } from '../tool-announce-store';

afterEach(() => { resetToolAnnounces(); });

describe('parseReplay', () => {
  it('records the reports its owner held for the last run, never anything in the output', () => {
    recordToolAnnounce('tool', { port: 1, name: null, key: null, dehydrate: false });
    parseReplay('tool', '\x1b]367;serve;{"v":1,"port":6006}\x07', { toolReports: [
      { kind: 'toolAnnounce', announce: { port: 5173, name: null, key: null, dehydrate: true } },
    ] });
    expect(getToolAnnounce('tool')).toMatchObject({ port: 5173, dehydrate: true });
    parseReplay('tool', '\x1b]367;serve;{"v":1,"port":6006}\x07');
    expect(getToolAnnounce('tool')).toBeNull();
  });
});

describe('parseReplay launch lines', () => {
  const id = 'tool-launch';
  const launch = '0123456789abcdef0123456789abcdef';
  // bash with history off reports the key's statement alone.
  const replay = `\x1b]633;E;export DOR_TOOL_KEY="$(dor __tool-key ${launch})"\x1b\\\x1b]633;C\x07`;

  it('reads a launch line naming the owner\'s launch as its command', () => {
    parseReplay(id, replay, { toolLaunch: { launch, command: 'pnpm dev' } });
    expect(getTerminalPaneState(id).currentCommand?.rawCommandLine).toBe('pnpm dev');
  });

  it('reads one naming another launch as reported', () => {
    parseReplay(id, replay, { toolLaunch: { launch: 'f'.repeat(32), command: 'pnpm dev' } });
    expect(getTerminalPaneState(id).currentCommand?.rawCommandLine).not.toBe('pnpm dev');
  });
});
