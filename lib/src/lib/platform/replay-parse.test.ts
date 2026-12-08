import { afterEach, describe, expect, it } from 'vitest';
import { parseReplay } from './replay-parse';
import { getToolAnnounce, recordToolAnnounce, resetToolAnnounces } from '../tool-announce-store';

afterEach(() => { resetToolAnnounces(); });

describe('parseReplay', () => {
  it('records the reports its owner held for the last run, never anything in the output', () => {
    recordToolAnnounce('tool', { port: 1, name: null, key: null, dehydrate: false });
    parseReplay('tool', '\x1b]367;serve;{"v":1,"port":6006}\x07', undefined, [
      { kind: 'toolAnnounce', announce: { port: 5173, name: null, key: null, dehydrate: true } },
    ]);
    expect(getToolAnnounce('tool')).toMatchObject({ port: 5173, dehydrate: true });
    parseReplay('tool', '\x1b]367;serve;{"v":1,"port":6006}\x07');
    expect(getToolAnnounce('tool')).toBeNull();
  });
});
