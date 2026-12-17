import { validateInputEvents, encodeInputEvents } from '../../../../dor/src/input-events';
import { moveSurface } from './surface-move';
import { messageOf } from '../../lib/errors';
import { clearHoldLapse, holdForHostInterrupt, releaseRunHold } from '../../lib/tool-run-hold';
import { recordToolDirty } from '../../lib/tool-dirty-store';
import { recordToolFiles } from '../../lib/tool-files-store';
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { getPlatform, PLATFORM_STRING } from '../../lib/platform';
import { currentWindowRef, isWorkspaceShown } from '../../lib/workspace-store';
import type { WorkspaceId } from '../../lib/session-types';
import type { DorControlRequestPayload, DorControlResult } from 'dor/protocol';
import { compareSurfaceIds, parseSurfaceTarget, SURFACE_CONTROL_METHODS, unsupportedControlMethodMessage, type ParsedSurfaceTarget } from 'dor/protocol';
import type {
  ArrangeSurfacesResponse,
  BrowserAutomationProvider,
  Surface as DorSurface,
  SplitDirection as DorSplitDirection,
  ResolvedSplitDirection as DorResolvedSplitDirection,
  ParseResult,
  EnsureSurfaceResponse,
  SetSurfaceRequest,
  SetSurfaceResponse,
  ToolOrigin,
  ToolSurfaceResponse,
} from 'dor/commands/types';
import { hasBrowser, hasTerminal, NAVIGATION_CANCELLED_ERROR, PREVIEW_SUPERSEDED_ERROR, setSurfaceRefusal, SURFACE_VIEWS } from 'dor/commands/types';
import { MAX_AWAIT_TIMEOUT_MS } from '../../lib/alert-manager';
import { isPendingKillSession, pendingSurfaceRefusal } from '../../lib/pending-kills';
import type { OpenPort, PtyDataDetail } from '../../lib/platform/types';
import { readToolLaunch, toolOriginOf, type ToolKeyScope, type ToolRender } from '../../lib/platform/tool-types';
import { buildShellCommandForKind, buildWindowsPortableCommand, hasShellInputControls, shellCommandKind } from 'dor/commands/shell-quote';
import { buildToolShellCommand, windowsViewerArgs } from 'dor/commands/viewer-args';
import {
  getDefaultShellOpts,
  getSessionInputVersion,
  getTerminalInstance,
  getTerminalPaneState,
  getTerminalShellKind,
  hasLaunchPrompt,
  isPaneOscDriven,
  launchAtPrompt,
  markSessionTouched,
  respawnTerminal,
  subscribeToTerminalPaneState,
  setSessionAttention,
  userTitleRefusal,
  waitForTerminalState,
  type WaitOutcome,
} from '../../lib/terminal-registry';
import { stripTerminalControls, UNFINISHED_ESCAPE_TAIL } from '../../lib/terminal-controls';
import { squeezed } from '../../lib/tool-launch-line';
import { isAuxSession, registry } from '../../lib/terminal-store';
import { cwdPathsEqual, surfaceRunsCommand, type TerminalPaneState } from '../../lib/terminal-state';
import { isAllowedBinaryFor } from '../../lib/agent-browser-binary';
import { auxParentOf, getAux, killAux } from '../../lib/aux-terminal';
import { isWorkspaceTransferPending } from '../../lib/window-session-aggregator';
import { nonblankParam, stringParam } from './dor-control-shared';
import { describeRenameRejection } from './IllegalRenameWarning';
import { getAgentBrowserSurfaceController, handOverBrowserStream } from './agent-browser-surface-controller';
import {
  callerStillPlaceable,
  toolTakesOverCaller,
  type ToolTakeoverGate,
} from './tool-takeover';
import { attachSurfacePorts } from './surface-ports';
import { browserSurfaceUrl, hostPathDisplay, iframeRefusal, samePage } from './browser-url';
import { flashSurface } from './surface-flash';
import type { RenderMode } from './agent-browser-screen';
import { showInWebviewTab } from './webview-tabs';
import { isBrowserProvider, isTcpPort, parseRenderMode, renderModeFor, renderModeHasTabs } from 'dor-lib-common/browser-providers';
import type { BrowserResult } from '../../lib/platform/browser-automation';
import { BROWSER_PROVIDER_GUI, browserHandle, headedRenderMode, isHeadedMode, providerUnavailable } from './browser-automation';
import { defaultBrowserViewportConfig, isBrowserViewportSetting, resolveBrowserViewport, type BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import { BrowserBindingReservations } from './browser-binding-reservations';
import { listWallHandles } from './wall-handles';
import {
  agentBrowserSessionFromParams,
  browserBindingFromParams,
  browserTabsFromParams,
  browserUrlFromParams,
  isPreviewSlotFor,
  isPreviewSlotParams,
  isToolParams,
  matchesToolKey,
  previewSlotKeyFromParams,
  namespacedToolKey,
  resolveRenderMode,
  surfaceKindFromParams,
  type LaunchFallback,
  toolKeysEqual,
  toolFace,
  toolPendingFromParams,
  viewportFromMeasurement,
  type ToolIdentityParams,
  type ToolPending,
} from './browser-surface';
import { decidePreviewSlot, retargetToolLeaf, type PreviewSlotPin } from './preview-slot';
import { beginSlotSwitch } from './preview-transition';
import { commitPreviewTransition, endPreviewTransition } from '../../lib/preview-transition-store';
import { retireToolRun, type HeldToolState } from './use-tool-serving';
import { endToolDesignation } from './use-tool-run-end';
import { validToolFragment, validToolSlot } from '@dor-tools/api/osc';
import { confirmToolEditorsClose } from '../../lib/tool-editor';
import { confirmLinkOpen } from '../../lib/external-link-confirmation';
import { directoryOf } from '../../lib/tool-open-requests';
import { commitToolHistory, linkOpenNeedsConfirmation, toolHistory, toolLocation, toolNavigationPending, trustedOpenStands } from './tool-navigation';

import { listenerUrlsByPort } from './port-url';
import { lathLayoutExpression, planArrange, surfaceSize } from './surface-layout';
import { parseLayout, type LayoutNode } from 'dor-lib-common/layout-expression';
import type { LathTree } from '../../lib/lath/model';
import { becomeToolMeta, dorDirectionForEdge, toolLeafMeta, type LathWallEngine } from './lath-wall-engine';
import type { WallNav } from './keyboard/types';
import { toolCommandFromParams } from '../../lib/session-save';
import { rehydrateTool, STOP_SETTLE_MS } from './tool-reaper';
import { beginToolStop, endToolStop, hasToolDehydrate } from '../../lib/tool-reap-store';
import { getToolAnnounce } from '../../lib/tool-announce-store';
import { VIEW_ERROR_ARGV } from '@dor-tools/suite/file-viewer-format';
import type { LeafMeta } from '../../lib/lath/persistence';
import type { DooredItem } from './wall-types';

/** The params a Wall reads. The Window-level params (`scope`, and the container
 *  verbs' own) are the router's, not a Wall's: `WindowControlParams` in
 *  `workspace-control.ts`. */
export type DorControlParams = {
  /** A document link's placement: in place of its source, or `new`. */
  link?: unknown;
  /** `dor arrange`'s expression and `--minimize-others`. */
  layout?: unknown;
  minimizeOthers?: unknown;
  fragment?: unknown;
  history?: unknown;
  destination?: unknown;
  focus?: unknown;
  dangerouslyDestroyIframePageState?: unknown;
  provider?: unknown;
  proposed?: unknown;
  command?: unknown;
  confirmation?: unknown;
  cwd?: unknown;
  direction?: unknown;
  events?: unknown;
  key?: unknown;
  lines?: unknown;
  minimized?: unknown;
  timeoutMs?: unknown;
  until?: unknown;
  restart?: unknown;
  binaryPath?: unknown;
  includePorts?: unknown;
  session?: unknown;
  surface?: unknown;
  from?: unknown;
  url?: unknown;
  // Container refs arrive unvalidated like every other param; the router types
  // them before use (`dor-control-router.ts`).
  workspace?: unknown;
  window?: unknown;
  scrollback?: unknown;
  wsPort?: unknown;
  name?: unknown;
  fresh?: unknown;
  args?: unknown;
  global?: unknown;
  file?: unknown;
  /** `tool.openHandlers`: the file the picker asks about. */
  target?: unknown;
  tool?: unknown;
  setting?: unknown;
  initialViewport?: unknown;
  preview?: unknown;
  /** `surface.tool` preview's slot key (`--slot`); none for the unkeyed slot. */
  slot?: unknown;
  /** `surface.set`'s targets and properties. */
  surfaces?: unknown;
  view?: unknown;
  title?: unknown;
  todo?: unknown;
  ringing?: unknown;
};

// The webview view of a control request: the shared wire payload, but with
// semantically-typed params, a `respond` callback the transport layer wires back
// to the request's `requestId`, and a `signal` that fires when the request is
// cancelled — the `dor` client hung up, or the control server's deadline passed.
// A handler that parks (a long `dor await`) must listen to it and release
// whatever it armed; nothing it responds with afterwards can reach the client.
// Both are supplied by `lib/src/lib/platform/dor-control-dispatch.ts`.
export type DorControlRequest = Omit<DorControlRequestPayload, 'params'> & {
  params?: DorControlParams;
  respond: (response: DorControlResult) => void;
  /** `dispatchDorControlRequest` supplies one for every request; a test that
   *  dispatches the event itself may not, so consumers treat it as optional. */
  signal?: AbortSignal;
  /** The caller's own OSC 367 `open`, which only a running designated Tool
   *  may make and whose failure shows in the preview slot. Never set by a
   *  control-socket request. */
  oscOpen?: true;
  /** An `oscOpen` the Tool marked `trusted`, which spares the script question
   *  only for a file in the folder it shows (`trustedOpenStands`). Never set by
   *  a control-socket request. */
  oscTrusted?: true;
  /** A click on a terminal link, which asks before a page that runs its own
   *  script. Never set by a control-socket request. */
  terminalLink?: true;
  /** The default placement reference when it is not the caller: an aux terminal's
   *  source this Wall holds (`requestForWall` in `dor-control-shared.ts`). */
  placementSurfaceId?: string;
};

/** Outcome of {@link EnsureBrowserSurface}: the fields the caller maps onto
 *  its response, or a failure message. `minimized` is the surface's current
 *  minimized state (the reused surface's; a fresh one's is what was asked). */
type EnsureBrowserSurfaceResult =
  | { ok: true; status: 'created' | 'existing' | 'replaced'; surfaceId: string; minimized: boolean }
  | { ok: false; message: string };

/** Reuse-or-create an automated browser surface for the session a `dor agent-browser` /
 *  `dor playwright` command just drove — the surface half of the control plane. */
type EnsureBrowserSurface = (args: {
  focus: boolean;
  /** A Surface this creates is born a Door; a reused one stays as it is. */
  minimized: boolean;
  provider: BrowserAutomationProvider;
  headed?: boolean;
  nativeIdentity: string;
  cwd?: string;
  key?: string;
  session: string;
  /** The browser's stream, for the Surface's controller to view at once. */
  stream?: number;
  binaryPath?: string;
  initialViewport?: BrowserViewportSetting;
  /** Resolved lazily, only when a fresh surface must be created: the reuse path
   *  must succeed without a visible reference (e.g. `dor agent-browser` from a minimized
   *  terminal refreshing an existing surface). */
  reference: () => ParseResult<DorSurface>;
  preserveSource?: boolean;
}) => EnsureBrowserSurfaceResult;

function matchesTarget(
  classified: Exclude<ParsedSurfaceTarget, { kind: 'invalid' }>,
  surface: DorSurface,
  callerSurfaceId: string | undefined,
): boolean {
  switch (classified.kind) {
    case 'focused':
      return surface.focused;
    case 'self':
      return callerSurfaceId !== undefined && surface.id === callerSurfaceId;
    case 'id':
      return classified.id === surface.id;
    case 'title':
      return surface.title === classified.title;
  }
}

function resolveSurfaceTarget(
  surfaces: DorSurface[],
  target: string | undefined,
  callerSurfaceId: string | undefined,
): ParseResult<DorSurface> {
  // A caller this Wall does not hold never reaches here as one: the router
  // drops it before dispatching (`requestForWall`), so an omitted target falls
  // back to this Workspace's focused Surface. A held caller these surfaces
  // omit (a minimized one, among visible panes) falls back the same way.
  const resolvedTarget = target ?? (callerSurfaceId !== undefined ? 'surface:self' : 'surface:focused');
  const classified = parseSurfaceTarget(resolvedTarget);
  if (classified.kind === 'invalid') return { ok: false, message: classified.message };
  const matches = surfaces.filter((surface) => matchesTarget(classified, surface, callerSurfaceId));
  if (matches.length === 1) return { ok: true, value: matches[0] };
  if (matches.length > 1) {
    const listed = matches.map((surface) => `${surface.id} ${JSON.stringify(surface.title)}`).join(', ');
    return { ok: false, message: `surface target '${resolvedTarget}' matched multiple surfaces: ${listed}` };
  }
  // A title names a Surface the user can see; there is no falling back to
  // another one when it names none.
  if (classified.kind === 'title') {
    return { ok: false, message: `surface target '${resolvedTarget}' was not found` };
  }
  const fallback = !target ? (surfaces.find((surface) => surface.focused) ?? surfaces[0] ?? null) : null;
  if (fallback) return { ok: true, value: fallback };
  const pending = classified.kind === 'id' ? pendingSurfaceRefusal(classified.id) : null;
  return { ok: false, message: pending ?? `surface '${resolvedTarget}' was not found` };
}

function booleanParam(value: unknown): boolean {
  return value === true;
}

function stringArrayParam(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return undefined;
  return value;
}

function numberParam(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readSurfaceText(surfaceId: string, lines: number | undefined, scrollback: boolean): string {
  const terminal = getTerminalInstance(surfaceId);
  if (!terminal) return '';

  // Read rendered text straight off the xterm buffer so both modes return clean,
  // ANSI-free lines and `--lines` trims by rendered line consistently. With
  // scrollback we walk the whole buffer (history + screen); otherwise just the
  // visible screen, which sits at `baseY..length`.
  const buffer = terminal.buffer.active;
  const start = scrollback ? 0 : Math.max(0, buffer.baseY);
  const end = buffer.length;
  const collected: string[] = [];
  for (let row = start; row < end; row += 1) {
    collected.push(buffer.getLine(row)?.translateToString(true) ?? '');
  }

  const text = collected.join('\n').replace(/\n+$/, '');
  return lines === undefined ? text : text.split('\n').slice(-lines).join('\n');
}

// `dor ensure --restart` blocks the CLI while we interrupt a live command and
// re-run it. Rather than guess at timings, poll the integration-derived
// terminal state: a command is gone once `currentCommand` clears (commandFinish
// → prompt) and back once the surface reports the same command live again.
export const PROMPT_RETURN_TIMEOUT_MS = 15_000;
const COMMAND_START_TIMEOUT_MS = 15_000;
/** How long a preview retarget waits for the slot's prompt after its Ctrl+C:
 *  an occupant still running then ignores it (`less` without `-K`, an editor),
 *  so the slot is kept rather than holding the launch queue
 *  (docs/specs/dor-tool.md -> Preview slot). */
export const PREVIEW_INTERRUPT_GRACE_MS = 1_000;

/** Await `wait` with the launch queue released, then retake it behind
 *  whatever queued meanwhile: anything read of the Wall before is stale after. */
type ReleasedWait = <T>(wait: PromiseLike<T>) => Promise<T>;

/** A serial queue whose work can step out of it for a wait only the user ends
 *  (docs/specs/dor-tool.md -> Identity and dedupe). */
function createToolSpawnQueue() {
  let tail: Promise<void> = Promise.resolve();
  /** Resolves to its release once everything queued before it has released. */
  const take = (): Promise<() => void> => {
    let release!: () => void;
    const turn = new Promise<void>(resolve => { release = resolve; });
    const taken = tail.then(() => release);
    tail = tail.then(() => turn);
    return taken;
  };
  return async <T>(work: (released: ReleasedWait) => PromiseLike<T>): Promise<T> => {
    let release = await take();
    try {
      return await work(async wait => {
        release();
        try {
          return await wait;
        } finally {
          release = await take();
        }
      });
    } finally {
      release();
    }
  };
}

/**
 * Serialize Tool requests and approval completions across lookup, key matching,
 * creation, and startup. Module scope shares the queue across control requests
 * and Walls in this renderer.
 */
export const queueToolSpawn = createToolSpawnQueue();

/** A completed run proves startup only for this command and directory, and
 * only when it differs from the completion observed before injection. */
function completedCommandMatches(
  state: TerminalPaneState, command: string, cwd: string, previousRunId: string | null = null,
): boolean {
  return state.lastCommand !== null && state.lastCommand.id !== previousRunId
    && surfaceRunsCommand({ ...state, currentCommand: state.lastCommand }, command, cwd);
}

/** What the pane shows of a launched command when replying: only evidence
 * available now. A previous completed run cannot prove a retarget/restart;
 * compare its run id with the history observed before injection. */
function observedCommandState(
  newSurface: boolean, id: string, command: string, cwd: string, previousRunId?: string | null,
): EnsureSurfaceResponse['commandState'] {
  const state = getTerminalPaneState(id);
  if (surfaceRunsCommand(state, command, cwd)) return 'running';
  if (newSurface) return completedCommandMatches(state, command, cwd) ? 'ended' : 'unconfirmed';
  if (previousRunId !== undefined && completedCommandMatches(state, command, cwd, previousRunId)) return 'ended';
  return 'queued';
}

/** A Tool reply's command state: an approval, a takeover, and a superseded
 * preview are settled by their status alone. */
export function toolCommandState(
  status: ToolSurfaceResponse['status'], id: string, command: string, cwd: string, previousRunId?: string | null,
): ToolSurfaceResponse['commandState'] {
  if (status === 'pending') return 'awaiting_approval';
  if (status === 'takeover') return 'queued';
  if (status === 'superseded') return 'ended';
  return observedCommandState(status === 'created', id, command, cwd, previousRunId);
}

/** A terminal-only Tool is ready once its output has been quiet this long. */
export const PREVIEW_OUTPUT_QUIET_MS = 250;

/**
 * Call `onReady` when the command whose `line` is about to be typed into `id`
 * has finished, or has printed visible text and then been quiet for
 * `PREVIEW_OUTPUT_QUIET_MS` while `terminalFace` holds: a preview slot switch's
 * terminal ready signal (docs/specs/dor-tool.md -> Switching the slot). Text is
 * visible when something other than controls, OSC payloads, whitespace, and the
 * whole echo of `line` remains: a built-in viewer prints only OSC, and the echo
 * can arrive across reads or share one with the command's first output. Returns
 * its stop.
 */
export function watchTerminalReady(
  id: string,
  line: string,
  terminalFace: () => boolean,
  onReady: () => void,
): () => void {
  const platform = getPlatform();
  const before = getTerminalPaneState(id).lastCommand?.id ?? null;
  /** What of the echo is still to come, until something other than it is read. */
  let echo: string | null = squeezed(line);
  let quiet: ReturnType<typeof setTimeout> | undefined;
  // A CSI or ESC sequence cut at one read's end, held so its tail in the next
  // read is not taken for visible text.
  let held = '';
  const onData = (detail: PtyDataDetail) => {
    if (detail.id !== id) return;
    const input = held + (detail.textData ?? detail.data);
    held = UNFINISHED_ESCAPE_TAIL.exec(input)?.[0] ?? '';
    const text = squeezed(stripTerminalControls(input.slice(0, input.length - held.length)));
    if (!text) return;
    echo = echo?.startsWith(text) ? echo.slice(text.length) : null;
    clearTimeout(quiet);
    // An echo cut short by quiet was output the line starts with (echo off).
    if (echo !== '') quiet = setTimeout(() => { if (terminalFace()) onReady(); }, PREVIEW_OUTPUT_QUIET_MS);
  };
  const onState = (changed?: string) => {
    if (changed !== undefined && changed !== id) return;
    const state = getTerminalPaneState(id);
    if (state.currentCommand === null && (state.lastCommand?.id ?? null) !== before) onReady();
  };
  platform.onPtyData(onData);
  const unsubscribe = subscribeToTerminalPaneState(onState);
  return () => {
    clearTimeout(quiet);
    platform.offPtyData(onData);
    unsubscribe();
  };
}

const RESTART_CANCELLED: ParseResult<undefined> = { ok: false, message: 'restart was cancelled' };
const INTERRUPT_OUTLIVED: ParseResult<undefined> = { ok: false, message: 'did not return to a prompt after interrupt' };
/** A run a preview retarget interrupted: its id, when, and the Session's user
 *  input count then (`getSessionInputVersion`). */
interface InterruptedRun { id: string; at: number; input: number }
/** The control verbs that can add a Surface to the Wall. The `resolve*` verbs
 *  only answer questions, and every other verb addresses a Surface that
 *  already exists. */
const CREATING_CONTROL_METHODS = new Set<string>([
  SURFACE_CONTROL_METHODS.tool,
  SURFACE_CONTROL_METHODS.split,
  SURFACE_CONTROL_METHODS.ensure,
  SURFACE_CONTROL_METHODS.iframe,
  SURFACE_CONTROL_METHODS.webview,
  SURFACE_CONTROL_METHODS.browser,
]);

const ENSURE_CANCELLED = 'ensure was cancelled';

/** Bring a Surface back to a prompt for an in-place restart or retarget:
 *  Ctrl+C and wait, or for a shell without integration (cmd, which would ask
 *  `Terminate batch job (Y/N)?`), a fresh shell in `respawnIn`. Fails
 *  `RESTART_CANCELLED` or `INTERRUPT_OUTLIVED`. */
async function interruptToPrompt(
  id: string, signal?: AbortSignal, timeoutMs = PROMPT_RETURN_TIMEOUT_MS, respawnIn?: string,
): Promise<ParseResult<undefined>> {
  // Checked before the interrupt is written, not just before each wait.
  if (signal?.aborted) return RESTART_CANCELLED;
  const integrated = isPaneOscDriven(id);
  if (!integrated && respawnIn === undefined) return { ok: false, message: 'has no Dormouse shell integration to restart' };
  // The interrupt is the host's own doing: never a command-exit ring or a
  // push, and never the end of a Tool's designation (docs/specs/dor-tool.md ->
  // Run end) until the host gives up on a successor.
  holdForHostInterrupt(id);
  if (respawnIn !== undefined && !integrated) {
    respawnTerminal(id, { ...getDefaultShellOpts(), cwd: respawnIn });
    return { ok: true, value: undefined };
  }
  getPlatform().writePty(id, '\x03');
  const interrupted = await waitForTerminalState(
    id,
    (state) => state.currentCommand === null,
    timeoutMs,
    signal,
  );
  // Re-check the signal itself, not only the outcome: an already-satisfied wait
  // resolves without polling, so a cancel queued before that continuation would
  // otherwise slip past and type the command.
  if (signal?.aborted || interrupted === 'aborted') return RESTART_CANCELLED;
  if (interrupted === 'timeout') return INTERRUPT_OUTLIVED;
  return { ok: true, value: undefined };
}

/**
 * Restart a surface already running `command` in `cwd`: interrupt it (Ctrl+C),
 * wait for the shell to return to its prompt, type the command again, and wait
 * for it to go live. Drives the live PTY directly, so it works for minimized
 * doors too (their PTY keeps running). Returns a message on failure.
 */
export async function restartSurfaceInPlace(
  id: string, command: string, cwd: string, signal?: AbortSignal,
  options: { acceptCompletedRun?: boolean } = {},
): Promise<ParseResult<undefined>> {
  const input = getSessionInputVersion(id);
  const interrupted = await interruptToPrompt(id, signal);
  if (!interrupted.ok) return interrupted;
  recordToolDirty(id, null);
  recordToolFiles(id, []);
  const restarted = await typeToolCommand(id, command, cwd, signal, { acceptCompletedRun: options.acceptCompletedRun === true, input });
  if (signal?.aborted || restarted === 'aborted') return RESTART_CANCELLED;
  if (restarted === 'timeout') return { ok: false, message: 'command did not restart' };
  return { ok: true, value: undefined };
}

/**
 * The take-over handshake (docs/specs/dor-tool.md -> Take-over): `dor` is the
 * pane's foreground process until the host answers it, so the command can only
 * be typed once its own shell is back at a prompt. A shell that never comes back
 * — or a pane killed while we wait — is left exactly as it was.
 */
async function runToolInCallerPane(
  lath: LathWallEngine,
  id: string,
  tool: {
    command: string;
    cwd: string;
    /** The tool leaf the pane becomes. */
    become: { title: string; params: Record<string, unknown> };
  },
  /** Re-read after the wait, not only before it: the Workspace can close or
   *  transfer and the pane can be killed, minimized, or moved while `dor` exits. */
  stillEligible: () => boolean,
  input: number,
  signal?: AbortSignal,
): Promise<void> {
  // A line left untyped leaves the pane the plain terminal it was. Whatever
  // this Session framed or announced under its previous command is not this
  // run's, and is retired as its line is written: a shell that runs it at
  // once (the playground's) announces before this resumes.
  if (!await launchAtPrompt(id, tool.command, {
    signal, input, timeoutMs: PROMPT_RETURN_TIMEOUT_MS, still: () => !!lath.getMeta(id) && stillEligible(), before: () => retireToolRun(lath, id),
  })) return;
  // A lapse an earlier host restart left speaks for no Tool this pane becomes.
  clearHoldLapse(id);
  const previousRun = getTerminalPaneState(id).lastCommand?.id ?? null;
  const meta = lath.getMeta(id)!;
  // The shell is the user's, not one spawned for this Tool: never stopped to
  // save memory (docs/specs/dor-tool.md -> Reaping). It lasts as long as the
  // shell: run end drops it with the designation, a resume keeps it, and a
  // restore that spawns a fresh PTY drops it.
  lath.store.setMeta(id, becomeToolMeta(meta, tool.become.title, { ...tool.become.params, toolSharesCallerShell: true }));
  await waitForToolRun(id, tool.command, tool.cwd, previousRun, signal);
}

/** Type a Tool's command at its prompt (`launchAtPrompt`; left untyped, it
 *  reads as aborted) and wait until it runs or, unless `acceptCompletedRun` is
 *  false, has newly completed in `cwd`, as a boot failure can between samples.
 *  The caller holds the spawn lock meanwhile, so a queued invocation of the
 *  same key never retypes a pane not yet reporting. */
async function typeToolCommand(
  id: string, command: string, cwd: string, signal?: AbortSignal,
  { acceptCompletedRun = true, input, before }: { acceptCompletedRun?: boolean; input?: number; before?: (line: string) => void } = {},
): Promise<WaitOutcome> {
  const previousRun = getTerminalPaneState(id).lastCommand?.id ?? null;
  if (!await launchAtPrompt(id, command, { signal, input, before })) return 'aborted';
  return waitForToolRun(id, command, cwd, previousRun, signal, acceptCompletedRun);
}

/** The wait once a Tool's command is typed: `previousRun` is the shell's last
 *  finished run before the typing, none for a new shell, whose first command
 *  may finish before the wait starts. */
export function waitForToolRun(
  id: string, command: string, cwd: string, previousRun: string | null = null, signal?: AbortSignal, acceptCompletedRun = true,
): Promise<WaitOutcome> {
  return waitForTerminalState(
    id,
    (state) => surfaceRunsCommand(state, command, cwd)
      || (acceptCompletedRun && completedCommandMatches(state, command, cwd, previousRun)),
    COMMAND_START_TIMEOUT_MS,
    signal,
  );
}

// Shown to the user (via the CLI's stderr) when `dor ensure` can't run because the
// target shell has no OSC 633 integration. `shell` is a display name when known.
function missingIntegrationError(shell?: string): string {
  const name = (shell ?? '').replace(/\\/g, '/').split('/').pop() || 'this shell';
  return `dor ensure requires OSC 633 shell integration, which ${name} does not provide. Run it from a shell with Dormouse integration, such as Git Bash or PowerShell.`;
}

/** Exactly one of `{ new: true }` or `{ workspace }`, as `dor move` sends it. */
function moveDestinationParam(value: unknown): { new: true } | { workspace: string } | null {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1) return null;
  const destination = value as { new?: unknown; workspace?: unknown };
  if (destination.new === true) return { new: true };
  return typeof destination.workspace === 'string' ? { workspace: destination.workspace } : null;
}

function killConfirmationParam(value: unknown): { mode: 'if-read'; text: string } | { mode: 'dangerously' } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const confirmation = value as { mode?: unknown; text?: unknown };
  if (confirmation.mode === 'dangerously') return { mode: 'dangerously' };
  if (confirmation.mode === 'if-read' && typeof confirmation.text === 'string') {
    return { mode: 'if-read', text: confirmation.text };
  }
  return null;
}

/** `surface.set`'s params typed, or null when one has the wrong type. */
function setSurfaceParams(params: DorControlParams): SetSurfaceRequest | null {
  const { view, title, todo, ringing, preview } = params;
  const surfaces = stringArrayParam(params.surfaces);
  if (!surfaces?.length) return null;
  const surfaceView = SURFACE_VIEWS.find((candidate) => candidate === view);
  if ((view !== undefined && !surfaceView) || (title !== undefined && typeof title !== 'string') || (todo !== undefined && typeof todo !== 'boolean')
    || (ringing !== undefined && ringing !== false) || (preview !== undefined && preview !== false)) return null;
  return { surfaces, focus: booleanParam(params.focus), view: surfaceView, title, todo, ringing, preview };
}

function parseDorSplitDirection(value: unknown): DorSplitDirection | null {
  if (value === undefined || value === null) return 'auto';
  if (value === 'left' || value === 'right' || value === 'up' || value === 'down' || value === 'auto') return value;
  return null;
}

/** The quoted command is typed into an interactive shell, whose line editor
 *  reads a control character as a key (DEL erases the opening quote, Ctrl-C
 *  abandons the line) before the shell parses any quoting; callers refuse
 *  such argv before quoting it. */
const COMMAND_CONTROLS_ERROR = 'command arguments cannot contain terminal control characters';

/**
 * Quote raw argv for the configured default shell, which new splits launch.
 * The same string is used for ensure matching and restart; the CLI sends argv
 * unquoted because the shell defaults live in the webview.
 */
function dorCommandString(args: string[] | undefined): string | undefined {
  if (!args || args.join('').trim() === '') return undefined;
  return toolRunCommand(args);
}

/** The command a resolved Tool types into its shell: a string `run` is literal
 *  shell syntax, an argument-list `run` uses the destination Session's shell
 *  or the default shell when launching a new Session
 *  (`docs/specs/dor-tool.md` -> Declaring tools). The host guarantees a list
 *  names an executable, so the empty-argv case cannot arise. */
export function toolRunCommand(run: string | readonly string[], terminalId?: string): string {
  const kind = (terminalId ? getTerminalShellKind(terminalId) : null)
    ?? shellCommandKind(getDefaultShellOpts()?.shell, PLATFORM_STRING);
  return typeof run === 'string' ? run : buildToolShellCommand(kind, run);
}

/** The command a Tool types at a prompt it did not launch — a take-over's
 *  caller, an in-place navigation's source — whose shell may be another of cmd,
 *  Windows PowerShell, and pwsh than the Session launched. A cmd or PowerShell
 *  Session gets the form all three run alike, or null when the argv has none
 *  (`docs/specs/dor-tool.md` -> Declaring tools). */
function promptToolCommand(run: string | readonly string[], terminalId: string): string | null {
  if (typeof run === 'string') return run;
  const kind = getTerminalShellKind(terminalId) ?? shellCommandKind(getDefaultShellOpts()?.shell, PLATFORM_STRING);
  return kind === 'posix' ? buildShellCommandForKind(kind, run) : buildWindowsPortableCommand(windowsViewerArgs(run));
}

/**
 * Show a page in a plain browser Surface as `dor webview` and `dor iframe` do.
 * Unless `fresh`, an open `params.renderMode` one — visible or a Door, never a
 * Tool or an automated browser — that shows its page, else, for a tabbed
 * renderer, the selected one, else the oldest: its tab showing the page is
 * selected, else the page opens as a new tab, and it is revealed unless
 * `minimized`, its header flashed. Else a new Surface opens at `place()`. An
 * absent `focus` (a link click) focuses what it reveals, not what it opens.
 */
export type OpenBrowserPage = (
  params: { surfaceType: 'browser'; renderMode: RenderMode; url: string; launchFallback?: LaunchFallback },
  options: { minimized: boolean; focus?: boolean; fresh: boolean; place: () => ParseResult<DorSurface>; preserveSource?: boolean },
) => ParseResult<{ status: 'created' | 'replaced' | 'existing'; id: string; minimized: boolean }>;

/**
 * The `dor` control plane: the webview handler for `dormouse:control-request`
 * events (the `surface.*` methods that back the `dor` CLI) plus its private
 * surface-resolution/query helpers. This is CLI policy — surface targeting,
 * param coercion, command quoting, restart/integration timing — not wall layout;
 * the layout primitives it drives (`createSplitSurface`, `createContentSurface`,
 * `closeSurface`, `buildDorSurfaces`) are owned by the
 * Wall and injected here (docs/specs/dor-cli.md).
 */
export function useDorControl({
  lath,
  nav,
  doorsRef,
  buildDorSurfaces,
  buildDorSurfaceList,
  createSplitSurface,
  createContentSurface,
  isClosingSurface,
  isClosingWorkspace,
  closeSurface,
  revealSurface,
  arrangeSurfaces,
  minimizePane,
  renameSurface,
  previewSlot,
  answeringWorkspaceId,
  workspaceScope,
}: {
  lath: LathWallEngine;
  nav: WallNav;
  doorsRef: MutableRefObject<DooredItem[]>;
  /** The visible panes + active surface projection, shared with wallActions. */
  buildDorSurfaces: () => DorSurface[];
  /** Like `buildDorSurfaces` but also includes minimized (doored) Surfaces —
   *  the full `dor list` view. */
  buildDorSurfaceList: () => DorSurface[];
  createSplitSurface: (args: {
    command?: string;
    direction: DorResolvedSplitDirection;
    minimized: boolean;
    reference: DorSurface;
    cwd?: string;
    commanded?: boolean;
    focusNeutral?: boolean;
    leafMeta?: LeafMeta;
    deferTerminal?: boolean;
    visible?: boolean;
  }) => ParseResult<{ id: string; minimized: boolean }>;
  createContentSurface: (args: {
    minimized: boolean;
    params: Record<string, unknown>;
    reference: DorSurface;
    title: string;
    focusNeutral?: boolean;
    preserveSource?: boolean;
  }) => ParseResult<{ id: string; status: 'created' | 'replaced' }>;
  /** A Wall closure in flight. */
  isClosingSurface: (id: string) => boolean;
  /** Whether this Wall's Workspace is being closed. */
  isClosingWorkspace: () => boolean;
  /** The user-visible closure path: aux terminal guard, then teardown. A string means
   *  the closure was refused, and is why; the Surface is still here. */
  closeSurface: (id: string, editors?: readonly string[], stillRefused?: () => string | null) => Promise<string | null>;
  /** Reveal a Surface (reattaching a Door first) and report whether it ended up
   *  visible; `focusNeutral` leaves selection, mode, and keyboard focus put.
   *  `Wall.tsx` -> `revealSurface`. */
  revealSurface: (id: string, options?: { focusNeutral?: boolean }) => boolean;
  /** Commit an arranged tree, minimizing `minimize`; false when the store
   *  rejected it. `Wall.tsx` -> `arrangeSurfaces`. */
  arrangeSurfaces: (tree: LathTree, minimize: readonly string[]) => boolean;
  /** Turn a pane into a Door; `select: false` leaves mode and selection put.
   *  `Wall.tsx` -> `minimizePane`. */
  minimizePane: (id: string, options?: { select?: boolean }) => void;
  /** The inline rename's title change, for a title `userTitleRefusal` passes. */
  renameSurface: (id: string, title: string) => unknown;
  /** This Wall's preview slot pinning (`docs/specs/dor-tool.md` -> Preview slot). */
  previewSlot: PreviewSlotPin;
  /** This Wall's Workspace id, reported by `dor list` so a caller learns which
   *  Workspace answered (docs/specs/dor-cli.md → "Handle Model"). */
  answeringWorkspaceId: string;
  /** This Wall's Workspace id, which namespaces the managed browser `--key`
   *  sessions it answers for; `undefined` on a bare Wall, which mints a scope
   *  of its own (docs/specs/dor-browser.md → Managed identity). */
  workspaceScope: () => WorkspaceId | undefined;
}): {
  /** The live surface (visible pane or minimized door) whose params match, or
   *  null. Shared with the context's port launches in Wall.tsx. */
  findSurfaceByParams: (isMatch: (params: unknown) => boolean) => { id: string; minimized: boolean } | null;
  /** Shared with an iframe page's new-tab request in Wall.tsx. */
  openBrowserPage: OpenBrowserPage;
  /** Bring forward a browser Surface already showing `url`, taking the focus
   *  only with `focus`; false when none does. Shared with a terminal link's
   *  click in Wall.tsx. */
  showOpenPage: (url: string, focus: boolean) => boolean;
  /** Run one `dor` request against this Wall. `dor-control-router.ts` owns the
   *  window listener that chooses which Wall's handler runs. */
  handleDorControl: (detail: DorControlRequest) => void | Promise<void>;
} {
  const resolveVisibleSurface = useCallback((
    target: string | undefined,
    callerSurfaceId: string | undefined,
  ): ParseResult<DorSurface> => resolveSurfaceTarget(buildDorSurfaces(), target, callerSurfaceId), [buildDorSurfaces]);

  const resolveListedSurface = useCallback((
    target: string | undefined,
    callerSurfaceId: string | undefined,
  ): ParseResult<DorSurface> => resolveSurfaceTarget(buildDorSurfaceList(), target, callerSurfaceId), [buildDorSurfaceList]);

  // The shared prelude of every handler that acts on an existing surface
  // (send / read / await / kill / resolve*): a target surface is required and
  // must resolve against the listed surfaces — minimized ones included.
  // Responds with the failure and returns null so the caller just bails.
  const requireListedSurface = useCallback((
    surfaceParam: unknown,
    detail: DorControlRequest,
  ): DorSurface | null => {
    const surface = stringParam(surfaceParam);
    if (!surface) {
      detail.respond({ ok: false, error: 'surface is required' });
      return null;
    }
    const target = resolveListedSurface(surface, detail.surfaceId);
    if (!target.ok) {
      detail.respond({ ok: false, error: target.message });
      return null;
    }
    return target.value;
  }, [resolveListedSurface]);

  // requireListedSurface plus the capability gate shared by the handlers that
  // read/write/scan a shell (send / read / await / resolveOpen): these are
  // terminal-gated operations (docs/specs/glossary.md → Panes and Surfaces).
  // Responds and returns null on a target with no terminal so the caller just
  // bails.
  const requireTerminalSurface = useCallback((
    surfaceParam: unknown,
    detail: DorControlRequest,
  ): DorSurface | null => {
    const target = requireListedSurface(surfaceParam, detail);
    if (!target) return null;
    if (!hasTerminal(target.kind)) {
      detail.respond({ ok: false, error: `surface '${target.id}' has no terminal (kind: ${target.kind})` });
      return null;
    }
    return target;
  }, [requireListedSurface]);

  // The browser half of the same gate, for `dor agent-browser --surface` (browser-gated;
  // docs/specs/glossary.md → Panes and Surfaces). Minimized targets pass: a
  // parked ab surface keeps its daemon session alive.
  const requireBrowserSurface = useCallback((
    surfaceParam: unknown,
    detail: DorControlRequest,
  ): DorSurface | null => {
    const target = requireListedSurface(surfaceParam, detail);
    if (!target) return null;
    if (!hasBrowser(target.kind)) {
      detail.respond({ ok: false, error: `surface '${target.id}' has no browser (kind: ${target.kind})` });
      return null;
    }
    return target;
  }, [requireListedSurface]);

  // Past the browser gate, web verbs stay renderMode-gated: an `iframe` or
  // `webview` renderer is a browser with nothing to drive (docs/specs/glossary.md →
  // Panes and Surfaces). Whether `provider` renders `target`, else false once
  // the caller is answered.
  const requireProvider = useCallback((
    target: DorSurface,
    provider: BrowserAutomationProvider,
    detail: DorControlRequest,
  ): boolean => {
    const rendering = parseRenderMode(target.renderMode).provider;
    if (rendering === provider) return true;
    // Name the command that does work on it, so the caller's next try lands.
    const remedy = rendering
      ? `drive it with ${BROWSER_PROVIDER_GUI[rendering].cli} --surface ${target.id}`
      : `${target.renderMode === 'webview' ? 'a webview' : 'an iframe'} cannot be driven; open its page with dor agent-browser open ${browserUrlFromParams(lath.getMeta(target.id)?.params) ?? '<url>'}`;
    detail.respond({
      ok: false,
      error: `surface '${target.id}' is not ${provider} rendered (render_mode: ${target.renderMode}) — ${remedy}`,
    });
    return false;
  }, [lath]);

  // The session `target` is bound to, past the provider gate, or null once
  // the caller is answered.
  const requireAutomationSession = useCallback((
    target: DorSurface,
    provider: BrowserAutomationProvider,
    detail: DorControlRequest,
  ): string | null => {
    if (!requireProvider(target, provider, detail)) return null;
    // The session is the one row field the projection deliberately withholds
    // (it is an identifier, not a capability), so read it from the params —
    // live metadata for panes and parked doors alike.
    const session = agentBrowserSessionFromParams(lath.getMeta(target.id)?.params);
    if (!session) {
      // A pane whose launch has not yet named its session
      // (docs/specs/dor-browser.md → "Browser Connection").
      detail.respond({ ok: false, error: `surface '${target.id}' has no ${provider} session yet` });
      return null;
    }
    return session;
  }, [lath, requireProvider]);

  /** A Surface a command may still target: not mid-fade, and not mid-closure
   *  (`closeSurface` awaits the aux terminal guard before it tears down; a match made
   *  meanwhile would be acted on moments before it vanishes). */
  const isTargetable = useCallback((id: string) => !lath.isDying(id) && !isClosingSurface(id), [lath, isClosingSurface]);

  /** The Surface `ensure` last created for each cwd and command. Its shell
   *  reports nothing a concurrent `ensure` could match until the command is
   *  typed, which waits for the first prompt and the next poll. */
  const ensureLaunches = useRef(new Map<string, string>());

  const findSurfaceIdRunningCommand = useCallback((command: string, cwdPath: string): string | null => {
    const ids = [
      ...lath.listPanes().map((panel) => panel.id),
      ...doorsRef.current.map((door) => door.id),
    ];
    const running = ids.find((id) => isTargetable(id) && surfaceRunsCommand(getTerminalPaneState(id), command, cwdPath));
    if (running) return running;
    // Still on its way: no command of any kind has finished in that pane yet.
    const key = `${cwdPath}\0${command}`;
    const launched = ensureLaunches.current.get(key);
    if (launched && ids.includes(launched) && isTargetable(launched) && getTerminalPaneState(launched).lastCommand === null) return launched;
    ensureLaunches.current.delete(key);
    return null;
  }, [lath, isTargetable]);

  /**
   * The surface (visible pane or minimized door — panes win) whose params match,
   * derived from panel/door params rather than kept as separate state so it
   * survives webview reloads. Null when nothing matches.
   */
  const findSurfaceByParams = useCallback((isMatch: (params: unknown) => boolean): { id: string; minimized: boolean } | null => {
    const panel = lath.listPanes().find((candidate) => isTargetable(candidate.id) && isMatch(candidate.params));
    if (panel) return { id: panel.id, minimized: false };
    const door = doorsRef.current.find((candidate) => isTargetable(candidate.id) && isMatch(lath.getMeta(candidate.id)?.params));
    if (door) return { id: door.id, minimized: true };
    return null;
  }, [lath, isTargetable]);

  /** Every marked preview slot of this Workspace, of any key, panes first as
   *  `findSurfaceByParams` looks. */
  const listPreviewSlots = useCallback((): { id: string; params: unknown }[] =>
    [...lath.listPanes().map(pane => pane.id), ...doorsRef.current.map(door => door.id)]
      .filter(id => isTargetable(id) && isPreviewSlotParams(lath.getMeta(id)?.params))
      .map(id => ({ id, params: lath.getMeta(id)?.params })), [lath, isTargetable]);

  /** The automated browser Surface of `provider` that `key` names, else the
   *  one bound to `nativeIdentity` — which a raw `--session` shares across one
   *  Playwright project's subdirectories. A Surface saved before native
   *  identities is found by its agent-browser session, the identity it had. */
  const findBrowserSurface = useCallback((provider: BrowserAutomationProvider, match: { key?: string; nativeIdentity?: string }) => findSurfaceByParams((params) => {
    const p = params as { renderMode?: unknown; key?: unknown; nativeIdentity?: unknown } | undefined;
    if (parseRenderMode(p?.renderMode).provider !== provider) return false;
    if (match.key !== undefined) return p?.key === match.key;
    const identity = typeof p?.nativeIdentity === 'string' ? p.nativeIdentity : provider === 'agent-browser' ? agentBrowserSessionFromParams(params) : null;
    return identity !== null && identity === match.nativeIdentity;
  }), [findSurfaceByParams]);

  /** Every live browser Surface, panes and Doors, in id order. */
  const browserSurfaceIds = useCallback(() => [...lath.listPanes().map((pane) => pane.id), ...doorsRef.current.map((door) => door.id)]
    .filter((id) => isTargetable(id) && surfaceKindFromParams(lath.getMeta(id)?.params) === 'browser')
    .sort(compareSurfaceIds), [doorsRef, isTargetable, lath]);
  const showsPage = useCallback((id: string, url: string) => {
    const params = lath.getMeta(id)?.params;
    return (browserTabsFromParams(params)?.urls ?? [browserUrlFromParams(params) ?? '']).some((page) => samePage(page, url));
  }, [lath]);
  /** Shows `url` in browser Surface `id`, a webview on its tab, flashing it; whether it is on screen. */
  const showPageIn = useCallback((id: string, url: string, { minimized = false, focus }: { minimized?: boolean; focus?: boolean } = {}) => {
    const params = lath.getMeta(id)?.params;
    if (resolveRenderMode(params) === 'webview') lath.store.updateParams(id, showInWebviewTab(id, params, url));
    const shown = minimized ? nav.hasPane(id) : revealSurface(id, { focusNeutral: focus === false });
    if (shown) flashSurface(id);
    return shown;
  }, [lath, nav, revealSurface]);

  const showOpenPage = useCallback((url: string, focus: boolean): boolean => {
    // Only a webview switches tabs here, so any other shows `url` only when it is the page on screen.
    const id = browserSurfaceIds().find((candidate) => {
      const params = lath.getMeta(candidate)?.params;
      return resolveRenderMode(params) === 'webview' ? showsPage(candidate, url) : samePage(browserUrlFromParams(params) ?? '', url);
    });
    if (id === undefined) return false;
    showPageIn(id, url, { focus });
    return true;
  }, [browserSurfaceIds, lath, showPageIn, showsPage]);

  const openBrowserPage = useCallback<OpenBrowserPage>((params, { minimized, focus, fresh, place, preserveSource }) => {
    const { renderMode, url } = params;
    const open = fresh ? [] : browserSurfaceIds().filter((id) => resolveRenderMode(lath.getMeta(id)?.params) === renderMode);
    const reused = open.find((id) => showsPage(id, url)) ?? (renderModeHasTabs(renderMode)
      ? open.find((id) => id === buildDorSurfaces().find((s) => s.focused)?.id) ?? open[0] : undefined);
    if (reused) {
      const shown = showPageIn(reused, url, { minimized, focus });
      return { ok: true, value: { status: 'existing', id: reused, minimized: !shown } };
    }
    const target = place();
    if (!target.ok) return target;
    const created = createContentSurface({ minimized, params, reference: target.value, preserveSource, title: hostPathDisplay(url, true), focusNeutral: !focus });
    return created.ok ? { ok: true, value: { ...created.value, minimized } } : created;
  }, [browserSurfaceIds, buildDorSurfaces, createContentSurface, lath, showPageIn, showsPage]);

  // A bare Wall has no Workspace id, but its managed keys must not share names
  // with another bare Wall's (every VS Code webview is one): it mints a scope
  // for its own life. A Surface it restores keeps the session it was bound to.
  const bareWallScope = useRef<string | null>(null);
  const browserKeyScope = useCallback((): string => {
    const scope = workspaceScope();
    if (scope) return scope;
    return bareWallScope.current ??= `w${crypto.randomUUID().slice(0, 8)}`;
  }, [workspaceScope]);

  const browserReservations = useRef(new BrowserBindingReservations());

  // The newest preview's ticket per slot key, the unkeyed slot's under ''. A
  // newer preview for that key aborts it, and so does the request's own
  // cancellation; a Wall answers for one Workspace, so this is per Workspace
  // (docs/specs/dor-tool.md -> Preview slot).
  const previewTickets = useRef(new Map<string, AbortController>());
  const supersedePreviews = useCallback((signal: AbortSignal | undefined, slotKey: string | undefined): AbortSignal => {
    previewTickets.current.get(slotKey ?? '')?.abort();
    const ticket = new AbortController();
    if (signal?.aborted) ticket.abort();
    else signal?.addEventListener('abort', () => ticket.abort(), { once: true });
    previewTickets.current.set(slotKey ?? '', ticket);
    return ticket.signal;
  }, []);
  /** Begin, or take over, the switch on this Workspace's slot for `slotKey`
   *  as a preview arrives — unless the slot is a Door, or is the caller of an
   *  unkeyed preview, which never retargets it. */
  const beginPreviewSwitch = useCallback((callerId: string | undefined, slotKey: string | undefined): { id: string; token: number } | null => {
    const slot = findSurfaceByParams(params => isPreviewSlotFor(params, slotKey));
    if (!slot || slot.minimized || (slot.id === callerId && slotKey === undefined)) return null;
    const token = beginSlotSwitch(slot.id, () => lath.getMeta(slot.id)?.params);
    return token === null ? null : { id: slot.id, token };
  }, [findSurfaceByParams, lath]);
  // Slot id -> the run a retarget interrupted and never replaced, because a
  // newer preview superseded it or it was cancelled, with the slot's key (''
  // unkeyed): that run is on its way out, though its shell may report it
  // running a while longer. The request that finishes with no preview left to
  // come for that key types its command again.
  const interruptedSlotRuns = useRef(new Map<string, InterruptedRun & { slotKey: string }>());
  // Previews dispatched and not yet finished, per slot key ('' unkeyed),
  // counted before their queue: one held on another key's dialog never holds
  // this key's recovery.
  const pendingPreviews = useRef(new Map<string, number>());
  const countPendingPreview = useCallback((slotKey: string, by: 1 | -1) => {
    const count = (pendingPreviews.current.get(slotKey) ?? 0) + by;
    if (count > 0) pendingPreviews.current.set(slotKey, count);
    else pendingPreviews.current.delete(slotKey);
  }, []);
  // Surface id -> stops watching an interrupted run for a late prompt.
  const lateRestores = useRef(new Map<string, () => void>());
  useEffect(() => () => {
    for (const stop of [...lateRestores.current.values()]) stop();
  }, []);

  /** Type a Surface's own command again, under the launch lock, at the prompt
   *  `run`'s interrupt brought — unless the user has typed into it since, a
   *  newer command or retarget has it, or it or its Workspace is going away. */
  const retypeInterruptedRun = useCallback(async (id: string, run: InterruptedRun | undefined, command: string): Promise<void> => {
    const meta = lath.getMeta(id);
    const state = getTerminalPaneState(id);
    const scope = workspaceScope();
    if (!meta || !isTargetable(id) || isClosingWorkspace() || (scope && isWorkspaceTransferPending(scope))
      || state.currentCommand !== null || toolCommandFromParams(meta.params) !== command
      || (run && (getSessionInputVersion(id) !== run.input || state.lastCommand?.id !== run.id))) return;
    retireToolRun(lath, id);
    await typeToolCommand(id, command, state.cwd?.path ?? stringParam(meta.params?.cwd) ?? '', undefined, { input: run?.input });
  }, [lath, isTargetable, isClosingWorkspace, workspaceScope]);

  /**
   * Retype a run still running when the grace ran out, once its shell reports
   * its prompt: watched off the launch queue, so the queue stays bounded by the
   * grace, until `PROMPT_RETURN_TIMEOUT_MS` after the interrupt, then given up
   * (docs/specs/dor-tool.md -> Preview slot). A retarget of the Surface stops it.
   */
  const restoreOnLatePrompt = useCallback((id: string, run: InterruptedRun): void => {
    lateRestores.current.get(id)?.();
    const command = toolCommandFromParams(lath.getMeta(id)?.params);
    if (!command) return;
    const stop = () => {
      clearTimeout(timer);
      unsubscribe();
      if (lateRestores.current.get(id) === stop) lateRestores.current.delete(id);
    };
    const onState = (changed?: string) => {
      if ((changed !== undefined && changed !== id) || getTerminalPaneState(id).currentCommand !== null) return;
      stop();
      void queueToolSpawn(() => retypeInterruptedRun(id, run, command));
    };
    const timer = setTimeout(stop, run.at + PROMPT_RETURN_TIMEOUT_MS - Date.now());
    const unsubscribe = subscribeToTerminalPaneState(onState);
    lateRestores.current.set(id, stop);
  }, [lath, retypeInterruptedRun]);

  /** Type the command of a run a retarget interrupted and nothing replaced
   *  again, once its shell is back at a prompt: within the grace, under the
   *  caller's launch lock; later, off it (`restoreOnLatePrompt`). No request's
   *  signal stops it. */
  const restoreInterruptedRun = useCallback(async (id: string, run: InterruptedRun | undefined = interruptedSlotRuns.current.get(id)): Promise<void> => {
    interruptedSlotRuns.current.delete(id);
    const command = toolCommandFromParams(lath.getMeta(id)?.params);
    if (!command) return;
    const atPrompt = await waitForTerminalState(id, state => state.currentCommand === null, PREVIEW_INTERRUPT_GRACE_MS);
    if (atPrompt === 'ready') await retypeInterruptedRun(id, run, command);
    else if (run) restoreOnLatePrompt(id, run);
  }, [lath, retypeInterruptedRun, restoreOnLatePrompt]);

  const ensureBrowserSurface = useCallback<EnsureBrowserSurface>(({
    focus,
    minimized,
    key,
    provider,
    headed,
    nativeIdentity,
    cwd,
    session,
    stream,
    binaryPath,
    initialViewport,
    reference,
    preserveSource,
  }) => {
    const refreshedParams = {
      nativeIdentity,
      // The host reports headedness a native launch changed; the controller
      // follows it (`followParamsHeadedness`).
      ...(headed !== undefined ? { renderMode: headedRenderMode(provider, headed) } : {}),
      ...(binaryPath !== undefined ? { binaryPath } : {}),
    };
    // The stream is no param: the command just learned it, so the Surface's
    // controller views it at once, even when it is unchanged.
    const handOver = (id: string) => {
      if (stream !== undefined) handOverBrowserStream(id, lath.getMeta(id)?.params ?? {}, stream);
    };

    const existing = findBrowserSurface(provider, key !== undefined ? { key } : { nativeIdentity });
    if (existing) {
      // Reuse: hand over the stream port (OS-assigned, churns across session
      // restarts) so the pane reconnects to the live stream, and refresh the
      // resolved binary path.
      lath.store.updateParams(existing.id, refreshedParams);
      handOver(existing.id);
      return {
        ok: true,
        status: 'existing',
        surfaceId: existing.id,
        minimized: focus ? !revealSurface(existing.id) : existing.minimized,
      };
    }

    const title = key ?? session;
    const target = reference();
    if (!target.ok) return { ok: false, message: target.message };
    const result = createContentSurface({
      minimized,
      params: {
        surfaceType: 'browser',
        renderMode: renderModeFor(provider, 'screencast'),
        ...(cwd ? { cwd } : {}),
        session,
        ...(initialViewport ? { browserViewport: initialViewport } : {}),
        ...(key !== undefined ? { key } : {}),
        ...refreshedParams,
      },
      reference: target.value,
      preserveSource,
      title,
      focusNeutral: !focus,
    });
    if (!result.ok) return { ok: false, message: result.message };
    handOver(result.value.id);
    return {
      ok: true,
      status: result.value.status,
      surfaceId: result.value.id,
      minimized,
    };
  }, [createContentSurface, findBrowserSurface, lath, revealSurface]);

  const handleDorControl = useCallback(async (detail: DorControlRequest) => {
    const params = detail.params ?? {};
    // Only `--focus` moves focus; the webview's own requests omit it.
    const focus = booleanParam(params.focus);
    if (focus && booleanParam(params.minimized)) {
      detail.respond({ ok: false, error: '--focus and --minimize are mutually exclusive' });
      return;
    }

    // A Workspace being closed takes no new Surfaces: `closeAll` walks its
    // members, and one created behind the walk would ride the Wall's unmount out
    // as an Orphaned Session (docs/specs/glossary.md → "Invariants" I4).
    if (CREATING_CONTROL_METHODS.has(detail.method) && isClosingWorkspace()) {
      detail.respond({ ok: false, error: 'this workspace is closing' });
      return;
    }

    // New work goes beside the target, else the caller or an aux terminal's source,
    // else focus. A source that is hidden, or disappears while lookup waits,
    // fails rather than falling back to focus, as does a closing target.
    const resolvePlacement = (resolve: typeof resolveListedSurface): ParseResult<DorSurface> => {
      const explicit = stringParam(params.from) ?? stringParam(params.surface);
      const result = resolve(explicit ?? detail.placementSurfaceId, detail.surfaceId);
      if (!result.ok && explicit === undefined && detail.placementSurfaceId) {
        return { ok: false, message: "The aux terminal's source Surface is not available for placement" };
      }
      if (result.ok && !isTargetable(result.value.id)) {
        return { ok: false, message: 'The placement Surface is closing' };
      }
      return result;
    };

    // Browser `--from` places only a Surface the request will create, so it is
    // checked only then, before anything attaches: a reference gone stale,
    // minimized, or in another Workspace must not fail a command whose browser
    // already has a Surface. True once the caller is answered.
    const refuseBrowserPlacement = (): boolean => {
      if (params.from === undefined) return false;
      const reference = resolvePlacement(resolveVisibleSurface);
      if (reference.ok) return false;
      detail.respond({ ok: false, error: reference.message });
      return true;
    };

    // A new pane whose line was never written closes, unless the user typed
    // into it first: then their command owns it, as a plain terminal.
    const dropUnlaunched = async (id: string, reason: string): Promise<string> => {
      const tookInput = () => (getSessionInputVersion(id) === 0 ? null : `surface '${id}' took input before its command was written, and is left to it`);
      const refused = tookInput() ?? await closeSurface(id, [], tookInput);
      if (!refused) return reason;
      const took = tookInput();
      if (!took) return `${reason}; temporary surface kept open: ${refused}`;
      endToolDesignation(lath, id);
      return took;
    };

    // Resolve the split reference surface across listed Surfaces. A minimized
    // reference is valid: the Wall creates the new split as a sibling Door.
    const resolveSplitTarget = (): DorSurface | null => {
      const target = resolvePlacement(resolveListedSurface);
      if (target.ok) return target.value;
      detail.respond({ ok: false, error: target.message });
      return null;
    };

    const autoDorDirection = (surface: DorSurface): DorResolvedSplitDirection =>
      nav.hasPane(surface.id) ? dorDirectionForEdge(lath.store.autoEdgeFor(surface.id)) : 'right';

    if (detail.method === SURFACE_CONTROL_METHODS.list) {
      // Only a listing reports sizes, so commands resolving targets never pay for them.
      const matched = buildDorSurfaceList().map((surface) => (
        surface.view === 'minimized' ? surface : { ...surface, ...surfaceSize(lath.store, surface.id, hasTerminal(surface.kind)) }
      ));
      const surfaces = booleanParam(params.includePorts)
        ? await attachSurfacePorts(matched)
        : matched;
      detail.respond({
        ok: true,
        result: {
          surfaces,
          workspaceId: answeringWorkspaceId,
          windowRef: currentWindowRef(),
          layout: lathLayoutExpression(lath.store.getSnapshot().tree),
        },
      });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.split) {
      const directionParam = parseDorSplitDirection(params.direction);
      if (!directionParam) {
        detail.respond({ ok: false, error: `invalid split direction '${String(params.direction)}'` });
        return;
      }
      const resolved = resolveSplitTarget();
      if (!resolved) return;
      const direction = directionParam === 'auto'
        ? autoDorDirection(resolved)
        : directionParam;
      const argv = stringArrayParam(params.command);
      if (argv?.some(hasShellInputControls)) {
        detail.respond({ ok: false, error: COMMAND_CONTROLS_ERROR });
        return;
      }
      const command = dorCommandString(argv);
      if (params.command !== undefined && !command) {
        detail.respond({ ok: false, error: 'command cannot be empty' });
        return;
      }
      const result = createSplitSurface({
        command,
        direction,
        minimized: booleanParam(params.minimized),
        reference: resolved,
        // The invoking directory, like `dor ensure`; `--from` only places.
        cwd: stringParam(params.cwd),
        focusNeutral: !focus,
        visible: focus,
      });
      if (!result.ok) {
        detail.respond({ ok: false, error: result.message });
        return;
      }
      detail.respond({
        ok: true,
        result: {
          status: 'created',
          commandState: 'unconfirmed',
          surfaceId: result.value.id,
          direction,
          minimized: result.value.minimized,
          ...(command ? { command } : {}),
        },
      });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.tool) {
      const documentLink = params.link !== undefined || params.history !== undefined;
      // What a `dor` caller passed is the caller's own. A page, a Tool's
      // output, or a terminal link chose the others' file, and their directory
      // is the one a shell reports or the file's own.
      const linked = documentLink || detail.oscOpen === true || detail.terminalLink === true;
      const sourceId = detail.surfaceId;
      const sourceMeta = sourceId ? lath.getMeta(sourceId) : undefined;
      const sourceParams = sourceMeta?.params;
      const sourceRun = sourceId ? getTerminalPaneState(sourceId).currentCommand?.id : undefined;
      // A takeover types into its caller only if nothing was typed there since
      // the request arrived, queueing and lookup included.
      const sourceInput = sourceId ? getSessionInputVersion(sourceId) : 0;
      const history = toolHistory(sourceParams);
      const historyIndex = params.history === 'back' ? (history?.index ?? 0) - 1
        : params.history === 'forward' ? (history?.index ?? 0) + 1 : undefined;
      const historical = historyIndex === undefined ? undefined : history?.entries[historyIndex];
      if (documentLink) {
        if (!sourceId || !isToolParams(sourceParams)
          || (params.link !== 'current' && params.link !== 'new')
          || (params.history !== undefined && (params.link !== 'current' || !historical))
          || (params.fragment !== undefined && !validToolFragment(params.fragment))
          || params.preview || params.slot !== undefined || params.fresh || params.minimized) {
          detail.respond({ ok: false, error: 'invalid Tool navigation' });
          return;
        }
        // Set before lookup/queueing: two clicks from one old page must never
        // execute as successive navigations in the replacement page.
        if (toolNavigationPending(sourceParams)) { detail.respond({ ok: false, error: 'Tool navigation is already in progress' }); return; }
        lath.store.updateParams(sourceId, { toolNavigating: detail.requestId, toolNavigationError: undefined });
        const respond = detail.respond;
        detail.respond = result => {
          if (!result.ok && lath.getMeta(sourceId)?.params?.toolNavigating === detail.requestId) {
            lath.store.updateParams(sourceId, { toolNavigationError: result.error });
          }
          respond(result);
        };
      }
      // An OSC 367 `open` reaches here only under the key of the run the host
      // itself launched in that PTY (`ToolRunKeys`, at the PTY owner), and acts
      // only for a Tool Session. The command line the shell reports is output,
      // so it never vouches for the run (docs/specs/dor-tool.md -> OSC 367).
      if (detail.oscOpen) {
        const tool = detail.surfaceId === undefined ? undefined : lath.getMeta(detail.surfaceId)?.params;
        if (!isToolParams(tool)) {
          detail.respond({ ok: false, error: 'OSC 367 open is accepted only from a running Tool' });
          return;
        }
      }
      // The preview slot is one reused pane, never another instance or a Door;
      // it shows a file or a named Tool, whose arguments stand for its target.
      if (booleanParam(params.preview) && ((stringParam(params.file) === undefined && nonblankParam(params.name) === undefined)
        || booleanParam(params.fresh) || booleanParam(params.minimized))) {
        detail.respond({ ok: false, error: 'preview takes one file or named Tool, without fresh or minimized' });
        return;
      }
      if (params.slot !== undefined && (!booleanParam(params.preview) || !validToolSlot(params.slot))) {
        detail.respond({ ok: false, error: booleanParam(params.preview) ? 'a preview slot is 1 to 256 bytes with no control character' : 'slot requires preview' });
        return;
      }
      /** The preview's slot key; none for the unkeyed slot. */
      const slotKey = validToolSlot(params.slot) ? params.slot : undefined;
      // Taken before the queue, so a newer preview for its key supersedes this
      // one while it waits there or while it interrupts the slot.
      const previewSignal = booleanParam(params.preview) ? supersedePreviews(detail.signal, slotKey) : null;
      if (previewSignal) countPendingPreview(slotKey ?? '', 1);
      // Acknowledged at once, before lookup: the slot holds what it shows as a
      // ghost. This request's retarget commits the switch; anything else ends
      // it, which is a no-op once it has committed or a newer preview has
      // taken it over.
      const slotSwitch = previewSignal ? beginPreviewSwitch(detail.surfaceId, slotKey) : null;
      const settleSwitch = () => {
        if (slotSwitch) endPreviewTransition(slotSwitch.id, slotSwitch.token);
      };
      // Runs under the launch lock below, whose cleanup follows every return.
      // A dialog is awaited through `released`, so it never holds every other
      // launch in this renderer until the user answers.
      const launch = async (released: ReleasedWait): Promise<void> => {
        // Lookup and the launch lock can outlive the Workspace's close gesture.
        const scope = workspaceScope();
        const workspaceGone = () => scope && isWorkspaceTransferPending(scope) ? 'this workspace is transferring'
          : isClosingWorkspace() ? 'this workspace is closing' : null;
        const unavailable = () => {
          const error = detail.signal?.aborted ? 'tool launch cancelled' : workspaceGone();
          if (error) detail.respond({ ok: false, error });
          return error !== null;
        };
        if (unavailable()) return;
        // A link resolves from its document's directory; a Tool with no
        // document opens from where a plain `open` would.
        const sourceTarget = sourceParams?.toolTarget;
        const cwd = documentLink && typeof sourceTarget === 'string' ? historical?.cwd ?? directoryOf(sourceTarget) : nonblankParam(params.cwd);
        if (!cwd) {
          detail.respond({ ok: false, error: 'cwd is required' });
          return;
        }
        // A project handler is reached by name from its lookup directory, under
        // that project's grant: open dispatch reaches only user Tools, and would
        // run a same-named one instead.
        const projectEntry = historical?.scope === 'project' && historical.handler !== undefined ? historical : undefined;
        let toolName = projectEntry?.handler ?? nonblankParam(params.name);
        const openFile = projectEntry ? undefined : historical?.target ?? stringParam(params.file);
        const toolArgs = projectEntry ? [projectEntry.target] : stringArrayParam(params.args) ?? [];
        const opening = openFile !== undefined;
        // The webview's own requests, which alone omit `focus`, focus what they
        // reveal unless quiet.
        const revealTool = (id: string, quiet = false) => revealSurface(id, { focusNeutral: params.focus === undefined ? quiet : !focus });
        if (opening && (params.name !== undefined || params.command !== undefined || params.args !== undefined)) {
          detail.respond({ ok: false, error: 'open accepts a file and optional tool, not a command' });
          return;
        }
        let command: string;
        let toolRun: string | readonly string[];
        let key: string[] | null = null;
        let toolScope: ToolKeyScope | undefined;
        let warnings: string[] = [];
        let render: ToolRender = 'iframe';
        let viewport: BrowserViewportSetting | undefined;
        // `dor tool -- <command>` has nowhere to declare a strategy, so it
        // autobinds. Safe by construction now that `auto` refuses two ports
        // rather than tie-breaking; a declared tool opts in with one line.
        let port: 'announced' | 'auto' = 'auto';
        let openTarget: string | undefined;
        let origin: ToolOrigin | undefined;
        /** A failed preview's error page, which runs no script of the file's. */
        let errorViewer = false;
        // `key` and `warnings` are read when called, after the lookup fills them.
        const respondTool = (
          status: ToolSurfaceResponse['status'],
          surface: { surfaceId: string; command: string; cwd: string; minimized: boolean },
          previousRunId?: string | null,
        ) => {
          detail.respond({
          ok: true,
          result: {
            status,
            commandState: toolCommandState(status, surface.surfaceId, surface.command, surface.cwd, previousRunId),
            surfaceId: surface.surfaceId,
            command: surface.command,
            cwd: surface.cwd,
            minimized: surface.minimized,
            key,
            ...(warnings.length > 0 ? { warnings } : {}),
          },
          });
        };
        // What both placements read of the pane `dor` ran in, before the prompt
        // wait and again after it (docs/specs/dor-tool.md -> Take-over).
        const readCallerGate = (id: string, toolCwd: string): ToolTakeoverGate => {
          const state = getTerminalPaneState(id);
          return {
            verb: opening ? 'open' : 'tool',
            linked,
            explicitSurface: stringParam(params.surface) !== undefined,
            minimized: booleanParam(params.minimized),
            preview: previewSignal !== null,
            workspaceShown: !scope || isWorkspaceShown(scope),
            visible: nav.hasPane(id) && isTargetable(id),
            kind: surfaceKindFromParams(lath.getMeta(id)?.params),
            launchable: hasLaunchPrompt(id),
            rawCommandLine: state.currentCommand?.rawCommandLine ?? null,
            cwdMatches: cwdPathsEqual(state.cwd?.path, toolCwd),
            auxPresent: !!getAux(id),
          };
        };
        /** The slot of this request's key. */
        const findPreviewSlot = () => findSurfaceByParams(candidate => isPreviewSlotFor(candidate, slotKey));
        const runDirectory = (id: string) =>
          getTerminalPaneState(id).cwd?.path ?? stringParam(lath.getMeta(id)?.params?.cwd) ?? cwd;
        /** Answer with a Tool Surface as it stands: by default the command its
         *  params carry and its `runDirectory`. */
        const respondStanding = (
          status: ToolSurfaceResponse['status'],
          id: string,
          visible: boolean,
          standing: { command: string; cwd: string } = {
            command: toolCommandFromParams(lath.getMeta(id)?.params) ?? '',
            cwd: runDirectory(id),
          },
          previousRunId?: string | null,
        ) => respondTool(status, { surfaceId: id, ...standing, minimized: !visible }, previousRunId);
        /** Answer a preview a newer one replaced with the slot as it stands, or
         *  report false; its own cancellation is not that. */
        const answeredSuperseded = (): boolean => {
          if (previewSignal?.aborted !== true || detail.signal?.aborted) return false;
          const slot = findPreviewSlot();
          if (slot) respondStanding('superseded', slot.id, !slot.minimized);
          else detail.respond({ ok: false, error: PREVIEW_SUPERSEDED_ERROR });
          return true;
        };
        if (answeredSuperseded()) return;

        if (toolName || opening) {
          // The registry, the closed substitution set, and the trust gate all
          // live behind this one host call (`dor/commands/types` ->
          // ToolSurfaceRequest).
          // Called as a method: VSCodeAdapter's reaches its message channel
          // through `this`.
          const platform = getPlatform();
          if (!platform.toolControl) {
            detail.respond({ ok: false, error: 'this host cannot read a dormouse.yml; use `dor tool -- <command>`' });
            return;
          }
          const lookup = await platform.toolControl(opening
            ? {
              op: 'open', target: openFile, cwd, tool: historical?.handler ?? stringParam(params.tool),
              ...(previewSignal ? { preview: true } : {}),
            }
            : { op: 'lookup', name: toolName!, cwd, args: toolArgs, global: booleanParam(params.global) });
          if (unavailable() || answeredSuperseded()) return;
          switch (lookup.status) {
            case 'trust-recorded':
            case 'browser-config':
            case 'list':
            case 'open-handlers':
            case 'note':
              // Only the ops that ask for these produce them; a lookup never does.
              detail.respond({ ok: false, error: 'unexpected tool host response' });
              return;
            case 'ok':
              // A traversal reopens the recorded document with its recorded
              // handler or fails, before anything is interrupted or placed: never
              // a user Tool a project file no longer declaring it falls through
              // to, one that no longer takes a file, or another document.
              if (historical) {
                const mismatch = projectEntry && lookup.scope !== undefined ? `no project Tool '${toolName}' from ${cwd}`
                  : lookup.target === undefined ? `'${lookup.name}' no longer takes a file`
                  : lookup.target !== historical.target ? `${historical.target} now resolves to ${lookup.target}` : null;
                if (mismatch) {
                  detail.respond({ ok: false, error: mismatch });
                  return;
                }
              }
              toolRun = lookup.run;
              command = toolRunCommand(lookup.run);
              toolScope = lookup.scope;
              toolName = lookup.name;
              // Namespaced under the host-resolved tool name, so two tools in
              // one repo with scope-only keys stay distinct.
              key = namespacedToolKey(lookup.name, lookup.key);
              render = lookup.render;
              viewport = lookup.viewport;
              port = lookup.port;
              warnings = lookup.warnings;
              openTarget = lookup.target;
              origin = toolOriginOf(lookup);
              break;
            case 'no-file':
              detail.respond({ ok: false, error: `no dormouse.yml found in '${cwd}' or any parent directory` });
              return;
            case 'unknown-tool':
              detail.respond({
                ok: false,
                error: lookup.names.length > 0
                  ? `no tool '${toolName}' in ${lookup.path} (has: ${lookup.names.join(', ')})`
                  : `no tool '${toolName}' in ${lookup.path}`,
              });
              return;
            case 'untrusted': {
              // Only a project history entry gets here from a navigation, which
              // fails rather than turn its Surface into an approval.
              if (documentLink) {
                detail.respond({ ok: false, error: `the Tools in ${lookup.path} are not approved` });
                return;
              }
              const pendingCommand = toolRunCommand(lookup.run);
              // The config lint runs before the trust gate, and the `pending`
              // answer below is the only one the first run of a tool ever sees
              // — the approval that follows has no `dor` left to answer to.
              warnings = lookup.warnings;
              // The pane appears now and asks; the command spawns only on
              // approval (docs/specs/dor-tool.md -> Trust). Nothing from the
              // repo has executed to reach this point — the file was read and
              // parsed, which is inert, and is what lets the prompt name the
              // command it is asking about.
              //
              // A second launch of the same tool reuses the pending pane
              // rather than stacking prompts: dedupe cannot key on
              // `prespawn_dedupe` yet (the untrusted lookup withholds it), so
              // it keys on what the prompt is about.
              const matchesPending = (candidate: unknown) => {
                const waiting = toolPendingFromParams(candidate);
                return waiting?.name === lookup.name && waiting.projectRoot === lookup.projectRoot
                  && cwdPathsEqual(stringParam((candidate as { cwd?: unknown } | null)?.cwd), cwd)
                  && toolKeysEqual(waiting.args ?? [], toolArgs)
                  && Boolean(waiting.fresh) === booleanParam(params.fresh);
              };
              const already = booleanParam(params.fresh) ? null : findSurfaceByParams(matchesPending);
              if (already) {
                const revealed = revealTool(already.id);
                respondTool('pending', {
                  surfaceId: already.id,
                  command: pendingCommand,
                  cwd,
                  minimized: !revealed,
                });
                return;
              }
              const pendingTarget = resolveSplitTarget();
              if (!pendingTarget) return;
              // Deliberately not minimized, whatever was asked: a pane the
              // user cannot see is a pane they cannot approve. The request is
              // carried and applied once they do.
              const pendingMeta: ToolPending = {
                name: lookup.name,
                run: pendingCommand,
                args: toolArgs,
                path: lookup.path,
                projectRoot: lookup.projectRoot,
                minimized: booleanParam(params.minimized),
                fresh: booleanParam(params.fresh),
                upstreamUrl: lookup.upstreamUrl,
              };
              const pending = createSplitSurface({
                direction: autoDorDirection(pendingTarget),
                minimized: false,
                // Beside a Door reference too.
                visible: true,
                reference: pendingTarget,
                cwd,
                focusNeutral: !focus,
                // No shell until a human approves: `createSplitSurface` would
                // otherwise stage shell opts and, on some paths, spawn the PTY
                // outright (docs/specs/dor-tool.md -> Trust rule 2).
                deferTerminal: true,
                leafMeta: toolLeafMeta(lookup.name, {
                  surfaceType: 'tool',
                  command: pendingCommand,
                  cwd,
                  toolName: lookup.name,
                  toolPending: pendingMeta,
                }),
              });
              if (!pending.ok) {
                detail.respond({ ok: false, error: pending.message });
                return;
              }
              respondTool('pending', {
                surfaceId: pending.value.id,
                command: pendingCommand,
                cwd,
                minimized: pending.value.minimized,
              });
              return;
            }
            default:
              // Nobody hears a Tool's OSC 367 `open` answer, so its preview
              // shows the failure in the slot instead (docs/specs/dor-tool.md ->
              // OSC 367). A process-supplied path and host text become argv:
              // controls are already absent from the path and stripped here.
              if (detail.oscOpen && previewSignal && openFile !== undefined) {
                toolRun = ['dor', VIEW_ERROR_ARGV, openFile, lookup.message.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ')];
                command = toolRunCommand(toolRun);
                toolScope = 'builtin';
                toolName = 'error';
                key = namespacedToolKey(toolName, [openFile]);
                render = 'iframe';
                port = 'announced';
                openTarget = openFile;
                errorViewer = true;
                break;
              }
              detail.respond({ ok: false, error: lookup.message });
              return;
          }
        } else {
          const argv = stringArrayParam(params.command);
          if (argv?.some(hasShellInputControls)) {
            detail.respond({ ok: false, error: 'tool arguments cannot contain terminal control characters' });
            return;
          }
          command = dorCommandString(argv) ?? '';
          if (!command) {
            detail.respond({ ok: false, error: 'command cannot be empty' });
            return;
          }
          toolRun = argv!;
        }

        // A document link's target is the Tool's to name: a Markdown link can
        // climb with `..` to anywhere on disk under any link text. One whose
        // preview would run that file's own script therefore opens only once
        // the user confirms its full path here, in host UI the page cannot
        // reach. An anchor in the document already shown loads nothing new.
        // Back/Forward asks again: re-asking costs one click, and no rule then
        // depends on how a history entry got there. A terminal link's target is
        // whatever the output printed, an empty host claiming this machine, so
        // it asks too. Asked of the resolved target, so a symlink and a user's
        // inert handler both answer for what would really open. A Tool's own
        // open asks too unless it marked the file the user's own pick, a mark
        // that stands only for a file in the folder that Tool shows, and spares
        // a document link the question as well.
        const leavesDocument = documentLink
          && !(sourceParams!.toolTarget === openTarget && sourceParams!.toolName === toolName && sourceParams!.toolScope === toolScope);
        const trusted = detail.oscTrusted === true && openTarget !== undefined && trustedOpenStands(sourceParams?.toolTarget, openTarget);
        const asks = detail.terminalLink || (!trusted && (leavesDocument || (detail.oscOpen && !documentLink)));
        if (openTarget !== undefined && asks && !errorViewer
          && linkOpenNeedsConfirmation(toolScope, toolName, openTarget)) {
          // Nothing placed yet: every placement below reads the Wall afresh,
          // and `sourceChanged` notices a source that moved on meanwhile.
          const confirmed = await released(confirmLinkOpen(openTarget, detail.terminalLink ? 'terminal' : 'document', previewSignal ?? detail.signal));
          if (unavailable() || answeredSuperseded()) return;
          if (!confirmed) {
            detail.respond({ ok: false, error: NAVIGATION_CANCELLED_ERROR });
            return;
          }
        }

        const launch = linked ? undefined : readToolLaunch({ cwd, args: toolArgs });
        const identity: ToolIdentityParams = {
          command,
          ...(typeof toolRun === 'string' ? {} : { toolArgv: [...toolRun] }),
          toolRender: render,
          ...(viewport ? { browserViewport: viewport } : {}),
          ...(toolScope ? { toolScope } : {}),
          toolPort: port,
          ...(key ? { toolKey: key } : {}),
          ...(toolName ? { toolName } : {}),
          ...(openTarget !== undefined ? { toolTarget: openTarget } : {}),
          ...(origin ? { toolOrigin: origin } : {}),
          ...(launch ? { toolLaunch: launch } : {}),
        };
        // What the run this navigation, or a Tool's own `open`, starts gets in
        // its first page load; the error viewer gets nothing.
        const fragment = (documentLink || detail.oscOpen) && validToolFragment(params.fragment) ? params.fragment : undefined;
        const held: HeldToolState | undefined = !errorViewer && (historical?.state !== undefined || fragment !== undefined)
          ? { state: historical?.state, fragment } : undefined;
        const toolParams = { surfaceType: 'tool', cwd, ...identity, ...(held ? { toolRehydrate: held } : {}) };

        const callerId = detail.surfaceId;
        const callerGate = callerId === undefined ? null : readCallerGate(callerId, cwd);

        const sourceChanged = () => {
          const unchanged = !!sourceId && isTargetable(sourceId)
            && lath.getMeta(sourceId)?.params?.toolNavigating === detail.requestId
            && getTerminalPaneState(sourceId).currentCommand?.id === sourceRun
            && lath.getMeta(sourceId)?.params?.toolTarget === sourceParams?.toolTarget;
          if (!unchanged) detail.respond({ ok: false, error: 'The source Tool changed before navigation.' });
          return !unchanged;
        };
        if (documentLink && sourceChanged()) return;
        /** Hand the switch's ghost to `id`'s terminal and retarget its leaf to
         *  `command`, already quoted for its shell, as `line` runs it. */
        const retargetInPlace = (id: string, command: string, line: string, token: number | null, pin: boolean): void => {
          if (token !== null) {
            commitPreviewTransition(id, token,
              ready => watchTerminalReady(id, line, () => toolFace(lath.getMeta(id)?.params) === 'terminal', ready));
          }
          retargetToolLeaf(lath, id, { title: toolName ?? command, identity: { ...identity, command } }, pin ? previewSlot.pin : undefined);
        };
        /**
         * Navigate the source Surface in place (docs/specs/dor-tool.md ->
         * Document navigation). Answers the request, except for `false` where
         * ordinary reuse below focuses an existing match instead, or places a
         * Tool whose argv has no form this Surface's prompt reads literally.
         */
        const navigateInPlace = async (id: string, source: Record<string, unknown>, target: string): Promise<boolean> => {
          const traversal = historyIndex !== undefined;
          const sameDocument = source.toolTarget === target && source.toolName === toolName && source.toolScope === toolScope;
          // History traversal is local to this Surface and never follows a key into another one.
          const placedElsewhere = () => {
            if (traversal || sameDocument) return false;
            return !!(key && findSurfaceByParams(candidate => matchesToolKey(candidate, toolScope, key)))
              || listPreviewSlots().some(slot => slot.id !== id && (slot.params as { toolTarget?: unknown }).toolTarget === target);
          };
          if (placedElsewhere()) return false;
          // A heading in the document shown is the page's own to scroll.
          if (sameDocument && !traversal) {
            respondStanding('existing', id, revealTool(id));
            return true;
          }
          const nextCommand = promptToolCommand(toolRun, id);
          // A takeover's shell is the user's: one without integration is never
          // interrupted or replaced, and the destination opens beside it.
          if (nextCommand === null || (source.toolSharesCallerShell === true && !isPaneOscDriven(id))) return false;
          const current = toolLocation(source, history?.entries[history.index]?.cwd ?? stringParam(source.cwd) ?? cwd)!;
          if (!await released(confirmToolEditorsClose([id]))) {
            detail.respond({ ok: false, error: NAVIGATION_CANCELLED_ERROR });
            return true;
          }
          if (unavailable() || sourceChanged()) return true;
          // A launch while the prompt was open may have placed the destination.
          if (placedElsewhere()) return false;
          const token = beginSlotSwitch(id, () => lath.getMeta(id)?.params);
          const running = getTerminalPaneState(id).currentCommand;
          const input = getSessionInputVersion(id);
          const run = running ? { id: running.id, at: Date.now(), input } : undefined;
          lateRestores.current.get(id)?.();
          // A run that declared `dehydrate` writes its state as it stops, which
          // the entry it leaves keeps; cmd's is replaced, never interrupted.
          const dehydrates = getToolAnnounce(id)?.dehydrate === true && isPaneOscDriven(id);
          if (dehydrates) beginToolStop(id);
          const interrupted = await interruptToPrompt(id, detail.signal, PREVIEW_INTERRUPT_GRACE_MS, runDirectory(id));
          if (dehydrates) {
            // The `dehydrate` and the shell's finish arrive in either order.
            if (interrupted.ok && !hasToolDehydrate(id)) await new Promise(resolve => setTimeout(resolve, STOP_SETTLE_MS));
            const kept = endToolStop(id);
            if (kept !== null) current.state = kept;
          }
          // `unavailable` answers the request itself, so it answers at most once.
          const gone = interrupted.ok && unavailable();
          if (!interrupted.ok || gone || !isTargetable(id)
            || getSessionInputVersion(id) !== input) {
            if (token !== null) endPreviewTransition(id, token);
            if (interrupted === INTERRUPT_OUTLIVED && run) restoreOnLatePrompt(id, run);
            else if (interrupted !== INTERRUPT_OUTLIVED) await restoreInterruptedRun(id, run);
            if (!interrupted.ok) detail.respond({ ok: false, error: `Cannot navigate: ${interrupted.message}` });
            else if (!gone && !unavailable()) detail.respond({ ok: false, error: 'The source Tool changed before navigation.' });
            return true;
          }
          // The destination entry is rewritten from live params when the
          // Surface leaves it; only its `cwd` outlives that.
          const nextHistory = commitToolHistory(history, current, toolLocation(toolParams, cwd)!, historyIndex);
          const previousRunId = getTerminalPaneState(id).lastCommand?.id ?? null;
          const nextCwd = runDirectory(id);
          const started = await typeToolCommand(id, nextCommand, nextCwd, detail.signal, { acceptCompletedRun: true, input, before: (line) => {
            retargetInPlace(id, nextCommand, line, token, isPreviewSlotParams(source));
            lath.store.updateParams(id, { toolHistory: nextHistory, toolRehydrate: held });
          } });
          if (started !== 'ready') {
            if (token !== null) endPreviewTransition(id, token);
            // Restore only into the untouched prompt we own, never into a
            // program or a line the user started after our interrupt.
            if (isTargetable(id) && getTerminalPaneState(id).currentCommand === null
              && getSessionInputVersion(id) === input) {
              holdForHostInterrupt(id);
              lath.store.setMeta(id, { ...sourceMeta!, params: { ...source, toolNavigating: detail.requestId } });
              await retypeInterruptedRun(id, undefined, String(source.command));
            }
            detail.respond({ ok: false, error: 'The destination Tool did not start.' });
            return true;
          }
          // Run end can already have removed the Tool's params. Answer with
          // the command we injected, not its now-plain terminal's metadata.
          respondStanding('retargeted', id, revealTool(id), { command: nextCommand, cwd: nextCwd }, previousRunId);
          return true;
        };
        // One showing no document has nothing to replace: its in-place link
        // (`place: "self"`) opens in another pane, as `new` does.
        if (params.link === 'current' && sourceId && typeof sourceParams?.toolTarget === 'string' && openTarget
          && await navigateInPlace(sourceId, sourceParams, openTarget)) return;

        /** Run the resolved Tool in the preview slot in place
         *  (docs/specs/dor-tool.md -> Preview slot); `adopted` re-runs its own.
         *  Answers the request, or `false` for the caller to place the Tool
         *  elsewhere: the slot went or was kept. No await separates the
         *  caller's mark check from the interrupt. `own`, the caller's own
         *  keyed slot, is answered before the interrupt that ends the `dor`
         *  asking, and nothing after that answer reaches it. */
        const retargetPreviewSlot = async (slotId: string, status: 'retargeted' | 'adopted', own: boolean): Promise<boolean> => {
          const pin = !previewSignal;
          if (own) {
            respondTool(status, { surfaceId: slotId, command: toolRunCommand(toolRun, slotId), cwd: runDirectory(slotId), minimized: false });
            detail.respond = () => {};
          }
          const running = getTerminalPaneState(slotId).currentCommand;
          const input = getSessionInputVersion(slotId);
          const run = running ? { id: running.id, at: Date.now(), input } : undefined;
          // This retarget owns the slot now, whatever an earlier one left.
          lateRestores.current.get(slotId)?.();
          if (run) interruptedSlotRuns.current.set(slotId, { ...run, slotKey: previewSlotKeyFromParams(lath.getMeta(slotId)?.params) ?? '' });
          const interrupted = await interruptToPrompt(slotId, previewSignal ?? detail.signal, PREVIEW_INTERRUPT_GRACE_MS, runDirectory(slotId));
          // The run is on its way out until a successor's line is written; one
          // that survived the interrupt is live.
          if (interrupted === INTERRUPT_OUTLIVED) interruptedSlotRuns.current.delete(slotId);
          const previous = lath.getMeta(slotId)?.params;
          if (previous && !isPreviewSlotParams(previous)) {
            // Kept meanwhile — its header, or unsaved changes: no newer preview
            // owns it, so its own Tool runs again once back at its prompt.
            if (interrupted === INTERRUPT_OUTLIVED) {
              if (run) restoreOnLatePrompt(slotId, run);
            } else {
              await restoreInterruptedRun(slotId, run);
            }
            return answeredSuperseded() || unavailable();
          }
          if (answeredSuperseded()) return true;
          if (interrupted === INTERRUPT_OUTLIVED) {
            // Its command ignores Ctrl+C (`less` without `-K`, an editor), or is
            // slow to exit: the slot is kept as it stands, the launch placed
            // beside it, and its command typed again if a late prompt comes.
            previewSlot.pin(slotId);
            if (run) restoreOnLatePrompt(slotId, run);
            return unavailable();
          }
          if (!interrupted.ok) {
            detail.respond({ ok: false, error: `surface '${slotId}' ${interrupted.message}` });
            return true;
          }
          const gone = workspaceGone();
          if (gone) {
            detail.respond({ ok: false, error: gone });
            return true;
          }
          if (!previous || !isTargetable(slotId)) return false;
          // Quoted for the slot's shell; the caller's directory is not the slot's.
          const slotCommand = toolRunCommand(toolRun, slotId);
          const visible = revealTool(slotId, true);
          const slotCwd = runDirectory(slotId);
          const previousRun = getTerminalPaneState(slotId).lastCommand?.id ?? null;
          // A newer preview superseding this one before the line is typed stops
          // it, and the leaf is retargeted only as the line is written.
          const stillSlot = () => isPreviewSlotParams(lath.getMeta(slotId)?.params);
          if (!await launchAtPrompt(slotId, slotCommand, { signal: previewSignal ?? detail.signal, input, still: stillSlot, before: (line) => {
            interruptedSlotRuns.current.delete(slotId);
            retargetInPlace(slotId, slotCommand, line, slotSwitch?.id === slotId ? slotSwitch.token : null, pin);
            if (held) lath.store.updateParams(slotId, { toolRehydrate: held });
          } })) {
            if (answeredSuperseded()) return true;
            // Kept meanwhile: its own Tool runs again, and this one goes elsewhere.
            if (!stillSlot()) { await restoreInterruptedRun(slotId); return unavailable(); }
            // Given up: the slot's designation ends with the run it replaced.
            releaseRunHold(slotId);
            if (!unavailable()) detail.respond({ ok: false, error: `surface '${slotId}' did not start the Tool` });
            return true;
          }
          respondTool(status, { surfaceId: slotId, command: slotCommand, cwd: slotCwd, minimized: !visible });
          // Only the request's own cancellation ends this wait: a newer preview
          // interrupting a typed command before its shell reports it would race
          // the shell reading the line.
          await waitForToolRun(slotId, slotCommand, slotCwd, previousRun, detail.signal);
          return true;
        };
        /** Whether a Surface's command runs: it is not at its prompt, and not
         *  the run an unfinished retarget interrupted. */
        const commandRuns = (id: string): boolean => {
          const current = getTerminalPaneState(id).currentCommand;
          return current !== null && current.id !== interruptedSlotRuns.current.get(id)?.id;
        };

        const decision = decidePreviewSlot({
          preview: previewSignal !== null,
          slotKey,
          fresh: booleanParam(params.fresh),
          callerId,
          tool: { scope: toolScope, name: toolName, run: toolRun },
          target: openTarget,
          keyedMatch: () => key ? findSurfaceByParams(candidate => matchesToolKey(candidate, toolScope, key)) : null,
          slots: listPreviewSlots().map(slot => ({ ...slot, live: commandRuns(slot.id) })),
        });
        if (decision.kind === 'existing') {
          if (decision.pin) previewSlot.pin(decision.id);
          // A reaped match starts again (docs/specs/dor-tool.md -> Reaping).
          const rehydrated = rehydrateTool(lath, decision.id) !== null;
          respondStanding(rehydrated ? 'adopted' : 'existing', decision.id, revealTool(decision.id, decision.quiet));
          return;
        }
        if (decision.kind === 'retarget') {
          if (await retargetPreviewSlot(decision.id, decision.rerun ? 'adopted' : 'retargeted', decision.own)) return;
        } else if (decision.pin) {
          previewSlot.pin(decision.pin);
        }
        // The slot is not retargeted: the launch goes elsewhere, which can
        // wait on a new shell's integration or answer and keep waiting.
        settleSwitch();

        // Spawn-time dedupe, and only for a tool that was given an identity
        // (docs/specs/dor-tool.md -> Identity and dedupe). A preview's pinned
        // match was decided above.
        if (key && !booleanParam(params.fresh) && !previewSignal) {
          const match = findSurfaceByParams(candidate => matchesToolKey(candidate, toolScope, key));
          if (match) {
            const matchedCommand = toolCommandFromParams(lath.getMeta(match.id)?.params) ?? toolRunCommand(toolRun, match.id);
            const matchState = getTerminalPaneState(match.id);
            // The tool's own cwd, not the caller's: `surfaceRunsCommand`
            // compares against the matched Surface's `cwdAtStart`, so waiting
            // on the caller's would never resolve when `dor tool` is run from
            // a subdirectory — the command restarts and we report failure.
            // Unlike `respondStanding`'s default, it falls back to the
            // request's directory, not the Surface's launch directory.
            const matchedCwd = matchState.cwd?.path ?? cwd;
            const matched = { command: matchedCommand, cwd: matchedCwd };
            // A match that is the calling pane, its command not running: only a
            // host replacement leaves a Tool at its prompt (docs/specs/dor-tool.md
            // -> Run end), and `dor` is what its shell runs now. Nothing can be
            // typed behind it, and Ctrl+C would kill the `dor` awaiting this
            // answer: say so instead of a misleading `existing`.
            if (match.id === callerId && !surfaceRunsCommand(matchState, matchedCommand, matchedCwd)) {
              detail.respond({
                ok: false,
                error: `surface '${match.id}' is this tool's own pane, which Dormouse is restarting; try again once it runs`,
              });
              return;
            }
            // A match idle only while the host replaces its run (an ended one is
            // a plain terminal: docs/specs/dor-tool.md -> Run end) restarts in
            // place rather than splitting. A reaped one has no shell to type
            // into: it rehydrates (docs/specs/dor-tool.md -> Reaping).
            const idle = matchState.currentCommand === null;
            const rehydrated = rehydrateTool(lath, match.id);
            // Held like any launch until the command reports, so a queued
            // request for this key finds it running.
            if (rehydrated) {
              if (await waitForToolRun(match.id, rehydrated.command, rehydrated.cwd, null, detail.signal) !== 'ready') {
                detail.respond({ ok: false, error: `surface '${match.id}' command did not restart` });
                return;
              }
            } else if (idle) {
              const restarted = await restartSurfaceInPlace(match.id, matchedCommand, matchedCwd, detail.signal, { acceptCompletedRun: true });
              if (!restarted.ok) {
                detail.respond({
                  ok: false,
                  error: `surface '${match.id}' ${restarted.message}`,
                });
                return;
              }
            }
            // Reveal, reattaching a Door first: a match that only printed a
            // handle would leave a minimized tool minimized, which is exactly
            // the "appears to do nothing" the invariant is written against.
            // The match's own directory, not the caller's: an `adopted`
            // restart ran there, and an `existing` match is running there.
            respondStanding(idle ? 'adopted' : 'existing', match.id, revealTool(match.id), matched,
              idle || rehydrated ? matchState.lastCommand?.id ?? null : undefined);
            return;
          }
        }

        // Take-over: typed alone at a prompt, the tool runs in the calling pane
        // rather than splitting (docs/specs/dor-tool.md -> Take-over). Must stay
        // below the pending-approval and key-match returns above: both of those
        // placements win over this one. Argv the caller's prompt might not read
        // literally splits instead.
        const takeoverCommand = callerId && callerGate && toolTakesOverCaller(callerGate)
          ? promptToolCommand(toolRun, callerId) : null;
        if (callerId && takeoverCommand !== null) {
          command = takeoverCommand;
          toolParams.command = command;
          // Answered before the tool starts, because answering is what frees
          // the shell to run it.
          respondTool('takeover', { surfaceId: callerId, command, cwd, minimized: false });
          // Awaited inside the spawn lock: the key reaches the leaf's params in
          // there, and a queued invocation of it must find a running tool.
          await runToolInCallerPane(
            lath,
            callerId,
            { command, cwd, become: { title: toolName ?? command, params: toolParams } },
            () => !workspaceGone() && callerStillPlaceable(readCallerGate(callerId, cwd)),
            sourceInput,
            detail.signal,
          );
          return;
        }

        // A tool is a shell-hosted PTY with the command typed into it, as `dor
        // ensure` spawns one — but with no command+cwd matching, and a leaf
        // that renders both capabilities. Typed here, not when the shell
        // mounts, so the request's signal and the Session's input count reach
        // the write, as a retarget's do.
        // A new preview slot splits from the slot of its key pinned last while
        // it is still a visible pane, unless `--from` names a reference.
        const lastPinned = previewSlot.lastPinned(slotKey);
        const pinnedReference = previewSignal && stringParam(params.surface) === undefined && lastPinned
          && nav.hasPane(lastPinned) && isTargetable(lastPinned) ? resolveListedSurface(lastPinned, detail.surfaceId) : null;
        const toolTarget = pinnedReference?.ok ? pinnedReference.value : resolveSplitTarget();
        if (!toolTarget) return;
        const created = createSplitSurface({
          direction: autoDorDirection(toolTarget),
          minimized: booleanParam(params.minimized),
          reference: toolTarget,
          cwd,
          focusNeutral: !focus,
          // A preview slot is meant to be seen, even beside a Door reference.
          visible: previewSignal !== null || focus,
          leafMeta: toolLeafMeta(toolName ?? command, { ...toolParams, toolPreview: previewSignal ? slotKey ?? true : undefined, toolUnstarted: true }),
        });
        if (!created.ok) {
          detail.respond({ ok: false, error: created.message });
          return;
        }
        // A slot skipped as closing may yet survive a refused close.
        if (previewSignal) previewSlot.pinOthers(created.value.id, slotKey);
        // Past its lookup, a newer preview no longer supersedes it, and a pane
        // that never ran its command goes before the next launch can see it.
        if (!await launchAtPrompt(created.value.id, command, {
          signal: detail.signal, seed: true, before: () => lath.store.updateParams(created.value.id, { toolUnstarted: undefined }),
        })) {
          detail.respond({ ok: false, error: await dropUnlaunched(created.value.id, 'the Tool launch was cancelled before its command was written') });
          return;
        }
        respondTool('created', {
          surfaceId: created.value.id,
          command,
          cwd,
          minimized: created.value.minimized,
        });
        await waitForToolRun(created.value.id, command, cwd, null, detail.signal);
      };
      // Serialize every tool request behind the last one. Each `dor`
      // invocation is its own socket connection, so two handlers otherwise
      // interleave across the host lookup, both clear the key check, and both
      // create — two panes with one key, two servers on one port.
      await queueToolSpawn(async released => {
        try {
          await launch(released);
        } finally {
          if (previewSignal) countPendingPreview(slotKey ?? '', -1);
          // A superseded or cancelled retarget left a run interrupted; with no
          // newer preview for its key to own the slot, it runs its own command again.
          for (const [id, run] of [...interruptedSlotRuns.current]) {
            if (!pendingPreviews.current.has(run.slotKey)) await restoreInterruptedRun(id);
          }
        }
      }).finally(() => {
        settleSwitch();
        if (documentLink && sourceId && lath.getMeta(sourceId)?.params?.toolNavigating === detail.requestId) {
          lath.store.updateParams(sourceId, { toolNavigating: undefined });
        }
      });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.ensure) {
      if (detail.signal?.aborted) {
        detail.respond({ ok: false, error: ENSURE_CANCELLED });
        return;
      }
      const argv = stringArrayParam(params.command);
      if (argv?.some(hasShellInputControls)) {
        detail.respond({ ok: false, error: COMMAND_CONTROLS_ERROR });
        return;
      }
      const command = dorCommandString(argv);
      if (!command) {
        detail.respond({ ok: false, error: 'command cannot be empty' });
        return;
      }
      const cwd = nonblankParam(params.cwd);
      if (!cwd) {
        detail.respond({ ok: false, error: 'cwd is required' });
        return;
      }
      const existingId = findSurfaceIdRunningCommand(command, cwd);
      if (existingId) {
        const minimized = focus ? !revealSurface(existingId) : doorsRef.current.some((door) => door.id === existingId);
        // A launch still on its way starts fresh already; only a running command restarts.
        const restart = booleanParam(params.restart) && surfaceRunsCommand(getTerminalPaneState(existingId), command, cwd);
        if (restart) {
          // The directory a shell reports is its output's to claim, so the
          // shell's own, where the host can read it, must agree first. The
          // host compares canonical paths: the process directory is physical,
          // and `cwd` may pass through a link.
          const runsIn = await getPlatform().terminalContext?.({ op: 'runsIn', id: existingId, path: cwd })
            .then((info) => info.runsIn, () => null);
          if (runsIn === false) {
            detail.respond({ ok: false, error: `surface '${existingId}' does not run in ${cwd}` });
            return;
          }
          const restarted = await restartSurfaceInPlace(existingId, command, cwd, detail.signal);
          if (!restarted.ok) {
            detail.respond({ ok: false, error: `surface '${existingId}' ${restarted.message}` });
            return;
          }
        }
        detail.respond({
          ok: true,
          result: {
            status: restart ? 'restarted' : 'existing',
            commandState: restart ? 'running' : observedCommandState(false, existingId, command, cwd),
            surfaceId: existingId,
            command,
            cwd,
            minimized,
          },
        });
        return;
      }
      // ensure needs OSC 633 to track the command. cmd.exe provably has none,
      // so when the configured shell is cmd, fail immediately without even
      // spawning a split. A default naming none is whatever the host's
      // `ComSpec` names, which integration answers for below.
      const ensureShell = getDefaultShellOpts()?.shell;
      if (ensureShell && shellCommandKind(ensureShell, PLATFORM_STRING) === 'cmd') {
        detail.respond({ ok: false, error: missingIntegrationError(ensureShell) });
        return;
      }
      const resolved = resolveSplitTarget();
      if (!resolved) return;
      const direction = autoDorDirection(resolved);
      const result = createSplitSurface({
        direction,
        minimized: booleanParam(params.minimized),
        reference: resolved,
        cwd,
        commanded: true,
        focusNeutral: !focus,
        visible: focus,
      });
      if (!result.ok) {
        detail.respond({ ok: false, error: result.message });
        return;
      }
      ensureLaunches.current.set(`${cwd}\0${command}`, result.value.id);
      // Only a shell whose integration reports the command back makes it
      // matchable and restartable: a launch prompt without it (cmd's) or none
      // at all closes the throwaway split, even when the client has gone away.
      if (!await launchAtPrompt(result.value.id, command, { signal: detail.signal, seed: true, still: () => isPaneOscDriven(result.value.id) })) {
        const reason = detail.signal?.aborted ? ENSURE_CANCELLED : missingIntegrationError(ensureShell);
        if (ensureLaunches.current.get(`${cwd}\0${command}`) === result.value.id) ensureLaunches.current.delete(`${cwd}\0${command}`);
        detail.respond({ ok: false, error: await dropUnlaunched(result.value.id, reason) });
        return;
      }
      detail.respond({
        ok: true,
        result: {
          status: 'created',
          commandState: observedCommandState(true, result.value.id, command, cwd),
          surfaceId: result.value.id,
          command,
          cwd,
          minimized: result.value.minimized,
        },
      });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.send) {
      const parsed = validateInputEvents(params.events);
      if (!parsed.ok) {
        detail.respond({ ok: false, error: parsed.message });
        return;
      }
      const target = requireTerminalSurface(params.surface, detail);
      if (!target) return;
      // The host drops a write to a Session with no PTY: one that exited, a
      // reaped Tool, or a Tool awaiting approval.
      if (registry.get(target.id)?.exited || toolPendingFromParams(lath.getMeta(target.id)?.params)) {
        detail.respond({ ok: false, error: `surface '${target.id}' has no running shell` });
        return;
      }
      // Input someone chose to send: an untouched shell it reaches is no longer
      // one a close may take without asking (docs/specs/layout.md → "Kill confirmation").
      markSessionTouched(target.id);
      const adapter = getPlatform();
      if (!adapter.sendPtyInput) {
        detail.respond({ ok: false, error: 'this platform cannot acknowledge PTY input delivery' });
        return;
      }
      const events = encodeInputEvents(parsed.value, getTerminalInstance(target.id)?.modes?.applicationCursorKeysMode);
      void adapter.sendPtyInput(target.id, events, detail.signal).then(
        () => detail.respond({ ok: true, result: { status: 'sent', surfaceId: target.id, inputCount: events.length } }),
        error => detail.respond({ ok: false, error: String(error?.message ?? error) }),
      );
      return;
    }

    // `dor read` and `dor kill` take an unpromoted aux terminal by its id
    // (`docs/specs/dor-cli.md` → "Aux callers and targets"); it is never listed.
    // Undefined: not an aux terminal target. Null: refused, and answered.
    const auxTarget = (): string | null | undefined => {
      const target = typeof params.surface === 'string' ? parseSurfaceTarget(params.surface) : null;
      if (target?.kind !== 'id' || !registry.get(target.id)?.aux) return undefined;
      // A pending kill's aux terminal is a pending Session (`docs/specs/reopen.md`).
      if (isPendingKillSession(target.id)) {
        detail.respond({ ok: false, error: `surface '${target.id}' is a pending kill` });
        return null;
      }
      const parentId = auxParentOf(target.id);
      if (parentId && lath.getMeta(parentId) !== undefined) return target.id;
      detail.respond({ ok: false, error: `aux terminal '${target.id}' is not shown by a Surface in workspace '${answeringWorkspaceId}'` });
      return null;
    };

    if (detail.method === SURFACE_CONTROL_METHODS.read) {
      const auxId = auxTarget();
      if (auxId === null) return;
      const target = auxId ? { id: auxId } : requireTerminalSurface(params.surface, detail);
      if (!target) return;
      const lines = numberParam(params.lines);
      const scrollback = booleanParam(params.scrollback);
      const text = readSurfaceText(target.id, lines, scrollback);
      detail.respond({
        ok: true,
        result: {
          workspaceId: answeringWorkspaceId,
          surfaceId: target.id,
          text,
        },
      });
      return;
    }

    // `dor await` — park until the Session finishes what it is doing
    // (`docs/specs/alert.md` → Await). Everything that makes this a *wait* —
    // the wake condition, the grace window, the `timeoutMs` ceiling, and the
    // absorption of the completion it consumes — lives in the host's
    // `AlertManager`; this branch only validates, parks, and reports.
    if (detail.method === SURFACE_CONTROL_METHODS.await) {
      const target = requireTerminalSurface(params.surface, detail);
      if (!target) return;
      const until = params.until;
      if (until !== 'rest' && until !== 'exit') {
        detail.respond({ ok: false, error: `invalid await condition '${String(until)}'` });
        return;
      }
      // The host re-checks this and answers a bad ceiling as a settled
      // `cancelled`; rejecting here names what was wrong instead.
      const timeoutMs = numberParam(params.timeoutMs);
      if (timeoutMs === undefined || timeoutMs <= 0 || timeoutMs > MAX_AWAIT_TIMEOUT_MS) {
        detail.respond({ ok: false, error: `timeoutMs must be a positive number no greater than ${MAX_AWAIT_TIMEOUT_MS}` });
        return;
      }

      // A cancel can land while the router retries a mounting Workspace's
      // route, and an abort listener added after the fact never runs.
      if (detail.signal?.aborted) {
        detail.respond({ ok: false, error: `await on '${target.id}' was cancelled` });
        return;
      }
      const handle = getPlatform().alertAwait(target.id, { until, timeoutMs });
      // The client hung up (Ctrl-C) or the control server's deadline passed:
      // release the wait so it stops absorbing completions nobody can receive.
      detail.signal?.addEventListener('abort', () => handle.cancel());

      const outcome = await handle.promise;
      // `cancelled` has no wire outcome of its own — it means the host tore
      // the wait down (manager disposed, webview released). Answering with an
      // error rather than returning silently is what forgets the request:
      // `respond` is the only thing that clears `dor-control-dispatch`'s
      // in-flight entry, and a client that is somehow still listening gets an
      // answer instead of blocking to its own deadline.
      if (outcome.kind === 'cancelled') {
        detail.respond({ ok: false, error: `await on '${target.id}' was cancelled by the host` });
        return;
      }
      detail.respond({
        ok: true,
        result: {
          workspaceId: answeringWorkspaceId,
          surfaceId: target.id,
          outcome: outcome.kind,
          ...(outcome.kind === 'resolved' ? { cause: outcome.cause } : {}),
          // The host measured the wait; re-measuring here would only add the
          // transport hop and disagree with what it absorbed.
          waitedMs: outcome.waitedMs,
        },
      });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.move) {
      const target = requireListedSurface(params.surface, detail);
      if (!target) return;
      const destination = moveDestinationParam(params.destination);
      if (!destination) {
        detail.respond({ ok: false, error: 'Specify exactly one destination Workspace or --new-workspace' }); return;
      }
      try {
        const result = await moveSurface(target.id, {
          destination, focus,
          dangerouslyDestroyIframePageState: booleanParam(params.dangerouslyDestroyIframePageState),
        });
        detail.respond({ ok: true, result });
      } catch (error) { detail.respond({ ok: false, error: messageOf(error) }); }
      return;
    }

    // `dor arrange` (docs/specs/dor-cli.md -> "dor arrange"): a refusal changes nothing.
    if (detail.method === SURFACE_CONTROL_METHODS.arrange) {
      const refuse = (error: string) => detail.respond({ ok: false, error });
      if (isClosingWorkspace()) { refuse('this workspace is closing'); return; }
      const parsed = parseLayout(stringParam(params.layout) ?? '');
      if (!parsed.ok) { refuse(`invalid layout: ${parsed.message}`); return; }
      const listed = buildDorSurfaceList();
      // Each handle becomes its Surface id; a Surface named twice is refused
      // under any spelling.
      const spelled = new Map<string, string>();
      const resolve = (node: LayoutNode): LayoutNode | string => {
        if (node.kind === 'rest') return node;
        if (node.kind === 'split') {
          const children = [];
          for (const child of node.children) {
            const resolved = resolve(child.node);
            if (typeof resolved === 'string') return resolved;
            children.push({ node: resolved, weight: child.weight });
          }
          return { ...node, children };
        }
        const target = parseSurfaceTarget(node.ref);
        if (target.kind === 'id' && isAuxSession(target.id)) return 'Aux terminals are not public Surface targets except to `dor read` and `dor kill`; promote the aux terminal first';
        const resolved = resolveSurfaceTarget(listed, node.ref, detail.surfaceId);
        if (!resolved.ok) return resolved.message;
        const { id } = resolved.value;
        if (!isTargetable(id)) return `${id} is closing`;
        const earlier = spelled.get(id);
        if (earlier !== undefined) return earlier === node.ref ? `${id} is named twice` : `${id} is named twice, as '${earlier}' and '${node.ref}'`;
        spelled.set(id, node.ref);
        return { kind: 'leaf', ref: id };
      };
      const resolved = resolve(parsed.node);
      if (typeof resolved === 'string') { refuse(resolved); return; }
      const dying = lath.store.leafIds().find((id) => !isTargetable(id));
      if (dying) { refuse(`${dying} is closing; arrange again once it is gone`); return; }
      const plan = planArrange(resolved, lath.store.getSnapshot().tree, booleanParam(params.minimizeOthers), listed.find((surface) => surface.focused)?.id);
      if (typeof plan === 'string') { refuse(plan); return; }
      if (!arrangeSurfaces(plan.tree, plan.minimize)) { refuse('the layout could not be applied'); return; }
      detail.respond({ ok: true, result: {
        status: 'arranged', layout: lathLayoutExpression(lath.store.getSnapshot().tree) ?? '', minimized: plan.minimize, restored: plan.restored,
      } satisfies ArrangeSurfacesResponse });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.kill) {
      const confirmation = killConfirmationParam(params.confirmation);
      if (!confirmation) {
        detail.respond({ ok: false, error: 'invalid kill confirmation' });
        return;
      }
      const auxId = auxTarget();
      if (auxId === null) return;
      if (auxId) {
        if (confirmation.mode === 'if-read' && !readSurfaceText(auxId, undefined, false).includes(confirmation.text)) {
          detail.respond({ ok: false, error: `surface '${auxId}' read text did not contain confirmation text` });
          return;
        }
        try { killAux(auxId); } catch (error) { detail.respond({ ok: false, error: messageOf(error) }); return; }
        detail.respond({ ok: true, result: { status: 'killed', surfaceId: auxId } });
        return;
      }
      const target = requireListedSurface(params.surface, detail);
      if (!target) return;
      if (confirmation.mode === 'if-read') {
        if (!hasTerminal(target.kind)) {
          detail.respond({ ok: false, error: `surface '${target.id}' has no terminal to read (kind: ${target.kind}); use --confirm-dangerously` });
          return;
        }
        const text = readSurfaceText(target.id, undefined, false);
        if (!text.includes(confirmation.text)) {
          detail.respond({ ok: false, error: `surface '${target.id}' read text did not contain confirmation text` });
          return;
        }
      }
      // The command receives a refusal directly, without raising a pane prompt.
      const refused = await closeSurface(target.id);
      if (refused) {
        detail.respond({ ok: false, error: refused });
        return;
      }
      detail.respond({
        ok: true,
        result: {
          status: 'killed',
          surfaceId: target.id,
        },
      });
      return;
    }

    // `dor set`: every Surface and property is checked before any is applied.
    // Showing or hiding a Surface never acknowledges its Session: an agent
    // doing so is not the human answering it.
    if (detail.method === SURFACE_CONTROL_METHODS.set) {
      const request = setSurfaceParams(params);
      const refuse = (error: string) => detail.respond({ ok: false, error });
      if (!request) return refuse('invalid set request');
      const shapeRefused = setSurfaceRefusal(request);
      if (shapeRefused) return refuse(shapeRefused);
      if (isClosingWorkspace()) return refuse('this workspace is closing');
      const titleRefused = request.title === undefined ? null : userTitleRefusal(request.title);
      if (titleRefused) return refuse(describeRenameRejection(titleRefused, request.title ?? ''));
      const targets = new Map<string, DorSurface>();
      for (const handle of request.surfaces) {
        const surface = requireListedSurface(handle, detail);
        if (!surface) return;
        const { id, kind, focused } = surface;
        if (!isTargetable(id)) return refuse(`surface '${id}' is closing`);
        if (request.view === 'minimized' && focused) return refuse(`surface '${id}' is the focused Surface and cannot be minimized`);
        if (request.title !== undefined && !hasTerminal(kind)) return refuse(`surface '${id}' has no title to set (kind: ${kind})`);
        targets.set(id, surface);
      }
      for (const { id, view } of targets.values()) {
        if (request.focus) revealSurface(id);
        else if (request.view === 'paned' && view === 'minimized') revealSurface(id, { focusNeutral: true });
        if (request.view === 'zoomed') lath.store.setZoomed(id);
        else if (request.view === 'paned' && view === 'zoomed') lath.store.setZoomed(null);
        else if (request.view === 'minimized' && view !== 'minimized') minimizePane(id, { select: false });
        if (request.title !== undefined) renameSurface(id, request.title);
        setSessionAttention(id, request);
        if (request.preview === false) previewSlot.pin(id);
      }
      const result: SetSurfaceResponse = { status: 'set', surfaceIds: [...targets.keys()] };
      return detail.respond({ ok: true, result });
    }

    // `dor iframe` and `dor webview`: one URL in a browser pane, each refused
    // before any pane opens where its renderer cannot show the page.
    if (detail.method === SURFACE_CONTROL_METHODS.iframe || detail.method === SURFACE_CONTROL_METHODS.webview) {
      const renderMode = detail.method === SURFACE_CONTROL_METHODS.iframe ? 'iframe' : 'webview';
      const raw = stringParam(params.url);
      if (!raw) {
        detail.respond({ ok: false, error: 'url is required' });
        return;
      }
      // The control socket is a wire protocol, not the CLI: `dor iframe`
      // validates its argument, but anything holding the control token
      // reaches this method directly (`browserSurfaceUrl`).
      const url = browserSurfaceUrl(raw);
      if (!url) {
        detail.respond({ ok: false, error: 'url must be an http:// or https:// URL' });
        return;
      }
      // Refused here, where the caller can act on it, not in the pane, naming
      // the command that shows it here.
      const webviews = !!getPlatform().paneWebview;
      const refusal = renderMode === 'iframe' ? iframeRefusal(url) : webviews ? null : 'this host has no webview panes';
      if (refusal) {
        const remedy = renderMode === 'iframe'
          ? (webviews ? 'dor webview' : 'dor agent-browser open')
          : (new URL(url).protocol === 'http:' ? 'dor iframe' : 'dor agent-browser open');
        detail.respond({ ok: false, error: `${refusal} — open it with ${remedy} ${url}` });
        return;
      }
      const minimized = booleanParam(params.minimized);
      const result = openBrowserPage({ surfaceType: 'browser', renderMode, url }, {
        minimized,
        focus: params.focus === undefined ? undefined : focus,
        fresh: booleanParam(params.fresh),
        place: () => resolvePlacement(resolveVisibleSurface),
        preserveSource: !!detail.auxParentId,
      });
      detail.respond(result.ok
        ? { ok: true, result: { status: result.value.status, surfaceId: result.value.id, url, minimized: result.value.minimized } }
        : { ok: false, error: result.message });
      return;
    }

    const requestedProvider = (): BrowserAutomationProvider | null => {
      if (isBrowserProvider(params.provider)) return params.provider;
      detail.respond({ ok: false, error: `unknown browser provider '${String(params.provider)}'` });
      return null;
    };

    if (detail.method === SURFACE_CONTROL_METHODS.resolveBrowser) {
      const provider = requestedProvider();
      if (!provider) return;
      // agent-browser: the mode the bound Surface shows its browser in, which
      // `dor` restates on every command for the session (none: headless).
      const headedFor = (renderMode: unknown) => provider === 'agent-browser' ? { headed: isHeadedMode(renderMode) } : {};
      // `--surface`: that Surface's binding, once it is this provider's and named.
      const key = stringParam(params.key);
      if (key === undefined) {
        const target = requireBrowserSurface(params.surface, detail);
        if (!target || !requireAutomationSession(target, provider, detail)) return;
        const targetParams = lath.getMeta(target.id)?.params as { browserViewport?: unknown; renderMode?: unknown } | undefined;
        const binding = browserBindingFromParams(targetParams)!;
        const stored = targetParams?.browserViewport;
        const initialViewport = isBrowserViewportSetting(stored) ? stored : undefined;
        const launchViewport = initialViewport?.mode === 'fixed' ? initialViewport
          : initialViewport?.mode === 'pane-sync' ? getAgentBrowserSurfaceController(target.id)?.getMeasuredPaneSize() ?? { width: 1440, height: 900 } : undefined;
        detail.respond({ ok: true, result: { binding, fresh: false, ...headedFor(targetParams?.renderMode), ...(provider === 'playwright' && initialViewport ? { initialViewport, launchViewport } : {}) } });
        return;
      }
      // `--key`: the Surface in this Wall bound to that key, else the key's
      // own session in this Workspace, its first commands pinned to one cwd
      // and executable (docs/specs/dor-browser.md → Managed identity).
      const found = findBrowserSurface(provider, { key });
      // A command that may bind and finds no Surface creates one after it runs:
      // refuse its placement before the provider runs, not after.
      if (!found && params.proposed !== undefined && refuseBrowserPlacement()) return;
      const foundParams = found ? lath.getMeta(found.id)?.params as { browserViewport?: unknown; renderMode?: unknown } | undefined : undefined;
      const binding = (found ? browserBindingFromParams(foundParams) : null)
        ?? browserReservations.current.resolve(provider, key, browserKeyScope(), params.proposed,
          // Window-wide: a Surface bound to this key's session may have left
          // for another Workspace, still holding it.
          (session) => listWallHandles().some((wall) => wall.browserSessions(provider).includes(session)));
      if (found || !params.proposed) {
        const stored = foundParams?.browserViewport;
        const initialViewport = isBrowserViewportSetting(stored) ? stored : undefined;
        const launchViewport = initialViewport?.mode === 'fixed' ? initialViewport
          : initialViewport?.mode === 'pane-sync' ? (found ? getAgentBrowserSurfaceController(found.id)?.getMeasuredPaneSize() : undefined) ?? { width: 1440, height: 900 } : undefined;
        detail.respond({ ok: true, result: { binding, fresh: false, ...(found ? headedFor(foundParams?.renderMode) : {}), ...(provider === 'playwright' && initialViewport ? { initialViewport, launchViewport } : {}) } });
      } else {
        const existingNative = await browserHandle(provider, binding)?.measure();
        if (existingNative?.ok && existingNative.viewport) {
          detail.respond({ ok: true, result: { binding, fresh: false } });
          return;
        }
        const configResult = await getPlatform().toolControl?.({ op: 'browser-config', cwd: binding.cwd ?? '' });
        if (configResult?.status === 'error') {
          detail.respond({ ok: false, error: configResult.message });
          return;
        }
        const config = configResult?.status === 'browser-config' ? configResult.config : defaultBrowserViewportConfig();
        let initialViewport: BrowserViewportSetting;
        try { initialViewport = resolveBrowserViewport(config); }
        catch (error) {
          detail.respond({ ok: false, error: messageOf(error) });
          return;
        }
        const launchViewport = initialViewport.mode === 'fixed' ? initialViewport : { width: 1440, height: 900 };
        detail.respond({ ok: true, result: { binding, fresh: true, ...headedFor(undefined), initialViewport, launchViewport } });
      }
      return;
    }

    /** The browser Surface of `provider` a `--key`, `--session` or
     *  `--surface` names; null once the caller is answered. A `--surface`
     *  must have its session named unless `sessionless` (diagnostics, which
     *  serve a launch that never named one too). */
    const browserTarget = (provider: BrowserAutomationProvider, sessionless = false): string | null => {
      let targetId: string | null = null;
      const key = stringParam(params.key);
      const session = stringParam(params.session);
      if (key !== undefined) {
        const found = findBrowserSurface(provider, { key });
        if (found) targetId = found.id;
      } else if (session !== undefined) {
        // Listed Surfaces, minimized ones included, like `--key` and `--surface`.
        const matches = buildDorSurfaceList().filter((surface) => {
          const p = lath.getMeta(surface.id)?.params;
          return parseRenderMode((p as { renderMode?: unknown } | undefined)?.renderMode).provider === provider
            && agentBrowserSessionFromParams(p) === session;
        });
        if (matches.length === 1) targetId = matches[0].id;
        else if (matches.length > 1) {
          detail.respond({ ok: false, error: `session '${session}' is bound to multiple Surfaces; use --surface` });
          return null;
        }
      } else {
        const found = requireBrowserSurface(params.surface, detail);
        if (!found || !(sessionless ? requireProvider(found, provider, detail) : requireAutomationSession(found, provider, detail))) return null;
        targetId = found.id;
      }
      if (!targetId) {
        detail.respond({ ok: false, error: 'No bound browser Surface; use --surface with a screencast' });
        return null;
      }
      return targetId;
    };

    if (detail.method === SURFACE_CONTROL_METHODS.browserDiagnostics) {
      const provider = requestedProvider();
      if (!provider) return;
      const targetId = browserTarget(provider, true);
      if (!targetId) return;
      const surfaceParams = lath.getMeta(targetId)?.params;
      const controller = getAgentBrowserSurfaceController(targetId);
      try {
        const found = controller ? await controller.diagnostics() : null;
        detail.respond({ ok: true, result: {
          surfaceId: targetId,
          provider,
          renderMode: parseRenderMode((surfaceParams as { renderMode?: unknown } | undefined)?.renderMode).mode,
          session: agentBrowserSessionFromParams(surfaceParams) ?? null,
          webview: found?.webview ?? null,
          host: found?.host ?? null,
        } });
      } catch (error) {
        detail.respond({ ok: false, error: messageOf(error) });
      }
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.browserViewport) {
      const provider = requestedProvider();
      if (!provider) return;
      const targetId = browserTarget(provider);
      if (!targetId) return;
      const surfaceParams = lath.getMeta(targetId)?.params;
      const mode = parseRenderMode((surfaceParams as { renderMode?: unknown } | undefined)?.renderMode);
      if (params.setting !== undefined && mode.presentation !== 'screencast') {
        detail.respond({ ok: false, error: 'dor-embed-size requires a screencast Surface' });
        return;
      }
      const binding = browserBindingFromParams(surfaceParams);
      if (!binding) {
        detail.respond({ ok: false, error: 'Browser Surface has no active session' });
        return;
      }
      const requested = params.setting;
      let setting: BrowserViewportSetting | undefined;
      if (requested !== undefined) {
        if (isBrowserViewportSetting(requested)) setting = requested;
        else if (requested && typeof requested === 'object' && typeof (requested as { preset?: unknown }).preset === 'string') {
          const choice = requested as { preset: string; dpr?: unknown };
          try {
            const result = await getPlatform().toolControl?.({ op: 'browser-config', cwd: binding.cwd ?? '' });
            if (result?.status === 'error') throw new Error(result.message);
            const config = result?.status === 'browser-config' ? result.config : defaultBrowserViewportConfig();
            setting = resolveBrowserViewport(config, choice.preset);
            if (choice.dpr !== undefined) {
              if (setting.mode !== 'fixed' || typeof choice.dpr !== 'number') throw new Error('--dpr requires a fixed preset');
              setting = resolveBrowserViewport(config, { width: setting.width, height: setting.height, dpr: choice.dpr });
            }
          } catch (error) {
            detail.respond({ ok: false, error: messageOf(error) });
            return;
          }
        } else {
          detail.respond({ ok: false, error: 'Invalid browser viewport setting' });
          return;
        }
      }
      const browser = browserHandle(provider, binding);
      if (!browser) {
        detail.respond({ ok: false, error: providerUnavailable(provider) });
        return;
      }
      const controller = getAgentBrowserSurfaceController(targetId);
      try {
        if (setting) {
          if (controller) await controller.applyViewportSetting(setting);
          else if (setting.mode === 'fixed') {
            const changed = await browser.viewport(setting.width, setting.height, setting.dpr);
            if (!changed.ok) throw new Error(changed.error ?? 'Could not resize browser viewport');
          } else throw new Error('pane-sync requires a mounted screencast pane');
          lath.store.updateParams(targetId, { browserViewport: setting });
        }
        const measured = await browser.measure();
        if (!measured.ok && setting) throw new Error(measured.error ?? 'Could not measure browser viewport');
        if (setting?.mode === 'fixed' && measured.viewport && (
          measured.viewport.width !== setting.width || measured.viewport.height !== setting.height
          || (setting.dpr !== undefined && measured.viewport.dpr !== setting.dpr)
        )) throw new Error('Browser reported a different viewport after resizing');
        if (!setting && measured.ok && measured.viewport && mode.presentation === 'screencast') {
          const stored = (lath.getMeta(targetId)?.params as { browserViewport?: unknown } | undefined)?.browserViewport;
          if (!isBrowserViewportSetting(stored) || stored.mode !== 'pane-sync') {
            if (controller) controller.adoptMeasuredViewport(measured.viewport);
            else lath.store.updateParams(targetId, { browserViewport: viewportFromMeasurement(provider, isBrowserViewportSetting(stored) ? stored : undefined, measured.viewport) });
          }
        }
        const stored = (lath.getMeta(targetId)?.params as { browserViewport?: unknown } | undefined)?.browserViewport;
        const effective = setting ?? (isBrowserViewportSetting(stored) ? stored : { mode: 'fixed', width: 1440, height: 900 });
        detail.respond({ ok: true, result: {
          surfaceId: targetId, provider, renderMode: mode.mode,
          requested: effective, ...(measured.viewport ? { actual: measured.viewport } : {}), ready: measured.ok && !!measured.viewport,
        } });
      } catch (error) {
        detail.respond({ ok: false, error: messageOf(error) });
      }
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.browser) {
      const provider = requestedProvider();
      if (!provider) return;
      const session = stringParam(params.session);
      if (!session) {
        detail.respond({ ok: false, error: 'session is required' });
        return;
      }
      // One browser, one Surface, across the window: a session another
      // Workspace already shows is answered there, wherever the caller is
      // (docs/specs/dor-browser.md → "Managed identity"). Only a Wall that
      // does not show it hands it on, so two holders cannot pass it back and forth.
      const walls = listWallHandles();
      const self = walls.find((wall) => wall.workspaceId === answeringWorkspaceId);
      if (!self?.browserSessions(provider).includes(session)) {
        const holder = walls.find((wall) => wall !== self && wall.browserSessions(provider).includes(session));
        if (holder) {
          await holder.handleDorControl(detail);
          return;
        }
      }
      // `binaryPath` names a program the host will spawn and is persisted into
      // the pane's params, so it is checked before it is stored rather than
      // only at the spawn (`lib/src/lib/agent-browser-binary.ts`).
      //
      // Dropped rather than fatal, like `allowedBinaryPath` in
      // agent-browser-surface-controller.ts and `runWithBinaryFallback`: the
      // host resolves its own candidate instead, and it can accept a path
      // this realm cannot — `DORMOUSE_AGENT_BROWSER_BIN` matches by exact
      // value, and only the host can read its own environment. Refusing the
      // request here would mean no browser surface at all for an operator who
      // set that variable to a differently-named wrapper.
      const requestedBinaryPath = stringParam(params.binaryPath);
      const binaryPath = isAllowedBinaryFor(provider, requestedBinaryPath)
        ? requestedBinaryPath
        : undefined;
      const cwd = stringParam(params.cwd);
      const key = stringParam(params.key);
      // The command asks only after it succeeded, so the key's session exists
      // even when no viewer can attach below (a non-Chromium Playwright).
      if (key) browserReservations.current.confirm(provider, key);
      const shown = self?.browserSessions(provider).includes(session)
        || findBrowserSurface(provider, key !== undefined ? { key } : { nativeIdentity: session });
      if (!shown && refuseBrowserPlacement()) return;
      const browser = browserHandle(provider, { session, cwd, binaryPath });
      if (!browser) {
        detail.respond({ ok: false, error: providerUnavailable(provider) });
        return;
      }
      // The host reports where the session the command just drove streams,
      // its headedness when it can tell, and its native identity. No page
      // named: a session the command left closed is not relaunched. The port
      // `dor agent-browser` read itself, under its own socket directory and CLI, is
      // streamed from as it is; the host's state files may not describe that
      // daemon at all (docs/specs/dor-browser.md → "agent-browser").
      const callerPort = provider === 'agent-browser' && isTcpPort(params.wsPort) ? params.wsPort : undefined;
      const status: BrowserResult = callerPort === undefined ? await browser.attach() : { ok: true, stream: callerPort };
      if (!status.ok) {
        detail.respond({ ok: false, error: status.error ?? `${BROWSER_PROVIDER_GUI[provider].label} connection failed` });
        return;
      }
      // The Workspace may have begun closing while the host answered.
      if (isClosingWorkspace()) {
        detail.respond({ ok: false, error: 'this workspace is closing' });
        return;
      }
      const result = ensureBrowserSurface({
        focus,
        minimized: booleanParam(params.minimized),
        provider,
        key,
        session,
        cwd,
        binaryPath,
        initialViewport: isBrowserViewportSetting(params.initialViewport) ? params.initialViewport : undefined,
        stream: status.stream,
        headed: status.headed,
        // agent-browser's is its session; every host answer names one.
        nativeIdentity: status.nativeIdentity ?? session,
        reference: () => resolvePlacement(resolveVisibleSurface),
        preserveSource: !!detail.auxParentId,
      });
      if (!result.ok) {
        detail.respond({ ok: false, error: result.message });
        return;
      }
      if (!isBrowserViewportSetting(params.initialViewport)) {
        const observed = await browser.measure();
        const stored = (lath.getMeta(result.surfaceId)?.params as { browserViewport?: unknown } | undefined)?.browserViewport;
        if (observed.ok && observed.viewport && (!isBrowserViewportSetting(stored) || stored.mode !== 'pane-sync')) {
          const controller = getAgentBrowserSurfaceController(result.surfaceId);
          if (controller) controller.adoptMeasuredViewport(observed.viewport);
          else lath.store.updateParams(result.surfaceId, { browserViewport: viewportFromMeasurement(provider, isBrowserViewportSetting(stored) ? stored : undefined, observed.viewport) });
        }
      }
      // Bound: later commands for the key resolve to this Surface.
      if (key) browserReservations.current.delete(provider, key);
      detail.respond({
        ok: true,
        result: {
          status: result.status,
          surfaceId: result.surfaceId,
          session,
          minimized: result.minimized,
        },
      });
      return;
    }

    if (detail.method === SURFACE_CONTROL_METHODS.resolveOpen) {
      // Resolve a terminal Surface handle to the dev-server URL it owns, for
      // `dor agent-browser open <surface>` / `dor iframe <surface>`. Same port scan as
      // `dor list --ports`; minimized doors are valid targets. Ports ride the
      // terminal, so a target without one is rejected by the guard.
      const target = requireTerminalSurface(params.surface, detail);
      if (!target) return;
      let ports: OpenPort[];
      try {
        ports = await getPlatform().getOpenPorts(target.id);
      } catch {
        ports = [];
      }
      const entries = listenerUrlsByPort(ports);
      if (entries.length === 0) {
        detail.respond({ ok: false, error: `surface '${target.id}' is not serving any port` });
        return;
      }
      if (entries.length > 1) {
        detail.respond({
          ok: false,
          error: `surface '${target.id}' is serving multiple ports (${entries.map((entry) => entry.port).join(', ')}); open one explicitly, e.g. ${entries[0].url}`,
        });
        return;
      }
      detail.respond({
        ok: true,
        result: {
          surfaceId: target.id,
          port: entries[0].port,
          url: entries[0].url,
        },
      });
      return;
    }

    detail.respond({ ok: false, error: unsupportedControlMethodMessage(detail.method) });
  }, [arrangeSurfaces, beginPreviewSwitch, browserKeyScope, buildDorSurfaces, buildDorSurfaceList, closeSurface, openBrowserPage, createContentSurface, createSplitSurface, ensureBrowserSurface, findBrowserSurface, findSurfaceIdRunningCommand, findSurfaceByParams, isTargetable, revealSurface, minimizePane, renameSurface, previewSlot, restoreInterruptedRun, restoreOnLatePrompt, supersedePreviews, isClosingWorkspace, requireAutomationSession, requireBrowserSurface, requireProvider, requireListedSurface, requireTerminalSurface, resolveListedSurface, resolveVisibleSurface, lath, nav, answeringWorkspaceId, workspaceScope]);

  return { findSurfaceByParams, openBrowserPage, showOpenPage, handleDorControl };
}
