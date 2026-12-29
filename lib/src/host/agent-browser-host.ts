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
import { ok as assert } from 'node:assert/strict';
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
import { CAPTURE_JPEG_QUALITY, type BrowserResult, type ViewerBrowserInput, type ViewerState } from '../lib/platform/browser-automation';
import type { BrowserProvider, LiveBrowser, ProviderBinding } from './browser-host';
import { CAPTURE_TIMEOUT_MS } from './browser-capture';
import { measuredViewport, type MeasuredViewport, type Upstream, type ViewerSink } from './browser-viewer';
import { messageOf } from '../lib/errors';

const SESSION_ARGS = BROWSER_PROVIDERS['agent-browser'].sessionArgs;

// `tab`'s own verbs, which a tab id rendered after `tab` would run instead.
const TAB_VERBS = new Set(['new', 'close', 'list', 'keep']);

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

/** A headed window's tabs: the daemon's strip order and ids first — Chrome's
 *  own target list follows no strip order — then the pages it does not track,
 *  as they were seen. The page shown is the active one, else the daemon's. */
function windowTabs(pages: ReadonlyMap<string, WindowPage>, listed: readonly ListedTab[], shown: string | undefined): AgentBrowserTab[] {
  const remaining = new Map(pages);
  const active = shown ?? listed.find((tab) => tab.active)?.targetId;
  const tabs: AgentBrowserTab[] = [];
  for (const { targetId, tabId } of listed) {
    if (targetId === undefined) continue;
    const page = remaining.get(targetId);
    if (!page) continue;
    tabs.push({ tabId, ...page, active: targetId === active });
    remaining.delete(targetId);
  }
  for (const [tabId, page] of remaining) tabs.push({ tabId, ...page, active: tabId === active });
  return tabs;
}

type FrameMetadata = { deviceWidth?: unknown; deviceHeight?: unknown };

/** A JPEG's pixel width, from its frame header; undefined for anything else. */
function jpegWidth(jpeg: Buffer): number | undefined {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) return undefined;
  for (let i = 2; i + 9 <= jpeg.length && jpeg[i] === 0xff; i += 2 + jpeg.readUInt16BE(i + 2)) {
    const marker = jpeg[i + 1];
    // SOF0–SOF15, excluding DHT, JPG and DAC, which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return jpeg.readUInt16BE(i + 7);
  }
  return undefined;
}

/** The viewport's CSS size a stream frame shows, when its metadata is whole
 *  and trustworthy. A screenshot's frame can name the viewport in device
 *  pixels, so metadata wider than the image holds only where the stream's
 *  last `status` confirms a capped or narrow viewport (rationale). */
function frameSize(metadata: FrameMetadata | undefined, jpeg: Buffer, reported: { viewportWidth?: number; viewportHeight?: number } | undefined): { width: number; height: number } | undefined {
  const width = metadata?.deviceWidth;
  const height = metadata?.deviceHeight;
  if (!(typeof width === 'number' && width > 0 && typeof height === 'number' && height > 0)) return undefined;
  const imageWidth = jpegWidth(jpeg);
  if (imageWidth === undefined || width <= imageWidth + 1) return { width, height };
  const { viewportWidth, viewportHeight } = reported ?? {};
  // Chrome names one window for every narrow viewport: only the image tells them apart.
  const ofReported = viewportWidth !== undefined && viewportHeight !== undefined && Math.abs(height - viewportHeight) <= 1
    && (Math.abs(width - viewportWidth) <= 1
      || (Math.abs(width - windowWidth(viewportWidth)) <= 1 && Math.abs(imageWidth - viewportWidth) <= 1));
  return ofReported ? { width: viewportWidth, height: viewportHeight } : undefined;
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
    if (socket.readyState !== WebSocket.OPEN) return resolve(undefined);
    const id = nextId++;
    replies.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params, sessionId }));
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

  // Every spawn checks the webview's persisted binaryPath. Drop a refused
  // path and try the host's own candidates, just as for a stale binding.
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
      if (result?.ok) return result;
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

  // Only an observer reuses an endpoint. A launch asks the new daemon itself.
  async function askCdpEndpoint(b: ProviderBinding, stream?: number): Promise<string | undefined> {
    const known = cdpEndpoints.get(b.session);
    if (stream !== undefined && known?.stream === stream) return known.url;
    const result = await (stream === undefined ? run : drive)(b, ['get', 'cdp-url'], { timeoutMs: CDP_URL_TIMEOUT_MS });
    let url: string | undefined;
    if (result.exitCode === 0) {
      // CLI builds print plain text or a JSON envelope.
      const text = result.stdout.trim();
      try {
        const parsed = JSON.parse(text);
        const value = parsed?.data?.result ?? parsed?.result ?? parsed?.url;
        if (typeof value === 'string' && value.startsWith('ws://')) url = value;
      } catch { /* plain text */ }
      url ??= text.match(/ws:\/\/\S+/)?.[0];
    }
    if (!url) {
      log(`[agent-browser] no CDP endpoint for ${b.session}: ${cliError(result)}`);
      return undefined;
    }
    // The browser's own endpoint, and only ever on loopback.
    if (!/^ws:\/\/(127\.0\.0\.1|localhost):\d+\//.test(url)) {
      log(`[agent-browser] refused a CDP endpoint off loopback: ${url}`);
      return undefined;
    }
    if (stream !== undefined) cdpEndpoints.set(b.session, { stream, url });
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
      const chunks: Buffer[] = [];
      let bytes = 0;
      const socket = port === undefined ? net.connect(file) : net.connect({ host: '127.0.0.1', port });
      const settle = (refusal: string | undefined) => { socket.destroy(); resolve(refusal); };
      const timer = setTimeout(() => settle('no answer in time'), DAEMON_ACTION_TIMEOUT_MS);
      socket.once('error', (error) => settle(error.message));
      socket.once('close', () => {
        clearTimeout(timer);
        resolve('closed without an answer');
      });
      socket.on('data', (data: Buffer) => {
        const end = data.indexOf(0x0a);
        bytes += end < 0 ? data.length : end;
        if (bytes > DAEMON_ANSWER_MAX_BYTES) return settle('answer too long');
        chunks.push(end < 0 ? data : data.subarray(0, end));
        if (end < 0) return;
        let parsed: { success?: unknown; error?: unknown } | null;
        try {
          parsed = JSON.parse(Buffer.concat(chunks, bytes).toString());
        } catch {
          return settle('unreadable answer');
        }
        if (!parsed || typeof parsed !== 'object') return settle('unreadable answer');
        settle(parsed.success === true ? undefined : typeof parsed.error === 'string' ? parsed.error : 'refused');
      });
      socket.write(`${JSON.stringify({ id: `dormouse-${randomUUID()}`, ...request })}\n`);
    });
  }

  // Serialize per browser. Restarting binds the current tab without selecting
  // one over an agent's switch. An explicit cast keeps running without viewers.
  function queueScreencast(b: ProviderBinding, stream: number, state: ScreencastState, restart?: string): void {
    state.queue = state.queue.then(async () => {
      const reason = restart ?? 'last viewer closed';
      let refusal = await daemonAction(b, stream, { action: 'screencast_stop' });
      if (restart !== undefined) refusal = await daemonAction(b, stream, SCREENCAST_START);
      else if (refusal === 'No screencast active') refusal = undefined;
      state.rebinds += 1;
      if (refusal !== undefined) state.refusals += 1;
      state.last = { reason, outcome: refusal === undefined ? 'done' : `refused: ${refusal}`, at: new Date().toISOString() };
      if (refusal !== undefined && !state.warned.has(refusal)) {
        state.warned.add(refusal);
        log(`[agent-browser] the daemon of ${b.session} refused a screencast action (${reason}): ${refusal}`);
      }
    });
  }

  /** One call to the session's browser over a connection of its own, for a
   *  launch's own steps once `open` has brought the daemon up. */
  async function browserCall(b: ProviderBinding, method: string, params?: Record<string, unknown>): Promise<unknown> {
    const url = await askCdpEndpoint(b);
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

    // The daemon's headed/headless mode is fixed at its launch, `close` closes
    // only the browser, and no CLI verb stops the daemon: a relaunch in the
    // other mode against a live one is ignored. So a mode switch ends it. Only
    // signal a proven daemon, but return even a stale pid so probe can
    // distinguish its replacement.
    async stop(b, timeoutMs) {
      const pid = await readStateNumber(b, 'pid');
      const proven = await liveDaemon(b);
      await run(b, ['close'], { timeoutMs });
      if (!proven) return pid;
      const { session } = b;
      const daemonPid = proven.pid;
      try {
        process.kill(daemonPid, 'SIGTERM');
      } catch {
        return pid; // ESRCH: already dead
      }
      // Wait for the process to actually exit (signal 0 throws once it's gone), so
      // the relaunch doesn't race a daemon that's still shutting down.
      for (let i = 0; i < 40; i++) {
        if (!processAlive(daemonPid)) {
          log(`[ab-relaunch] daemon ${daemonPid} for ${session} exited after ${i * 50}ms`);
          return pid;
        }
        await delay(50);
      }
      log(`[ab-relaunch] daemon ${daemonPid} for ${session} still alive after 2s; SIGKILL`);
      try { process.kill(daemonPid, 'SIGKILL'); } catch { /* ignore */ }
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
      if (!opened) {
        if (!daemonUp) return undefined;
        const port = await acceptingStreamPort(b);
        return port === undefined ? undefined : { stream: port };
      }
      if (opened.exitCode !== 0 && !daemonUp) return { failed: opened.stderr.trim() || `agent-browser open exited ${opened.exitCode}` };
      // Only after open returns: a CLI verb can start a competing daemon.
      // Its port may take a few more moments to appear.
      for (let attempt = 0; attempt < STREAM_PORT_READ_ATTEMPTS; attempt++) {
        if (attempt) await delay(STREAM_PORT_READ_DELAY_MS);
        const args = streamStatusArgs(b.session, headedSessions.has(b.session));
        const result = await runWithBinaryFallback(b, args, { timeoutMs: Math.max(0, deadline - Date.now()) });
        if (result.exitCode !== 0) continue;
        const port = parseStreamPort(result.stdout);
        if (port !== undefined) return { stream: port };
      }
      return { failed: 'agent-browser published no stream port' };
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
      assert(tabId !== undefined, `no tab ${index} to select`);
      const selected = await drive(b, ['tab', tabId]);
      if (selected.exitCode !== 0) throw new Error(cliError(selected));
    },

    async act(b, act): Promise<BrowserResult> {
      let argv: string[];
      switch (act.op) {
        case 'navigate': argv = ['open', act.url]; break;
        case 'history': argv = [act.dir]; break;
        case 'tab':
          if (act.action === 'new') argv = act.url === undefined ? ['tab', 'new'] : ['tab', 'new', act.url];
          else if (TAB_VERBS.has(act.tabId)) return { ok: false, error: 'invalid tab operation' };
          else argv = act.action === 'select' ? ['tab', act.tabId] : ['tab', 'close', act.tabId];
          break;
        case 'viewport': {
          // Omitting the scale resets it to 1. A size-only write must preserve it.
          const dpr = act.dpr ?? await evaluatePage(b, 'devicePixelRatio');
          assert(typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0, 'the browser did not report a DPR');
          argv = ['set', 'viewport', String(act.width), String(act.height), String(dpr)];
          break;
        }
      }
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
      const result = await drive(b, args);
      if (result.exitCode !== 0) {
        log(`[agent-browser] screenshot failed (exit ${result.exitCode}): ${cliError(result)}`);
        throw new Error(result.stderr.trim() || `screenshot exited ${result.exitCode}`);
      }
      return { path: out };
    },

    view: viewStream,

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

  // A foreign socket directory permits viewing but not capturing. Only a
  // stream proven by the host's own state files can drive a capture.
  async function viewStream(b: ProviderBinding, port: number, { headed, writeClipboardText }: Parameters<BrowserProvider<ProviderBinding>['view']>[2], sink: ViewerSink): Promise<Upstream> {
    const capturable = (await liveDaemon(b))?.stream === port;
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { handshakeTimeout: STREAM_CONNECT_TIMEOUT_MS, perMessageDeflate: false });
    let opened = false;
    let closed = false;
    let cdp: WebSocket | undefined;
    let measuring: ReturnType<typeof setTimeout> | undefined;
    const forward = (message: ViewerBrowserInput) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const clipboard = clipboardInput({
      writeClipboardText, log,
      forward(message) {
        // Older streams without target ids and watch-only sessions still take
        // text the only way the daemon's stream accepts it.
        if (message.type !== 'input_text') return forward(message);
        // The daemon takes only key pairs. Forward directly, one per code point.
        for (const ch of message.text) {
          if (ch === '\r') continue;
          const enter = ch === '\n';
          const key = enter ? 'Enter' : ch;
          const code = enter ? 'Enter' : '';
          const windowsVirtualKeyCode = enter ? 13 : 0;
          forward({ type: 'input_keyboard', eventType: 'keyDown', key, code, text: enter ? '\r' : ch, windowsVirtualKeyCode, modifiers: 0 });
          forward({ type: 'input_keyboard', eventType: 'keyUp', key, code, text: '', windowsVirtualKeyCode, modifiers: 0 });
        }
      },
      async connect(targetId, signal) {
        const url = await askCdpEndpoint(b, port);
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
    let unsized: { metadata: FrameMetadata | undefined; jpeg: Buffer } | undefined;
    // The active tab this stream last reported, from the browser's last known.
    let streamActive = screencasts.get(b.session)?.active;
    let watching: ScreencastState | undefined;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clipboard.follow(undefined);
      clearTimeout(measuring);
      cdp?.close();
      // A relaunch may already have replaced this viewer's state.
      if (!watching) return;
      watching.streams -= 1;
      if (watching.streams || screencasts.get(b.session) !== watching) return;
      watching.reboundFor = undefined;
      queueScreencast(b, port, watching);
    };
    // The daemon rebroadcasts unchanged frames and tab lists at about 20 Hz.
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
    let listed: ListedTab[] = [];
    let windowPages: Map<string, WindowPage> | undefined;
    let shownPage: string | undefined;
    const sendTabs = () => {
      if (!windowPages) {
        const tabs = listed.map(({ targetId: _, ...tab }) => tab);
        // A URL clears the active title until the stream restates its tabs.
        if (headed) send({ type: 'tabs', tabs });
        else sink.state({ type: 'tabs', tabs });
        return;
      }
      send({ type: 'tabs', tabs: windowTabs(windowPages, listed, shownPage) });
    };
    // A narrow viewport's frame can arrive before the status that explains
    // its window width. Recheck the last such frame on the next status.
    const judge = (metadata: FrameMetadata | undefined, jpeg: Buffer) => {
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
        if (closed) return;
        cleanup();
        if (opened) sink.gone();
        else reject(new Error(`no agent-browser stream answers on port ${port}`));
      });
    });
    socket.on('message', (data: Buffer, isBinary) => {
      if (isBinary) return;
      // A re-broadcast frame is dropped before it is parsed.
      const large = data.length > FRAME_THRESHOLD_BYTES && !CONTROL_MARKERS.some((marker) => data.includes(marker));
      if (large && (headed || lastFrame?.equals(data))) return;
      const text = data.toString();
      let message: { type?: unknown; data?: unknown; metadata?: FrameMetadata; connected?: unknown; screencasting?: unknown; viewportWidth?: unknown; viewportHeight?: unknown; tabs?: unknown; url?: unknown };
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (message.type === 'frame' && typeof message.data === 'string') {
        if (!large && (headed || lastFrame?.equals(data))) return;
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
        sendTabs();
        const shown = listed.find((tab) => tab.active);
        if (!headed && capturable && !closed) clipboard.follow(shown?.targetId);
        const active = shown?.tabId;
        if (active === undefined || closed) return;
        sink.shown(active);
        const state = screencastOf(b.session);
        state.active = active;
        // Several viewers may report the same switch a little apart.
        if (!headed && streamActive !== undefined && streamActive !== active &&
            state.reboundFor !== undefined && state.reboundFor !== active) {
          state.reboundFor = active;
          queueScreencast(b, port, state, `the daemon made ${active} active`);
        }
        if (!headed) state.reboundFor ??= active;
        streamActive = active;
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
    if (!closed && !headed) {
      watching = screencastOf(b.session);
      watching.streams += 1;
      if (watching.streams === 1) {
        watching.reboundFor = undefined;
        queueScreencast(b, port, watching, 'a viewer connected');
      }
    }
    // The headed stream only refreshes tabs after CLI commands. Follow the
    // actual window and measure its visible page over browser-level CDP.
    if (!closed && headed) void askCdpEndpoint(b, port).then((url) => {
      if (closed || !url) return;
      const observer = cdp = new WebSocket(url, { handshakeTimeout: STREAM_CONNECT_TIMEOUT_MS, perMessageDeflate: false });
      const pages = new Map<string, WindowPage>();
      const sessions = new Map<string, string>();
      const report = () => {
        if (!windowPages) return;
        sink.pages(pages.size);
        sendTabs();
      };
      const track = (info: unknown) => {
        const target = windowPage(info);
        if (target) pages.set(target.targetId, { url: target.url, title: typeof target.title === 'string' ? target.title : null });
      };
      const call = cdpCalls(observer, (method, params) => {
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
          if (!viewport || !pages.has(targetId) || closed) continue;
          windowViewport = viewport;
          sendStatus();
          if (shownPage !== targetId) {
            shownPage = targetId;
            sendTabs();
          }
          break;
        }
        if (!closed) measuring = setTimeout(measure, MEASURE_INTERVAL_MS);
      };

      observer.on('open', () => {
        void call('Target.setDiscoverTargets', { discover: true });
        void call('Target.getTargets').then((result) => {
          const infos = (result as { targetInfos?: unknown } | undefined)?.targetInfos;
          if (!Array.isArray(infos)) return;
          for (const info of infos) track(info);
          // A window that closed before this observer came has none.
          windowPages = pages;
          report();
          void measure();
        });
      });
      observer.on('error', (error) => {
        log(`[agent-browser] CDP observer error: ${error.message}`);
        // The next observer asks the daemon again.
        if (cdpEndpoints.get(b.session)?.url === url) cdpEndpoints.delete(b.session);
      });
    }).catch((error: unknown) => log(`[agent-browser] CDP observer: ${messageOf(error)}`));
    return {
      capturable,
      input: clipboard.input,
      close() {
        cleanup();
        socket.close();
      },
    };
  }
}
