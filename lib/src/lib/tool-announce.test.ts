import { describe, expect, it } from 'vitest';
import { getToolAnnounce, resetToolAnnounces } from './tool-announce-store';
import { recordToolEvents, type ToolEvent } from './tool-events';

const serve = (port: number): ToolEvent => ({ kind: 'toolAnnounce', announce: { port, name: null, key: null, dehydrate: false } });
const start: ToolEvent = { kind: 'toolRunStart' };

describe('recording Tool announcements', () => {
  it('retires the previous run\'s at a start, keeping a serve that follows it', () => {
    resetToolAnnounces();
    recordToolEvents('epoch', [serve(6006), start]);
    expect(getToolAnnounce('epoch')).toBeNull();
    recordToolEvents('epoch', [serve(6006), start, serve(6007)]);
    expect(getToolAnnounce('epoch')?.port).toBe(6007);
    recordToolEvents('epoch', [start]);
    expect(getToolAnnounce('epoch')).toBeNull();
  });

  it('records last-write-wins, because the announcement is re-sendable', () => {
    resetToolAnnounces();
    recordToolEvents('s4', [serve(1)]);
    recordToolEvents('s4', [serve(2)]);
    expect(getToolAnnounce('s4')?.port).toBe(2);
  });

  it('records an announcement from any Session — recording is not acting', () => {
    // Only a tool-designated Session ever reads it.
    resetToolAnnounces();
    recordToolEvents('plain-terminal', [serve(8080)]);
    expect(getToolAnnounce('plain-terminal')?.port).toBe(8080);
  });

  it('records neither an open nor a dehydrate', () => {
    resetToolAnnounces();
    recordToolEvents('requests', [{ kind: 'toolOpen', open: { path: '/repo/a.md', place: 'preview', trusted: true } }, { kind: 'toolDehydrate', dehydrate: {} }]);
    expect(getToolAnnounce('requests')).toBeNull();
  });
});
