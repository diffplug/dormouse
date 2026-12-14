import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspace, installWorkspaceIdPool, pinSidebar, setSidebarWidth, resetWorkspaceIdPool, resetWorkspaces, getWorkspacesSnapshot } from '../../lib/workspace-store';
import type { PersistedSession, PersistedWindow } from '../../lib/session-types';
import { registerWallHandle, resetWallHandles, stubWallHandle } from './wall-handles';
import { windowNeedsCloseConfirmation, windowReopenSnapshot, withFreshWindowIds } from './window-reopen';
import { installSurfaceIdPool, resetSurfaceIdPool } from '../../lib/surface-ids';
import { _resetPendingKillsForTesting, addPendingKill } from '../../lib/pending-kills';
import { registry, type TerminalEntry } from '../../lib/terminal-store';
import { resetWorkspaceSurfaces, setWorkspaceSurfaces } from '../../lib/workspace-surfaces';
import { applyTerminalSemanticEvents, removeTerminalPaneState } from '../../lib/terminal-state-store';

const session = (id: string): PersistedSession => ({
  version: 4,
  panes: [{ id, cwd: '/repo', title: 'shell', untouched: true }],
});

beforeEach(() => {
  resetWorkspaces();
  resetWallHandles();
  resetSurfaceIdPool();
  resetWorkspaceIdPool();
});

afterEach(() => {
  resetWallHandles();
  resetWorkspaces();
});

describe('closing one window of several', () => {
  function twoWorkspaces(confirming: string | null): { first: string } {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'ws-2', name: 'docs', activate: true });
    for (const id of [first, 'ws-2']) {
      registerWallHandle(stubWallHandle(id, {
        needsCloseConfirmation: () => id === confirming,
        serializeReported: () => session(`pane-${id}`),
      }));
    }
    return { first };
  }

  it('asks when a Workspace\'s Wall has not mounted to say what it holds', () => {
    createWorkspace({ id: 'ws-2', name: 'docs', activate: false });
    registerWallHandle(stubWallHandle(getWorkspacesSnapshot().workspaces[0].id, { needsCloseConfirmation: () => false }));
    expect(windowNeedsCloseConfirmation()).toBe(true);
  });

  it('asks when a pending kill still runs a command', () => {
    twoWorkspaces(null);
    addPendingKill({ kind: 'surface', id: 'gone', workspaceId: 'ws-2', title: 'build', label: 'Terminal' }, { restore: () => {}, finalize: () => {} });
    try {
      expect(windowNeedsCloseConfirmation()).toBe(false);
      applyTerminalSemanticEvents('gone', [{ type: 'commandStart' }]);
      expect(windowNeedsCloseConfirmation()).toBe(true);
      expect(windowReopenSnapshot()).toBeNull();
    } finally {
      _resetPendingKillsForTesting();
      removeTerminalPaneState('gone');
    }
  });

  it.each(['surface', 'workspace'] as const)('asks for hidden aux terminal work belonging to a pending %s', (kind) => {
    twoWorkspaces(null);
    setWorkspaceSurfaces('ws-2', ['parent']);
    const aux = { aux: { parentId: 'parent' }, auxBusy: false } as TerminalEntry;
    registry.set('aux', aux);
    applyTerminalSemanticEvents('aux', [{ type: 'promptStart' }]);
    addPendingKill({ kind, id: kind === 'workspace' ? 'ws-2' : 'parent', workspaceId: 'ws-2', title: 'shell', label: kind }, { restore: () => {}, finalize: () => {} });
    try {
      expect(windowNeedsCloseConfirmation()).toBe(false);
      // Hiding the aux terminal invalidates the last idle inspection. Its parent
      // need not have a foreground command for the aux terminal to hold work.
      aux.auxBusy = undefined;
      expect(windowNeedsCloseConfirmation()).toBe(true);
      expect(windowReopenSnapshot()).toBeNull();
      aux.auxBusy = true;
      expect(windowNeedsCloseConfirmation()).toBe(true);
      aux.exited = true;
      expect(windowNeedsCloseConfirmation()).toBe(false);
    } finally {
      registry.delete('aux');
      removeTerminalPaneState('aux');
      resetWorkspaceSurfaces();
      _resetPendingKillsForTesting();
    }
  });

  it('asks, and leaves no record, when any Workspace would ask', () => {
    twoWorkspaces('ws-2');
    expect(windowNeedsCloseConfirmation()).toBe(true);
    expect(windowReopenSnapshot()).toBeNull();
  });

  it('records every Workspace in strip order under its own ids, marked for Reopen, reserving none', async () => {
    const reserveSurfaces = vi.fn(async (count: number) => Array.from({ length: count }, (_, i) => `surface:${100 + i}`));
    const reserveWorkspaces = vi.fn(async (count: number) => Array.from({ length: count }, (_, i) => `workspace:${100 + i}`));
    await installSurfaceIdPool(reserveSurfaces, 0);
    await installWorkspaceIdPool(reserveWorkspaces);
    reserveSurfaces.mockClear();
    reserveWorkspaces.mockClear();
    const { first } = twoWorkspaces(null);
    expect(windowNeedsCloseConfirmation()).toBe(false);
    const snapshot = windowReopenSnapshot()!;
    // The close waits on no host round trip.
    expect(reserveSurfaces).not.toHaveBeenCalled();
    expect(reserveWorkspaces).not.toHaveBeenCalled();
    expect(snapshot.reopened).toBe(true);
    expect(snapshot.workspaces.map(workspace => [workspace.id, workspace.name])).toEqual([[first, getWorkspacesSnapshot().workspaces[0].name], ['ws-2', 'docs']]);
    expect(snapshot.activeWorkspaceId).toBe('ws-2');
    expect(snapshot.workspaces[1].session.panes[0]).toMatchObject({ id: 'pane-ws-2', cwd: '/repo', title: 'shell', untouched: true });
  });
});

describe('a closed window\'s sidebar', () => {
  it('is kept for Reopen with the main area beside it, and follows the fresh ids', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'ws-2', name: 'docs', activate: false });
    for (const id of [first, 'ws-2']) {
      registerWallHandle(stubWallHandle(id, { needsCloseConfirmation: () => false, serializeReported: () => session(`pane-${id}`) }));
    }
    pinSidebar('ws-2');
    setSidebarWidth(300);
    const snapshot = windowReopenSnapshot()!;
    expect(snapshot).toMatchObject({ sidebar: { id: 'ws-2', collapsed: false, width: 300 }, mainWorkspaceId: first });

    await installSurfaceIdPool(async count => Array.from({ length: count }, (_, i) => `surface:${500 + i}`), 0);
    await installWorkspaceIdPool(async count => Array.from({ length: count }, (_, i) => `workspace:${90 + i}`));
    const fresh = await withFreshWindowIds(snapshot);
    const [sidebarId, mainId] = fresh.workspaces.map(workspace => workspace.id);
    expect(fresh).toMatchObject({ sidebar: { id: sidebarId, collapsed: false, width: 300 }, mainWorkspaceId: mainId });
    expect([sidebarId, mainId]).not.toContain('ws-2');
  });
});

describe('reopening a closed window', () => {
  /** A host counter, clamping a block to 64 as Rust does. */
  const counting = (prefix: string, start: number) => {
    let next = start;
    return async (count: number) => Array.from({ length: Math.min(count, 64) }, () => `${prefix}:${next++}`);
  };
  const closed = (workspaces: number, panes: number): PersistedWindow => ({
    version: 2,
    workspaces: Array.from({ length: workspaces }, (_, w) => ({
      id: `workspace:${w + 2}`,
      name: `W${w}`,
      nameIsAuto: false,
      session: {
        version: 4,
        panes: Array.from({ length: panes }, (_, p) => ({ id: `surface:${w * panes + p + 1}`, cwd: null, title: '', untouched: true })),
      },
    })),
    activeWorkspaceId: `workspace:${workspaces + 1}`,
    reopened: true,
  });

  it('gives every Workspace and Surface a fresh number, more than the pools hold, keeping the active one', async () => {
    await installSurfaceIdPool(counting('surface', 1000), 0);
    await installWorkspaceIdPool(counting('workspace', 50));
    const saved = closed(6, 12);
    const fresh = await withFreshWindowIds(saved);
    expect(fresh).not.toHaveProperty('reopened');
    const workspaceIds = fresh.workspaces.map(workspace => workspace.id);
    expect(workspaceIds.every(id => /^workspace:\d+$/.test(id) && !saved.workspaces.some(old => old.id === id))).toBe(true);
    expect(fresh.activeWorkspaceId).toBe(workspaceIds[5]);
    const surfaces = fresh.workspaces.flatMap(workspace => workspace.session.panes.map(pane => pane.id));
    expect(surfaces).toHaveLength(72);
    expect(new Set(surfaces).size).toBe(72);
    expect(surfaces.every(id => /^surface:\d+$/.test(id) && Number(id.slice('surface:'.length)) >= 1000)).toBe(true);
  });
});
