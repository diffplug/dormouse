import { captureToolParams } from './wall/tool-transfer';
import { ShellSpawnNotice, type ShellSpawnNoticeState } from './wall/ShellSpawnNotice';
import { isWorkspaceTransferPending } from '../lib/window-session-aggregator';
import { TerminalContextContext, type ContextMode, type ContextView, type TerminalContextOpenOptions, type TerminalContextState } from './wall/wall-context';
import { TERMINAL_CONTEXT_EXIT_MS } from './design';
import { motionIsInstant } from '../lib/ui-geometry';
import type { PortMode } from './wall/TerminalContextView';
import type { PortUrlEntry } from './wall/port-url';
import { beginPromotion, cancelPromotion, closeAuxParent, finishPromotion, getAux, auxHasWork } from '../lib/aux-terminal';
import { isAuxSession } from '../lib/terminal-store';
import { programSummary } from '../lib/program-status';
import { useRef, useState, useEffect, useCallback, useMemo, useSyncExternalStore, lazy, Suspense, type ReactNode } from 'react';
import { Baseboard } from './Baseboard';
import { WORKSPACE_MORE, workspaceTabElement, type WorkspaceStripTarget } from './workspace-tab-elements';
import { collapseWorkspace, restoreWorkspaceMotion, workspaceIsCollapsed } from './workspace-motion';
import { ExternalLinkModalHost } from './ExternalLinkModalHost';
import { ToolEditorCloseModalHost } from './ToolEditorCloseModalHost';
import { confirmToolEditorsClose, saveToolEditor, toolEditorLabel, UNSAVED_TOOL_REFUSAL } from '../lib/tool-editor';
import { toolChatField } from '../lib/tool-chat-store';
import type { SurfaceCloseResult } from 'remote-lib-common';
import { registerClientCloser, type ClientCloseConsent } from '../remote/burrow/client-close';
import { closeForClient } from './wall/close-for-client';
import { isToolDirty } from './ToolDirtyIndicator';
import { AgentBrowserScreenModalHost } from './AgentBrowserScreenModalHost';
import { ToolImproveModalHost } from './wall/ToolImproveModal';
// Lazy so the Burrow stack (relay/WebSocket/enrollment + the
// window.dormouseBurrow console hook) loads only where `enableBurrow` is set.
const RemotePairingModalHost = lazy(() =>
  import('../remote/burrow/RemotePairingModalHost').then((m) => ({
    default: m.RemotePairingModalHost,
  })),
);
import { getAgentBrowserScreenController } from './wall/agent-browser-screen';
import { BROWSER_PROVIDER_GUI, hostSupportsBrowser, providerUnavailable } from './wall/browser-automation';
import { newTabRenderMode } from './wall/IframePanel';
import { parseRenderMode, renderModeHasTabs, type BrowserAutomationProvider } from 'dor-lib-common/browser-providers';
import { isToolRender, readToolLaunch, toolOriginOf } from '../lib/platform/tool-types';
import { acquireAgentBrowserSurfaceController, closeBrowserSurface, getAgentBrowserSurfaceController, requestBrowserRenderMode } from './wall/agent-browser-surface-controller';
import { KILL_CONFIRM_MS, KILL_SHAKE_MS, KillConfirmOverlay, randomKillChar, type ConfirmKill } from './KillConfirm';
import { INTERRUPT_PRESSES, INTERRUPT_WINDOW_MS, InterruptChargeModal } from './InterruptCharge';
import { stringParam } from './wall/dor-control-shared';
import { StrayKeyModal } from './StrayKeyPrompt';
import { resolvePaneElement } from './wall/resolve-pane-element';
import { messageOf } from '../lib/errors';
import {
  acknowledgeSession,
  clearLocalSurfaceActivity,
  disposeSession,
  focusSession,
  setPendingShellOpts,
  getDefaultShellOpts,
  getInheritableCwd,
  getTerminalPaneState,
  getTerminalPaneStateSnapshot,
  getActivitySnapshot,
  getOrCreateTerminal,
  getTerminalInstance,
  launchAtPrompt,
  setTerminalUserTitle,
  UNNAMED_PANEL_TITLE,
  writeUserInput,
} from '../lib/terminal-registry';
import {
  createTerminalPaneState,
  deriveSurfaceLabel,
} from '../lib/terminal-state';
import { getPlatform } from '../lib/platform';
import type {
  Surface as DorSurface,
  ResolvedSplitDirection as DorResolvedSplitDirection,
  ParseResult,
  SurfaceRenderMode as DorSurfaceRenderMode,
  SurfaceView as DorSurfaceView,
} from 'dor/commands/types';
import { hasBrowser, hasTerminal } from 'dor/commands/types';
import { compareSurfaceIds, maxSurfaceIdNumber } from 'dor/protocol';
import { DEFAULT_WORKSPACE_ID, type WorkspaceId } from '../lib/session-types';
import { clearWorkspaceSurfaces, setWorkspaceSurfaces } from '../lib/workspace-surfaces';
import { nextTodoMember, type NextMemberKind } from '../lib/workspace-union';
import { deriveDisplayedSurfaceLabel } from '../lib/session-label';
import { getWorkspace, getWorkspacesSnapshot, isSidebarWorkspace, isWorkspaceShown, setActiveWorkspace, subscribeToWorkspaces } from '../lib/workspace-store';
import { getWorkspaceUiSnapshot, subscribeToWorkspaceUi } from '../lib/workspace-ui-store';
import { awaitWallEmpty } from './wall/close-all';
import { closeKind, isReplaceableShell, type CloseKind } from './wall/close-kind';
import { registerWallHandle, type WallHandle } from './wall/wall-handles';
import { mintSurfaceId, seedSurfaceIds } from '../lib/surface-ids';
import { prepareWorkspaceTransfer } from './wall/workspace-transfer';
import { installDorControlRouter } from './wall/dor-control-router';
import { reopenClosed } from './wall/reopen';
import { addPendingKill, finalizePendingKills, isOwnPendingKill, pendingKillKey, restorePendingKill, type PendingKill } from '../lib/pending-kills';
import { isDelayedKillEnabled } from '../lib/labs-settings';
import { remove as removeFromTree, type DropTarget, type RestoreToken } from '../lib/lath/ops';
import { pushReopenRecord, type SurfaceReopenRecord } from '../lib/reopen-stack';
import { reopenPane } from '../lib/session-restore';
import { leaves, type Edge, type LathTree } from '../lib/lath/model';
import { useDynamicPalette } from '../lib/themes/use-dynamic-palette';
import {
  resolveRenderMode,
  agentBrowserSessionFromParams,
  launchFallbackFromParams,
  toolBrowserLaunchParams,
  type LaunchFallback,
  browserDisplayModeFromParams,
  browserTabsFromParams,
  tabsToParams,
  retainsLivePage,
  browserUrlFromParams,
  surfaceKindFromParams,
  isPreviewSlotParams, isToolParams, matchesToolKey, namespacedToolKey, toolFace, toolListIdentity, toolPendingFromParams,
} from './wall/browser-surface';
import { usePreviewSlotPin } from './wall/preview-slot';
import { browserSurfaceUrl, hostPathDisplay, iframeRefusal } from './wall/browser-url';
import { WorkspaceSelectionOverlay } from './wall/WorkspaceSelectionOverlay';
import { surfaceWorkspaceDrag } from './wall/surface-workspace-drag';
import type { DragController } from './wall/lath-drag-controller';
import { LathHost } from './wall/LathHost';
import {
  type LathWallEngine,
  createLathWallEngine,
  terminalLeafMeta,
  browserLeafMeta,
  shouldParkOnMinimize,
  edgeForDorDirection,
  directionForArrow,
  persistableLeafMeta,
} from './wall/lath-wall-engine';
import type { LeafMeta } from '../lib/lath/persistence';
import { nearestInDirection } from '../lib/lath/layout';
import { useToolServing } from './wall/use-tool-serving';
import { endToolDesignation, useToolRunEnd } from './wall/use-tool-run-end';
import { useToolReaper } from './wall/use-tool-reaper';
import { rehydrateTool } from './wall/tool-reaper';
import type { WallNav } from './wall/keyboard/types';
import { useWallKeyboard } from './wall/use-wall-keyboard';
import { useSessionPersistence } from './wall/use-session-persistence';
import { useDevServerPortCorrelation } from './wall/use-dev-server-ports';
import { useAlertDelivery } from './wall/use-alert-delivery';
import { queueToolSpawn, restartSurfaceInPlace, toolRunCommand, useDorControl, waitForToolRun } from './wall/use-dor-control';
import { useWindowFocused } from './wall/use-window-focused';
import { keyboardFocusLost, watchKeyboardFocus } from './wall/parked-focus';
import { useEngagementFocus } from './wall/use-engagement-focus';
import {
  DialogKeyboardContext,
  DoorElementsContext,
  ModeContext,
  WorkspaceActiveContext,
  WorkspaceShownContext,
  WorkspaceIdContext,
  PaneElementsContext,
  PaneWriteContext,
  PassthroughPaneIdContext,
  WallActionsContext,
  RenamingIdContext,
  SelectedIdContext,
  WindowFocusedContext,
  ZoomedIdContext,
  createDialogKeyboardCoordinator,
  type PaneWriteActions,
  type WallActions,
} from './wall/wall-context';
import { isWorkspaceSelection } from './wall/wall-types';
import type { DoorAfterRestoreAction, DoorChip, DooredItem, WallBootProps, WallEvent, WallMode, WallSelectionKind } from './wall/wall-types';

type ShellSpawnRequest = {
  shell?: string;
  args?: string[];
  name?: string;
  replaceUntouched?: boolean;
  announce?: boolean;
};

export type { DoorChip, WallEvent, WallMode } from './wall/wall-types';
export {
  ModeContext,
  WallActionsContext,
  RenamingIdContext,
  SelectedIdContext,
} from './wall/wall-context';
export type { WallActions } from './wall/wall-context';
export { TerminalPaneHeader } from './wall/TerminalPaneHeader';

/** What a pending kill's entry calls each kind of Surface. */
const SURFACE_KIND_LABEL = { terminal: 'Terminal', tool: 'Tool', browser: 'Browser' } as const;

function persistedPanelTitle(title: string | null | undefined): string {
  const trimmed = title?.trim();
  return trimmed || UNNAMED_PANEL_TITLE;
}

function surfaceRenderModeFromParams(params: unknown): DorSurfaceRenderMode | null {
  // Same capability gate as the row's `url`, so both browser-side fields answer
  // "does this Surface have a browser?" one way.
  return hasBrowser(surfaceKindFromParams(params)) ? resolveRenderMode(params) : null;
}

/** Stage `id`'s shell as the current default selection, started in `cwd`. Stages
 *  nothing when neither is set, leaving the host's own default shell and cwd. */
function stageDefaultShell(id: string, cwd: string | undefined): void {
  const defaults = getDefaultShellOpts();
  if (defaults?.shell || cwd) setPendingShellOpts(id, { shell: defaults?.shell, args: defaults?.args, cwd });
}

/** Put a fresh terminal `newId` in `id`'s slot, atomically (no transient
 *  add/remove), and tear `id` down as a kill does. */
function replaceWithTerminal(lath: LathWallEngine, id: string, newId: string): void {
  closeAuxParent(id);
  void closeBrowserSurface(id, lath.getMeta(id)?.params);
  lath.store.replaceLeaf(id, newId, terminalLeafMeta());
  disposeSession(id);
  clearLocalSurfaceActivity(id);
}

// --- Main component ---

/** When each Surface last took the Window's focus: selected while its Wall's Workspace is active.
 *  Kept by id across Walls, so a Surface moved to another Workspace keeps it; `dor chat open`
 *  reveals the most recent of several. */
const surfaceFocusedAt = new Map<string, number>();

export function Wall({
  initialPaneIds,
  initialMode = 'command',
  restoredLathLayout,
  initialDoors,
  emptyForMove = false,
  onEvent,
  baseboardNotice,
  baseboardControls = true,
  baseboardHint = true,
  dialogHost,
  enableBurrow = false,
  workspaceId,
  shown = true,
  active = true,
}: WallBootProps & {
  initialMode?: WallMode;
  onEvent?: (event: WallEvent) => void;
  baseboardNotice?: ReactNode;
  /** Whether the Baseboard carries the window-level controls beside its Doors;
   *  a sidebar's shows Doors only. */
  baseboardControls?: boolean;
  /** Whether the Baseboard may show the command-mode hint: in a Window, only
   *  the leftmost shown Wall's does. */
  baseboardHint?: boolean;
  /**
   * Host-provided modal host(s) (e.g. the standalone teardown dialog), mounted
   * beside the built-in modal hosts inside the Wall's `DialogKeyboardContext`
   * provider, so one may suppress command-mode keyboard dispatch while visible.
   */
  dialogHost?: ReactNode;
  /**
   * Opt in to the Burrow (the "Pocket" pairing seam). The website playground
   * leaves it off, so the Burrow stack never loads there.
   */
  enableBurrow?: boolean;
  /**
   * The Workspace this Wall renders. Absent means the host mounts one Wall for
   * the whole page (VS Code): it still registers a
   * handle, under `DEFAULT_WORKSPACE_ID`, so the `dor` router always finds it.
   */
  workspaceId?: WorkspaceId;
  /**
   * Whether this Wall's Workspace is on screen. A hidden Wall stays mounted and
   * live, but its terminals detach and its Surfaces count as unseen
   * (docs/specs/layout.md → "Workspaces").
   */
  shown?: boolean;
  /**
   * Whether this Wall holds the keyboard. An inactive Wall dispatches no window
   * input, renders no modal host, and presents as a Wall in an unfocused window
   * (docs/specs/layout.md → "Workspaces").
   */
  active?: boolean;
} = {}) {
  const effectiveWorkspaceId = workspaceId ?? DEFAULT_WORKSPACE_ID;
  const activeRef = useRef(active);
  activeRef.current = active;
  const [terminalContext, setTerminalContext] = useState<TerminalContextState | null>(null);
  const [contextView, setContextView] = useState<ContextView>({ mode: 'properties' });
  /** The Tool whose improve modal is open. */
  const [improving, setImproving] = useState<string | null>(null);
  const closeImprove = useCallback(() => setImproving(null), []);
  const focusRequests = useRef(0);
  const terminalContextRef = useRef(terminalContext);
  terminalContextRef.current = terminalContext;
  const contextLaunchGeneration = useRef(0);
  const contextPortLaunches = useRef(new Map<string, { done: Promise<void>; cancel(): void }>());
  const cancelContextPortLaunches = useCallback(() => {
    contextLaunchGeneration.current += 1;
    for (const launch of contextPortLaunches.current.values()) launch.cancel();
    contextPortLaunches.current.clear();
  }, []);
  // An opening owns its pending launches, including while its exit animates;
  // the Wall going inactive cancels them, since a launch ends by taking focus.
  useEffect(() => () => cancelContextPortLaunches(), [terminalContext, active, cancelContextPortLaunches]);
  // Remove a closing context once its exit has played. A reopen or replacement
  // changes the state object, so the cleanup cancels the stale removal; the
  // identity check covers a timer that fires before that cleanup is flushed.
  useEffect(() => {
    if (!terminalContext?.closing) return;
    const timer = setTimeout(() => setTerminalContext(current => current === terminalContext ? null : current), TERMINAL_CONTEXT_EXIT_MS);
    return () => clearTimeout(timer);
  }, [terminalContext]);
  // The Lath engine handle — Dormouse's tiling engine. Constructed lazily exactly
  // once per Wall mount, so `createLathWallEngine` is not re-invoked each render
  // (docs/specs/tiling-engine.md).
  const lathRef = useRef<LathWallEngine | null>(null);
  if (lathRef.current === null) lathRef.current = createLathWallEngine();
  const lath = lathRef.current;
  /** What a user close of this Surface does (`closeKind`). A Tool is never a
   *  trivial close: input to either of its capabilities is input to the Tool
   *  (docs/specs/dor-tool.md → The tool capability set). */
  const closeKindOf = (id: string): CloseKind => closeKind(id, lath.getMeta(id)?.params);
  const canReplaceShell = (id: string) => isReplaceableShell(id, lath.getMeta(id)?.params);
  // One reference-counted lease per open dialog: overlapping dialogs each hold
  // their own, so the one closing cannot release the other's suppression.
  const dialogKeyboardActiveRef = useRef(false);
  const dialogsClosedRef = useRef<() => void>(() => {});
  const [acquireDialogKeyboard] = useState(() => createDialogKeyboardCoordinator(dialogKeyboardActiveRef, () => dialogsClosedRef.current()));

  // Mutable maps shared via context — consumers must call bumpVersion() after
  // any mutation so that dependent effects/components re-run.
  const paneElementsRef = useRef(new Map<string, HTMLElement>());
  const paneElements = paneElementsRef.current;
  const [paneElementsVersion, setPaneElementsVersion] = useState(0);
  const doorElementsRef = useRef(new Map<string, HTMLElement>());
  const doorElements = doorElementsRef.current;
  const [doorElementsVersion, setDoorElementsVersion] = useState(0);
  const bumpPaneElementsVersion = useCallback(() => {
    setPaneElementsVersion((v) => v + 1);
  }, []);
  const bumpDoorElementsVersion = useCallback(() => {
    setDoorElementsVersion((v) => v + 1);
  }, []);
  // Memoize the context payloads so a Wall re-render only hands consumers a new object
  // when the version actually bumps (the map + bumper identities are already stable).
  const paneElementsContextValue = useMemo(
    () => ({ elements: paneElements, version: paneElementsVersion, bumpVersion: bumpPaneElementsVersion }),
    [paneElements, paneElementsVersion, bumpPaneElementsVersion],
  );
  const doorElementsContextValue = useMemo(
    () => ({ elements: doorElements, version: doorElementsVersion, bumpVersion: bumpDoorElementsVersion }),
    [doorElements, doorElementsVersion, bumpDoorElementsVersion],
  );

  // Selection/focus/mode policy lives here in the Wall; Lath owns only geometry.
  const [mode, setMode] = useState<WallMode>(initialMode);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedType, setSelectedType] = useState<WallSelectionKind>('pane');
  /** The Session an open terminal context holds — null while none is open or one is exiting. */
  const contextSourceId = terminalContext && !terminalContext.closing ? terminalContext.id : null;
  /** The pane whose Surface takes the keyboard in passthrough. */
  const passthroughPaneId = mode === 'passthrough' && selectedType === 'pane' ? selectedId : null;
  const lastPaneIdRef = useRef<string | null>(null);
  const doorKillReturnRef = useRef<{ id: string; neighbors: string[] } | null>(null);

  const windowFocused = useWindowFocused();
  useDynamicPalette();

  // UI state
  const [confirmKill, setConfirmKill] = useState<ConfirmKill | null>(null);
  // Presses of the interrupt gesture on the selected pane (docs/specs/layout.md
  // -> "Interrupt gesture"). The ref leads the state, as the stray key's does.
  const [interruptCount, setInterruptCountState] = useState(0);
  const interruptCountRef = useRef(0);
  const interruptLapseRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The key that raised the stray-key prompt. The ref leads the state so the
  // next key of the same burst already finds the prompt up.
  const [strayKey, setStrayKey] = useState<string | null>(null);
  const strayKeyRef = useRef<string | null>(null);
  const raiseStrayKey = useCallback((key: string) => {
    strayKeyRef.current = key;
    setStrayKey(key);
  }, []);
  const dismissStrayKey = useCallback(() => {
    strayKeyRef.current = null;
    setStrayKey(null);
  }, []);
  const [renamingPaneId, setRenamingPaneId] = useState<string | null>(null);
  // Runtime Doors carry id + token only; the restored rows' metadata goes into the
  // store via the seed effect below.
  const [doors, setDoors] = useState<DooredItem[]>(
    () => (initialDoors ?? []).map((door) => ({ id: door.id, token: door.token })),
  );
  // The Door being dragged out of the baseboard: the item + the press point LathHost
  // starts its threshold-gated external drag from. Non-null feeds LathHost's
  // external-drag hit-testing; the chip stays in `doors` until it lands on a target.
  const [doorDrag, setDoorDrag] = useState<{ item: DooredItem; startX: number; startY: number } | null>(null);
  // Zoom is presentation state the store owns (`zoomedId`, cleared when a kill/replace
  // removes the zoomed leaf). Subscribe to the id (not only its boolean projection)
  // because focus policy needs to know whether a transition stays on that exact pane.
  const zoomedId = useSyncExternalStore(lath.store.subscribe, () => lath.store.getSnapshot().zoomedId);
  const zoomed = zoomedId !== null;
  const [shellSpawnNotice, setShellSpawnNotice] = useState<ShellSpawnNoticeState | null>(null);
  const shellSpawnNoticeCounterRef = useRef(0);
  // Keep the approval prompt mounted until its shell launch is fully staged.
  // The Set suppresses duplicate button clicks without exposing the terminal
  // half early (toolPending is the render-time no-PTY guard).
  const toolApprovalsInFlightRef = useRef<Set<string>>(new Set());

  // Use refs so the capture-phase listener always sees latest state without re-registering
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const selectedTypeRef = useRef(selectedType);
  selectedTypeRef.current = selectedType;
  useEffect(() => {
    if (active && selectedType === 'pane' && selectedId !== null) surfaceFocusedAt.set(selectedId, Date.now());
  }, [active, selectedId, selectedType]);
  const doorsRef = useRef(doors);
  doorsRef.current = doors;
  // Door chip labels and browser-display identities live in the store, so Wall
  // has to re-render when either changes — but only then. Subscribing to this
  // narrow joined projection (rather than `revision`) keeps a running parked
  // browser current without waking Wall on every unrelated commit. A tab
  // count here only signals a change; the chips validate the tabs.
  const doorDisplayMetadata = useSyncExternalStore(lath.store.subscribe, () => {
    const meta = lath.store.getSnapshot().leafMeta;
    return doorsRef.current.map((door) => {
      const leaf = meta.get(door.id);
      return `${leaf?.title ?? ''}\u0001${surfaceKindFromParams(leaf?.params)}\u0001${browserDisplayModeFromParams(leaf?.params) ?? ''}\u0001${isPreviewSlotParams(leaf?.params)}\u0001${retainsLivePage(leaf?.params)}\u0001${(leaf?.params as { tabs?: { length?: number } } | undefined)?.tabs?.length ?? ''}`;
    }).join('\u0000');
  });
  // The Baseboard's chips: the runtime Doors plus the store's current fallback title
  // for each, projected per render rather than stored, so no copy can go stale.
  const doorChips = useMemo<DoorChip[]>(
    () => doors.map((door) => {
      const meta = lath.getMeta(door.id);
      return {
        ...door,
        title: persistedPanelTitle(meta?.title),
        kind: surfaceKindFromParams(meta?.params),
        browserDisplay: browserDisplayModeFromParams(meta?.params),
        tabCount: browserTabsFromParams(meta?.params)?.urls.length,
        ...(isPreviewSlotParams(meta?.params) ? { preview: true } : {}),
        ...(retainsLivePage(meta?.params) ? { livePage: true } : {}),
      };
    }),
    // `doorDisplayMetadata` is the store read
    [doors, lath, doorDisplayMetadata],
  );
  const confirmKillRef = useRef(confirmKill);
  /** Surfaces with a `closeSurface` in flight. */
  const pendingSurfaceCloses = useRef(new Set<string>());
  const isClosingSurface = useCallback((id: string) => pendingSurfaceCloses.current.has(id), []);
  confirmKillRef.current = confirmKill;

  // The navigation/query seam for the keyboard handlers, backed by the engine + its
  // store. State queries (`neighborOf` / `has` / pre-order `leafIds`) go straight to
  // the store; `paneParams` reads the engine's meta projection.
  const tilingRef = useRef<HTMLDivElement>(null);
  const nav = useMemo<WallNav>(() => ({
    findInDirection: (id, dir) => lath.store.neighborOf(id, directionForArrow(dir)),
    paneParams: (id) => lath.getMeta(id)?.params,
    hasPane: (id) => lath.store.has(id),
    panes: () => lath.store.leafIds(),
    windowRects: () => {
      const rects = lath.store.shownRects();
      const box = tilingRef.current?.getBoundingClientRect();
      if (box) for (const [id, r] of rects) rects.set(id, { ...r, x: r.x + box.left, y: r.y + box.top });
      return rects;
    },
  }), [lath]);
  const renamingRef = useRef(renamingPaneId);
  renamingRef.current = renamingPaneId;
  const shakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!confirmKill && shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
  }, [confirmKill]);

  /** Each press restarts the window; the charge lapses with it. */
  const setInterruptCount = useCallback((count: number) => {
    interruptCountRef.current = count;
    setInterruptCountState(count);
    if (interruptLapseRef.current) clearTimeout(interruptLapseRef.current);
    interruptLapseRef.current = count ? setTimeout(() => setInterruptCount(0), INTERRUPT_WINDOW_MS) : null;
  }, []);

  useEffect(() => () => {
    if (interruptLapseRef.current) clearTimeout(interruptLapseRef.current);
    if (shakeTimerRef.current) clearTimeout(shakeTimerRef.current);
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
  }, []);

  // --- External event notifications ---
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const fireEvent = useCallback((event: WallEvent) => {
    onEventRef.current?.(event);
  }, []);

  // Confirm runs the kill (its fade) concurrently with the prompt's fade, so the
  // pane begins fading while the prompt is still leaving.
  const rejectKill = useCallback(() => {
    const ck = confirmKillRef.current;
    if (!ck || ck.exit) return;
    doorKillReturnRef.current = null;
    const staged = { ...ck, exit: 'shake' as const };
    setConfirmKill(staged);
    // Only this prompt: a Kill clicked meanwhile may have raised the next one.
    shakeTimerRef.current = setTimeout(() => setConfirmKill(current => current === staged ? null : current), KILL_SHAKE_MS);
  }, []);

  useEffect(() => { onEventRef.current?.({ type: 'modeChange', mode }); }, [mode]);
  useEffect(() => { onEventRef.current?.({ type: 'zoomChange', zoomed }); }, [zoomed]);
  useEffect(() => { onEventRef.current?.({ type: 'minimizeChange', count: doors.length }); }, [doors]);
  useEffect(() => { onEventRef.current?.({ type: 'selectionChange', id: selectedId, kind: selectedType }); }, [selectedId, selectedType]);
  // The prompt answers for the selection and mode it was raised in; a click
  // elsewhere, a mode change, or a kill prompt takes it down.
  // So does an interrupt charge.
  useEffect(() => {
    dismissStrayKey();
    setInterruptCount(0);
  }, [dismissStrayKey, setInterruptCount, mode, selectedId, selectedType, active, confirmKill]);

  // --- Aux terminals ---

  /** Zoom belongs to the selected pane (docs/specs/layout.md → "Zoom"), so every
   *  selection off its owner starts the return to the tiled layout. `keepId` is the
   *  pane the selection lands on, or null when it leaves panes (a Door, a Workspace
   *  tab). `setZoomed` no-ops when already there. */
  const releaseZoomExcept = useCallback((keepId: string | null = null) => {
    if (lath.store.getSnapshot().zoomedId !== keepId) lath.store.setZoomed(null);
  }, [lath]);

  /** Select a pane: the Wall state is the sole selection authority (Lath has no
   *  concept of selection/activation). */
  const setSelection = useCallback((id: string | null, type: WallSelectionKind) => {
    if (type !== 'pane' || navHistory.current?.at !== id) navHistory.current = null;
    selectedIdRef.current = id;
    selectedTypeRef.current = type;
    setSelectedId(id);
    setSelectedType(type);
  }, []);

  const selectPane = useCallback((id: string) => {
    if (doorKillReturnRef.current?.id !== id) doorKillReturnRef.current = null;
    releaseZoomExcept(id);
    lastPaneIdRef.current = id;
    setSelection(id, 'pane');
  }, [releaseZoomExcept, setSelection]);

  const selectDoor = useCallback((id: string) => {
    if (doorKillReturnRef.current?.id !== id) doorKillReturnRef.current = null;
    releaseZoomExcept();
    setSelection(id, 'door');
  }, [releaseZoomExcept, setSelection]);

  /** The last selected pane while it is still live, else the first live pane. */
  const livePaneId = useCallback((): string | undefined => {
    const last = lastPaneIdRef.current;
    return last && nav.hasPane(last) ? last : nav.panes()[0];
  }, [nav]);

  const returnToPane = useCallback(() => {
    const id = livePaneId();
    if (id) selectPane(id);
  }, [livePaneId, selectPane]);

  const selectWorkspace = useCallback((target: WorkspaceStripTarget) => {
    doorKillReturnRef.current = null;
    // The strip draws a change to its overflow a render after the store has
    // it: a dropdown tab about to be shown, or "N more…" about to appear.
    const { overflowIds } = getWorkspaceUiSnapshot();
    const pending = target === WORKSPACE_MORE ? overflowIds.length > 0 : target !== null && overflowIds.includes(target);
    if (workspaceId === undefined || (!pending && !workspaceTabElement(target))) return;
    releaseZoomExcept();
    if (target === null) setSelection('+', 'workspace-new');
    else if (target === WORKSPACE_MORE) setSelection('…', 'workspace-more');
    else setSelection(target, 'workspace');
  }, [workspaceId, releaseZoomExcept, setSelection]);

  // A highlighted tab that leaves the strip hands its place on: a closed one to
  // the panes, one gone into the dropdown to "N more…", and that, once nothing
  // overflows, to `+`.
  useEffect(() => {
    const reconcile = () => {
      const id = selectedIdRef.current;
      const type = selectedTypeRef.current;
      // Only a selection in the strip has anything to reconcile.
      if (type === 'workspace-more') {
        if (getWorkspaceUiSnapshot().overflowIds.length === 0) selectWorkspace(null);
        return;
      }
      if (type !== 'workspace' || !id) return;
      const snapshot = getWorkspacesSnapshot();
      const { overflowIds } = getWorkspaceUiSnapshot();
      if (!snapshot.workspaces.some(workspace => workspace.id === id)) {
        returnToPane();
      } else if (overflowIds.includes(id) && !isWorkspaceShown(id, snapshot)) {
        selectWorkspace(WORKSPACE_MORE);
      }
    };
    const unsubscribes = [subscribeToWorkspaces(reconcile), subscribeToWorkspaceUi(reconcile)];
    return () => unsubscribes.forEach(unsubscribe => unsubscribe());
  }, [returnToPane, selectWorkspace]);

  const removeDoor = useCallback((id: string) => {
    const nextDoors = doorsRef.current.filter(d => d.id !== id);
    doorsRef.current = nextDoors;
    setDoors(nextDoors);
  }, []);

  // The selection tail of a surface-adding op. A non-focus-neutral add selects the
  // new pane; a focus-neutral add moves selection onto it only when it replaced the
  // pane the user was selected on.
  const settleAddSelection = useCallback((focusNeutral: boolean, selectionReplaced: boolean, newId: string): boolean => {
    if (!focusNeutral || selectionReplaced) { selectPane(newId); return true; }
    return false;
  }, [selectPane]);

  const showShellSpawnNotice = useCallback((id: string, text: string, duration = 1500) => {
    setShellSpawnNotice({
      id,
      text,
      nonce: ++shellSpawnNoticeCounterRef.current,
      duration,
    });
  }, []);
  const expireShellSpawnNotice = useCallback((nonce: number) => {
    setShellSpawnNotice(current => current?.nonce === nonce ? null : current);
  }, []);

  const transferRefusal = useCallback((id?: string): string | null => {
    if (!isWorkspaceTransferPending(effectiveWorkspaceId)) return null;
    const reason = 'Workspace is transferring';
    if (id) showShellSpawnNotice(id, reason);
    return reason;
  }, [effectiveWorkspaceId, showShellSpawnNotice]);

  /** A dirty Tool's consent just before its document goes, and nothing changed
   *  while asking (`docs/specs/dor-tool.md` -> Closing unsaved Tools). */
  const consentDocumentGone = useCallback(async (id: string, params: unknown): Promise<boolean> => (
    await confirmToolEditorsClose([id]) && !transferRefusal(id) && lath.getMeta(id)?.params === params
  ), [lath, transferRefusal]);

  /** Why the aux terminal's running work (or a failed inspection) blocks closing its
   *  source, or null when the source may close
   *  (docs/specs/terminal-context.md → Promotion and source closure). A command's
   *  refusal names the aux terminal, which `dor read` and `dor kill` reach. */
  const auxRefusal = useCallback(async (id: string, command = false): Promise<string | null> => {
    let aux = getAux(id);
    while (aux) {
      let warning: string | null = null;
      try {
        if (await auxHasWork(aux)) {
          warning = command
            ? `surface '${id}' has an aux terminal '${aux.id}' with running work; read it with \`dor read ${aux.id}\`, stop it with \`dor kill ${aux.id}\`, then kill this Surface again`
            : 'The aux terminal has running work. Stop it there, then close this terminal again.';
        }
      } catch (error) {
        warning = command
          ? `Could not inspect aux terminal '${aux.id}' processes: ${messageOf(error)}`
          : `Could not inspect aux terminal processes: ${messageOf(error)}`;
      }
      // A reset or promotion can finish while host inspection is pending; the
      // replacement is inspected in turn.
      if (getAux(id) === aux) return warning;
      aux = getAux(id);
    }
    return null;
  }, []);

  /** Reveal a source whose closure its aux terminal refused, with the reason. */
  const revealRefusal = useCallback((id: string, warning: string) => {
    const door = doorsRef.current.find(item => item.id === id);
    // Command mode, as `requestKill`'s own Door path: the overlay takes focus.
    if (door) handleReattachRef.current(door, { enterPassthrough: false });
    setConfirmKill(null);
    setTerminalContext({ id, warning });
    setContextView({ mode: 'aux' });
  }, []);

  /** Selection after the selected Surface is killed: in command mode, the next
   *  surviving Door of a kill gesture's neighbors, else the first live pane. */
  const selectAfterKill = useCallback((doorNeighbors: string[] | null): void => {
    const nextDoor = modeRef.current === 'command' && doorNeighbors
      ? doorNeighbors.find(neighbor => doorsRef.current.some(door => door.id === neighbor)) ?? doorsRef.current[0]?.id
      : null;
    if (nextDoor) { selectDoor(nextDoor); return; }
    const survivorId = lath.listPanes()[0]?.id ?? null;
    if (survivorId) selectPane(survivorId);
    else setSelection(null, selectedTypeRef.current);
  }, [selectDoor, selectPane, setSelection, lath]);

  /** Kill a Surface with no pane: a Door, or a pending kill. */
  const disposeDetached = useCallback((id: string): void => {
    closeBrowserSurface(id, lath.getMeta(id)?.params);
    // Drop the meta the store kept for it and, if it was parked, unmount the
    // DOM (and any iframe document still running inside it) with it.
    lath.store.forgetLeaf(id);
    // Dispose the session/registry entry — this stops the PTY and makes a
    // still-waiting launchAtPrompt give up at its registry-entry
    // check, so a late OSC signal can't type the command into a dead surface.
    disposeSession(id);
    clearLocalSurfaceActivity(id);
    fireEvent({ type: 'kill', id });
  }, [fireEvent, lath]);

  /** Tear a Surface down after its aux terminal guard. */
  const killPaneImmediately = useCallback((id: string): void => {
    closeAuxParent(id);
    setTerminalContext(current => current?.id === id ? null : current);
    // A second kill for a pane already mid-fade is a no-op (idempotent) — it must
    // not re-fire the event, re-dispose, or schedule a second removal.
    if (lath.isDying(id)) return;
    const doorNeighbors = doorKillReturnRef.current?.id === id ? doorKillReturnRef.current.neighbors : null;
    if (doorNeighbors) doorKillReturnRef.current = null;
    const isVisiblePane = nav.hasPane(id);
    if (!isVisiblePane) {
      // A doored surface has no visible pane but still owns a live session
      // (its PTY keeps running). `dor ensure --minimize`'s integration-timeout
      // teardown lands here: the throwaway was created straight into a door.
      const door = doorsRef.current.find(d => d.id === id);
      if (!door) return;
      removeDoor(id);
      // A kill gesture on the selected Door hands selection to its next
      // surviving neighbor, as a revealed Door's kill does below.
      if (selectedIdRef.current === id && selectedTypeRef.current === 'door') selectAfterKill(doorNeighbors);
      disposeDetached(id);
      return;
    }
    // Close its browser session and release the client-side controller
    // (connection, loops, timers, screen registration). A safe no-op for
    // iframe/terminal surfaces.
    closeBrowserSurface(id, nav.paneParams(id));
    // Two-phase kill: fade the pane in place (a last-pane kill also shrinks it
    // toward the bottom-right), then commit `remove` once the fade completes —
    // survivors tween into the reclaimed space.
    // Keep the mounted terminal DOM through the fade so the visible content fades
    // in place; dispose in the finalizer. The restore token is discarded (kills
    // don't restore).
    const lastLeaf = lath.store.leafIds().length === 1;
    lath.markDying(id, { shrinkTowardBottomRight: lastLeaf });
    // The Workspace already completed its visible exit; no second pane fade.
    const exitMs = closingWorkspaceRef.current && workspaceIsCollapsed(effectiveWorkspaceId) ? 0 : lath.exitMs;
    setTimeout(() => {
      if (!lath.store.has(id)) return; // superseded meanwhile (e.g. replaced)
      // Live re-read at removal time: only a kill of the still-selected pane moves
      // selection; navigating away mid-fade is honored. Removing the last leaf
      // empties the tree and the auto-spawn effect fills it.
      const wasSelectedPane = selectedTypeRef.current === 'pane' && selectedIdRef.current === id;
      lath.store.removeLeaf(id);
      // Dispose only after the removal: a refill it triggers reads this pane's cwd.
      disposeSession(id);
      if (wasSelectedPane) selectAfterKill(doorNeighbors);
    }, exitMs);
    clearLocalSurfaceActivity(id);
    fireEvent({ type: 'kill', id });
  }, [fireEvent, removeDoor, selectAfterKill, disposeDetached, lath, nav]);

  /** This Wall's own pending Surfaces and aux terminals. */
  const ownPendingKill = (kill: PendingKill): boolean => isOwnPendingKill(kill, effectiveWorkspaceId);

  /** Make a close that would ask a pending kill instead (set below, once
   *  restoring has what it needs). */
  const pendKillRef = useRef<(id: string) => void>(() => {});
  /** Break, once its confirmation is accepted (`docs/specs/dor-tool.md` -> Run end). */
  const breakToolRef = useRef<(id: string) => Promise<void>>(async () => {});

  /** Push the reopen record of a Surface about to close (set below, once the
   *  serializer exists). */
  const pushSurfaceRecordRef = useRef<(id: string) => void>(() => {});

  /**
   * A permanent Surface closure checks aux terminal work before teardown
   * (`docs/specs/terminal-context.md` → "Promotion and source closure"), then a
   * dirty Tool's consent (`docs/specs/dor-tool.md` → Closing unsaved Tools): a
   * gesture passes `ask`, a Workspace close the ids it already asked about, and
   * a command is refused. Only a gesture reveals an aux terminal refusal.
   */
  const closeSurface = useCallback(async (
    id: string,
    editors: 'ask' | readonly string[] = [],
    /** Why it must not close after all, read after the last wait. */
    stillRefused?: () => string | null,
  ): Promise<string | null> => {
    const transferring = transferRefusal(id);
    if (transferring) return transferring;
    if (pendingSurfaceCloses.current.has(id)) return 'This terminal is already closing';
    pendingSurfaceCloses.current.add(id);
    try {
      // Only a gesture reveals the refusal; a command's caller is answered, and the
      // user's focus stays where it was.
      const gesture = editors === 'ask';
      const refused = await auxRefusal(id, !gesture);
      if (refused) { if (gesture) revealRefusal(id, refused); return refused; }
      if (isToolDirty(id, lath.getMeta(id)?.params)
        && !(gesture ? await confirmToolEditorsClose([id], true) : editors.includes(id))) return UNSAVED_TOOL_REFUSAL;
      const transferring = transferRefusal(id);
      if (transferring) return transferring;
      const late = stillRefused?.();
      if (late) return late;
      // Decided now, from the state the kill leaves behind; a Workspace close
      // leaves one record for all its members instead.
      if (!closingWorkspaceRef.current && closeKindOf(id) === 'reopenable') pushSurfaceRecordRef.current(id);
      killPaneImmediately(id);
      return null;
    } finally {
      if (doorKillReturnRef.current?.id === id) doorKillReturnRef.current = null;
      pendingSurfaceCloses.current.delete(id);
    }
  }, [killPaneImmediately, auxRefusal, revealRefusal, lath, transferRefusal]);
  const closeSurfaceRef = useRef(closeSurface);
  closeSurfaceRef.current = closeSurface;

  /** A Client's close of a Tool or browser (`docs/specs/remote-api.md` -> "Closing a surface"). */
  const closeSurfaceForClient = useCallback((id: string, consent: ClientCloseConsent): Promise<SurfaceCloseResult> => {
    return closeForClient(consent, {
      gone: () => lath.getMeta(id) === undefined,
      isTerminal: () => surfaceKindFromParams(lath.getMeta(id)?.params) === 'terminal',
      transferRefusal: () => transferRefusal(id),
      auxRefusal: async () => {
        const refused = await auxRefusal(id);
        if (refused) revealRefusal(id, refused);
        return refused;
      },
      needsConfirm: () => closeKind(id, lath.getMeta(id)?.params) === 'confirm',
      isDirty: () => isToolDirty(id, lath.getMeta(id)?.params),
      label: () => toolEditorLabel(id),
      save: () => saveToolEditor(id),
      close: (discard, stillRefused) => closeSurface(id, discard ? [id] : [], stillRefused),
    });
  }, [closeSurface, auxRefusal, lath, revealRefusal, transferRefusal]);

  /**
   * The kill gesture on a Surface, from the header, the keyboard, or a Door: a
   * close that would not confirm (`closeKindOf`) runs at once, a Door's in
   * place; one that would goes pending under Labs delayed kill, else stages the
   * confirm overlay (a Door reattaching first). A source whose aux terminal has
   * running work is revealed with the reason instead, and nothing is staged.
   */
  const requestKill = useCallback((id: string) => {
    const stage = () => {
      if (transferRefusal(id)) return;
      const door = doorsRef.current.find(item => item.id === id);
      if (door) {
        const index = doorsRef.current.indexOf(door);
        doorKillReturnRef.current = {
          id,
          neighbors: [...doorsRef.current.slice(index + 1), ...doorsRef.current.slice(0, index).reverse()].map(item => item.id),
        };
        // Only a confirmation needs the pane; any other close takes the Door
        // as it is, so a reopen puts it back on the Baseboard.
        if (closeKindOf(id) !== 'confirm') void closeSurface(id, 'ask');
        else if (isDelayedKillEnabled()) pendKillRef.current(id);
        else handleReattachRef.current(door, { enterPassthrough: false, afterRestore: 'confirm-kill' });
        return;
      }
      // The aux terminal inspection below can outlive the Surface (an exit, a `dor
      // kill`); a confirm overlay for a gone pane would never clear itself.
      if (!nav.hasPane(id) || lath.isDying(id)) return;
      doorKillReturnRef.current = null;
      // `ask`: a Tool that turns dirty during the aux terminal check prompts rather
      // than refusing a gesture in silence.
      if (closeKindOf(id) !== 'confirm') { void closeSurface(id, 'ask'); return; }
      if (isDelayedKillEnabled()) { pendKillRef.current(id); return; }
      setConfirmKill({ id, char: randomKillChar() });
    };
    if (!getAux(id)) { stage(); return; }
    void auxRefusal(id).then(refused => (refused ? revealRefusal(id, refused) : stage()));
  }, [closeSurface, auxRefusal, revealRefusal, lath, nav, transferRefusal]);

  const acceptKill = useCallback(() => {
    const ck = confirmKillRef.current;
    if (!ck || ck.exit) return;
    const staged = { ...ck, exit: 'confirm' as const };
    // Written to the ref synchronously, not just via setState: the ref otherwise
    // updates on the NEXT render, so a second confirm keydown arriving before
    // React flushes would pass this guard and kill the same pane twice. (Lath's
    // `isDying` guard in killPaneImmediately is the second line of defense.)
    confirmKillRef.current = staged;
    setConfirmKill(staged);
    if (ck.action === 'break') void breakToolRef.current(ck.id);
    else void closeSurface(ck.id, 'ask');
    confirmTimerRef.current = setTimeout(() => setConfirmKill(current => current === staged ? null : current), KILL_CONFIRM_MS);
  }, [closeSurface]);

  /** Enter passthrough on the given panel. This only moves focus there: the
   *  human gestures acknowledge at their own handlers, and spawns, reveals, and
   *  embeds focusing themselves never do. */
  const enterPassthrough = useCallback((id: string, { focus = true }: { focus?: boolean } = {}) => {
    // Passthrough takes the keys a staged kill prompt waits for.
    setConfirmKill(null);
    selectPane(id);
    modeRef.current = 'passthrough';
    setMode('passthrough');
    // Defer focus so it happens after the mousedown/click event finishes. A
    // pane that lost passthrough in that frame must not take focus back: the
    // focus it took would be adopted as a selection, and two panes entered in
    // one frame would trade it forever.
    // A context opened since keeps the keyboard: a right-click's mousedown enters the
    // pane before its contextmenu opens the context, and this frame comes after both.
    // One already open yields, as to a pane its own port launch just created.
    const before = terminalContextRef.current;
    if (focus) requestAnimationFrame(() => {
      const context = terminalContextRef.current;
      if (modeRef.current === 'passthrough' && selectedIdRef.current === id && (!context || context.closing || context === before)) focusSession(id, true);
    });
  }, [selectPane]);

  /** Put a Door on the Baseboard at `index` (clamped), selecting it in command
   *  mode when asked. */
  const insertDoorAt = useCallback((index: number, item: DooredItem, select: boolean) => {
    const insertAt = Math.min(index, doorsRef.current.length);
    const nextDoors = [
      ...doorsRef.current.slice(0, insertAt),
      item,
      ...doorsRef.current.slice(insertAt),
    ];
    doorsRef.current = nextDoors;
    setDoors(nextDoors);
    if (select) {
      modeRef.current = 'command';
      setMode('command');
      selectDoor(item.id);
    }
  }, [selectDoor]);

  /** Minimize a pane: detach the leaf (capturing its restore token) and add a Door.
   *
   *  A browser Surface **parks** instead of being removed: its state lives in the
   *  DOM (an `<iframe>`'s document, a screencast canvas), which a plain remove would
   *  destroy — reattaching would then be a reload. Parking keeps the leaf mounted and
   *  invisible so the document survives intact (docs/specs/tiling-engine.md →
   *  "Parked leaves"). Terminals do not park: their state lives in the PTY and the
   *  registry retains it across remove/restore. */
  const minimizePane = useCallback((id: string, opts?: { select?: boolean }) => {
    // A dying pane's kill already ran its teardown; dooring it would skip the
    // disposal its fade timer finishes with.
    if (lath.isDying(id)) return;
    setTerminalContext(current => current?.id === id ? null : current);
    const meta = lath.getMeta(id);
    if (!meta) return;
    // May auto-spawn if this was the last leaf. `doorLeaf` retains the leaf's meta in
    // the store (it keeps changing while minimized).
    const { token } = lath.store.doorLeaf(id, { park: shouldParkOnMinimize(meta) });
    if (!token) return;
    // The runtime Door is identity + the core restore payload only
    // (docs/specs/tiling-engine.md → "Restore tokens"); its metadata stays in the
    // store, and the persisted row is materialized from there at save time.
    // Keep the minimized session selected as a door so the user can track where it went.
    // A focus-neutral creation (`dor ensure --minimize`) opts out: it must leave the
    // caller's mode and selection untouched (see createSplitSurface's focusNeutral).
    insertDoorAt(doorsRef.current.length, { id, token }, opts?.select !== false);
  }, [insertDoorAt, lath]);

  /** Place a new Surface beside a visible `refId`: split there, or with `minimized`
   *  a Door that leaves the tree as it is. False if it could not be placed. */
  const placeBeside = useCallback((id: string, meta: LeafMeta, refId: string, edge: Edge, minimized: boolean, focusNeutral: boolean): boolean => {
    if (minimized) {
      const { token } = lath.store.addDoorBeside(id, meta, { refId, edge }, { park: shouldParkOnMinimize(meta) });
      if (token) insertDoorAt(doorsRef.current.length, { id, token }, !focusNeutral);
      return token !== null;
    }
    if (!lath.store.addLeaf(id, meta, { refId, edge }).ok) return false;
    settleAddSelection(focusNeutral, false, id);
    return true;
  }, [insertDoorAt, settleAddSelection, lath]);

  const enterCommandMode = useCallback(() => {
    // Command-mode selection stays on the pane, so its zoom stays too.
    releaseZoomExcept(selectedTypeRef.current === 'pane' ? selectedIdRef.current : null);
    modeRef.current = 'command';
    setMode('command');
    const id = selectedIdRef.current;
    if (id) focusSession(id, false);
    // Leaving a context terminal keeps the keyboard on its context's controls.
    document.activeElement?.closest<HTMLElement>('[data-terminal-context]')?.focus({ preventScroll: true });
  }, [releaseZoomExcept]);

  // --- Lath seed + auto-spawn ---
  const lathSeededRef = useRef(false);
  // The leaf-id set as of the last commit, so the store subscription can fire
  // `paneAdded` for ids that just appeared (splits, dor surfaces, restores,
  // auto-spawn). Seeded here so the seed ids are NOT re-fired by the diff — they
  // are announced explicitly below (the initial adds).
  const prevLeafIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (lathSeededRef.current) return;
    lathSeededRef.current = true;
    if (emptyForMove) return;

    // Hydrate: the restored Lath layout when usable, else fresh panes. The restored
    // Door rows ride along so their meta lands in the store, which owns it from here
    // — the runtime `doors` state keeps only id + token.
    const { paneIds, fresh } = lath.seed(
      restoredLathLayout,
      initialPaneIds,
      mintSurfaceId,
      initialDoors,
    );
    // The page's own counter mints past every id this Wall boots with, as a
    // restore seeds it; a no-op once a host pool hands out the ids.
    seedSurfaceIds(maxSurfaceIdNumber([...paneIds, ...(initialDoors ?? []).map(door => door.id)]));
    // Prime default-shell opts for the fresh path's generated ids (a no-op for
    // already-restored ids).
    if (fresh) for (const id of paneIds) stageDefaultShell(id, undefined);
    setSelectedId(paneIds[0] ?? null);
    lastPaneIdRef.current = paneIds[0] ?? null;
    // Announce the seeded panes and prime the diff set so the store subscription
    // only fires for ids added later (the seed's own commits predate its subscribe).
    prevLeafIdsRef.current = new Set(paneIds);
    for (const id of paneIds) fireEvent({ type: 'paneAdded', id });
  }, [lath, fireEvent]);

  /** Whether a `closeAll` is walking this Wall's Surfaces. It short-circuits the
   *  auto-spawn refill, which would otherwise repopulate the Workspace being
   *  destroyed the moment its last pane goes. */
  const closingWorkspaceRef = useRef(false);
  const movingSurfaceRef = useRef(emptyForMove);

  /** This Wall's member Surfaces: visible panes then Doors. The one expression
   *  behind membership, `ownsSurface`, and `closeAll`. */
  const memberSurfaceIds = useCallback(
    (): string[] => [...lath.store.leafIds(), ...doorsRef.current.map((door) => door.id)],
    [lath],
  );

  /** A member whose live document cannot leave its webview: a move reopens it. */
  const isIframeSurface = useCallback((id: string): boolean => retainsLivePage(lath.getMeta(id)?.params), [lath]);

  /** The members whose live document a move between Windows cannot carry. */
  const iframeSurfaceIds = useCallback(
    (): string[] => memberSurfaceIds().filter(isIframeSurface),
    [isIframeSurface, memberSurfaceIds],
  );

  const browserSessions = useCallback(
    (provider: BrowserAutomationProvider): string[] => memberSurfaceIds().flatMap((id) => {
      const params = lath.getMeta(id)?.params as { renderMode?: unknown; session?: unknown; launchSession?: unknown } | undefined;
      if (!params || parseRenderMode(params.renderMode).provider !== provider) return [];
      return [params.session, params.launchSession].filter((session): session is string => typeof session === 'string');
    }),
    [lath, memberSurfaceIds],
  );

  /** Whether a member Surface has a PTY behind it, as against a browser view. */
  const surfaceHasTerminal = useCallback(
    (id: string): boolean => hasTerminal(surfaceKindFromParams(lath.getMeta(id)?.params)),
    [lath],
  );

  // The terminal Session this Wall points its realm at (`docs/specs/alert.md` ->
  // Engagement): an open terminal context's source, else the passthrough pane —
  // never a command-mode selection, a Door, a browser Surface, or an inactive Wall.
  const focusCandidate = contextSourceId ?? passthroughPaneId;
  useEngagementFocus(
    active && focusCandidate !== null && surfaceHasTerminal(focusCandidate)
      ? focusCandidate
      : null,
  );

  /** Whether a Surface belongs to this Wall — the membership test in the hot
   *  paths (a PTY chunk per Session per Wall), so it asks the store rather than
   *  building a projection. Stable, so a listener can close over it. */
  const ownsSurface = useCallback(
    (id: string): boolean => lath.store.has(id) || doorsRef.current.some((door) => door.id === id),
    [lath],
  );

  useEffect(
    () => registerClientCloser({ owns: ownsSurface, close: closeSurfaceForClient }),
    [closeSurfaceForClient, ownsSurface],
  );

  /** Publish membership for the union projection: the Activity store is
   *  window-wide, so this map is what scopes it to one Workspace. */
  const publishMembership = useCallback(
    () => setWorkspaceSurfaces(effectiveWorkspaceId, memberSurfaceIds()),
    [effectiveWorkspaceId, memberSurfaceIds],
  );

  /** Restore the Wall's "always one pane" rule after a commit empties the tree
   *  (last pane killed or minimized), starting in `departedId`'s cwd. A no-op
   *  while the tree is non-empty. */
  const refillEmptyTree = useCallback((departedId?: string) => {
    if (lath.store.getSnapshot().tree.root !== null) return;
    const id = mintSurfaceId();
    stageDefaultShell(id, departedId ? getInheritableCwd(departedId) : undefined);
    lath.store.setEnterHint(id, 'top-left'); // grows from the top-left as the killed pane shrank to the bottom-right
    lath.store.addLeaf(id, terminalLeafMeta(), null); // becomes the root
    // Adopt selection only when it points at nothing real: null, or dangling (a
    // just-killed pane). A live door (last pane minimized) keeps selection.
    const sel = selectedIdRef.current;
    const selDangling = sel !== null && selectedTypeRef.current === 'pane' && !lath.store.has(sel);
    if (sel === null || selDangling) selectPane(id);
  }, [lath, selectPane]);

  // Auto-spawn: whenever a commit empties the tree (last pane killed/minimized),
  // spawn one to keep a pane visible — the Wall's "always one pane" rule.
  useEffect(() => {
    return lath.store.subscribe(() => {
      // `paneAdded` for any leaf new since the last commit. Runs post-commit, so the
      // pane exists. Meta/zoom/resize commits leave the id set unchanged (no fire).
      // The auto-spawn below commits re-entrantly, so its new leaf is caught here too.
      const currentIds = lath.store.leafIds();
      const prevIds = prevLeafIdsRef.current;
      let leavesChanged = currentIds.length !== prevIds.size;
      for (const id of currentIds) {
        if (!prevIds.has(id)) {
          leavesChanged = true;
          fireEvent({ type: 'paneAdded', id });
        }
      }
      // The size check also catches pure removals, purging dead ids so a later
      // re-add of the same id fires again.
      // Only a leaf change moves membership; a title, zoom, or resize commit
      // would otherwise republish the same list on every keystroke. The doors
      // effect below covers the other edge.
      if (leavesChanged) {
        prevLeafIdsRef.current = new Set(currentIds);
        publishMembership();
        // A rename editor that leaves with its pane may never blur (WebKit drops
        // focus from a removed node silently), and its open gate would mute
        // command mode until another rename ends.
        const renaming = renamingRef.current;
        if (renaming !== null && !lath.store.has(renaming)) {
          renamingRef.current = null;
          setRenamingPaneId(null);
        }
        // So does a Kill prompt whose Surface another route closed (`dor kill`,
        // a Client): it would hold command mode's keys for a pane that is gone.
        const staged = confirmKillRef.current;
        if (staged && !staged.exit && !lath.store.has(staged.id)) {
          confirmKillRef.current = null;
          setConfirmKill(null);
        }
      }
      if (closingWorkspaceRef.current || movingSurfaceRef.current) return;
      // A commit that empties the tree took every pre-commit leaf with it.
      const [departedId] = prevIds;
      refillEmptyTree(departedId);
    });
  }, [lath, fireEvent, refillEmptyTree, publishMembership]);

  // Doors change without a leaf-id change (minimize keeps the leaf parked, a kill
  // of a doored Surface removes only the chip), so publish on that edge too.
  useEffect(publishMembership, [doors, publishMembership]);

  /** Abandon a `closeAll`: the Workspace stays, so the Wall's "always one pane"
   *  rule is re-armed and an emptied tree refilled. Every path that gives up on
   *  a close — a refused Surface, the exit deadline — ends here
   *  (`docs/specs/layout.md` → "Workspaces"). */
  const cancelClose = useCallback(() => {
    closingWorkspaceRef.current = false;
    if (workspaceIsCollapsed(effectiveWorkspaceId)) restoreWorkspaceMotion(effectiveWorkspaceId);
    refillEmptyTree();
  }, [refillEmptyTree]);

  // --- Session persistence ---
  const persistence = useSessionPersistence({
    lath,
    doors,
    doorsRef,
    ownsSurface,
    workspaceId,
  });

  // --- Reopen (docs/specs/reopen.md) ---
  /** A record's meta reopens pinned: a newer preview may hold the slot by then
   *  (docs/specs/dor-tool.md → Preview slot). */
  const reopenableLeafMeta = (meta: LeafMeta): LeafMeta => {
    const persistable = persistableLeafMeta(meta);
    if (!persistable.params || !('toolPreview' in persistable.params)) return persistable;
    const { toolPreview: _preview, ...params } = persistable.params;
    return { ...persistable, params };
  };
  pushSurfaceRecordRef.current = (id: string) => {
    // A Surface already fading out was recorded by the close that started it.
    if (lath.isDying(id)) return;
    const meta = lath.getMeta(id);
    const [pane] = persistence.serializeReported(member => member === id).panes;
    if (!meta || !pane) return;
    const index = doorsRef.current.findIndex(door => door.id === id);
    const token = index < 0 ? removeFromTree(lath.store.getSnapshot().tree, id).token : null;
    if (index < 0 && !token) return;
    pushReopenRecord({
      kind: 'surface',
      closedAt: Date.now(),
      workspaceId: effectiveWorkspaceId,
      pane,
      meta: reopenableLeafMeta(meta),
      placement: token ? { kind: 'pane', token } : { kind: 'door', index, token: doorsRef.current[index].token },
    });
  };

  /**
   * Close every Surface in this Workspace, each through the same coordinator a
   * manual close uses (aux terminal guard → kill), in order. Resolves null once the
   * Wall is empty and safe to unmount, or the first refusal's message with the
   * Workspace left open — Surfaces ahead of the refusing one already closed — and
   * the strip then reveals it so the refusal is visible. Callers refuse running
   * aux terminal work before this starts, so that partial close takes a refusal that
   * arises mid-walk.
   */
  const closeAll = useCallback(async (editors: readonly string[] = []): Promise<string | null> => {
    closingWorkspaceRef.current = true;
    cancelContextPortLaunches();
    // Nothing pending outlives the Wall that holds it.
    finalizePendingKills(ownPendingKill);
    await collapseWorkspace(effectiveWorkspaceId);
    // Walked until nothing new turns up rather than over one snapshot: a member
    // pane's `dor` request can create a Surface during the awaits, and one
    // created after the walk had passed it would ride the unmount out as an
    // Orphaned Session. `handleDorControl` refuses to create while this flag is
    // set, so the walk is racing a shrinking set and terminates; `attempted`
    // makes that true even if it did not.
    const attempted = new Set<string>();
    for (;;) {
      const pending = memberSurfaceIds().filter((id) => !attempted.has(id));
      if (pending.length === 0) break;
      for (const id of pending) {
        attempted.add(id);
        // Re-checked per iteration: an earlier closure can take a Surface with it
        // (an aux terminal's source, a replaced leaf).
        if (!ownsSurface(id)) continue;
        const refusal = await closeSurfaceRef.current(id, editors);
        if (refusal) {
          cancelClose();
          return refusal;
        }
      }
    }
    // `killPaneImmediately` defers the tree removal by the exit animation;
    // unmounting the Wall before that lands would leave Orphaned Sessions
    // (docs/specs/glossary.md → "Invariants" I4). The commit that empties the
    // tree is what resolves this; the deadline only bounds a stuck fade so it
    // cannot hang a quit, and it refuses rather than reporting clean.
    const refusal = await awaitWallEmpty({
      members: memberSurfaceIds,
      subscribe: (listener) => lath.store.subscribe(listener),
      timeoutMs: lath.exitMs + 50,
    });
    if (refusal) cancelClose();
    return refusal;
  }, [lath, memberSurfaceIds, ownsSurface, cancelClose, cancelContextPortLaunches]);

  // --- Dev-server port → pane correlation (browser header connection chip) ---
  useDevServerPortCorrelation({ lath, doorsRef });

  // --- Alarm delivery: this realm's Sessions and speech (`docs/specs/alert.md` -> Alarm settings) ---
  useAlertDelivery();

  // --- Reattach ---

  /** Lay a leaf out from its restore token, leaving the Door list to the caller:
   *  a Door reattaching, or a split born beside one. */
  const restoreFromToken = useCallback((id: string, meta: LeafMeta, token: RestoreToken | undefined) => {
    // Restore through the core token (the real payload): exact tier when the
    // captured context survives, else neighbor, else fallback beside a live ref.
    const sel = selectedIdRef.current;
    const fallbackRef = sel && selectedTypeRef.current === 'pane' && lath.store.has(sel)
      ? sel
      : lath.listPanes()[0]?.id;
    // A persisted placement hint cannot change the Surface being reattached.
    const r = token?.leafId === id ? lath.store.restoreLeaf(meta, token, { fallbackRef }) : { ok: false };
    // No token, or no tier applied: add it the way a new pane is added (beside
    // the last leaf, or as the root of an empty tree).
    if (!r.ok) lath.store.addLeaf(id, meta, null);
  }, [lath]);

  const handleReattach = useCallback((
    item: DooredItem,
    options?: { enterPassthrough?: boolean; afterRestore?: DoorAfterRestoreAction; focusNeutral?: boolean },
  ) => {
    const passthrough = options?.enterPassthrough ?? true;
    const afterRestore = options?.afterRestore;

    // Every Door has store meta; the fallback keeps a reattach from being lost if
    // some future creation path forgets to register one.
    restoreFromToken(item.id, lath.getMeta(item.id) ?? terminalLeafMeta(), item.token as RestoreToken | undefined);
    removeDoor(item.id);
    if (options?.focusNeutral) {
      // Mode, selection, and keyboard focus stay put; a selected Door's
      // selection follows it onto the pane.
      if (selectedTypeRef.current === 'door' && selectedIdRef.current === item.id) selectPane(item.id);
      return;
    }
    selectPane(item.id);
    if (passthrough) {
      enterPassthrough(item.id);
    } else {
      modeRef.current = 'command';
      setMode('command');
      requestAnimationFrame(() => {
        // Guard against removal between scheduling and execution.
        if (!nav.hasPane(item.id)) return;
        focusSession(item.id, false);
        if (afterRestore === 'confirm-kill') {
          setConfirmKill({ id: item.id, char: randomKillChar() });
        } else if (typeof afterRestore === 'object' && afterRestore.type === 'replace-terminal') {
          replaceWithTerminal(lath, item.id, afterRestore.newId);
          selectPane(afterRestore.newId);
          if (afterRestore.announce) {
            showShellSpawnNotice(afterRestore.newId, `Switched to ${afterRestore.shellName}`);
          }
        }
      });
    }
  }, [selectPane, removeDoor, restoreFromToken, enterPassthrough, showShellSpawnNotice, lath, nav]);
  const handleReattachRef = useRef(handleReattach);
  handleReattachRef.current = handleReattach;

  /**
   * Rebuild a closed Surface from its record as a new Surface with a new id
   * (docs/specs/reopen.md → "The reopen record"): where it sat, a Pane beside the selected pane when its
   * neighbors are gone. `focus` selects it as a reopen gesture does.
   */
  const reopenSurface = useCallback((record: SurfaceReopenRecord, focus: boolean): string => {
    const id = mintSurfaceId();
    const meta = reopenPane(id, record.pane, record.meta);
    const { placement } = record;
    if (placement.kind === 'door') {
      lath.store.addDoor(id, meta);
      insertDoorAt(placement.index, { id, token: { ...(placement.token as RestoreToken), leafId: id } }, focus);
    } else {
      restoreFromToken(id, meta, { ...placement.token, leafId: id });
      if (focus) enterPassthrough(id);
    }
    return id;
  }, [restoreFromToken, enterPassthrough, insertDoorAt, lath]);

  /**
   * A pending kill (`docs/specs/reopen.md` → "Labs: No-confirm delayed kill"):
   * the Surface leaves the layout as a minimize does — its token kept, a page
   * parked, its process Live — with no Door; restoring puts the same Surface
   * back, and finalizing takes today's kill path.
   */
  pendKillRef.current = (id: string) => {
    const meta = lath.getMeta(id);
    if (!meta) return;
    setTerminalContext(current => current?.id === id ? null : current);
    const doorIndex = doorsRef.current.findIndex(door => door.id === id);
    const doorNeighbors = doorKillReturnRef.current?.id === id ? doorKillReturnRef.current.neighbors : null;
    doorKillReturnRef.current = null;
    const wasSelected = selectedIdRef.current === id;
    let token: RestoreToken | null;
    if (doorIndex >= 0) {
      token = doorsRef.current[doorIndex].token as RestoreToken;
      removeDoor(id);
    } else {
      token = lath.store.doorLeaf(id, { park: shouldParkOnMinimize(meta) }).token;
      if (!token) return;
    }
    if (wasSelected) selectAfterKill(doorNeighbors);
    const kind = surfaceKindFromParams(meta.params);
    addPendingKill({
      kind: 'surface',
      id,
      workspaceId: effectiveWorkspaceId,
      title: deriveDisplayedSurfaceLabel(kind, id, persistedPanelTitle(meta.title)),
      label: SURFACE_KIND_LABEL[kind],
    }, {
      restore: (focus) => {
        // Its Workspace went pending after it did: that comes back first, or
        // this would return to a Wall nobody can see.
        restorePendingKill(pendingKillKey('workspace', effectiveWorkspaceId), focus);
        if (focus) setActiveWorkspace(effectiveWorkspaceId);
        if (doorIndex >= 0) {
          insertDoorAt(doorIndex, { id, token }, focus);
          return;
        }
        restoreFromToken(id, lath.getMeta(id) ?? meta, token);
        if (focus) enterPassthrough(id);
      },
      finalize: () => {
        closeAuxParent(id);
        disposeDetached(id);
      },
    });
  };

  /** A Door click, or a pin in its popover: reattach into passthrough, a human
   *  gesture that acknowledges the Session. */
  const reattachFromDoor = useCallback((item: DooredItem) => {
    handleReattach(item);
    acknowledgeSession(item.id);
  }, [handleReattach]);

  /** Focus a surface for the human half of the context's port actions: activating
   *  a port row is an explicit request to look at and control that browser. A visible pane
   *  enters passthrough in place; a minimized one reattaches on the same terms
   *  as clicking its Door chip, except that a reveal moves focus without
   *  acknowledging — `dor` reveals too, and an agent showing a pane is not the
   *  human answering it. `dor` browser commands reveal focus-neutrally unless
   *  given `--focus`.
   *
   *  `focusNeutral` is a reveal nobody asked to look at — a preview slot
   *  (`docs/specs/dor-tool.md` -> Preview slot): a Door reattaches, but mode,
   *  selection, and keyboard focus stay put.
   *
   *  Returns whether the Surface ended up visible, so `dor` can report the
   *  outcome without re-querying: the reattach commits to the store before it
   *  returns, and `nav.hasPane` reads the store, not React state. */
  const revealSurface = useCallback((id: string, options?: { focusNeutral?: boolean }): boolean => {
    const focusNeutral = options?.focusNeutral === true;
    if (nav.hasPane(id)) {
      if (!focusNeutral) enterPassthrough(id);
      return true;
    }
    const door = doorsRef.current.find((item) => item.id === id);
    if (door) handleReattachRef.current(door, focusNeutral ? { focusNeutral } : undefined);
    return nav.hasPane(id);
  }, [nav, enterPassthrough]);

  /** `dor arrange`'s commit: `tree` in one store commit, each of `minimize`
   *  doored as a minimize would (unselected), each Door `tree` names restored as
   *  a focus-neutral reattach would; the Door list follows in the same tick.
   *  False when the store rejects it, which changes nothing. */
  const arrangeSurfaces = useCallback((tree: LathTree, minimize: readonly string[]): boolean => {
    const { ok, tokens } = lath.store.arrange(tree, minimize.map((id) => ({ id, park: shouldParkOnMinimize(lath.getMeta(id)!) })));
    if (!ok) return false;
    setTerminalContext(current => current && minimize.includes(current.id) ? null : current);
    const placed = new Set(leaves(tree));
    for (const door of [...doorsRef.current]) if (placed.has(door.id)) removeDoor(door.id);
    for (const id of minimize) insertDoorAt(doorsRef.current.length, { id, token: tokens.get(id)! }, false);
    // A selected Door's selection follows it onto its pane.
    if (selectedTypeRef.current === 'door' && selectedIdRef.current !== null && placed.has(selectedIdRef.current)) selectPane(selectedIdRef.current);
    return true;
  }, [lath, removeDoor, insertDoorAt, selectPane]);

  // The Surfaces of the current Workspace. `buildDorSurfaces` is the visible-pane
  // projection used for geometry/placement; `buildDorSurfaceList` additionally
  // includes minimized (doored) Surfaces for `dor list` and direct operations.
  // This is a parallel projection to the phone's `DirectoryEntry` (`lib/src/remote/burrow/directory-collect.ts`) over the same
  // stores — keep the shared field derivations (activity / cwd / ringing / todo)
  // in sync.
  const buildDorSurfacesInternal = useCallback((includeMinimized: boolean): DorSurface[] => {
    const panels = lath.listPanes();
    const doors = includeMinimized ? doorsRef.current : [];
    const activeId = selectedTypeRef.current === 'pane' ? selectedIdRef.current : null;
    const zoomedId = lath.store.getSnapshot().zoomedId;
    const terminalStates = getTerminalPaneStateSnapshot();
    const activityStates = getActivitySnapshot();

    const sources = [
      ...panels.map((panel) => ({ id: panel.id, params: panel.params, title: panel.title, minimized: false })),
      ...doors.map((door) => {
        const meta = lath.getMeta(door.id);
        return { id: door.id, params: meta?.params, title: meta?.title, minimized: true };
      }),
    ];
    const states = sources.map((source) => terminalStates.get(source.id) ?? createTerminalPaneState());

    return sources.map((source, index) => {
      const kind = surfaceKindFromParams(source.params);
      // Row fields are capability-gated, not kind-gated (docs/specs/glossary.md
      // → Panes and Surfaces): shell state rides the terminal, the URL rides the
      // browser, so a future kind that has both populates both without touching
      // this map.
      const terminalBacked = hasTerminal(kind);
      const renderMode = surfaceRenderModeFromParams(source.params);
      const state = states[index];
      const activity = activityStates.get(source.id);
      const shellActivity = terminalBacked ? state.activity : null;
      const title = terminalBacked
        ? deriveSurfaceLabel(state, source.title ?? source.id)
        : (source.title ?? source.id);
      const view: DorSurfaceView = source.minimized
        ? 'minimized'
        : (source.id === zoomedId ? 'zoomed' : 'paned');

      return {
        id: source.id,
        kind,
        renderMode,
        title,
        focused: source.id === activeId,
        ...(surfaceFocusedAt.has(source.id) ? { focusedAt: surfaceFocusedAt.get(source.id) } : {}),
        view,
        cwd: terminalBacked ? (state.cwd?.path ?? null) : null,
        activity: shellActivity ? shellActivity.kind : null,
        ...(shellActivity?.kind === 'finished' && shellActivity.exitCode !== undefined
          ? { exitCode: shellActivity.exitCode }
          : {}),
        command: terminalBacked ? (state.currentCommand?.displayCommand ?? null) : null,
        ...(terminalBacked && state.currentCommand?.rawCommandLine ? { commandLine: state.currentCommand.rawCommandLine } : {}),
        ...(terminalBacked && state.currentCommand ? { commandStartedAt: state.currentCommand.startedAt } : {}),
        url: hasBrowser(kind) ? browserUrlFromParams(source.params) : null,
        ringing: activity?.status === 'ALERT_RINGING',
        todo: activity?.todo === true,
        awaited: activity?.awaited === true,
        program: activity ? programSummary(activity.records, activity.phase, activity.progress) : null,
        ...(isPreviewSlotParams(source.params) ? { preview: true } : {}),
        ...toolListIdentity(source.params),
        ...toolChatField(source.id),
      };
    });
  }, [lath]);

  const buildDorSurfaces = useCallback(
    (): DorSurface[] => buildDorSurfacesInternal(false),
    [buildDorSurfacesInternal],
  );
  const buildDorSurfaceList = useCallback(
    // dor list rows sort by id number (creation order), not Lath layout order, so a swap,
    // minimize, or reattach never reorders them. buildDorSurfacesInternal already returns a
    // fresh array, so sort it in place.
    (): DorSurface[] => buildDorSurfacesInternal(true).sort((a, b) => compareSurfaceIds(a.id, b.id)),
    [buildDorSurfacesInternal],
  );

  const createSplitSurface = useCallback(({
    command,
    direction,
    minimized,
    reference,
    cwd,
    commanded,
    focusNeutral,
    leafMeta,
    deferTerminal,
    visible,
  }: {
    command?: string;
    direction: DorResolvedSplitDirection;
    minimized: boolean;
    reference: DorSurface;
    cwd?: string;
    /** Stage a shell the caller types a command into (`launchAtPrompt`). */
    commanded?: boolean;
    /** Leaf metadata for the new Surface; defaults to a plain terminal. `dor
     *  tool` passes a tool leaf, which is a shell-hosted PTY exactly like a
     *  terminal but renders both capabilities. */
    leafMeta?: LeafMeta;
    // Leave the caller's selection, mode, and DOM focus intact: the split is
    // created in the background. `dor` passes it unless given `--focus`. Under
    // Lath every add is inherently background (nothing re-parents or activates).
    focusNeutral?: boolean;
    /** Create the leaf but stage no shell and spawn no PTY. `dor tool` uses it
     *  for a pane awaiting approval: nothing from the repo may run until a human
     *  chooses (docs/specs/dor-tool.md -> Trust rule 2). */
    deferTerminal?: boolean;
    /** Lay the leaf out even beside a Door reference, which otherwise makes it
     *  a Door: a pending approval, a preview slot. */
    visible?: boolean;
  }): ParseResult<{
    id: string;
    minimized: boolean;
  }> => {
    const transferring = transferRefusal();
    if (transferring) return { ok: false, message: transferring };
    const referenceId = reference.id;
    const referenceVisible = nav.hasPane(referenceId);
    const referenceDoor = !referenceVisible
      ? doorsRef.current.find((door) => door.id === referenceId)
      : undefined;
    if (!referenceVisible && !referenceDoor) {
      return { ok: false, message: `surface '${reference.id}' is not in the active workspace` };
    }

    const newId = mintSurfaceId();
    // An explicit cwd (the invoking directory `dor ensure` and `dor split`
    // send) wins; otherwise inherit the reference pane's local cwd.
    const inheritedCwd = cwd ?? getInheritableCwd(referenceId);

    if (deferTerminal) {
      // No pending shell opts at all: the terminal must not spawn when the leaf
      // mounts, and must not inherit a cwd it will never use.
    } else if (command || commanded || leafMeta) {
      const defaults = getDefaultShellOpts();
      // Spawn a real interactive shell and type the command into it once it
      // reaches a prompt (`launchAtPrompt` in the lifecycle), rather than
      // launching `shell -c command`. A `-c` invocation has no prompt behind
      // it: the command *is* the shell's whole job, so `dor ensure --restart`'s
      // Ctrl+C would interrupt the command and take the shell down with it (the
      // pty exits) instead of returning to a prompt the command can be re-run at.
      // A Tool and `dor ensure` type their own.
      setPendingShellOpts(newId, {
        shell: defaults?.shell,
        args: defaults?.args,
        cwd: inheritedCwd,
        // Starting the command is Dormouse orchestration, not user input, but
        // a commanded split keeps the conservative state anyway: a Tool is
        // excluded from the untouched shortcuts by kind, not by this flag
        // (docs/specs/dor-tool.md → The tool capability set).
        untouched: false,
        ...(command ? { command } : {}),
      });
    } else {
      stageDefaultShell(newId, inheritedCwd);
    }

    const edge = edgeForDorDirection(direction);
    const splitEvent = () => onEventRef.current?.({
      type: 'split',
      direction: direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical',
      source: 'dor',
    });
    if (referenceDoor) {
      // The Door's restore token, which a visible leaf is laid out from as its
      // reattach would be.
      const token: RestoreToken = {
        leafId: newId,
        weight: 0.5,
        siblingId: referenceId,
        siblingLeafIds: [referenceId],
        edge,
        index: direction === 'left' || direction === 'up' ? 0 : 1,
        fingerprint: null,
      };
      if (visible) {
        restoreFromToken(newId, leafMeta ?? terminalLeafMeta(), token);
        settleAddSelection(!!focusNeutral, false, newId);
        splitEvent();
        return { ok: true, value: { id: newId, minimized: false } };
      }
      if (!deferTerminal) getOrCreateTerminal(newId);
      // This Surface is born minimized — it never has a pane to detach — so register
      // its meta directly, keeping the store the authority for EVERY Door
      // (docs/specs/tiling-engine.md → "Parked leaves").
      lath.store.addDoor(newId, leafMeta ?? terminalLeafMeta());
      insertDoorAt(doorsRef.current.indexOf(referenceDoor) + 1, { id: newId, token }, !focusNeutral);
      splitEvent();
      return { ok: true, value: { id: newId, minimized: true } };
    }

    // A Door never mounts the pane that would consume the staged shell opts.
    if (minimized && !deferTerminal) getOrCreateTerminal(newId);
    // The caller supplies focus intent independently of the initial command.
    // In passthrough mode selection also carries DOM focus.
    if (!placeBeside(newId, leafMeta ?? terminalLeafMeta(), referenceId, edge, minimized, !!focusNeutral)) {
      return { ok: false, message: 'Could not split the source pane' };
    }
    splitEvent();
    return { ok: true, value: { id: newId, minimized } };
  }, [insertDoorAt, placeBeside, restoreFromToken, lath, settleAddSelection, nav, transferRefusal]);

  /**
   * Create a non-terminal content surface (iframe, agent-browser) next to a
   * reference surface: an untouched terminal caller is replaced in place,
   * anything else gets a split (the `dor iframe` placement rule).
   */
  const createContentSurface = useCallback(({
    minimized,
    params,
    reference,
    title,
    focusNeutral,
    preserveSource,
    preparedId,
  }: {
    minimized: boolean;
    params: Record<string, unknown>;
    reference: DorSurface;
    title: string;
    // `dor iframe` / `dor agent-browser` pass this to open the surface in the background
    // without moving focus off the caller, matching `dor ensure`.
    focusNeutral?: boolean;
    preserveSource?: boolean;
    /** Adopt a browser controller that launched before placement. */
    preparedId?: string;
  }): ParseResult<{
    id: string;
    status: 'created' | 'replaced';
  }> => {
    const transferring = transferRefusal();
    if (transferring) return { ok: false, message: transferring };
    const referenceVisible = nav.hasPane(reference.id);
    if (!referenceVisible) return { ok: false, message: `surface '${reference.id}' is not visible` };

    const newId = preparedId ?? mintSurfaceId();
    const browserMeta = browserLeafMeta(title, params);
    if (!preserveSource && canReplaceShell(reference.id)) {
      // Whether the user's current selection sits on the pane being replaced.
      const selectionReplaced = selectedTypeRef.current === 'pane' && selectedIdRef.current === reference.id;
      // Atomic identity swap in place; then dispose the old terminal session.
      // The replacement is a new Surface, with its own id.
      lath.store.replaceLeaf(reference.id, newId, browserMeta);
      disposeSession(reference.id);
      // Replacing the pane the user is selected on forces selection onto the
      // replacement; replacing any other pane leaves the user's selection —
      // including a door selection — untouched.
      const selectedNew = settleAddSelection(!!focusNeutral, selectionReplaced, newId);
      // When we did move selection onto the new pane, a minimize must carry it
      // onto the resulting door rather than leave selectedType='pane' pointing
      // at a door id (the overlay would keep a stale rect).
      if (minimized) minimizePane(newId, { select: selectedNew });
      return { ok: true, value: { id: newId, status: 'replaced' } };
    }

    // Split beside the reference by its aspect ratio (autoEdge). The split-event
    // direction derives from it.
    const lathEdge = lath.store.autoEdgeFor(reference.id);
    const horizontal = lathEdge === 'right';
    if (!placeBeside(newId, browserMeta, reference.id, lathEdge, minimized, !!focusNeutral)) return { ok: false, message: 'Could not split the source pane' };
    onEventRef.current?.({
      type: 'split',
      direction: horizontal ? 'horizontal' : 'vertical',
      source: 'dor',
    });
    return { ok: true, value: { id: newId, status: 'created' } };
  }, [minimizePane, placeBeside, lath, settleAddSelection, nav, transferRefusal]);

  /**
   * Swap a browser Surface's renderer in place, keeping its id, slot, and
   * TODO (docs/specs/dor-browser.md → "Display Modal And Render Swaps"): the
   * old renderer's session and controller close, and the leaf takes the new
   * renderer's meta. The new renderer acquires its own controller under the
   * same id when it mounts.
   */
  const swapBrowserRenderer = useCallback((id: string, from: unknown, next: Record<string, unknown>): void => {
    void closeBrowserSurface(id, from);
    // The tabs go along to a renderer that shows them; another keeps one page.
    const tabs = renderModeHasTabs(next.renderMode) ? browserTabsFromParams(from) : null;
    lath.store.setMeta(id, browserLeafMeta(hostPathDisplay(browserUrlFromParams(next) ?? '', true), { ...next, ...tabsToParams(tabs) }));
  }, [lath]);

  // Listen for external "new terminal" requests (e.g. from the standalone AppBar)
  useEffect(() => {
    const handler = (e: Event) => {
      // Host New Terminal (and shell replacement) targets the Workspace the user
      // is in, not every mounted one.
      if (!activeRef.current || transferRefusal(selectedIdRef.current ?? undefined)) return;
      const detail = ((e as CustomEvent<ShellSpawnRequest>).detail ?? {}) as ShellSpawnRequest;
      const newId = mintSurfaceId();

      // Store shell options so getOrCreateTerminal picks them up on mount
      if (detail?.shell) {
        setPendingShellOpts(newId, { shell: detail.shell, args: detail.args });
      }

      const selectedPaneId = selectedTypeRef.current === 'pane' ? selectedIdRef.current : null;
      const selectedPaneVisible = !!selectedPaneId && nav.hasPane(selectedPaneId);
      const selectedDoor = selectedTypeRef.current === 'door'
        ? doorsRef.current.find((door) => door.id === selectedIdRef.current)
        : undefined;
      const shouldReplaceUntouched =
        detail.replaceUntouched === true &&
        selectedPaneVisible &&
        canReplaceShell(selectedPaneId!);
      const shellName = detail.name?.trim() || 'terminal';

      if (shouldReplaceUntouched) {
        replaceWithTerminal(lath, selectedPaneId!, newId);
        selectPane(newId);
        if (detail.announce) {
          showShellSpawnNotice(newId, `Switched to ${shellName}`);
        }
        return;
      }

      if (detail.replaceUntouched === true && selectedDoor && canReplaceShell(selectedDoor.id)) {
        handleReattachRef.current(selectedDoor, {
          enterPassthrough: false,
          afterRestore: {
            type: 'replace-terminal',
            newId,
            shellName,
            announce: detail.announce === true,
          },
        });
        return;
      }

      // Split beside the selected pane when it's a live pane, else `null` lets the
      // store fall back to the last leaf via autoEdge (its null-position behavior).
      const edge = selectedPaneVisible ? lath.store.autoEdgeFor(selectedPaneId!) : null;
      lath.store.addLeaf(newId, terminalLeafMeta(), edge ? { refId: selectedPaneId!, edge } : null);
      // A host New Terminal action is an interactive spawn: put the user straight
      // into the new shell. Replacement paths above preserve their existing mode.
      enterPassthrough(newId);
      if (detail.announce) {
        showShellSpawnNotice(newId, `Opened ${shellName}`);
      }
    };
    window.addEventListener('dormouse:new-terminal', handler);
    return () => window.removeEventListener('dormouse:new-terminal', handler);
  }, [selectPane, enterPassthrough, showShellSpawnNotice, lath, nav, transferRefusal]);

  // --- dor control plane (the `dor` CLI's webview handler) ---
  // A tool grows its browser when its command starts serving.
  const toolsPaused = useCallback(() => closingWorkspaceRef.current || isWorkspaceTransferPending(effectiveWorkspaceId), [effectiveWorkspaceId]);
  useToolServing({ lath, doorsRef, paused: toolsPaused });
  useToolRunEnd({ lath, doorsRef, paused: toolsPaused });
  useToolReaper({ lath, doors, doorsRef, shown, paused: toolsPaused });

  const previewSlot = usePreviewSlotPin(lath);
  /** A user title, for the inline rename and `dor set --title` alike. */
  const renameSurface = useCallback((id: string, title: string) => {
    const result = setTerminalUserTitle(id, title);
    if (result.accepted) lath.store.setTitle(id, title.trim());
    return result;
  }, [lath]);
  const { findSurfaceByParams, openBrowserPage, showOpenPage, handleDorControl } = useDorControl({
    lath,
    nav,
    doorsRef,
    buildDorSurfaces,
    buildDorSurfaceList,
    createSplitSurface,
    createContentSurface,
    isClosingSurface,
    closeSurface,
    revealSurface,
    arrangeSurfaces,
    minimizePane,
    renameSurface,
    previewSlot,
    isClosingWorkspace: useCallback(() => closingWorkspaceRef.current, []),
    answeringWorkspaceId: effectiveWorkspaceId,
    // The raw prop, not `effectiveWorkspaceId`: a bare Wall has no Workspace id,
    // so its browser keys take a scope of its own (docs/specs/dor-browser.md →
    // Managed identity).
    workspaceScope: useCallback(() => workspaceId, [workspaceId]),
  });

  // Approving a pending tool: record the grant, then start the command in the
  // pane that has been showing the prompt. The two steps are ordered so a
  // failed write never leaves a running command in an unapproved repo.
  const resolveToolApproval = useCallback(async (id: string, choice: 'upstream' | 'folder' | 'decline' | 'retry') => {
    const meta = lath.getMeta(id);
    const initialPending = toolPendingFromParams(meta?.params);
    if (!initialPending || toolsPaused()) return;
    let pending = initialPending;
    if (choice === 'decline') {
      // Closing writes no denial and does not revoke an already saved grant.
      // A click is a gesture: an aux terminal refusal is revealed.
      await closeSurface(id, 'ask');
      return;
    }
    if (toolApprovalsInFlightRef.current.has(id)) return;
    toolApprovalsInFlightRef.current.add(id);
    const isCurrent = () => !toolsPaused()
      && toolPendingFromParams(lath.getMeta(id)?.params) === pending
      && !lath.isDying(id) && !isClosingSurface(id);
    const showFailure = (message: string) => {
      if (isCurrent()) {
        lath.store.updateParams(id, { toolPending: { ...pending, error: message } });
      }
    };

    try {
      await queueToolSpawn(async () => {
        if (!isCurrent()) return;
        if (pending.error !== undefined) {
          pending = { ...pending, error: undefined };
          lath.store.updateParams(id, { toolPending: pending });
        }
        const platform = getPlatform();
        if (!pending.trustRecorded) {
          // A stale Retry action cannot grant trust.
          if (choice === 'retry') return;
          const grant = await platform.toolControl?.({
            op: 'trust',
            kind: choice,
            projectRoot: pending.projectRoot,
          });
          if (grant?.status !== 'trust-recorded') {
            showFailure(grant?.status === 'error' && grant.message.trim() ? grant.message : 'The Tool permission could not be saved. Try allowing it again.');
            return;
          }
          if (!isCurrent()) return;
          pending = { ...pending, trustRecorded: true, error: undefined };
          lath.store.updateParams(id, { toolPending: pending });
        }

        // Re-resolve now that the grant exists. The untrusted lookup deliberately
        // withholds `render` / `port` / `key` — they live only in the `ok` arm — so
        // asking again is what gives an approved tool the config its dormouse.yml
        // declared, rather than silently running it as a keyless default iframe.
        // `resolved.warnings` is not re-reported: the untrusted answer carried
        // the same set to the `dor` that asked, and that process has exited.
        const cwd = typeof meta?.params?.cwd === 'string' ? meta.params.cwd : pending.projectRoot;
        const resolved = await platform.toolControl?.({ op: 'lookup', name: pending.name, cwd, args: pending.args });
        if (resolved?.status !== 'ok') {
          showFailure(resolved?.status === 'error' && resolved.message.trim() ? resolved.message : 'The Tool is no longer available. Check its configuration and try again.');
          return;
        }

        if (!isCurrent()) return;
        const key = namespacedToolKey(resolved.name, resolved.key);
        const match = !pending.fresh && key ? findSurfaceByParams(candidate => matchesToolKey(candidate, resolved.scope, key)) : null;
        if (match) {
          // An aux terminal's refusal retains the pending pane and never restarts the match.
          if (await closeSurface(id, 'ask')) return;
          if (toolsPaused()
            || !lath.getMeta(match.id) || lath.isDying(match.id) || isClosingSurface(match.id)) return;
          const state = getTerminalPaneState(match.id);
          const rehydrated = rehydrateTool(lath, match.id);
          if (rehydrated) {
            if (await waitForToolRun(match.id, rehydrated.command, rehydrated.cwd) !== 'ready') showShellSpawnNotice(match.id, 'command did not restart');
          }
          else if (state.currentCommand === null) {
            const matchedCommand = lath.getMeta(match.id)?.params?.command;
            const command = typeof matchedCommand === 'string' ? matchedCommand : toolRunCommand(resolved.run, match.id);
            const restarted = await restartSurfaceInPlace(match.id, command, state.cwd?.path ?? cwd, undefined, { acceptCompletedRun: true });
            if (!restarted.ok) showShellSpawnNotice(match.id, restarted.message);
          }
          revealSurface(match.id);
          return;
        }
        const command = toolRunCommand(resolved.run);
        lath.store.updateParams(id, {
          command,
          toolArgv: typeof resolved.run === 'string' ? undefined : [...resolved.run],
          ...(resolved.scope ? { toolScope: resolved.scope } : {}),
          toolRender: resolved.render,
          browserViewport: resolved.viewport,
          toolPort: resolved.port,
          ...(key ? { toolKey: key } : {}),
          ...(resolved.target !== undefined ? { toolTarget: resolved.target } : {}),
          toolOrigin: toolOriginOf(resolved),
          // Only a `dor tool` caller's launch waits on approval.
          toolLaunch: readToolLaunch({ cwd, args: pending.args }),
        });
        // Hand the leaf its shell only now. The approval marker stays in place
        // until after this write, so TerminalPanel cannot consume default options
        // while the host calls above are pending.
        const defaults = getDefaultShellOpts();
        setPendingShellOpts(id, { shell: defaults?.shell, args: defaults?.args, cwd, untouched: false });
        lath.store.updateParams(id, { toolPending: undefined, toolUnstarted: true });
        // The launch asked for this, and it was withheld so the prompt could be seen.
        if (pending.minimized) {
          // Minimizing detaches the leaf before it can mount, so the PTY that
          // consumes the staged opts has to be created here — the same reason
          // `createSplitSurface` spawns before `addDoor` / `placeBeside`.
          getOrCreateTerminal(id);
          minimizePane(id);
        }
        // A line never written (no shell, no launch prompt) leaves the plain terminal.
        if (!await launchAtPrompt(id, command, { seed: true, before: () => lath.store.updateParams(id, { toolUnstarted: undefined }) })) {
          endToolDesignation(lath, id);
          return;
        }
        await waitForToolRun(id, command, cwd);
      });
    } catch (error) {
      showFailure(messageOf(error));
    } finally {
      toolApprovalsInFlightRef.current.delete(id);
    }
  }, [lath, closeSurface, minimizePane, toolsPaused, findSurfaceByParams, revealSurface, showShellSpawnNotice]);

  // --- Workspace handle ---

  /** Put DOM focus on — or off — this Wall's selection, honoring its own mode:
   *  each Workspace keeps the mode it was left in across a switch. */
  const focusSelected = useCallback((focused: boolean) => {
    const id = selectedIdRef.current;
    if (!id || selectedTypeRef.current !== 'pane' || !nav.hasPane(id)) return;
    focusSession(id, focused && modeRef.current === 'passthrough');
  }, [nav]);

  /** What a tab's TODO pill or blocked mark enters next. A selected Workspace
   *  tab is no member, so the search starts from the top. */
  const nextOf = (kind: NextMemberKind) => nextTodoMember(memberSurfaceIds(), selectedIdRef.current, getActivitySnapshot(), kind);

  const foreignDropRef = useRef<DragController | null>(null);
  // Capture before a synchronous commit. Rollback restores the complete Wall,
  // including a Door's held rect, without killing Sessions.
  // It runs only before `finishSurfaceMove`, so no refill has mounted a shell.
  const captureMoveRollback = () => {
    const snapshot = lath.store.getSnapshot();
    const savedDoors = doorsRef.current;
    const selected = selectedIdRef.current;
    const type = selectedTypeRef.current;
    const last = lastPaneIdRef.current;
    const savedMode = modeRef.current;
    const context = terminalContextRef.current;
    return () => {
      movingSurfaceRef.current = true;
      doorsRef.current = savedDoors; setDoors(savedDoors);
      lath.store.restoreSnapshot(snapshot);
      setSelection(selected, type);
      lastPaneIdRef.current = last;
      modeRef.current = savedMode; setMode(savedMode);
      setTerminalContext(context);
      publishMembership();
    };
  };
  // The methods close over current state, so they are rebuilt each render and
  // assigned INTO one stable object: the registry holds that object, so a
  // re-render never replaces a registered entry.
  const methods: Omit<WallHandle, 'workspaceId'> = {
    canMoveSurfaces: workspaceId !== undefined,
    prepareSurfaceMove: (id) => {
      const meta = lath.getMeta(id);
      if (!ownsSurface(id) || !meta) throw new Error('The Surface is no longer in this Workspace');
      if (closingWorkspaceRef.current || lath.isDying(id) || isClosingSurface(id)) throw new Error('The Surface is closing');
      if (getAux(id)?.promoting) throw new Error('Wait for aux terminal promotion before moving this Surface');
      if (isToolDirty(id, meta.params)) throw new Error('Save or discard Tool edits before moving this Surface');
      captureToolParams(lath, [id]);
      if ((meta.params?.launchSession && !meta.params?.session) || getAgentBrowserSurfaceController(id)?.snapshot().phase === 'launching') throw new Error('Wait for the browser to connect before moving this Surface');
      const params = { ...meta.params };
      delete params.toolPreview;
      // A browser's `--key` names it within its Workspace; the destination may
      // hold that key already. The Surface stays reachable by its id.
      if (surfaceKindFromParams(params) === 'browser') delete params.key;
      return {
        meta: { ...meta, params },
        iframe: isIframeSurface(id),
        depart: () => {
          const rollback = captureMoveRollback();
          movingSurfaceRef.current = true;
          if (terminalContextRef.current?.id === id) cancelContextPortLaunches();
          setTerminalContext(current => current?.id === id ? null : current);
          if (nav.hasPane(id)) {
            if (!lath.store.removeLeaf(id).ok) throw new Error('Could not detach the Surface');
          } else { removeDoor(id); lath.store.forgetLeaf(id); }
          if (selectedIdRef.current === id) {
            enterCommandMode();
            const nextId = livePaneId();
            if (nextId) selectPane(nextId);
            else { setSelection(null, selectedTypeRef.current); lastPaneIdRef.current = null; }
          }
          publishMembership();
          return rollback;
        },
      };
    },
    adoptSurfaceMove: (id, meta, placement) => {
      if (ownsSurface(id) || closingWorkspaceRef.current) throw new Error('The destination cannot accept this Surface');
      const rollback = captureMoveRollback();
      movingSurfaceRef.current = true;
      const ref = livePaneId();
      // A drop's placement may have gone stale while the move awaited.
      if (!(placement && lath.store.insertLeaf(id, meta, placement).ok)
        && !lath.store.addLeaf(id, meta, ref ? { refId: ref, edge: lath.store.autoEdgeFor(ref) } : null).ok) throw new Error('Could not place the Surface');
      // A Wall created for the move skips the seed that selects its first pane.
      if (selectedIdRef.current === null) selectPane(id);
      publishMembership();
      return rollback;
    },
    previewSurfaceDrop: (point) => foreignDropRef.current?.hoverForeign(point) ?? null,
    finishSurfaceMove: () => {
      movingSurfaceRef.current = false;
      // The sidebar is never discarded: it refills as a kill of its last pane does.
      if (memberSurfaceIds().length || isSidebarWorkspace(effectiveWorkspaceId)) refillEmptyTree();
    },
    focusSurface: (id, acknowledge) => {
      if (acknowledge) wallActionsRef.current.onFocusPane(id);
      else enterPassthrough(id);
    },
    revealRefusal,
    showNotice: (text, id = livePaneId()) => {
      if (id) showShellSpawnNotice(id, text);
    },
    reopenSurface,
    serializeNow: persistence.serializeNow,
    serializeReported: () => persistence.serializeReported(),

    surfaceIds: memberSurfaceIds,
    ownsSurface,
    parksSurface: (id) => lath.store.getSnapshot().parked.has(id),
    surfaceMeta: (id) => lath.getMeta(id),
    iframeSurfaceIds,
    browserSessions,
    // A shell whose Session has not spawned yet has nothing to lose.
    needsCloseConfirmation: () => memberSurfaceIds().some(id => closeKindOf(id) === 'confirm'
      && !(surfaceKindFromParams(lath.getMeta(id)?.params) === 'terminal' && getTerminalInstance(id) === null)),
    dirtyToolIds: () => memberSurfaceIds().filter(id => isToolDirty(id, lath.getMeta(id)?.params)),
    enterSelectedPane: () => {
      const id = livePaneId();
      if (id) enterPassthrough(id);
    },
    enterCommandMode,
    // Called after render, once the callback below is declared.
    refocusPassthrough: () => refocusPassthroughTerminal(),
    selectWorkspaceTab: () => { enterCommandMode(); selectWorkspace(effectiveWorkspaceId); },
    // Selects before activating, as `activateWorkspaceTab` does, so the ring
    // glides from the pane left straight to the one landed on.
    arriveByArrow: (dir, from) => {
      if (from) {
        const rects = nav.windowRects();
        const id = from.origin && rects.has(from.origin) ? from.origin : nearestInDirection(rects, from.rect, directionForArrow(dir));
        if (!id) return false;
        selectPane(id);
        navHistory.current = { direction: dir, fromId: from.id, at: id };
      } else {
        const doors = doorsRef.current;
        const door = doors[dir === 'ArrowLeft' ? doors.length - 1 : 0];
        if (!door) return false;
        selectDoor(door.id);
      }
      enterCommandMode();
      setActiveWorkspace(effectiveWorkspaceId);
      return true;
    },
    enterNextMember: (kind) => {
      const next = nextOf(kind);
      // Exactly the gesture a click on it is — a pane body's or a Door's — so
      // it acknowledges as that click does (`docs/specs/alert.md` -> Engagement).
      if (next !== null) wallActionsRef.current.onFocusPane(next);
      return next;
    },
    peekNextMember: (kind) => {
      const next = nextOf(kind);
      if (next === null) return null;
      const meta = lath.getMeta(next);
      return meta ? deriveDisplayedSurfaceLabel(surfaceKindFromParams(meta.params), next, persistedPanelTitle(meta.title)) : null;
    },
    flushPersistence: (options) => persistence.flush(options),
    prepareWorkspaceTransfer: async () => {
      // No pending kill follows a Workspace to its destination.
      finalizePendingKills(ownPendingKill);
      const snapshot = lath.store.getSnapshot();
      const doorSnapshot = doorsRef.current;
      const prepared = await prepareWorkspaceTransfer({
        workspaceId: effectiveWorkspaceId,
        naming: getWorkspace(effectiveWorkspaceId) ?? { name: '', nameIsAuto: false },
        serialize: persistence.serialize,
        surfaceIds: memberSurfaceIds,
        hasTerminal: surfaceHasTerminal,
        captureTools: () => captureToolParams(lath, memberSurfaceIds()),
      });
      // The CWD probe may outlive a split, close, or minimize. Only transfers
      // require an unchanged record; an ordinary save can publish and follow up.
      if (lath.store.getSnapshot() !== snapshot || doorsRef.current !== doorSnapshot) {
        throw new Error('Workspace changed while preparing its move; try again');
      }
      return prepared;
    },
    closeAll,
    handleDorControl,
  };
  const handleRef = useRef<WallHandle | null>(null);
  if (handleRef.current === null) handleRef.current = { workspaceId: effectiveWorkspaceId, ...methods };
  else Object.assign(handleRef.current, methods);

  useEffect(() => {
    const handle = handleRef.current!;
    const unregister = registerWallHandle(handle);
    // The router is the one window listener for `dor` requests; every Wall holds
    // a share of it so a lone Wall installs it too.
    const releaseRouter = installDorControlRouter();
    return () => {
      unregister();
      releaseRouter();
      clearWorkspaceSurfaces(handle.workspaceId);
      finalizePendingKills(kill => isOwnPendingKill(kill, handle.workspaceId));
    };
  }, []);

  // Focus handoff on a switch. Deactivating blurs the selected pane; activating
  // focuses it a frame later, once a Wall shown by the same switch is no longer
  // inert, since focus into an inert subtree is a no-op.
  // Skipped on mount (`active` has not changed), so a bare Wall is untouched.
  const prevActiveRef = useRef(active);
  useEffect(() => {
    if (prevActiveRef.current === active) return;
    prevActiveRef.current = active;
    if (!active) {
      focusSelected(false);
      // Chrome selection is a command-mode cursor in the visible Window only.
      if (isWorkspaceSelection(selectedTypeRef.current)) returnToPane();
      return;
    }
    const frame = requestAnimationFrame(() => focusSelected(true));
    return () => cancelAnimationFrame(frame);
  }, [active, focusSelected, returnToPane]);

  const addSplitPanel = useCallback((
    id: string | null,
    direction: 'right' | 'below',
    splitDirection: 'horizontal' | 'vertical',
    source: 'keyboard' | 'mouse' = 'mouse',
    /** Where its shell starts; by default the reference pane's directory. */
    cwd?: string,
  ) => {
    if (transferRefusal(id ?? selectedIdRef.current ?? undefined)) return;
    const newId = mintSurfaceId();
    const ref = id && nav.hasPane(id) ? id : null;
    // Carry the currently selected shell into every manual split.
    stageDefaultShell(newId, cwd ?? (ref ? getInheritableCwd(ref) : undefined));
    const panes = lath.listPanes();
    const refId = ref ?? (panes.length > 0 ? panes[panes.length - 1].id : null);
    const edge: Edge = direction === 'right' ? 'right' : 'bottom';
    lath.store.addLeaf(newId, terminalLeafMeta(), refId ? { refId, edge } : null);
    // Manual split is an intent to use the new terminal: select it, enter
    // passthrough, and defer DOM focus through the shared focus path.
    enterPassthrough(newId);
    onEventRef.current?.({ type: 'split', direction: splitDirection, source });
  }, [enterPassthrough, lath, nav, transferRefusal]);

  /** DOM focus left on `<body>`, where passthrough keys reach nothing: the
   *  selected pane's terminal takes it back, unless something else already
   *  holds focus or a dialog holds the keyboard. */
  const returnPassthroughFocus = useCallback(() => {
    if (modeRef.current !== 'passthrough' || !activeRef.current || dialogKeyboardActiveRef.current) return;
    if (!keyboardFocusLost()) return;
    focusSelected(true);
  }, [focusSelected]);

  /** An inline rename or the last dialog closing drops DOM focus on `<body>`;
   *  a frame later, once the gesture that closed it has focused whatever it
   *  meant to, the terminal takes it back. */
  const refocusPassthroughTerminal = useCallback(() => {
    if (modeRef.current !== 'passthrough') return;
    requestAnimationFrame(returnPassthroughFocus);
  }, [returnPassthroughFocus]);
  dialogsClosedRef.current = refocusPassthroughTerminal;
  // A context that lets go hands the keyboard back, even one opened on a pane the selection is not on.
  const contextWasOpen = useRef(false);
  useEffect(() => {
    if (contextWasOpen.current && !contextSourceId) refocusPassthroughTerminal();
    contextWasOpen.current = !!contextSourceId;
  }, [contextSourceId, refocusPassthroughTerminal]);

  // Only the active Wall watches, and only while a page could be out of sight;
  // its refocus has no frame's wait, during which typed keys would reach
  // `<body>` and be lost.
  const hasParked = useSyncExternalStore(lath.store.subscribe, () => lath.store.getSnapshot().parked.size > 0);
  const hasOtherWorkspace = useSyncExternalStore(subscribeToWorkspaces, () => getWorkspacesSnapshot().workspaces.length > 1);
  useEffect(() => {
    if (!active || !(hasParked || hasOtherWorkspace)) return;
    return watchKeyboardFocus(returnPassthroughFocus);
  }, [active, hasParked, hasOtherWorkspace, returnPassthroughFocus]);

  // --- Wall actions (for tab buttons) ---

  const wallActions: WallActions = useMemo(() => ({
    onKill: (id: string) => {
      // The confirm keystroke must reach the Wall, not the pane's xterm.
      enterCommandMode();
      requestKill(id);
    },
    onMinimize: (id: string) => {
      minimizePane(id);
    },
    onSplitH: (id: string | null, source: 'keyboard' | 'mouse' = 'mouse', cwd?: string) => {
      addSplitPanel(id, 'right', 'horizontal', source, cwd);
    },
    onSplitV: (id: string | null, source: 'keyboard' | 'mouse' = 'mouse') => {
      addSplitPanel(id, 'below', 'vertical', source);
    },
    onZoom: (id: string) => {
      if (!nav.hasPane(id)) return;
      // Zoom belongs to its pane: only the owner's control toggles zoom off. Another
      // pane's Zoom control means "zoom me" — the elevated pane exposes a
      // perimeter, so a partially covered header is reachable and must hand zoom
      // over rather than merely unzoom the owner. Acquiring zoom first enters
      // passthrough on this pane (unless it already owns focus); selectPane's
      // `releaseZoomExcept` drops the previous owner on the way through.
      const unzoom = lath.store.getSnapshot().zoomedId === id;
      if (
        !unzoom && (
          modeRef.current !== 'passthrough' ||
          selectedTypeRef.current !== 'pane' ||
          selectedIdRef.current !== id
        )
      ) {
        enterPassthrough(id);
      }
      // A gesture on this Session whichever way it goes, in passthrough or not.
      acknowledgeSession(id);
      lath.store.setZoomed(unzoom ? null : id);
    },
    onClickPanel: (id: string) => {
      enterPassthrough(id);
      acknowledgeSession(id);
    },
    onEnterPanel: (id: string) => {
      // A parked (minimized) page can still take focus; it is no pane to enter.
      if (!nav.hasPane(id)) return;
      enterPassthrough(id);
    },
    onFrameLeader: enterCommandMode,
    onFocusPane: (id: string) => {
      setConfirmKill(null);
      // Visible pane → jump straight in; minimized (a door) → reattach first.
      if (nav.hasPane(id)) {
        enterPassthrough(id);
      } else {
        const door = doorsRef.current.find((item) => item.id === id);
        if (!door) return;
        handleReattachRef.current(door, { enterPassthrough: true });
      }
      acknowledgeSession(id);
    },
    onStartRename: (id: string) => {
      setRenamingPaneId(id);
    },
    onFinishRename: (id: string, value: string) => {
      const result = renameSurface(id, value);
      setRenamingPaneId(null);
      refocusPassthroughTerminal();
      return result;
    },
    onCancelRename: () => {
      setRenamingPaneId(null);
      refocusPassthroughTerminal();
    },
    onSwapRenderMode: async (id, mode, viewport) => {
      if (transferRefusal(id) || !nav.hasPane(id)) return;
      const params = nav.paneParams(id);
      const currentRenderMode = surfaceRenderModeFromParams(params);

      // No pane, tool or not, swaps onto an iframe that would refuse its page;
      // the Display modal never offers it (docs/specs/dor-browser.md → "Iframe
      // Renderer").
      // The page on screen, which the Display modal judges too: `params.url`
      // keeps only http(s) pages, so it can name an earlier one.
      const shownUrl = getAgentBrowserScreenController(id)?.chrome().url || browserUrlFromParams(params);
      if (mode === 'iframe') {
        const refused = shownUrl ? iframeRefusal(shownUrl) : null;
        if (refused) {
          console.warn(`[dormouse] cannot swap surface '${id}' to iframe: ${refused}`);
          return;
        }
      }

      // Tools keep their Session and current URL through renderer swaps, and
      // take only their declarable renders: anything else would be written
      // as `toolRender` and launch nothing (docs/specs/dor-tool.md).
      if (isToolParams(params)) {
        if (mode === currentRenderMode || !isToolRender(mode)) return;
        const url = browserUrlFromParams(params);
        const toolProvider = parseRenderMode(mode).provider;
        if (!url || (toolProvider && !hostSupportsBrowser(toolProvider))) return;
        if (!await consentDocumentGone(id, params)) return;
        closeBrowserSurface(id, params);
        // The Tool's browser launches itself, in the Tool's own session.
        lath.store.updateParams(id, toolProvider
          ? { toolRender: mode, ...toolBrowserLaunchParams(id, params ?? {}, url, toolProvider), ...(viewport ? { browserViewport: viewport } : {}) }
          : { toolRender: mode, renderMode: mode, url, session: undefined, launchSession: undefined, launchFallback: undefined });
        return;
      }

      // Any other renderer → the native webview, at the page on screen.
      if (mode === 'webview') {
        const url = browserSurfaceUrl(shownUrl ?? '');
        if (currentRenderMode === 'webview' || !url || !getPlatform().paneWebview) return;
        swapBrowserRenderer(id, params, { surfaceType: 'browser', renderMode: 'webview', url });
        selectPane(id);
        return;
      }

      // agent-browser → iframe: frame the active tab's URL; the swap closes
      // the now-unneeded headless browser. Webview-only.
      if (currentRenderMode !== 'iframe' && mode === 'iframe') {
        if (!shownUrl) {
          console.warn(`[dormouse] cannot swap surface '${id}' to iframe: no URL observed yet`);
          return;
        }
        swapBrowserRenderer(id, params, { surfaceType: 'browser', renderMode: 'iframe', url: shownUrl });
        selectPane(id);
        return;
      }

      // iframe or the other provider → a live automated browser (screencast or
      // popout): absent a host that can launch one, inert like other
      // host-gated affordances. The swap lands NOW: the pane becomes a
      // session-less automated renderer, whose controller launches
      // the browser at the URL — headed for a popout, so it mounts already
      // popped out — and binds the session it answers with
      // (docs/specs/dor-browser.md → "Display Modal And Render Swaps").
      const provider = parseRenderMode(mode).provider;
      const currentProvider = parseRenderMode(currentRenderMode).provider;
      if (currentRenderMode !== null && provider !== null && provider !== currentProvider) {
        const rawUrl = shownUrl ?? '';
        // The swap is the second sink params.url reaches: IframePanel refuses a
        // non-http(s) source but still holds it, and this path would hand it to
        // a real Chromium tab — which `dor agent-browser open` refuses at the CLI
        // (`normalizeConcreteOpenUrl`). Same guard, so both sinks agree.
        const cwd = typeof params?.cwd === 'string' ? params.cwd : undefined;
        const url = browserSurfaceUrl(rawUrl);
        if (!url) {
          const why = rawUrl ? `'${rawUrl}' is not an http(s) URL` : 'no URL observed yet';
          console.warn(`[dormouse] cannot swap surface '${id}' to ${BROWSER_PROVIDER_GUI[provider].label}: ${why}`);
          return;
        }
        if (!hostSupportsBrowser(provider)) return;
        // A browser that cannot come up gives the previous renderer back in
        // place, even minimized meanwhile, at the URL: the embed, or the
        // previous provider reopened in its own session, so its key and handle
        // still name it.
        const previousSession = agentBrowserSessionFromParams(params);
        const restore = {
          ...params,
          surfaceType: 'browser',
          renderMode: currentRenderMode,
          url,
          session: undefined,
          ...(previousSession ? { launchSession: previousSession } : {}),
        };
        swapBrowserRenderer(id, params, { surfaceType: 'browser', renderMode: mode, url, cwd, ...(viewport ? { browserViewport: viewport } : {}), launchFallback: { restore } satisfies LaunchFallback });
        selectPane(id);
      }
    },
    onOpenBrowserPane: (id, url, mode) => {
      // A new-tab request from the iframe shim, with a click behind it or
      // confirmed, or a confirmed terminal link: in a pane webview as its
      // `dor webview`, else in a new pane beside the source.
      const reference = buildDorSurfaces().find((s) => s.id === id);
      if (!reference) throw new Error('The originating pane is no longer available.');
      const renderMode = mode ?? newTabRenderMode(url);
      const plain = renderMode === 'webview' || renderMode === 'iframe';
      // A launch that fails takes its pane with it.
      const opened = openBrowserPage({ surfaceType: 'browser', renderMode, url, ...(plain ? {} : { launchFallback: 'close' }) },
        { minimized: false, focus: mode ? undefined : true, fresh: renderMode !== 'webview', preserveSource: true, place: () => ({ ok: true, value: reference }) });
      if (!opened.ok) throw new Error(opened.message);
    },
    onShowOpenPage: showOpenPage,
    onBreakTool: (id: string) => {
      if (transferRefusal(id)) return;
      // As Kill does: the confirm keystroke must reach the Wall, not the pane's
      // xterm. Break always asks, since nothing rejoins what it splits.
      const params = lath.getMeta(id)?.params;
      if (toolFace(params) !== 'browser' || !nav.hasPane(id) || lath.isDying(id)) return;
      enterCommandMode();
      setConfirmKill({ id, char: randomKillChar(), action: 'break' });
    },
    onBrowserLaunchFailed: (id, error) => {
      // The one liveness check every creator's fallback shares.
      const params = lath.getMeta(id)?.params;
      const fallback = launchFallbackFromParams(params);
      if (!fallback || lath.isDying(id) || isClosingSurface(id)) return;
      console.warn(`[dormouse] browser surface '${id}' could not launch:`, error);
      // The fallback replaces the panel that would have said why, so the
      // reason (a provider CLI that is not installed, say) shows here.
      const reason = `The browser could not be opened (${error}).`;
      // A pane that closes says it on another, the last selected if it lives.
      const noticeId = fallback === 'close' ? [livePaneId(), ...nav.panes()].find(other => other && other !== id) : id;
      if (noticeId) showShellSpawnNotice(noticeId, reason, 8000);
      if (fallback === 'close') {
        void closeSurfaceRef.current(id);
        return;
      }
      // The failed controller goes; the pane stays, as the embed or the
      // renderer the swap replaced.
      if (fallback === 'embed') {
        void closeBrowserSurface(id, params);
        lath.store.updateParams(id, { toolRender: 'iframe', renderMode: 'iframe', launchSession: undefined, launchFallback: undefined });
      } else {
        swapBrowserRenderer(id, params, fallback.restore);
      }
    },
    onResolveToolApproval: (id: string, choice: 'upstream' | 'folder' | 'decline' | 'retry') => {
      void resolveToolApproval(id, choice);
    },
    onPinPreview: previewSlot.pin,
  }), [previewSlot, openBrowserPage, showOpenPage, renameSurface, addSplitPanel, minimizePane, enterPassthrough, enterCommandMode, requestKill, selectPane, swapBrowserRenderer, buildDorSurfaces, resolveToolApproval, lath, nav, transferRefusal, livePaneId, showShellSpawnNotice, refocusPassthroughTerminal]);
  const openContextPort = useCallback(async (id: string, entry: PortUrlEntry, mode: PortMode): Promise<void> => {
    const opening = terminalContextRef.current;
    // Success dismisses only the context that asked; a failed or cancelled
    // launch leaves it open, and a later context that replaced it stays.
    const dismiss = () => {
      if (terminalContextRef.current !== opening) return;
      cancelContextPortLaunches();
      setTerminalContext(current => current !== opening || !current ? current
        : motionIsInstant() ? null : { ...current, closing: true });
    };
    if (mode === 'system') { getPlatform().openExternal?.(entry.url); dismiss(); return; }
    const generation = contextLaunchGeneration.current;
    const current = () => generation === contextLaunchGeneration.current && activeRef.current && !closingWorkspaceRef.current
      && opening === terminalContextRef.current && opening?.id === id && !opening.closing
      && nav.hasPane(id) && !lath.isDying(id) && !isClosingSurface(id);
    const cancelledLaunch = () => new DOMException('Browser launch cancelled', 'AbortError');
    const provider = parseRenderMode(mode).provider;
    // Keep the persisted agent-browser suffix from before multiple providers.
    const key = `${id}:${entry.port}:${provider === 'agent-browser' ? 'agent' : provider ?? mode}`;
    // Requests for one target run one at a time: a second waits for the first,
    // then reuses what it placed.
    const pending = contextPortLaunches.current.get(key);
    if (pending) {
      await pending.done;
      if (current()) return openContextPort(id, entry, mode);
      throw cancelledLaunch();
    }
    let preparedId: string | undefined;
    let committed = false;
    // No cwd: a provider CLI reads project config from where it runs, and this
    // terminal's directory is only what it reported, so the host's neutral one
    // serves (docs/specs/dor-browser.md -> "Pane Context Menu Connect").
    let params: Record<string, unknown> = {
      surfaceType: 'browser', renderMode: mode, url: entry.url, contextPortKey: key,
    };
    // A prepared browser that never became a Pane closes, at once on cancel.
    // Cancelling bumps the generation first, so `current()` sees it too.
    const discard = () => { if (preparedId && !committed) void closeBrowserSurface(preparedId, params); };
    const operation = (async () => {
      const existing = findSurfaceByParams(params => (params as { contextPortKey?: unknown } | undefined)?.contextPortKey === key);
      if (existing) {
        revealSurface(existing.id);
        const chrome = getAgentBrowserScreenController(existing.id)?.chromeActions;
        if (provider) requestBrowserRenderMode(existing.id, lath.getMeta(existing.id)?.params ?? {}, mode, { url: entry.url });
        // An undriven renderer navigates through its chrome where mounted, as its URL bar does.
        else if (chrome) chrome.navigate(entry.url);
        else lath.store.updateParams(existing.id, { url: entry.url });
        return;
      }
      if (provider && !hostSupportsBrowser(provider)) throw new Error(providerUnavailable(provider));
      try {
        if (provider) {
          preparedId = mintSurfaceId();
          const controller = acquireAgentBrowserSurfaceController(preparedId, { ...params, renderMode: mode });
          const result = await controller.prepareForPlacement();
          if (result.status === 'cancelled' || !current()) throw cancelledLaunch();
          if (result.status === 'failed') throw new Error(result.error);
          params = { ...params, ...result.params };
        }
        const reference = buildDorSurfaces().find(surface => surface.id === id);
        if (!reference) throw new Error('The parent terminal is no longer available');
        const created = createContentSurface({ minimized: false, reference, preserveSource: true,
          preparedId, params, title: hostPathDisplay(entry.url, true) });
        if (!created.ok) throw new Error(created.message);
        committed = true;
        enterPassthrough(created.value.id);
      } finally {
        discard();
      }
    })();
    const launch = { done: operation, cancel: discard };
    contextPortLaunches.current.set(key, launch);
    try { await operation; dismiss(); } finally {
      if (contextPortLaunches.current.get(key) === launch) contextPortLaunches.current.delete(key);
    }
  }, [buildDorSurfaces, findSurfaceByParams, createContentSurface, enterPassthrough, revealSurface, lath, nav, cancelContextPortLaunches]);
  breakToolRef.current = async (id: string) => {
    if (transferRefusal(id)) return;
    // docs/specs/dor-tool.md -> Run end: the Tool becomes the plain
    // terminal it runs in, still running, and its page reopens —
    // reloaded, at the URL on screen, in the renderer it used where this
    // host has it — as an ordinary browser Surface beside it.
    const params = lath.getMeta(id)?.params;
    if (toolFace(params) !== 'browser' || !await consentDocumentGone(id, params)) return;
    // Only an http(s) page reopens, as a swap judges it; a transient or error
    // page on screen falls back to the Tool's own URL.
    const shownUrl = browserSurfaceUrl(getAgentBrowserScreenController(id)?.chrome().url ?? '') ?? browserUrlFromParams(params);
    const mode = resolveRenderMode(params);
    if (!shownUrl) return;
    if (terminalContextRef.current?.id === id) setTerminalContext(null);
    endToolDesignation(lath, id);
    const provider = parseRenderMode(mode).provider;
    const reference = buildDorSurfaces().find((s) => s.id === id);
    if (!reference) return;
    const created = createContentSurface({
      minimized: false,
      preserveSource: true,
      // A launch that fails takes its pane with it. No cwd, as openContextPort.
      params: provider && hostSupportsBrowser(provider)
        ? { surfaceType: 'browser', renderMode: mode, url: shownUrl, launchFallback: 'close' satisfies LaunchFallback }
        : { surfaceType: 'browser', renderMode: 'iframe', url: shownUrl },
      reference,
      title: hostPathDisplay(shownUrl, true),
    });
    if (created.ok) enterPassthrough(created.value.id);
  };

  const contextActions = useMemo(() => ({
    id: contextSourceId,
    mounted: terminalContext,
    mode: contextView.mode,
    focusRequest: contextView.focusRequest,
    setMode: (mode: ContextMode, focusTerminal = false) => {
      // Reset waits for the host. A later opening or a switch to properties
      // owns the keyboard, even when it belongs to the same pane.
      if (terminalContext !== terminalContextRef.current || terminalContext?.closing) return;
      if (focusTerminal ? !activeRef.current : contextView.mode === mode) return;
      const focusRequest = focusTerminal ? ++focusRequests.current : undefined;
      setContextView(current => current === contextView ? { mode, focusRequest } : current);
    },
    terminalFocused: () => {
      const id = terminalContextRef.current?.id;
      // The source keeps no focus while its context holds the keyboard.
      if (id && modeRef.current !== 'passthrough') enterPassthrough(id, { focus: false });
    },
    open: (id: string, options?: TerminalContextOpenOptions) => {
      const params = lath.getMeta(id)?.params;
      const { mode = 'properties', focusTerminal, ...rest } = options ?? {};
      // A browser Surface's context has properties only.
      if (toolPendingFromParams(params) || isAuxSession(id) || isClosingSurface(id) || lath.isDying(id) || (mode === 'aux' && !hasTerminal(surfaceKindFromParams(params)))) return;
      cancelContextPortLaunches();
      setTerminalContext({ id, ...rest });
      setContextView({ mode, focusRequest: focusTerminal ? ++focusRequests.current : undefined });
      fireEvent({ type: 'contextOpen', id, mode });
    },
    close: () => {
      cancelContextPortLaunches();
      const instant = motionIsInstant();
      setTerminalContext(current => {
        if (!current || instant) return null;
        // Same object while already closing, so the removal timer keeps running.
        return current.closing ? current : { ...current, closing: true };
      });
    },
    promote: async (id: string) => {
      if (isClosingSurface(id)) throw new Error('This terminal is closing');
      if (!getAux(id) || !nav.hasPane(id)) throw new Error('Aux terminal cannot be placed beside this terminal');
      const aux = await beginPromotion(id);
      const placed = lath.store.addLeaf(aux.id, terminalLeafMeta(), { refId: id, edge: lath.store.autoEdgeFor(id) });
      if (!placed.ok) {
        await cancelPromotion(id);
        throw new Error('Could not split the source pane');
      }
      finishPromotion(id);
      setTerminalContext(null);
      enterPassthrough(aux.id);
    },
    openPort: openContextPort,
    improve: setImproving,
  }), [contextSourceId, terminalContext, contextView, lath, nav, enterPassthrough, openContextPort, cancelContextPortLaunches, fireEvent]);

  const wallActionsRef = useRef(wallActions);
  wallActionsRef.current = wallActions;

  // The pane props contract's write sink: a pane or header's title and params
  // writes (docs/specs/tiling-engine.md → "Pane props contract").
  const paneWrite = useMemo<PaneWriteActions>(() => ({
    setTitle: (id, title) => lath.store.setTitle(id, title),
    updateParams: (id, patch) => lath.store.updateParams(id, patch),
  }), [lath]);

  const navHistory = useWallKeyboard({
    nav,
    activeRef,
    workspaceId,
    // Cmd-Arrow swaps leaf identities. Titles and registry entries follow ids.
    swapWithNeighbor: (fromId, toId) => { lath.store.swapLeaves(fromId, toId); },
    modeRef,
    selectedIdRef,
    selectedTypeRef,
    doorsRef,
    confirmKillRef,
    renamingRef,
    dialogKeyboardActiveRef,
    wallActionsRef,
    handleReattachRef,
    selectPane,
    selectDoor,
    selectWorkspace,
    returnToPane,
    enterPassthrough,
    enterCommandMode,
    minimizePane,
    // `!` means to type in the terminal: it takes the keyboard.
    openTerminalContext: (id, { mode, origin }) => contextActions.open(id, { origin, mode, focusTerminal: mode === 'aux' }),
    requestKill,
    reopenClosed: () => { void reopenClosed({ gesture: true }); },
    pressInterrupt: async id => {
      const count = interruptCountRef.current + 1;
      setInterruptCount(count < INTERRUPT_PRESSES ? count : 0);
      if (count < INTERRUPT_PRESSES) return;
      if (transferRefusal(id) || !nav.hasPane(id) || lath.isDying(id)) return;
      const params = lath.getMeta(id)?.params;
      if (surfaceKindFromParams(params) === 'browser') {
        // A new Surface takes the slot (I10); the page records as its close would.
        if (closeKindOf(id) === 'reopenable') pushSurfaceRecordRef.current(id);
        const newId = mintSurfaceId();
        stageDefaultShell(newId, stringParam(params?.cwd));
        replaceWithTerminal(lath, id, newId);
        enterPassthrough(newId);
        return;
      }
      if (isToolParams(params)) {
        if (!await consentDocumentGone(id, params)) return;
        if (terminalContextRef.current?.id === id) setTerminalContext(null);
        endToolDesignation(lath, id);
      }
      // Unheld, so a Tool's run ends as at the user's own Ctrl+C.
      writeUserInput(id, '\x03');
      enterPassthrough(id);
    },
    // Every key reaches this, passthrough included: no update unless charged.
    clearInterrupt: () => { if (interruptCountRef.current) setInterruptCount(0); },
    acceptKill,
    rejectKill,
    strayKeyRef,
    raiseStrayKey,
    dismissStrayKey,
    setRenamingPaneId,
    fireEvent,
  });

  // LathHost surfaces `focusin` inside a leaf as an op proposal (embed self-focus
  // adoption): passthrough → enter the leaf if selection differs;
  // command → move selection onto it.
  const onLeafFocused = useCallback((id: string) => {
    // A parked (minimized) leaf's page can still focus itself; it is no pane to select.
    if (!nav.hasPane(id)) return;
    if (modeRef.current === 'passthrough') {
      // The embed moved DOM focus; no human gesture reached this Session.
      if (selectedIdRef.current !== id) enterPassthrough(id);
      return;
    }
    if (selectedTypeRef.current !== 'pane' || selectedIdRef.current !== id) selectPane(id);
  }, [nav, enterPassthrough, selectPane]);

  // Stable so LathHost's sash-drag effect never re-subscribes on a Wall re-render.
  const onCommitResize = useCallback((splitPath: number[], boundary: number, deltaPx: number) => {
    lath.store.resizeBoundary(splitPath, boundary, deltaPx);
  }, [lath]);

  // --- Pane / Door drag-and-drop (docs/specs/tiling-engine.md → "Hierarchical drag
  // and drop"). LathHost owns the gesture and hit-testing; the Wall owns the op
  // commit + selection policy. ---

  // Drop of a pane onto a hit-tested target: commit the move (command mode unchanged),
  // then select it. A center-drop swap mirrors the Cmd-Arrow swap's `move` event so
  // tutorial/event consumers behave identically.
  const onProposeMove = useCallback((id: string, target: DropTarget) => {
    const r = lath.store.moveLeaf(id, target);
    if (!r.ok) return;
    if (target.kind === 'swap') fireEvent({ type: 'move', fromId: id, toId: target.leaf });
    selectPane(id);
  }, [lath, fireEvent, selectPane]);

  // A Door received a press in the baseboard — hand its item + press point to LathHost,
  // which starts an inactive external drag and applies the threshold.
  const onDoorDragStart = useCallback((item: DooredItem, press: { clientX: number; clientY: number }) => {
    setDoorDrag({ item, startX: press.clientX, startY: press.clientY });
  }, []);

  // Drop of a dragged-out Door: `null` (sub-threshold press, cancel, or no candidate)
  // clears the transient drag and leaves the Door where it is; a target reattaches the
  // surface at the hit-tested position. The token is NOT consulted — the user chose the
  // spot.
  const onExternalDrop = useCallback((target: DropTarget | null) => {
    const dd = doorDrag;
    setDoorDrag(null);
    if (!dd || !target) return;
    const item = dd.item;
    // A kill or move during the drag can retire this Door before release.
    const meta = lath.getMeta(item.id);
    if (!meta || !doorsRef.current.some(door => door.id === item.id)) return;
    const r = lath.store.insertLeaf(item.id, meta, target);
    if (!r.ok) return; // insert failed (unexpected) → the Door stays put
    removeDoor(item.id);
    selectPane(item.id);
  }, [doorDrag, lath, removeDoor, selectPane]);

  // --- Render ---

  return (
    <WorkspaceIdContext.Provider value={effectiveWorkspaceId}>
    <WorkspaceShownContext.Provider value={shown}>
    <WorkspaceActiveContext.Provider value={active}>
    <ModeContext.Provider value={mode}>
      <SelectedIdContext.Provider value={selectedId}>
      <PassthroughPaneIdContext.Provider value={passthroughPaneId}>
        <WallActionsContext.Provider value={wallActions}>
          <TerminalContextContext.Provider value={contextActions}>
          <PaneWriteContext.Provider value={paneWrite}>
          <PaneElementsContext.Provider value={paneElementsContextValue}>
          <DoorElementsContext.Provider value={doorElementsContextValue}>
          <RenamingIdContext.Provider value={renamingPaneId}>
          <ZoomedIdContext.Provider value={zoomedId}>
          <WindowFocusedContext.Provider value={windowFocused && active}>
          <DialogKeyboardContext.Provider value={acquireDialogKeyboard}>
          <div className="flex-1 min-h-0 flex flex-col bg-app-bg text-app-fg font-sans overflow-hidden">
            {/* The tiling area — 2px bottom inset keeps rounded panes distinct from the baseboard. */}
            {/* 1.75 = PANE_GUTTER_PX (7px) in design.tsx — keep in sync. */}
            <div className="flex-1 min-h-0 relative px-1.75 pt-1.75 pb-0.5">
              <div ref={tilingRef} className="absolute inset-x-1.75 top-1.75 bottom-0.5">
                <LathHost
                  lath={lath}
                  onCommitResize={onCommitResize}
                  onLeafFocused={onLeafFocused}
                  onDragStart={selectPane}
                  onProposeMove={onProposeMove}
                  onProposeMinimize={minimizePane}
                  externalDrag={doorDrag ? { id: doorDrag.item.id, startX: doorDrag.startX, startY: doorDrag.startY } : null}
                  onExternalDrop={onExternalDrop}
                  workspaceDrag={workspaceId !== undefined ? surfaceWorkspaceDrag : undefined}
                  foreignDropRef={foreignDropRef}
                />
                <WorkspaceSelectionOverlay lathStore={lath.store} subscribeLathFrames={lath.subscribeFrames} selectedId={terminalContext?.id ?? selectedId} selectedType={terminalContext ? 'pane' : selectedType} mode={mode} active={active} contextPanel={lath.contextPanel} />
              </div>
            </div>

            {/* Baseboard — always present; the mobile composition is `MobileWall`, not a baseboard-less Wall. */}
            <Baseboard
              items={doorChips}
              onReattach={reattachFromDoor}
              notice={baseboardNotice}
              controls={baseboardControls}
              hint={baseboardHint}
              onDoorDragStart={onDoorDragStart}
            />

            {/* Kill confirmation overlay — centered over the pane being killed.
                Gated on `active` with the modal hosts below: its Escape trap is
                a window listener, and an inactive Wall consumes no window input
                (docs/specs/layout.md → "Workspaces"). The staged confirmation
                is React state, so a switch away and back shows it again. */}
            {active && confirmKill && (
              <KillConfirmOverlay
                confirmKill={confirmKill}
                paneElements={paneElements}
                onConfirm={() => acceptKill()}
                onCancel={() => rejectKill()}
              />
            )}

            {active && interruptCount > 0 && selectedId && (
              <InterruptChargeModal
                count={interruptCount}
                kind={surfaceKindFromParams(lath.getMeta(selectedId)?.params)}
                targetElement={resolvePaneElement(paneElements.get(selectedId))}
              />
            )}

            {/* Stray-key prompt — over the selected pane, or the Wall when a
                Door or Workspace tab is selected. Gated on `active` for the
                same reason as the kill overlay. */}
            {active && strayKey !== null && (
              <StrayKeyModal
                strayKey={strayKey}
                workspaces={workspaceId !== undefined}
                targetElement={selectedType === 'pane' && selectedId ? resolvePaneElement(paneElements.get(selectedId)) : null}
                onCancel={dismissStrayKey}
              />
            )}

            <ShellSpawnNotice
              notice={shellSpawnNotice}
              onExpire={expireShellSpawnNotice}
              paneElements={paneElements}
              version={paneElementsVersion}
            />

            {/* Modal hosts belong to the active Wall only — each is a
                window-level dialog, and each needs THIS Wall's
                `DialogKeyboardContext` to suppress command-mode dispatch, so
                they are gated rather than hoisted. Their state lives in stores,
                so it survives a switch. */}
            {active ? (
              <>
                <ExternalLinkModalHost />
                <ToolEditorCloseModalHost />
                <AgentBrowserScreenModalHost />
                {improving && <ToolImproveModalHost id={improving} lath={lath} onClose={closeImprove}
                  onOpenTerminal={directory => wallActions.onSplitH(improving, 'mouse', directory)} />}
                {enableBurrow ? (
                  <Suspense fallback={null}>
                    <RemotePairingModalHost />
                  </Suspense>
                ) : null}
                {dialogHost}
              </>
            ) : null}

          </div>
          </DialogKeyboardContext.Provider>
          </WindowFocusedContext.Provider>
          </ZoomedIdContext.Provider>
          </RenamingIdContext.Provider>
          </DoorElementsContext.Provider>
          </PaneElementsContext.Provider>
          </PaneWriteContext.Provider>
          </TerminalContextContext.Provider>
        </WallActionsContext.Provider>
      </PassthroughPaneIdContext.Provider>
      </SelectedIdContext.Provider>
    </ModeContext.Provider>
    </WorkspaceActiveContext.Provider>
    </WorkspaceShownContext.Provider>
    </WorkspaceIdContext.Provider>
  );
}
