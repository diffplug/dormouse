import type { LeafMeta } from '../../lib/lath/persistence';
import type { DropTarget } from '../../lib/lath/ops';
import type { Rect } from '../../lib/lath/model';
import type { ArrowKey } from './keyboard/types';
import { PERSISTED_SESSION_VERSION, type PersistedSession } from '../../lib/session-types';
import type { SurfaceReopenRecord } from '../../lib/reopen-stack';
import type { BrowserAutomationProvider } from 'dor-lib-common/browser-providers';
import type { WorkspaceId } from '../../lib/session-types';
import type { SaveOptions } from '../../lib/session-save';
import type { PreparedWorkspaceTransfer } from './workspace-transfer';
import type { DorControlRequest } from './use-dor-control';
import type { NextMemberKind } from '../../lib/workspace-union';

export interface PreparedSurfaceMove {
  meta: LeafMeta;
  iframe: boolean;
  /** Detach membership, never the Session. Returns a complete Wall rollback. */
  depart(): () => void;
}

/**
 * The imperative surface a mounted `<Wall>` exposes to code outside its React
 * tree: the strip, the window-level persistence owner, and the `dor` router
 * (`docs/specs/layout.md` → "Workspaces"). Every Wall registers one, a bare Wall
 * under `DEFAULT_WORKSPACE_ID`, so exactly one handle answers a `dor` request
 * even in the single-Workspace hosts.
 */
export interface WallHandle {
  canMoveSurfaces: boolean;
  prepareSurfaceMove(id: string): PreparedSurfaceMove;
  /** Place a moved Surface here, at `placement` while it still applies, else
   *  beside the last selected live pane. Returns a complete Wall rollback. */
  adoptSurfaceMove(id: string, meta: LeafMeta, placement?: DropTarget): () => void;
  /** A Surface dragged from another Wall is over this one at client `point`:
   *  preview its drop and answer where it would land, or clear (`null`). */
  previewSurfaceDrop(point: { x: number; y: number } | null): DropTarget | null;
  /** End a Surface move on this Wall. An emptied tree refills when Doors
   *  remain, or in the sidebar, which stays. */
  finishSurfaceMove(): void;
  focusSurface(id: string, acknowledge: boolean): void;
  /** The Surface whose terminal context is open here, or null. */
  openContextId(): string | null;
  /** A brief notice on pane `id`, else the pane the user is on: the Window's
   *  answer to a verb with nothing to act on, or one it refused. */
  showNotice(text: string, id?: string): void;
  /** Reveal member `id` with `warning` as its own refused close does: a Door
   *  reattaches, and the warning shows in its terminal context. */
  revealRefusal(id: string, warning: string): void;
  /** Rebuild a closed Surface here (`docs/specs/reopen.md`); `focus` selects it. Returns its new id. */
  reopenSurface(record: SurfaceReopenRecord, focus: boolean): string;
  /** This Workspace's record now, with no cwd probe. */
  serializeNow(): PersistedSession;
  /** The same, each cwd as its Session last reported it: a reopen record. */
  serializeReported(): PersistedSession;
  workspaceId: WorkspaceId;
  /** The Wall's member Surfaces: visible panes ∪ Doors. */
  surfaceIds(): string[];
  ownsSurface(id: string): boolean;
  /** Whether member `id` is a parked leaf (a Door's page, kept mounted out of
   *  sight), as the store holds it now. */
  parksSurface(id: string): boolean;
  /** Member `id`'s meta, a Door's included. */
  surfaceMeta(id: string): LeafMeta | undefined;
  /** Member Surfaces rendered as plain iframes, Doored ones included: the page
   *  state a move between Windows destroys (`docs/specs/layout.md` →
   *  Workspaces). Agent-browser Surfaces are not among them — their session
   *  lives in the host and reconnects. */
  iframeSurfaceIds(): string[];
  /** The sessions of `provider` that member browser Surfaces are bound to or
   *  launching, which a `--key` elsewhere in the Window must not mint again
   *  (docs/specs/dor-browser.md → "Managed identity"). */
  browserSessions(provider: BrowserAutomationProvider): string[];
  /** Any member a user close would confirm (`closeKind` in
   *  `lib/src/components/wall/close-kind.ts`): the Workspace close gate. */
  needsCloseConfirmation(): boolean;
  /** Dirty reports consumed only by Tool-designated members, including Doors. */
  dirtyToolIds(): string[];
  /** Leave command selection on chrome and focus a live pane. */
  enterSelectedPane(): void;
  enterCommandMode(): void;
  /** A frame later, give the selected terminal DOM focus back if the Wall is
   *  in passthrough and nothing else has taken it from `<body>`. */
  refocusPassthrough(): void;
  selectWorkspaceTab(): void;
  /** A ←/→ crossing in from the other shown column: take the keyboard in
   *  command mode on the pane nearest `from` (the breadcrumb's `origin` first),
   *  or with `from` null, on the Door at the Baseboard's near end. False,
   *  changing nothing, with nowhere to land. */
  arriveByArrow(dir: ArrowKey, from: { id: string; rect: Rect; origin?: string } | null): boolean;
  /** Enter the next member of `kind` (`NextMemberKind`) after the current
   *  selection as a click on it would — passthrough on a pane, a Door
   *  reattached into passthrough, both acknowledging without input —
   *  answering the member it entered. Null,
   *  changing nothing, when no member is of that kind. Never clears a TODO
   *  (`docs/specs/layout.md` → "Workspace tabs"). */
  enterNextMember(kind: NextMemberKind): string | null;
  /** The label, as its Door and pane header show it, of the member
   *  `enterNextMember` would enter now, for the tab control's tooltip. Reads only. */
  peekNextMember(kind: NextMemberKind): string | null;
  /** Persist now. `probeCwd: false` skips the cwd re-read (`SessionFlushRequest`). */
  flushPersistence(options?: SaveOptions): Promise<void>;
  /** Build what another Window needs to take this Workspace, without touching
   *  it. The caller commits only once the host has accepted, which is what keeps
   *  a refused transfer from gutting the Workspace. An explicit verb, never an
   *  unmount effect (`releaseSession` in `lib/src/lib/terminal-lifecycle.ts`). */
  prepareWorkspaceTransfer(): Promise<PreparedWorkspaceTransfer>;
  /** Close every member Surface through the closure coordinator, one at a time.
   *  Resolves null once the Wall is empty, else the first refusal's message with
   *  the Workspace left open: members closed before the refusal stay closed, with
   *  no reopen record. Its callers refuse running aux terminal work before calling it,
   *  so only a refusal that arises mid-walk does that. `editors` are the dirty
   *  Tools whose close was consented. */
  closeAll(editors?: readonly string[]): Promise<string | null>;
  handleDorControl(detail: DorControlRequest): void | Promise<void>;
}

const handles = new Map<WorkspaceId, WallHandle>();

/**
 * Register a Wall's handle, replacing any entry under the same Workspace id. The
 * returned disposer removes the entry only while it is still this handle, so
 * StrictMode's mount/unmount/mount cannot deregister the live Wall.
 */
export function registerWallHandle(handle: WallHandle): () => void {
  handles.set(handle.workspaceId, handle);
  return () => {
    if (handles.get(handle.workspaceId) === handle) handles.delete(handle.workspaceId);
  };
}

export function getWallHandle(workspaceId: WorkspaceId): WallHandle | null {
  return handles.get(workspaceId) ?? null;
}

/** Every registered handle, in registration order. */
export function listWallHandles(): WallHandle[] {
  return [...handles.values()];
}

/** The handle whose Wall owns `surfaceId`, or null. A Wall answers false for a
 *  foreign id, so the first true answer is the owner. */
export function wallHandleOwning(surfaceId: string): WallHandle | null {
  for (const handle of handles.values()) {
    if (handle.ownsSurface(surfaceId)) return handle;
  }
  return null;
}

/** Forget every handle (tests). */
export function resetWallHandles(): void {
  handles.clear();
}

/** An inert handle for a Wall that is not mounted (tests and Storybook), so a new
 *  `WallHandle` member is one edit here rather than one per fixture. Lives beside
 *  the interface, and not in a test util, because a story needs it too and must
 *  not pull vitest into the Storybook bundle. */
export function stubWallHandle(workspaceId: WorkspaceId, overrides: Partial<WallHandle> = {}): WallHandle {
  return {
    workspaceId,
    canMoveSurfaces: false,
    prepareSurfaceMove: () => { throw new Error('Surface moves are unavailable'); },
    adoptSurfaceMove: () => { throw new Error('Surface moves are unavailable'); },
    finishSurfaceMove: () => {},
    previewSurfaceDrop: () => null,
    focusSurface: () => {},
    openContextId: () => null,
    showNotice: () => {},
    revealRefusal: () => {},
    reopenSurface: () => { throw new Error('Reopen is unavailable'); },
    serializeNow: () => ({ version: PERSISTED_SESSION_VERSION, panes: [] }),
    serializeReported: () => ({ version: PERSISTED_SESSION_VERSION, panes: [] }),
    surfaceIds: () => [],
    ownsSurface: () => false,
    parksSurface: () => false,
    surfaceMeta: () => undefined,
    iframeSurfaceIds: () => [],
    browserSessions: () => [],
    needsCloseConfirmation: () => false,
    dirtyToolIds: () => [],
    enterSelectedPane: () => {},
    enterCommandMode: () => {},
    refocusPassthrough: () => {},
    selectWorkspaceTab: () => {},
    arriveByArrow: () => false,
    enterNextMember: () => null,
    peekNextMember: () => null,
    flushPersistence: async () => {},
    prepareWorkspaceTransfer: async () => ({
      payload: {
        workspaceId,
        workspace: { id: workspaceId, name: '', nameIsAuto: false, session: { version: PERSISTED_SESSION_VERSION, panes: [] } },
        terminalIds: [],
        allIds: [],
      },
      commit: () => {},
    }),
    closeAll: async () => null,
    handleDorControl: () => {},
    ...overrides,
  };
}
