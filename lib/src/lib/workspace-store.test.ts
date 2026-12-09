import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeWorkspace,
  createWorkspace,
  generateWorkspaceId,
  installWorkspaceIdPool,
  getActiveWorkspaceId,
  getWorkspacesSnapshot,
  moveWorkspace,
  renameWorkspace,
  resetWorkspaceIdPool,
  resetWorkspaces,
  setActiveWorkspace,
  resumeAutoWorkspaceName,
  setAutoWorkspaceName,
  setWorkspaces,
  subscribeToWorkspaces,
  resolveWorkspaceRef,
  getMainWorkspaceId,
  isWorkspaceShown,
  pinSidebar,
  setSidebarCollapsed,
  setSidebarWidth,
  unpinSidebar,
} from './workspace-store';
import { DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME } from './session-types';

/** A host that mints: `workspace:<from>` upward, one block per call. */
function minting(from = 100) {
  let next = from;
  return vi.fn(async (count: number) => Array.from({ length: count }, () => `workspace:${next++}`));
}

describe('workspace-store', () => {
  beforeEach(() => {
    resetWorkspaceIdPool();
    resetWorkspaces();
  });

  it('defaults to a single "Workspace 1", active', () => {
    expect(getWorkspacesSnapshot()).toEqual({
      workspaces: [{ id: DEFAULT_WORKSPACE_ID, name: DEFAULT_WORKSPACE_NAME, nameIsAuto: true }],
      activeId: DEFAULT_WORKSPACE_ID,
      mainId: DEFAULT_WORKSPACE_ID,
      sidebar: null,
    });
  });

  it('returns a stable snapshot reference until a mutation', () => {
    const first = getWorkspacesSnapshot();
    expect(getWorkspacesSnapshot()).toBe(first);
    createWorkspace({ id: 'ws-2' });
    expect(getWorkspacesSnapshot()).not.toBe(first);
  });

  it('createWorkspace appends, auto-names "Workspace N", and activates by default', () => {
    const meta = createWorkspace();
    expect(meta.name).toBe('Workspace 2');
    expect(getActiveWorkspaceId()).toBe(meta.id);
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);
  });

  it('createWorkspace with activate:false leaves the active workspace unchanged', () => {
    createWorkspace({ id: 'ws-2', activate: false });
    expect(getActiveWorkspaceId()).toBe(DEFAULT_WORKSPACE_ID);
  });

  it('generates unique ids that never collide with the default', () => {
    const a = createWorkspace();
    const b = createWorkspace();
    expect(a.id).not.toBe(b.id);
    expect(a.id).not.toBe(DEFAULT_WORKSPACE_ID);
  });

  it('keeps generated identities unique when the random source repeats', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const a = createWorkspace();
      const b = createWorkspace();
      expect(a.id).not.toBe(b.id);
      expect(closeWorkspace(b.id)).toBe(true);
      expect(getActiveWorkspaceId()).toBe(a.id);
    } finally {
      random.mockRestore();
    }
  });

  it('rejects duplicate identities without mutation or notification', () => {
    const initial = getWorkspacesSnapshot();
    const listener = vi.fn();
    const unsubscribe = subscribeToWorkspaces(listener);
    try {
      expect(() => createWorkspace({ id: DEFAULT_WORKSPACE_ID })).toThrow('Duplicate Workspace id');
      expect(() => setWorkspaces({
        activeId: DEFAULT_WORKSPACE_ID,
        workspaces: [...initial.workspaces, { id: DEFAULT_WORKSPACE_ID, name: 'Duplicate', nameIsAuto: false }],
      })).toThrow('Duplicate Workspace id');
      expect(getWorkspacesSnapshot()).toBe(initial);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('setActiveWorkspace switches and ignores unknown ids', () => {
    createWorkspace({ id: 'ws-2', activate: false });
    setActiveWorkspace('ws-2');
    expect(getActiveWorkspaceId()).toBe('ws-2');
    setActiveWorkspace('nope');
    expect(getActiveWorkspaceId()).toBe('ws-2');
  });

  it('renameWorkspace pins the name, even an unchanged one; ignores empty and unknown', () => {
    renameWorkspace(DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME);
    expect(getWorkspacesSnapshot().workspaces[0]).toEqual({ id: DEFAULT_WORKSPACE_ID, name: DEFAULT_WORKSPACE_NAME, nameIsAuto: false });
    renameWorkspace(DEFAULT_WORKSPACE_ID, '  Build  ');
    renameWorkspace(DEFAULT_WORKSPACE_ID, '   ');
    expect(getWorkspacesSnapshot().workspaces[0]).toEqual({ id: DEFAULT_WORKSPACE_ID, name: 'Build', nameIsAuto: false });
    renameWorkspace('nope', 'X'); // no throw
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(1);
  });

  it('resumeAutoWorkspaceName hands a pinned name back to auto-naming', () => {
    renameWorkspace(DEFAULT_WORKSPACE_ID, 'Build');
    resumeAutoWorkspaceName(DEFAULT_WORKSPACE_ID);
    expect(getWorkspacesSnapshot().workspaces[0]).toEqual({ id: DEFAULT_WORKSPACE_ID, name: 'Build', nameIsAuto: true });
  });

  it('setAutoWorkspaceName renames only an auto-named Workspace', () => {
    setAutoWorkspaceName(DEFAULT_WORKSPACE_ID, 'dormouse @ main');
    expect(getWorkspacesSnapshot().workspaces[0]).toMatchObject({ name: 'dormouse @ main', nameIsAuto: true });
    renameWorkspace(DEFAULT_WORKSPACE_ID, 'mine');
    setAutoWorkspaceName(DEFAULT_WORKSPACE_ID, 'dormouse @ dev');
    expect(getWorkspacesSnapshot().workspaces[0].name).toBe('mine');
  });

  it('createWorkspace auto-names only when no name is given', () => {
    expect(createWorkspace().nameIsAuto).toBe(true);
    expect(createWorkspace({ name: 'build' }).nameIsAuto).toBe(false);
    expect(createWorkspace({ name: 'arrived', nameIsAuto: true }).nameIsAuto).toBe(true);
  });

  it('closeWorkspace atomically replaces the last Workspace with a fresh identity', () => {
    const changed = vi.fn(() => {
      const { workspaces, activeId } = getWorkspacesSnapshot();
      expect(workspaces).toHaveLength(1);
      expect(workspaces[0].id).toBe(activeId);
      expect(activeId).not.toBe(DEFAULT_WORKSPACE_ID);
    });
    const unsubscribe = subscribeToWorkspaces(changed);
    expect(closeWorkspace(DEFAULT_WORKSPACE_ID)).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    // Named past the Workspaces that remain, not the one just closed.
    expect(getWorkspacesSnapshot().workspaces[0].name).toBe('Workspace 1');
    unsubscribe();
  });

  it('closeWorkspace activates the next neighbor, falling back to the previous at the end', () => {
    createWorkspace({ id: 'ws-2' });
    createWorkspace({ id: 'ws-3' });
    createWorkspace({ id: 'ws-4', activate: false });
    expect(closeWorkspace('ws-3')).toBe(true);
    expect(getActiveWorkspaceId()).toBe('ws-4');
    expect(closeWorkspace('ws-4')).toBe(true);
    expect(getActiveWorkspaceId()).toBe('ws-2');
    expect(getWorkspacesSnapshot().workspaces.map((w) => w.id)).toEqual([DEFAULT_WORKSPACE_ID, 'ws-2']);
  });

  it('closing an inactive Workspace keeps the active one', () => {
    createWorkspace({ id: 'ws-2' }); // active = ws-2
    expect(closeWorkspace(DEFAULT_WORKSPACE_ID)).toBe(true);
    expect(getActiveWorkspaceId()).toBe('ws-2');
  });

  it('setWorkspaces loads a list; bad activeId falls back to first; empty resets to default', () => {
    setWorkspaces({ workspaces: [{ id: 'a', name: 'A', nameIsAuto: false }, { id: 'b', name: 'B', nameIsAuto: false }], activeId: 'gone' });
    expect(getActiveWorkspaceId()).toBe('a');
    setWorkspaces({ workspaces: [], activeId: 'x' });
    expect(getWorkspacesSnapshot()).toEqual({
      workspaces: [{ id: DEFAULT_WORKSPACE_ID, name: DEFAULT_WORKSPACE_NAME, nameIsAuto: true }],
      activeId: DEFAULT_WORKSPACE_ID,
      mainId: DEFAULT_WORKSPACE_ID,
      sidebar: null,
    });
  });

  it('notifies subscribers on change', () => {
    const listener = vi.fn();
    const unsub = subscribeToWorkspaces(listener);
    createWorkspace({ id: 'ws-2' });
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
    createWorkspace({ id: 'ws-3' });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('moveWorkspace reorders and clamps, and reports whether the list changed', () => {
    createWorkspace({ id: 'ws-2' });
    createWorkspace({ id: 'ws-3' });
    const ids = () => getWorkspacesSnapshot().workspaces.map((w) => w.id);

    expect(moveWorkspace('ws-3', 0)).toBe(true);
    expect(ids()).toEqual(['ws-3', DEFAULT_WORKSPACE_ID, 'ws-2']);
    // Clamped into range rather than refused.
    expect(moveWorkspace('ws-3', 99)).toBe(true);
    expect(ids()).toEqual([DEFAULT_WORKSPACE_ID, 'ws-2', 'ws-3']);
    expect(moveWorkspace('ws-3', 2)).toBe(false);
    expect(moveWorkspace('missing', 0)).toBe(false);
    // Reordering never changes which Workspace is active.
    expect(getActiveWorkspaceId()).toBe('ws-3');
  });

  it('a number names the Workspace whose id carries it, across a reorder', async () => {
    await installWorkspaceIdPool(minting(7));
    const second = createWorkspace();
    expect(second.id).toBe('workspace:7');
    expect(DEFAULT_WORKSPACE_ID).toBe('workspace:1');
    // A resolution carries the Workspace, so a caller needs no second lookup.
    expect(resolveWorkspaceRef('workspace:7')).toEqual({ ok: true, id: 'workspace:7', name: 'Workspace 2', nameIsAuto: true });
    expect(resolveWorkspaceRef('7').ok).toBe(false);
    // The strip position is never a target, nor the retired spelling.
    for (const ref of ['workspace:2', 'workspace:9', 'workspace:0', 'workspace-7', 'nonsense']) {
      expect(resolveWorkspaceRef(ref)).toEqual({ ok: false, message: `unknown workspace target '${ref}'` });
    }

    moveWorkspace('workspace:7', 0);
    expect(resolveWorkspaceRef('workspace:7')).toMatchObject({ ok: true, id: 'workspace:7' });
    expect(resolveWorkspaceRef('workspace:1')).toMatchObject({ ok: true, id: DEFAULT_WORKSPACE_ID });
  });

  it('an exact fallback id resolves before a name, and a number never reads as a name', async () => {
    await installWorkspaceIdPool(minting(7));
    setWorkspaces({ workspaces: [{ id: 'workspace:abc', name: '2', nameIsAuto: false }, { id: 'workspace:def', name: 'abc', nameIsAuto: false }], activeId: 'workspace:abc' });
    expect(resolveWorkspaceRef('workspace:2').ok).toBe(false);
    expect(resolveWorkspaceRef('workspace:abc')).toMatchObject({ ok: true, id: 'workspace:abc' });
    expect(resolveWorkspaceRef('workspace-name:abc')).toMatchObject({ ok: true, id: 'workspace:def' });
    expect(resolveWorkspaceRef('workspace:def')).toMatchObject({ ok: true, id: 'workspace:def' });
    createWorkspace({ activate: false });
    expect(resolveWorkspaceRef('workspace:7')).toMatchObject({ ok: true, id: 'workspace:7' });
  });

  it('a host with no registry numbers its own Workspaces after the default', () => {
    // VS Code and the playground: no pool, so the page counts on its own.
    const second = createWorkspace();
    expect(second.id).toBe('workspace:2');
    moveWorkspace(second.id, 0);
    expect(resolveWorkspaceRef('workspace:2')).toMatchObject({ ok: true, id: second.id });
    expect(resolveWorkspaceRef('workspace:1')).toMatchObject({ ok: true, id: DEFAULT_WORKSPACE_ID });
    // A number a restored Workspace already holds is skipped.
    createWorkspace({ id: 'workspace:3' });
    expect(createWorkspace().id).toBe('workspace:4');
  });

  it('mints ids from a small host pool once one is installed', async () => {
    const reserve = minting(100);
    await installWorkspaceIdPool(reserve);
    expect(reserve).toHaveBeenCalledWith(4);
    expect(generateWorkspaceId()).toBe('workspace:100');
    expect(reserve).toHaveBeenCalledTimes(1);
    // Draining past the low-water mark tops the pool back up in the background.
    expect(createWorkspace().id).toBe('workspace:101');
    await Promise.resolve();
    expect(reserve).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenLastCalledWith(2);
  });

  it('keeps a quick run of creates ahead of the refill round trip', async () => {
    await installWorkspaceIdPool(minting(100));
    createWorkspace();
    createWorkspace();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A pool's worth of creates, faster than the next refill lands.
    expect(Array.from({ length: 4 }, () => createWorkspace().id)).toEqual(['workspace:102', 'workspace:103', 'workspace:104', 'workspace:105']);
  });

  it('a failed first reservation still creates opaque ids that resolve, and can recover', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await installWorkspaceIdPool(async () => { throw new Error('host down'); });
      const first = createWorkspace({ name: '7' });
      expect(first.id).toMatch(/^workspace:[0-9a-f-]{36}$/);
      expect(resolveWorkspaceRef(first.id)).toMatchObject({ ok: true, id: first.id });
      await installWorkspaceIdPool(minting(7));
      createWorkspace({ name: '7' });
      expect(resolveWorkspaceRef(first.id)).toMatchObject({ ok: true, id: first.id });
      expect(resolveWorkspaceRef('workspace:7')).toMatchObject({ ok: true, id: 'workspace:7' });
    } finally {
      error.mockRestore();
    }
  });

  it('resolves a Workspace by name, and refuses an ambiguous one', () => {
    renameWorkspace(DEFAULT_WORKSPACE_ID, 'build');
    createWorkspace({ id: 'workspace:2', name: 'agents' });
    expect(resolveWorkspaceRef('workspace-name:agents')).toMatchObject({ ok: true, id: 'workspace:2', name: 'agents' });
    expect(resolveWorkspaceRef('workspace-name:agents')).toMatchObject({ ok: true, id: 'workspace:2' });

    createWorkspace({ id: 'workspace:3', name: 'agents' });
    expect(resolveWorkspaceRef('workspace-name:agents')).toEqual({
      ok: false,
      message: 'workspace target \'workspace-name:agents\' matched multiple Workspaces: workspace:2 "agents", workspace:3 "agents"',
    });
    // A number is never read as a name, even when a Workspace is named for one.
    renameWorkspace('workspace:3', '1');
    expect(resolveWorkspaceRef('workspace:1')).toMatchObject({ ok: true, id: DEFAULT_WORKSPACE_ID });
    expect(resolveWorkspaceRef('workspace-name:1')).toMatchObject({ ok: true, id: 'workspace:3' });
  });
  it('matches literal names without trimming, and never falls back from an id', () => {
    createWorkspace({ id: 'workspace:2', name: ' 007 ' });
    expect(resolveWorkspaceRef('workspace-name: 007 ')).toMatchObject({ ok: true, id: 'workspace:2' });
    expect(resolveWorkspaceRef('workspace-name:007').ok).toBe(false);
    expect(resolveWorkspaceRef('workspace:007').ok).toBe(false);
    expect(resolveWorkspaceRef('007').ok).toBe(false);
  });

});

describe('the sidebar', () => {
  const ids = () => getWorkspacesSnapshot().workspaces.map((w) => w.id);
  const view = () => {
    const { activeId, mainId, sidebar } = getWorkspacesSnapshot();
    return { activeId, mainId, sidebar };
  };

  /** `workspace:1`..`workspace:<n>`, with `main` in the main area. */
  function workspaces(n: number, main = 'ws-1') {
    resetWorkspaceIdPool();
    setWorkspaces({
      workspaces: Array.from({ length: n }, (_, i) => ({ id: `ws-${i + 1}`, name: `W${i + 1}`, nameIsAuto: false })),
      activeId: main,
    });
  }

  beforeEach(() => workspaces(3));

  it('pins the main Workspace first and expanded, the main area showing its neighbor and the keyboard staying in it', () => {
    setActiveWorkspace('ws-2');
    expect(pinSidebar('ws-2')).toBe(true);
    expect(ids()).toEqual(['ws-2', 'ws-1', 'ws-3']);
    expect(view()).toEqual({ activeId: 'ws-2', mainId: 'ws-3', sidebar: { id: 'ws-2', collapsed: false } });
    expect(isWorkspaceShown('ws-2')).toBe(true);
    expect(isWorkspaceShown('ws-3')).toBe(true);
    expect(isWorkspaceShown('ws-1')).toBe(false);
  });

  it('pinning the last main Workspace shows the previous one', () => {
    setActiveWorkspace('ws-3');
    pinSidebar('ws-3');
    expect(view()).toMatchObject({ activeId: 'ws-3', mainId: 'ws-2' });
  });

  it('pinning another Workspace leaves the main area and the keyboard where they are', () => {
    pinSidebar('ws-3');
    expect(ids()).toEqual(['ws-3', 'ws-1', 'ws-2']);
    expect(view()).toEqual({ activeId: 'ws-1', mainId: 'ws-1', sidebar: { id: 'ws-3', collapsed: false } });
  });

  it('stores a width that collapse, expand, and activation keep', () => {
    pinSidebar('ws-3');
    expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'ws-3', collapsed: false });
    expect(setSidebarWidth(420)).toBe(true);
    expect(setSidebarWidth(420)).toBe(false);
    setSidebarCollapsed(true);
    expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'ws-3', collapsed: true, width: 420 });
    setActiveWorkspace('ws-3');
    expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'ws-3', collapsed: false, width: 420 });
    setSidebarCollapsed(true);
    setSidebarCollapsed(false);
    expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'ws-3', collapsed: false, width: 420 });
    unpinSidebar();
    expect(setSidebarWidth(300)).toBe(false);
  });

  it('refuses a second sidebar and the only Workspace', () => {
    pinSidebar('ws-2');
    expect(pinSidebar('ws-3')).toBe(false);
    expect(getWorkspacesSnapshot().sidebar?.id).toBe('ws-2');
    workspaces(1);
    expect(pinSidebar('ws-1')).toBe(false);
    expect(getWorkspacesSnapshot().sidebar).toBeNull();
  });

  it('setActiveWorkspace expands the sidebar and gives it the keyboard, or shows any other in the main area', () => {
    pinSidebar('ws-2');
    setSidebarCollapsed(true);
    setActiveWorkspace('ws-2');
    expect(view()).toEqual({ activeId: 'ws-2', mainId: 'ws-1', sidebar: { id: 'ws-2', collapsed: false } });
    setActiveWorkspace('ws-3');
    expect(view()).toEqual({ activeId: 'ws-3', mainId: 'ws-3', sidebar: { id: 'ws-2', collapsed: false } });
  });

  it('collapsing hands the keyboard to the main Workspace, and expanding takes it back', () => {
    setActiveWorkspace('ws-2');
    pinSidebar('ws-2');
    expect(setSidebarCollapsed(true)).toBe(true);
    expect(view()).toEqual({ activeId: 'ws-3', mainId: 'ws-3', sidebar: { id: 'ws-2', collapsed: true } });
    expect(isWorkspaceShown('ws-2')).toBe(false);
    expect(setSidebarCollapsed(true)).toBe(false);
    expect(setSidebarCollapsed(false)).toBe(true);
    expect(view()).toEqual({ activeId: 'ws-2', mainId: 'ws-3', sidebar: { id: 'ws-2', collapsed: false } });
  });

  it('collapsing a sidebar without the keyboard leaves it where it is', () => {
    pinSidebar('ws-3');
    setSidebarCollapsed(true);
    expect(view()).toMatchObject({ activeId: 'ws-1', mainId: 'ws-1' });
  });

  it('unpinning leaves an ordinary tab where it stands; one holding the keyboard takes the main area', () => {
    setActiveWorkspace('ws-2');
    pinSidebar('ws-2');
    expect(unpinSidebar()).toBe(true);
    expect(ids()).toEqual(['ws-2', 'ws-1', 'ws-3']);
    expect(view()).toEqual({ activeId: 'ws-2', mainId: 'ws-2', sidebar: null });
    expect(unpinSidebar()).toBe(false);
  });

  it('unpinning a sidebar without the keyboard leaves the main area unchanged', () => {
    pinSidebar('ws-2');
    setSidebarCollapsed(true);
    unpinSidebar();
    expect(view()).toEqual({ activeId: 'ws-1', mainId: 'ws-1', sidebar: null });
  });

  it('closing the main Workspace shows its neighbor, which takes the keyboard only from the closed one', () => {
    workspaces(4);
    pinSidebar('ws-4');
    expect(closeWorkspace('ws-1')).toBe(true);
    expect(view()).toMatchObject({ activeId: 'ws-2', mainId: 'ws-2' });
    // With the keyboard in the sidebar, the main area changes under it.
    setActiveWorkspace('ws-4');
    closeWorkspace('ws-2');
    expect(view()).toMatchObject({ activeId: 'ws-4', mainId: 'ws-3' });
  });

  it('replaces the last Workspace besides the sidebar, so a sidebar never shows alone', () => {
    workspaces(2);
    pinSidebar('ws-2');
    closeWorkspace('ws-1');
    const { workspaces: list, mainId, activeId, sidebar } = getWorkspacesSnapshot();
    expect(list).toHaveLength(2);
    expect(list[0].id).toBe('ws-2');
    expect(mainId).toBe(list[1].id);
    expect(mainId).not.toBe('ws-1');
    expect(activeId).toBe(mainId);
    expect(sidebar).toEqual({ id: 'ws-2', collapsed: false });
  });

  it('a sidebar closed with nothing else leaves no sidebar and the keyboard in the main area', () => {
    pinSidebar('ws-2');
    setActiveWorkspace('ws-2');
    closeWorkspace('ws-2');
    expect(view()).toEqual({ activeId: 'ws-1', mainId: 'ws-1', sidebar: null });
  });

  it('never moves the sidebar, and clamps every reorder behind it', () => {
    pinSidebar('ws-3');
    expect(moveWorkspace('ws-3', 2)).toBe(false);
    expect(moveWorkspace('ws-2', 0)).toBe(true);
    expect(ids()).toEqual(['ws-3', 'ws-2', 'ws-1']);
    expect(moveWorkspace('ws-2', -5)).toBe(false);
    // An arriving Workspace appends, and its slot clamps the same way.
    createWorkspace({ id: 'ws-4', activate: false });
    moveWorkspace('ws-4', 0);
    expect(ids()).toEqual(['ws-3', 'ws-4', 'ws-2', 'ws-1']);
  });

  it('creating a Workspace shows it in the main area beside the sidebar', () => {
    pinSidebar('ws-2');
    setActiveWorkspace('ws-2');
    createWorkspace({ id: 'ws-4' });
    expect(view()).toEqual({ activeId: 'ws-4', mainId: 'ws-4', sidebar: { id: 'ws-2', collapsed: false } });
  });

  it('restores a sidebar first in the list, with its main area and keyboard', () => {
    setWorkspaces({
      workspaces: [{ id: 'a', name: 'A', nameIsAuto: false }, { id: 'b', name: 'B', nameIsAuto: false }, { id: 'c', name: 'C', nameIsAuto: false }],
      activeId: 'c', mainId: 'a', sidebar: { id: 'c', collapsed: false },
    });
    expect(ids()).toEqual(['c', 'a', 'b']);
    expect(view()).toEqual({ activeId: 'c', mainId: 'a', sidebar: { id: 'c', collapsed: false } });
    expect(getMainWorkspaceId()).toBe('a');
    setWorkspaces({
      workspaces: [{ id: 'a', name: 'A', nameIsAuto: false }, { id: 'c', name: 'C', nameIsAuto: false }],
      activeId: 'a', sidebar: { id: 'c', collapsed: true, width: 280 },
    });
    expect(getWorkspacesSnapshot().sidebar).toEqual({ id: 'c', collapsed: true, width: 280 });
  });

  it('repairs a restored sidebar rather than rejecting it', () => {
    const list = [{ id: 'a', name: 'A', nameIsAuto: false }, { id: 'b', name: 'B', nameIsAuto: false }];
    // A sidebar naming a Workspace that is not there: none.
    setWorkspaces({ workspaces: list, activeId: 'b', mainId: 'gone', sidebar: { id: 'gone', collapsed: false } });
    expect(view()).toEqual({ activeId: 'b', mainId: 'b', sidebar: null });
    // A main area naming the sidebar, or nothing there, falls to the first other.
    setWorkspaces({ workspaces: list, activeId: 'b', mainId: 'b', sidebar: { id: 'b', collapsed: false } });
    expect(view()).toEqual({ activeId: 'b', mainId: 'a', sidebar: { id: 'b', collapsed: false } });
    // A collapsed sidebar never holds the keyboard.
    setWorkspaces({ workspaces: list, activeId: 'b', mainId: 'a', sidebar: { id: 'b', collapsed: true } });
    expect(view()).toEqual({ activeId: 'a', mainId: 'a', sidebar: { id: 'b', collapsed: true } });
    // The only Workspace is never a sidebar.
    setWorkspaces({ workspaces: [list[0]], activeId: 'a', sidebar: { id: 'a', collapsed: false } });
    expect(view()).toEqual({ activeId: 'a', mainId: 'a', sidebar: null });
  });
});
