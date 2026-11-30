/**
 * The Workspace close verb's guards (`docs/specs/layout.md` → "Workspaces").
 * The composed behavior — real Walls, real Surfaces — is in
 * `WorkspaceWindow.test.tsx`; this pins what the verb refuses.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  closeWorkspaceWithSurfaces,
  enterWorkspace,
  nameWorkspace,
  PINNED_CLOSE_REFUSAL,
  pinWorkspace,
  requestWorkspaceClose,
  requestWorkspaceRename,
} from './workspace-lifecycle';
import { setWorkspaceTransferPending } from '../../lib/window-session-aggregator';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { _resetLabsSettingsForTesting, setDelayedKillSetting } from '../../lib/labs-settings';
import { _resetPendingKillsForTesting, finalizePendingKill, getPendingKills, pendingKillKey } from '../../lib/pending-kills';
import * as auxTerminal from '../../lib/aux-terminal';
import type { AuxTerminal } from '../../lib/aux-terminal';
import { registerWallHandle, resetWallHandles, stubWallHandle, type WallHandle } from './wall-handles';
import { cancelPendingConfirmation, getWorkspaceUiSnapshot, requestConfirmation, resetWorkspaceUi, setRenamingWorkspace } from '../../lib/workspace-ui-store';
import {
  closeWorkspace,
  createWorkspace,
  getActiveWorkspaceId,
  getWorkspacesSnapshot,
  resetWorkspaces,
  setActiveWorkspace,
  setWorkspacePinned,
} from '../../lib/workspace-store';
import { getToolDirty, recordToolDirty, resetToolDirty } from '../../lib/tool-dirty-store';
import { recordToolAnnounce, resetToolAnnounces } from '../../lib/tool-announce-store';
import { cancelEditorClose, decideEditorClose, getEditorClosePrompt, UNSAVED_TOOL_REFUSAL } from '../../lib/tool-editor';

function handleFor(workspaceId: string, overrides: Partial<WallHandle> = {}): WallHandle {
  const handle = stubWallHandle(workspaceId, overrides);
  registerWallHandle(handle);
  return handle;
}

const ids = () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id);

beforeEach(() => {
  resetWorkspaces();
  resetWorkspaceUi();
  resetWallHandles();
});

afterEach(() => {
  cancelEditorClose();
  resetToolDirty();
  vi.restoreAllMocks();
});

describe('closeWorkspaceWithSurfaces', () => {
  it('closes the last Workspace before creating its replacement', async () => {
    const [only] = ids();
    const closeAll = vi.fn(async () => null);
    handleFor(only, { closeAll });

    expect(await closeWorkspaceWithSurfaces(only)).toBeNull();
    expect(closeAll).toHaveBeenCalled();
    expect(ids()).toHaveLength(1);
    expect(ids()).not.toContain(only);
  });

  it('asks every member that announced state once, before its question, and refuses one that answers dirty', async () => {
    const [only] = ids();
    const closeAll = vi.fn(async () => null);
    handleFor(only, { closeAll, surfaceIds: () => ['a', 'b'], dirtyToolIds: () => ['a', 'b'].filter(id => getToolDirty(id) === true) });
    const saveTool = vi.fn(async ({ id }: { id: string; kind: string }) => id === 'a' ? { saved: false as const, error: 'unsaved', dirty: true } : { saved: true as const });
    setPlatform(Object.assign(new FakePtyAdapter(), { saveTool }));
    for (const id of ['a', 'b']) {
      recordToolAnnounce(id, { port: 5173, save: '/t/save', state: '/t/state', name: null, key: null, dehydrate: false, persist: null });
      recordToolDirty(id, false);
    }
    try {
      expect(await closeWorkspaceWithSurfaces(only, 'silent')).toBe(UNSAVED_TOOL_REFUSAL);
      expect(saveTool.mock.calls.map(([request]) => [request.id, request.kind])).toEqual([['a', 'state'], ['b', 'state']]);
      expect(closeAll).not.toHaveBeenCalled();
    } finally { resetToolAnnounces(); }
  });

  it('asks once for every dirty Tool before closing any Surface; a command close refuses', async () => {
    const [only] = ids();
    const closeAll = vi.fn(async () => null);
    handleFor(only, { closeAll, dirtyToolIds: () => ['a', 'b'] });
    recordToolDirty('a', true);
    recordToolDirty('b', true);

    expect(await closeWorkspaceWithSurfaces(only, 'silent')).toBe(UNSAVED_TOOL_REFUSAL);
    expect(getEditorClosePrompt()).toBeNull();
    const cancelled = closeWorkspaceWithSurfaces(only);
    expect(getEditorClosePrompt()?.items.map((item) => item.id)).toEqual(['a', 'b']);
    await decideEditorClose('cancel');
    expect(await cancelled).toBe(UNSAVED_TOOL_REFUSAL);
    expect(closeAll).not.toHaveBeenCalled();

    const discarded = closeWorkspaceWithSurfaces(only);
    await decideEditorClose('discard');
    expect(await discarded).toBeNull();
    expect(closeAll).toHaveBeenCalledWith(['a', 'b']);
  });

  it('abandons a close awaiting dirty-editor consent when a newer move starts', async () => {
    const [only] = ids();
    const closeAll = vi.fn(async () => null);
    handleFor(only, { closeAll, dirtyToolIds: () => ['editor'] });
    recordToolDirty('editor', true);
    const pending = closeWorkspaceWithSurfaces(only);
    expect(getEditorClosePrompt()).not.toBeNull();
    cancelPendingConfirmation();
    await decideEditorClose('discard');
    expect(await pending).toContain('superseded');
    expect(closeAll).not.toHaveBeenCalled();
    expect(ids()).toContain(only);
  });

  it('refuses a second close while one is in flight, so both Walls cannot empty', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    let releaseFirst!: () => void;
    const firstClosed = new Promise<void>((resolve) => { releaseFirst = resolve; });
    handleFor(first, { closeAll: async () => { await firstClosed; return null; } });
    const secondCloseAll = vi.fn(async () => null);
    handleFor('workspace:2', { closeAll: secondCloseAll });

    const firstClose = closeWorkspaceWithSurfaces(first);
    expect(await closeWorkspaceWithSurfaces('workspace:2')).toBe('another Workspace is closing');
    expect(secondCloseAll).not.toHaveBeenCalled();
    // The verb the strip and the keys share takes the same lock.
    requestWorkspaceClose('workspace:2');
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();

    releaseFirst();
    expect(await firstClose).toBeNull();
    expect(ids()).toEqual(['workspace:2']);
  });

  it('replaces the last Workspace even when a sibling disappears during closure', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    // A sibling disappears while this close is walking its Surfaces.
    handleFor('workspace:2', {
      closeAll: async () => { closeWorkspace(first); return null; },
    });

    expect(await closeWorkspaceWithSurfaces('workspace:2')).toBeNull();
    expect(ids()).toHaveLength(1);
    expect(ids()).not.toContain('workspace:2');
  });

  it('refuses a Workspace with no registered Wall instead of closing past its Sessions', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2', activate: false });
    // No `handleFor('workspace:2')`: nothing would walk its member Surfaces, so
    // removing the Workspace would leave them running and unreachable. The
    // wording is the router's, so a `dor` caller reads one refusal either way.
    expect(await closeWorkspaceWithSurfaces('workspace:2', 'silent')).toBe("workspace 'workspace:2' is still mounting");
    expect(ids()).toEqual([first, 'workspace:2']);
  });

  it('drops the strip UI state with the Workspace, so a stranded rename cannot hold the keyboard lease', async () => {
    createWorkspace({ id: 'workspace:2' });
    handleFor('workspace:2', { closeAll: async () => null });
    // The rename editor is open on the Workspace being closed: nothing unmounts
    // it through `blur`, so the verb itself has to clear it.
    setRenamingWorkspace('workspace:2');
    const answer = vi.fn();
    requestConfirmation({ id: 'workspace:2', char: 'a', answer });

    expect(await closeWorkspaceWithSurfaces('workspace:2')).toBeNull();
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
    expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
  });

  it('refuses running aux terminal work before closing any member, saying so only to a gesture', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    const closeAll = vi.fn(async () => null);
    const revealRefusal = vi.fn();
    handleFor('workspace:2', { closeAll, revealRefusal, surfaceIds: () => ['surface:a', 'surface:b'] });
    // Both members have an aux terminal; only the second's is busy.
    vi.spyOn(auxTerminal, 'getAux').mockImplementation((id) => ({ id: `aux:${id}`, parentId: id }) as AuxTerminal);
    let secondProbe: () => Promise<boolean> = async () => true;
    vi.spyOn(auxTerminal, 'auxHasWork').mockImplementation((aux) =>
      aux.parentId === 'surface:b' ? secondProbe() : Promise.resolve(false));

    const refusal = 'An aux terminal in this Workspace has running work. Stop it, then close the Workspace again.';
    expect(await closeWorkspaceWithSurfaces('workspace:2', 'silent')).toBe(refusal);
    expect(revealRefusal).not.toHaveBeenCalled();
    // An aux terminal that cannot be inspected refuses as a busy one does, and a
    // gesture reveals the member whose aux terminal refused.
    secondProbe = async () => { throw new Error('no host'); };
    expect(await closeWorkspaceWithSurfaces('workspace:2')).toBe(refusal);
    expect(revealRefusal).toHaveBeenCalledExactlyOnceWith('surface:b', refusal);
    expect(closeAll).not.toHaveBeenCalled();
    expect(ids()).toEqual([first, 'workspace:2']);
  });
});

describe('requestWorkspaceClose', () => {
  it('waits out the Wall registration gap, then closes rather than refusing unseen', async () => {
    vi.useFakeTimers();
    try {
      const [first] = ids();
      createWorkspace({ id: 'workspace:2' });
      // The strip's `×` right after a create: the Workspace is in the store,
      // its Wall is one passive effect away. A gesture has nobody to hand a
      // refusal to, so it waits like the `dor` path instead.
      requestWorkspaceClose('workspace:2');
      expect(ids()).toEqual([first, 'workspace:2']);
      const closeAll = vi.fn(async () => null);
      handleFor('workspace:2', { closeAll });

      await vi.advanceTimersByTimeAsync(0);
      expect(closeAll).toHaveBeenCalled();
      expect(ids()).toEqual([first]);
      expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('raises the confirmation once the registered Wall reports work', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    handleFor('workspace:2', { needsCloseConfirmation: () => true });
    requestWorkspaceClose('workspace:2');
    await Promise.resolve();
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe('workspace:2');
    expect(ids()).toEqual([first, 'workspace:2']);
  });

  it('restores a pending Workspace whose aux terminal started work, closing no member', async () => {
    const fake = new FakePtyAdapter();
    Object.assign(fake, { offersLabs: true });
    setPlatform(fake);
    setDelayedKillSetting(true);
    onTestFinished(() => { _resetLabsSettingsForTesting(); _resetPendingKillsForTesting(); });
    createWorkspace({ id: 'workspace:2' });
    const closeAll = vi.fn(async () => null);
    handleFor('workspace:2', { closeAll, needsCloseConfirmation: () => true, surfaceIds: () => ['surface:a'] });
    vi.spyOn(auxTerminal, 'getAux').mockReturnValue({ id: 'surface:aux', parentId: 'surface:a' } as AuxTerminal);
    // Idle when the close is pended, busy by the time its countdown ends.
    vi.spyOn(auxTerminal, 'auxHasWork').mockResolvedValueOnce(false).mockResolvedValue(true);
    requestWorkspaceClose('workspace:2');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getPendingKills().map((kill) => kill.id)).toEqual(['workspace:2']);
    expect(ids()).not.toContain('workspace:2');

    finalizePendingKill(pendingKillKey('workspace', 'workspace:2'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(closeAll).not.toHaveBeenCalled();
    expect(ids()).toContain('workspace:2');
  });

  it('raises nothing when a newer question arrives while it probes aux terminal work', async () => {
    const fake = new FakePtyAdapter();
    Object.assign(fake, { offersLabs: true });
    setPlatform(fake);
    setDelayedKillSetting(true);
    onTestFinished(() => _resetLabsSettingsForTesting());
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    handleFor('workspace:2', { needsCloseConfirmation: () => true, surfaceIds: () => ['surface:a'] });
    vi.spyOn(auxTerminal, 'getAux').mockReturnValue({ id: 'surface:aux', parentId: 'surface:a' } as AuxTerminal);
    let finishProbe!: (busy: boolean) => void;
    vi.spyOn(auxTerminal, 'auxHasWork').mockReturnValue(new Promise((resolve) => { finishProbe = resolve; }));
    requestWorkspaceClose('workspace:2');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(auxTerminal.auxHasWork).toHaveBeenCalled();

    const answer = vi.fn();
    requestConfirmation({ id: first, char: 'x', answer });
    finishProbe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getWorkspaceUiSnapshot().confirmation?.id).toBe(first);
    expect(answer).not.toHaveBeenCalled();
  });
});

it('preserves another Workspace’s rename and close confirmation when closing a sibling', async () => {
  const [first] = ids();
  createWorkspace({ id: 'workspace:2' });
  const answer = vi.fn();
  // A confirmation raised while the close walks its Surfaces is a newer question.
  handleFor('workspace:2', { closeAll: async () => { requestConfirmation({ id: first, char: 'x', answer }); return null; } });
  setRenamingWorkspace(first);
  expect(await closeWorkspaceWithSurfaces('workspace:2')).toBeNull();
  expect(getWorkspaceUiSnapshot()).toMatchObject({ renamingId: first, confirmation: { id: first, char: 'x' } });
  expect(answer).not.toHaveBeenCalled();
});

it('answers a pending confirmation no when a close is requested', () => {
  createWorkspace({ id: 'workspace:2' });
  const answer = vi.fn();
  requestConfirmation({ id: 'workspace:2', char: 'a', answer });
  requestWorkspaceClose('workspace:2');
  expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
});

describe('a pinned Workspace', () => {
  afterEach(() => _resetLabsSettingsForTesting());

  it('refuses every close verb, a silent one included, without touching a Surface', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    const closeAll = vi.fn(async () => null);
    handleFor('workspace:2', { closeAll });
    setWorkspacePinned('workspace:2', true);

    expect(await closeWorkspaceWithSurfaces('workspace:2')).toBe(PINNED_CLOSE_REFUSAL);
    expect(await closeWorkspaceWithSurfaces('workspace:2', 'silent')).toBe(PINNED_CLOSE_REFUSAL);
    requestWorkspaceClose('workspace:2');
    await Promise.resolve();
    expect(closeAll).not.toHaveBeenCalled();
    expect(ids()).toEqual([first, 'workspace:2']);

    // Unpinned, the same gesture closes it.
    setWorkspacePinned('workspace:2', false);
    requestWorkspaceClose('workspace:2');
    await vi.waitFor(() => expect(ids()).toEqual([first]));
  });

  it('asks nothing itself, and answers a pending question no as any refused close does', async () => {
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    handleFor('workspace:2', { needsCloseConfirmation: () => true });
    setWorkspacePinned('workspace:2', true);
    const answer = vi.fn();
    requestConfirmation({ id: first, char: 'a', answer });
    requestWorkspaceClose('workspace:2');
    await Promise.resolve();
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('pinning supersedes a close already asking, and the transfer freezes the pin', async () => {
    createWorkspace({ id: 'workspace:2' });
    handleFor('workspace:2', { needsCloseConfirmation: () => true });
    requestWorkspaceClose('workspace:2');
    await Promise.resolve();
    const question = getWorkspaceUiSnapshot().confirmation!;
    expect(question.id).toBe('workspace:2');
    expect(pinWorkspace('workspace:2', true)).toBeNull();
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();

    setWorkspaceTransferPending('workspace:2', true);
    try {
      expect(pinWorkspace('workspace:2', false)).toBe('Workspace is transferring');
      expect(nameWorkspace('workspace:2', 'Renamed')).toBe('Workspace is transferring');
      requestWorkspaceRename('workspace:2');
      expect(getWorkspaceUiSnapshot().renamingId).toBeNull();
      expect(getWorkspacesSnapshot().workspaces.find((ws) => ws.id === 'workspace:2')).toMatchObject({ pinned: true, name: 'Workspace 2' });
    } finally {
      setWorkspaceTransferPending('workspace:2', false);
    }
  });

  it('never becomes a Labs pending kill', async () => {
    const fake = new FakePtyAdapter();
    Object.assign(fake, { offersLabs: true });
    setPlatform(fake);
    setDelayedKillSetting(true);
    const [first] = ids();
    createWorkspace({ id: 'workspace:2' });
    handleFor('workspace:2', { needsCloseConfirmation: () => true });
    // Pinned while the gesture waits out the Wall's registration gap.
    requestWorkspaceClose('workspace:2');
    setWorkspacePinned('workspace:2', true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getPendingKills()).toEqual([]);
    expect(ids()).toEqual([first, 'workspace:2']);
    expect(getWorkspaceUiSnapshot().confirmation).toBeNull();
  });

});

describe('enterWorkspace', () => {
  it.each([false, true])('waits for the new Wall and respects navigation away: %s', async navigatedAway => {
    vi.useFakeTimers();
    try {
      const first = getActiveWorkspaceId();
      createWorkspace({ id: 'ws-new' });
      const entering = enterWorkspace('ws-new');
      if (navigatedAway) setActiveWorkspace(first);
      const enterSelectedPane = vi.fn();
      handleFor('ws-new', { enterSelectedPane });
      await vi.advanceTimersByTimeAsync(0);
      await entering;
      expect(enterSelectedPane).toHaveBeenCalledTimes(navigatedAway ? 0 : 1);
      expect(getActiveWorkspaceId()).toBe(navigatedAway ? first : 'ws-new');
    } finally {
      vi.useRealTimers();
    }
  });
});
