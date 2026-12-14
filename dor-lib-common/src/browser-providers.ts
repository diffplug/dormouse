/**
 * The browser-automation providers, as `dor`, the Node hosts and the webview
 * all need them: each one's persisted render modes, its CLI, and what may be
 * spawned as that CLI (docs/specs/dor-browser.md → "Providers"). The GUI half
 * of the registry — labels, viewport hints — lives in lib
 * (`lib/src/components/wall/browser-automation.ts`).
 *
 * Free of Node dependencies (no `node:path`), so the same module runs in the
 * webview, the Node hosts, and `dor`.
 */

/** A browser-automation provider: whose CLI drives a browser Surface. */
export type BrowserAutomationProvider = 'agent-browser' | 'playwright';

/** Where an automated browser is shown: streamed into the pane, or as its own
 *  headed OS window. */
export type BrowserPresentation = 'screencast' | 'popout';

// The scope a caller with no scope of its own names: `dor` outside Dormouse,
// and the host's GUI sessions. Private: callers build session names through
// sessionForKey, never by hand.
const BARE_WALL_SCOPE = '1';

// A session name becomes a filesystem path (the daemon's socket dir), so both
// halves are held to the charset `dor agent-browser --key` enforces CLI-side: the key
// arrives over the control socket too, from clients that are not `dor`.
const UNSAFE_SESSION_CHARS = /[^A-Za-z0-9_-]/g;

/** Env var that overrides which agent-browser binary to run; shared so `dor agent-browser`
 * and the host key off the same name. */
export const AGENT_BROWSER_BIN_ENV = 'DORMOUSE_AGENT_BROWSER_BIN';

/** Default binary name, resolved on PATH when no override/explicit path is given. */
export const DEFAULT_AGENT_BROWSER_BIN = 'agent-browser';

/** The Playwright provider's counterparts: the `@playwright/cli` override env
 * var and the binary name resolved on PATH. */
export const PLAYWRIGHT_BIN_ENV = 'DORMOUSE_PLAYWRIGHT_BIN';
export const DEFAULT_PLAYWRIGHT_BIN = 'playwright-cli';

/*
 * What may be spawned as a browser provider's CLI
 * (docs/specs/security-local.md → "Spawned programs").
 *
 * `binaryPath` exists because the GUI host's `PATH` is often the login `PATH`
 * with no nvm/volta shims, so `dor agent-browser` / `dor playwright` resolve an absolute path in
 * the user's terminal and hand it along. That makes it an **exec channel**
 * rather than a hint: it crosses the webview boundary, it is persisted into a
 * pane's Lath params, and the host hands it back to `dor playwright`, so a compromised
 * webview realm and a hand-edited session file could otherwise choose what the
 * extension host, the Tauri sidecar, or `dor` spawns.
 *
 * The rule is therefore not "trust the caller" but "the caller may only pick
 * the provider's CLI": an absolute path whose file name is that CLI, the
 * operator's own override variable, or the bare name resolved on `PATH`.
 * Everything else is refused and the spawner falls through to its own
 * candidates.
 *
 * The same predicate runs in the webview — which validates persisted params
 * before they are ever sent — in the Node hosts, which validate again at the
 * spawn, and in `dor`.
 */

// The Windows PATH shims npm/vfox install alongside the POSIX executable.
// `spawnAndCapture` routes `.cmd`/`.bat` through cmd.exe, so those spellings
// are legitimate targets.
const PLAYWRIGHT_FILENAME_RE = /^playwright-cli(?:\.(?:cmd|bat|exe|com))?$/i;
const AGENT_BROWSER_FILENAME_RE = /^agent-browser(?:\.(?:cmd|bat|exe|com))?$/i;

// POSIX absolute or Windows drive-absolute. A relative path is refused
// outright: it would resolve against the spawner's cwd, which the caller does
// not know and must not be able to aim at. So is a UNC or device path.
const ABSOLUTE_RE = /^(?:\/|[A-Za-z]:[\\/])/;

/**
 * True for a path opening with two separators in either spelling: a UNC share
 * (`\\host\share`, `//host/share`) or a device path (`\\?\`, `\\.\`), which
 * Windows reaches on another machine or past its own path normalization;
 * even a `stat` of one reaches that machine. Also for the NT namespace's
 * `\??\`, in which libuv reads back a link to a device path it does not
 * rewrite as a drive or share path.
 */
export function isUncOrDevicePath(path: string): boolean {
  return /^(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(path);
}

/**
 * True for `\\wsl.localhost\<distro>\...`, the one UNC spelling that names this
 * machine: where `dor` translates a WSL caller's directory.
 */
export function isWslSharePath(path: string): boolean {
  return /^\\\\wsl\.localhost\\[^\\/]+(?:\\[^\\/]+)*\\?$/i.test(path) && !path.split('\\').includes('..');
}

/**
 * True when `candidate` may be spawned as agent-browser.
 *
 * `configuredPath` is the spawner's own `DORMOUSE_AGENT_BROWSER_BIN`, accepted
 * by exact match because the operator chose it deliberately; pass `undefined`
 * in the webview, which cannot read the host's environment.
 */
export function isAllowedAgentBrowserBinary(
  candidate: unknown,
  configuredPath?: string,
): candidate is string {
  return isAllowedBrowserBinary(candidate, configuredPath, DEFAULT_AGENT_BROWSER_BIN, AGENT_BROWSER_FILENAME_RE);
}

/** The same executable gate for the parallel Playwright provider, whose
 *  override is `DORMOUSE_PLAYWRIGHT_BIN`. */
export function isAllowedPlaywrightBinary(candidate: unknown, configuredPath?: string): candidate is string {
  return isAllowedBrowserBinary(candidate, configuredPath, DEFAULT_PLAYWRIGHT_BIN, PLAYWRIGHT_FILENAME_RE);
}

function isAllowedBrowserBinary(candidate: unknown, configuredPath: string | undefined, name: string, filename: RegExp): candidate is string {
  if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 4096) return false;
  // Control characters, C0, DEL and C1, have no place in a path and are how
  // one argument becomes two on the platforms that take a command string.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(candidate)) return false;
  if (configuredPath && candidate === configuredPath) return true;
  if (candidate === name) return true;
  if (isUncOrDevicePath(candidate) || !ABSOLUTE_RE.test(candidate)) return false;
  // A `..` step on either separator: a Windows host reads `/opt\..\x` as
  // rooted on the current drive, with `\` separating there too.
  if (candidate.split(/[\\/]/).includes('..')) return false;
  // The file name per each path form's own separators: a POSIX file name may
  // contain `\`, so only a drive path splits on it.
  const segments = candidate.split(candidate.startsWith('/') ? '/' : /[\\/]/);
  return filename.test(segments[segments.length - 1] ?? '');
}

/** What a provider's CLI command runs with: its native session, the project
 *  directory it runs in, and the executable. */
export interface BrowserBinding {
  session: string;
  cwd?: string;
  binaryPath?: string;
}

/** An agent-browser session name. `dor agent-browser --session` passes a user's raw name
 *  through, so anything goes but what agent-browser would read as an option or
 *  its socket directory as a path: the name lands after `--session` and in
 *  `<socket dir>/<session>.pid`, whose pid a relaunch signals. */
function isAgentBrowserSession(value: unknown): value is string {
  return typeof value === 'string' && /^(?!-)[^/\\\x00-\x1f\x7f-\x9f]{1,200}$/.test(value);
}

/** A Playwright session name: Dormouse mints these, and the CLI takes them
 *  as `--session=<name>`, so a strict charset costs nothing. */
function isPlaywrightSession(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(value);
}

/** One provider's row. The provider's id is also its `dor` command;
 *  `modes` are the
 *  persisted `renderMode` strings, which are also the public `render_mode` and
 *  `dormouse.yml` `render` values. */
interface BrowserProviderSpec {
  /** The provider's name in user-facing text. */
  label: string;
  modes: Readonly<Record<BrowserPresentation, string>>;
  /** The CLI's session flag, as argv, with the browser's mode when the
   *  CLI restates it on every command (`headed`, when known). */
  sessionArgs(session: string, headed?: boolean): string[];
  /** A session name the CLI reads as neither an option nor a path. */
  isSessionName(value: unknown): value is string;
  binEnv: string;
  defaultBin: string;
  installHint: string;
  isAllowedBinary(candidate: unknown, configuredPath?: string): candidate is string;
}

export const BROWSER_PROVIDERS = {
  'agent-browser': {
    label: 'agent-browser',
    modes: { screencast: 'agent-browser-screencast', popout: 'agent-browser-popout' },
    // It restates its launch options, a config's `headed` included, on every
    // command and relaunches a browser they no longer match.
    sessionArgs: (session: string, headed?: boolean) =>
      ['--session', session, ...(headed === undefined ? [] : ['--headed', String(headed)])],
    isSessionName: isAgentBrowserSession,
    binEnv: AGENT_BROWSER_BIN_ENV,
    defaultBin: DEFAULT_AGENT_BROWSER_BIN,
    installHint: 'npm i -g agent-browser',
    isAllowedBinary: isAllowedAgentBrowserBinary,
  },
  playwright: {
    label: 'playwright',
    modes: { screencast: 'playwright-screencast', popout: 'playwright-popout' },
    sessionArgs: (session: string) => [`--session=${session}`],
    isSessionName: isPlaywrightSession,
    binEnv: PLAYWRIGHT_BIN_ENV,
    defaultBin: DEFAULT_PLAYWRIGHT_BIN,
    installHint: 'npm i -g @playwright/cli',
    isAllowedBinary: isAllowedPlaywrightBinary,
  },
} as const satisfies Record<BrowserAutomationProvider, BrowserProviderSpec>;

/** Every provider, in the order the GUI lists them. */
export const BROWSER_PROVIDER_IDS = Object.keys(BROWSER_PROVIDERS) as BrowserAutomationProvider[];

/** An automated render mode: a provider's screencast or popout. */
export type AutomatedRenderMode = (typeof BROWSER_PROVIDERS)[BrowserAutomationProvider]['modes'][BrowserPresentation];

/** Every render mode a browser Surface can take: `iframe` is the embed,
 *  `webview` a native view the host places over the pane, neither driven by a
 *  provider. */
export type SurfaceRenderMode = 'iframe' | 'webview' | AutomatedRenderMode;

/** A render mode decoded: its provider and presentation, or one of the two
 *  undriven renderers. */
export type ParsedRenderMode =
  | { provider: BrowserAutomationProvider; presentation: BrowserPresentation; mode: AutomatedRenderMode }
  | { provider: null; presentation: 'iframe'; mode: 'iframe' }
  | { provider: null; presentation: 'webview'; mode: 'webview' };

const PARSED_MODES = new Map<string, ParsedRenderMode>([
  ...BROWSER_PROVIDER_IDS.flatMap((provider) =>
    (Object.keys(BROWSER_PROVIDERS[provider].modes) as BrowserPresentation[]).map((presentation) => {
      const mode = BROWSER_PROVIDERS[provider].modes[presentation];
      return [mode, { provider, presentation, mode }] as const;
    })),
  ['webview', { provider: null, presentation: 'webview', mode: 'webview' }],
]);
const EMBED: ParsedRenderMode = { provider: null, presentation: 'iframe', mode: 'iframe' };

/** Decode a render mode. Anything but an automated mode or `webview` —
 *  `iframe`, an absent one, or an unknown persisted string — is the embed. */
export function parseRenderMode(mode: unknown): ParsedRenderMode {
  return (typeof mode === 'string' && PARSED_MODES.get(mode)) || EMBED;
}

/** Whether `mode`'s renderer shows tabs: a provider's and the native
 *  webview do; the embed shows one page. */
export function renderModeHasTabs(mode: unknown): boolean {
  return parseRenderMode(mode).mode !== 'iframe';
}

/** The render mode showing `provider`'s browser as `presentation`. */
export function renderModeFor(provider: BrowserAutomationProvider, presentation: BrowserPresentation): AutomatedRenderMode {
  return BROWSER_PROVIDERS[provider].modes[presentation];
}

/** How long the webview waits for any browser request before its transport
 * gives up. The host bounds a launch to answer inside it, every transport
 * waits exactly this long (VS Code's `requestResponse`, the Tauri
 * `browser_request` command, the browser-dev harness), and `dor`'s bind waits
 * past it, since the host's answer can wait on one. */
export const BROWSER_REQUEST_TIMEOUT_MS = 40_000;

/** Env var that moves agent-browser's socket directory, where its daemon's
 * `<session>.pid` and `<session>.stream` live; the host reads its own. */
export const AGENT_BROWSER_SOCKET_DIR_ENV = 'AGENT_BROWSER_SOCKET_DIR';

const AGENT_BROWSER_IDLE_TIMEOUT_ENV = 'AGENT_BROWSER_IDLE_TIMEOUT_MS';

// A dead host cannot renew its browsers. Keep the daemon's own idle exit as
// the backstop even for launches that never make it as far as a pane.
export const AGENT_BROWSER_IDLE_MS = 60 * 60_000;

export function isManagedBrowserSession(session: string): boolean {
  return /^dormouse_[A-Za-z0-9_-]+_[A-Za-z0-9_-]+$/.test(session);
}
export function agentBrowserSpawnEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return { [AGENT_BROWSER_IDLE_TIMEOUT_ENV]: env[AGENT_BROWSER_IDLE_TIMEOUT_ENV] || String(AGENT_BROWSER_IDLE_MS) };
}

/** agent-browser's argv for `stream status --json`, whose output
 * {@link parseStreamPort} reads. */
export function streamStatusArgs(session: string, headed?: boolean): string[] {
  return [...BROWSER_PROVIDERS['agent-browser'].sessionArgs(session, headed), 'stream', 'status', '--json'];
}

/**
 * The stream WebSocket port `stream status --json` printed. The CLI wraps
 * payloads as either `{ port }` or `{ data: { port } }`; tolerate both, and
 * return undefined for anything malformed or not a TCP port.
 */
export function parseStreamPort(stdout: string): number | undefined {
  try {
    const parsed = JSON.parse(stdout) as { port?: unknown; data?: { port?: unknown } };
    const port = parsed.data?.port ?? parsed.port;
    return isTcpPort(port) ? port : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `value` is a TCP port number. */
export function isTcpPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535;
}

/** Whether `value` names a provider. */
export function isBrowserProvider(value: unknown): value is BrowserAutomationProvider {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(BROWSER_PROVIDERS, value);
}

/**
 * Managed, scoped browser session name, `dormouse_<scope>_<key>`, for either
 * provider: the host passes the Workspace's id, or the scope a bare Wall mints
 * for itself; `dormouse_1_<key>` is what a caller with no host — `dor` outside
 * Dormouse — names. The scope is what keeps one `--key default` per Workspace
 * from being one shared browser (`docs/specs/dor-browser.md` → Managed
 * identity).
 *
 * agent-browser takes only letters, digits, `-` and `_` in a session name
 * (from 0.41.1; it rejects a dot before starting anything), so `_` separates
 * the namespace. Shared by `dor` (--key outside Dormouse) and the lib host (key
 * and GUI sessions).
 */
export function sessionForKey(key: string, workspaceId?: string): string {
  const scope = workspaceId ? workspaceId.replace(UNSAFE_SESSION_CHARS, '-') : BARE_WALL_SCOPE;
  return `dormouse_${scope}_${key.replace(UNSAFE_SESSION_CHARS, '-')}`;
}
