import { randomKillChar } from '../KillConfirm';
import { flushSync } from 'react-dom';
import { awaitWallHandle, mountingRefusal } from './dor-control-shared';
import { getWallHandle } from './wall-handles';
import { isReplaceableShell } from './close-kind';
import { forgetWorkspaceSession, isWorkspaceTransferPending } from '../../lib/window-session-aggregator';
import { cancelPendingConfirmation, dismissWorkspaceUi, getWorkspaceUiSnapshot, openWorkspaceMenu, requestConfirmation, setRenamingWorkspace, type WorkspaceConfirmation } from '../../lib/workspace-ui-store';
import { closeWorkspace, createWorkspace, getActiveWorkspaceId, getMainWorkspaceId, getWorkspace, getWorkspacesSnapshot, isSidebarWorkspace, moveWorkspace, pinSidebar, renameWorkspace, resumeAutoWorkspaceName, setActiveWorkspace, setSidebarCollapsed, unpinSidebar } from '../../lib/workspace-store';
import { addPendingKill, getPendingKills, isOwnPendingKill } from '../../lib/pending-kills';
import { getAux, auxHasWork } from '../../lib/aux-terminal';
import { isDelayedKillEnabled } from '../../lib/labs-settings';
import { workspaceRecord, type PersistedSession, type WorkspaceId } from '../../lib/session-types';
import { pushReopenRecord, type WorkspaceReopenRecord } from '../../lib/reopen-stack';
import type { WorkspaceCloseMode } from './wall-types';
import { confirmToolEditorsClose, UNSAVED_TOOL_REFUSAL } from '../../lib/tool-editor';

/**
 * The Workspace close, rename, and sidebar verbs, outside any component: the
 * strip's buttons and `dor workspace` take the same route
 * (`docs/specs/layout.md` → "Workspaces"). The strip renders the confirmation
 * these open; it decides nothing.
 */

/** Whether closing this Workspace asks first: any member is one whose own
 *  close would ask (`docs/specs/layout.md` → "Workspace lifecycle"). */
export function workspaceNeedsCloseConfirmation(id: WorkspaceId): boolean {
  return getWallHandle(id)?.needsCloseConfirmation() ?? false;
}

/** A click on `+` waits for the fresh Wall before focusing its terminal. */
export async function enterWorkspace(id: WorkspaceId): Promise<void> {
  setActiveWorkspace(id);
  const handle = await awaitWallHandle(id);
  if (getActiveWorkspaceId() === id) handle?.enterSelectedPane();
}

/**
 * Keyboard Enter on an inactive tab: activate it in command mode with the ring
 * still on its tab, as a click leaves the user in command mode. Activation never
 * waits on the Wall, as a click does not; selecting in the same tick keeps the
 * ring from gliding to the Wall's pane first.
 */
export async function activateWorkspaceTab(id: WorkspaceId): Promise<void> {
  const handle = getWallHandle(id);
  handle?.selectWorkspaceTab();
  setActiveWorkspace(id);
  if (handle) return;
  // A Wall still registering selects its tab once it does, unless the user
  // has moved to another Workspace in the meantime.
  const late = await awaitWallHandle(id);
  if (getActiveWorkspaceId() === id) late?.selectWorkspaceTab();
}

const CLOSE_IN_FLIGHT_REFUSAL = 'another Workspace is closing';
/** Why a Workspace close kills nothing: a member's aux terminal has running work,
 *  or could not be inspected. */
const AUX_WORK_REFUSAL = 'An aux terminal in this Workspace has running work. Stop it, then close the Workspace again.';
const TRANSFERRING_REFUSAL = 'Workspace is transferring';
/** Why the sidebar stays open: only its Window's close takes it
 *  (`docs/specs/layout.md` → "Sidebar"). */
const SIDEBAR_CLOSE_REFUSAL = 'Workspace is the sidebar; unpin it to close it';
const SIDEBAR_MOVE_REFUSAL = 'Workspace is the sidebar; unpin it to move it';
export const ONLY_WORKSPACE_REFUSAL = 'The only Workspace in this window';

/** Serialize closure and successor selection across the Window. */
let closeInFlight = false;

/** Why this Workspace cannot start closing now, or null: every close verb and
 *  the tab menu's Close ask this one question. */
export function workspaceCloseRefusal(id: WorkspaceId): string | null {
  return isSidebarWorkspace(id) ? SIDEBAR_CLOSE_REFUSAL : workspaceBusyRefusal(id);
}

/** Why the Workspace is busy: in flight to another Window, or a close runs. */
function workspaceBusyRefusal(id: WorkspaceId): string | null {
  if (isWorkspaceTransferPending(id)) return TRANSFERRING_REFUSAL;
  if (closeInFlight) return CLOSE_IN_FLIGHT_REFUSAL;
  return null;
}

/** Why this Workspace cannot be reordered or leave the Window, or null. */
export function workspaceMoveRefusal(id: WorkspaceId): string | null {
  return isSidebarWorkspace(id) ? SIDEBAR_MOVE_REFUSAL : null;
}

/** Why the Workspace cannot be pinned as the sidebar, or unpinned if it is
 *  the sidebar, now, or null. */
export function workspaceSidebarRefusal(id: WorkspaceId): string | null {
  const busy = workspaceBusyRefusal(id);
  if (busy || isSidebarWorkspace(id)) return busy;
  const { sidebar, workspaces } = getWorkspacesSnapshot();
  if (sidebar && sidebar.id !== id) return `${getWorkspace(sidebar.id)?.name ?? sidebar.id} is the sidebar`;
  if (workspaces.length < 2) return ONLY_WORKSPACE_REFUSAL;
  return null;
}

/**
 * Pin a Workspace as the Window's sidebar, or unpin the sidebar: the tab
 * menu's row. Resolves the refusal's message, else null.
 */
export function toggleSidebarPin(id: WorkspaceId): string | null {
  // Supersedes a close's question or preparation, as a close or move does.
  cancelPendingConfirmation();
  const refused = workspaceSidebarRefusal(id);
  if (refused) return refused;
  if (isSidebarWorkspace(id)) unpinSidebar();
  else pinSidebar(id);
  return null;
}

/** Collapse or expand the sidebar, the keyboard going with it: its tab's
 *  toggle and the sidebar chord. With none pinned, says how to pin one. */
export function toggleSidebar(): void {
  const { sidebar } = getWorkspacesSnapshot();
  if (sidebar) setSidebarCollapsed(!sidebar.collapsed);
  else getWallHandle(getActiveWorkspaceId())?.showNotice('Pin a Workspace as the sidebar from its tab menu');
}

/** Why a Workspace's name cannot change now, or null: one in flight to
 *  another Window carries the name it had when the move began. */
export function workspaceRenameRefusal(id: WorkspaceId): string | null {
  return isWorkspaceTransferPending(id) ? TRANSFERRING_REFUSAL : null;
}

/**
 * Close every member Surface through the closure coordinator, then drop the
 * Workspace itself. Resolves the first refusal's message with the Workspace left
 * open, or null once it is gone. An aux terminal with running work, or one that cannot
 * be inspected, refuses before any member closes; only a refusal that arises
 * during the close itself leaves the members ahead of it closed and recorded
 * nowhere for reopen. Membership is cleared by the Wall's own unmount.
 *
 * `mode` is `prompt` for a user gesture, `silent` for `dor workspace close`.
 * `record: false` leaves no reopen record, for a close the user never made.
 * **A refusal reveals the Workspace only in `prompt` mode** — there is a prompt
 * behind it to show; a silent caller gets the message and the user is left where
 * they were.
 *
 * **A Workspace whose Wall is not registered is refused**, never closed: the
 * Wall is what walks the member Surfaces, so dropping the Workspace without one
 * would leave its Sessions running with nothing holding them
 * (`docs/specs/glossary.md` → "Invariants" I4).
 */
export async function closeWorkspaceWithSurfaces(
  id: WorkspaceId,
  mode: WorkspaceCloseMode = 'prompt',
  { record: reopenable = true }: { record?: boolean } = {},
): Promise<string | null> {
  const isCurrent = cancelPendingConfirmation();
  const refused = workspaceCloseRefusal(id);
  if (refused) return refused;
  const handle = getWallHandle(id);
  if (!handle) return mountingRefusal(id);
  closeInFlight = true;
  try {
    if (mode === 'prompt') {
      // Commit visibility before collapse measures the Wall, even for an
      // untouched Workspace whose close skips the confirmation.
      flushSync(() => { setActiveWorkspace(id); handle.selectWorkspaceTab(); });
    }
    // Ahead of the Tool question too: nothing asked about can close anyway.
    // Probed only where an aux terminal exists, so a close with none still reaches
    // the question, or `closeAll`, in the tick it was asked.
    const members = handle.surfaceIds();
    const busy = members.some(member => getAux(member)) ? await busyAuxSource(members) : null;
    if (busy !== null) {
      if (mode === 'prompt') {
        setActiveWorkspace(id);
        handle.revealRefusal(busy, AUX_WORK_REFUSAL);
      }
      return AUX_WORK_REFUSAL;
    }
    // One question for every dirty Tool, before any Surface closes; a command
    // close refuses instead (`docs/specs/dor-tool.md` → Closing unsaved Tools).
    const editors = handle.dirtyToolIds();
    if (editors.length && (mode === 'silent' || !await confirmToolEditorsClose(editors, true))) return UNSAVED_TOOL_REFUSAL;
    if (!isCurrent()) return 'Workspace close was superseded by a newer close or move';
    // Reopenable only whole: one member whose own close would ask leaves no
    // record, so the record is taken before any member closes.
    const record = !reopenable || handle.needsCloseConfirmation() ? null : workspaceReopenRecord(id, handle.serializeReported());
    const refusal = await handle.closeAll(editors);
    if (refusal) {
      // A refusal returns to its prompt if the user navigated away during close.
      if (mode === 'prompt') setActiveWorkspace(id);
      return refusal;
    }
    if (!dropFromStrip(id, mode === 'prompt')) return 'Workspace no longer exists';
    if (record) pushReopenRecord(record);
    return null;
  } finally {
    closeInFlight = false;
  }
}

/**
 * Take a Workspace off the strip — the store selects a successor, or a fresh
 * replacement — with its record and chrome. False when it was already gone.
 */
function dropFromStrip(id: WorkspaceId, selectSuccessor: boolean): boolean {
  let closed = false;
  // Mount a replacement Wall before selecting its tab, including the last close.
  flushSync(() => { closed = closeWorkspace(id); });
  if (!closed) return false;
  forgetWorkspaceSession(id);
  // Clear only this Workspace's chrome: a stranded editor or confirmation
  // holds the keyboard lease after its Workspace disappears.
  dismissWorkspaceUi(id);
  if (selectSuccessor) getWallHandle(getActiveWorkspaceId())?.selectWorkspaceTab();
  return true;
}

/**
 * Begin closing a Workspace. Reveal it first; work raises the typed
 * confirmation, otherwise close immediately. A refused one (transferring,
 * or behind another close) is dropped unannounced.
 *
 * The Wall is what says whether the Workspace holds work, so a gesture landing
 * in the registration gap — the strip's `×` right after a create — waits it
 * out, as `dor workspace close` does, rather than deciding on a handle that is
 * one effect away and having the close refused where nobody reads the refusal.
 */
export function requestWorkspaceClose(id: WorkspaceId): void {
  const isCurrent = cancelPendingConfirmation();
  if (!workspaceCloseRefusal(id)) void closeOnceWallRegisters(id, isCurrent);
}

async function closeOnceWallRegisters(id: WorkspaceId, isCurrent: () => boolean): Promise<void> {
  const handle = await awaitWallHandle(id);
  if (!handle || !isCurrent() || workspaceCloseRefusal(id)) return;
  if (workspaceNeedsCloseConfirmation(id)) {
    // Running aux terminal work refuses a close outright; it is no pending kill.
    const pend = isDelayedKillEnabled() && await busyAuxSource(handle.surfaceIds()) === null;
    if (!isCurrent() || workspaceCloseRefusal(id)) return;
    if (pend) {
      pendWorkspace(id);
      return;
    }
    // An immediate close reveals the Workspace itself.
    setActiveWorkspace(id);
    handle.selectWorkspaceTab();
    requestConfirmation(workspaceCloseConfirmation(id));
    return;
  }
  await closeWorkspaceWithSurfaces(id);
}

/**
 * Workspaces off the strip whose Walls must stay mounted: pending kills, and
 * ones finalizing until their Surfaces are disposed (`docs/specs/glossary.md`
 * → "Invariants" I4). `WorkspaceWindow` renders these beside the strip's.
 */
let held: readonly WorkspaceId[] = [];
const heldListeners = new Set<() => void>();

function setHeld(next: readonly WorkspaceId[]): void {
  held = next;
  for (const listener of heldListeners) listener();
}

export function getHeldWorkspaces(): readonly WorkspaceId[] {
  return held;
}

export function subscribeToHeldWorkspaces(listener: () => void): () => void {
  heldListeners.add(listener);
  return () => { heldListeners.delete(listener); };
}

/** The first of these Surfaces whose aux terminal still has work, or null; a failed
 *  probe counts as busy. */
async function busyAuxSource(ids: readonly string[]): Promise<string | null> {
  const busy = await Promise.all(ids.map(id => {
    const aux = getAux(id);
    return aux ? auxHasWork(aux).catch(() => true) : false;
  }));
  return ids[busy.indexOf(true)] ?? null;
}

/**
 * A Workspace close that would ask, under Labs: the tab leaves the strip at
 * once while its Wall stays mounted and inactive, until its countdown closes
 * it or the user restores it (`docs/specs/reopen.md` → "Labs: No-confirm
 * delayed kill").
 */
function pendWorkspace(id: WorkspaceId): void {
  const { workspaces } = getWorkspacesSnapshot();
  const index = workspaces.findIndex(workspace => workspace.id === id);
  if (index < 0) return;
  const meta = workspaces[index];
  setHeld([...held, id]);
  // Its record goes with it: nothing pending survives a restart.
  dropFromStrip(id, true);
  // The last Workspace besides the sidebar leaving left a fresh replacement
  // in the main area.
  const main = getMainWorkspaceId();
  const replacement = workspaces.some(workspace => workspace.id === main) ? null : main;
  const release = () => setHeld(held.filter(heldId => heldId !== id));
  const restore = (focus: boolean) => {
    // Render its tab before selecting it, as `dropFromStrip` does.
    flushSync(() => {
      createWorkspace({ ...meta, activate: focus });
      moveWorkspace(id, index);
      release();
    });
    // Back on the strip: its record is written again.
    void getWallHandle(id)?.flushPersistence();
    if (focus) getWallHandle(id)?.selectWorkspaceTab();
    // A browser or Tool can close without asking but still belongs to the user.
    if (replacement === null) return;
    const workspace = getWorkspace(replacement);
    const wall = getWallHandle(replacement);
    if (!workspace?.nameIsAuto || workspace.alertDelivery || !wall) return;
    // A pending kill out of its layout is still the user's, and closing the
    // replacement would drain it early.
    if (getPendingKills().some(kill => isOwnPendingKill(kill, replacement))) return;
    const members = wall.surfaceIds();
    const [shell] = members;
    if (members.length === 1 && isReplaceableShell(shell, wall.surfaceMeta(shell)?.params)) {
      void closeWorkspaceWithSurfaces(replacement, 'silent', { record: false });
    }
  };
  addPendingKill({ kind: 'workspace', id, workspaceId: id, title: meta.name, label: 'Workspace' }, {
    restore,
    finalize: async (context) => {
      const handle = getWallHandle(id);
      let refusal: string | null = null;
      if (handle) {
        // Aux terminal work started during the countdown refuses before any member
        // closes; teardown, which can join while this probes, closes anyway.
        const busy = !context.teardown && await busyAuxSource(handle.surfaceIds()) !== null;
        // Unsaved Tool edits are discarded: the pending kill was the decision.
        refusal = busy && !context.teardown ? AUX_WORK_REFUSAL : await handle.closeAll(handle.dirtyToolIds());
      }
      // Work that refuses to close (an aux terminal's) brings the Workspace back to
      // say so, except when the window is going anyway.
      if (refusal && !context.teardown) restore(false);
      else release();
    },
  });
}

/** The typed close question; the key is ignored while the Workspace transfers. */
export function workspaceCloseConfirmation(id: WorkspaceId, char = randomKillChar()): WorkspaceConfirmation {
  return {
    id,
    char,
    detail: getWorkspace(id)?.name,
    canConfirm: () => !isWorkspaceTransferPending(id),
    answer: accepted => { if (accepted) void closeWorkspaceWithSurfaces(id); },
  };
}

function workspaceReopenRecord(id: WorkspaceId, session: PersistedSession): WorkspaceReopenRecord | null {
  const { workspaces } = getWorkspacesSnapshot();
  const index = workspaces.findIndex(workspace => workspace.id === id);
  if (index < 0) return null;
  return { kind: 'workspace', closedAt: Date.now(), workspace: workspaceRecord(workspaces[index], session), index };
}

/**
 * Name a Workspace, or with `null` hand its name back to auto-naming: the
 * strip's rename editor, the tab menu, and `dor workspace rename`. Resolves the
 * refusal's message, else null.
 */
export function nameWorkspace(id: WorkspaceId, name: string | null): string | null {
  const refused = workspaceRenameRefusal(id);
  if (refused) return refused;
  if (name === null) resumeAutoWorkspaceName(id);
  else renameWorkspace(id, name);
  return null;
}

/** Open a tab's menu (`keyboard`: focus returns to the tab), never over an open
 *  rename editor or a pending question, nor for a Workspace already on its way
 *  out (`docs/specs/layout.md` → "Workspace tabs"). */
export function requestWorkspaceMenu(id: WorkspaceId, keyboard: boolean): void {
  const ui = getWorkspaceUiSnapshot();
  if (ui.renamingId !== null || ui.confirmation !== null) return;
  if (isWorkspaceTransferPending(id) || closeInFlight) return;
  openWorkspaceMenu({ id, keyboard });
}

/** Open the strip's inline rename editor on a Workspace, unless its name
 *  cannot change now. */
export function requestWorkspaceRename(id: WorkspaceId): void {
  if (!workspaceRenameRefusal(id)) setRenamingWorkspace(id);
}
