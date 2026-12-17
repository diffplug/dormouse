import { getPendingKills } from './pending-kills';
import { normalizeAlertDeliveryOverrides, sameAlertDeliveryOverrides, type AlertDeliveryOverrides } from './alert-delivery-model';
import { parseWorkspaceRef, workspaceIdFor } from 'dor/protocol';
import { DEFAULT_WORKSPACE_ID, DEFAULT_WORKSPACE_NAME, type PersistedSidebar, type WorkspaceId } from './session-types';
import { createIdPool } from './id-pool';

/**
 * In-memory model of the Window's Workspaces: the ordered list, the main area's
 * Workspace, the sidebar, which one holds the keyboard, and the container verbs
 * (`docs/specs/glossary.md`). `WorkspaceWindow` mounts one Wall per entry and
 * the standalone strip renders it; both subscribe through `useSyncExternalStore`.
 */

export interface WorkspaceMeta {
  alertDelivery?: AlertDeliveryOverrides;
  id: WorkspaceId;
  name: string;
  /** The name is derived (`docs/specs/layout.md` → "Workspace names") rather than
   *  one a user set. */
  nameIsAuto: boolean;
}

/** The Window's one pinned sidebar (`docs/specs/layout.md` → "Sidebar"),
 *  persisted as it is. */
export type WorkspaceSidebar = PersistedSidebar;

/**
 * Invariants every mutation keeps:
 * - `mainId` names a Workspace, never the sidebar's.
 * - A sidebar is `workspaces[0]`, and never the Window's only Workspace.
 * - `activeId` is `mainId`, or the sidebar's while it is expanded.
 */
export interface WorkspacesState {
  workspaces: WorkspaceMeta[];
  /** The Workspace holding the keyboard: the one the user is in. */
  activeId: WorkspaceId;
  /** The Workspace in the main area. */
  mainId: WorkspaceId;
  sidebar: WorkspaceSidebar | null;
}

function defaultState(): WorkspacesState {
  return {
    workspaces: [{ id: DEFAULT_WORKSPACE_ID, name: DEFAULT_WORKSPACE_NAME, nameIsAuto: true }],
    activeId: DEFAULT_WORKSPACE_ID,
    mainId: DEFAULT_WORKSPACE_ID,
    sidebar: null,
  };
}

let state: WorkspacesState = defaultState();
const listeners = new Set<() => void>();

function emit(next: WorkspacesState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

export function subscribeToWorkspaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Stable snapshot reference (changes only on mutation) for `useSyncExternalStore`. */
export function getWorkspacesSnapshot(): WorkspacesState {
  return state;
}

export function getActiveWorkspaceId(): WorkspaceId {
  return state.activeId;
}

export function getMainWorkspaceId(): WorkspaceId {
  return state.mainId;
}

/** Whether `id` is the Window's sidebar, collapsed or not. */
export function isSidebarWorkspace(id: WorkspaceId): boolean {
  return state.sidebar?.id === id;
}

/** Whether the Workspace is on screen: the main one, or an expanded sidebar. */
export function isWorkspaceShown(id: WorkspaceId, snapshot: WorkspacesState = state): boolean {
  return id === snapshot.mainId || (snapshot.sidebar?.id === id && !snapshot.sidebar.collapsed);
}

/** Whether this Window still holds the Workspace. A Wall unmounting after its
 *  Workspace was closed reads `false`, which is what stops its teardown save. */
export function hasWorkspace(id: WorkspaceId): boolean {
  return state.workspaces.some((workspace) => workspace.id === id);
}

export function getWorkspace(id: WorkspaceId): WorkspaceMeta | undefined {
  return state.workspaces.find((workspace) => workspace.id === id);
}

/** Ids the host reserved for this Window to mint from (`docs/specs/standalone.md`
 *  → "Workspace registry"): `workspace:<n>` off one counter, so an id is unique
 *  across windows. With no host (VS Code, the playground, tests) the page counts
 *  on its own, after the bare Wall's `DEFAULT_WORKSPACE_ID`, `workspace:1`. */
export const WORKSPACE_ID_POOL_SIZE = 4;
// Small, so a launch burns at most 4 numbers (see `createIdPool`): Workspaces
// are created one gesture or `dor` call at a time, and a refill once 2 are gone
// is one host round trip of a few ms, so a quick run of creates stays ahead of
// it rather than taking opaque ids for life. A window's Reopen reserves
// through `workspaceIdMinter`.
const idPool = createIdPool({
  size: WORKSPACE_ID_POOL_SIZE,
  low: 3,
  label: 'workspace-store',
  idFor: workspaceIdFor,
  localStart: 1,
  inUse: hasWorkspace,
  // The page's counter is never seeded: it steps over restored ids.
  logSkips: false,
});

/** Give this Window a host that mints ids, starting from `first` when the
 *  caller already asked for a {@link WORKSPACE_ID_POOL_SIZE} block. Resolves
 *  once the first block is in hand, so a create that follows falls back to an
 *  opaque id only when the host hands out none (its counter file can't be
 *  read or written). */
export function installWorkspaceIdPool(
  reserve: (count: number) => Promise<WorkspaceId[]>,
  first?: Promise<WorkspaceId[]>,
): Promise<void> {
  return idPool.install(reserve, first);
}

/** Forget the installed pool, back to a host with no registry (tests). */
export function resetWorkspaceIdPool(): void {
  idPool.reset();
}

/** Prefer a host-reserved number; a failed reservation must not prevent boot
 *  from installing persistence, so it falls back to an opaque id. */
export function generateWorkspaceId(): WorkspaceId {
  return idPool.mint();
}

/** A synchronous minter for `count` Workspaces created at once, with every id
 *  in hand once it resolves, so a burst larger than the pool still mints
 *  numbered ids. */
export function workspaceIdMinter(count: number): Promise<() => WorkspaceId> {
  return idPool.minter(count);
}

/** Whether this Window's Workspace ids are unique across every Window of its
 *  host. Without a registry each Window numbers its own (VS Code's webviews,
 *  each a `workspace:1`). */
export function workspaceIdsSpanWindows(): boolean {
  return idPool.installed;
}

/** "Workspace N", one past the highest existing `Workspace <n>` name. */
function nextDefaultName(workspaces: readonly WorkspaceMeta[] = state.workspaces): string {
  let max = 0;
  for (const ws of workspaces) {
    const assigned = /^Workspace (\d+)$/.exec(ws.name);
    if (assigned) max = Math.max(max, Number(assigned[1]));
  }
  return `Workspace ${max + 1}`;
}

/** What `setWorkspaces` loads: a Window saved without a sidebar names neither
 *  `mainId` nor `sidebar`. */
export type WorkspacesInput = Pick<WorkspacesState, 'workspaces' | 'activeId'> & Partial<Pick<WorkspacesState, 'mainId' | 'sidebar'>>;

/**
 * Replace the whole model (used on restore to load the persisted Window),
 * repairing rather than rejecting what names a Workspace that is not there: no
 * sidebar, and a main area falling to the active Workspace, else the first
 * that is not the sidebar.
 */
export function setWorkspaces(next: WorkspacesInput): void {
  // Reject duplicate identities before notifying listeners.
  const ids = new Set(next.workspaces.map((workspace) => workspace.id));
  if (ids.size !== next.workspaces.length) throw new Error('Duplicate Workspace id');
  if (next.workspaces.length === 0) {
    emit(defaultState());
    return;
  }
  const sidebar = next.sidebar && ids.has(next.sidebar.id) && ids.size > 1
    ? { ...next.sidebar } : null;
  const workspaces = sidebar
    ? [...next.workspaces.filter((ws) => ws.id === sidebar.id), ...next.workspaces.filter((ws) => ws.id !== sidebar.id)]
    : [...next.workspaces];
  const mainCandidate = (id: WorkspaceId | undefined) => id !== undefined && ids.has(id) && id !== sidebar?.id;
  const mainId = mainCandidate(next.mainId) ? next.mainId!
    : mainCandidate(next.activeId) ? next.activeId
      : workspaces[sidebar ? 1 : 0].id;
  const activeId = sidebar && !sidebar.collapsed && next.activeId === sidebar.id ? sidebar.id : mainId;
  emit({ workspaces, activeId, mainId, sidebar });
}

/**
 * Give the Workspace the keyboard: the sidebar expands if collapsed, and any
 * other Workspace takes the main area.
 */
export function setActiveWorkspace(id: WorkspaceId): void {
  if (!state.workspaces.some((ws) => ws.id === id)) return;
  if (state.sidebar?.id === id) {
    if (id === state.activeId && !state.sidebar.collapsed) return;
    emit({ ...state, activeId: id, sidebar: { ...state.sidebar, collapsed: false } });
    return;
  }
  if (id === state.activeId && id === state.mainId) return;
  emit({ ...state, activeId: id, mainId: id });
}

/**
 * Show a Workspace other than the sidebar in the main area. The keyboard
 * follows only from the main area; one in the sidebar stays there.
 */
export function showWorkspace(id: WorkspaceId): void {
  if (!state.workspaces.some((ws) => ws.id === id) || state.sidebar?.id === id || id === state.mainId) return;
  emit({ ...state, mainId: id, activeId: state.activeId === state.mainId ? id : state.activeId });
}

/** Add a Workspace at the end of the list, just left of `+`. */
export function createWorkspace(opts?: { id?: WorkspaceId; name?: string; nameIsAuto?: boolean; activate?: boolean; alertDelivery?: AlertDeliveryOverrides }): WorkspaceMeta {
  if (opts?.id !== undefined && state.workspaces.some((workspace) => workspace.id === opts.id)) {
    throw new Error(`Duplicate Workspace id: ${opts.id}`);
  }
  const id = opts?.id ?? generateWorkspaceId();
  const meta: WorkspaceMeta = {
    id,
    name: opts?.name ?? nextDefaultName(),
    nameIsAuto: opts?.name === undefined || opts.nameIsAuto === true,
    ...(opts?.alertDelivery ? { alertDelivery: normalizeAlertDeliveryOverrides(opts.alertDelivery) } : {}),
  };
  const workspaces = [...state.workspaces, meta];
  emit(opts?.activate === false ? { ...state, workspaces } : { ...state, workspaces, activeId: meta.id, mainId: meta.id });
  return meta;
}

/** A user's rename, which pins the name; an empty one is ignored. */
export function renameWorkspace(id: WorkspaceId, name: string): void {
  const current = getWorkspace(id);
  const trimmed = name.trim();
  if (!current || !trimmed) return;
  replaceWorkspace(id, { ...current, name: trimmed, nameIsAuto: false });
}

/** Hand the name back to auto-naming, which fills it on its next pass. */
export function resumeAutoWorkspaceName(id: WorkspaceId): void {
  const current = getWorkspace(id);
  if (current && !current.nameIsAuto) replaceWorkspace(id, { ...current, nameIsAuto: true });
}

/** Set a derived name; inert once a user has named the Workspace. */
export function setAutoWorkspaceName(id: WorkspaceId, name: string): void {
  const current = getWorkspace(id);
  if (!current?.nameIsAuto || current.name === name) return;
  replaceWorkspace(id, { ...current, name });
}

function replaceWorkspace(id: WorkspaceId, next: WorkspaceMeta): void {
  emit({ ...state, workspaces: state.workspaces.map((ws) => (ws.id === id ? next : ws)) });
}

/** The Workspace that takes the main area when `id` leaves it: its next
 *  neighbor among those that are not the sidebar, previous at the end. */
function mainSuccessor(rest: readonly WorkspaceMeta[], id: WorkspaceId): WorkspaceId {
  const candidates = state.workspaces.filter((ws) => ws.id !== state.sidebar?.id);
  const index = candidates.findIndex((ws) => ws.id === id);
  const remaining = rest.filter((ws) => ws.id !== state.sidebar?.id && ws.id !== id);
  return remaining[Math.min(Math.max(index, 0), remaining.length - 1)].id;
}

/**
 * Remove a Workspace. The last one besides the sidebar is atomically replaced
 * with a fresh Workspace, so a Window never shows a sidebar alone. Closing the
 * main one shows its next neighbor (previous at the end), which takes the
 * keyboard if the closed one held it. Returns whether one was removed.
 */
export function closeWorkspace(id: WorkspaceId): boolean {
  if (!state.workspaces.some((ws) => ws.id === id)) return false;
  if (state.sidebar?.id === id) {
    // Only a Window going away takes its sidebar; what is left is ordinary.
    emit({ ...state, workspaces: state.workspaces.filter((ws) => ws.id !== id), activeId: state.mainId, sidebar: null });
    return true;
  }
  const workspaces = state.workspaces.filter((ws) => ws.id !== id);
  if (!workspaces.some((ws) => ws.id !== state.sidebar?.id)) {
    workspaces.push({ id: generateWorkspaceId(), name: nextDefaultName(workspaces), nameIsAuto: true });
  }
  const mainId = state.mainId === id ? mainSuccessor(workspaces, id) : state.mainId;
  const activeId = state.activeId === id ? mainId : state.activeId;
  emit({ ...state, workspaces, activeId, mainId });
  return true;
}

/**
 * Move a Workspace to `toIndex`, clamped into the list behind the sidebar,
 * keeping every other Workspace's relative order; the sidebar itself never
 * moves. Returns whether the list changed. Refs are stable, so a reorder
 * renames nothing (`docs/specs/dor-cli.md` → "Handle Model").
 */
export function moveWorkspace(id: WorkspaceId, toIndex: number): boolean {
  const from = state.workspaces.findIndex((ws) => ws.id === id);
  if (from === -1 || state.sidebar?.id === id) return false;
  const to = Math.max(state.sidebar ? 1 : 0, Math.min(state.workspaces.length - 1, Math.trunc(toIndex)));
  if (from === to) return false;
  const workspaces = [...state.workspaces];
  const [moved] = workspaces.splice(from, 1);
  workspaces.splice(to, 0, moved);
  emit({ ...state, workspaces });
  return true;
}

/**
 * Pin a Workspace as the Window's sidebar: first in the list, expanded. The
 * main area's Workspace hands the main area to its neighbor and keeps the
 * keyboard as the sidebar. Returns whether it changed: never with a sidebar
 * already pinned, nor for the Window's only Workspace.
 */
export function pinSidebar(id: WorkspaceId): boolean {
  const pinned = getWorkspace(id);
  if (!pinned || state.sidebar || state.workspaces.length < 2) return false;
  const workspaces = [pinned, ...state.workspaces.filter((ws) => ws.id !== id)];
  const mainId = state.mainId === id ? mainSuccessor(workspaces, id) : state.mainId;
  emit({ ...state, workspaces, mainId, sidebar: { id, collapsed: false } });
  return true;
}

/**
 * Make the sidebar an ordinary tab where it stands. One holding the keyboard
 * takes the main area; otherwise the main area is unchanged. Returns whether
 * there was a sidebar.
 */
export function unpinSidebar(): boolean {
  if (!state.sidebar) return false;
  emit({ ...state, mainId: state.activeId, sidebar: null });
  return true;
}

/**
 * Collapse or expand the sidebar. Collapsing one that holds the keyboard gives
 * it to the main Workspace; expanding gives it to the sidebar. Returns whether
 * it changed.
 */
export function setSidebarCollapsed(collapsed: boolean): boolean {
  const { sidebar } = state;
  if (!sidebar || sidebar.collapsed === collapsed) return false;
  emit({ ...state, activeId: collapsed ? state.mainId : sidebar.id, sidebar: { ...sidebar, collapsed } });
  return true;
}

/** Store the sidebar's width in CSS pixels, as shown at the end of a drag of
 *  its divider. Returns whether it changed. */
export function setSidebarWidth(width: number): boolean {
  const { sidebar } = state;
  if (!sidebar || sidebar.width === width) return false;
  emit({ ...state, sidebar: { ...sidebar, width } });
  return true;
}

/** A Window that never names itself: one webview is the whole application
 *  (VS Code, Pocket, the website playground). */
const DEFAULT_WINDOW_REF = 'window:1';
let windowRef = DEFAULT_WINDOW_REF;

/**
 * Name this Window to `dor`, as `window:<label>`. Injected by a host that has
 * more than one Window and so knows its own labels — the lib cannot
 * (`docs/specs/dor-cli.md` -> "Handle Model").
 */
export function setWindowLabel(label: string): void {
  windowRef = `window:${label}`;
}

/** How this Window names itself to `dor`, which is what `dor list` reports. */
export function currentWindowRef(): string {
  return windowRef;
}

/** Whether `ref` names **this** Window — its full canonical ref. A ref
 *  naming another Window is not one this Window can act on. */
export function isWindowRef(ref: string): boolean {
  return ref === windowRef;
}

/** A Workspace a target named. */
export type WorkspaceRefResolution =
  | ({ ok: true } & WorkspaceMeta)
  | { ok: false; message: string };

/**
 * Resolve a `workspace:<id>` or `workspace-name:<name>` target (`docs/specs/dor-cli.md` → "Handle
 * Model"): the prefix chooses exactly one interpretation.
 */
export function resolveWorkspaceRef(ref: string): WorkspaceRefResolution {
  const { target, id, name } = parseWorkspaceRef(ref);
  const byId = state.workspaces.find((ws) => ws.id === id);
  if (byId) return { ok: true, ...byId };
  if (name) {
    const matches = state.workspaces.filter((workspace) => workspace.name === name);
    if (matches.length === 1) return { ok: true, ...matches[0] };
    if (matches.length > 1) {
      const candidates = matches
        .map((workspace) => `${workspace.id} ${JSON.stringify(workspace.name)}`)
        .join(', ');
      return { ok: false, message: `workspace target '${target}' matched multiple Workspaces: ${candidates}` };
    }
  }
  // Off the strip on its way to a kill (`docs/specs/reopen.md`).
  const pending = getPendingKills().find(kill => kill.kind === 'workspace'
    && (kill.id === id || (name !== '' && kill.title === name)));
  if (pending) return { ok: false, message: `workspace '${target}' is a pending kill` };
  return { ok: false, message: `unknown workspace target '${target}'` };
}

/** Reset to the single default Workspace (fresh start / tests). */
export function resetWorkspaces(): void {
  emit(defaultState());
}

/** Replace sparse overrides. An empty object restores application defaults. */
export function setWorkspaceAlertDelivery(id: WorkspaceId, value: AlertDeliveryOverrides): void {
  const alertDelivery = normalizeAlertDeliveryOverrides(value);
  const current = getWorkspace(id);
  if (!current || sameAlertDeliveryOverrides(current.alertDelivery ?? {}, alertDelivery)) return;
  emit({ ...state, workspaces: state.workspaces.map((workspace) => {
    if (workspace.id !== id) return workspace;
    const { alertDelivery: _old, ...rest } = workspace;
    return Object.keys(alertDelivery).length ? { ...rest, alertDelivery } : rest;
  }) });
}
