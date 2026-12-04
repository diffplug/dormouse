import { afterEach, describe, expect, it } from 'vitest';
import { serveSequence } from '@dor-tools/api/osc';
import { parseReplay } from './replay-parse';
import { getToolAnnounce, resetToolAnnounces } from '../tool-announce-store';

afterEach(() => { resetToolAnnounces(); });

describe('parseReplay', () => {
  it('records a replayed serve without its dehydrate: replay never vouches a run safe to stop', () => {
    parseReplay('tool', serveSequence({ port: 5173, dehydrate: true }));
    expect(getToolAnnounce('tool')).toMatchObject({ port: 5173, dehydrate: false });
  });
});
