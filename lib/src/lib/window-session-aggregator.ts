import { getWorkspacesSnapshot, subscribeToWorkspaces } from './workspace-store';
import { PERSISTED_SESSION_VERSION, PERSISTED_WINDOW_VERSION, sidebarRecord, workspaceRecord, type PersistedSession, type PersistedWindow, type PersistedWorkspace, type WorkspaceId } from './session-types';

/**
 * Collects each Workspace's latest `PersistedSession` into one `PersistedWindow`
 * and hands it to the host (`docs/specs/transport.md` → "Persisted session types").
 * The Wall's persistence hook publishes here instead of writing the platform
 * slot when it runs under a Workspace; the standalone boot installs the writer.
 *
 * One record per Workspace, whatever its age: boot seeds it from what the last
 * run left on disk, and that Workspace's Wall replaces it on its first save. The
 * seed is what keeps a Window snapshot taken mid-boot from replacing a restored
 * Workspace with a blank one, and it is what that first save reads its retained
 * `cwd` out of (`previousWorkspaceSession`).
 */

const revisions = new Map<WorkspaceId, number>();
/** Fence asynchronous saves collected before ownership changed. */
export function workspaceSessionRevision(id: WorkspaceId): number { return revisions.get(id) ?? 0; }
export function invalidateWorkspaceSaves(id: WorkspaceId): void { revisions.set(id, workspaceSessionRevision(id) + 1); }

/** Preserve a dead Session's retained cwd/alert while its Wall changes. */
export function moveRetainedSurfaceRecord(id: string, source: WorkspaceId, destination: WorkspaceId): void {
  const row = records.get(source)?.panes.find(pane => pane.id === id);
  const target = records.get(destination);
  if (row && target) records.set(destination, { ...target, panes: [...target.panes.filter(pane => pane.id !== id), row] });
}

const records = new Map<WorkspaceId, PersistedSession>();
/** Workspaces this Window has handed to another one and not yet released. */
const transferring = new Set<WorkspaceId>();
/** Workspaces whose move has started and not settled; wider than `transferring`. */
const pendingTransfers = new Set<WorkspaceId>();
let writer: ((snapshot: PersistedWindow) => void | Promise<void>) | null = null;
let unsubscribeWorkspaces: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
// Set while the page is going away, cleared if it comes back from the bfcache.
// Nothing debounces from here on: a timer armed during `pagehide` never fires.
let unloading = false;
// Bound once. The aggregator is imported by Node-side tooling that has no
// `window`, where the unload hooks simply do not exist.
const addEventListener = typeof window === 'undefined' ? null : window.addEventListener.bind(window);
const removeEventListener = typeof window === 'undefined' ? null : window.removeEventListener.bind(window);

/**
 * How long a scheduled save waits. One value for both levels: a Wall's own
 * record and the Window blob its publish schedules. The Window's wait is what
 * collapses N Workspaces reacting to one event into a single host write.
 * Both timers coalesce, never restart: a request while one is pending joins
 * it instead of pushing it back, so a steady stream of commits cannot
 * postpone the write.
 *
 * Source of truth for the Wall's timer: `useSessionPersistence` in
 * `lib/src/components/wall/use-session-persistence.ts`.
 */
export const SESSION_SAVE_DEBOUNCE_MS = 500;

/**
 * The record on disk for every Workspace this Window is restoring, installed at
 * boot before any Wall mounts. Replaces whatever was seeded before; `null`
 * clears it (a fresh Window).
 */
export function seedWindowSession(snapshot: PersistedWindow | null): void {
  records.clear();
  for (const workspace of snapshot?.workspaces ?? []) records.set(workspace.id, workspace.session);
}

/** Record a Workspace's latest session and schedule the Window write. Also how a
 *  Workspace arriving from another Window installs the record it brought. */
export function publishWorkspaceSession(workspaceId: WorkspaceId, session: PersistedSession): void {
  publishWorkspaceSessions([[workspaceId, session]]);
}

/** Record several Workspaces' sessions behind one scheduled write, so no write
 *  (not even one during `pagehide`) holds some of them without the rest. */
export function publishWorkspaceSessions(entries: ReadonlyArray<readonly [WorkspaceId, PersistedSession]>): void {
  for (const [workspaceId, session] of entries) records.set(workspaceId, session);
  scheduleWrite();
}

/** Drop a Workspace's session (its Workspace was closed or moved away). */
export function forgetWorkspaceSession(workspaceId: WorkspaceId): void {
  transferring.delete(workspaceId);
  if (!records.delete(workspaceId)) return;
  scheduleWrite();
}

/**
 * This Workspace has been handed to another Window and not yet released
 * (`docs/specs/standalone.md` → "Arrival queue").
 *
 * **A transferring Workspace is in no snapshot this Window writes.** It is still
 * mounted here, and its Sessions are still attached, because the target may
 * refuse it — but its shells already belong to the target, so a quit or a crash
 * in the gap must not leave the same Workspace persisted by two Windows and
 * restored twice. The host keeps its own record of the arrival on disk for the
 * gap (`docs/specs/standalone.md` → "Arrival queue"), so a crash restores it
 * in the target. Cleared by `clearWorkspaceTransferring` (the target refused
 * it) or by `forgetWorkspaceSession` (it landed).
 */
export function markWorkspaceTransferring(workspaceId: WorkspaceId): void {
  transferring.add(workspaceId);
  scheduleWrite();
}

/** The transfer was refused: this Window persists the Workspace again. */
export function clearWorkspaceTransferring(workspaceId: WorkspaceId): void {
  if (!transferring.delete(workspaceId)) return;
  scheduleWrite();
}

/**
 * The guard that refuses a close, or a second move, of a Workspace mid-move. UI
 * guard starts before the host accepts; persistence exclusion
 * (`markWorkspaceTransferring`) starts after. Snapshots never read it.
 */
export function setWorkspaceTransferPending(workspaceId: WorkspaceId, pending: boolean): void {
  if (pending) pendingTransfers.add(workspaceId);
  else pendingTransfers.delete(workspaceId);
}

export function isWorkspaceTransferPending(workspaceId: WorkspaceId): boolean {
  return pendingTransfers.has(workspaceId);
}

/**
 * This Workspace's last persisted record — what its Wall published, or what boot
 * seeded until then. A save's previous-pane map reads a dead PTY's retained
 * `cwd` and `alert` out of it, so answering with the Window's active Workspace
 * (or with nothing) would drop them on the first save after a restore.
 */
export function previousWorkspaceSession(workspaceId: WorkspaceId): PersistedSession | null {
  return records.get(workspaceId) ?? null;
}

/**
 * The Window as it stands: Workspaces in strip order carrying the id, name, and
 * latest session of each. A Workspace with no record at all — or one in flight
 * to another Window — is omitted rather than written empty, and the active id
 * then falls back to the first Workspace that is in the blob; a blob naming an
 * absent Workspace restores nothing as active (`readPersistedWindow` repairs it,
 * but only after the user has already landed somewhere unexpected).
 */
export function getWindowSnapshot(): PersistedWindow {
  const model = getWorkspacesSnapshot();
  const { workspaces, activeId } = model;
  const collected: PersistedWorkspace[] = [];
  for (const workspace of workspaces) {
    if (transferring.has(workspace.id)) continue;
    const session = previousWorkspaceSession(workspace.id);
    if (!session) continue;
    const { alertDelivery: _old, ...saved } = session;
    collected.push(workspaceRecord(workspace, {
      ...saved, ...(workspace.alertDelivery ? { alertDelivery: workspace.alertDelivery } : {}),
    }));
  }
  const activeWorkspaceId = collected.some((workspace) => workspace.id === activeId)
    ? activeId
    : collected[0]?.id ?? activeId;
  return { version: PERSISTED_WINDOW_VERSION, workspaces: collected, activeWorkspaceId, ...sidebarRecord(model, collected) };
}

/**
 * Install the sink that persists a Window snapshot; returns its uninstaller.
 * Replace-on-repeat: only one writer is live, so a re-install cannot double-write.
 *
 * Installing also subscribes to the Workspace store, because reordering,
 * renaming, and switching the active Workspace all change the blob without any
 * Session changing.
 */
export function installWindowSessionWriter(write: (snapshot: PersistedWindow) => void | Promise<void>): () => void {
  writer = write;
  unsubscribeWorkspaces?.();
  unsubscribeWorkspaces = subscribeToWorkspaces(onWorkspacesChanged);
  addEventListener?.('pagehide', handlePageHide);
  addEventListener?.('pageshow', handlePageShow);
  return () => {
    if (writer !== write) return;
    writer = null;
    unsubscribeWorkspaces?.();
    unsubscribeWorkspaces = null;
    removeEventListener?.('pagehide', handlePageHide);
    removeEventListener?.('pageshow', handlePageShow);
    cancelPending();
  };
}

/** The Window is going away. Write what the records hold NOW: a debounced write
 *  scheduled here never runs, so the alternative is losing the last save. */
function handlePageHide(): void {
  unloading = true;
  cancelPending();
  writeNow();
}

/** Restored from the bfcache — debouncing resumes. */
function handlePageShow(): void {
  unloading = false;
}

/**
 * A Workspace the store holds but nothing has published for — a just-created one
 * — gets an empty-but-valid record, so `activeWorkspaceId` always names a
 * Workspace the blob contains. Without it, a crash between creating a Workspace
 * and its Wall's first save drops the new Workspace and lands the user elsewhere.
 */
function onWorkspacesChanged(): void {
  for (const workspace of getWorkspacesSnapshot().workspaces) {
    if (!records.has(workspace.id)) records.set(workspace.id, { version: PERSISTED_SESSION_VERSION, panes: [] });
  }
  scheduleWrite();
}

/**
 * Write now and resolve when the host has taken the snapshot. The quit teardown's
 * step between the last Wall flush and the host's own drain — a debounce timer
 * still pending at exit would otherwise lose the final save.
 */
export async function flushWindowSession(): Promise<void> {
  cancelPending();
  writeNow();
  // Not a loop: `writeNow` is synchronous up to the writer's own promise, and
  // nothing schedules behind it once the timer is cancelled.
  await inFlight;
}

function scheduleWrite(): void {
  if (!writer) return;
  // A publish that lands during `pagehide` — the Walls flush there too — has no
  // later tick to be written on.
  if (unloading) {
    cancelPending();
    writeNow();
    return;
  }
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    writeNow();
  }, SESSION_SAVE_DEBOUNCE_MS);
}

function writeNow(): void {
  if (!writer) return;
  const result = writer(getWindowSnapshot());
  inFlight = result ? Promise.resolve(result).catch(() => undefined) : null;
}

function cancelPending(): void {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
}

/** Forget every session, seed, transfer guard, and installed writer (tests). */
export function resetWindowSessionAggregator(): void {
  records.clear();
  revisions.clear();
  transferring.clear();
  pendingTransfers.clear();
  writer = null;
  unsubscribeWorkspaces?.();
  unsubscribeWorkspaces = null;
  removeEventListener?.('pagehide', handlePageHide);
  removeEventListener?.('pageshow', handlePageShow);
  unloading = false;
  cancelPending();
  inFlight = null;
}
