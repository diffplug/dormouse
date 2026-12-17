import type { WorkspaceId } from '../../lib/session-types';
import type { PortMode } from './TerminalContextView';
import type { PortUrlEntry } from './port-url';
import { createContext, useContext, useEffect, type RefObject } from 'react';
import type { RingFrame } from '../../lib/rect-tween';
import type { SetTerminalUserTitleResult } from '../../lib/terminal-registry';
import type { WallMode } from './wall-types';
import type { RenderMode } from './agent-browser-screen';
import type { LathWallEngine } from './lath-wall-engine';

export interface PaneElementsState {
  elements: Map<string, HTMLElement>;
  version: number;
  bumpVersion: () => void;
}

export const ModeContext = createContext<WallMode>('command');
export const SelectedIdContext = createContext<string | null>(null);
/** The pane whose Surface takes the keyboard in passthrough, else null. */
export const PassthroughPaneIdContext = createContext<string | null>(null);

/** The last visible ring frame, carried between active Walls in one Window. */
export const RingHandoffContext = createContext<RefObject<RingFrame | null> | null>(null);

/** The Lath animator's per-frame signal (`LathWallEngine.subscribeFrames`),
 *  provided by LathHost. Panes moving under Lath send no render tick, so chrome
 *  portaled out of a pane re-measures it here. Null outside a LathHost: mobile,
 *  and stories without a Wall. */
export const LayoutFramesContext = createContext<LathWallEngine['subscribeFrames'] | null>(null);

/** Terminal fitting waits for committed, fully painted geometry. Standalone
 *  terminal mounts have no layout coordinator and use their resize observer. */
export const TerminalResizeContext = createContext<{
  canFit(id: string): boolean;
  subscribe(listener: () => void): () => void;
} | null>(null);

export const PaneElementsContext = createContext<PaneElementsState>({
  elements: new Map(),
  version: 0,
  bumpVersion: () => {},
});

export const DoorElementsContext = createContext<PaneElementsState>({
  elements: new Map(),
  version: 0,
  bumpVersion: () => {},
});

export interface WallActions {
  onKill: (id: string) => void;
  onMinimize: (id: string) => void;
  /** `cwd` starts the new terminal there instead of where `id` is. */
  onSplitH: (id: string | null, source?: 'keyboard' | 'mouse', cwd?: string) => void;
  onSplitV: (id: string | null, source?: 'keyboard' | 'mouse') => void;
  onZoom: (id: string) => void;
  /** A click on a pane's body or header: enter passthrough on it, acknowledging
   *  its Session (`docs/specs/alert.md` -> Engagement). */
  onClickPanel: (id: string) => void;
  /** DOM focus reached a pane with no gesture seen — a raw cross-origin frame:
   *  enter passthrough on it, acknowledging nothing. */
  onEnterPanel: (id: string) => void;
  /** The leader chord, reported by a frame holding focus: leave passthrough as
   *  an in-document dual-tap would. */
  onFrameLeader: () => void;
  /** Jump to/focus an arbitrary pane by id (visible or minimized) as a click on
   *  it would: passthrough, reattaching a Door, acknowledging its Session
   *  without input. Used by the browser header's dev-server chip to surface the
   *  terminal serving a port, and by a Workspace tab's TODO pill. */
  onFocusPane: (id: string) => void;
  onStartRename: (id: string) => void;
  onFinishRename: (id: string, value: string) => SetTerminalUserTitleResult;
  onCancelRename: () => void;
  /** Swap a surface's render backend in place, keeping its id and target URL
   *  (docs/specs/dor-browser.md → "Display Modal And Render Swaps"). screencast ↔
   *  popout is handled inside the agent-browser panel and does not route here. */
  onSwapRenderMode: (id: string, mode: RenderMode, viewport?: import('dor-lib-common/browser-viewports').BrowserViewportSetting) => void;
  /** Open a URL in a browser pane next to `id`, throwing why it could not.
   *  With no `mode`, a page's new-tab request (target=_blank / window.open,
   *  surfaced by the proxy shim), in its `newTabRenderMode`, focused
   *  (docs/specs/dor-browser.md → "Iframe Shim"); with one, a confirmed
   *  terminal link, focus-neutral as its `dor webview` would be. */
  onOpenBrowserPane?: (id: string, url: string, mode?: RenderMode) => void;
  /** Bring forward a browser pane already showing `url`, taking the focus
   *  only with `focus`; false when none does. */
  onShowOpenPage?: (url: string, focus: boolean) => boolean;
  /** A browser Surface's first launch failed: apply its `launchFallback`. */
  onBrowserLaunchFailed?: (id: string, error: string) => void;
  /** Resolve a pending tool's approval: grant and start it, or close its pane
   *  (docs/specs/dor-tool.md -> Trust). */
  onResolveToolApproval: (id: string, choice: 'upstream' | 'folder' | 'decline' | 'retry') => void;
  /** Keep a preview slot open: clear its mark (`docs/specs/dor-tool.md` ->
   *  Preview slot). A double-click on its Pane header, or Keep open in its
   *  terminal context. */
  onPinPreview?: (id: string) => void;
  /** Break a serving Tool into its plain terminal and an ordinary browser
   *  Surface beside it (`docs/specs/dor-tool.md` -> Run end). */
  onBreakTool?: (id: string) => void;
}

export const WallActionsContext = createContext<WallActions>({
  onKill: () => {},
  onMinimize: () => {},
  onSplitH: () => {},
  onSplitV: () => {},
  onZoom: () => {},
  onClickPanel: () => {},
  onEnterPanel: () => {},
  onFrameLeader: () => {},
  onFocusPane: () => {},
  onStartRename: () => {},
  onFinishRename: () => ({ accepted: true }),
  onCancelRename: () => {},
  onSwapRenderMode: () => {},
  onOpenBrowserPane: () => {},
  onResolveToolApproval: () => {},
});

/** Engine-directed writes from a pane/header (title + params). The read side is
 *  the plain `PaneProps`; writes go here because they target the tiling engine,
 *  which owns the per-leaf metadata (docs/specs/tiling-engine.md → "Pane props
 *  contract"). Wall.tsx provides the engine-backed implementation; the default is a
 *  no-op so a component renders standalone (tests, Storybook) without a provider. */
export interface PaneWriteActions {
  setTitle(id: string, title: string): void;
  updateParams(id: string, patch: Record<string, unknown>): void;
}

export const PaneWriteContext = createContext<PaneWriteActions>({
  setTitle: () => {},
  updateParams: () => {},
});

/** The Workspace this Wall renders, for Workspace-scoped settings such as
 *  alarm delivery overrides. Null outside a Wall. */
export const WorkspaceIdContext = createContext<WorkspaceId | null>(null);

/** Whether this Wall's Workspace is on screen. A hidden one stays mounted and
 *  live, so streaming bodies read this to idle, and its Surfaces count as unseen
 *  (`docs/specs/layout.md` → "Workspaces"). Default true: a bare Wall, and any
 *  component rendered outside one, is always shown. */
export const WorkspaceShownContext = createContext(true);

/** Whether this Wall holds the keyboard: it alone answers window keyboard
 *  input, takes focus back, and renders the modal hosts and key-trapping
 *  overlays (`docs/specs/layout.md` → "Workspaces"). Default true: a bare Wall,
 *  and any component rendered outside one, is always active. */
export const WorkspaceActiveContext = createContext(true);

/** Presentation: true while shown, and still while the outgoing Workspace fades
 * after it stops being shown. Null outside WorkspaceMotion: bare Walls follow
 * their shown state. */
export const WorkspaceVisibleContext = createContext<boolean | null>(null);

export const RenamingIdContext = createContext<string | null>(null);
/** Exact zoom owner for pane-local chrome. Pane chrome compares against its own id
 * rather than reading a boolean, so a partially exposed pane does not render
 * another pane's Unzoom state. */
export const ZoomedIdContext = createContext<string | null>(null);
export const WindowFocusedContext = createContext(true);

/** Whether `id`'s pane chrome draws in the active header palette: it is
 *  selected, in passthrough, in the focused window. */
export function useActiveHeader(id: string): boolean {
  const mode = useContext(ModeContext);
  const selectedId = useContext(SelectedIdContext);
  const windowFocused = useContext(WindowFocusedContext);
  return mode === 'passthrough' && selectedId === id && windowFocused;
}

/** Take one keyboard-suppression lease; the returned release drops it (idempotent). */
export type AcquireDialogKeyboard = () => () => void;

export const DialogKeyboardContext = createContext<AcquireDialogKeyboard>(() => () => {});

/** Reference-count the leases over one Wall's dialog-keyboard flag, so a dialog
 *  closing over another one leaves the survivor's suppression standing
 *  (docs/specs/layout.md → "Keyboard shortcuts (command mode)"). `onIdle`
 *  runs when the last lease is released. */
export function createDialogKeyboardCoordinator(
  activeRef: { current: boolean },
  onIdle?: () => void,
): AcquireDialogKeyboard {
  let ownerCount = 0;
  return () => {
    ownerCount += 1;
    activeRef.current = true;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      ownerCount = Math.max(0, ownerCount - 1);
      activeRef.current = ownerCount > 0;
      if (ownerCount === 0) onIdle?.();
    };
  };
}

/** Hold one independently reference-counted lease while `active`; unmounting
 *  releases it. `acquireOverride` is for a caller that sits above its own
 *  `DialogKeyboardContext.Provider` (Wall itself) and so cannot read the context. */
export function useDialogKeyboardOwner(active: boolean, acquireOverride?: AcquireDialogKeyboard): void {
  const contextAcquire = useContext(DialogKeyboardContext);
  const acquire = acquireOverride ?? contextAcquire;
  useEffect(() => (active ? acquire() : undefined), [acquire, active]);
}

/** What the context shows: the Surface's properties, or its auxiliary terminal (a Tool's own). */
export type ContextMode = 'properties' | 'aux';

export interface TerminalContextOpenOptions {
  warning?: string;
  /** Default `properties`. */
  mode?: ContextMode;
  /** Focus the terminal, once it shows, rather than the context's controls. */
  focusTerminal?: boolean;
  /** Viewport coordinates the reveal grows from. */
  origin?: { x: number; y: number };
}

/** One opening of the terminal context; `closing` while its exit plays. What it shows is
 *  held apart (`ContextView`), so switching never makes a new opening. */
export type TerminalContextState = { id: string; closing?: boolean } & Omit<TerminalContextOpenOptions, 'mode' | 'focusTerminal'>;

/** What the context shows, and whether the terminal should take the keyboard
 *  once it shows: each new `focusRequest` focuses the terminal once it shows. */
export type ContextView = { mode: ContextMode; focusRequest?: number };

/** Whether the context mounted for `id` shows its terminal, which then belongs to it. */
export const contextShowsTerminal = (context: { mounted: TerminalContextState | null; mode: ContextMode }, id: string) =>
  context.mounted?.id === id && context.mode === 'aux';

export interface TerminalContextValue {
  /** The Session holding the context's input — null while none is open or one is exiting. */
  id: string | null;
  /** The context that is rendered, an exiting one included; read only by its leaf. */
  mounted: TerminalContextState | null;
  /** What the mounted context shows; an opening sets it, and the context's own switch changes it. */
  mode: ContextMode;
  focusRequest?: number;
  /** `focusTerminal`: also focus the terminal once it shows. */
  setMode(mode: ContextMode, focusTerminal?: boolean): void;
  /** A context terminal took the keyboard: the Wall is in passthrough on its source. */
  terminalFocused(): void;
  open(id: string, options?: TerminalContextOpenOptions): void; close(): void;
  promote(id: string): Promise<void>;
  openPort(id: string, entry: PortUrlEntry, mode: PortMode): Promise<void>;
  /** Open the improve modal for Tool `id`. */
  improve(id: string): void;
}

/** No Wall: nothing open, and every action does nothing. */
export const NO_TERMINAL_CONTEXT: TerminalContextValue = { id: null, mounted: null, mode: 'properties', setMode: () => {}, terminalFocused: () => {}, open: () => {}, close: () => {}, promote: async () => {}, openPort: async () => {}, improve: () => {} };
export const TerminalContextContext = createContext(NO_TERMINAL_CONTEXT);
