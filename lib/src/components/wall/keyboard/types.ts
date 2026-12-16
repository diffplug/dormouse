import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { ConfirmKill } from '../../KillConfirm';
import type { DoorAfterRestoreAction, DooredItem, WallEvent, WallMode, WallSelectionKind } from '../wall-types';
import type { ContextMode, WallActions } from '../wall-context';
import type { WorkspaceId } from '../../../lib/session-types';
import type { Rect } from '../../../lib/lath/model';
import type { WorkspaceStripTarget } from '../../workspace-tab-elements';

/** The navigation/query seam the keyboard handlers read, backed by the Lath engine
 *  (docs/specs/tiling-engine.md). */
export interface WallNav {
  /** Nearest pane id in the arrow's direction, or null. */
  findInDirection(id: string, dir: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): string | null;
  /** A Surface's params (including a Door's surface-type classification), or undefined. */
  paneParams(id: string): Record<string, unknown> | undefined;
  /** Whether `id` is a live visible pane. */
  hasPane(id: string): boolean;
  /** Visible pane ids in order (Lath: pre-order leaves). */
  panes(): string[];
  /** The store's `shownRects` in window coordinates: the plane an arrow
   *  crosses between Walls on. */
  windowRects(): Map<string, Rect>;
}

/** Refs + callbacks shared by every keyboard branch. Bundled to avoid 25-arg
 *  signatures on each handler. */
export interface WallKeyboardCtx {
  nav: WallNav;
  /** Whether this Wall holds the keyboard. Listeners stay per Wall; only
   *  dispatch is gated, so an inactive Wall sees no window input. */
  activeRef: RefObject<boolean>;
  /** This Wall's Workspace. Absent on a bare Wall, which leaves the Workspace
   *  keys unbound. */
  workspaceId?: WorkspaceId;
  /** Swap two panes' surfaces (Cmd-Arrow): swap leaf identities (meta follows ids,
   *  so no companion title swap). */
  swapWithNeighbor: (fromId: string, toId: string) => void;
  modeRef: RefObject<WallMode>;
  selectedIdRef: RefObject<string | null>;
  selectedTypeRef: RefObject<WallSelectionKind>;
  doorsRef: RefObject<DooredItem[]>;
  confirmKillRef: RefObject<ConfirmKill | null>;
  renamingRef: RefObject<string | null>;
  dialogKeyboardActiveRef: RefObject<boolean>;
  wallActionsRef: RefObject<WallActions>;
  handleReattachRef: RefObject<(item: DooredItem, options?: { enterPassthrough?: boolean; afterRestore?: DoorAfterRestoreAction }) => void>;
  selectPane: (id: string) => void;
  selectDoor: (id: string) => void;
  selectWorkspace: (target: WorkspaceStripTarget) => void;
  returnToPane: () => void;
  enterPassthrough: (id: string) => void;
  enterCommandMode: () => void;
  minimizePane: (id: string) => void;
  /** Open the terminal context for a pane from a command key, in `mode`, revealed from
   *  `origin` (`.terminal-context-enter` in `lib/src/wall.css`); the terminal mode takes
   *  the keyboard into it in passthrough. */
  openTerminalContext: (id: string, options: { origin: { x: number; y: number }; mode: ContextMode }) => void;
  /** The kill gesture: `requestKill` in `lib/src/components/Wall.tsx` decides
   *  between reattach, immediate closure, and the confirm overlay. */
  requestKill: (id: string) => void;
  /** The Reopen verb (`reopenClosed` in `lib/src/components/wall/reopen.ts`). */
  reopenClosed: () => void;
  /** One press of the interrupt gesture on a pane; the last press fires it. */
  pressInterrupt: (id: string) => void;
  /** Drop a building interrupt charge, if any; any other key does. */
  clearInterrupt: () => void;
  acceptKill: () => void;
  rejectKill: () => void;
  /** The key that raised the stray-key prompt, while it shows. */
  strayKeyRef: RefObject<string | null>;
  raiseStrayKey: (key: string) => void;
  dismissStrayKey: () => void;
  setRenamingPaneId: Dispatch<SetStateAction<string | null>>;
  fireEvent: (event: WallEvent) => void;
}

/** The last pane move: its direction, the pane it left, and the pane it left
 *  selected (`at`). The breadcrumb holds only while the selection is still
 *  `at`; any other selection change (a click, a kill, a reattach) voids it. */
export interface NavHistoryRef {
  current: { direction: string; fromId: string; at: string } | null;
}

export const ARROW_OPPOSITES = {
  ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft',
  ArrowUp: 'ArrowDown', ArrowDown: 'ArrowUp',
} as const;

export type ArrowKey = keyof typeof ARROW_OPPOSITES;

export function isArrowKey(key: string): key is ArrowKey {
  return key in ARROW_OPPOSITES;
}

/** The key a command-mode verb matches. Caps Lock alone turns a letter into
 *  its lowercase verb; Shift+letter stays its own, unbound key. */
export function commandKey(e: KeyboardEvent): string {
  const capsLock = e.getModifierState?.('CapsLock') === true;
  return capsLock && !e.shiftKey && /^[A-Z]$/.test(e.key) ? e.key.toLowerCase() : e.key;
}
