/**
 * The viewer socket (docs/specs/dor-browser.md → "Viewer Socket"): the one
 * WebSocket per Surface over which the host relays a provider's browser to the
 * webview — frames as binary messages, state as JSON text — and the webview's
 * input back. The webview never reaches a daemon or CDP itself.
 *
 * One loopback listener serves every socket, guarded like every loopback
 * listener (`./loopback-guard.ts`: its own `Host`) and by a single-use grant
 * per socket. Each socket's `BrowserView` runs the two-stage paint's host
 * half: which stream frames to send as provisional, and the crisp-capture
 * loop that replaces them.
 */
import { createServer, type Server } from 'node:http';
import { monitorEventLoopDelay, type ELDHistogram } from 'node:perf_hooks';
import { WebSocketServer, WebSocket } from 'ws';
import {
  VIEWER_TEXT_INPUT_MAX,
  VIEWPORT_MAX_DPR,
  VIEWPORT_MAX_SIDE,
  VIEWER_KEY_COMMANDS,
  encodeViewerFrame,
  type ViewerBrowserInput,
  type ViewerFrameKind,
  type ViewerInput,
  type ViewerKeyCommand,
  type ViewerState,
  type ViewerSyncIntent,
} from '../lib/platform/browser-automation';
import { BrowserStreamGrants } from './browser-stream-guard';
import type { CaptureClaim } from './browser-capture-budget';
import { isLoopbackHost } from './loopback-guard';
import { msSince } from '../lib/elapsed';

/** What a provider pushes to one viewer of a live browser. */
export interface ViewerSink {
  /** A screencast frame that differs from the last one: its JPEG, and when
   *  the provider knows them, the viewport's CSS size and the CSS width of
   *  the window the frame shows. */
  frame(jpeg: Uint8Array, size?: ViewportSize, windowWidth?: number): void;
  /** A state change. */
  state(message: ViewerState): void;
  /** The page the browser shows now — its active tab — on each change and to
   *  each view as it subscribes, by a key its provider keeps for the page's
   *  whole life. */
  shown(page: string): void;
  /** The browser went away on its own — its window closed, its daemon or
   *  connection died — never because the host closed it. */
  gone(): void;
  /** How many pages the browser has, reported on each change: a headed
   *  view's window with none for `WINDOW_GONE_GRACE_MS` has closed, and the
   *  view ends as `gone`. */
  pages(count: number): void;
  /** The shown page's viewport as the provider can vouch for it, and when it
   *  was taken (`performance.now()`, at the measurement's start): what
   *  sync-to-pane judges its writes by. */
  viewport(size: ViewportSize, takenAt: number): void;
}

/** A viewport's CSS size. */
export type ViewportSize = { width: number; height: number };

/** A page's viewport as it reports it: CSS size and device pixel ratio. */
export type MeasuredViewport = { viewportWidth: number; viewportHeight: number; devicePixelRatio: number };

/** What a page answered for `{ width: innerWidth, height: innerHeight, dpr:
 *  devicePixelRatio }`, as a viewport the host would set; undefined for
 *  anything else — the page may answer anything. */
export function measuredViewport(value: unknown): MeasuredViewport | undefined {
  const { width, height, dpr } = (value ?? {}) as { width?: unknown; height?: unknown; dpr?: unknown };
  const side = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= VIEWPORT_MAX_SIDE;
  return side(width) && side(height) && typeof dpr === 'number' && dpr > 0 && dpr <= VIEWPORT_MAX_DPR
    ? { viewportWidth: width, viewportHeight: height, devicePixelRatio: dpr }
    : undefined;
}

/** Input an `Upstream` may hold waiting on its browser before `input`
 *  answers false and the viewer socket closes. */
export const INPUT_BACKLOG = 256;

/** A provider's subscription behind one viewer socket. */
export interface Upstream {
  /** Whether the host can capture this browser: false for one it can only
   *  watch, an agent-browser daemon in a socket directory it does not share. */
  readonly capturable: boolean;
  /** Forward one validated input message; false when the provider's input
   *  backlog is full. */
  input(message: ViewerBrowserInput): boolean;
  close(): void;
}

// --- the listener ---

export interface ViewerServer {
  /** A single-use URL, good for 60 s, whose socket `open` takes. */
  grant(open: (socket: WebSocket) => void): Promise<string>;
  /** Shutdown: end every socket and stop listening. */
  close(): Promise<void>;
}

const VIEW_PATH = /^\/view\/([a-f0-9]{64})$/;
// Only input travels webview → host; its largest message is an `input_text`
// of VIEWER_TEXT_INPUT_MAX characters, six bytes each when JSON-escaped.
const MAX_INBOUND_BYTES = 65536;

export function createViewerServer(): ViewerServer {
  const grants = new BrowserStreamGrants<(socket: WebSocket) => void>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_INBOUND_BYTES });
  let listening: Promise<{ server: Server; port: number }> | null = null;
  let closed = false;

  function listen(): Promise<{ server: Server; port: number }> {
    listening ??= new Promise<{ server: Server; port: number }>((resolve, reject) => {
      const server = createServer((_req, res) => { res.writeHead(403); res.end(); });
      let port = 0;
      server.on('upgrade', (req, socket, head) => {
        const token = VIEW_PATH.exec(req.url ?? '')?.[1];
        const open = token && isLoopbackHost(req.headers.host, port) ? grants.consume(token) : undefined;
        if (!open) {
          // Node hands an upgraded socket over with no `error` listener, and
          // `ws` adds one only to a socket it accepts. A refused peer that
          // resets instead of reading its 403 would otherwise raise an
          // uncaught exception in the host process.
          socket.on('error', () => socket.destroy());
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy());
          return;
        }
        wss.handleUpgrade(req, socket, head, open);
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        // Replaced, never just removed: an `http.Server` with no `error`
        // listener turns a failed accept into an uncaught exception.
        server.off('error', reject);
        server.on('error', () => {});
        server.unref();
        port = (server.address() as { port: number }).port;
        resolve({ server, port });
      });
    }).catch((error: unknown) => {
      // Retried by the next grant, never memoized.
      listening = null;
      throw error;
    });
    return listening;
  }

  return {
    async grant(open) {
      if (closed) throw new Error('the browser host is shutting down');
      const { port } = await listen();
      return `ws://127.0.0.1:${port}/view/${grants.issue(open)}`;
    },
    async close() {
      closed = true;
      for (const socket of wss.clients) socket.terminate();
      const bound = await listening?.catch(() => null);
      await new Promise<void>((resolve) => (bound ? bound.server.close(() => resolve()) : resolve()));
    },
  };
}

// A WebSocket close reason is at most 123 UTF-8 bytes; `ws` throws a
// RangeError, synchronously, for a longer one.
const MAX_CLOSE_REASON_BYTES = 123;

/** `reason`, cut to the longest whole-character prefix a close frame holds. */
export function closeReason(reason: string): string {
  if (Buffer.byteLength(reason) <= MAX_CLOSE_REASON_BYTES) return reason;
  let bytes = 0;
  let kept = '';
  for (const char of reason) {
    bytes += Buffer.byteLength(char);
    if (bytes > MAX_CLOSE_REASON_BYTES) break;
    kept += char;
  }
  return kept;
}

/**
 * Close `socket` with `code` and a reason of any length — a provider's
 * error, a path under a non-ASCII home — without ever throwing: every close
 * the host makes runs in a handler or a promise callback, where a throw
 * would leave the webview's socket open and reject with nothing to catch it.
 */
export function closeSocket(socket: WebSocket, code: number, reason: string, log?: (message: string) => void): void {
  try {
    socket.close(code, closeReason(reason));
  } catch (error) {
    log?.(`[browser-viewer] close failed: ${error instanceof Error ? error.message : String(error)}`);
    socket.terminate();
  }
}

// --- one socket ---

/** Continued input keeps the stream painting this long after the last. */
export const PROVISIONAL_INPUT_WINDOW_MS = 250;
/** Changed frames this close together are one burst of motion. */
export const SETTLE_MS = 200;
/** A burst this long is motion: the stream paints it and the crisp loop
 *  waits until the page has settled for `SETTLE_MS`, then captures once. */
export const MOTION_MS = 500;
/** Input this recent marks the pane the user is working in, whose captures
 *  go ahead of the host-wide budget's queue. */
const URGENT_AFTER_INPUT_MS = 2000;
const OVERDUE_FLOOR_MS = 400;
// A capture this slow is flagged `stalled` in its debug log.
const STALL_WARNING_MS = 8000;
// A provisional frame is superseded by the next, so a socket backed up past
// this skips it.
const FRAME_BACKLOG_BYTES = 2_000_000;
const STATS_INTERVAL_MS = 5000;
/** A headed window with no page this long has closed: long enough that a tab
 *  closed and replaced never reads as the window going. */
export const WINDOW_GONE_GRACE_MS = 1000;

export interface BrowserViewDeps {
  /** The Surface shows its browser as its own window: no frame is sent. */
  headed: boolean;
  /** One device-resolution JPEG of the browser, or undefined when none can
   *  be taken now: through the host-wide budget, which `claim` queues in. */
  capture(claim: CaptureClaim): Promise<Uint8Array | undefined>;
  /** Called once the socket has closed, however it closed. */
  onClose(): void;
  /** Sync-to-pane's side of a pane's socket — never a headed one's: the
   *  pane's size to write, the browser's viewport as its provider vouches for
   *  it, and each change of the page shown (`ViewerSink.shown`). */
  sync?: {
    intent(intent: ViewerSyncIntent): void;
    viewport(size: ViewportSize, takenAt: number): void;
    pageShown(tabId: string): void;
  };
  /** Set to log this socket's rates every few seconds. */
  log?(message: string): void;
}

/**
 * One viewer socket: the provider's sink on one side, the webview's socket on
 * the other. A stream frame is sent as a provisional paint when it is the
 * first, inside the input window, while a capture is overdue, or while the
 * page is in motion — settle, then sharpen; any changed frame pulses the
 * crisp loop, whose capture replaces it. At most one capture is in flight;
 * one starts no sooner than 1.5× the average capture after the last began,
 * never inside the input window or while in motion, and only as the host-wide
 * budget allows; one out past twice the average (at least 400 ms) is overdue
 * and never re-issued; one a provisional paint superseded while it ran is
 * dropped and owed again.
 */
export class BrowserView implements ViewerSink {
  private upstream: Upstream | null = null;
  private capturable = false;
  private closed = false;
  // What the socket last carried, which is what the webview's canvas shows.
  private last: { kind: ViewerFrameKind; jpeg: Uint8Array; message: Uint8Array } | null = null;
  /** The newest stream frame withheld for a capture: painted if that capture
   *  fails, since a static page sends no further frame. */
  private unsent: { jpeg: Uint8Array; at: number } | null = null;
  private size: { width: number; height: number } | undefined;
  /** The window's CSS width the latest frame named, which a capture shows too. */
  private windowWidth: number | undefined;
  private lastInput = -Infinity;
  // The current burst of changed frames: when it began, and its latest.
  private burstStart = -Infinity;
  private lastChange = -Infinity;
  private shownPage: string | undefined;
  // Counts the provisional paints that supersede a capture in flight — not
  // those made only because one is overdue, which it is newer than.
  private provisionalGeneration = 0;
  // --- the crisp loop ---
  private inFlight = false;
  private dirty = false;
  private lastStart = -Infinity;
  private avgMs = 120;
  private timer: ReturnType<typeof setTimeout> | undefined;
  // Counted over the socket's life: `diagnostics` reads them, `logStats` the
  // change since it last logged.
  private readonly stats = { framesIn: 0, provisional: 0, crisp: 0, captures: 0, captureFailures: 0, captureMs: 0, bytesOut: 0 };
  private logged = { ...this.stats };
  private readonly openedAt = performance.now();
  private lastSentAt: number | undefined;
  private lastCaptureMs: number | undefined;
  private closedWith: { code: number; reason: string; by: 'host' | 'webview' } | undefined;
  private statsTimer: ReturnType<typeof setInterval> | undefined;
  /** Running while a headed view's browser has no page. */
  private windowGone: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly socket: WebSocket, private readonly deps: BrowserViewDeps) {
    socket.on('message', (raw, isBinary) => this.receive(raw, isBinary));
    socket.on('close', (code, reason) => {
      this.closedWith ??= { code, reason: reason.toString(), by: 'webview' };
      this.dispose();
    });
    socket.on('error', () => {});
    if (deps.log) {
      startLagMonitor();
      this.statsTimer = setInterval(() => this.logStats(), STATS_INTERVAL_MS);
      this.statsTimer.unref();
    }
  }

  /** The provider's subscription, once it is live. */
  attach(upstream: Upstream): void {
    if (this.closed) {
      upstream.close();
      return;
    }
    this.upstream = upstream;
    this.capturable = upstream.capturable;
    // A frame that beat the subscription was painted as it came; sharpen it.
    if (this.last) this.pulse();
  }

  /** End the socket: the host relaunched or closed its browser, or the
   *  provider could not subscribe. The view ends at once — no capture starts
   *  while the webview has yet to answer the close. */
  close(code: number, reason: string): void {
    this.closedWith ??= { code, reason, by: 'host' };
    this.dispose();
    closeSocket(this.socket, code, reason, this.deps.log);
  }

  /** Paint the stream for a while: input reached the page another way (a
   *  host editing op). */
  openProvisionalWindow(): void {
    this.lastInput = performance.now();
  }

  // --- the provider's sink ---

  frame(jpeg: Uint8Array, size?: ViewportSize, windowWidth?: number): void {
    if (this.closed || this.deps.headed) return;
    this.stats.framesIn += 1;
    if (size) this.size = size;
    if (windowWidth) this.windowWidth = windowWidth;
    const now = performance.now();
    if (now - this.lastChange > SETTLE_MS) this.burstStart = now;
    this.lastChange = now;
    // In motion, a frame is newer than any capture already running.
    const forInput = !this.last || !this.capturable || now <= this.provisionalUntil() || this.moving(now);
    if (forInput || this.captureOverdue(now)) {
      this.send('provisional', jpeg);
      if (forInput) this.provisionalGeneration += 1;
    } else {
      this.unsent = { jpeg, at: now };
    }
    if (this.capturable) this.pulse();
  }

  state(message: ViewerState): void {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    if (message.type === 'status' && message.viewportWidth && message.viewportHeight) {
      const size = { width: message.viewportWidth, height: message.viewportHeight };
      // A new viewport may send no frame that names it, or none at all
      // (rationale): capture the page at its new size.
      if (this.last && (size.width !== this.size?.width || size.height !== this.size.height)) this.pulse();
      this.size = size;
    }
    this.socket.send(JSON.stringify(message));
  }

  shown(page: string): void {
    if (this.closed) return;
    // Selecting another tab sends no screencast frame, and the stream is
    // otherwise quiet on a static page: capture the page now shown.
    if (this.shownPage !== undefined && page !== this.shownPage && this.last) this.pulse();
    this.shownPage = page;
    this.deps.sync?.pageShown(page);
  }

  viewport(size: ViewportSize, takenAt: number): void {
    if (!this.closed) this.deps.sync?.viewport(size, takenAt);
  }

  gone(): void {
    this.state({ type: 'status', connected: false, screencasting: false });
    this.close(1000, 'the browser went away');
  }

  pages(count: number): void {
    if (this.closed || !this.deps.headed) return;
    if (count > 0) {
      clearTimeout(this.windowGone);
      this.windowGone = undefined;
    } else {
      // A browser whose window closed can run on with none (macOS), telling
      // its provider nothing else.
      this.windowGone ??= setTimeout(() => this.gone(), WINDOW_GONE_GRACE_MS);
    }
  }

  // --- the webview's socket ---

  private receive(raw: { toString(): string }, isBinary: boolean): void {
    if (this.closed || isBinary) return;
    const message = parseViewerInput(raw.toString());
    if (!message) return;
    if (message.type === 'repaint') {
      // A canvas that mounted blank: what it would have shown.
      if (this.last) this.transmit(this.last.message);
      return;
    }
    if (message.type === 'sync') {
      this.deps.sync?.intent(message);
      return;
    }
    this.openProvisionalWindow();
    if (this.upstream && !this.upstream.input(message)) this.close(1008, 'Input backlog exceeded');
  }

  private send(kind: ViewerFrameKind, jpeg: Uint8Array): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    if (kind === 'provisional' && this.socket.bufferedAmount > FRAME_BACKLOG_BYTES) return;
    const message = encodeViewerFrame({ kind, jpeg, ...(this.size ? { size: this.size } : {}), ...(this.windowWidth ? { windowWidth: this.windowWidth } : {}) });
    this.last = { kind, jpeg, message };
    this.unsent = null;
    this.stats[kind] += 1;
    this.lastSentAt = performance.now();
    this.transmit(message);
  }

  private transmit(message: Uint8Array): void {
    this.stats.bytesOut += message.byteLength;
    this.socket.send(message);
  }

  // --- the crisp loop ---

  private overdueAfterMs(): number {
    return Math.max(2 * this.avgMs, OVERDUE_FLOOR_MS);
  }

  /** When the input window closes. */
  private provisionalUntil(): number {
    return this.lastInput + PROVISIONAL_INPUT_WINDOW_MS;
  }

  /** Changed frames have kept coming for `MOTION_MS`, and the last is recent. */
  private moving(now: number): boolean {
    return now - this.lastChange <= SETTLE_MS && this.lastChange - this.burstStart >= MOTION_MS;
  }

  private captureOverdue(now: number): boolean {
    return this.inFlight && now - this.lastStart > this.overdueAfterMs();
  }

  /** A "page changed" signal: a fresh capture is owed, coalesced and paced. */
  private pulse(): void {
    if (this.closed || !this.capturable) return;
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.inFlight) return;
    const now = performance.now();
    // Pacing: ~1.5× the measured capture since the last start, so a slow
    // capture self-throttles; the 50 ms floor stops a fast failure spinning.
    const paceWait = this.lastStart + Math.max(50, this.avgMs * 1.5) - now;
    // Inside the input window every capture is superseded before it lands.
    const provisionalWait = this.provisionalUntil() - now;
    // In motion, one capture once the page settles.
    const settleWait = this.moving(now) ? this.lastChange + SETTLE_MS - now : 0;
    const wait = Math.max(paceWait, provisionalWait, settleWait);
    if (wait > 0) {
      this.timer ??= setTimeout(() => {
        this.timer = undefined;
        // Re-enter `schedule`: continued input moves the window's end.
        if (this.dirty) this.schedule();
      }, wait);
      return;
    }
    this.take();
  }

  private take(): void {
    this.inFlight = true;
    this.dirty = false;
    const generation = this.provisionalGeneration;
    const requested = performance.now();
    let started = this.lastStart = requested;
    this.stats.captures += 1;
    const claim: CaptureClaim = {
      urgent: started - this.lastInput <= URGENT_AFTER_INPUT_MS,
      wanted: () => !this.closed,
      // Time queued in the budget is not the capture's: pacing measures shots.
      started: () => { started = performance.now(); },
    };
    void this.deps.capture(claim).catch(() => undefined).then((jpeg) => {
      const elapsedMs = performance.now() - started;
      this.stats.captureMs += elapsedMs;
      this.lastCaptureMs = Math.round(elapsedMs);
      if (!jpeg) this.stats.captureFailures += 1;
      if (elapsedMs > STALL_WARNING_MS) this.deps.log?.(`[browser-viewer] capture stalled ${Math.round(elapsedMs)}ms`);
      // An overdue capture timed a page load, not a capture: clamp it.
      this.avgMs = this.avgMs * 0.6 + Math.min(elapsedMs, this.overdueAfterMs()) * 0.4;
      this.inFlight = false;
      if (this.closed) return;
      if (jpeg) {
        // The capture shows any frame withheld before it was asked for.
        if (this.unsent && this.unsent.at <= requested) this.unsent = null;
        // A provisional paint landed meanwhile and is newer: keep the
        // sharpening capture owed rather than paint over it.
        if (this.provisionalGeneration !== generation) this.dirty = true;
        else if (!(this.last?.kind === 'crisp' && sameBytes(this.last.jpeg, jpeg))) this.send('crisp', jpeg);
      } else if (this.unsent) {
        this.send('provisional', this.unsent.jpeg);
      }
      if (this.dirty) this.schedule();
    });
  }

  /** This socket as it stands, for `dor`'s diagnostics: plain JSON, its
   *  times in ms before now. */
  diagnostics(): Record<string, unknown> {
    const now = performance.now();
    return {
      openedMsAgo: msSince(this.openedAt, now),
      headed: this.deps.headed,
      upstream: this.closed ? 'closed' : this.upstream ? 'open' : 'connecting',
      capturable: this.capturable,
      shownPage: this.shownPage ?? null,
      ...this.stats,
      captureMs: Math.round(this.stats.captureMs),
      lastFrameInMsAgo: msSince(Number.isFinite(this.lastChange) ? this.lastChange : undefined, now),
      lastFrameSentMsAgo: msSince(this.lastSentAt, now),
      captureInFlightMs: this.inFlight ? msSince(this.lastStart, now) : null,
      lastCaptureMs: this.lastCaptureMs ?? null,
      ...(this.closedWith ? { closed: this.closedWith } : {}),
    };
  }

  private logStats(): void {
    const stats = Object.fromEntries(Object.entries(this.stats).map(([key, value]) => [key, value - this.logged[key as keyof typeof this.stats]])) as typeof this.stats;
    this.logged = { ...this.stats };
    const lag = lagMonitor;
    this.deps.log?.(`[browser-viewer] ${JSON.stringify({
      perSecond: {
        framesIn: stats.framesIn / (STATS_INTERVAL_MS / 1000),
        provisional: stats.provisional / (STATS_INTERVAL_MS / 1000),
        crisp: stats.crisp / (STATS_INTERVAL_MS / 1000),
        captures: stats.captures / (STATS_INTERVAL_MS / 1000),
        kbOut: Math.round(stats.bytesOut / 1024 / (STATS_INTERVAL_MS / 1000)),
      },
      captureAvgMs: stats.captures ? Math.round(stats.captureMs / stats.captures) : null,
      eventLoopDelayMs: lag ? { p99: Math.round(lag.percentile(99) / 1e6), max: Math.round(lag.max / 1e6) } : null,
    })}`);
    lag?.reset();
  }

  private dispose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.statsTimer) clearInterval(this.statsTimer);
    clearTimeout(this.windowGone);
    this.upstream?.close();
    this.deps.onClose();
  }
}

let lagMonitor: ELDHistogram | null = null;
/** The host's event-loop delay, sampled once any viewer logs its rates. */
function startLagMonitor(): void {
  if (lagMonitor) return;
  lagMonitor = monitorEventLoopDelay({ resolution: 10 });
  lagMonitor.enable();
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && Buffer.compare(a, b) === 0;
}

const MOUSE_EVENTS = new Set(['mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel']);
const MOUSE_BUTTONS = new Set(['left', 'right', 'middle', 'none']);
/** An id the webview mints (`crypto.randomUUID()`): a request's, or a choice
 *  of Resize with pane's. */
export const WEBVIEW_ID = /^[A-Za-z0-9-]{1,64}$/;
const finiteCoordinate = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6;
const wheelDelta = (value: unknown): number => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
};
const integer = (n: unknown): number => (Number.isInteger(n) ? n as number : 0);

/** A keyDown's commands, when each is one the viewer may send. */
function keyCommands(data: Record<string, unknown>): { commands?: ViewerKeyCommand[] } {
  const commands = data.commands;
  if (data.eventType !== 'keyDown' || !Array.isArray(commands) || commands.length === 0 || commands.length > 4) return {};
  return commands.every((c) => (VIEWER_KEY_COMMANDS as readonly unknown[]).includes(c)) ? { commands: commands as ViewerKeyCommand[] } : {};
}

/**
 * One message from the webview, rebuilt field by field from what it sent:
 * each provider forwards only these shapes, bounded, to its browser. Null for
 * anything else.
 */
export function parseViewerInput(raw: string): ViewerInput | null {
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (data.type) {
    case 'input_mouse': {
      if (typeof data.eventType !== 'string' || !MOUSE_EVENTS.has(data.eventType)) return null;
      if (!finiteCoordinate(data.x) || !finiteCoordinate(data.y)) return null;
      const eventType = data.eventType as Extract<ViewerInput, { type: 'input_mouse' }>['eventType'];
      return {
        type: 'input_mouse',
        eventType,
        x: data.x,
        y: data.y,
        button: typeof data.button === 'string' && MOUSE_BUTTONS.has(data.button) ? data.button as 'left' : 'none',
        buttons: integer(data.buttons) & 31,
        clickCount: Math.min(3, Math.max(0, integer(data.clickCount))),
        modifiers: integer(data.modifiers) & 15,
        ...(eventType === 'mouseWheel' ? { deltaX: wheelDelta(data.deltaX), deltaY: wheelDelta(data.deltaY) } : {}),
      };
    }
    case 'input_keyboard':
      if ((data.eventType !== 'keyDown' && data.eventType !== 'keyUp') || typeof data.key !== 'string' || data.key.length > 100) return null;
      return {
        type: 'input_keyboard',
        eventType: data.eventType,
        key: data.key,
        code: typeof data.code === 'string' ? data.code.slice(0, 100) : '',
        text: typeof data.text === 'string' ? data.text.slice(0, 1000) : '',
        windowsVirtualKeyCode: integer(data.windowsVirtualKeyCode),
        modifiers: integer(data.modifiers) & 15,
        ...keyCommands(data),
      };
    case 'input_text':
      return typeof data.text === 'string' && data.text.length <= VIEWER_TEXT_INPUT_MAX ? { type: 'input_text', text: data.text } : null;
    case 'sync': {
      const size = measuredViewport(data);
      return size && typeof data.engagement === 'string' && WEBVIEW_ID.test(data.engagement)
        ? { type: 'sync', width: size.viewportWidth, height: size.viewportHeight, dpr: size.devicePixelRatio, engagement: data.engagement }
        : null;
    }
    case 'repaint':
      return { type: 'repaint' };
    default:
      return null;
  }
}
