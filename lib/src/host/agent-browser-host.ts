/**
 * The agent-browser provider beneath the shared browser host
 * (`browser-host.ts`; docs/specs/dor-browser.md → "Browser Host"):
 * imported by the VS Code extension host, bundled for the
 * standalone sidecar. What is genuinely agent-browser's lives here — its
 * per-session daemon and the state files it leaves beside its socket, the pid
 * kill a headed/headless relaunch needs, each operation's one fixed argv, and
 * the daemon's stream the host relays to its viewer socket. The host owns
 * everything the two providers share.
 *
 * Plain Node (child_process / fs / ws), so the same code runs on both hosts.
 */
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import { within } from '../lib/settle-within';
import { clipboardInput } from './browser-clipboard';
import { tcpAccepts } from './tcp-accepts';
// All external spawns go through dor-lib-common's spawnAndCapture, which owns the
// Windows recipe (cross-spawn for PATHEXT/.cmd, windowsHide, exit-vs-close). The
// GUI host needs it even for the absolute `binaryPath` dor agent-browser resolved.
import {
  BROWSER_PROVIDERS,
  agentBrowserSpawnEnv,
  AGENT_BROWSER_IDLE_MS,
  isManagedBrowserSession,
  isDirectory,
  resolveBinaryPath,
  parseStreamPort,
  spawnAndCapture,
  streamStatusArgs,
  AGENT_BROWSER_BIN_ENV,
  AGENT_BROWSER_SOCKET_DIR_ENV,
  DEFAULT_AGENT_BROWSER_BIN,
} from 'dor-lib-common';
import { WebSocket } from 'ws';
import { isAllowedAgentBrowserBinary } from '../lib/agent-browser-binary';
import { neutralBrowserCwd } from './browser-neutral-cwd';
import { parseAgentBrowserTabs, type AgentBrowserTab, type ListedTab } from '../lib/agent-browser-tab';
import { CAPTURE_JPEG_QUALITY, type BrowserResult, type ViewerBrowserInput, type ViewerInput, type ViewerState } from '../lib/platform/browser-automation';
import type { BrowserHostDeps, BrowserAct, BrowserProvider, LiveBrowser, ProviderBinding } from './browser-host';
import { CAPTURE_TIMEOUT_MS } from './browser-capture';
import { measuredViewport, type MeasuredViewport, type Upstream, type ViewerSink } from './browser-viewer';

const SESSION_ARGS = BROWSER_PROVIDERS['agent-browser'].sessionArgs;

// `tab`'s own verbs, which a tab id rendered after `tab` would run instead.
const TAB_VERBS = new Set(['new', 'close', 'list', 'keep']);

/** The agent-browser argv for an operation — rebuilt from its validated
 *  fields, so no caller token reaches the CLI as it came; null for a tab id
 *  that would read as one of `tab`'s verbs. */
function actArgv(act: BrowserAct): string[] | null {
  switch (act.op) {
    case 'navigate': return ['open', act.url];
    case 'history': return [act.dir];
    case 'tab':
      // The URL `parseBrowserRequest` let through is http(s): never an option.
      if (act.action === 'new') return ['tab', 'new', ...(act.url === undefined ? [] : [act.url])];
      if (TAB_VERBS.has(act.tabId)) return null;
      return act.action === 'select' ? ['tab', act.tabId] : ['tab', 'close', act.tabId];
    case 'viewport': return ['set', 'viewport', String(act.width), String(act.height), ...(act.dpr === undefined ? [] : [String(act.dpr)])];
  }
}

/** The browser-level CDP WebSocket `get cdp-url` printed, plain or JSON. */
function parseCdpUrl(stdout: string): string | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { data?: { result?: unknown }; result?: unknown; url?: unknown };
    const value = parsed.data?.result ?? parsed.result ?? parsed.url;
    if (typeof value === 'string' && value.startsWith('ws://')) return value;
  } catch {
    // Plain text is the common CLI output.
  }
  return trimmed.match(/ws:\/\/\S+/)?.[0] ?? null;
}

/** One CLI run's outcome. */
type CliResult = { exitCode: number; stdout: string; stderr: string };

function cliError(result: CliResult): string {
  return result.stderr.trim() || result.stdout.trim() || `agent-browser exited ${result.exitCode}`;
}

const STREAM_PORT_READ_ATTEMPTS = 4;
const STREAM_PORT_READ_DELAY_MS = 150;
const PORT_PROBE_TIMEOUT_MS = 500;
// A viewer's upstream dials — the daemon's stream, a headed window's CDP —
// and the `get cdp-url` before one, each end here at the latest.
const STREAM_CONNECT_TIMEOUT_MS = 5000;
const CDP_URL_TIMEOUT_MS = 10_000;
// A stream message above this size is a frame (a base64 JPEG); status, tabs
// and url are small — unless a long tab list or URL crosses it too.
const FRAME_THRESHOLD_BYTES = 16384;
const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface AgentBrowserProviderDeps {
  /** Optional diagnostic logger. */
  log?: (message: string) => void;
}

/**
 * A paste for the daemon's stream, which takes only key and mouse events: a
 * key down and up per character, a newline as Enter.
 */
function keyPairTextInputs(text: string): Extract<ViewerInput, { type: 'input_keyboard' }>[] {
  const messages: Extract<ViewerInput, { type: 'input_keyboard' }>[] = [];
  for (const ch of text) {
    if (ch === '\r') continue;
    if (ch === '\n') {
      messages.push({ type: 'input_keyboard', eventType: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, modifiers: 0 });
      messages.push({ type: 'input_keyboard', eventType: 'keyUp', key: 'Enter', code: 'Enter', text: '', windowsVirtualKeyCode: 13, modifiers: 0 });
    } else {
      messages.push({ type: 'input_keyboard', eventType: 'keyDown', key: ch, code: '', text: ch, windowsVirtualKeyCode: 0, modifiers: 0 });
      messages.push({ type: 'input_keyboard', eventType: 'keyUp', key: ch, code: '', text: '', windowsVirtualKeyCode: 0, modifiers: 0 });
    }
  }
  return messages;
}

/** The viewport's CSS size a stream frame shows, when its metadata is whole
 *  and trustworthy. Metadata wider than the frame's own image holds only where
 *  it names the window of the viewport in the stream's last `status`, as a
 *  capped frame's (`AGENT_BROWSER_STREAM_MAX_WIDTH`) and a narrow viewport's
 *  do; the frame the daemon sends while it takes a `screenshot` names the
 *  viewport in device pixels (rationale). */
function frameSize(metadata: { deviceWidth?: unknown; deviceHeight?: unknown } | undefined, jpeg: Uint8Array, reported: { viewportWidth?: number; viewportHeight?: number } | undefined): { width: number; height: number } | undefined {
  const width = metadata?.deviceWidth;
  const height = metadata?.deviceHeight;
  if (!(typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0)) return undefined;
  const imageWidth = jpegWidth(jpeg);
  if (imageWidth === undefined || width <= imageWidth + 1) return { width, height };
  const { viewportWidth, viewportHeight } = reported ?? {};
  // Chrome names one window for every narrow viewport: only the image tells
  // them apart, where the frame came before its own write's `status`.
  const ofReported = viewportWidth !== undefined && viewportHeight !== undefined && Math.abs(height - viewportHeight) <= 1
    && (Math.abs(width - viewportWidth) <= 1
      || (Math.abs(width - windowWidth(viewportWidth)) <= 1 && Math.abs(imageWidth - viewportWidth) <= 1));
  return ofReported ? { width: viewportWidth, height: viewportHeight } : undefined;
}

/** A JPEG's pixel width, from its frame header; undefined for anything else. */
function jpegWidth(jpeg: Uint8Array): number | undefined {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 9 <= jpeg.length && jpeg[i] === 0xff) {
    const marker = jpeg[i + 1];
    // SOF0–SOF15, less DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return (jpeg[i + 7] << 8) | jpeg[i + 8];
    i += 2 + ((jpeg[i + 2] << 8) | jpeg[i + 3]);
  }
  return undefined;
}

/** Chrome draws no window narrower than this, in CSS pixels: a narrower
 *  viewport is emulated at the left of a window this wide, which the daemon's
 *  frames show (docs/specs/dor-browser.md → "Viewer Socket"; rationale). */
const CHROME_MIN_WINDOW_WIDTH = 500;
const windowWidth = (viewportWidth: number) => Math.max(viewportWidth, CHROME_MIN_WINDOW_WIDTH);

// A frame's bulk is base64, whose alphabet has no `"` or `:`: these mark a
// control message large enough to pass for a frame.
const CONTROL_MARKERS = ['"type":"tabs"', '"type":"status"', '"type":"url"'];

/** A browser target that is one of its window's pages — never a DevTools
 *  window, a worker or a frame. */
function windowPage(info: unknown): { targetId: string; url: string; title?: unknown } | undefined {
  const t = info as { targetId?: unknown; type?: unknown; url?: unknown; title?: unknown } | null;
  if (!t || typeof t !== 'object' || typeof t.targetId !== 'string' || t.type !== 'page' || typeof t.url !== 'string') return undefined;
  return t.url.startsWith('devtools://') ? undefined : { targetId: t.targetId, url: t.url, title: t.title };
}

/** One of a headed window's pages, as its browser's CDP reports it. */
type WindowPage = { url: string; title: string | null };

/**
 * A headed window's tabs: its pages as the browser reports them, in the order
 * the daemon lists the tabs it tracks — Chrome's own target list follows no
 * strip order — then the rest as they opened, each named by the daemon's id
 * where it has one. The page shown is the active one, else the daemon's.
 */
function windowTabs(pages: ReadonlyMap<string, WindowPage>, listed: readonly ListedTab[], shown: string | undefined): AgentBrowserTab[] {
  const rank = (targetId: string) => {
    const at = listed.findIndex((tab) => tab.targetId === targetId);
    return at < 0 ? listed.length : at;
  };
  const active = shown ?? listed.find((tab) => tab.active)?.targetId;
  return [...pages.keys()].sort((a, b) => rank(a) - rank(b)).map((targetId) => ({
    tabId: listed.find((tab) => tab.targetId === targetId)?.tabId ?? targetId,
    ...pages.get(targetId)!,
    active: targetId === active,
  }));
}

/** Calls over a CDP `socket`: each answers its result, or undefined for an
 *  error or a closed socket; every event goes to `event`. */
function cdpCalls(socket: WebSocket, event: (method: string, params: Record<string, unknown> | undefined) => void = () => {}) {
  let nextId = 1;
  const replies = new Map<number, (result: unknown) => void>();
  socket.on('message', (data: Buffer) => {
    let message: { id?: unknown; method?: unknown; params?: Record<string, unknown>; result?: unknown } | null;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    // `null` parses, and reading a property of it throws in a socket handler.
    if (!message || typeof message !== 'object') return;
    if (typeof message.id === 'number') {
      replies.get(message.id)?.(message.result);
      replies.delete(message.id);
    } else if (typeof message.method === 'string') {
      event(message.method, message.params);
    }
  });
  socket.on('close', () => {
    for (const reply of replies.values()) reply(undefined);
    replies.clear();
  });
  /** One call to the browser, or to the page `sessionId` is attached to. */
  return (method: string, params?: Record<string, unknown>, sessionId?: string) => new Promise<unknown>((resolve) => {
    if (socket.readyState !== WebSocket.OPEN) {
      resolve(undefined);
      return;
    }
    const id = nextId++;
    replies.set(id, resolve);
    socket.send(JSON.stringify({ id, method, ...(params ? { params } : {}), ...(sessionId ? { sessionId } : {}) }));
  });
}

// Run in each of a headed window's pages until one answers: the shown page's
// viewport (`measuredViewport`), measured this often.
const MEASURE_SCRIPT = "document.visibilityState === 'visible' ? { width: innerWidth, height: innerHeight, dpr: devicePixelRatio } : null";
const MEASURE_INTERVAL_MS = 1000;

/** How long one action on the daemon's own socket may take, answer included. */
export const DAEMON_ACTION_TIMEOUT_MS = 2_000;
// The longest answer line read from the daemon's socket.
const DAEMON_ANSWER_MAX_BYTES = 65_536;
/** The screencast `screencast_start` asks for: what the daemon's stream sends
 *  itself (0.31.1: JPEG frames of the same size and weight). */
const SCREENCAST_START = { action: 'screencast_start', format: 'jpeg', quality: 80 } as const;

export function createAgentBrowserProvider(deps: AgentBrowserProviderDeps = {}): BrowserProvider<ProviderBinding> {
  const log = deps.log ?? (() => {});
  // The sessions this host last launched headed, whose mode every command
  // states (`sessionArgs`), or a config's `headed` would turn a headless
  // browser into a window. Any other session is headless: `dor` launches a
  // pane's browser so, and shutdown closes every headed one.
  const headedSessions = new Set<string>();

  // Preserve a bound executable, falling through on ENOENT if it went stale.
  // The host supplies the session's fresh-shell environment for every call.
  //
  // The one gate every spawn shares. `binaryPath` arrives from the webview
  // realm and from a pane's persisted Lath params, so an unchecked one is
  // arbitrary local execution in the extension host or the Tauri sidecar — the
  // exact escape the nonce CSP exists to prevent, and reachable without any user
  // interaction on the next launch. The request validation does not cover it:
  // every operation takes a `binaryPath` of its own. A refused path is dropped,
  // not fatal: the host's own candidates still run, so a stale or hostile value
  // degrades to "resolve it yourself" rather than to a broken surface.
  async function runWithBinaryFallback(
    b: ProviderBinding,
    args: string[],
    options: { timeoutMs?: number; cwd?: string } = {},
  ): Promise<CliResult> {
    const env = b.env ?? process.env;
    const configured = env[AGENT_BROWSER_BIN_ENV];
    let binaryPath = b.binaryPath;
    if (binaryPath !== undefined && !isAllowedAgentBrowserBinary(binaryPath, configured)) {
      log(`[agent-browser] refused a caller-supplied binary path that is not an agent-browser: ${JSON.stringify(binaryPath)}`);
      binaryPath = undefined;
    }
    const candidates = [...new Set([
      binaryPath,
      configured,
      DEFAULT_AGENT_BROWSER_BIN,
    ].filter((c): c is string => !!c))];

    // Never the host's own cwd, which the CLI would read project config from
    // and in VS Code can be a workspace folder.
    const given = { ...options, cwd: options.cwd ?? neutralBrowserCwd(), env: { ...env, ...agentBrowserSpawnEnv(env) } };
    let lastError = '';
    for (const candidate of candidates) {
      const binary = resolveBinaryPath(candidate, env);
      const result = binary === undefined ? undefined
        : await spawnAndCapture(binary, args, given);
      if (result?.ok) {
        return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
      }
      // Missing binary: record it and try the next candidate. Any other spawn
      // failure is real — surface it rather than masking it behind a fallback.
      if (result && result.error.code !== 'ENOENT') {
        log(`[agent-browser] spawn failed: ${result.error.message}`);
        return { exitCode: 1, stdout: '', stderr: result.error.message };
      }
      lastError = `'${binary ?? candidate}' was not found`;
      log(`[agent-browser] ${lastError}; trying next candidate`);
    }
    return { exitCode: 1, stdout: '', stderr: `agent-browser binary not found (${lastError})` };
  }

  function run(b: ProviderBinding, args: string[], options?: { timeoutMs?: number; cwd?: string }): Promise<CliResult> {
    return runWithBinaryFallback(b, [...SESSION_ARGS(b.session, headedSessions.has(b.session)), ...args], options);
  }

  // Read a session's stream WebSocket port via `stream status --json` — only
  // once `open` has returned, since any CLI verb starts a daemon to answer.
  // Right after it, the daemon may not have published the port yet; a single
  // read would then return undefined and leave the panel pinned to a stale
  // port. Retry briefly to close that window.
  async function readStreamPort(b: ProviderBinding, deadline: number): Promise<number | undefined> {
    for (let attempt = 0; attempt < STREAM_PORT_READ_ATTEMPTS; attempt++) {
      const result = await runWithBinaryFallback(b, streamStatusArgs(b.session, headedSessions.has(b.session)), { timeoutMs: Math.max(0, deadline - Date.now()) });
      if (result.exitCode === 0) {
        const port = parseStreamPort(result.stdout);
        if (port !== undefined) return port;
      }
      if (attempt < STREAM_PORT_READ_ATTEMPTS - 1) await delay(STREAM_PORT_READ_DELAY_MS);
    }
    return undefined;
  }

  // agent-browser keeps a long-lived per-session daemon whose headed/headless
  // mode is fixed at *its* launch. `close` only closes the browser, not the
  // daemon, and there is no CLI verb to stop it — so a `--headed`/headless
  // relaunch against a live daemon is silently ignored ("daemon already
  // running"), and pop-out/pop-in never actually switches mode. The daemon's pid
  // lives in `<state dir>/<session>.pid` (`agentBrowserStateDir`);
  // terminate it and wait for the process to exit so the next `open` spawns a
  // fresh daemon in the mode we ask for. Best-effort and cross-platform
  // (process.kill works on win/mac/linux).
  /** Where the CLI keeps its sockets and state files, by its own rule (0.31.1)
   *  read from its own environment: `AGENT_BROWSER_SOCKET_DIR`, else
   *  `$XDG_RUNTIME_DIR/agent-browser` (set in every systemd login session),
   *  else `~/.agent-browser`; under `namespaces/<name>/run` when
   *  `AGENT_BROWSER_NAMESPACE` is set. An empty variable is unset. */
  function agentBrowserStateDir(b: ProviderBinding): string {
    const env = b.env ?? process.env;
    // The home `os.homedir()` reads, from the CLI's own environment.
    const base = env[AGENT_BROWSER_SOCKET_DIR_ENV]
      || (env.XDG_RUNTIME_DIR ? path.join(env.XDG_RUNTIME_DIR, 'agent-browser') : '')
      || path.join((process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir(), '.agent-browser');
    const namespace = env.AGENT_BROWSER_NAMESPACE;
    return namespace ? path.join(base, 'namespaces', namespace, 'run') : base;
  }

  // The daemon's state files beside its socket: `<session>.pid` and
  // `<session>.stream` (the stream server's port, written as the daemon comes
  // up — ~100ms into a launch, long before the page loads). Neither is cleaned
  // up when the daemon is killed, so a reader must know which daemon wrote it.
  // One written before this boot describes no process now running: its pid
  // is whatever process has that number since, so it reads as absent.
  async function readStateNumber(b: ProviderBinding, ext: 'pid' | 'stream' | 'port'): Promise<number | undefined> {
    try {
      const file = path.join(agentBrowserStateDir(b), `${b.session}.${ext}`);
      const [stat, text] = await Promise.all([fs.stat(file), fs.readFile(file, 'utf8')]);
      // `os.uptime` is whole seconds on some platforms: a second's slack.
      if (stat.mtimeMs < Date.now() - os.uptime() * 1000 - 1000) return undefined;
      const value = Number(text.trim());
      return Number.isSafeInteger(value) && value > 0 && (ext === 'pid' || value <= 65535) ? value : undefined;
    } catch {
      return undefined; // absent (no daemon yet, custom dir, or an older CLI)
    }
  }

  function processAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false; // ESRCH (gone), or EPERM: not a daemon this user started
    }
  }

  /** The port `<session>.stream` names, when something accepts on it. */
  async function acceptingStreamPort(b: ProviderBinding): Promise<number | undefined> {
    const port = await readStateNumber(b, 'stream');
    return port !== undefined && await tcpAccepts('127.0.0.1', port, PORT_PROBE_TIMEOUT_MS) ? port : undefined;
  }

  /**
   * The session's daemon as its state files prove it: a pid file from this
   * boot naming a live process, beside a stream port that accepts. The one
   * proof the host acts on — to signal a pid, to run a verb, to capture — since
   * a pid file alone may name any process, and any verb run with no daemon up
   * starts one to answer.
   */
  async function liveDaemon(b: ProviderBinding): Promise<{ pid: number; stream: number } | undefined> {
    const pid = await readStateNumber(b, 'pid');
    if (pid === undefined || !processAlive(pid)) return undefined;
    const stream = await acceptingStreamPort(b);
    return stream === undefined ? undefined : { pid, stream };
  }

  /**
   * One CLI call on a live browser, refused unless `liveDaemon` proves the
   * session's daemon up: only a launch's own steps may start one
   * (docs/specs/dor-browser.md → "agent-browser"). A session in a socket
   * directory the host does not share has no state files here, so it is
   * refused too. The CLI is killed at the capture's bound unless the caller
   * names one: past its own 25 s action timeout, so only a wedged daemon or
   * CLI reaches it, and its failure frees whatever waits on the call.
   */
  async function drive(b: ProviderBinding, args: string[], options?: { timeoutMs?: number }): Promise<CliResult> {
    if (!await liveDaemon(b)) throw new Error(`agent-browser session '${b.session}' is not running`);
    return run(b, args, { timeoutMs: options?.timeoutMs ?? CAPTURE_TIMEOUT_MS });
  }

  /** The browser's CDP endpoint, as `get cdp-url` run `via` names it — only
   *  ever on loopback. */
  async function askCdpEndpoint(b: ProviderBinding, via: typeof run): Promise<string | undefined> {
    const result = await via(b, ['get', 'cdp-url'], { timeoutMs: CDP_URL_TIMEOUT_MS });
    const url = result.exitCode === 0 ? parseCdpUrl(result.stdout) : null;
    if (!url) {
      log(`[agent-browser] no CDP endpoint for ${b.session}: ${cliError(result)}`);
      return undefined;
    }
    // The browser's own endpoint, and only ever on loopback.
    if (!/^ws:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url)) {
      log(`[agent-browser] refused a CDP endpoint off loopback: ${url}`);
      return undefined;
    }
    return url;
  }

  // `daemonAction`'s refusal when the session's daemon is gone or replaced.
  const NOT_LIVE_DAEMON = 'not the live daemon of this stream';

  // Only manage our own namespace. A raw session can belong to another
  // application. A viewer can disappear for hours while its Surface is parked.
  const retained = new Map<string, { binding: ProviderBinding; stream: number }>();
  let renewing: ReturnType<typeof setInterval> | undefined;
  let shuttingDown = false;
  // An attach or a viewer can finish dialing a stream shutdown already saw.
  const closingStreams = new Map<string, number>();
  async function closeManaged(binding: ProviderBinding, stream: number): Promise<void> {
    if (closingStreams.get(binding.session) === stream) return;
    closingStreams.set(binding.session, stream);
    const reason = await daemonAction(binding, stream, { action: 'close' });
    if (reason) log(`[agent-browser] closing ${binding.session}: ${reason}`);
  }

  function retain(binding: ProviderBinding, stream: number): void | Promise<void> {
    if (!isManagedBrowserSession(binding.session) || headedSessions.has(binding.session)) return;
    if (shuttingDown) return closeManaged(binding, stream);
    retained.set(binding.session, { binding, stream });
    renewing ??= setInterval(() => {
      for (const { binding, stream } of retained.values()) {
        // A user-set timeout (including zero) takes precedence over renewal.
        if ((binding.env ?? process.env).AGENT_BROWSER_IDLE_TIMEOUT_MS) continue;
        void daemonAction(binding, stream, { action: 'stream_status' }).then((reason) => {
          if (!reason) return;
          log(`[agent-browser] renewing ${binding.session}: ${reason}`);
          // Its daemon ended without a release (`dor agent-browser close`, a
          // crash), so nothing is left to renew. A newer daemon the session
          // was retained for meanwhile keeps its entry.
          if (reason === NOT_LIVE_DAEMON && retained.get(binding.session)?.stream === stream) forget(binding.session);
        }, log);
      }
    }, AGENT_BROWSER_IDLE_MS / 3);
    renewing.unref?.();
  }

  function forget(session: string): void {
    retained.delete(session);
    if (!retained.size) {
      clearInterval(renewing);
      renewing = undefined;
    }
  }

  // Each session's browser CDP endpoint, beside the stream port of the daemon
  // that named it: once a headed window has closed, any CLI verb run for its
  // browser opens a blank one (rationale), so a later observer of the same
  // daemon asks it nothing.
  const cdpEndpoints = new Map<string, { stream: number; url: string }>();

  // Per session, outliving each viewer socket on it: the active tab its
  // streams last reported, the one its screencast was last rebound for, how
  // many headless streams watch, the rebinds queued in order, and the last
  // outcome, for diagnostics.
  type ScreencastState = {
    active?: string;
    reboundFor?: string;
    streams: number;
    queue: Promise<void>;
    rebinds: number;
    refusals: number;
    last?: { reason: string; outcome: string; at: string };
    warned: Set<string>;
  };
  const screencasts = new Map<string, ScreencastState>();
  const screencastOf = (session: string): ScreencastState => {
    let state = screencasts.get(session);
    if (!state) screencasts.set(session, state = { streams: 0, queue: Promise.resolve(), rebinds: 0, refusals: 0, warned: new Set() });
    return state;
  };

  /**
   * One action on the session's daemon over its own socket, beside the state
   * files `liveDaemon` proves it by and only for the daemon streaming on
   * `stream`: a newline-delimited JSON request and one answer line, bounded.
   * Neither a screencast command nor a renewal or shutdown can spawn a
   * replacement daemon. Anything but a `success: true`
   * answer — no daemon, no endpoint, an error, a timeout, an
   * action a later agent-browser renamed — is a refusal, with its reason.
   */
  async function daemonAction(b: ProviderBinding, stream: number, request: Record<string, unknown>): Promise<string | undefined> {
    if ((await liveDaemon(b))?.stream !== stream) return NOT_LIVE_DAEMON;
    // Windows daemons publish their actual TCP port; do not guess the CLI's
    // version-dependent fallback hash when that endpoint is absent or stale.
    const port = process.platform === 'win32' ? await readStateNumber(b, 'port') : undefined;
    if (process.platform === 'win32' && port === undefined) return 'no valid daemon port';
    const file = path.join(agentBrowserStateDir(b), `${b.session}.sock`);
    return new Promise<string | undefined>((resolve) => {
      let answer = '';
      const socket = port === undefined ? net.connect(file) : net.connect({ host: '127.0.0.1', port });
      const settle = (refusal: string | undefined) => { socket.destroy(); resolve(refusal); };
      socket.setTimeout(DAEMON_ACTION_TIMEOUT_MS, () => settle('no answer in time'));
      socket.once('error', (error) => settle(error.message));
      socket.once('close', () => settle('closed without an answer'));
      socket.on('data', (data: Buffer) => {
        answer += data.toString();
        const end = answer.indexOf('\n');
        if (end < 0) {
          if (answer.length > DAEMON_ANSWER_MAX_BYTES) settle('answer too long');
          return;
        }
        let parsed: { success?: unknown; error?: unknown } | null;
        try {
          parsed = JSON.parse(answer.slice(0, end));
        } catch {
          settle('unreadable answer');
          return;
        }
        if (!parsed || typeof parsed !== 'object') {
          settle('unreadable answer');
          return;
        }
        settle(parsed.success === true ? undefined : typeof parsed.error === 'string' ? parsed.error : 'refused');
      });
      socket.write(`${JSON.stringify({ id: `dormouse-${randomUUID()}`, ...request })}\n`);
    });
  }

  /**
   * agent-browser's daemon rebinds its screencast only on a switch someone
   * asks for (`tab tN`); a tab it makes active by itself — a popup it reports
   * active, the tab left when the active one closes — leaves the stream on
   * the old page, while the page may still paint now and then, so frames
   * prove nothing. A new stream client does not rebind it either. Restarting
   * the screencast (`screencast_stop`, which may answer that none runs, then
   * `screencast_start`) binds it to the active tab and never changes which
   * tab that is, so it races no agent's own switches (all measured against
   * 0.31.1). Rebinds run in order per browser; one refused leaves the stream
   * as it was.
   */
  function rebindScreencast(b: ProviderBinding, stream: number, reason: string): void {
    const state = screencastOf(b.session);
    state.queue = state.queue.then(async () => {
      await daemonAction(b, stream, { action: 'screencast_stop' });
      record(b, state, reason, await daemonAction(b, stream, SCREENCAST_START));
    });
  }

  /** The browser's last headless stream closed: an explicit screencast keeps
   *  capturing with no client (0.31.1), so it stops. */
  function stopScreencast(b: ProviderBinding, stream: number): void {
    const state = screencastOf(b.session);
    state.queue = state.queue.then(async () => {
      const refusal = await daemonAction(b, stream, { action: 'screencast_stop' });
      // None running is the stop it wanted.
      record(b, state, 'last viewer closed', refusal === 'No screencast active' ? undefined : refusal);
    });
  }

  function record(b: ProviderBinding, state: ScreencastState, reason: string, refusal: string | undefined): void {
    state.rebinds += 1;
    if (refusal !== undefined) state.refusals += 1;
    state.last = { reason, outcome: refusal === undefined ? 'done' : `refused: ${refusal}`, at: new Date().toISOString() };
    if (refusal !== undefined && !state.warned.has(refusal)) {
      state.warned.add(refusal);
      log(`[agent-browser] the daemon of ${b.session} refused a screencast action (${reason}): ${refusal}`);
    }
  }

  /**
   * A headless stream's report of the active tab: a change from what this
   * stream saw before, to a tab the screencast was not already rebound for,
   * rebinds it — once per change per browser, however many streams report
   * it, each a little apart.
   */
  function followActiveTab(b: ProviderBinding, stream: number, before: string | undefined, active: string, headed: boolean): void {
    const state = screencastOf(b.session);
    state.active = active;
    if (headed) return;
    if (state.reboundFor === undefined || before === undefined) {
      state.reboundFor ??= active;
      return;
    }
    if (before === active || state.reboundFor === active) return;
    state.reboundFor = active;
    rebindScreencast(b, stream, `the daemon made ${active} active`);
  }

  /** Count a headless stream of the browser open — the first rebinds its
   *  screencast, whatever changed while none watched — returning its close. */
  function screencastWatched(b: ProviderBinding, stream: number): () => void {
    // Its own state, which a launch's `release` may have replaced by then.
    const state = screencastOf(b.session);
    state.streams += 1;
    if (state.streams === 1) {
      state.reboundFor = undefined;
      rebindScreencast(b, stream, 'a viewer connected');
    }
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      state.streams -= 1;
      if (state.streams > 0 || screencasts.get(b.session) !== state) return;
      state.reboundFor = undefined;
      stopScreencast(b, stream);
    };
  }

  /** The CDP endpoint of the browser the daemon streaming on `stream` runs,
   *  asked of that daemon once. */
  async function cdpEndpoint(b: ProviderBinding, stream: number): Promise<string | undefined> {
    const known = cdpEndpoints.get(b.session);
    if (known?.stream === stream) return known.url;
    const url = await askCdpEndpoint(b, drive);
    if (url) cdpEndpoints.set(b.session, { stream, url });
    return url;
  }

  /** One call to the session's browser over a connection of its own, for a
   *  launch's own steps once `open` has brought the daemon up. */
  async function browserCall(b: ProviderBinding, method: string, params?: Record<string, unknown>): Promise<unknown> {
    const url = await askCdpEndpoint(b, run);
    if (!url) throw new Error(`agent-browser session '${b.session}' has no CDP endpoint`);
    const socket = new WebSocket(url, { handshakeTimeout: STREAM_CONNECT_TIMEOUT_MS, perMessageDeflate: false });
    try {
      await new Promise((resolve, reject) => {
        socket.once('open', resolve);
        // Kept for the socket's life: a later error must not go unhandled.
        socket.on('error', reject);
      });
      return await cdpCalls(socket)(method, params);
    } finally {
      socket.close();
    }
  }

  /** Terminate `session`'s daemon `pid`, proven live by the caller, and wait
   *  for it to exit. */
  async function killDaemon(session: string, pid: number): Promise<void> {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      return; // ESRCH: already dead
    }
    // Wait for the process to actually exit (signal 0 throws once it's gone), so
    // the relaunch doesn't race a daemon that's still shutting down.
    for (let i = 0; i < 40; i++) {
      if (!processAlive(pid)) {
        log(`[ab-relaunch] daemon ${pid} for ${session} exited after ${i * 50}ms`);
        return;
      }
      await delay(50);
    }
    log(`[ab-relaunch] daemon ${pid} for ${session} still alive after 2s; SIGKILL`);
    try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
  }


  async function evaluatePage(b: ProviderBinding, script: string): Promise<unknown> {
    const result = await drive(b, ['eval', script, '--json']);
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `eval exited ${result.exitCode}`);
    let envelope: { success?: boolean; data?: { result?: unknown }; error?: unknown };
    try {
      envelope = JSON.parse(result.stdout);
    } catch {
      throw new Error('could not parse eval output');
    }
    if (envelope.success === false) throw new Error(typeof envelope.error === 'string' ? envelope.error : 'eval failed');
    return envelope.data?.result;
  }

  return {
    pollMs: 100,

    bind: (binding) => binding,

    // One socket directory per host, so the session names the daemon.
    identity: (b) => b.session,

    describe: (b) => b,

    // The daemon as its state files describe it — a CLI verb would start one
    // to answer. One up but not streaming is left alone: relaunching would
    // compete with it.
    async find(b) {
      const live = await liveDaemon(b);
      if (live) return { stream: live.stream };
      const pid = await readStateNumber(b, 'pid');
      if (pid !== undefined && processAlive(pid)) throw new Error(`agent-browser session '${b.session}' is not streaming`);
      return { gone: `agent-browser session '${b.session}' is not running`, named: pid !== undefined };
    },

    // Close the browser, then fully stop the daemon so a relaunch isn't ignored
    // as "daemon already running" (a no-op without a daemon: `close` starts
    // none). Only a pid proven to be the daemon is signalled — named by a pid
    // file from this boot, alive, beside a stream port that accepts, checked
    // before `close` — since a pid file alone may name any process. Answers
    // that pid, live or not, so `probe` tells the replacement from the state
    // files the old daemon left.
    async stop(b, timeoutMs) {
      const pid = await readStateNumber(b, 'pid');
      const proven = await liveDaemon(b);
      await run(b, ['close'], { timeoutMs });
      if (proven) await killDaemon(b.session, proven.pid);
      return pid;
    },

    // `open` returns when the page's `load` event fires — up to the CLI's
    // action timeout (25s in 0.31.1), after which it exits non-zero with the
    // browser live on the page — and every other daemon command queues behind
    // it. Run in the project directory, for the config a `dor agent-browser` there read.
    async open(b, url, headed) {
      // A binding's directory, which only that `dor` names, so agent-browser
      // reads its `./agent-browser.json`, while that directory still exists.
      const cwd = b.cwd !== undefined && isDirectory(b.cwd) ? b.cwd : undefined;
      if (headed) headedSessions.add(b.session);
      else headedSessions.delete(b.session);
      const result = await run(b, ['open', url ?? 'about:blank'], { cwd });
      log(`[ab-relaunch] open session=${b.session} exit=${result.exitCode}${result.stderr.trim() ? ` stderr=${result.stderr.trim()}` : ''}`);
      return { exitCode: result.exitCode, stderr: result.stderr };
    },

    // Up once the *daemon* is: its pid file names a pid other than the one a
    // relaunch just killed, and its stream file a port that accepts. The stream
    // serves status/tabs/frames while `open` still waits on the page. Once
    // `open` has returned, a non-zero exit with the daemon up is a page still
    // loading, not a failed launch — without a pid file (an older CLI) the exit
    // code is all there is.
    async probe(b, { replaced, opened, deadline }): Promise<LiveBrowser | { failed: string } | undefined> {
      const pid = await readStateNumber(b, 'pid');
      const daemonUp = pid !== undefined && pid !== replaced;
      if (opened) {
        if (opened.exitCode !== 0 && !daemonUp) return { failed: opened.stderr.trim() || `agent-browser open exited ${opened.exitCode}` };
        const port = await readStreamPort(b, deadline);
        return port !== undefined ? { stream: port } : { failed: 'agent-browser published no stream port' };
      }
      if (!daemonUp) return undefined;
      const port = await acceptingStreamPort(b);
      return port !== undefined ? { stream: port } : undefined;
    },

    async close(b, timeoutMs) {
      const result = await run(b, ['close'], { timeoutMs });
      headedSessions.delete(b.session);
      if (result.exitCode !== 0) throw new Error(cliError(result));
    },

    // The browser's own pages, over its CDP: `tab list` leaves out the
    // `chrome://newtab/` page every launch opens beside its own (rationale).
    // A page closed this way leaves `tab list` too.
    async listTabs(b) {
      const listed = await browserCall(b, 'Target.getTargets') as { targetInfos?: unknown } | undefined;
      const infos: unknown[] = Array.isArray(listed?.targetInfos) ? listed.targetInfos : [];
      return infos.map(windowPage).filter((page) => page !== undefined).map(({ targetId, url }) => ({ tabId: targetId, url }));
    },

    async closeTab(b, tabId) {
      await browserCall(b, 'Target.closeTarget', { targetId: tabId });
    },

    // By the daemon's own id: `tab list` names its tabs in strip order.
    async selectTab(b, index) {
      const listed = await drive(b, ['tab', 'list', '--json']);
      const tabId = parseAgentBrowserTabs((JSON.parse(listed.stdout) as { data?: { tabs?: unknown } }).data?.tabs)[index]?.tabId;
      const selected = tabId === undefined ? undefined : await drive(b, ['tab', tabId]);
      if (selected?.exitCode !== 0) throw new Error(selected ? cliError(selected) : `no tab ${index} to select`);
    },

    async act(b, act): Promise<BrowserResult> {
      // agent-browser's omitted scale defaults to 1, so read and pass the
      // current ratio when a size-only request promises to preserve it.
      const measured = act.op === 'viewport' && act.dpr === undefined
        ? await evaluatePage(b, 'devicePixelRatio') : undefined;
      if (measured !== undefined && (typeof measured !== 'number' || !Number.isFinite(measured) || measured <= 0)) throw new Error('the browser did not report a DPR');
      const argv = actArgv(act.op === 'viewport' && act.dpr === undefined && typeof measured === 'number' ? { ...act, dpr: measured } : act);
      if (!argv) return { ok: false, error: 'invalid tab operation' };
      const result = await drive(b, argv);
      return result.exitCode === 0 ? { ok: true } : { ok: false, error: cliError(result) };
    },

    // eval --json envelope: { success, data: { result }, error }.
    evaluate: evaluatePage,

    // agent-browser's `screenshot` honors the session's viewport/DPR, unlike
    // the CSS-resolution screencast, and writes the frame where it is told.
    async screenshot(b, file) {
      const out = await file();
      const args = ['screenshot', out, '--screenshot-format', 'jpeg', '--screenshot-quality', String(CAPTURE_JPEG_QUALITY)];
      const result = await drive(b, args, { timeoutMs: CAPTURE_TIMEOUT_MS });
      if (result.exitCode !== 0) {
        log(`[agent-browser] screenshot failed (exit ${result.exitCode}): ${cliError(result)}`);
        throw new Error(result.stderr.trim() || `screenshot exited ${result.exitCode}`);
      }
      return { path: out };
    },

    view: (b, port, { headed, writeClipboardText }, sink) => viewStream(b, port, headed, sink, writeClipboardText),

    retain,
    async shutdown() {
      shuttingDown = true;
      clearInterval(renewing);
      // Check the original stream again: a different daemon may have taken
      // the name since the pane last had a viewer.
      const closing = [...retained.values()];
      retained.clear();
      await Promise.all(closing.map(({ binding, stream }) => closeManaged(binding, stream)));
    },

    // A launch or close replaces the daemon, whose tab ids start over.
    async release(b) {
      forget(b.session);
      screencasts.delete(b.session);
    },

    async dispose() {
      screencasts.clear();
    },

    diagnostics(b) {
      const state = screencasts.get(b.session);
      return state ? { screencast: { streams: state.streams, active: state.active ?? null, reboundFor: state.reboundFor ?? null, actions: state.rebinds, refusals: state.refusals, last: state.last ?? null } } : {};
    },
  };

  /**
   * The daemon's stream at `port`, relayed to one viewer socket. The daemon
   * re-sends its current frame and tab list ~20 times a second whether or not
   * they changed, so each is compared raw against the last and dropped when
   * equal. A frame that differs only in its metadata's timestamp is dropped
   * too: each crisp capture makes the daemon broadcast the page again under a
   * new timestamp, which passed on would pulse the next capture, round and
   * round. Only a changed image or size is decoded once and passed on. A
   * headed viewer gets no frames: its window is followed over the browser's
   * CDP (`observeWindow`) — its tabs, which the stream refreshes only when a
   * CLI command completes, and its viewport.
   *
   * `port` is the one `dor agent-browser` read after its command, or a launch or attach
   * answered: it is only ever dialed on loopback, only the stream's own
   * messages come back from it, and only validated input goes to it. The
   * host captures the browser only when its own state files prove that port
   * the session's live daemon (`liveDaemon`); a daemon in a socket directory
   * it does not share is watched, never captured, and that directory never
   * read.
   */
  async function viewStream(b: ProviderBinding, port: number, headed: boolean, sink: ViewerSink, writeClipboardText: BrowserHostDeps['writeClipboardText']): Promise<Upstream> {
    const capturable = (await liveDaemon(b))?.stream === port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { handshakeTimeout: STREAM_CONNECT_TIMEOUT_MS, perMessageDeflate: false });
    let opened = false;
    let closing = false;
    let observer: { close(): void } | null = null;
    const forward = (message: ViewerBrowserInput) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const clipboard = clipboardInput({
      writeClipboardText, log,
      forward(message) {
        // Older streams without target ids and watch-only sessions still take
        // text the only way the daemon's stream accepts it.
        if (message.type === 'input_text') for (const key of keyPairTextInputs(message.text)) forward(key);
        else forward(message);
      },
      async connect(targetId, signal) {
        const url = await cdpEndpoint(b, port);
        if (!url || signal.aborted) return;
        const client = new WebSocket(url, { handshakeTimeout: STREAM_CONNECT_TIMEOUT_MS, perMessageDeflate: false });
        signal.addEventListener('abort', () => client.close(), { once: true });
        client.on('error', () => client.terminate());
        const call = cdpCalls(client);
        const connected = await new Promise<boolean>((resolve) => {
          client.once('open', () => resolve(true));
          client.once('close', () => resolve(false));
        });
        if (!connected) return;
        const answer = await within(call('Target.attachToTarget', { targetId, flatten: true }), STREAM_CONNECT_TIMEOUT_MS, 'clipboard attach');
        const session = (answer as { sessionId?: unknown })?.sessionId;
        if (typeof session !== 'string') { client.close(); return; }
        return (method, params) => call(method, params, session);
      },
    });
    let lastFrame: Buffer | undefined;
    // The last frame passed on: its base64 image and metadata size.
    let lastImage: { data: string; width: unknown; height: unknown } | undefined;
    // The last frame, while its size is untrustworthy: its `status` may follow it.
    let unsized: { metadata: Parameters<typeof frameSize>[0]; jpeg: Uint8Array } | undefined;
    // The active tab this stream last reported, from the browser's last known.
    let streamActive = screencasts.get(b.session)?.active;
    // A headed window has no screencast; `daemonAction` proves the daemon.
    const rebinds = !headed;
    let unwatch: (() => void) | undefined;
    // The stream's raw `status` and `tabs` last seen, dropped unparsed when re-sent.
    const lastState = new Map<string, string>();
    // Every state message re-renders the pane: only a change goes on.
    const sent = new Map<ViewerState['type'], string>();
    const send = (message: ViewerState) => {
      const json = JSON.stringify(message);
      if (sent.get(message.type) === json) return;
      sent.set(message.type, json);
      sink.state(message);
    };
    // The stream's status names the daemon's configured viewport, which a
    // headed window does not follow: the window's own, as its page reports
    // it, replaces it.
    let status: Extract<ViewerState, { type: 'status' }> | undefined;
    let windowViewport: MeasuredViewport | undefined;
    // The daemon's tab list; a headed window's tabs (`windowTabs`) once the
    // observer has listed its pages and the one it shows.
    let listed: ListedTab[] = [];
    let windowPages: ReadonlyMap<string, WindowPage> | undefined;
    let shownPage: string | undefined;
    const stripped = () => listed.map(({ targetId: _, ...tab }) => tab);
    const sendWindowTabs = () => send({ type: 'tabs', tabs: windowPages ? windowTabs(windowPages, listed, shownPage) : stripped() });
    /** The size of a frame, which, once known, sync-to-pane judges by: the
     *  daemon's frames follow its `set viewport` exactly (rationale). */
    const judge = (metadata: Parameters<typeof frameSize>[0], jpeg: Uint8Array) => {
      const size = frameSize(metadata, jpeg, status);
      unsized = size ? undefined : { metadata, jpeg };
      if (size) sink.viewport(size, performance.now());
      return size;
    };
    const sendStatus = () => { if (status) send({ ...status, ...windowViewport }); };
    socket.on('error', (error) => log(`[agent-browser] stream error: ${error.message}`));
    const open = new Promise<void>((resolve, reject) => {
      socket.once('open', () => {
        opened = true;
        resolve();
      });
      socket.on('close', () => {
        clipboard.follow(undefined);
        unwatch?.();
        observer?.close();
        if (!opened) reject(new Error(`no agent-browser stream answers on port ${port}`));
        else if (!closing) sink.gone();
      });
    });
    socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) return;
      // A re-broadcast frame is dropped before it is parsed.
      const large = data.length > FRAME_THRESHOLD_BYTES && !CONTROL_MARKERS.some((marker) => data.includes(marker));
      if (large && (headed || lastFrame?.equals(data))) return;
      const text = data.toString();
      let message: { type?: unknown; data?: unknown; metadata?: { deviceWidth?: unknown; deviceHeight?: unknown }; connected?: unknown; screencasting?: unknown; viewportWidth?: unknown; viewportHeight?: unknown; tabs?: unknown; url?: unknown };
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'frame' && typeof message.data === 'string') {
        if (headed || lastFrame?.equals(data)) return;
        lastFrame = data;
        const width = message.metadata?.deviceWidth;
        const height = message.metadata?.deviceHeight;
        if (lastImage && lastImage.data === message.data && lastImage.width === width && lastImage.height === height) return;
        lastImage = { data: message.data, width, height };
        const jpeg = Buffer.from(message.data, 'base64');
        // A frame whose size is untrustworthy paints at the last one known.
        const size = judge(message.metadata, jpeg);
        sink.frame(jpeg, size, size && windowWidth(size.width));
        return;
      }
      if (message.type === 'url') {
        // A commit edge, never deduplicated: a reload commits the same URL.
        if (typeof message.url === 'string') {
          clipboard.navigated();
          sink.state({ type: 'url', url: message.url });
        }
        return;
      }
      if (message.type !== 'status' && message.type !== 'tabs') return;
      if (lastState.get(message.type) === text) return;
      lastState.set(message.type, text);
      if (message.type === 'tabs') {
        if (!Array.isArray(message.tabs)) return;
        listed = parseAgentBrowserTabs(message.tabs);
        // The stream's list goes on whenever its raw text changed, never held
        // back by `send`: a `url` clears the active title until a `tabs` restates it.
        if (headed) sendWindowTabs();
        else sink.state({ type: 'tabs', tabs: stripped() });
        // The daemon's tab ids (`t1`, `t2`, …) are never reused while it runs.
        const shown = listed.find((tab) => tab.active);
        if (!headed && capturable && !closing) clipboard.follow(shown?.targetId);
        const active = shown?.tabId;
        if (active !== undefined && !closing) {
          sink.shown(active);
          followActiveTab(b, port, streamActive, active, !rebinds);
          streamActive = active;
        }
        return;
      }
      status = {
        type: 'status',
        connected: message.connected === true,
        screencasting: message.screencasting === true,
        ...(typeof message.viewportWidth === 'number' ? { viewportWidth: message.viewportWidth } : {}),
        ...(typeof message.viewportHeight === 'number' ? { viewportHeight: message.viewportHeight } : {}),
      };
      sendStatus();
      if (unsized) judge(unsized.metadata, unsized.jpeg);
    });
    await open;
    if (rebinds) unwatch = screencastWatched(b, port);
    if (headed) {
      observer = observeWindow(b, port, sink, {
        pages: (pages) => {
          windowPages = pages;
          sendWindowTabs();
        },
        measured: (measured, targetId) => {
          windowViewport = measured;
          sendStatus();
          if (shownPage === targetId) return;
          shownPage = targetId;
          sendWindowTabs();
        },
      });
    }
    return {
      capturable,
      input: clipboard.input,
      close() {
        closing = true;
        clipboard.follow(undefined);
        unwatch?.();
        observer?.close();
        socket.close();
      },
    };
  }

  /**
   * Follow a headed window over its browser's CDP: each page target's URL and
   * title as it is created or changes (`watch.pages`), listed whole first;
   * how many pages it has, DevTools' aside, which the host reads as the
   * window closing once none is left (`ViewerSink.pages`); and each second,
   * the page shown and its viewport and device pixel ratio (`watch.measured`).
   * The CDP socket stays in the host.
   */
  function observeWindow(b: ProviderBinding, stream: number, sink: ViewerSink, watch: {
    pages(pages: ReadonlyMap<string, WindowPage>): void;
    measured(viewport: MeasuredViewport, targetId: string): void;
  }): { close(): void } {
    let closed = false;
    let cdp: WebSocket | null = null;
    let measuring: ReturnType<typeof setTimeout> | undefined;
    void cdpEndpoint(b, stream).then((url) => {
      if (closed || !url) return;
      const socket = cdp = new WebSocket(url, { handshakeTimeout: STREAM_CONNECT_TIMEOUT_MS, perMessageDeflate: false });

      // The window's pages by target id, in the order they were seen, and
      // the session each is measured on once attached. Reported only once
      // listed whole.
      const pages = new Map<string, WindowPage>();
      const sessions = new Map<string, string>();
      let listed = false;
      const report = () => {
        if (!listed) return;
        sink.pages(pages.size);
        watch.pages(pages);
      };
      const track = (info: unknown) => {
        const target = windowPage(info);
        if (target) pages.set(target.targetId, { url: target.url, title: typeof target.title === 'string' ? target.title : null });
      };
      const call = cdpCalls(socket, (method, params) => {
        if (method === 'Target.targetCreated' || method === 'Target.targetInfoChanged') track(params?.targetInfo);
        else if (method === 'Target.targetDestroyed' && typeof params?.targetId === 'string') {
          pages.delete(params.targetId);
          sessions.delete(params.targetId);
        } else return;
        report();
      });

      // The first page shown — a background tab may keep its old size.
      const measure = async () => {
        for (const targetId of [...pages.keys()]) {
          const attached = sessions.get(targetId) ?? (await call('Target.attachToTarget', { targetId, flatten: true }) as { sessionId?: unknown } | undefined)?.sessionId;
          if (typeof attached !== 'string' || !pages.has(targetId)) continue;
          sessions.set(targetId, attached);
          const answer = await call('Runtime.evaluate', { expression: MEASURE_SCRIPT, returnByValue: true }, attached) as { result?: { value?: unknown } } | undefined;
          const viewport = measuredViewport(answer?.result?.value);
          if (viewport) {
            watch.measured(viewport, targetId);
            return;
          }
        }
      };
      const measureAgain = () => {
        measuring = setTimeout(() => void measure().finally(() => { if (!closed) measureAgain(); }), MEASURE_INTERVAL_MS);
      };

      socket.on('open', () => {
        void call('Target.setDiscoverTargets', { discover: true });
        void call('Target.getTargets').then((result) => {
          const infos = (result as { targetInfos?: unknown } | undefined)?.targetInfos;
          if (!Array.isArray(infos)) return;
          for (const info of infos) track(info);
          // A window that closed before this observer came has none.
          listed = true;
          report();
          void measure().finally(() => { if (!closed) measureAgain(); });
        });
      });
      socket.on('error', (error) => {
        log(`[agent-browser] CDP observer error: ${error.message}`);
        // The next observer asks the daemon again.
        if (cdpEndpoints.get(b.session)?.url === url) cdpEndpoints.delete(b.session);
      });
    }).catch((error: unknown) => log(`[agent-browser] CDP observer: ${error instanceof Error ? error.message : String(error)}`));
    return {
      close() {
        closed = true;
        clearTimeout(measuring);
        cdp?.close();
      },
    };
  }
}
