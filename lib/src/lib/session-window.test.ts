import { describe, expect, it } from 'vitest';
import {
  readPersistedWindow,
  windowPaneIds,
  type PersistedSession,
  type PersistedWindow,
} from './session-types';

const sessionA: PersistedSession = {
  version: 4,
  panes: [{ id: 'pane-a', title: 'A', cwd: null, untouched: false }],
};

const sessionB: PersistedSession = {
  version: 4,
  panes: [{ id: 'pane-b', title: 'B', cwd: null, untouched: false }],
};

describe('readPersistedWindow', () => {
  it('round-trips a canonical multi-Workspace window', () => {
    const win: PersistedWindow = {
      version: 2,
      activeWorkspaceId: 'ws-b',
      workspaces: [
        { id: 'ws-a', name: 'Left', nameIsAuto: false, session: sessionA },
        { id: 'ws-b', name: 'dormouse @ main', nameIsAuto: true, session: sessionB },
      ],
    };
    expect(readPersistedWindow(win)).toEqual(win);
  });

  it('reads a Workspace record carrying a field it does not know, dropping the field', () => {
    // An older build wrote `pinned: true` at this same window version.
    const win = readPersistedWindow({
      version: 2,
      activeWorkspaceId: 'ws-b',
      workspaces: [
        { id: 'ws-a', name: 'Left', nameIsAuto: false, session: sessionA },
        { id: 'ws-b', name: 'Notes', nameIsAuto: false, pinned: true, session: sessionB },
      ],
    });
    expect(win).toEqual({
      version: 2,
      activeWorkspaceId: 'ws-b',
      workspaces: [
        { id: 'ws-a', name: 'Left', nameIsAuto: false, session: sessionA },
        { id: 'ws-b', name: 'Notes', nameIsAuto: false, session: sessionB },
      ],
    });
  });

  it('drops a Workspace record without `nameIsAuto`', () => {
    const win = readPersistedWindow({
      version: 2,
      activeWorkspaceId: 'ws-a',
      workspaces: [
        { id: 'ws-a', name: 'Workspace 3', session: sessionA },
        { id: 'ws-b', name: 'Build', nameIsAuto: false, session: sessionB },
      ],
    });
    expect(win?.workspaces.map((ws) => ws.id)).toEqual(['ws-b']);
  });

  it('parses a JSON-stringified window blob', () => {
    const win: PersistedWindow = {
      version: 2,
      activeWorkspaceId: 'ws-a',
      workspaces: [{ id: 'ws-a', name: 'A', nameIsAuto: false, session: sessionA }],
    };
    expect(readPersistedWindow(JSON.stringify(win))).toEqual(win);
  });

  it('falls back to the first Workspace when activeWorkspaceId matches none', () => {
    const win: PersistedWindow = {
      version: 2,
      activeWorkspaceId: 'gone',
      workspaces: [{ id: 'ws-a', name: 'A', nameIsAuto: false, session: sessionA }],
    };
    expect(readPersistedWindow(win)?.activeWorkspaceId).toBe('ws-a');
  });

  it('drops Workspaces with an unreadable session, keeping the rest', () => {
    const win = {
      version: 2 as const,
      activeWorkspaceId: 'ws-a',
      workspaces: [
        { id: 'ws-a', name: 'A', nameIsAuto: false, session: sessionA },
        { id: 'ws-bad', name: 'Bad', nameIsAuto: false, session: { nonsense: true } },
      ],
    };
    const read = readPersistedWindow(win);
    expect(read?.workspaces).toHaveLength(1);
    expect(read?.workspaces[0].id).toBe('ws-a');
  });

  it('keeps only the first of a duplicated Workspace id', () => {
    // `setWorkspaces` rejects a duplicate outright, so a blob carrying one would
    // otherwise take the whole launch down before anything rendered.
    const win = {
      version: 2 as const,
      activeWorkspaceId: 'ws-a',
      workspaces: [
        { id: 'ws-a', name: 'First', nameIsAuto: false, session: sessionA },
        { id: 'ws-a', name: 'Second', nameIsAuto: false, session: sessionB },
      ],
    };
    const read = readPersistedWindow(win);
    expect(read?.workspaces).toHaveLength(1);
    expect(read?.workspaces[0].name).toBe('First');
    expect(read?.activeWorkspaceId).toBe('ws-a');
  });

  it('returns null for unusable input', () => {
    expect(readPersistedWindow(null)).toBeNull();
    expect(readPersistedWindow({ random: 'junk' })).toBeNull();
    expect(readPersistedWindow('not json')).toBeNull();
  });
});

describe('windowPaneIds', () => {
  it('names every pane across every Workspace, and nothing without a Window', () => {
    const win: PersistedWindow = {
      version: 2,
      activeWorkspaceId: 'ws-a',
      workspaces: [
        { id: 'ws-a', name: 'A', nameIsAuto: false, session: sessionA },
        { id: 'ws-b', name: 'B', nameIsAuto: false, session: sessionB },
      ],
    };
    expect(windowPaneIds(win)).toEqual(['pane-a', 'pane-b']);
    expect(windowPaneIds(null)).toEqual([]);
  });
});
