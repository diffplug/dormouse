import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_ALERT_STATE, type AlertState } from '../../lib/src/lib/alert-manager';
import type { PersistedSession } from '../../lib/src/lib/session-types';

const ptyManager = vi.hoisted(() => ({
  getBufferedPtys: vi.fn(),
  getCwds: vi.fn(),
}));

vi.mock('../src/pty-manager', () => ptyManager);

import { discardUnreadableSessionState, getSavedSessionState, mergeAlertStates, recoveryDirectory, refreshSavedSessionStateFromPtys } from '../src/session-state';

const liveAlert = (overrides: Partial<AlertState> = {}): AlertState => ({
  ...DEFAULT_ALERT_STATE,
  ...overrides,
});

function contextWithState(initial: unknown) {
  let state = initial;
  return {
    context: {
      workspaceState: {
        get: () => state,
        update: (_key: string, next: unknown) => {
          state = next;
          return Promise.resolve();
        },
      },
    } as never,
    read: () => state,
  };
}

describe('VS Code session alert persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ptyManager.getBufferedPtys.mockReturnValue(new Map());
    ptyManager.getCwds.mockResolvedValue({});
  });

  it('projects live alert state before a periodic save', () => {
    const session: PersistedSession = {
      version: 4,
      panes: [{ id: 'terminal-a', title: 'Terminal A', cwd: null, untouched: false }],
    };

    const merged = mergeAlertStates(session, new Map([
      ['terminal-a', liveAlert({
        status: 'ALERT_RINGING',
        todo: true,
        awaited: true,
        episode: { id: 'episode-live', startedAt: 0 },
      })],
    ])) as PersistedSession;

    expect(merged.panes[0].alert).toEqual({
      status: 'ALERT_RINGING',
      todo: true,
      notification: null,
    });
  });

  it('keeps a saved blocked ring no TODO when a pane has no live state, and a done ring its TODO', () => {
    const done = { source: 'OSC 7501' as const, title: null, body: null, status: { state: 'done' as const, kind: null } };
    const blocked = { ...done, status: { state: 'blocked' as const, kind: 'permission' as const } };
    const session: PersistedSession = {
      version: 4,
      panes: [
        { id: 'blocked', title: 'Blocked', cwd: null, untouched: false },
        { id: 'done', title: 'Done', cwd: null, untouched: false },
      ],
    };
    const saved = mergeAlertStates(session, new Map([
      ['blocked', liveAlert({ status: 'ALERT_RINGING', notification: blocked })],
      ['done', liveAlert({ status: 'ALERT_RINGING', notification: done })],
    ]));
    const restored = mergeAlertStates(saved, new Map()) as PersistedSession;
    expect(restored.panes.map((pane) => pane.alert)).toEqual([
      { status: 'ALERT_RINGING', todo: false, notification: null },
      { status: 'ALERT_RINGING', todo: true, notification: done },
    ]);
  });

  it('strips transient alert fields from browser and terminal fallbacks during host refresh', async () => {
    const staleAlert = {
      status: 'IDLE' as const,
      todo: true,
      notification: null,
      awaited: true,
      episode: { id: 'episode-stale', startedAt: 0 },
    };
    const store = contextWithState({
      version: 4,
      panes: [
        { id: 'browser-a', title: 'Browser A', cwd: null, untouched: false, surfaceType: 'browser', alert: staleAlert },
        { id: 'terminal-a', title: 'Terminal A', cwd: '/saved', untouched: false, alert: staleAlert },
      ],
    });

    await refreshSavedSessionStateFromPtys(store.context);

    const saved = store.read() as PersistedSession;
    expect(saved.panes.map((pane) => pane.alert)).toEqual([
      { status: 'IDLE', todo: true, notification: null },
      { status: 'IDLE', todo: true, notification: null },
    ]);
  });

  it('keeps a live Tool\'s saved launch directory at host refresh, refreshing a terminal\'s from its process', async () => {
    const store = contextWithState({
      version: 4,
      panes: [
        { id: 'tool-a', title: 'Viewer', cwd: '/launch', untouched: false, surfaceType: 'tool', command: 'viewer' },
        { id: 'terminal-a', title: 'Terminal A', cwd: '/saved', untouched: false },
      ],
    });
    ptyManager.getBufferedPtys.mockReturnValue(new Map([['tool-a', {}], ['terminal-a', {}]]));
    ptyManager.getCwds.mockResolvedValue({ 'tool-a': '/elsewhere', 'terminal-a': '/now' });

    await refreshSavedSessionStateFromPtys(store.context);

    expect(ptyManager.getCwds).toHaveBeenCalledWith(['terminal-a'], 1000);
    expect((store.read() as PersistedSession).panes.map((pane) => pane.cwd)).toEqual(['/launch', '/now']);
  });

  it('reads an older build\'s saved session as none, so the view starts fresh', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const old = { version: 3, panes: [{ id: 'pane-1', title: 'Old', cwd: '/old', untouched: false }] };
    const store = contextWithState(old);

    expect(getSavedSessionState(store.context)).toBeNull();
    // A panel's `setState` blob goes through the same reader on its way back in.
    expect(mergeAlertStates(old, new Map([['pane-1', liveAlert({ todo: true })]]))).toBe(old);
    await refreshSavedSessionStateFromPtys(store.context);
    expect(store.read()).toBe(old);
    info.mockRestore();
  });

  it('deletes an older build\'s saved session at activation and keeps a current one', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const old = contextWithState({ version: 3, panes: [{ id: 'pane-1', title: 'Old', cwd: '/old', untouched: false, scrollback: 'secret' }] });
    await discardUnreadableSessionState(old.context);
    expect(old.read()).toBeUndefined();
    const current = { version: 4, panes: [{ id: 'surface:1', title: 'New', cwd: '/new', untouched: false }] };
    const kept = contextWithState(current);
    await discardUnreadableSessionState(kept.context);
    expect(kept.read()).toBe(current);
    info.mockRestore();
  });
});

describe('VS Code recovery record directory', () => {
  function folderlessWindow() {
    const state = new Map<string, unknown>();
    return {
      globalStorageUri: { fsPath: '/global' },
      workspaceState: {
        get: (key: string) => state.get(key),
        update: (key: string, value: unknown) => { state.set(key, value); return Promise.resolve(); },
      },
    } as never;
  }

  it('gives each folder-less window its own directory, kept across activations', () => {
    const a = folderlessWindow();
    const b = folderlessWindow();
    const dirA = recoveryDirectory(a);
    expect(dirA).not.toBe(recoveryDirectory(b));
    expect(dirA).not.toBe('/global');
    expect(recoveryDirectory(a)).toBe(dirA);
  });

  it('uses a window\'s own storage when it has a folder', () => {
    expect(recoveryDirectory({ storageUri: { fsPath: '/ws' }, globalStorageUri: { fsPath: '/global' } } as never)).toBe('/ws');
  });
});
