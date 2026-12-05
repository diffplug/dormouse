import { afterEach, describe, expect, it } from 'vitest';
import { parseReplay } from './replay-parse';
import { getToolAnnounce, recordToolAnnounce, resetToolAnnounces } from '../tool-announce-store';
import { getToolDirty, resetToolDirty } from '../tool-dirty-store';

afterEach(() => { resetToolAnnounces(); resetToolDirty(); });

describe('parseReplay', () => {
  it('records the reports its owner held, and nothing printed in the output', () => {
    const printed = '\x1b]367;serve;{"v":1,"port":1,"dehydrate":true}\x07\x1b]367;state;{"v":1,"dirty":false}\x07';
    parseReplay('tool', printed, undefined, [
      { kind: 'toolAnnounce', announce: { port: 5173, name: null, key: null, dehydrate: true } },
      { kind: 'toolState', state: { dirty: true } },
    ]);
    expect(getToolAnnounce('tool')).toMatchObject({ port: 5173, dehydrate: true });
    expect(getToolDirty('tool')).toBe(true);
  });

  it('forgets what the renderer held when its owner holds nothing', () => {
    recordToolAnnounce('tool', { port: 5173, name: null, key: null, dehydrate: true });
    parseReplay('tool', 'output');
    expect(getToolAnnounce('tool')).toBeNull();
  });
});
