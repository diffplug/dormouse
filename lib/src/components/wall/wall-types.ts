import type { SurfaceKind } from 'dor/commands/types';
import type { BrowserDisplayMode } from './agent-browser-screen';
import type { ContextMode } from './wall-context';
import type { ReconnectResult } from '../../lib/reconnect';
import type { PersistedDoor, WorkspaceId } from '../../lib/session-types';
import { WORKSPACE_MORE, type WorkspaceStripTarget } from '../workspace-tab-elements';

/** A minimized Surface's baseboard chip, at RUNTIME: an identity plus the Lath
 *  restore `token` that says where it goes back. Deliberately carries no
 *  title/params/component — the store owns a Doored Surface's metadata, which keeps
 *  changing while it is minimized, so a copy here could only go stale
 *  (docs/specs/layout.md → "Minimize and reattach"). `PersistedDoor` is the wire
 *  form, materialized from the store at save time. */
export type DooredItem = { id: string; token?: unknown };

/** A Door as the Baseboard draws it: the runtime record plus the engine-tracked
 *  fallback title, projected fresh from the store on each render rather than stored.
 *  Structurally a `DooredItem`, so it passes straight back to the reattach/drag
 *  callbacks. */
export type DoorChip = DooredItem & {
  title: string;
  /** The Surface's kind, so the Baseboard gates its label on the capability it
   *  needs (`hasTerminal`) rather than on the presence of a browser glyph. */
  kind: SurfaceKind;
  /** Browser-only presentation identity. Terminals omit it. */
  browserDisplay?: BrowserDisplayMode;
  /** A browser's tabs, read from params, when it has two or more. */
  tabCount?: number;
  /** The Workspace's preview slot (`docs/specs/dor-tool.md` -> Preview slot). */
  preview?: boolean;
  /** Its page stays live while minimized (`retainsLivePage`). */
  livePage?: boolean;
};

/** The visible-pane projection (`lath.listPanes()`). Shared by the Wall helpers,
 *  dev-server correlation, and session persistence. */
export type VisiblePane = { id: string; title: string | undefined; params: Record<string, unknown> | undefined };

export type WallMode = 'command' | 'passthrough';

export type WallSelectionKind = 'pane' | 'door' | 'workspace' | 'workspace-more' | 'workspace-new';

/** Whether the selection sits in the Workspace strip (a tab, "N more…", or the New Workspace button). */
export const isWorkspaceSelection = (kind: WallSelectionKind): boolean =>
  kind === 'workspace' || kind === 'workspace-more' || kind === 'workspace-new';

/** What in the strip a Workspace selection rests on. */
export const stripTargetOfSelection = (kind: WallSelectionKind, id: string | null): WorkspaceStripTarget =>
  kind === 'workspace-new' ? null : kind === 'workspace-more' ? WORKSPACE_MORE : id;

/** How a Workspace close was started: `prompt` for a user gesture, `silent` for
 *  `dor workspace close`. */
export type WorkspaceCloseMode = 'prompt' | 'silent';

export type DoorAfterRestoreAction =
  | 'confirm-kill'
  | {
      type: 'replace-terminal';
      newId: string;
      shellName: string;
      announce: boolean;
    };

/**
 * The restored record a Wall boots from, passed through unchanged by every
 * composition above it. A Wall with none takes Lath's fresh branch and spawns
 * one default-shell pane (docs/specs/layout.md → "Workspaces").
 */
export interface WallBootProps {
  /** A move creates an empty receiving Wall; adoption supplies its only pane. */
  emptyForMove?: boolean;
  initialPaneIds?: string[];
  restoredLathLayout?: unknown;
  initialDoors?: PersistedDoor[];
}

/** One boot record per Workspace, keyed by Workspace id — what a Window restores
 *  from, since every Workspace comes back over its own Session
 *  (docs/specs/layout.md → "Session persistence"). A Workspace with no entry
 *  boots fresh. */
export type WallBootPlans = Record<WorkspaceId, WallBootProps>;

/** A resume/restore plan as the boot props that carry it, so every host builds
 *  the same record from `resumeOrRestoreFrom` (`lib/src/lib/reconnect.ts`). */
export function wallBootFromResult(result: ReconnectResult): WallBootProps {
  return {
    initialPaneIds: result.paneIds,
    restoredLathLayout: result.lathLayout,
    initialDoors: result.doors,
  };
}

export type WallEvent =
  | { type: 'modeChange'; mode: WallMode }
  | { type: 'zoomChange'; zoomed: boolean }
  | { type: 'minimizeChange'; count: number }
  | { type: 'split'; direction: 'horizontal' | 'vertical'; source: 'keyboard' | 'mouse' | 'dor' }
  | { type: 'selectionChange'; id: string | null; kind: WallSelectionKind }
  // Fires once per pane that becomes visible on the Wall — the initial seed ids,
  // splits, dor surfaces, restores, and auto-spawn (the store-subscription leaf-id
  // diff). Lets embedders (the website tutorial) react to new panes without touching
  // the tiling engine.
  | { type: 'paneAdded'; id: string }
  | { type: 'kill'; id: string }
  // A terminal context opening on `id`, in the mode it opens on.
  | { type: 'contextOpen'; id: string; mode: ContextMode }
  | { type: 'move'; fromId: string; toId: string };
