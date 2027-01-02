import type { SendInputEvent } from '../input-events.js';
import type {
  Command as StricliCommand,
  CommandContext,
  StricliProcess,
} from '@stricli/core';
import type { BrowserAutomationProvider, BrowserBinding, SurfaceRenderMode } from 'dor-lib-common/browser-providers';
import type { BrowserViewportSetting } from 'dor-lib-common/browser-viewports';
import type { SkillFiles } from 'dor-lib-common/agent-skills';
import type { FileFormat } from '@dor-tools/suite/file-viewer-format';

export type { BrowserAutomationProvider, BrowserBinding, SurfaceRenderMode };

export type SplitDirection = 'left' | 'right' | 'up' | 'down' | 'auto';
export type ResolvedSplitDirection = 'left' | 'right' | 'up' | 'down';
export type SurfaceKind = 'terminal' | 'browser' | 'tool';

/** What each kind is backed by (`docs/specs/glossary.md` → Panes and Surfaces).
 *  The single source of capability gating; kind switches elsewhere go through
 *  the predicates below. `Record<SurfaceKind, ...>` on purpose: adding a kind
 *  must be a compile error here, not a silent `false`. */
const KIND_CAPABILITIES: Record<SurfaceKind, { terminal: boolean; browser: boolean }> = {
  terminal: { terminal: true, browser: false },
  browser: { terminal: false, browser: true },
  // A tool is one Session with both: the PTY running the command, and the
  // browser it grows once it serves (`docs/specs/dor-tool.md`). Verbs gate on
  // the capability they need, so both sides of a row populate.
  tool: { terminal: true, browser: true },
};

/** Every kind, derived from the table so `--kind` parsing and its help
 *  placeholder cannot drift from it. */
export const SURFACE_KINDS = Object.keys(KIND_CAPABILITIES) as SurfaceKind[];

/** Whether this kind has a terminal — PTY-backed: `read` / `send` / `await` /
 *  port scans. */
export function hasTerminal(kind: SurfaceKind): boolean {
  return KIND_CAPABILITIES[kind].terminal;
}

/** Whether this kind has a browser renderer — nav / render-mode /
 *  agent-browser operations. */
export function hasBrowser(kind: SurfaceKind): boolean {
  return KIND_CAPABILITIES[kind].browser;
}

/** Where a Surface renders. Minimized Surfaces (baseboard doors) are listed too.
 *  A Surface in an inactive Workspace is not a state here — it stays `paned` or
 *  `minimized` (docs/specs/glossary.md → "View"). */
export const SURFACE_VIEWS = ['paned', 'zoomed', 'minimized'] as const;
export type SurfaceView = (typeof SURFACE_VIEWS)[number];

/** Shell activity of a terminal Surface (`docs/specs/terminal-state.md`). */
export type SurfaceActivity = 'unknown' | 'prompt' | 'editing' | 'running' | 'finished';

/** A listening TCP port opened by a terminal Surface's shell or a descendant
 *  process. `address` is the bind interface — `0.0.0.0` / `::` mean all
 *  interfaces, `127.0.0.1` / `::1` mean loopback-only. */
export interface SurfacePort {
  family: 'IPv4' | 'IPv6';
  address: string;
  port: number;
  pid: number;
  processName?: string;
}

export interface SurfaceAgent {
  owner: 'claude' | 'codex';
  pid: number;
}

export interface Surface {
  id: string;
  kind: SurfaceKind;
  renderMode: SurfaceRenderMode | null;
  title: string;
  focused: boolean;
  /** When the Surface last took the Window's focus, in ms since the epoch;
   *  absent when it has not since its Wall mounted. Not printed by `dor list`. */
  focusedAt?: number;
  /** Where the Surface renders; minimized Surfaces are listed with `minimized`. */
  view: SurfaceView;
  /** Reported working directory (terminal Surfaces); `null` for browser Surfaces. */
  cwd: string | null;
  /** Shell activity (terminal Surfaces); `null` for browser Surfaces. */
  activity: SurfaceActivity | null;
  /** Exit code of the most recently finished command, when known. */
  exitCode?: number;
  /** Running command label; `null` when idle or not a terminal Surface. */
  command: string | null;
  /** The running command's line as the shell reported it, which
   *  `dor list --command` matches; omitted when there is none. */
  commandLine?: string;
  /** When the running command started, in ms since the epoch: which run of it
   *  this is. Not printed by `dor list`. */
  commandStartedAt?: number;
  /** Target URL of a browser Surface; `null` for terminal Surfaces. */
  url: string | null;
  /** An alert is ringing. Browser Surfaces never ring. */
  ringing: boolean;
  /** User-flagged TODO. */
  todo: boolean;
  /** At least one `dor await` is parked on this Surface. Never persisted — a
   *  wait cannot outlive the process blocking on it. */
  awaited: boolean;
  /** The Session's program status (`docs/specs/alert.md` → Program status):
   *  what its program reports over `OSC 7501`, or `working` inferred from
   *  `OSC 9;4` progress or a known agent's output; `null` with none of those,
   *  and on browser Surfaces. An older host omits it, which reads as `null`. */
  program: SurfaceProgram | null;
  /** The Workspace's preview slot (`dor open --preview`); omitted otherwise. */
  preview?: boolean;
  /** A named Tool's declared identity; omitted on other Surfaces and on an
   *  anonymous `dor tool -- <command>`. */
  toolName?: string;
  toolScope?: 'project' | 'user' | 'builtin';
  /** Where a project or user Tool is declared; a built-in has none. */
  toolOrigin?: ToolOrigin;
  /** A paned or zoomed Surface's size: its terminal's columns and rows, else
   *  its pane in CSS pixels. Omitted on a Door, and by an older host. */
  size?: SurfaceSize;
  /** Listening ports opened by this terminal Surface. Present only when the
   *  request set `includePorts` (`dor list --ports`); never on browser Surfaces. */
  ports?: SurfacePort[];
  /** The agent process a terminal Surface runs, by its chat owner, when its
   *  command is a `CODING_AGENTS` one with chats (docs/specs/chat.md ->
   *  "Which chat a Surface shows"). `dor` reads the chat from the pid. */
  agent?: SurfaceAgent;
  /** The handle of the chat the Surface shows: `agent`'s, which `dor` fills from the agent's own
   *  files, or the one a Tool's run last reported over OSC 367, which the host fills. */
  chat?: string;
  /** The Workspace this Surface belongs to. Present only for a `scope: 'all'`
   *  listing, where rows from several Workspaces share one list — every row of
   *  one carries it ({@link GroupedSurface}). */
  workspaceId?: string;
}

export type SurfaceSize = { cols: number; rows: number } | { width: number; height: number };

/** A Surface's program status as `dor list` shows it: the one state the host
 *  projects from the Session's records, the kind when `blocked`, and the
 *  percentage when `working` and one was given. */
export interface SurfaceProgram {
  state: 'blocked' | 'error' | 'done' | 'working';
  kind: 'permission' | 'question' | 'auth' | null;
  progress: number | null;
}

/** The `dormouse.yml` that declared a Tool, and for an imported user Tool the
 *  user file that imports it. */
export interface ToolOrigin {
  /** Absolute path of the declaring file, as the host's lookup answered it:
   *  for an import, the imported file. */
  file: string;
  /** An import's name in `file`, present only when it differs from the
   *  Tool's own name. */
  entry?: string;
  /** Absolute path of the user `dormouse.yml` whose entry imports it; only
   *  an import has one. */
  importedBy?: string;
}

/** A row of a cross-Workspace listing (`dor list --all`): every row says which
 *  Workspace it came from, so the caller can group them. */
export type GroupedSurface = Surface & { workspaceId: string };

/** How wide a listing reaches: one Workspace (the default) or every Workspace
 *  in this Window. */
export type ListScope = 'workspace' | 'all';

/** Every request that may name a container: `dor --workspace <ref>` acts in
 *  that Workspace instead of the caller's, resolved by the router before caller
 *  ownership (`docs/specs/dor-cli.md` → "Handle Model"). */
export interface WorkspaceScopedRequest {
  workspace?: string;
}

/** A Surface-producing request's `--focus`, always sent: only the webview's
 *  own requests omit it (`docs/specs/dor-cli.md` → "Focus intent"). */
export interface FocusIntentRequest {
  focus: boolean;
}

/** The parsed `--workspace <ref>` flag behind it (`workspaceFlag` in
 *  `dor/src/commands/shared.ts`), which every action command declares. */
export interface WorkspaceScopedFlags {
  readonly workspace?: string;
}

export interface ListSurfacesRequest extends WorkspaceScopedRequest {
  window?: string;
  /** Omitted means `workspace`. */
  scope?: ListScope;
  /** Enumerate each terminal Surface's listening ports. Each listing costs the
   *  host one process-table and socket scan, so callers opt in; remote sessions
   *  report none. */
  includePorts?: boolean;
}

export interface ListSurfacesResponse {
  surfaces: Surface[];
  /** The Workspace that answered; for `scope: 'all'`, which every Workspace
   *  answers, the active one. */
  workspaceId: string;
  windowRef: string;
  /** Present only for `scope: 'all'`: this Window's Workspaces in strip order,
   *  so the caller can render a header for each group of `surfaces`, each
   *  carrying its `layout`. */
  workspaces?: WorkspaceRow[];
  /** The answering Workspace's panes as a layout expression
   *  (`dor-lib-common/layout-expression`); absent for `scope: 'all'`, and from
   *  an older host. */
  layout?: string;
}

/** One Workspace of this Window, as `dor list --workspaces` prints it: its
 *  id and name, whether it is the active one, the sidebar, or shown
 *  (`docs/specs/layout.md` → "Sidebar"), and the union status over its member
 *  Surfaces (`docs/specs/alert.md` → Workspace union). */
export interface WorkspaceRow {
  id: string;
  name: string;
  /** Derived from its terminals rather than set by a user. */
  auto: boolean;
  active: boolean;
  /** The Window's pinned sidebar, collapsed or not. */
  sidebar: boolean;
  shown: boolean;
  ringing: boolean;
  todo: boolean;
  /** Member Surfaces owing attention (ringing or TODO); each counts once. */
  count: number;
  /** Its panes as a layout expression; only a `scope: 'all'` listing's rows
   *  carry it. */
  layout?: string;
}

export interface ListWorkspacesRequest {
  window?: string;
}

export interface ListWorkspacesResponse {
  workspaces: WorkspaceRow[];
  windowRef: string;
}

export interface NewWorkspaceRequest {
  /** Defaults host-side to the next `Workspace N`. */
  name?: string;
}

export interface RenameWorkspaceRequest {
  workspace: string;
  /** The name to keep; omitted with `auto`, which hands it back to auto-naming. */
  name?: string;
  auto?: true;
}

export interface CloseWorkspaceRequest {
  workspace: string;
  /** Close even though the Workspace holds touched or running Surfaces. */
  force: boolean;
}

export interface SwitchWorkspaceRequest {
  workspace: string;
}

/** Move a Workspace: to another Window (`toWindow`, `window:<label>` or `new` for a
 *  torn-out one), to a strip position (`index`, 0-based), or both. */
export interface MoveWorkspaceRequest {
  workspace: string;
  toWindow?: string;
  index?: number;
  /** A move between Windows destroys every plain iframe's page state (the
   *  document cannot leave its webview); the host refuses such a move unless
   *  the caller passed this. */
  dangerouslyDestroyIframePageState: boolean;
}

/** The answer every mutating Workspace verb gives: what it did, and the
 *  Workspace it did it to. */
export interface WorkspaceMutationResponse {
  status: 'created' | 'renamed' | 'closed' | 'active' | 'moved';
  workspaceId: string;
  name: string;
}

/** The host's answer to `dor app restart` (`docs/specs/dor-cli.md` → "dor app"). */
export interface AppRestartResponse {
  relaunch: boolean;
}

/** What `dor reopen` brought back: a Surface, a Workspace, or a window. */
export type ReopenResponse = { status: 'reopened' } & (
  | { kind: 'surface'; surfaceId: string }
  /** A closed browser tab, opened again in its Surface. */
  | { kind: 'tab'; surfaceId: string }
  | { kind: 'workspace'; workspaceId: string }
  | { kind: 'window' }
);

export interface SplitSurfaceRequest extends WorkspaceScopedRequest, FocusIntentRequest {
  /** The invoking directory, where the new Session starts; `surface` is placement only. */
  cwd?: string;
  /** Raw argv for the initial command; the host quotes it for the target shell. */
  command?: string[];
  direction: SplitDirection;
  minimized: boolean;
  surface?: string;
}

/** What the reply can prove about the launched command, independent of the
 * Surface's creation/reuse `status`. `ended` observes the command ending, not a
 * successful exit or service readiness; for `superseded`, it means the replaced
 * request is settled. JSON output spells it `command_state`. */
export type CommandState = 'unconfirmed' | 'running' | 'awaiting_approval' | 'queued' | 'ended';

export interface SplitSurfaceResponse {
  /** Split never waits for an initial command to start. */
  commandState: 'unconfirmed';
  status: 'created';
  surfaceId: string;
  direction: ResolvedSplitDirection;
  minimized: boolean;
  command?: string;
}

export interface EnsureSurfaceRequest extends WorkspaceScopedRequest, FocusIntentRequest {
  /** Raw argv for the command; the host quotes it for the target shell. */
  command: string[];
  minimized: boolean;
  /** Interrupt and re-run a matching surface in place instead of reusing it. */
  restart: boolean;
  surface?: string;
  /** Working directory for matching and for the new command; part of the idempotency key. */
  cwd: string;
}

export interface EnsureSurfaceResponse {
  /** ensure runs no approval gate. */
  commandState: Exclude<CommandState, 'awaiting_approval'>;
  status: 'created' | 'existing' | 'restarted';
  surfaceId: string;
  command: string;
  cwd: string;
  minimized: boolean;
}

/**
 * `dor tool`. Two forms, differing only in whether the tool has an identity:
 * `name` runs a `dormouse.yml` entry with whatever `prespawn_dedupe` it
 * declares; `command` designates an arbitrary command as a tool with no key.
 * Exactly one is set. Host-resolved on purpose — the CLI never reads the tool
 * file, so a caller cannot hand the host a command while claiming the file
 * authorized it (`docs/specs/dor-tool.md` -> Trust).
 */
export interface ToolSurfaceRequest extends WorkspaceScopedRequest, FocusIntentRequest {
  /** Local-file dispatch (`dor open`). */
  file?: string;
  tool?: string;
  /** Registered tool name (`dor tool <name>`). */
  name?: string;
  args?: string[];
  global?: boolean;
  /** Raw argv (`dor tool -- <command>`); the host quotes it for the shell. */
  command?: string[];
  /** Ignore any declared key and always create — `--fresh`. */
  fresh: boolean;
  minimized: boolean;
  /** Working directory: resolves the tool file and runs the command. */
  cwd: string;
  /** Surface to split when creating. */
  surface?: string;
  /** Show `file`, or the named Tool with its arguments, in the Workspace's
   *  preview slot (`dor open --preview`, `dor tool --preview`). */
  preview?: boolean;
  /** With `preview`, which slot: the Workspace keeps one per key, and none is
   *  the unkeyed slot (`--slot`). A host without keys ignores it. */
  slot?: string;
}

export interface ToolSurfaceResponse {
  commandState: CommandState;
  /**
   * `existing` is a key match on a live tool: the redundant spawn never
   * started. `adopted` is a key match on a Tool the host had stopped — reaped
   * while idle, or idle while the host replaces its run — restarted in the same
   * Surface, keeping its position and scrollback. A Tool whose run ended is a
   * plain terminal, which no key matches.
   * On the calling pane's own match it is answered before the re-run is typed,
   * for the same reason `takeover` is. `takeover` is the calling pane itself
   * becoming the tool, answered before the command is typed — `dor` has to exit
   * before its own shell is free to run it.
   *
   * `retargeted` is the preview slot running the newly resolved Tool in place,
   * answered once the command is typed; the slot re-running the Tool and
   * target it already had, after its command exited, is `adopted`.
   * `superseded` is a preview a newer one replaced before it ran; the handle is
   * the slot's.
   */
  status: 'created' | 'existing' | 'adopted' | 'pending' | 'takeover' | 'retargeted' | 'superseded';
  surfaceId: string;
  /** The rendered command, as typed into the shell. */
  command: string;
  cwd: string;
  minimized: boolean;
  /** The resolved dedupe key, or null when the tool has no identity. */
  key: string[] | null;
  /** Non-fatal `dormouse.yml` lint output, printed to stderr by the CLI. */
  warnings?: string[];
}

/** The error a preview answers with when a newer one replaced it while no
 *  slot exists: superseded, as the `superseded` status is, not failed. */
export const PREVIEW_SUPERSEDED_ERROR = 'superseded by a newer preview';
/** The user declined a question an open waited on: a choice, not a failure. */
export const NAVIGATION_CANCELLED_ERROR = 'Navigation cancelled.';

/** `dor tool --list`: the Tools `dor tool <name>` would resolve from `cwd`. */
export interface ToolListRequest {
  cwd: string;
  /** Skip project discovery, as `dor tool --global <name>` does. */
  global: boolean;
}

interface ToolListEntryBase {
  name: string;
  scope: 'project' | 'user';
  /** The comment block directly above the entry, raw: control characters are
   *  escaped by whatever prints it. Null when there is none. Repo text: it
   *  describes, it never authorizes. */
  description: string | null;
  /** A user Tool hidden from `dor tool <name>` by a project Tool of that name. */
  shadowed: boolean;
  /** A user Tool imported from another `dormouse.yml`: that file. */
  from?: string;
}

/** One declared Tool, as `dor tool --list` reports it. */
export interface ResolvedToolListEntry extends ToolListEntryBase {
  run: string | string[];
  render: 'iframe' | 'agent-browser-screencast' | 'playwright-screencast';
  port: 'announced' | 'auto';
  /** Declares `prespawn_dedupe`, so a rerun reveals the running Tool. */
  keyed: boolean;
  /** The chats it owns, and the command that answers for them (`docs/specs/chat.md` -> "Tool owners"). */
  chats?: { owner: string; run: string[]; sessions?: ChatSessionMarks };
  broken?: never;
}

/** A user-file import that did not resolve, so it has no command to report. */
export interface BrokenToolListEntry extends ToolListEntryBase {
  from: string;
  /** Why, naming that file. */
  broken: string;
}

export type ToolListEntry = ResolvedToolListEntry | BrokenToolListEntry;

export interface ToolListResponse {
  /** The nearest project `dormouse.yml`, and whether the user has approved it;
   *  null when there is none or the request was `global`. */
  project: { path: string; approved: boolean } | null;
  /** Where user Tools are read from, whether or not that file exists. */
  user: { path: string; found: boolean };
  /** Project Tools, then user Tools, each in file order. */
  tools: ToolListEntry[];
  /** Non-fatal `dormouse.yml` lint output, printed to stderr by the CLI. */
  warnings: string[];
}

/** `dor open` with no path asks, per highlighted file, what could open it. */
export interface OpenHandlersRequest {
  target: string;
  cwd: string;
  /** Order the default as `dor open --preview` selects it. */
  preview?: boolean;
}

/** One handler `dor open --tool <tool>` accepts for the target. */
export interface OpenHandler {
  tool: string;
  /** What it runs: a user Tool's argv, or what a built-in shows. */
  description: string;
  /** Why it is offered: the `open` rule naming it, or `built-in`. */
  reason: string;
}

export interface OpenHandlersResponse {
  /** The first is what `dor open` selects; empty when nothing opens it. */
  handlers: OpenHandler[];
  /** The user `dormouse.yml` the rules come from, whether or not it exists. */
  config: string;
}

export interface SendSurfaceRequest extends WorkspaceScopedRequest {
  surface: string;
  events: SendInputEvent[];
}

export interface SendSurfaceResponse {
  status: 'sent';
  surfaceId: string;
  inputCount: number;
}

export interface ReadSurfaceRequest extends WorkspaceScopedRequest {
  lines?: number;
  scrollback: boolean;
  surface: string;
}

export interface ReadSurfaceResponse {
  workspaceId: string;
  surfaceId: string;
  text: string;
}

/** How much evidence of completion a `dor await` caller will accept
 *  (`docs/specs/alert.md` → Await). */
export type AwaitUntil = 'rest' | 'exit';

/** Why a resolved await stopped waiting: a program-status record's state
 *  (`blocked`, `done`, `error`), work stopping or never starting (`idle`), the
 *  foreground command exiting (`exit`), or a notification (`bell`). */
export type AwaitCause = 'blocked' | 'done' | 'error' | 'idle' | 'exit' | 'bell';

/** How an await ended. `cancelled` never reaches a client: it only happens once
 *  the client is already gone, and nothing it responds with could be delivered. */
export type AwaitSurfaceOutcome = 'resolved' | 'timeout' | 'died';

export interface AwaitSurfaceRequest extends WorkspaceScopedRequest {
  surface: string;
  until: AwaitUntil;
  /** The caller's ceiling, enforced host-side so no hop can reap the wait early. */
  timeoutMs: number;
}

export interface AwaitSurfaceResponse {
  workspaceId: string;
  surfaceId: string;
  outcome: AwaitSurfaceOutcome;
  /** Present iff `outcome === 'resolved'`. */
  cause?: AwaitCause;
  /** The host's own measurement of the wait; the CLI never re-measures it. */
  waitedMs: number;
}

export type KillSurfaceConfirmation =
  | { mode: 'if-read'; text: string }
  | { mode: 'dangerously' };

export interface KillSurfaceRequest extends WorkspaceScopedRequest {
  confirmation: KillSurfaceConfirmation;
  surface: string;
}

export interface KillSurfaceResponse {
  status: 'killed';
  surfaceId: string;
}

/** Move one Surface within this Window. Exactly one destination is required. */
export type MoveSurfaceRequest = WorkspaceScopedRequest & {
  surface: string;
  destination: { workspace: string } | { new: true };
  focus: boolean;
  dangerouslyDestroyIframePageState: boolean;
};

export interface MoveSurfaceResponse {
  status: 'moved';
  surfaceId: string;
  workspaceId: string;
}

/** Rearrange one Workspace's panes to a layout expression
 *  (`dor-lib-common/layout-expression`). */
export interface ArrangeSurfacesRequest extends WorkspaceScopedRequest {
  layout: string;
  minimizeOthers: boolean;
}

export interface ArrangeSurfacesResponse {
  status: 'arranged';
  /** The resulting layout, as `dor list` prints it. */
  layout: string;
  /** Surfaces `--minimize-others` made Doors. */
  minimized: string[];
  /** Doors the expression named, now paned. */
  restored: string[];
}

/** `dor set`: each property named and valued as `dor list --json` reports it. */
export interface SetSurfaceRequest extends WorkspaceScopedRequest {
  /** Every one must be in the Workspace answering for the first. */
  surfaces: string[];
  focus: boolean;
  view?: SurfaceView;
  title?: string;
  todo?: boolean;
  ringing?: false;
  preview?: false;
}

export interface SetSurfaceResponse {
  status: 'set';
  /** Each Surface set, now in the asked state. */
  surfaceIds: string[];
}

/** Why a `dor set` request's shape is refused, else null; the CLI checks it
 *  before contacting the host, and the host again. */
export function setSurfaceRefusal(request: SetSurfaceRequest): string | null {
  const { surfaces, focus, view, title, todo, ringing, preview } = request;
  if (!focus && [view, title, todo, ringing, preview].every((value) => value === undefined)) {
    return 'dor set requires --focus or a property: --view, --title, --todo, --ringing, or --preview';
  }
  if (focus && view === 'minimized') return '--focus and --view minimized are mutually exclusive';
  if (view === 'zoomed' && !focus) return '--view zoomed requires --focus: zoom belongs to the focused pane';
  if ((focus || title !== undefined) && surfaces.length !== 1) return '--focus, --view zoomed, and --title take exactly one surface';
  return null;
}

/** `surface.iframe`'s, and `surface.webview`'s. */
export interface IframeSurfaceRequest extends WorkspaceScopedRequest, FocusIntentRequest {
  minimized: boolean;
  surface?: string;
  url: string;
  /** Open a new Surface rather than show an open one. */
  fresh?: boolean;
}

export interface IframeSurfaceResponse {
  status: 'created' | 'replaced' | 'existing';
  surfaceId: string;
  url: string;
  minimized: boolean;
}

export interface ResolveOpenTargetRequest extends WorkspaceScopedRequest {
  /** A terminal Surface handle (surface:N, surface:self, surface:focused)
   *  whose dev-server URL should be resolved. */
  surface: string;
}

export interface ResolveOpenTargetResponse {
  surfaceId: string;
  /** The URL to open — `http://localhost:<port>/` for the single owned port. */
  url: string;
  /** The resolved listening port. */
  port: number;
}

/** The two ways a browser command asks the host for its binding: a Surface
 *  handle, or a managed `--key`, which only the answering Workspace can
 *  namespace (`docs/specs/dor-browser.md` → Managed identity). Never both — a
 *  key names no Surface, and a Surface's session was minted long ago. */
export type ResolveBrowserRequest = WorkspaceScopedRequest & { provider: BrowserAutomationProvider; from?: string } & (
  | {
    /** A Surface handle (surface:N, surface:self, surface:focused,
     *  title:<title>) naming the browser Surface to drive. */
    surface: string;
    key?: undefined;
    proposed?: undefined;
  }
  | {
    key: string;
    surface?: undefined;
    /** The caller's cwd and executable, offered for a key's first command
     *  that may bind a Surface; the host mints the session. */
    proposed?: Omit<BrowserBinding, 'session'>;
  }
);

export interface ResolveBrowserResponse {
  /** The key's or Surface's binding; a key no Surface holds yet gets the
   *  session the host minted for it. */
  binding: BrowserBinding;
  /** A new managed session that needs viewport preparation before navigation. */
  fresh?: boolean;
  /** agent-browser only: whether the bound Surface shows its browser as its
   *  own window. Absent when the host cannot tell, such as a live session no
   *  Surface holds. */
  headed?: boolean;
  initialViewport?: BrowserViewportSetting;
  launchViewport?: { width: number; height: number; dpr?: number };
}

/** After a browser command succeeds: open or reuse the Surface bound to its
 *  session. The binding fields are what the command ran with. */
export interface BrowserSurfaceRequest extends WorkspaceScopedRequest, FocusIntentRequest {
  from?: string;
  provider: BrowserAutomationProvider;
  /** Managed workspace-scoped key; absent when attaching via raw --session. */
  key?: string;
  /** The `--surface` handle the session was resolved from; routes the bind
   *  to the Workspace holding it. */
  surface?: string;
  session: string;
  /** The directory the command ran in. */
  cwd?: string;
  /** Absolute path of the provider's binary, resolved with the invoking
   * terminal's PATH so the host (which may lack it) can drive the browser. */
  binaryPath?: string;
  /** agent-browser only: the stream port `dor agent-browser` read itself after the
   * command; the Surface streams from it instead of asking the host. */
  wsPort?: number;
  initialViewport?: BrowserViewportSetting;
  minimized: boolean;
}

/** Which browser Surface a Dormouse-owned browser verb names: exactly one of
 *  its key, a Surface handle, or a raw session. */
export type BrowserIdentity =
  | { key: string; surface?: undefined; session?: undefined }
  | { surface: string; key?: undefined; session?: undefined }
  | { session: string; key?: undefined; surface?: undefined };

export type BrowserViewportRequest = WorkspaceScopedRequest & { provider: BrowserAutomationProvider; setting?: BrowserViewportSetting | { preset: string; dpr?: number } } & BrowserIdentity;

export type BrowserDiagnosticsRequest = WorkspaceScopedRequest & { provider: BrowserAutomationProvider } & BrowserIdentity;

/** The webview's and the host's own record of one browser Surface, as plain
 *  JSON for people and agents to read; `webview` is null for a Surface no
 *  view has started, `host` for one with no session yet. */
export interface BrowserDiagnosticsResponse {
  surfaceId: string;
  provider: BrowserAutomationProvider;
  renderMode: SurfaceRenderMode;
  session: string | null;
  webview: Record<string, unknown> | null;
  host: Record<string, unknown> | null;
}

export interface BrowserViewportResponse {
  surfaceId: string;
  provider: BrowserAutomationProvider;
  renderMode: SurfaceRenderMode;
  requested: BrowserViewportSetting;
  actual?: { width: number; height: number; dpr: number };
  ready: boolean;
}

export interface BrowserSurfaceResponse {
  status: 'created' | 'existing' | 'replaced';
  surfaceId: string;
  session: string;
  minimized: boolean;
}

export interface ControlClient {
  browserSurface(request: BrowserSurfaceRequest): Promise<BrowserSurfaceResponse>;
  browserViewport(request: BrowserViewportRequest): Promise<BrowserViewportResponse>;
  browserDiagnostics(request: BrowserDiagnosticsRequest): Promise<BrowserDiagnosticsResponse>;
  resolveBrowser(request: ResolveBrowserRequest): Promise<ResolveBrowserResponse>;
  listSurfaces(request: ListSurfacesRequest): Promise<ListSurfacesResponse>;
  splitSurface(request: SplitSurfaceRequest): Promise<SplitSurfaceResponse>;
  ensureSurface(request: EnsureSurfaceRequest): Promise<EnsureSurfaceResponse>;
  toolSurface(request: ToolSurfaceRequest): Promise<ToolSurfaceResponse>;
  toolList(request: ToolListRequest): Promise<ToolListResponse>;
  openHandlers(request: OpenHandlersRequest): Promise<OpenHandlersResponse>;
  /** The run's key for a launch id the host typed into this Session (`dor __tool-key`). */
  redeemToolLaunch(launch: string): Promise<{ key: string }>;
  sendSurface(request: SendSurfaceRequest): Promise<SendSurfaceResponse>;
  readSurface(request: ReadSurfaceRequest): Promise<ReadSurfaceResponse>;
  awaitSurface(request: AwaitSurfaceRequest): Promise<AwaitSurfaceResponse>;
  moveSurface(request: MoveSurfaceRequest): Promise<MoveSurfaceResponse>;
  arrangeSurfaces(request: ArrangeSurfacesRequest): Promise<ArrangeSurfacesResponse>;
  killSurface(request: KillSurfaceRequest): Promise<KillSurfaceResponse>;
  setSurface(request: SetSurfaceRequest): Promise<SetSurfaceResponse>;
  iframeSurface(request: IframeSurfaceRequest): Promise<IframeSurfaceResponse>;
  webviewSurface(request: IframeSurfaceRequest): Promise<IframeSurfaceResponse>;
  resolveOpenTarget(request: ResolveOpenTargetRequest): Promise<ResolveOpenTargetResponse>;
  listWorkspaces(request: ListWorkspacesRequest): Promise<ListWorkspacesResponse>;
  newWorkspace(request: NewWorkspaceRequest): Promise<WorkspaceMutationResponse>;
  renameWorkspace(request: RenameWorkspaceRequest): Promise<WorkspaceMutationResponse>;
  closeWorkspace(request: CloseWorkspaceRequest): Promise<WorkspaceMutationResponse>;
  switchWorkspace(request: SwitchWorkspaceRequest): Promise<WorkspaceMutationResponse>;
  moveWorkspace(request: MoveWorkspaceRequest): Promise<WorkspaceMutationResponse>;
  restartApp(): Promise<AppRestartResponse>;
  reopenClosed(): Promise<ReopenResponse>;
}

export interface BrowserExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Runs the user's browser CLI binary, in `cwd` when given; injectable so CLI
 *  tests stay hermetic. */
export type BrowserExec = (binary: string, args: string[], cwd?: string, env?: Record<string, string>, stdin?: 'inherit') => Promise<BrowserExecResult>;

export interface CliEnv {
  [key: string]: string | undefined;
}

/** The interactive terminal `dor open` with no path draws its picker on;
 *  absent when stdin or stdout is not a TTY. */
export interface PickerTerminal {
  columns(): number;
  rows(): number;
  write(text: string): void;
  /** Raw-mode input and size changes until the returned stop runs. */
  listen(onInput: (chunk: string) => void, onResize: () => void): () => void;
}

/** The control socket a terminal's env names. */
export interface ControlEndpoint {
  socketPath: string;
  token: string;
  surfaceId?: string;
  timeoutMs?: number;
}

/**
 * Everything `dor` needs from the machine it runs on
 * (`docs/specs/dor-cli.md` -> "Bundling And PATH"): `dor/src/node-host.ts` is the real one, and the
 * website playground supplies its own, so the CLI itself loads in a browser.
 */
export interface CliHost {
  platform: string;
  cwd(): string;
  homedir(): string;
  /** This platform's `path.resolve` of `path` against `base`. */
  resolvePath(base: string, path: string): string;
  /** Whether `path` is an existing directory. */
  isDirectory(path: string): boolean;
  connect(endpoint: ControlEndpoint): ControlClient;
  /** Streams the files under `cwd` for `dor open`'s picker. */
  listFiles(cwd: string, options: { onFiles: (paths: string[]) => void; signal: AbortSignal; home?: string }): Promise<{ truncated: boolean }>;
  /** The files `dor skill --install` and `--remove` read and write. */
  files: SkillFiles;
  /** `dor agent-browser` / `dor playwright`, which drive a local binary. */
  runBrowserCli(provider: BrowserAutomationProvider, args: string[], options: CliOptions): Promise<CliResult>;
  /** The built-in Tools' runtime, for the private `dor __view-*` entries. */
  loadBuiltinViewers(): Promise<BuiltinViewers>;
  versionMetadata: VersionMetadata;
  skillMarkdown: string;
  /** `dor skill <topic>`'s documents, by topic. */
  skillTopics: Readonly<Record<string, string>>;
  /** Chats read from the agents' own files; absent where there are none to read. */
  chats?: ChatHost;
}

/** The agents' conversations as their own files hold them (`docs/specs/chat.md` -> "Owners"). */
export interface ChatHost {
  /** The handle of the chat a running agent process is in, or null when its files do not say. */
  liveChat(agent: SurfaceAgent, env: CliEnv, owners: ToolOwners): Promise<string | null>;
  /** The chat an owner's id names, or null when its store holds none; with `messages`, a Tool's
   *  chat comes with them, read in the same request. */
  find(owner: ChatOwner, id: string, env: CliEnv, owners: ToolOwners, messages?: boolean): Promise<ChatRecord | null>;
  /** Chats newest first: those a person started, or all of them with `all`;
   *  only `owner`'s, and only those started in `cwd`, when given. */
  list(env: CliEnv, options: ChatListOptions): AsyncIterable<ChatRecord>;
  /** The live processes in the chat, wherever they run: a Surface of another
   *  Window, or a terminal outside Dormouse. Null where they cannot be read. */
  livePids(chat: ChatRecord, env: CliEnv): Promise<number[] | null>;
  /** The chat's messages, oldest first, without the entries it does not recognize. */
  read(chat: ChatRecord, env: CliEnv): Promise<ChatMessage[]>;
  /** A new branch of a Tool's chat, which its owner makes. */
  fork(chat: ChatRecord, env: CliEnv): Promise<ChatRecord>;
}

/** A user Tool that owns chats, and the command that answers for them (`docs/specs/chat.md` -> "Tool owners"). */
export interface ToolOwner {
  owner: string;
  /** The Tool's name in the user file, which shows the chats. */
  tool: string;
  run: string[];
  sessions?: ChatSessionMarks;
}

/** Per agent owner, the mark a session records when a Tool's coordinator started it, which makes it that Tool's chat. */
export type ChatSessionMarks = Partial<Record<AgentOwner, string>>;

/** The user's Tools that own chats, asked of the host at most once, and only when a verb may reach one. */
export type ToolOwners = () => Promise<readonly ToolOwner[]>;

/** An owner whose chats run in a terminal, so a Surface's process shows one. */
export type AgentOwner = SurfaceAgent['owner'];
/** `dor`'s own owners, or a Tool's. */
export type ChatOwner = string;

export interface ChatListOptions {
  all: boolean;
  owner?: ChatOwner;
  /** An absolute directory, compared as `dor list --cwd` compares. */
  cwd?: string;
  /** Only these chats, by handle: a Surface's, so no other file is read. */
  handles?: ReadonlySet<string>;
  owners: ToolOwners;
}

export interface ChatRecord {
  handle: string;
  owner: ChatOwner;
  id: string;
  cwd: string | null;
  /** The title the agent or its user gave the chat. */
  name: string | null;
  /** The owner's history file; null for a Tool's chat. */
  transcript: string | null;
  /** When the history last changed, as ISO 8601. */
  updated: string;
  /** A person started it, rather than an SDK, a headless run, or another agent. */
  user: boolean;
  /** The handle of the chat that spawned it, when the owner records one. */
  parent: string | null;
  /** A Tool's chat: that Tool, and the arguments that start it on the chat. */
  tool?: { owner: ToolOwner; args: string[]; messages?: ChatMessage[] };
}

export interface ChatMessage {
  /** `tool` is one line per tool call; `summary` is a compaction's recap of what came before. */
  role: 'user' | 'assistant' | 'tool' | 'summary';
  text: string;
}

/** `@dor-tools/suite/runtime`: each entry starts its viewer, which tells the
 * host its page on the terminal. The package exports that entry as types only,
 * so a value import fails dor's build; `loadBuiltinViewers` imports the staged
 * `builtin/runtime.js` beside `dor.js` instead. */
export interface BuiltinViewers {
  runFileViewer(file: string, formatOf: (path: string) => FileFormat | null): Promise<void>;
  runFolderViewer(dir: string): Promise<void>;
  runErrorViewer(target: string, message: string): Promise<void>;
}

export interface CliOptions {
  host: CliHost;
  env?: CliEnv;
  client?: ControlClient;
  readStdin?: () => Promise<string>;
  /** Whether `dor`'s stdin is a terminal, which a forwarded native command
   *  inherits. Unset reads as not. */
  stdinIsTTY?: boolean;
  terminal?: PickerTerminal;
  versionMetadata?: VersionMetadata;
  execAgentBrowser?: BrowserExec;
  execPlaywright?: BrowserExec;
}

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface DorCommandContext extends CommandContext {
  /** Narrower than stricli's `CommandContext`, which exposes only the writable
   *  streams. `cli-core.ts` always supplies a full `StricliProcess`, and a command
   *  that needs an exit code other than `dor`'s usual 0/1 sets `exitCode` on it
   *  directly (`dor await`); stricli assigns its own with `??=`, so the
   *  command's wins. */
  readonly process: StricliProcess;
  readonly options: CliOptions;
  /** The raw argv after the command name, as `cli-core.ts` saw it before stricli
   *  parsed it. stricli consumes `--` and groups repeated flags by name, so this
   *  is the only way a command can tell a named `dor tool` from an anonymous
   *  one, or keep `dor send`'s `--text` and `--key` events in argv order. */
  readonly commandArgs: readonly string[];
  /** Records the failure `--json` prints. A failure stricli reports (a returned
   *  or thrown error, a parse error) is recorded already; a command that exits
   *  nonzero without one (`dor await`, a picker cancel) reports its own. */
  readonly reportFailure: (failure: import('./errors.js').CliFailure) => void;
}

export interface Command {
  name: string;
  command: StricliCommand<DorCommandContext>;
  helpPatches?: readonly HelpPatch[];
  /** Argv validation that must run *before* stricli parses (e.g. the `--` command
   *  tail in `dor ensure`, or `dor send`'s removed `--raw`). Defined next to
   *  the command's flags so the check and the flag list can't drift apart; `cli-core.ts`
   *  dispatches it generically. Receives argv with the command name already
   *  stripped, and is skipped for help invocations. */
  preParse?: (args: string[]) => ParseResult<void>;
}

export interface VersionMetadata {
  version: string;
  commit: string;
  /** `null` where the version tag could not be resolved (a shallow clone). */
  commitsSinceVersion: number | null;
}

export interface HelpPatch {
  scope: 'root' | 'command-usage' | 'command-detail';
  /** Ordered template-pattern find/replace pairs. Tokens: <LS>, <WS>, <TO-EOL>. */
  findReplace?: readonly string[];
  /** Template patterns replaced with an empty string. Tokens: <LS>, <WS>, <TO-EOL>. */
  remove?: readonly string[];
}

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };
