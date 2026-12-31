import type { PtyInputEvent } from '../../../../dor/src/input-events';
import type { BrowserAutomationProvider, BrowserRequest, BrowserResult } from './browser-automation';
import type { AuxIdentity, TerminalContextRequest, TerminalContextInfo } from '../terminal-context-types';
import type { AlertState, AwaitHandle, AwaitOptions, Engagement, EngagementLapse } from '../alert-manager';
import type { AlertSettings } from '../alert-settings';
import type { AlertSessionInfo, AlertSpeak } from '../../host/alert-protocol';
import type { VSCodeWorkbenchCommand } from '../vscode-keybindings';
import type { ShellEntry } from '../shell-defaults';
// Defined in its own dependency-free file so the Node proxy in lib/src/host can
// share it without pulling this browser-typed module into a Node tsconfig.
import type { IframeNetworkOffer, IframeProxyResult } from './iframe-proxy-types';
import type { ToolControlResult, ToolHostRequest, MintedLaunch, ToolSaveRequest, ToolSaveResult } from './tool-types';
import type { ManagedVoicePort } from './managed-voice-types';
import type { GitInfoResult } from './git-types';
import type { AgentSkillsRequest, AgentSkillStatus } from 'dor-lib-common/agent-skills';

export type { ToolControlResult, ToolHostRequest, ToolSaveRequest, ToolSaveResult } from './tool-types';
export type { GitInfoResult } from './git-types';
export type { AgentSkillsRequest, AgentSkillStatus } from 'dor-lib-common/agent-skills';
import type { PersistedAlertState, PersistedWindow, WorkspaceId } from '../session-types';
import { TERMINAL_CONTEXT_CHILD_TIMEOUT_MS } from 'dor-lib-common/terminal-context';

export interface PtyInfo {
  aux?: AuxIdentity;
  id: string;
  alive: boolean;
  exitCode?: number;
  /** Executable path of the shell this PTY launched. Carried on reconnect so
   *  shell-sensitive input remains Session-specific after the webview reloads. */
  shell?: string;
}

/** The host's answer to one `requestInit`, echoing the token it was asked with
 *  where the host has one to echo (`PlatformAdapter.requestInit`). */
export interface PtyListDetail {
  ptys: PtyInfo[];
  requestId?: string;
}

/** One PTY's buffered output, behind the list that named it. */
export interface PtyReplayDetail {
  id: string;
  data: string;
  requestId?: string;
}

/** A Surface a Workspace transfer carries into another Window's Workspace
 *  (`docs/specs/layout.md` → Moving Surfaces between Workspaces). */
export interface SurfaceArrival {
  surfaceId: string;
  /** The destination Workspace, in the target Window. */
  workspaceId: WorkspaceId;
}

/** A PTY's output position, stamped in the stream by the host for a transfer
 *  (`docs/specs/transport.md` → "Transferring a Workspace"): every `pty:data`
 *  delivered before it is at or before `mark`. */
export interface PtyMarkedDetail {
  id: string;
  mark: number;
  requestId?: string;
}

/**
 * A TCP socket in the LISTEN state opened by a terminal's shell process or any
 * of its descendant subprocesses. `address` is the bind interface — `0.0.0.0`
 * / `::` mean all interfaces, `127.0.0.1` / `::1` mean loopback-only.
 */
export interface OpenPort {
  protocol: 'tcp';
  family: 'IPv4' | 'IPv6';
  address: string;
  port: number;
  pid: number;
  processName?: string;
  /** A WSL listener belongs to the distro's network namespace. */
  wslDistro?: string;
  /** Numeric loopback destination for a wildcard bind, checked against the
   * host's other listeners; null means every candidate is shadowed. */
  connectAddress?: string | null;
}

/** Base scan budget. The macOS and Windows socket scans add a per-id allowance;
 *  transport deadlines cover both serial scans plus a margin per IPC hop.
 *  Rust and sidecar copies are pinned by `mirrored-constants.test.ts`. */
export const OPEN_PORT_TIMEOUT_MS = 3000;

/**
 * What a batched scan (`getOpenPortsMany`) adds to `OPEN_PORT_TIMEOUT_MS` per
 * terminal it covers: the sidecar shares one socket scan across the batch,
 * whose owned-socket results grow with the Window. Mirrored as
 * `OPEN_PORT_TIMEOUT_PER_ID_MS` in `standalone/sidecar/pty-core.js` and `standalone/src-tauri/src/lib.rs`;
 * pinned by `mirrored-constants.test.ts`.
 */
export const OPEN_PORT_TIMEOUT_PER_ID_MS = 100;

/** Margin for each transport hop, mirrored in Rust and pinned by the constants test. */
export const OPEN_PORT_ROUND_TRIP_MARGIN_MS = 1000;

export function openPortRequestTimeoutMs(count: number, hops = 1): number {
  return 2 * OPEN_PORT_TIMEOUT_MS + OPEN_PORT_TIMEOUT_PER_ID_MS * count
    + OPEN_PORT_ROUND_TRIP_MARGIN_MS * hops;
}


export { TERMINAL_CONTEXT_CHILD_TIMEOUT_MS };

/** The webview's deadline for that answer: the child's bound plus one hop. */
export const TERMINAL_CONTEXT_TIMEOUT_MS = TERMINAL_CONTEXT_CHILD_TIMEOUT_MS + OPEN_PORT_ROUND_TRIP_MARGIN_MS;

/**
 * How long the VS Code extension host lets one Surface id reservation wait —
 * queued behind its other webviews' and for the cross-window lock together,
 * counted from its arrival — before answering it with no ids
 * (`vscode-ext/src/surface-ids.ts`). Far above a live holder's few-ms hold.
 */
export const SURFACE_ID_RESERVE_WAIT_MS = 3_000;

/**
 * The most Surface or Workspace ids one reservation hands out; a host clamps a
 * larger ask to it, and the page asks again for the rest. The VS Code extension
 * host and the browser dev harness read this; Rust keeps its twin, `MAX_BLOCK`
 * in `standalone/src-tauri/src/ids.rs`.
 */
export const ID_RESERVE_MAX_BLOCK = 64;

/**
 * The webview's deadline for that answer. The host answers within the wait
 * plus one durable write (the reservation's own, or the one ahead of it still
 * in flight when the wait runs out); this leaves that write 5 s, so only a
 * pathological fsync makes the webview mint `surface:<uuid>` while the host
 * persists a block nobody uses.
 */
export const SURFACE_ID_RESERVE_TIMEOUT_MS = SURFACE_ID_RESERVE_WAIT_MS + 5_000;

export type AlertStateDetail = { id: string } & AlertState;

export type { IframeNetworkOffer, IframeProxyResult };

/**
 * The webview end of a Node-resident Burrow
 * (`lib/src/host/remote/service-protocol.ts`).
 *
 * The Burrow runs in the process that owns the PTYs — the Tauri sidecar, the VS
 * Code extension host — so the webview is its UI plus its surface responder: it
 * forwards console commands, answers what its own panes are called and how big
 * they are, and mirrors the pairing queue. Nothing a webview answers can widen
 * access (docs/specs/remote-security-model.md).
 *
 * `cmd` and `op` are deliberately opaque here. *What* the service can be asked
 * belongs to the Burrow, not to the platform, so the operation map and its
 * real types live in `lib/src/remote/burrow/peer-surfaces.ts`; this layer and the
 * transports under it only carry the bytes.
 */
export interface BurrowLink {
  /** Run a service command and resolve its result, or reject with its error. */
  command(cmd: string, params?: unknown): Promise<unknown>;

  /** Answer `op` on behalf of this webview's own surfaces; no results = not mine. */
  respond(op: string, handler: (params: unknown) => unknown[] | Promise<unknown[]>): void;

  /**
   * Announce that future answers may differ. Carries no subject: every
   * listener re-collects what it depends on, so naming one would be a field
   * every layer copies and nobody reads.
   */
  notify(): void;

  /**
   * Subscribe to one of the service's pushed events by name (`pairing-queue`),
   * receiving the event object the service sent — its `name` included. Returns
   * the unsubscribe.
   */
  on(name: string, listener: (data: unknown) => void): () => void;
}

/**
 * One chunk of PTY output after protocol parsing. `data` is what xterm.js
 * renders; `textData` is the same chunk with string-control payloads removed,
 * for consumers reading it as text. **Omitted when identical to `data`**, which
 * is the common case, so the two never cost twice the bytes over a transport
 * (`docs/specs/transport.md`). The same pair crosses every host seam and the
 * remote wire — `ProcessedPtyChunk` in
 * `lib/src/lib/processed-pty-stream.ts`, `TerminalDataEvent` in
 * `remote-lib-common/src/remote/wire.ts` — under the same omitted/present rule.
 */
export interface PtyDataDetail {
  id: string;
  data: string;
  textData?: string;
}

/**
 * Takes one live chunk for rendering. The handler that hands the chunk to
 * xterm calls this and passes what it returns as the write callback, so the
 * chunk is acknowledged once parsed (`PtyDataDispatch` in `lib/src/lib/pty-flow.ts`).
 */
export type PtyDataClaim = () => () => void;

/** An `onPtyData` listener; `claim` is present for live output from a real dispatch. */
export type PtyDataHandler = (detail: PtyDataDetail, claim?: PtyDataClaim) => void;

/**
 * One host request for an immediate session save. `probeCwd: false` says the
 * answer must not re-read any cwd: after the PTYs are killed every probe answers
 * null and the record keeps its previous value, so the round trips are
 * pure teardown budget (`docs/specs/standalone.md` → "Quit flow"). Absent probes.
 */
export interface SessionFlushRequest {
  requestId: string;
  probeCwd?: boolean;
}

export interface SpawnPtyOptions {
  cols?: number;
  rows?: number;
  cwd?: string;
  shell?: string;
  args?: string[];
  aux?: AuxIdentity;
  alert?: PersistedAlertState;
}

export interface WritePtyOptions {
  /** A human typed, pasted, or dropped this: the host acknowledges it with
   *  input before writing (`docs/specs/alert.md` -> Engagement). */
  userInput?: true;
}

/** A pane webview's page as its host reports it. */
export interface PaneWebviewPage {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
}

/** What a tab chord or command-mode key asks of a browser pane's tabs
 *  (`docs/specs/dor-browser.md` -> "Tabs"): a number is the nth tab, counted
 *  from 1; `back`, `forward`, and `reload` drive the active tab's page. */
export type TabCommand = 'open' | 'close' | 'next' | 'prev' | 'last' | 'back' | 'forward' | 'reload' | number;

/** What a host reports about one Surface's pane webview. `leader`, `tab-key`,
 *  `pointerdown`, and `focus` come from the host's own observation of native
 *  input, never from the page, which can neither forge nor block them. */
export type PaneWebviewEvent =
  | ({ id: string; kind: 'page' } & PaneWebviewPage)
  | { id: string; kind: 'leader' }
  /** A tab chord pressed in the view, which its page never received. */
  | { id: string; kind: 'tab-key'; command: TabCommand }
  | { id: string; kind: 'pointerdown' }
  /** The pointer left the shown view: the app webview hears no move over it. */
  | { id: string; kind: 'pointerleave' }
  | { id: string; kind: 'focus'; focused: boolean }
  | { id: string; kind: 'open-window'; url: string }
  /** The page started a download, which the host refused. */
  | { id: string; kind: 'download-refused' }
  /** The page's process ended, leaving the view blank. */
  | { id: string; kind: 'crashed' }
  /** The page called `window.close()`, which leaves the view blank on Windows. */
  | { id: string; kind: 'closed' }
  /** The page's alert, confirm, or prompt, waiting on `answer`: `origin` is
   *  the asking frame's host, and `text` a prompt's default. */
  | { id: string; kind: 'dialog'; dialog: 'alert' | 'confirm' | 'prompt'; message: string; origin: string; text?: string };

/**
 * The native views a host renders `webview` Surfaces with
 * (`docs/specs/webview-pane.md`), one per tab, keyed by an opaque view id
 * derived from the Surface id. Only `close` and the end of the window
 * destroy one. A window's commands reach only the views it owns, `close`
 * aside; `open` takes a view another window owns.
 */
export interface PaneWebviewHost {
  /** Create `id`'s view hidden at `url`, or adopt the one that exists without
   *  navigating it. */
  open(id: string, url: string): Promise<{ ok: true; page: PaneWebviewPage } | { ok: false; error: string }>;
  /** Show the view at `rect`, CSS pixels from the window content's top-left,
   *  or hide it with `null`. */
  place(id: string, rect: { x: number; y: number; width: number; height: number } | null): void;
  navigate(id: string, url: string): void;
  history(id: string, dir: 'back' | 'forward' | 'reload'): void;
  /** Give the keyboard to `id`'s view. */
  focus(id: string): void;
  /** Return the keyboard to the app webview, if `id`'s view holds it. */
  blur(id: string): void;
  close(id: string): void;
  /** Answer the view's pending dialog: `accept` is OK, and `text` what a prompt returns. */
  answer(id: string, accept: boolean, text?: string): void;
  /** A still of the view's current rendering as an image URL, or null on any failure. */
  snapshot(id: string): Promise<string | null>;
  /** Hear every view's events; returns the unsubscribe. */
  onEvent(listener: (event: PaneWebviewEvent) => void): () => void;
}

export interface PlatformAdapter {
  // Lifecycle
  init(): Promise<void>;

  /**
   * Reach the Burrow service behind this host. Present exactly when a
   * process behind the webview owns the PTYs and can run the Burrow (standalone's
   * sidecar, VS Code's extension host). Adapters that omit it have no Burrow
   * anywhere — the website — so the remote modules stay inert.
   */
  burrow?: BurrowLink;

  // Shell detection
  getAvailableShells(): Promise<ShellEntry[]>;

  terminalContext?(request: TerminalContextRequest): Promise<TerminalContextInfo>;

  // PTY operations
  /**
   * `alert` is a cold-restored pane's persisted TODO: the host starts the id's
   * alert state over at every spawn, then seeds it from this
   * (`docs/specs/alert.md` -> "Persist only").
   */
  spawnPty(id: string, options?: SpawnPtyOptions): void;
  writePty(id: string, data: string, options?: WritePtyOptions): void;
  /** Local automation: resolves after the final PTY write, rejects on interrupted delivery. */
  sendPtyInput?(id: string, events: readonly PtyInputEvent[], signal?: AbortSignal): Promise<void>;
  resizePty(id: string, cols: number, rows: number): void;
  /** A host delivers no `onPtyExit` for a PTY this webview killed: VS Code
   *  releases its ownership first and standalone routes the exit nowhere.
   *  `FakePtyAdapter` reports one at once, which the website playground's
   *  shells rely on to dispose themselves. */
  killPty(id: string): void;

  /**
   * Whether the host owns the color theme, so Dormouse must not offer a theme
   * picker of its own. Absent reads as `false`.
   *
   * `VSCodeAdapter` sets it `true`: VS Code supplies `--vscode-*` directly and
   * its own theme UI is the only correct control there, so the Settings dialog
   * hides its Theme row (docs/specs/theme.md).
   */
  hostOwnsTheme?: boolean;

  /**
   * Whether the host owns shell selection, so Dormouse must not offer a shell
   * picker of its own. Absent reads as `false`.
   *
   * `VSCodeAdapter` sets it `true`: the native `dormouse.selectShell` QuickPick
   * (with its own workspaceState persistence) is the only correct control
   * there, so the Settings dialog hides its Shell row (docs/specs/vscode.md).
   */
  hostOwnsShells?: boolean;

  /**
   * Whether the Theme picker offers installing a theme from OpenVSX, which
   * fetches open-vsx.org outside the network policy. Absent reads as `false`;
   * only the fake adapter (the website playground, Storybook) sets it.
   */
  offersThemeStore?: boolean;

  /**
   * Whether Settings offers Labs (`docs/specs/reopen.md` → "Labs: No-confirm
   * delayed kill"). Absent reads as `false`; set by the Standalone adapters
   * and, on the fake adapter, by the website's desktop playground.
   */
  offersLabs?: boolean;

  /**
   * Whether the host updates Dormouse itself, so Settings → Network offers no
   * update check of its own. Absent reads as `false`.
   *
   * `VSCodeAdapter` sets it `true`: the Marketplace installs the extension's
   * updates, following VS Code's own setting (`docs/specs/remote-network.md`
   * -> "Settings → Network").
   */
  hostOwnsUpdates?: boolean;

  /**
   * Agent resume invocations the host captured when it last tore down, keyed by
   * surface id — consumed once by a cold restore (`session-restore.ts`).
   *
   * Deliberately *not* part of the persisted session: it is host-owned and
   * single-use, and a webview that could save it back would replay a stale
   * invocation on a later restore. Absent on adapters whose host captures
   * nothing (docs/compatible-agents.md -> "Cold restore").
   */
  getRecoveryCommands?(): Record<string, string>;

  /**
   * Resolves once `getRecoveryCommands` can be read. The claim is a host round
   * trip, so an adapter starts it during `init()` and the boot awaits it only on
   * the branch that cold-restores (`standalone/src/window-restore.ts`). Absent means
   * `getRecoveryCommands` is already answerable.
   */
  recoveryReady?: Promise<void>;

  /**
   * Quit and relaunch; resolves whether the quit relaunches, and `requester`
   * never counts as running work in its confirmation
   * (`docs/specs/standalone.md` → "Restart"). Absent where a host cannot.
   */
  requestAppRestart?(requester?: string): Promise<boolean>;


  // PTY queries
  getCwd(id: string): Promise<string | null>;
  /**
   * One answer per id, for the whole set a save is about to persist. Present
   * where a host can resolve many at once: standalone's sidecar runs one
   * `lsof` for N pids rather than N spawns (`docs/specs/transport.md` ->
   * "Persisted session types"). Absent falls back to `getCwd` per id.
   */
  getCwds?(ids: string[]): Promise<Record<string, string | null>>;
  /** TCP listening ports opened by this terminal's process tree (shell + descendants). */
  getOpenPorts(id: string): Promise<OpenPort[]>;
  /**
   * One answer per id, for a whole listing at once (`dor list --ports`, and
   * `--all` across every Workspace) or a Dev-Server Chip / Tool serving pass.
   * Every host answers from one scan, for the reason `getCwds` is: each scan
   * spawns process-table and socket-table subprocesses, so N terminals must
   * cost one pass rather than N. An id absent from the answer was not scanned.
   */
  getOpenPortsMany(ids: string[]): Promise<Record<string, OpenPort[]>>;

  // Clipboard support for file references and raw images.
  readClipboardFilePaths(): Promise<string[] | null>;
  readClipboardImageAsFilePath(): Promise<string | null>;
  // Optional native clipboard text read. When present, doPaste uses this
  // instead of navigator.clipboard.readText() so adapters whose webview pops
  // a "Paste from <App>" confirmation (notably Tauri's WKWebView) can bypass it.
  readClipboardText?(): Promise<string | null>;
  // Optional native clipboard text write, rejecting on failure. When present,
  // writeTextToClipboard uses only this: WebKit refuses a browser write whose
  // click has lost its user activation (diffplug/dormouse#1090). Pocket omits
  // it, since its copies belong on the phone, never the Burrow's machine.
  writeClipboardText?(text: string): Promise<void>;

  // Open a sanitized external URI. Implementations must revalidate because
  // terminal output is untrusted. A host whose opener answers returns a
  // promise of its refusal (`undefined` once opened) that never rejects, so a
  // caller that does not wait for it leaves nothing unhandled.
  openExternal?(uri: string): void | Promise<string | undefined>;
  // False on a host whose opener refuses a link another app handles (every
  // scheme but web, `mailto:`, and `tel:`), so the link dialog offers no open
  // for one; `tel:` stays openable.
  readonly opensOtherApps?: false;

  // VS Code-only escape hatch for mirrored workbench shortcuts from webviews.
  runWorkbenchCommand?(command: VSCodeWorkbenchCommand): void;

  // Browser automation (docs/specs/dor-browser.md → "Browser Host"): the
  // providers this host can drive, and the one typed
  // request every browser operation of theirs rides. Both present or both
  // absent; a host without them (the web demo) offers no automated renderer.
  browserProviders?: readonly BrowserAutomationProvider[];
  browser?(request: BrowserRequest): Promise<BrowserResult>;

  // iframe surface support (see docs/specs/dor-browser.md → "Iframe
  // Renderer"). Stands up a loopback proxy in front of a `dor iframe` target and
  // returns the proxy URL the panel should frame, or a structured reason it
  // could not. Absent on hosts with no process to run a proxy (e.g. the web
  // host), where the panel falls back to a raw, uninstrumented `<iframe>`;
  // the desktop playground answers only for its own virtual viewers.
  // `lease` names the mounted view holding the grant: it keeps the grant, and
  // its origin, until `releaseIframeProxy` (docs/specs/dor-browser.md →
  // "Iframe Proxy Leases"). An upstream off this machine is refused `external`
  // unless the host's network policy allows its network
  // (docs/specs/dor-browser.md → "Iframe External Origins").
  createIframeProxyUrl?(targetUrl: string, lease?: string): Promise<IframeProxyResult>;
  releaseIframeProxy?(lease: string): void;

  // The `webview` render mode's native views. Absent where the host cannot
  // build one, where a `webview` Surface renders with the iframe renderer.
  paneWebview?: PaneWebviewHost;

  // Dor Tools (see docs/specs/dor-tool.md). Two operations behind one method:
  // resolve a tool name against the nearest dormouse.yml, and record a trust
  // decision a human made in Dormouse's own chrome. Both need a filesystem, so
  // this is absent on hosts with none (the web demo), where `dor tool <name>`
  // reports that the host cannot read a tool file; the desktop playground
  // answers `open` from its in-memory filesystem. `dor tool -- <command>`
  // needs none of it and works everywhere.
  toolControl?(request: ToolHostRequest): Promise<ToolControlResult>;
  /** A one-time launch id for the Tool run about to be typed into Session
   *  `id` to run `command`, minted beside the run's key (`ToolRunKeys`) by the
   *  PTY's owner, with the shell that PTY started. Never rejects: null when
   *  none is minted. */
  mintToolLaunch?(id: string, command: string): Promise<MintedLaunch | null>;
  /** This host stops idle Tools and restarts them in a fresh shell
   *  (`docs/specs/dor-tool.md` -> Reaping). Absent where no process runs. */
  readonly reapsTools?: boolean;
  /** Ask a Tool's own server to save, at the `save` path it announced. Never
   *  rejects: a failure is `saved: false`. Absent on a remote Client, whose
   *  close asks the Burrow; the website playground installs its own. */
  saveTool?(request: ToolSaveRequest): Promise<ToolSaveResult>;

  // The repository holding each local directory, for Workspace auto-naming
  // (docs/specs/layout.md → "Workspace names"). Absent on a host with no local
  // filesystem, which names every Workspace by directory.
  gitInfo?(paths: string[]): Promise<GitInfoResult>;

  // Settings → Agent skills: the user-level install's state once `request` is
  // done (docs/specs/dor-cli.md → "Agent Skill"). Absent on a host with no home
  // directory of the user's. A host failure rejects.
  agentSkills?(request: AgentSkillsRequest): Promise<AgentSkillStatus[]>;

  // PTY event listeners. Every adapter dispatches live output through
  // `PtyDataDispatch` (`lib/src/lib/pty-flow.ts`).
  onPtyData(handler: PtyDataHandler): void;
  offPtyData(handler: PtyDataHandler): void;
  /**
   * The renderer parsed `chars` UTF-16 code units of `id`'s live output, or
   * dropped them unrendered (`docs/specs/transport.md` -> "Output flow
   * control"). Only the adapter's own dispatch calls it. Required, so no
   * adapter can forget it: a host that exerts no backpressure — Pocket, the
   * fake — makes it a no-op.
   */
  acknowledgePtyData(id: string, chars: number): void;
  onPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void;
  offPtyExit(handler: (detail: { id: string; exitCode: number }) => void): void;

  // Resume (live-PTY replay after webview hide/show)
  /** Ask for the live PTY list and each one's replay. `requestId` is the asking
   *  collector's token: a host serving several windows echoes it on the answer
   *  so two collections in one webview cannot finish on each other's list
   *  (docs/specs/transport.md -> "Reconnection protocol"). The hosts that do not echo it
   *  (VS Code, Pocket) run one collector per JS realm, so their
   *  answers carry none and the collector takes them. */
  requestInit(requestId?: string): void;
  onPtyList(handler: (detail: PtyListDetail) => void): void;
  offPtyList(handler: (detail: PtyListDetail) => void): void;
  onPtyReplay(handler: (detail: PtyReplayDetail) => void): void;
  offPtyReplay(handler: (detail: PtyReplayDetail) => void): void;
  /** Hosts that hand Workspaces between windows stamp marks; returns the
   *  unsubscribe. Absent on hosts with one window. */
  onPtyMarked?(handler: (detail: PtyMarkedDetail) => void): () => void;
  /** Reopen the newest window closed with everything reopenable, when it
   *  closed after `newerThan` (ms since the epoch), in a new window; resolves
   *  whether one opened (`docs/specs/reopen.md`). Absent on hosts with one
   *  window. */
  reopenClosedWindow?(newerThan: number): Promise<boolean>;
  /** Hand a Workspace to another window — a label, or `'new'` for one torn out
   *  — through the host's transfer (`docs/specs/standalone.md` → Transfer),
   *  `index` naming its slot in the target's strip (appended without one).
   *  Resolves once the target has adopted it; rejects when it was handed back.
   *  `surfaceArrival` marks the Workspace as the carrier of one Surface the
   *  target moves on once it has adopted it. Absent on hosts with one window. */
  transferWorkspace?(workspaceId: string, toWindow: string, options?: { index?: number; surfaceArrival?: SurfaceArrival }): Promise<void>;

  // Host-initiated session persistence
  onRequestSessionFlush(handler: (detail: SessionFlushRequest) => void): void;
  offRequestSessionFlush(handler: (detail: SessionFlushRequest) => void): void;
  notifySessionFlushComplete(requestId: string): void;

  // Alert management: a Session's alert state follows its PTY — `writePty`'s
  // `userInput` acknowledges, a kill removes it.
  /**
   * Push alarm settings to the host. `seed: true` offers them as the startup
   * seed, which a multi-webview host accepts only once; `seed: false` is a user
   * edit and always replaces.
   */
  alertPublishSettings(settings: AlertSettings, opts: { seed: boolean }): void;
  alertDismiss(id: string): void;
  /**
   * This renderer realm's presence and focus (`docs/specs/alert.md` ->
   * Engagement), sent only when it changes; `lapse` says why presence ended.
   */
  alertEngagement(state: Engagement, lapse?: EngagementLapse): void;
  /**
   * Every Session this realm shows, with its Pane label and its Workspace's
   * sparse delivery overrides, for the host's delivery scheduler
   * (`docs/specs/alert.md` -> Alarm settings). Replaces what this realm
   * published before.
   */
  alertPublishSessions(sessions: Record<string, AlertSessionInfo>): void;
  /** A human gesture reached the Session without input; input rides `writePty`'s `userInput`. */
  alertAcknowledge(id: string): void;
  alertToggleTodo(id: string): void;
  alertClearTodo(id: string): void;
  /** A reap is about to stop the Session's run: its end rings nothing, and its
   *  TODO stays (`docs/specs/dor-tool.md` -> Reaping). */
  alertSilenceRun?(id: string): void;
  /**
   * Park until the Session finishes what it is doing (`docs/specs/alert.md` ->
   * Await), for `dor await`. The host owns the wake condition, the grace
   * window, and the `timeoutMs` ceiling; the caller only reads the outcome and
   * may `cancel()` while it is still pending. A completion the await consumes
   * is delivered to it instead of ringing the human.
   */
  alertAwait(id: string, options: AwaitOptions): AwaitHandle;
  // The state and settings subscriptions have no `off` counterpart, unlike the
  // PTY listeners above: their handlers are stable module-level functions
  // registered once for the renderer's lifetime (`initAlertStateReceiver`), so
  // the alert client keeps them in a `Set` and re-registration is idempotent.
  // Add the pair back if a caller ever needs to unsubscribe.
  onAlertState(handler: (detail: AlertStateDetail) => void): void;
  /** Receive the host's canonical alarm settings. */
  onAlertSettings(handler: (settings: AlertSettings) => void): void;
  /** Receive each spoken alarm the host scheduled, to speak. */
  onAlertSpeak(handler: (speak: AlertSpeak) => void): () => void;

  // State persistence
  saveState(state: unknown): void;
  getState(): unknown;

  /**
   * The Window slot, for the hosts that persist one (`docs/specs/transport.md` ->
   * "Persisted session types"). Separate from `saveState`/`getState` because the blob
   * is a `PersistedWindow` and every shared reader of `getState` wants a bare
   * `PersistedSession`. Both standalone adapters answer these; VS Code, which
   * persists one Session per webview, omits them.
   */
  getWindowState?(): PersistedWindow | null;
  saveWindowState?(snapshot: PersistedWindow): void;

  /** Managed voice (`docs/specs/transport.md` -> "Managed voice"); absent
   *  means every utterance goes to Web Speech. */
  managedVoice?: ManagedVoicePort;

  /**
   * The host's update checks, for Settings → Network's "Last checked" and
   * "Check now" (`docs/specs/remote-network.md` -> "Updates"). Absent where
   * this window never checks: VS Code, a self-host build, the browser-dev
   * harness, and every Standalone window but `main`.
   */
  updates?: UpdatesPort;
}

/**
 * An external store over the host's updater, which lib knows nothing more of
 * (`docs/specs/auto-update.md` -> "Threading").
 */
export interface UpdatesPort {
  /** Stable until the next change, as `useSyncExternalStore` needs. */
  getSnapshot(): UpdatesSnapshot;
  subscribe(listener: () => void): () => void;
  /** Check now, whatever the network policy says; the outcome shows in the Baseboard. */
  checkNow(): void;
}

export interface UpdatesSnapshot {
  /** When the last successful check finished (epoch ms), or `null` for none on this machine. */
  checkedAt: number | null;
  /** Whether a check, automatic or asked for, is in flight. */
  checking: boolean;
}
