/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleWorkspaceControl, listAllWorkspaceSurfaces, workspaceRows } from './workspace-control';
import { registerWallHandle, resetWallHandles, stubWallHandle, type WallHandle } from './wall-handles';
import type { DorControlRequest } from './use-dor-control';
import {
  createWorkspace,
  getWorkspacesSnapshot,
  renameWorkspace,
  resetWorkspaces,
  setWorkspacePinned,
} from '../../lib/workspace-store';
import { clearTerminalActivity, setTerminalActivity } from '../../lib/session-activity-store';
import { createAlertEpisode } from '../../lib/alert-episode';
import { resetWorkspaceSurfaces, setWorkspaceSurfaces } from '../../lib/workspace-surfaces';
import { resetWindowSessionAggregator, setWorkspaceTransferPending } from '../../lib/window-session-aggregator';
import { getWorkspaceUiSnapshot, requestConfirmation, resetWorkspaceUi } from '../../lib/workspace-ui-store';
import { setPlatform } from '../../lib/platform';
import * as auxTerminal from '../../lib/aux-terminal';
import type { AuxTerminal } from '../../lib/aux-terminal';
import type { OpenPort, PlatformAdapter } from '../../lib/platform/types';

const disposers: Array<() => void> = [];

function handleFor(workspaceId: string, overrides: Partial<WallHandle> = {}): WallHandle {
  const handle = stubWallHandle(workspaceId, overrides);
  disposers.push(registerWallHandle(handle));
  return handle;
}

function request(method: string, params: Record<string, unknown> = {}): DorControlRequest & { respond: ReturnType<typeof vi.fn> } {
  return {
    requestId: 'r1',
    method,
    params,
    respond: vi.fn(),
  } as unknown as DorControlRequest & { respond: ReturnType<typeof vi.fn> };
}

/** The `result` of a request that succeeded, else the failure's message. */
function answer(detail: { respond: ReturnType<typeof vi.fn> }): unknown {
  const [response] = detail.respond.mock.calls[0] ?? [];
  expect(response).toBeDefined();
  return response.ok ? response.result : response.error;
}

beforeEach(() => {
  resetWallHandles();
  resetWorkspaces();
  resetWorkspaceSurfaces();
  resetWindowSessionAggregator();
  clearTerminalActivity();
});

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.restoreAllMocks();
});

describe('workspace.list', () => {
  it('reports one row per Workspace with its union status', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    const second = createWorkspace({ id: 'workspace:2', name: 'build', activate: false }).id;
    setWorkspaceSurfaces(first, ['a']);
    setWorkspaceSurfaces(second, ['b', 'c']);
    setTerminalActivity('b', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
    setTerminalActivity('c', { todo: true });

    const detail = request('workspace.list');
    await handleWorkspaceControl(detail);

    expect(answer(detail)).toEqual({
      windowRef: 'window:1',
      workspaces: [
        { id: first, name: 'Workspace 1', auto: true, pinned: false, active: true, ringing: false, todo: false, count: 0 },
        { id: 'workspace:2', name: 'build', auto: false, pinned: false, active: false, ringing: true, todo: true, count: 2 },
      ],
    });
    expect(workspaceRows()).toHaveLength(2);
  });
});

describe('workspace mutation verbs', () => {
  it('creates in the background, so the user is not moved', async () => {
    const active = getWorkspacesSnapshot().activeId;
    const detail = request('workspace.new', { name: '  build  ' });
    await handleWorkspaceControl(detail);

    const created = getWorkspacesSnapshot().workspaces[1];
    expect(answer(detail)).toEqual({
      status: 'created',
      workspaceId: created.id,
      name: 'build',
    });
    expect(getWorkspacesSnapshot().activeId).toBe(active);
  });

  it('renames and switches by id or name', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });

    const renamed = request('workspace.rename', { workspace: 'workspace-name:build', name: 'agents' });
    await handleWorkspaceControl(renamed);
    expect(answer(renamed)).toEqual({
      status: 'renamed', workspaceId: 'workspace:2', name: 'agents',
    });

    const switched = request('workspace.switch', { workspace: 'workspace-name:agents' });
    await handleWorkspaceControl(switched);
    expect(answer(switched)).toMatchObject({ status: 'active', workspaceId: 'workspace:2' });
    expect(getWorkspacesSnapshot().activeId).toBe('workspace:2');
  });

  it('hands a name back to auto-naming with auto', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    const detail = request('workspace.rename', { workspace: 'workspace:2', auto: true });
    await handleWorkspaceControl(detail);
    expect(answer(detail)).toMatchObject({ status: 'renamed', workspaceId: 'workspace:2' });
    expect(getWorkspacesSnapshot().workspaces[1].nameIsAuto).toBe(true);
  });

  it('refuses an ambiguous name instead of picking, and lists the candidates', async () => {
    renameWorkspace(getWorkspacesSnapshot().workspaces[0].id, 'build');
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });

    const detail = request('workspace.switch', { workspace: 'workspace-name:build' });
    await handleWorkspaceControl(detail);

    expect(answer(detail)).toBe(
      'workspace target \'workspace-name:build\' matched multiple Workspaces: workspace:1 "build", workspace:2 "build"',
    );
  });

  it('requires a target and a name', async () => {
    const noTarget = request('workspace.rename', { name: 'x' });
    await handleWorkspaceControl(noTarget);
    expect(answer(noTarget)).toBe('workspace is required');

    const noName = request('workspace.rename', { workspace: 'workspace:1', name: '   ' });
    await handleWorkspaceControl(noName);
    expect(answer(noName)).toBe('name is required');
  });
});

describe('workspace.pin', () => {
  it('pins right and unpins, idempotently, reporting the pin in the listing', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });

    const pin = request('workspace.pin', { workspace: 'workspace:1', pinned: true });
    await handleWorkspaceControl(pin);
    expect(answer(pin)).toEqual({ status: 'pinned', workspaceId: first, name: 'Workspace 1' });
    expect(getWorkspacesSnapshot().workspaces.map((ws) => ws.id)).toEqual(['workspace:2', first]);
    expect(workspaceRows().map((row) => [row.id, row.pinned])).toEqual([['workspace:2', false], [first, true]]);

    const again = request('workspace.pin', { workspace: 'workspace-name:build', pinned: true });
    await handleWorkspaceControl(again);
    expect(answer(again)).toMatchObject({ status: 'pinned', workspaceId: 'workspace:2' });
    const unpin = request('workspace.pin', { workspace: 'workspace-name:build', pinned: false });
    await handleWorkspaceControl(unpin);
    expect(answer(unpin)).toMatchObject({ status: 'unpinned', workspaceId: 'workspace:2' });
    expect(workspaceRows().map((row) => [row.id, row.pinned])).toEqual([['workspace:2', false], [first, true]]);
  });

  it('refuses a pin or a rename while the Workspace transfers, leaving both as they were', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    setWorkspaceTransferPending('workspace:2', true);
    try {
      const pin = request('workspace.pin', { workspace: 'workspace-name:build', pinned: true });
      await handleWorkspaceControl(pin);
      expect(answer(pin)).toBe("workspace 'workspace:2' was not pinned: Workspace is transferring");
      expect(workspaceRows().find((row) => row.id === 'workspace:2')?.pinned).toBe(false);
      for (const params of [{ name: 'deploys' }, { auto: true }]) {
        const rename = request('workspace.rename', { workspace: 'workspace-name:build', ...params });
        await handleWorkspaceControl(rename);
        expect(answer(rename)).toBe("workspace 'workspace:2' was not renamed: Workspace is transferring");
      }
      expect(workspaceRows().find((row) => row.id === 'workspace:2')).toMatchObject({ name: 'build', auto: false });
    } finally {
      setWorkspaceTransferPending('workspace:2', false);
    }
  });

  it('requires a target and a boolean', async () => {
    const missing = request('workspace.pin', { pinned: true });
    await handleWorkspaceControl(missing);
    expect(answer(missing)).toBe('workspace is required');
    const noFlag = request('workspace.pin', { workspace: 'workspace:1' });
    await handleWorkspaceControl(noFlag);
    expect(answer(noFlag)).toBe('pinned is required');
  });
});

describe('workspace.move', () => {

  it('reorders within the Window without a host, and refuses a move between Windows there', async () => {
    const second = createWorkspace({ id: 'workspace:7', name: 'build', activate: false }).id;
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second);
    const reorder = request('workspace.move', { workspace: 'workspace:7', index: 0 });
    await handleWorkspaceControl(reorder);
    expect(answer(reorder)).toMatchObject({ status: 'moved', workspaceId: second });
    expect(getWorkspacesSnapshot().workspaces[0].id).toBe(second);

    setPlatform({} as unknown as PlatformAdapter);
    const across = request('workspace.move', { workspace: 'workspace:7', toWindow: 'window:ws-2' });
    await handleWorkspaceControl(across);
    expect(answer(across)).toMatch(/one window/);

    const neither = request('workspace.move', { workspace: 'workspace:7' });
    await handleWorkspaceControl(neither);
    expect(answer(neither)).toMatch(/needs a window, an index, or both/);
  });

  it('clamps --index within the Workspace\'s own group', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'workspace:7', name: 'build', activate: false });
    createWorkspace({ id: 'workspace:8', name: 'notes', pinned: true, activate: false });
    const move = request('workspace.move', { workspace: 'workspace:8', index: 0 });
    await handleWorkspaceControl(move);
    expect(answer(move)).toMatchObject({ status: 'moved' });
    expect(getWorkspacesSnapshot().workspaces.map((ws) => ws.id)).toEqual([first, 'workspace:7', 'workspace:8']);
  });

  it('refuses cross-window moves of dirty Tools even with the iframe destruction flag', async () => {
    const second = createWorkspace({ id: 'workspace:7', name: 'build', activate: false }).id;
    handleFor(second, { dirtyToolIds: () => ['editor'], iframeSurfaceIds: () => ['surface:4'] });
    const transferWorkspace = vi.fn(async () => {});
    setPlatform({ transferWorkspace } as unknown as PlatformAdapter);
    for (const dangerouslyDestroyIframePageState of [false, true]) {
      const move = request('workspace.move', { workspace: 'workspace:7', toWindow: 'new', dangerouslyDestroyIframePageState });
      await handleWorkspaceControl(move);
      expect(answer(move)).toMatch(/unsaved changes/);
    }
    expect(transferWorkspace).not.toHaveBeenCalled();
    const reorder = request('workspace.move', { workspace: 'workspace:7', index: 0 });
    await handleWorkspaceControl(reorder);
    expect(answer(reorder)).toMatchObject({ status: 'moved' });
  });

  it('refuses to move a Workspace holding iframes unless told to destroy their page state', async () => {
    const second = createWorkspace({ id: 'workspace:7', name: 'build', activate: false }).id;
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second, { iframeSurfaceIds: () => ['surface:4'] });
    const transferWorkspace = vi.fn(async () => {});
    setPlatform({ transferWorkspace } as unknown as PlatformAdapter);

    const refused = request('workspace.move', { workspace: 'workspace:7', toWindow: 'window:ws-2' });
    await handleWorkspaceControl(refused);
    expect(answer(refused)).toMatch(/1 iframe Surface\(s\).*surface:4.*--dangerously-destroy-iframe-page-state/);
    expect(transferWorkspace).not.toHaveBeenCalled();

    const forced = request('workspace.move', {
      workspace: 'workspace:7', toWindow: 'window:ws-2', dangerouslyDestroyIframePageState: true,
    });
    await handleWorkspaceControl(forced);
    expect(transferWorkspace).toHaveBeenCalledWith(second, 'ws-2', {});
    expect(answer(forced)).toMatchObject({ status: 'moved' });

    transferWorkspace.mockRejectedValueOnce(new Error('the host refused'));
    const failed = request('workspace.move', { workspace: 'workspace:7', toWindow: 'new', dangerouslyDestroyIframePageState: true });
    await handleWorkspaceControl(failed);
    expect(answer(failed)).toMatch(/was not moved: the host refused/);
  });

  it('carries --index to the target window rather than reordering here', async () => {
    const second = createWorkspace({ id: 'workspace:7', name: 'build', activate: false }).id;
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second);
    const transferWorkspace = vi.fn(async () => {});
    setPlatform({ transferWorkspace } as unknown as PlatformAdapter);

    const both = request('workspace.move', { workspace: 'workspace:7', toWindow: 'window:ws-2', index: 0 });
    await handleWorkspaceControl(both);
    expect(transferWorkspace).toHaveBeenCalledWith(second, 'ws-2', { index: 0 });
    expect(answer(both)).toMatchObject({ status: 'moved' });
    // The slot it names is the target's: this strip is not reordered on the way out.
    expect(getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id)[1]).toBe(second);
  });

  it('answers moved only once the target has adopted the Workspace, and the hand-back reason otherwise', async () => {
    const second = createWorkspace({ id: 'workspace:7', name: 'build', activate: false }).id;
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second);
    let adopt!: () => void;
    const transferWorkspace = vi.fn(() => new Promise<void>((resolve) => { adopt = resolve; }));
    setPlatform({ transferWorkspace } as unknown as PlatformAdapter);

    const pending = request('workspace.move', { workspace: 'workspace:7', toWindow: 'window:ws-2' });
    const running = handleWorkspaceControl(pending);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(transferWorkspace).toHaveBeenCalled();
    // The host took the hand-off; nothing is said until the target settles it.
    expect(pending.respond).not.toHaveBeenCalled();
    adopt();
    await running;
    expect(answer(pending)).toMatchObject({ status: 'moved' });

    transferWorkspace.mockRejectedValueOnce(new Error('the target window closed mid-arrival'));
    const handedBack = request('workspace.move', { workspace: 'workspace:7', toWindow: 'window:ws-2' });
    await handleWorkspaceControl(handedBack);
    expect(answer(handedBack)).toBe("workspace 'workspace:7' was not moved: the target window closed mid-arrival");
  });
});

describe('workspace.close', () => {
  it('refuses a Workspace holding work, and closes it with force', async () => {
    const second = createWorkspace({ id: 'workspace:2', name: 'build', activate: false }).id;
    const closeAll = vi.fn(async () => null);
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second, { needsCloseConfirmation: () => true, closeAll });

    const refused = request('workspace.close', { workspace: 'workspace:2' });
    await handleWorkspaceControl(refused);
    expect(answer(refused)).toBe(
      "workspace 'workspace:2' holds Surfaces Reopen cannot restore; pass --force to close it",
    );
    expect(closeAll).not.toHaveBeenCalled();
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);

    const forced = request('workspace.close', { workspace: 'workspace:2', force: true });
    await handleWorkspaceControl(forced);
    expect(answer(forced)).toEqual({
      status: 'closed', workspaceId: second, name: 'build',
    });
    expect(closeAll).toHaveBeenCalled();
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(1);
  });

  it('refuses running aux terminal work even with force, closing no member', async () => {
    const second = createWorkspace({ id: 'workspace:2', name: 'build', activate: false }).id;
    const closeAll = vi.fn(async () => null);
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second, { needsCloseConfirmation: () => true, closeAll, surfaceIds: () => ['surface:a', 'surface:b'] });
    vi.spyOn(auxTerminal, 'getAux').mockImplementation((id) =>
      id === 'surface:b' ? { id: 'surface:aux', parentId: 'surface:b' } as AuxTerminal : undefined);
    vi.spyOn(auxTerminal, 'auxHasWork').mockResolvedValue(true);

    const forced = request('workspace.close', { workspace: 'workspace:2', force: true });
    await handleWorkspaceControl(forced);
    expect(answer(forced)).toBe(
      "workspace 'workspace:2' was not closed: An aux terminal in this Workspace has running work. Stop it, then close the Workspace again.",
    );
    expect(closeAll).not.toHaveBeenCalled();
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);
  });

  it('refuses a pinned Workspace even with force', async () => {
    const second = createWorkspace({ id: 'workspace:2', name: 'build', activate: false }).id;
    const closeAll = vi.fn(async () => null);
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    handleFor(second, { needsCloseConfirmation: () => true, closeAll });
    setWorkspacePinned(second, true);

    for (const force of [false, true]) {
      const refused = request('workspace.close', { workspace: 'workspace-name:build', force });
      await handleWorkspaceControl(refused);
      expect(answer(refused)).toBe("workspace 'workspace:2' was not closed: workspace is pinned; unpin it to close");
    }
    expect(closeAll).not.toHaveBeenCalled();
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);
  });

  it('refuses a Workspace whose Wall never registered, rather than orphaning its Sessions', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    // The Wall is what walks the member Surfaces; without one, dropping the
    // Workspace would leave its PTYs running with nothing holding them.
    const detail = request('workspace.close', { workspace: 'workspace:2', force: true });
    await handleWorkspaceControl(detail);
    expect(answer(detail)).toBe("workspace 'workspace:2' is still mounting");
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(2);
  });

  it('closes and replaces the last Workspace', async () => {
    const only = getWorkspacesSnapshot().workspaces[0].id;
    handleFor(only);
    const detail = request('workspace.close', { workspace: 'workspace:1' });
    await handleWorkspaceControl(detail);
    expect(answer(detail)).toMatchObject({ status: 'closed', workspaceId: only });
    expect(getWorkspacesSnapshot().activeId).not.toBe(only);
    expect(getWorkspacesSnapshot().workspaces).toHaveLength(1);
  });

  it('refuses a second close while one is in flight', async () => {
    createWorkspace({ id: 'workspace:2', activate: false });
    createWorkspace({ id: 'workspace:3', activate: false });
    handleFor(getWorkspacesSnapshot().workspaces[0].id);
    let releaseFirst = () => {};
    handleFor('workspace:2', { closeAll: () => new Promise<string | null>((resolve) => { releaseFirst = () => resolve(null); }) });
    handleFor('workspace:3');

    const first = request('workspace.close', { workspace: 'workspace:2', force: true });
    const running = handleWorkspaceControl(first);
    // The first close has passed its Wall lookup and acquired the close lock.
    await Promise.resolve();

    const second = request('workspace.close', { workspace: 'workspace:3', force: true });
    await handleWorkspaceControl(second);
    expect(answer(second)).toBe("workspace 'workspace:3' was not closed: another Workspace is closing");

    releaseFirst();
    await running;
    expect(answer(first)).toMatchObject({ status: 'closed' });
  });
});

/** A Wall that answers `surface.list` with these Surfaces. */
function listing(surfaces: Array<Record<string, unknown>>) {
  return vi.fn((detail: DorControlRequest) => {
    detail.respond({
      ok: true,
      result: { surfaces, windowRef: 'window:1', layout: surfaces.map((surface) => surface.id).join(' | ') },
    });
  });
}

/** Terminal rows as a Wall reports them, `focused` on the first. */
function terminalRows(numbers: number[]): Array<Record<string, unknown>> {
  return numbers.map((n, index) => ({ id: `surface:${n}`, kind: 'terminal', focused: index === 0 }));
}

it.each([
  ['close', { workspace: 'workspace:2' }],
  ['move', { workspace: 'workspace:2', toWindow: 'new' }],
] as const)('answers a pending confirmation no as workspace.%s starts, even when it refuses', async (verb, params) => {
  createWorkspace({ id: 'workspace:2', activate: false });
  handleFor('workspace:2', { needsCloseConfirmation: () => true });
  setPlatform({} as unknown as PlatformAdapter);
  const confirmed = vi.fn();
  requestConfirmation({ id: 'workspace:2', char: 'q', answer: confirmed });
  const detail = request(`workspace.${verb}`, params);
  await handleWorkspaceControl(detail);
  expect(answer(detail)).toEqual(expect.any(String));
  expect(confirmed).toHaveBeenCalledExactlyOnceWith(false);
  expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
  resetWorkspaceUi();
});

it.each(['close', 'move'] as const)('refuses workspace.%s if a newer confirmation supersedes its Wall lookup', async verb => {
  createWorkspace({ id: 'workspace:2', activate: false });
  handleFor('workspace:2');
  const detail = request(`workspace.${verb}`, { workspace: 'workspace:2', toWindow: 'new', force: true });
  const pending = handleWorkspaceControl(detail);
  const newer = { id: 'workspace:2', char: 'q', answer: vi.fn() };
  requestConfirmation(newer);
  await pending;
  expect(answer(detail)).toContain('superseded');
  expect(getWorkspaceUiSnapshot().confirmation).toBe(newer);
  expect(newer.answer).not.toHaveBeenCalled();
  resetWorkspaceUi();
});

it('cancels pending consent even when a cross-Window move names an invalid Workspace', async () => {
  const answer = vi.fn();
  requestConfirmation({ id: 'workspace:2', char: 'q', answer });
  await handleWorkspaceControl(request('workspace.move', { workspace: 'missing', toWindow: 'new' }));
  expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  resetWorkspaceUi();
});

describe('surface.list --all', () => {
  it('tags every row with its Workspace and carries the directory, each Workspace with its layout', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    handleFor(first, { handleDorControl: listing(terminalRows([1])) });
    const second = listing(terminalRows([2, 3]));
    handleFor('workspace:2', { handleDorControl: second });

    const detail = request('surface.list', { scope: 'all' });
    await listAllWorkspaceSurfaces(detail);

    const result = answer(detail) as { surfaces: Array<{ id: string; workspaceId: string }>; workspaces: Array<{ layout?: string }> };
    expect(result.surfaces.map((surface) => [surface.workspaceId, surface.id])).toEqual([
      ['workspace:1', 'surface:1'],
      ['workspace:2', 'surface:2'],
      ['workspace:2', 'surface:3'],
    ]);
    expect(result.workspaces.map((row) => row.layout)).toEqual(['surface:1', 'surface:2 | surface:3']);
    // Each Wall is asked for its own Workspace: the caller's container target
    // is cleared, and a Wall has no scope of its own to read.
    expect(second.mock.calls[0][0].params).toEqual({ scope: 'all', includePorts: false, workspace: undefined });
  });

  it('marks only the active Workspace selection focused', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    // Every Wall marks its own selection; the Window has one focus, and it is
    // in the Workspace the user is looking at.
    createWorkspace({ id: 'workspace:2', name: 'build', activate: true });
    handleFor(first, { handleDorControl: listing(terminalRows([1, 2])) });
    handleFor('workspace:2', { handleDorControl: listing(terminalRows([3])) });

    const detail = request('surface.list', { scope: 'all' });
    await listAllWorkspaceSurfaces(detail);

    const result = answer(detail) as { surfaces: Array<{ id: string; workspaceId: string; focused: boolean }> };
    expect(result.surfaces.map((surface) => [surface.workspaceId, surface.id, surface.focused])).toEqual([
      ['workspace:1', 'surface:1', false],
      ['workspace:1', 'surface:2', false],
      ['workspace:2', 'surface:3', true],
    ]);
  });

  it('scans every Workspace terminal in one batched call, never per Wall', async () => {
    const first = getWorkspacesSnapshot().workspaces[0].id;
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    const port = (value: number): OpenPort => ({ protocol: 'tcp', family: 'IPv4', address: '127.0.0.1', port: value, pid: 1 });
    const getOpenPortsMany = vi.fn(async (ids: string[]) => Object.fromEntries(
      ids.map((id, index) => [id, [port(5000 + index)]]),
    ));
    const getOpenPorts = vi.fn(async () => []);
    setPlatform({ getOpenPorts, getOpenPortsMany } as unknown as PlatformAdapter);
    const firstWall = listing(terminalRows([1]));
    handleFor(first, { handleDorControl: firstWall });
    handleFor('workspace:2', { handleDorControl: listing(terminalRows([2, 3])) });

    const detail = request('surface.list', { scope: 'all', includePorts: true });
    await listAllWorkspaceSurfaces(detail);

    // One scan for the whole Window, not one per Workspace and not one per row.
    expect(getOpenPortsMany).toHaveBeenCalledTimes(1);
    expect(getOpenPortsMany).toHaveBeenCalledWith(['surface:1', 'surface:2', 'surface:3']);
    expect(getOpenPorts).not.toHaveBeenCalled();
    // The Walls are asked for rows only: a forwarded `includePorts` would be N
    // scans again.
    expect(firstWall.mock.calls[0][0].params).toMatchObject({ includePorts: false });
    const result = answer(detail) as { surfaces: Array<{ ports: Array<{ port: number }> }> };
    expect(result.surfaces.map((surface) => surface.ports[0].port)).toEqual([5000, 5001, 5002]);
  });

  it('fails the listing when a Workspace Wall never registers', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    handleFor(getWorkspacesSnapshot().workspaces[0].id, { handleDorControl: listing([]) });
    // No Wall for `workspace:2`: a Workspace missing from the answer would read as a
    // Workspace holding nothing, so the whole listing fails instead.
    const detail = request('surface.list', { scope: 'all' });
    await listAllWorkspaceSurfaces(detail);
    expect(answer(detail)).toBe("workspace 'workspace:2' is still mounting");
  });

  it('fails the whole listing when one Workspace cannot answer', async () => {
    createWorkspace({ id: 'workspace:2', name: 'build', activate: false });
    handleFor(getWorkspacesSnapshot().workspaces[0].id, { handleDorControl: listing([]) });
    handleFor('workspace:2', { handleDorControl: () => { throw new Error('boom'); } });

    const detail = request('surface.list', { scope: 'all' });
    await listAllWorkspaceSurfaces(detail);
    expect(answer(detail)).toBe('workspace:2: boom');
  });
});
