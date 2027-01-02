import { afterEach, expect, it, vi } from 'vitest';
import { clearToolDirty, getToolDirty, recordToolDirty, resetToolDirty, subscribeToToolDirty } from './tool-dirty-store';
import { getToolAnnounce, resetToolAnnounces } from './tool-announce-store';
import { recordToolEvents, type ToolEvent } from './tool-events';
import { toolChatField } from './tool-chat-store';
import { getToolFiles } from './tool-files-store';
import { applyTerminalSemanticEvents, removeTerminalPaneState, seedLaunchedCommand } from './terminal-state-store';

const id = 'dirty-state-test';
const state = (dirty: boolean): ToolEvent => ({ kind: 'toolState', state: { dirty } });
const start: ToolEvent = { kind: 'toolRunStart' };
const serve: ToolEvent = { kind: 'toolAnnounce', announce: { port: 6006, name: null, dehydrate: false } };
afterEach(() => { removeTerminalPaneState(id); resetToolAnnounces(); resetToolDirty(); });

it('preserves serve/state/start order, and a finish is not a save', () => {
  recordToolEvents(id, [state(true), start, serve, state(false)]);
  expect(getToolDirty(id)).toBe(false);
  expect(getToolAnnounce(id)?.port).toBe(6006);
  recordToolEvents(id, [state(true), serve]);
  applyTerminalSemanticEvents(id, [{ type: 'commandFinish', exitCode: 0 }]);
  expect(getToolDirty(id)).toBe(true);
  expect(getToolAnnounce(id)?.port).toBe(6006);
  recordToolEvents(id, [start]);
  expect(getToolDirty(id)).toBeNull();
});

it('distinguishes clean from unknown, notifies changes only, and resets on synthetic starts/disposal', () => {
  const listener = vi.fn();
  const stop = subscribeToToolDirty(listener);
  expect(getToolDirty(id)).toBeNull();
  recordToolDirty(id, false);
  recordToolDirty(id, false);
  expect(getToolDirty(id)).toBe(false);
  expect(listener).toHaveBeenCalledTimes(1);
  recordToolDirty(id, true);
  seedLaunchedCommand(id, 'pnpm dev');
  expect(getToolDirty(id)).toBeNull();
  recordToolDirty(id, true);
  // A host-parsed semantic batch alone is not a boundary: the owner's ordered Tool event is.
  applyTerminalSemanticEvents(id, [{ type: 'commandStart', source: 'osc633_boundaries' }]);
  expect(getToolDirty(id)).toBe(true);
  recordToolDirty(id, false);
  clearToolDirty(id);
  expect(getToolDirty(id)).toBeNull();
  stop();
  listener.mockClear();
  recordToolDirty(id, true);
  expect(listener).not.toHaveBeenCalled();
});

it('keeps the latest list of open files for its run alone, dropping a path that names another machine', () => {
  const files = (...paths: string[]): ToolEvent => ({ kind: 'toolFiles', files: paths.map(path => ({ path })) });
  recordToolEvents(id, [files('/old'), files('/repo/a.md', '//host/share/b', 'C:\\repo\\')]);
  expect(getToolFiles(id)).toEqual([{ path: '/repo/a.md' }, { path: 'C:\\repo\\' }]);
  // A re-announcement is not a close.
  recordToolEvents(id, [serve]);
  expect(getToolFiles(id)).toHaveLength(2);
  recordToolEvents(id, [start]);
  expect(getToolFiles(id)).toEqual([]);
  // A synthetic start, here a programmatic launch, retires them too.
  recordToolEvents(id, [files('/repo/a.md')]);
  seedLaunchedCommand(id, 'pnpm dev');
  expect(getToolFiles(id)).toEqual([]);
});

it('keeps the chat its run last reported, and none after the next start', () => {
  const chat = (value?: { owner: string; id: string }): ToolEvent => ({ kind: 'toolState', state: { dirty: false, ...(value ? { chat: value } : {}) } });
  recordToolEvents(id, [chat({ owner: 't3', id: 'a' }), chat({ owner: 't3', id: 'mcp:b' })]);
  expect(toolChatField(id)).toEqual({ chat: 'chat:t3_mcp:b' });
  recordToolEvents(id, [serve]);
  expect(toolChatField(id)).toEqual({ chat: 'chat:t3_mcp:b' });
  // A state without one shows none.
  recordToolEvents(id, [chat()]);
  expect(toolChatField(id)).toEqual({});
  recordToolEvents(id, [chat({ owner: 't3', id: 'c' }), start]);
  expect(toolChatField(id)).toEqual({});
  // A synthetic start, here a programmatic launch, retires it too.
  recordToolEvents(id, [chat({ owner: 't3', id: 'd' })]);
  seedLaunchedCommand(id, 'pnpm dev');
  expect(toolChatField(id)).toEqual({});
});
