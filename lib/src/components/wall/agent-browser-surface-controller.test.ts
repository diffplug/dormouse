/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { FakePtyAdapter, IS_MAC, setPlatform } from '../../lib/platform';
import type { PlatformAdapter } from '../../lib/platform/types';
import { VIEWER_TEXT_INPUT_MAX, encodeViewerFrame, type BrowserRequest, type BrowserResult, type ViewerInput, type ViewerSyncIntent } from '../../lib/platform/browser-automation';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { viewportFromMeasurement } from './browser-surface';
import {
  HIDDEN_PARK_DELAY_MS,
  acquireAgentBrowserSurfaceController,
  closeBrowserSurface,
  disposeAgentBrowserSurfaceController,
  handOverBrowserStream,
  type AgentBrowserSurfaceController,
  type AgentBrowserSurfaceParams,
  disposeAllAgentBrowserSurfaceControllers,
  getAgentBrowserSurfaceController,
  type AgentBrowserViewSink,
} from './agent-browser-surface-controller';
import { installBrowserHost, type BrowserAnswers } from './wall-test-utils';
import { createBrowserHost } from '../../host/browser-host';
import { fakeProvider } from '../../host/browser-host-test-utils';
import { defaultBrowserViewportConfig } from 'dor-lib-common/browser-viewports';

// These tests drive the controller directly, with NO React — it owns the whole
// non-React lifecycle, so it can be exercised in isolation.

class WebSocketMock {
  static instances: WebSocketMock[] = [];
  static failPorts = new Set<number>();
  static OPEN = 1;

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = 1;
  sent: string[] = [];

  constructor(public url: string) {
    WebSocketMock.instances.push(this);
    const port = Number(new URL(url).port);
    if (WebSocketMock.failPorts.has(port)) {
      queueMicrotask(() => this.close());
      return;
    }
    queueMicrotask(() => this.onopen?.(new Event('open')));
  }

  binaryType = 'blob';
  send(data: string) { this.sent.push(data); }

  close() {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close'));
  }

  emitMessage(data: string | ArrayBuffer) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Sink = AgentBrowserViewSink;

function makeSink(): Sink & {
  updateParameters: Mock<Sink['updateParameters']>;
  setTitle: Mock<Sink['setTitle']>;
  requestRenderSwap: Mock<Sink['requestRenderSwap']>;
  launchFailed: Mock<Sink['launchFailed']>;
} {
  return {
    canvas: document.createElement('canvas'),
    viewport: document.createElement('div'),
    updateParameters: vi.fn(),
    setTitle: vi.fn(),
    requestRenderSwap: vi.fn(),
    launchFailed: vi.fn(),
  };
}

/** Lay `el` out at `size()`: its client size, the pane's CSS size. */
function layOut(el: HTMLElement, size: () => { width: number; height: number }): void {
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => size().width });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => size().height });
}

/** A frame the host sends over a viewer socket. */
function emitFrame(socket: WebSocketMock | undefined, kind: 'provisional' | 'crisp' = 'provisional', n = 1, size?: { width: number; height: number }, windowWidth?: number) {
  socket?.emitMessage(encodeViewerFrame({ kind, jpeg: new Uint8Array([0xff, 0xd8, n]), ...(size ? { size } : {}), ...(windowWidth ? { windowWidth } : {}) }).buffer);
}

/** A controller whose first start streams from `port`, as `dor agent-browser` hands
 *  one over. */
function withPort(id: string, params: AgentBrowserSurfaceParams, port: number): AgentBrowserSurfaceController {
  const controller = acquireAgentBrowserSurfaceController(id, params);
  controller.handOver(port);
  return controller;
}

/** The pages a controller navigated its live browser to, in order. */
const opens = (host: Pick<ReturnType<typeof installBrowserHost>, 'requests'>) =>
  host.requests('navigate').map((request) => request.url);

const streamSockets = (port: number) =>
  WebSocketMock.instances.filter((ws) => ws.url === `ws://127.0.0.1:${port}`);
const streamSocket = (port: number) => streamSockets(port).at(-1);

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

/** A browser that stays pending, until `resolve` answers it. */
function pending(): { promise: Promise<BrowserResult>; resolve: (result: BrowserResult) => void } {
  let resolve!: (result: BrowserResult) => void;
  const promise = new Promise<BrowserResult>((r) => { resolve = r; });
  return { promise, resolve };
}

/** An agent-browser request for session `sess`. */
const onSess = (op: Record<string, unknown>) => ({ provider: 'agent-browser', binding: { session: 'sess' }, ...op });

beforeEach(() => {
  vi.stubGlobal('WebSocket', WebSocketMock);
  vi.stubGlobal('ResizeObserver', ResizeObserverMock);
  WebSocketMock.instances = [];
  WebSocketMock.failPorts = new Set<number>();
  // A host that grants every viewer socket, at the stream's number as its port.
  installBrowserHost();
});

afterEach(() => {
  disposeAllAgentBrowserSurfaceControllers();
  vi.restoreAllMocks();
  setPlatform(new FakePtyAdapter());
});

describe('registry idempotency', () => {
  it('acquire is get-or-create; dispose is idempotent and clears the registry', () => {
    const a = acquireAgentBrowserSurfaceController('id', { session: 'sess' });
    const b = acquireAgentBrowserSurfaceController('id', { session: 'sess' });
    expect(b).toBe(a);
    expect(getAgentBrowserSurfaceController('id')).toBe(a);

    disposeAgentBrowserSurfaceController('id');
    expect(getAgentBrowserSurfaceController('id')).toBeNull();
    // Dispose-by-id on an absent controller (iframe/terminal surface) is a no-op.
    expect(() => disposeAgentBrowserSurfaceController('id')).not.toThrow();
    expect(() => disposeAgentBrowserSurfaceController('never-existed')).not.toThrow();

    const c = acquireAgentBrowserSurfaceController('id', { session: 'sess' });
    expect(c).not.toBe(a);
  });
});

describe('view attachment', () => {
  it('attach → detach → attach keeps a single connection (StrictMode-safe)', async () => {
    const controller = withPort('id', { session: 'sess' }, 4321);
    const first = makeSink();
    const h1 = controller.attachView(first);
    await flushMicrotasks();
    expect(streamSockets(4321).length).toBe(1);

    h1.detach();
    const second = makeSink();
    controller.attachView(second);
    await flushMicrotasks();

    // The connection lives on the controller and survives the detach/attach; no
    // second socket is opened.
    expect(streamSockets(4321).length).toBe(1);
    expect(streamSocket(4321)?.readyState).toBe(1);
  });

  it("a stale handle's detach is a no-op once a newer view has attached", async () => {
    const controller = withPort('id', { session: 'sess' }, 4321);
    const first = makeSink();
    const h1 = controller.attachView(first);
    await flushMicrotasks();
    const second = makeSink();
    controller.attachView(second);
    // The interleaved-order case: the stale handle detaches AFTER the newer view
    // attached — it must not unbind the live sink.
    h1.detach();

    // The still-bound (second) sink receives buffered writes; prove it is live by
    // observing a URL mirror land on it.
    const socket = streamSocket(4321);
    socket?.emitMessage(JSON.stringify({
      type: 'tabs',
      tabs: [{ tabId: 't1', title: 'X', url: 'https://example.com/', active: true }],
    }));
    expect(second.updateParameters).toHaveBeenCalledWith({ url: 'https://example.com/' });
    expect(first.updateParameters).not.toHaveBeenCalled();
  });

  it('lends the attached view\'s frame canvas, which a preview slot switch copies', async () => {
    const controller = withPort('id', { session: 'sess' }, 4321);
    expect(controller.frameCanvas()).toBeNull();
    const sink = makeSink();
    const handle = controller.attachView(sink);
    expect(controller.frameCanvas()).toBe(sink.canvas);
    handle.detach();
    expect(controller.frameCanvas()).toBeNull();
  });
});

describe('painting', () => {
  /** An attached pane viewing `sess:4321`, its decodes answered by the test,
   *  in order, and its canvas recording what is drawn. */
  async function paintFixture(clipboardText?: string) {
    const host = installBrowserHost();
    const platform: PlatformAdapter = host.platform;
    if (clipboardText !== undefined) platform.readClipboardText = vi.fn(async () => clipboardText);
    const decodes: { bytes: number; resolve: (bitmap: ImageBitmap) => void }[] = [];
    vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      return new Promise<ImageBitmap>((resolve) => decodes.push({ bytes: bytes[2], resolve }));
    }));
    const sink = makeSink();
    const drawImage = vi.fn();
    sink.canvas.getContext = vi.fn(() => ({ drawImage })) as unknown as typeof sink.canvas.getContext;
    const controller = withPort('id', { session: 'sess' }, 4321);
    controller.attachView(sink);
    await flushMicrotasks();
    const bitmap = (width: number, height: number) => ({ width, height, close: vi.fn() }) as unknown as ImageBitmap;
    /** Decode the next waiting frame as a `width`×`height` image. */
    const decode = async (width: number, height: number) => {
      await vi.waitFor(() => expect(decodes.length).toBeGreaterThan(0));
      decodes.shift()!.resolve(bitmap(width, height));
      await flushMicrotasks();
    };
    return { host, sink, drawImage, controller, decodes, decode };
  }

  it('draws each frame over the whole canvas, sized by the crisp one so a provisional one reallocates nothing', async () => {
    const { sink, drawImage, controller, decode } = await paintFixture();
    const sizes: string[] = [];
    const record = () => sizes.push(`${sink.canvas.width}x${sink.canvas.height}`);

    emitFrame(streamSocket(4321), 'provisional', 1, { width: 40, height: 30 });
    await decode(40, 30);
    record();
    expect(controller.snapshot().hasFrame).toBe(true);
    // The device-resolution capture that replaces it sizes the canvas.
    emitFrame(streamSocket(4321), 'crisp', 2);
    await decode(80, 60);
    record();
    // Hover: the CSS-resolution stream paints into that same canvas, scaled.
    emitFrame(streamSocket(4321), 'provisional', 3);
    await decode(40, 30);
    record();
    emitFrame(streamSocket(4321), 'crisp', 4);
    await decode(80, 60);
    record();
    expect(sizes).toEqual(['40x30', '80x60', '80x60', '80x60']);
    expect(drawImage.mock.calls.map((call) => call.slice(1))).toEqual([
      [0, 0, 40, 30, 0, 0, 40, 30], [0, 0, 80, 60, 0, 0, 80, 60], [0, 0, 40, 30, 0, 0, 80, 60], [0, 0, 80, 60, 0, 0, 80, 60],
    ]);
    // The frame's viewport size drives the screen indicator and sync.
    expect(controller.getDeviceSize()).toEqual({ width: 40, height: 30 });

    // A resized viewport's frame is another shape: the canvas follows it.
    emitFrame(streamSocket(4321), 'provisional', 5, { width: 50, height: 30 });
    await decode(50, 30);
    expect(`${sink.canvas.width}x${sink.canvas.height}`).toBe('50x30');
  });

  it('draws only the viewport of a frame that shows a window wider or shorter than it', async () => {
    const { sink, drawImage, decode } = await paintFixture();
    const viewport = { width: 390, height: 844 };
    emitFrame(streamSocket(4321), 'crisp', 1, viewport);
    await decode(780, 1688);
    // Playwright: the whole 500-wide window at CSS resolution, short of the
    // viewport's height. The viewport is its top-left 390 columns.
    emitFrame(streamSocket(4321), 'provisional', 2, viewport, 500);
    await decode(500, 757);
    // agent-browser: that window scaled down to fit the viewport's size.
    emitFrame(streamSocket(4321), 'provisional', 3, viewport, 500);
    await decode(390, 658);
    // A browser that drew the viewport alone (Chromium's headless shell),
    // whatever window width the host guessed.
    emitFrame(streamSocket(4321), 'provisional', 4, viewport, 500);
    await decode(390, 844);
    expect(`${sink.canvas.width}x${sink.canvas.height}`).toBe('780x1688');
    // Real Chrome's capture shows that window too, at device resolution.
    emitFrame(streamSocket(4321), 'crisp', 5, viewport, 500);
    await decode(1000, 1688);
    expect(`${sink.canvas.width}x${sink.canvas.height}`).toBe('780x1688');
    const [, playwright, agentBrowser, viewportAlone, windowCapture] = drawImage.mock.calls.map((call) => call.slice(1).map((n: number) => Math.round(n)));
    expect(playwright).toEqual([0, 0, 390, 757, 0, 0, 780, 1514]);
    expect(agentBrowser).toEqual([0, 0, 304, 658, 0, 0, 780, 1687]);
    expect(viewportAlone).toEqual([0, 0, 390, 844, 0, 0, 780, 1688]);
    expect(windowCapture).toEqual([0, 0, 780, 1688, 0, 0, 780, 1688]);
  });

  it('decodes the newest frame only: one at a time, a later arrival replacing the one waiting', async () => {
    const { drawImage, decodes, decode } = await paintFixture();
    for (let n = 1; n <= 4; n++) emitFrame(streamSocket(4321), 'provisional', n);
    await flushMicrotasks();
    expect(decodes.map((d) => d.bytes)).toEqual([1]);
    await decode(40, 30);
    // Frames 2 and 3 were replaced while 1 decoded; 4 paints next.
    expect(decodes.map((d) => d.bytes)).toEqual([4]);
    await decode(40, 30);
    expect(drawImage).toHaveBeenCalledTimes(2);
  });

  it.each(['switch', 'reload'])('drops a pending clipboard read across a tab %s', async (change) => {
    const { controller } = await paintFixture('private clipboard text');
    const socket = streamSocket(4321)!;
    const url = 'https://example.com/';
    const tabs = (tabId: string) => ({ type: 'tabs', tabs: [{ tabId, title: null, url, active: true }] });
    socket.emitMessage(JSON.stringify(tabs('t1')));
    controller.handleKeyDownLike({ key: 'v', code: 'KeyV', ctrlKey: !IS_MAC, metaKey: IS_MAC, altKey: false, shiftKey: false });
    socket.emitMessage(JSON.stringify(change === 'switch' ? tabs('t2') : { type: 'url', url }));
    await flushMicrotasks();
    expect(socket.sent.map(raw => JSON.parse(raw).type)).not.toContain('input_text');
  });

  it('drops a pending clipboard read when the browser relaunches before it resolves', async () => {
    const { host, controller } = await paintFixture();
    let resolveClipboard!: (text: string) => void;
    (host.platform as PlatformAdapter).readClipboardText = () => new Promise((resolve) => { resolveClipboard = resolve; });
    controller.handleKeyDownLike({ key: 'v', code: 'KeyV', ctrlKey: !IS_MAC, metaKey: IS_MAC, altKey: false, shiftKey: false });
    host.answers.launch = async () => ({ ok: true, stream: 7777 });
    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    await flushMicrotasks();
    expect(streamSocket(7777)).toBeDefined();
    resolveClipboard('private clipboard text');
    await flushMicrotasks();
    expect(WebSocketMock.instances.flatMap((socket) => socket.sent.map((raw) => JSON.parse(raw)))
      .filter((message) => message.type === 'input_text')).toEqual([]);
  });

  it('sends input, pasted text and repaint requests over the viewer socket, and editing chords to the host', async () => {
    const { host, controller } = await paintFixture('pasted\r\ntext');
    const sent = () => streamSocket(4321)!.sent.map((raw) => JSON.parse(raw));
    controller.handleKeyDownLike({ key: 'a', code: 'KeyA', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false });
    expect(sent().at(-1)).toMatchObject({ type: 'input_keyboard', eventType: 'keyDown', key: 'a', text: 'a' });
    // A paste goes as text, whichever provider: the host inserts it.
    controller.handleKeyDownLike({ key: 'v', code: 'KeyV', ctrlKey: !IS_MAC, metaKey: IS_MAC, altKey: false, shiftKey: false });
    await flushMicrotasks();
    expect(sent().at(-1)).toEqual({ type: 'input_text', text: 'pasted\ntext' });
    controller.handleKeyDownLike({ key: 'a', code: 'KeyA', ctrlKey: !IS_MAC, metaKey: IS_MAC, altKey: false, shiftKey: false });
    expect(host.requests('edit')).toEqual([onSess({ op: 'edit', edit: 'selectAll' })]);
    // The other platform's modifier is the page's key: a Mac's Ctrl+C is a
    // web terminal's interrupt.
    controller.handleKeyDownLike({ key: 'c', code: 'KeyC', ctrlKey: IS_MAC, metaKey: !IS_MAC, altKey: false, shiftKey: false });
    expect(sent().at(-1)).toMatchObject({ type: 'input_keyboard', eventType: 'keyDown', key: 'c' });
    expect(host.requests('edit')).toHaveLength(1);
    // So is its Ctrl+V, a web terminal's quoted-insert: no paste.
    controller.handleKeyDownLike({ key: 'v', code: 'KeyV', ctrlKey: IS_MAC, metaKey: !IS_MAC, altKey: false, shiftKey: false });
    await flushMicrotasks();
    expect(sent().at(-1)).toMatchObject({ type: 'input_keyboard', eventType: 'keyDown', key: 'v' });
    // A macOS Cmd chord carries its editor command, which only the Mac needs.
    controller.handleKeyDownLike({ key: 'z', code: 'KeyZ', ctrlKey: false, metaKey: true, altKey: false, shiftKey: true });
    expect(sent().at(-1)).toMatchObject({ type: 'input_keyboard', eventType: 'keyDown', key: 'z', text: '' });
    expect(sent().at(-1).commands).toEqual(IS_MAC ? ['redo'] : undefined);
    controller.sendKeyUp({ key: 'z', code: 'KeyZ', ctrlKey: false, metaKey: true, altKey: false, shiftKey: true });
    expect(sent().at(-1).commands).toBeUndefined();
    // A view remounted over the open socket asks the host for the last frame.
    controller.attachView(makeSink());
    expect(sent().at(-1)).toEqual({ type: 'repaint' });
  });
});

/** The sync messages a controller sent over its viewer sockets to `port`. */
const syncMessages = (port: number) => streamSockets(port)
  .flatMap((ws) => ws.sent.map((raw) => JSON.parse(raw) as ViewerInput))
  .filter((message): message is ViewerSyncIntent => message.type === 'sync');

/** The pane sizes a controller asked the host to sync the browser at `port`
 *  to, as `[width, height, dpr]`. */
const syncs = (port: number) => syncMessages(port).map(({ width, height, dpr }) => [width, height, dpr]);

/** The engagement the controller's last sync message to `port` named. */
const engagementAt = (port: number) => syncMessages(port).at(-1)?.engagement;

/** The host's word on the sync of the browser at `port`. */
function hostSync(port: number, state: 'applying' | 'synced' | 'off', engagement = engagementAt(port)) {
  streamSocket(port)?.emitMessage(JSON.stringify({ type: 'sync', state, engagement }));
}

/** A pane whose observer fires whenever the test resizes it. */
function resizablePane(width = 800, height = 600) {
  const observers: ResizeObserverCallback[] = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { observers.push(callback); }
    observe() {}
    disconnect() {}
  });
  const sink = makeSink();
  let size = { width, height };
  layOut(sink.viewport, () => size);
  return {
    sink,
    resize(nextWidth: number, nextHeight: number) {
      size = { width: nextWidth, height: nextHeight };
      observers.at(-1)?.([{ contentRect: { width: nextWidth, height: nextHeight } } as ResizeObserverEntry], {} as ResizeObserver);
    },
  };
}

describe('sync-to-pane', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('names the engagement a Fixed viewport ends', async () => {
    const host = installBrowserHost();
    const controller = withPort('id', { session: 'sess', browserViewport: { mode: 'pane-sync' } }, 4321);
    controller.attachView(resizablePane().sink);
    await vi.advanceTimersByTimeAsync(0);
    const screen = getAgentBrowserScreenController('id')!;
    const first = engagementAt(4321);
    expect(first).toEqual(expect.any(String));
    void screen.actions.applyViewportSetting!({ mode: 'fixed', width: 1024, height: 768, dpr: 1 });
    expect(host.requests('viewport').at(-1)).toMatchObject({ endsSync: first });
    screen.actions.engageSync();
    const next = engagementAt(4321);
    expect(next).not.toBe(first);
    void screen.actions.applyViewportSetting!({ mode: 'fixed', width: 800, height: 600, dpr: 1 });
    expect(host.requests('viewport').at(-1)).toMatchObject({ endsSync: next });
  });

  it('sends the host the pane size when its socket opens, once a resize settles, and at once on a display-scale change', async () => {
    const host = installBrowserHost();
    // A display-scale change fires the `(resolution)` query armed for the old scale.
    const queries: Array<{ media: string; onChange?: () => void }> = [];
    vi.stubGlobal('matchMedia', (media: string) => {
      const query: { media: string; onChange?: () => void } = { media };
      queries.push(query);
      return {
        addEventListener: (_type: string, listener: () => void) => { query.onChange = listener; },
        removeEventListener: () => { query.onChange = undefined; },
      };
    });
    let dpr = 1;
    vi.spyOn(window, 'devicePixelRatio', 'get').mockImplementation(() => dpr);
    const pane = resizablePane();

    const controller = withPort('id', { session: 'sess', browserViewport: { mode: 'pane-sync' } }, 4321);
    controller.attachView(pane.sink);
    await vi.advanceTimersByTimeAsync(0);
    // This explicit pane-sync preset sizes the browser through the host.
    expect(syncs(4321).at(-1)).toEqual([800, 600, 1]);
    expect(host.requests('viewport')).toEqual([]);
    const sent = syncs(4321).length;

    // A window drag resizes the pane every frame; one size goes once it settles.
    for (let w = 801; w <= 860; w++) {
      pane.resize(w, 600);
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(syncs(4321)).toHaveLength(sent);
    await vi.advanceTimersByTimeAsync(200);
    expect(syncs(4321).slice(sent)).toEqual([[860, 600, 1]]);

    dpr = 2;
    queries.at(-1)!.onChange!();
    expect(syncs(4321).at(-1)).toEqual([860, 600, 2]);
    // Re-armed for the new scale.
    expect(queries.at(-1)!.media).toBe('(resolution: 2dppx)');
    expect(queries.at(-1)!.onChange).toBeDefined();
  });

  it('sizes the browser to the pane as laid out, never as a Workspace presentation scales it', async () => {
    const pane = resizablePane();
    // A Workspace entering: the Wall's subtree is drawn at a scale while it moves.
    pane.sink.viewport.getBoundingClientRect = () => ({ width: 790, height: 593 }) as DOMRect;
    const controller = withPort('id', { session: 'sess', browserViewport: { mode: 'pane-sync' } }, 4321);
    controller.attachView(pane.sink);
    await vi.advanceTimersByTimeAsync(0);
    expect(syncs(4321).at(-1)).toEqual([800, 600, 1]);
    expect(syncs(4321)).not.toContainEqual([790, 593, 1]);
  });

  it('publishes no screen snapshot for a pane resize alone', async () => {
    installBrowserHost();
    const pane = resizablePane();
    const controller = withPort('id', { session: 'sess', browserViewport: { mode: 'fixed', width: 1280, height: 720 } }, 4321);
    controller.attachView(pane.sink);
    await vi.advanceTimersByTimeAsync(0);
    const screen = getAgentBrowserScreenController('id')!;
    let published = 0;
    const unsubscribe = screen.subscribe(() => { published += 1; });
    for (const width of [700, 710, 720]) {
      pane.resize(width, 500);
      await vi.advanceTimersByTimeAsync(20);
    }
    unsubscribe();
    expect(published).toBe(0);
  });

  it('follows the host alone: its `off` disengages, never a frame, a status or an older engagement', async () => {
    const pane = resizablePane();
    const controller = withPort('id', { session: 'sess', browserViewport: { mode: 'pane-sync' } }, 4321);
    controller.attachView(pane.sink);
    await vi.advanceTimersByTimeAsync(0);
    const screen = getAgentBrowserScreenController('id')!;
    const socket = streamSocket(4321)!;
    const first = engagementAt(4321)!;
    const hostSynced = async () => ((await controller.diagnostics()).webview.viewport as { hostSynced: boolean }).hostSynced;
    hostSync(4321, 'synced');
    expect(screen.snapshot()?.syncEngaged).toBe(true);
    expect(await hostSynced()).toBe(true);

    // The stream reporting another size — a poll measured before the host's
    // write landed, a frame in flight, an agent's `set viewport` — is the
    // host's to judge.
    socket.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: true, viewportWidth: 1280, viewportHeight: 720 }));
    emitFrame(socket, 'provisional', 1, { width: 640, height: 480 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(screen.snapshot()).toMatchObject({ syncEngaged: true, viewport: { w: 640, h: 480 } });
    hostSync(4321, 'applying');
    expect(screen.snapshot()?.syncEngaged).toBe(true);
    expect(await hostSynced()).toBe(false);

    // Resize with pane chosen again is a new engagement, which the host's word
    // on the old one does not undo.
    screen.actions.engageSync();
    expect(engagementAt(4321)).not.toBe(first);
    hostSync(4321, 'off', first);
    expect(screen.snapshot()?.syncEngaged).toBe(true);

    const sink = pane.sink;
    hostSync(4321, 'off');
    expect(screen.snapshot()?.syncEngaged).toBe(false);
    expect(await hostSynced()).toBe(false);
    // `browserViewport` alone persists the choice, once a measurement says what took over.
    expect(sink.updateParameters).not.toHaveBeenCalledWith(expect.objectContaining({ syncEngaged: expect.anything() }));
    // Disengaged, the pane's size goes nowhere.
    const sent = syncs(4321).length;
    pane.resize(900, 700);
    await vi.advanceTimersByTimeAsync(250);
    expect(syncs(4321)).toHaveLength(sent);
  });
});

describe('sync-to-pane while parked', () => {
  it('sends a resize made behind a hidden pane once its socket opens again', async () => {
    vi.useFakeTimers();
    try {
      installBrowserHost({ attach: async () => ({ ok: true, stream: 4321 }) });
      const pane = resizablePane();
      const controller = withPort('id', { session: 'sess', browserViewport: { mode: 'pane-sync' } }, 4321);
      controller.attachView(pane.sink);
      await vi.advanceTimersByTimeAsync(0);
      controller.setVisible(false);
      await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
      expect(controller.isParked()).toBe(true);

      pane.resize(1000, 700);
      await vi.advanceTimersByTimeAsync(250);
      expect(syncs(4321).at(-1)).toEqual([800, 600, 1]);

      // Unparked at the same port: the size it missed goes out.
      controller.setVisible(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(syncs(4321).at(-1)).toEqual([1000, 700, 1]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('parking', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('detach parks after the debounce and resets hasFrame', async () => {
    // Give the draw path a bitmap so hasFrame can flip true without a real canvas.
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 4, height: 4, close: vi.fn() })));

    const controller = withPort('id', { session: 'sess' }, 4321);
    const sink = makeSink();
    const handle = controller.attachView(sink);
    await vi.advanceTimersByTimeAsync(0);
    const socket = streamSocket(4321);
    expect(socket?.readyState).toBe(1);

    // One frame → draw → hasFrame true.
    emitFrame(socket, 'crisp');
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.snapshot().hasFrame).toBe(true);

    // Detach immediately drops hasFrame (the canvas DOM died with the unmount).
    handle.detach();
    expect(controller.snapshot().hasFrame).toBe(false);

    // After the debounce the connection is torn down (parked), and nothing
    // reconnects while detached.
    await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
    expect(socket?.readyState).toBe(3);
    expect(streamSockets(4321).length).toBe(1);
    expect(controller.isParked()).toBe(true);
  });
});

describe('a tab opened at a page while parked', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for the pane to be live again, then opens it (a Reopen into a hidden pane)', async () => {
    const host = installBrowserHost();
    const controller = withPort('id', { session: 'sess' }, 4321);
    controller.attachView(makeSink());
    await vi.advanceTimersByTimeAsync(0);
    const inputs = { docVisible: true, hostShown: true, workspaceShown: false, parked: false, covered: false };
    controller.setSight(inputs);
    await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
    expect(controller.isParked()).toBe(true);

    getAgentBrowserScreenController('id')!.tabs!.open!('https://reopened.example/');
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests('tab')).toEqual([]);

    controller.setSight({ ...inputs, workspaceShown: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.requests('tab')).toEqual([expect.objectContaining({ action: 'new', url: 'https://reopened.example/' })]);
  });
});

describe('diagnostics', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('answers its own record beside the host\'s, asking the host nothing else', async () => {
    const host = installBrowserHost({ diagnostics: () => ({ ok: true, diagnostics: { views: [] } }) });
    const controller = withPort('id', { session: 'sess' }, 4321);
    controller.attachView(makeSink());
    await vi.advanceTimersByTimeAsync(0);
    const inputs = { docVisible: true, hostShown: true, workspaceShown: false, parked: false, covered: false };
    controller.setSight(inputs);
    controller.setSight(inputs);
    await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
    expect(controller.isParked()).toBe(true);
    controller.setSight({ ...inputs, workspaceShown: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.isParked()).toBe(false);
    host.browser.mockClear();

    const { webview, host: hosted } = await controller.diagnostics();
    expect(hosted).toEqual({ views: [] });
    expect(host.browser.mock.calls.map(([request]) => request.op)).toEqual(['diagnostics']);
    // What hid the pane, and what it did then, are in its ring.
    const events = (webview.events as { event: string }[]).map((e) => e.event);
    expect(events.filter((event) => event === 'sight')).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining(['phase', 'park-requested', 'unpark-requested']));
  });

  it('asks no host for a Surface with no session yet', async () => {
    const host = installBrowserHost({ launch: () => new Promise(() => {}) });
    const controller = acquireAgentBrowserSurfaceController('id', { url: 'https://example.com/' });
    controller.attachView(makeSink());
    await vi.advanceTimersByTimeAsync(0);
    host.browser.mockClear();
    expect((await controller.diagnostics()).host).toBeNull();
    expect(host.browser).not.toHaveBeenCalled();
  });
});

describe('param-write buffering', () => {
  it('buffers writes while detached and flushes them on the next attach', async () => {
    // With no extra answers, only the stream socket exists.
    installBrowserHost();

    // Popped out ⇒ exempt from parking, so a detached (minimized) pane keeps its
    // stream observer and can still record a URL change.
    const controller = withPort('id', {
      session: 'sess', renderMode: 'agent-browser-popout', url: 'https://google.com/',
    }, 1111);
    const first = makeSink();
    const handle = controller.attachView(first);
    await flushMicrotasks();
    const socket = streamSocket(1111);

    handle.detach();
    // Observe a navigation while detached — the write must buffer, not drop.
    socket?.emitMessage(JSON.stringify({
      type: 'tabs',
      tabs: [{ tabId: 't1', title: 'Example', url: 'https://example.com/', active: true }],
    }));
    expect(first.updateParameters).not.toHaveBeenCalled();

    const second = makeSink();
    controller.attachView(second);
    expect(second.updateParameters).toHaveBeenCalledWith({ url: 'https://example.com/' });
  });
});

describe('updateParams', () => {
  it('does not loop when the view echoes a param the controller just wrote', async () => {
    const controller = withPort('id', { session: 'sess' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    const socket = streamSocket(1111);

    socket?.emitMessage(JSON.stringify({
      type: 'tabs',
      tabs: [{ tabId: 't1', title: 'Example', url: 'https://example.com/', active: true }],
    }));
    expect(sink.updateParameters).toHaveBeenCalledWith({ url: 'https://example.com/' });
    const writesBefore = sink.updateParameters.mock.calls.length;

    // The view feeds the echoed url back; the controller already has it, so no
    // re-write and no reconnect.
    controller.updateParams({ session: 'sess', url: 'https://example.com/' });
    expect(sink.updateParameters.mock.calls.length).toBe(writesBefore);
    expect(streamSockets(1111).length).toBe(1);
  });

  it('follows a headedness the host reports, for either provider', async () => {
    installBrowserHost();
    for (const [id, screencast, popout] of [['ab', 'agent-browser-screencast', 'agent-browser-popout'], ['pw', 'playwright-screencast', 'playwright-popout']] as const) {
      const controller = withPort(id, { renderMode: screencast, session: 'sess' }, 1111);
      controller.attachView(makeSink());
      await flushMicrotasks();
      // `surface.browser` records a native `open --headed` in params.
      controller.updateParams({ renderMode: popout, session: 'sess' });
      expect(controller.snapshot().poppedOut, id).toBe(true);
      expect(getAgentBrowserScreenController(id)!.snapshot().renderMode).toBe(popout);
    }
  });
});

describe('launch', () => {
  function launchHost(launch: NonNullable<BrowserAnswers['launch']>) {
    return installBrowserHost({ launch, attach: async () => ({ ok: true, stream: 9999 }) });
  }

  it('a session-less pane opens its page, binds the session the host answers with, and streams', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'dormouse_1_gui-abc', stream: 4321, binaryPath: '/usr/bin/agent-browser' }));
    // A restored pane whose launch never landed is the same pane.
    const controller = acquireAgentBrowserSurfaceController('id', {
      renderMode: 'agent-browser-screencast', url: 'https://page.example/', binaryPath: '/usr/bin/agent-browser',
    });
    const sink = makeSink();
    controller.attachView(sink);
    expect(controller.snapshot().phase).toBe('launching');
    await flushMicrotasks();

    expect(host.requests('launch')).toEqual([expect.objectContaining({
      provider: 'agent-browser', binding: { binaryPath: '/usr/bin/agent-browser' }, op: 'launch', url: 'https://page.example/', headed: false,
    })]);
    expect(sink.updateParameters).toHaveBeenCalledWith({ session: 'dormouse_1_gui-abc', binaryPath: '/usr/bin/agent-browser' });
    expect(streamSocket(4321)?.readyState).toBe(1);
    expect(host.requests('attach')).toEqual([]);
    // Driven as the session it bound.
    getAgentBrowserScreenController('id')!.chromeActions.reload();
    expect(host.browser).toHaveBeenLastCalledWith({
      provider: 'agent-browser', binding: { session: 'dormouse_1_gui-abc', binaryPath: '/usr/bin/agent-browser' }, op: 'history', dir: 'reload',
    });

    // Params that predate that write — a remounted view feeding them before its
    // flush — do not take the session away and launch again.
    controller.updateParams({ renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    controller.updateParams({ renderMode: 'agent-browser-screencast', url: 'https://page.example/', session: 'dormouse_1_gui-abc' });
    await flushMicrotasks();
    expect(host.requests('launch')).toHaveLength(1);
    expect(streamSockets(4321)).toHaveLength(1);
  });

  it('prepares without a view and hands all binding metadata to placement without another launch', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'prepared', stream: 4321,
      cwd: '/project', binaryPath: '/usr/bin/agent-browser', nativeIdentity: 'native' }));
    const params = { renderMode: 'agent-browser-screencast', url: 'http://localhost:5173/' } as const;
    const controller = acquireAgentBrowserSurfaceController('prepared', params);
    const ready = await controller.prepareForPlacement();
    expect(ready).toMatchObject({ status: 'ready', params: {
      session: 'prepared', cwd: '/project', binaryPath: '/usr/bin/agent-browser', nativeIdentity: 'native',
      browserViewport: expect.any(Object),
    } });
    if (ready.status !== 'ready') throw new Error('Expected prepared browser');
    controller.updateParams({ ...params, ...ready.params });
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    // The leaf already holds them.
    expect(sink.updateParameters).not.toHaveBeenCalled();
    expect(host.requests('launch')).toHaveLength(1);
    expect(host.requests('attach')).toHaveLength(0);
    expect(opens(host)).toHaveLength(0);
  });

  it.each(['agent-browser', 'playwright'] as const)('adopts configured pane-sync on first placement for %s', async (provider) => {
    const host = launchHost(async () => ({ ok: true, session: 'prepared', stream: 4321 }));
    host.platform.toolControl = vi.fn(async () => ({ status: 'browser-config' as const,
      config: { ...defaultBrowserViewportConfig(), defaultViewport: 'pane-sync' } }));
    const params = { renderMode: `${provider}-screencast` as const, url: 'http://localhost:5173/' };
    const controller = acquireAgentBrowserSurfaceController('prepared', params);
    const ready = await controller.prepareForPlacement();
    await flushMicrotasks();
    expect(syncs(4321)).toEqual([]);
    if (ready.status !== 'ready') throw new Error('Expected prepared browser');
    controller.updateParams({ ...params, ...ready.params });
    controller.attachView(resizablePane(640, 480).sink);
    await flushMicrotasks();
    expect(syncs(4321).at(-1)).toEqual([640, 480, window.devicePixelRatio || 1]);
    expect(ready.params).toMatchObject({ browserViewport: { mode: 'pane-sync' } });
    expect(host.requests('launch')).toHaveLength(1);
    expect(opens(host)).toHaveLength(0);
  });

  it('ignores late viewport configuration after binding a different browser', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'stale', stream: 4321 }));
    host.platform.toolControl = vi.fn(async () => ({ status: 'browser-config' as const,
      config: { ...defaultBrowserViewportConfig(), defaultViewport: 'pane-sync' } }));
    const params = { renderMode: 'agent-browser-screencast', url: 'http://localhost:5173/' } as const;
    const controller = acquireAgentBrowserSurfaceController('id', params);
    const sink = makeSink();
    controller.attachView(sink);
    controller.updateParams({ ...params, session: 'replacement', browserViewport: { mode: 'fixed', width: 800, height: 600 } });
    await flushMicrotasks();
    expect(host.requests('launch')).toHaveLength(0);
    expect(host.requests('attach')).toHaveLength(1);
    expect(sink.updateParameters).not.toHaveBeenCalledWith(expect.objectContaining({ browserViewport: expect.anything() }));
    expect(getAgentBrowserScreenController('id')?.viewportSetting?.()).toEqual({ mode: 'fixed', width: 800, height: 600 });
  });

  it('distinguishes cancelled preparation from readiness and closes a late session', async () => {
    const launch = pending();
    const host = launchHost(() => launch.promise);
    const params = { renderMode: 'agent-browser-popout', url: 'http://localhost:5173/' } as const;
    const controller = acquireAgentBrowserSurfaceController('prepared', params);
    const ready = controller.prepareForPlacement();
    await flushMicrotasks();
    await closeBrowserSurface('prepared', params);
    expect(await ready).toEqual({ status: 'cancelled' });
    launch.resolve({ ok: true, session: 'late', stream: 4321 });
    await flushMicrotasks();
    expect(host.requests('close')).toEqual([expect.objectContaining({ binding: { session: 'late' } })]);
  });

  it('opens in the session params name, headed for a pop-out, and binds it', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'dormouse_1_tool-t', stream: 4321 }));
    const controller = acquireAgentBrowserSurfaceController('id', {
      renderMode: 'agent-browser-popout', url: 'http://localhost:6006/', launchSession: 'dormouse_1_tool-t',
    });
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    expect(host.requests('launch')).toEqual([{
      provider: 'agent-browser', binding: { session: 'dormouse_1_tool-t' }, op: 'launch', url: 'http://localhost:6006/', headed: true,
    }]);
    expect(sink.updateParameters).toHaveBeenCalledWith({ session: 'dormouse_1_tool-t', launchSession: undefined, launchFallback: undefined });
  });

  it('opens a Tool run\'s held state on its first launch alone, and remembers the page without it', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'dormouse_1_tool-t', stream: 4321 }));
    const first = 'http://localhost:6006/cap/view?rehydrate=%7B%22v%22%3A1%2C%22fragment%22%3A%22h%22%7D';
    const controller = acquireAgentBrowserSurfaceController('id', {
      surfaceType: 'tool', renderMode: 'agent-browser-screencast', url: 'http://localhost:6006/cap/view', launchSession: 'dormouse_1_tool-t', toolFirstLoad: first,
    });
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    expect(host.requests('launch')).toEqual([expect.objectContaining({ op: 'launch', url: first })]);
    expect(sink.updateParameters).toHaveBeenCalledWith(expect.objectContaining({ session: 'dormouse_1_tool-t', toolFirstLoad: undefined }));
    // The page's address before it drops the parameter is remembered without it.
    streamSocket(4321)?.emitMessage(JSON.stringify({ type: 'url', url: first }));
    expect(sink.updateParameters).not.toHaveBeenCalledWith(expect.objectContaining({ url: first }));
    expect(getAgentBrowserScreenController('id')!.chrome().url).toBe('http://localhost:6006/cap/view');
  });

  it('a failed launch says why, in the pane and to whoever awaited it', async () => {
    installBrowserHost({ launch: async () => ({ ok: false }) });
    const controller = acquireAgentBrowserSurfaceController('pw', { renderMode: 'playwright-screencast', url: 'https://page.example/' });
    expect(await controller.prepareForPlacement()).toEqual({ status: 'failed', error: 'Could not open playwright' });
    expect(controller.snapshot()).toMatchObject({ phase: 'ended', error: 'Could not open playwright' });
    expect(WebSocketMock.instances).toHaveLength(0);
  });

  it('a Surface closed mid-launch closes the browser that comes up', async () => {
    const launch = pending();
    const host = launchHost(() => launch.promise);
    const controller = acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    controller.attachView(makeSink());
    await flushMicrotasks();

    closeBrowserSurface('id', { surfaceType: 'browser', renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    expect(host.requests('close')).toEqual([]);

    launch.resolve({ ok: true, session: 'dormouse_1_gui-late', stream: 4321 });
    await flushMicrotasks();
    expect(host.requests('close')).toEqual([{ provider: 'agent-browser', binding: { session: 'dormouse_1_gui-late' }, op: 'close' }]);
    expect(WebSocketMock.instances).toHaveLength(0);
  });

  it('a navigation out of a failed launch launches at its page, and loads it once', async () => {
    const answers: BrowserResult[] = [{ ok: false, error: 'boom' }, { ok: true, session: 'dormouse_1_gui-n', stream: 4321 }];
    const host = launchHost(async () => answers.shift()!);
    acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: 'https://page.example/' }).attachView(makeSink());
    await flushMicrotasks();

    getAgentBrowserScreenController('id')!.chromeActions.navigate('https://next.example/');
    await flushMicrotasks();
    expect(host.requests('launch').at(-1)).toEqual(expect.objectContaining({ provider: 'agent-browser', binding: {}, op: 'launch', url: 'https://next.example/', headed: false }));
    expect(streamSocket(4321)?.readyState).toBe(1);
    expect(opens(host)).toEqual([]);
  });

  it('a Tool re-framed while its browser opens goes to the new page once live', async () => {
    const launch = pending();
    const host = launchHost(() => launch.promise);
    const controller = acquireAgentBrowserSurfaceController('id', {
      renderMode: 'agent-browser-screencast', url: 'http://localhost:6006/', launchSession: 'dormouse_1_tool-t',
    });
    controller.attachView(makeSink());
    await flushMicrotasks();

    // A new announcement: the same session, another page.
    controller.updateParams({ renderMode: 'agent-browser-screencast', url: 'http://localhost:6007/docs', launchSession: 'dormouse_1_tool-t' });
    launch.resolve({ ok: true, session: 'dormouse_1_tool-t', stream: 4321 });
    await flushMicrotasks();
    expect(streamSocket(4321)?.readyState).toBe(1);
    expect(opens(host)).toEqual(['http://localhost:6007/docs']);
  });

  it('ignores params that predate the session its launch bound', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'dormouse_1_gui-abc', stream: 4321 }));
    const controller = acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    controller.attachView(makeSink());
    await flushMicrotasks();

    // A remounted view feeds the params it rendered with, before the write shows.
    controller.updateParams({ renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    await flushMicrotasks();
    expect(host.requests('launch')).toHaveLength(1);
    expect(streamSocket(4321)?.readyState).toBe(1);
  });

  it('never closes the session a launch opened when the Surface has since bound it', async () => {
    const launch = pending();
    const host = launchHost(() => launch.promise);
    const controller = acquireAgentBrowserSurfaceController('id', {
      renderMode: 'agent-browser-screencast', url: 'http://localhost:6006/', launchSession: 'dormouse_1_tool-t',
    });
    controller.attachView(makeSink());
    await flushMicrotasks();

    controller.updateParams({ renderMode: 'agent-browser-screencast', url: 'http://localhost:6006/', session: 'dormouse_1_tool-t' });
    controller.handOver(4321);
    launch.resolve({ ok: true, session: 'dormouse_1_tool-t', stream: 4321 });
    await flushMicrotasks();
    expect(host.requests('close')).toEqual([]);
    expect(streamSocket(4321)?.readyState).toBe(1);
  });

  it('lets a fresh GUI launch resolve its own binary and retains the returned binding', async () => {
    const host = launchHost(async () => ({ ok: true, session: 'dormouse_1_gui-b', stream: 4321, binaryPath: '/opt/ab/agent-browser' }));
    acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: 'https://page.example/' }).attachView(makeSink());
    await flushMicrotasks();
    expect(host.requests('launch')).toEqual([expect.objectContaining({
      provider: 'agent-browser', binding: {}, op: 'launch', url: 'https://page.example/', headed: false,
    })]);
    expect(host.requests('view')[0].binding).toMatchObject({ binaryPath: '/opt/ab/agent-browser' });
  });

  it('tells the Wall about a failed launch, once a view is attached to hear it', async () => {
    launchHost(async () => ({ ok: false, error: 'boom' }));
    const controller = acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    const first = makeSink();
    const handle = controller.attachView(first);
    handle.detach();
    await flushMicrotasks();
    expect(first.launchFailed).not.toHaveBeenCalled();
    const second = makeSink();
    controller.attachView(second);
    expect(second.launchFailed).toHaveBeenCalledExactlyOnceWith('boom');
  });

  it('a launch released without a close leaves a session it named, and closes one the host minted', async () => {
    const answers: Array<(res: BrowserResult) => void> = [];
    const host = launchHost(() => new Promise((resolve) => { answers.push(resolve); }));
    const named = acquireAgentBrowserSurfaceController('named', { renderMode: 'agent-browser-screencast', url: 'https://page.example/', launchSession: 'dormouse_1_tool-t' });
    named.attachView(makeSink());
    const minted = acquireAgentBrowserSurfaceController('minted', { renderMode: 'agent-browser-screencast', url: 'https://page.example/' });
    minted.attachView(makeSink());
    await flushMicrotasks();

    // A Workspace transfer: the destination opens the same named session.
    disposeAgentBrowserSurfaceController('named');
    disposeAgentBrowserSurfaceController('minted');
    answers[0]({ ok: true, session: 'dormouse_1_tool-t', stream: 4321 });
    answers[1]({ ok: true, session: 'dormouse_1_gui-x', stream: 4322 });
    await flushMicrotasks();
    expect(host.requests('close')).toEqual([{ provider: 'agent-browser', binding: { session: 'dormouse_1_gui-x' }, op: 'close' }]);
  });
});

describe('a closed Surface and the next launch into its session', () => {
  // A Tool swapped to its embed and back, or re-framed after its dev server
  // restarts, while its browser was still coming up: the Surface closes, and
  // the next launch opens the same `tool.<leafId>` session. The host orders
  // the two (docs/specs/dor-browser.md → "Browser Host"), so these run the
  // controller against the real one.
  const session = 'dormouse_1_tool-t';
  const page = 'http://localhost:6006/';
  /** `deliver` stands in for the transport: it hands a request to the host,
   *  by default at once. */
  function realHost(deliver: (request: BrowserRequest, send: () => Promise<BrowserResult>) => Promise<BrowserResult> = (_request, send) => send()) {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const browser = vi.fn((request: BrowserRequest) => deliver(request, () => host.request(request)));
    setPlatform(Object.assign(new FakePtyAdapter(), { browserProviders: ['agent-browser'] as const, browser }));
    // What the host did to the session's browser: bring it up, or close it.
    const lifecycle = () => fake.calls.filter((call) => /^(stop|open|close) /.test(call));
    return { fake, browser, lifecycle };
  }
  /** `id`'s work into the session is held in the host (at its `stop`): close
   *  `id`, start the next launch into the session, let the work land, and
   *  check the close came after it and the next launch after the close. */
  async function expectNextLaunchAfterClose(host: ReturnType<typeof realHost>, id: string, work: string[]) {
    void closeBrowserSurface(id, {});
    const next = acquireAgentBrowserSurfaceController('next', { renderMode: 'agent-browser-screencast', url: page, launchSession: session });
    next.attachView(makeSink());
    await flushMicrotasks();
    expect(host.lifecycle()).toEqual([`stop ${session}`]);

    host.fake.release(`stop ${session}`);
    await vi.waitFor(() => expect(next.snapshot().phase).toBe('live'));
    expect(host.lifecycle()).toEqual([...work, `close ${session}`, `stop ${session}`, `open ${session} blank`]);
  }

  it.each([
    ['bound to the session', false],
    ['still launching it', true],
  ])('sends the next launch only once the close of a Surface %s is answered, on a transport that delivers the launch first', async (_name, launching) => {
    // Tauri runs each command on a worker pool, so a close and a launch sent
    // an instant apart can reach the host in either order.
    let deliverClose!: () => void;
    const closeHeld = new Promise<void>((resolve) => { deliverClose = resolve; });
    const host = realHost((request, send) => (request.op === 'close' ? closeHeld.then(send) : send()));
    if (launching) {
      host.fake.gate(`stop ${session}`);
      acquireAgentBrowserSurfaceController('first', { renderMode: 'agent-browser-screencast', url: page, launchSession: session }).attachView(makeSink());
    } else {
      withPort('first', { session, url: page }, 1111).attachView(makeSink());
    }
    await flushMicrotasks();
    const firstWork = launching ? [`stop ${session}`] : [];

    void closeBrowserSurface('first', {});
    const next = acquireAgentBrowserSurfaceController('next', { renderMode: 'agent-browser-screencast', url: page, launchSession: session });
    next.attachView(makeSink());
    await flushMicrotasks();
    // The close is still on its way, so the next launch has not been sent.
    const sent = () => host.browser.mock.calls.map(([request]) => request.op).filter((op) => op === 'close' || op === 'launch');
    expect(sent()).toEqual([...(launching ? ['launch'] : []), 'close']);
    expect(host.lifecycle()).toEqual(firstWork);

    deliverClose();
    if (launching) host.fake.release(`stop ${session}`);
    await vi.waitFor(() => expect(next.snapshot().phase).toBe('live'));
    expect(host.lifecycle()).toEqual([
      ...(launching ? [`stop ${session}`, `open ${session} blank`] : []),
      `close ${session}`, `stop ${session}`, `open ${session} blank`,
    ]);
  });

  it.each([
    ['launch naming it', 'launch'],
    ['pop-out', 'launch'],
    ['attach relaunching it', 'attach'],
  ] as const)('a Surface closed while its own %s is on its way opens nothing, though the close reaches the host first', async (name, op) => {
    // Tauri runs each command on a worker pool, so a request sent an instant
    // before the close can reach the host after it.
    let deliver!: () => void;
    const held = new Promise<void>((resolve) => { deliver = resolve; });
    const host = realHost((request, send) => (request.op === op ? held.then(send) : send()));
    if (name === 'launch naming it') {
      acquireAgentBrowserSurfaceController('first', { renderMode: 'agent-browser-screencast', url: page, launchSession: session }).attachView(makeSink());
    } else if (name === 'pop-out') {
      const first = withPort('first', { session, url: page }, 1111);
      first.attachView(makeSink());
      await flushMicrotasks();
      first.setRenderMode('agent-browser-popout');
    } else {
      acquireAgentBrowserSurfaceController('first', { session, url: page }).attachView(makeSink());
    }
    await flushMicrotasks();
    const sent = host.browser.mock.calls.map(([request]) => request).find((request) => request.op === op) as { requestId?: string };
    expect(sent.requestId).toEqual(expect.any(String));

    await closeBrowserSurface('first', {});
    expect(host.browser.mock.calls.map(([request]) => request).find((request) => request.op === 'close')).toMatchObject({ cancels: [sent.requestId] });
    deliver();
    // Every request answered, the late one included.
    await Promise.all(host.browser.mock.results.map(({ value }) => value));
    expect(host.lifecycle()).toEqual([`close ${session}`]);
  });

  it('closes a launch that was opening it before the next launch', async () => {
    const host = realHost();
    host.fake.gate(`stop ${session}`);
    acquireAgentBrowserSurfaceController('first', { renderMode: 'agent-browser-screencast', url: page, launchSession: session })
      .attachView(makeSink());
    await flushMicrotasks();
    await expectNextLaunchAfterClose(host, 'first', [`stop ${session}`, `open ${session} blank`]);
  });

  it('a launch closed before its turn opens nothing', async () => {
    const host = realHost();
    host.fake.gate(`stop ${session}`);
    acquireAgentBrowserSurfaceController('first', { renderMode: 'agent-browser-screencast', url: page, launchSession: session })
      .attachView(makeSink());
    await flushMicrotasks();
    void closeBrowserSurface('first', {});
    acquireAgentBrowserSurfaceController('next', { renderMode: 'agent-browser-screencast', url: page, launchSession: session })
      .attachView(makeSink());
    await flushMicrotasks();
    // Swapped away again before the first launch landed.
    const closed = closeBrowserSurface('next', {});
    host.fake.release(`stop ${session}`);
    await closed;
    expect(host.lifecycle()).toEqual([`stop ${session}`, `open ${session} blank`, `close ${session}`, `close ${session}`]);
  });

  it('closes a pop-out that was relaunching it before the next launch', async () => {
    const host = realHost();
    const first = withPort('first', { session, url: page }, 1111);
    first.attachView(makeSink());
    await flushMicrotasks();
    host.fake.gate(`stop ${session}`);
    first.setRenderMode('agent-browser-popout');
    await flushMicrotasks();
    await expectNextLaunchAfterClose(host, 'first', [`stop ${session}`, `open ${session} ${page} headed`]);
  });

  it('closes an attach that was relaunching it before the next launch', async () => {
    const host = realHost();
    // Gone, but its name still held: the relaunch stops it first.
    host.fake.provider.find = async () => ({ gone: 'not running', named: true });
    host.fake.gate(`stop ${session}`);
    acquireAgentBrowserSurfaceController('first', { session, url: page }).attachView(makeSink());
    await flushMicrotasks();
    expect(host.browser).toHaveBeenCalledWith(expect.objectContaining({ op: 'attach', url: page }));
    await expectNextLaunchAfterClose(host, 'first', [`stop ${session}`, `open ${session} blank`]);
  });
});

describe('attach', () => {
  function attachHost(attach: NonNullable<BrowserAnswers['attach']>) {
    return installBrowserHost({ attach });
  }

  it('a restored pane attaches at the page and presentation it had', async () => {
    const host = attachHost(async () => ({ ok: true, stream: 2222 }));
    const controller = acquireAgentBrowserSurfaceController('id', {
      session: 'sess', renderMode: 'agent-browser-popout', url: 'https://restored.example/',
    });
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    expect(host.requests('attach')).toEqual([onSess({ op: 'attach', url: 'https://restored.example/', headed: true })]);
    expect(streamSocket(2222)?.readyState).toBe(1);
  });

  it('streams from a port `dor` hands over, out of `ended` too', async () => {
    attachHost(async () => ({ ok: false, error: 'not running' }));
    const controller = acquireAgentBrowserSurfaceController('id', { session: 'sess', url: 'https://page.example/' });
    controller.attachView(makeSink());
    await flushMicrotasks();
    expect(controller.snapshot().phase).toBe('ended');

    handOverBrowserStream('id', { session: 'sess', url: 'https://page.example/' }, 4321);
    await flushMicrotasks();
    expect(controller.snapshot().phase).toBe('live');
    expect(streamSocket(4321)?.readyState).toBe(1);
  });

  it('a browser that cannot be reopened says why', async () => {
    attachHost(async () => ({ ok: false, error: 'agent-browser binary not found' }));
    const controller = acquireAgentBrowserSurfaceController('id', { session: 'sess', url: 'https://restored.example/' });
    controller.attachView(makeSink());
    await flushMicrotasks();
    expect(controller.snapshot()).toMatchObject({ phase: 'ended', error: 'agent-browser binary not found' });
    expect(WebSocketMock.instances).toHaveLength(0);
  });

  /** A live pane on 1111, parked. */
  async function parkedAt1111(attach: NonNullable<BrowserAnswers['attach']>) {
    const host = attachHost(attach);
    const controller = withPort('id', { session: 'sess', url: 'https://page.example/', browserViewport: { mode: 'pane-sync' } }, 1111);
    controller.attachView(makeSink());
    await vi.advanceTimersByTimeAsync(0);
    expect(streamSocket(1111)?.readyState).toBe(1);
    controller.setVisible(false);
    await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
    expect(controller.isParked()).toBe(true);
    expect(streamSocket(1111)?.readyState).toBe(3);
    return { host, controller };
  }

  it('never attaches while parked, and an unpark whose port still answers asks the host nothing', async () => {
    vi.useFakeTimers();
    try {
      const { host, controller } = await parkedAt1111(async () => ({ ok: true, stream: 2222 }));
      // Hidden and shown again, a headless pane never left `live` for its view.
      expect(controller.snapshot().phase).toBe('live');
      controller.setVisible(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(streamSockets(1111)).toHaveLength(2);
      expect(streamSocket(1111)?.readyState).toBe(1);
      expect(host.requests('attach')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unpark whose port fails asks the host, without a page, where the stream moved', async () => {
    vi.useFakeTimers();
    try {
      const { host, controller } = await parkedAt1111(async () => ({ ok: true, stream: 2222 }));
      WebSocketMock.failPorts.add(1111);
      controller.setVisible(true);
      await vi.advanceTimersByTimeAsync(0);
      // Without a page: a daemon gone while hidden has ended, it is not
      // relaunched behind the user's back.
      expect(host.requests('attach')).toEqual([onSess({ op: 'attach', url: undefined, headed: false })]);
      expect(streamSocket(2222)?.readyState).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['answers', true, false],
    ['answers, with a page asked for meanwhile', true, true],
    ['has gone away', false, true],
  ])('an unpark catches up only once the port it parked at %s', async (_name, answers, askedMeanwhile) => {
    vi.useFakeTimers();
    try {
      const host = attachHost(async () => ({ ok: false, error: 'not running' }));
      // What reaches the browser: a stream URL is only the host's to build.
      const sent = () => host.browser.mock.calls.map(([request]) => request).filter((request) => request.op !== 'view');
      const sink = makeSink();
      let size = { width: 800, height: 600 };
      layOut(sink.viewport, () => size);
      const controller = withPort('id', { session: 'sess', url: 'https://page.example/', browserViewport: { mode: 'pane-sync' } }, 1111);
      controller.attachView(sink);
      await vi.advanceTimersByTimeAsync(0);
      controller.setVisible(false);
      await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
      expect(controller.isParked()).toBe(true);
      // While hidden: the Door comes back at another size, and a page is asked for.
      size = { width: 1000, height: 700 };
      getAgentBrowserScreenController('id')!.chromeActions.navigate('https://next.example/');
      host.browser.mockClear();

      // The resize and the page asked for while hidden wait for the stream, so
      // a daemon gone meanwhile is found ended rather than driven.
      if (!answers) WebSocketMock.failPorts.add(1111);
      controller.setVisible(true);
      // Asked for before the stream opens: sent at once — the host refuses it
      // if the daemon is gone — superseding the page asked for while hidden.
      if (askedMeanwhile) getAgentBrowserScreenController('id')!.chromeActions.navigate('https://later.example/');
      await vi.advanceTimersByTimeAsync(250);
      const later = askedMeanwhile ? [onSess({ op: 'navigate', url: 'https://later.example/' })] : [];
      if (answers) {
        expect(sent()).toEqual([
          ...later,
          ...(askedMeanwhile ? [] : [onSess({ op: 'navigate', url: 'https://next.example/' })]),
        ]);
        expect(syncs(1111).at(-1)).toEqual([1000, 700, 1]);
      } else {
        expect(sent()).toEqual([...later, onSess({ op: 'attach', headed: false })]);
        expect(controller.snapshot().phase).toBe('ended');
        expect(syncs(1111)).not.toContainEqual([1000, 700, 1]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('an unpark the host cannot place ends', async () => {
    vi.useFakeTimers();
    try {
      const { controller } = await parkedAt1111(async () => ({ ok: false, error: 'not running' }));
      WebSocketMock.failPorts.add(1111);
      controller.setVisible(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.snapshot()).toMatchObject({ phase: 'ended', error: undefined });
    } finally {
      vi.useRealTimers();
    }
  });

  it('a headless browser that drops ends, reached again only through attach or a handed-over port', async () => {
    const host = attachHost(async () => ({ ok: true, stream: 3333 }));
    const controller = withPort('id', { session: 'sess', url: 'https://page.example/' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    const socket = streamSocket(1111)!;
    // Not yet reported connected: still coming up, not gone.
    socket.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false }));
    expect(controller.snapshot().phase).toBe('live');
    socket.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: true }));
    socket.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false }));
    expect(controller.snapshot().phase).toBe('ended');
    expect(socket.readyState).toBe(3);
    expect(host.requests('attach')).toEqual([]);

    // `dor agent-browser open` brings it back on the port it had.
    handOverBrowserStream('id', { session: 'sess', url: 'https://page.example/' }, 1111);
    await flushMicrotasks();
    expect(controller.snapshot().phase).toBe('live');
    expect(streamSockets(1111)).toHaveLength(2);

    // Ended again, a URL-bar navigation attaches — never a daemon command, which
    // would start a daemon on a port nobody learns. Its daemon was still up, so
    // attach only found it: the page opens once live.
    streamSocket(1111)!.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: true }));
    streamSocket(1111)!.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false }));
    getAgentBrowserScreenController('id')!.chromeActions.navigate('https://next.example/');
    expect(host.requests('navigate')).toEqual([]);
    expect(host.requests('attach')).toEqual([expect.objectContaining(onSess({ op: 'attach', url: 'https://next.example/', headed: false }))]);
    await flushMicrotasks();
    expect(streamSocket(3333)?.readyState).toBe(1);
    expect(host.requests('navigate')).toEqual([onSess({ op: 'navigate', url: 'https://next.example/' })]);
  });

  it('a navigation that relaunches a gone daemon loads its page once', async () => {
    const host = attachHost(async () => ({ ok: false, error: 'not running' }));
    acquireAgentBrowserSurfaceController('id', { session: 'sess', url: 'https://page.example/' }).attachView(makeSink());
    await flushMicrotasks();
    host.answers.attach = async () => ({ ok: true, stream: 3333, relaunched: true });

    getAgentBrowserScreenController('id')!.chromeActions.navigate('https://next.example/');
    await flushMicrotasks();
    expect(host.requests('attach').at(-1)).toEqual(expect.objectContaining(onSess({ op: 'attach', url: 'https://next.example/', headed: false })));
    expect(streamSocket(3333)?.readyState).toBe(1);
    expect(opens(host)).toEqual([]);
  });

  it('does not query the daemon while a relaunch is in flight', async () => {
    const host = attachHost(async () => ({ ok: true, stream: 9999 }));
    host.answers.launch = () => new Promise<never>(() => {});

    const controller = withPort('id', { session: 'sess' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    expect(host.requests('launch')).toEqual([onSess({ op: 'launch', url: undefined, headed: true })]);
    host.browser.mockClear();

    // A stream drop mid-relaunch must not spawn a competing daemon.
    streamSocket(1111)?.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false }));
    await flushMicrotasks();
    expect(host.browser).not.toHaveBeenCalled();
  });
});

describe('dispose', () => {
  it('tears down the socket, timers, and screen registration', async () => {
    const controller = withPort('id', { session: 'sess' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    const socket = streamSocket(1111);
    expect(socket?.readyState).toBe(1);
    expect(getAgentBrowserScreenController('id')).not.toBeNull();

    disposeAgentBrowserSurfaceController('id');

    expect(socket?.readyState).toBe(3);
    expect(getAgentBrowserScreenController('id')).toBeNull();
    expect(getAgentBrowserSurfaceController('id')).toBeNull();
  });
});

describe('closeBrowserSurface', () => {
  function closeHost() {
    const popOut = pending();
    const host = installBrowserHost({ launch: () => popOut.promise });
    const closes = () => host.requests('close');
    return { host, closes, resolvePopOut: popOut.resolve };
  }

  it('closes the session once, at once, even with a relaunch in flight', async () => {
    const { closes, resolvePopOut } = closeHost();
    const controller = withPort('id', { session: 'sess' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');

    closeBrowserSurface('id', { renderMode: 'agent-browser-popout', session: 'sess' });
    expect(closes()).toHaveLength(1);
    expect(getAgentBrowserSurfaceController('id')).toBeNull();

    // The host runs that close after the relaunch, so closing again when it
    // lands would close whoever launched the session next.
    resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    expect(closes()).toHaveLength(1);
    expect(streamSockets(3456)).toHaveLength(0);
  });

  it('closes the session a launch names, at once', async () => {
    const launch = pending();
    const host = installBrowserHost({ launch: () => launch.promise });
    acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: 'http://localhost:6006/', launchSession: 'dormouse_1_tool-t', binaryPath: '/opt/agent-browser' })
      .attachView(makeSink());
    await flushMicrotasks();

    void closeBrowserSurface('id', {});
    // Through the binding the launch used, so the host orders the two.
    expect(host.requests('close')).toEqual([{ provider: 'agent-browser', binding: host.requests('launch')[0].binding, op: 'close' }]);
    expect(host.requests('close')[0].binding).toMatchObject({ session: 'dormouse_1_tool-t', binaryPath: '/opt/agent-browser' });
    launch.resolve({ ok: true, session: 'dormouse_1_tool-t', stream: 4321 });
    await flushMicrotasks();
    expect(host.requests('close')).toHaveLength(1);
  });

  it('cancels only its own requests the host has not answered', async () => {
    const popIn = pending();
    const answers = [Promise.resolve<BrowserResult>({ ok: true, stream: 3456 }), popIn.promise];
    const host = installBrowserHost({ launch: () => answers.shift()! });
    const controller = withPort('id', { session: 'sess' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    // A pop-out the host answered, then a pop-in still on its way.
    controller.setRenderMode('agent-browser-popout');
    await flushMicrotasks();
    controller.setRenderMode('agent-browser-screencast');
    await flushMicrotasks();

    void closeBrowserSurface('id', {});
    const sent = host.browser.mock.calls.map(([request]) => request as BrowserRequest & { requestId?: string; cancels?: string[] });
    const [popOut, pendingPopIn] = sent.filter((request) => request.op === 'launch');
    expect(popOut.requestId).not.toBe(pendingPopIn.requestId);
    expect(sent.find((request) => request.op === 'close')?.cancels).toEqual([pendingPopIn.requestId]);
  });

  it('a release that closes nothing leaves a relaunch in flight to whoever holds the session next', async () => {
    const { closes, resolvePopOut } = closeHost();
    const controller = withPort('id', { session: 'sess' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');

    disposeAgentBrowserSurfaceController('id');
    resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    expect(closes()).toHaveLength(0);
  });

  it('closes a session no controller holds from its params, with only a checked binary', async () => {
    const { host } = closeHost();
    closeBrowserSurface('never-mounted', { surfaceType: 'browser', renderMode: 'agent-browser-screencast', session: 'sess', binaryPath: '/usr/bin/curl' });
    closeBrowserSurface('iframe', { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/' });
    expect(host.browser).toHaveBeenCalledExactlyOnceWith(onSess({ op: 'close' }));
  });
});

describe('relaunch (pop-out / pop-in)', () => {
  /** A host whose pop-out (a headed relaunch) waits for `resolvePopOut`, and
   *  whose pop-in answers port 5555. */
  function relaunchHost() {
    const popOut = pending();
    const host = installBrowserHost({
      attach: async () => ({ ok: true, stream: 9999 }),
      launch: (request) => request.headed ? popOut.promise : Promise.resolve({ ok: true, stream: 5555 }),
    });
    /** The relaunches of a bound session, headed (pop-outs) or not (pop-ins). */
    const relaunches = (headed: boolean) => host.requests('launch').filter((request) => request.binding.session !== undefined && request.headed === headed);
    return { ...host, resolvePopOut: popOut.resolve, relaunches };
  }

  it('drops the stream up front and connects to the host\'s port only once the relaunch ends', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    const old = streamSocket(1111);
    expect(old?.readyState).toBe(1);

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    await flushMicrotasks();
    // The host is about to close this browser and kill its daemon: the old
    // socket is released now rather than left to fail into "ended"/recovery.
    expect(old?.readyState).toBe(3);
    expect(controller.snapshot().phase).toBe('relaunching');
    expect(controller.snapshot().poppedOut).toBe(true);
    // No viewer socket while the relaunch is in flight, headed or not.
    expect(host.requests('view')).toEqual([onSess({ op: 'view', stream: 1111 })]);

    host.resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    expect(controller.snapshot().phase).toBe('live');
    expect(streamSockets(3456).length).toBe(1);
    expect(streamSockets(1111).length).toBe(1);
    // The popped-out window's viewer: its page and its close, no frames.
    expect(host.requests('view').at(-1)).toEqual(onSess({ op: 'view', stream: 3456, headed: true }));
    expect(host.requests('attach')).toEqual([]);
  });

  it('ignores a second pop-out or pop-in while one is in flight', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    controller.popIn();
    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    await flushMicrotasks();

    expect(host.relaunches(true)).toHaveLength(1);
    expect(host.relaunches(false)).toHaveLength(0);
    expect(controller.snapshot().poppedOut).toBe(true);

    host.resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    controller.popIn();
    expect(host.relaunches(false)).toHaveLength(1);
  });

  it('pop-in while the first launch is in flight waits for the browser', async () => {
    const host = relaunchHost();
    // The first launch opens a new session, and never answers.
    host.answers.launch = () => new Promise<never>(() => {});
    const controller = acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-popout', url: 'https://page.example/' });
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    controller.popIn();
    expect(host.requests('launch')).toEqual([{ provider: 'agent-browser', binding: {}, op: 'launch', url: 'https://page.example/', headed: true }]);
    expect(controller.snapshot()).toMatchObject({ poppedOut: true, phase: 'launching' });
    expect(sink.updateParameters).not.toHaveBeenCalledWith({ renderMode: 'agent-browser-screencast' });
  });

  it('a relaunch carries the URL the stream committed, not the one the last tabs snapshot reported', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess', url: 'https://before.example/' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    const socket = streamSocket(1111);
    socket?.emitMessage(JSON.stringify({
      type: 'tabs',
      tabs: [{ tabId: 't1', title: 'Before', url: 'https://before.example/', active: true }],
    }));
    // A navigation commits to a page that is still loading: `tabs` will not
    // refresh until the load completes.
    socket?.emitMessage(JSON.stringify({ type: 'url', url: 'https://slow.example/' }));
    expect(getAgentBrowserScreenController('id')?.chrome().url).toBe('https://slow.example/');
    expect(getAgentBrowserScreenController('id')?.chrome().title).toBeNull();
    expect(sink.updateParameters).toHaveBeenCalledWith({ url: 'https://slow.example/' });

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    expect(host.relaunches(true)).toEqual([onSess({ op: 'launch', url: 'https://slow.example/', headed: true })]);
  });

  it('relaunches at the last page the host can reopen, not a file: or data: tab', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess', url: 'https://before.example/' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    const socket = streamSocket(1111);
    socket?.emitMessage(JSON.stringify({ type: 'url', url: 'https://app.example/report' }));
    socket?.emitMessage(JSON.stringify({ type: 'url', url: 'file:///tmp/report.html' }));
    // The header shows the page; the restorable URL stays the last http(s) one.
    expect(getAgentBrowserScreenController('id')?.chrome().url).toBe('file:///tmp/report.html');
    expect(sink.updateParameters).not.toHaveBeenCalledWith({ url: 'file:///tmp/report.html' });

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    expect(host.relaunches(true)).toEqual([onSess({ op: 'launch', url: 'https://app.example/report', headed: true })]);
  });

  it('clears a stale title when navigation commits at the same URL', async () => {
    const controller = withPort('id', {
      session: 'sess', url: 'https://same.example/',
    }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    const socket = streamSocket(1111);
    socket?.emitMessage(JSON.stringify({
      type: 'tabs',
      tabs: [{ tabId: 't1', title: 'Before reload', url: 'https://same.example/', active: true }],
    }));
    expect(getAgentBrowserScreenController('id')?.chrome().title).toBe('Before reload');

    socket?.emitMessage(JSON.stringify({ type: 'url', url: 'https://same.example/' }));

    expect(getAgentBrowserScreenController('id')?.chrome()).toMatchObject({
      url: 'https://same.example/',
      title: null,
    });
    expect(sink.setTitle).toHaveBeenLastCalledWith('same.example');
    const titleWrites = sink.setTitle.mock.calls.length;

    socket?.emitMessage(JSON.stringify({ type: 'url', url: 'https://same.example/' }));
    expect(sink.setTitle).toHaveBeenCalledTimes(titleWrites);
  });

  it('reaches no daemon from the header, Display modal, tabs, sync or edit chords mid-relaunch, and carries a navigation to the new browser', async () => {
    const host = relaunchHost();
    const pane = resizablePane();
    vi.useFakeTimers();
    try {
      const controller = withPort('id', { session: 'sess' }, 1111);
      controller.attachView(pane.sink);
      await vi.advanceTimersByTimeAsync(0);
      streamSocket(1111)?.emitMessage(JSON.stringify({
        type: 'tabs',
        tabs: [
          { tabId: 't1', title: 'One', url: 'https://one.example/', active: true },
          { tabId: 't2', title: 'Two', url: 'https://two.example/', active: false },
        ],
      }));
      const screen = getAgentBrowserScreenController('id')!;
      screen.actions.setRenderMode?.('agent-browser-popout');
      expect(host.relaunches(true)).toHaveLength(1);
      host.browser.mockClear();

      screen.chromeActions.back();
      screen.chromeActions.forward();
      screen.chromeActions.reload();
      screen.chromeActions.navigate('https://first.example/');
      screen.chromeActions.navigate('https://latest.example/');
      void screen.actions.applyViewportSetting?.({ mode: 'fixed', width: 1024, height: 768, dpr: 2 }).catch(() => {});
      screen.actions.engageSync();
      const [first, second] = controller.snapshot().tabs;
      controller.tabActions.select(second.tabId);
      controller.tabActions.close(first.tabId);
      controller.tabActions.open!();
      pane.resize(900, 700);
      await vi.advanceTimersByTimeAsync(250);
      controller.handleKeyDownLike({ key: 'a', code: 'KeyA', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false });
      await vi.advanceTimersByTimeAsync(0);
      // Nothing at all reaches the host: no command, no edit, no capture.
      expect(host.browser).not.toHaveBeenCalled();

      // The relaunch lands: only the latest navigation runs, once.
      host.resolvePopOut({ ok: true, stream: 3456 });
      await vi.advanceTimersByTimeAsync(0);
      expect(host.requests('navigate')).toEqual([onSess({ op: 'navigate', url: 'https://latest.example/' })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps sync-to-pane out of a pop-in gap, and re-syncs once the headless browser streams', async () => {
    const host = relaunchHost();
    const popIn = pending();
    host.answers.launch = () => popIn.promise;
    const controller = withPort('id', { session: 'sess', renderMode: 'agent-browser-popout' }, 1111);
    const sink = makeSink();
    layOut(sink.viewport, () => ({ width: 800, height: 600 }));
    controller.attachView(sink);
    await flushMicrotasks();

    controller.popIn();
    // Headless already, as far as the view is concerned — but not yet live.
    expect(controller.snapshot().poppedOut).toBe(false);
    window.dispatchEvent(new Event('resize'));
    getAgentBrowserScreenController('id')!.actions.engageSync();
    expect(syncs(1111)).toEqual([]);

    popIn.resolve({ ok: true, stream: 5555 });
    await flushMicrotasks();
    expect(syncs(5555)).toEqual([[800, 600, 1]]);
    expect(host.requests('viewport')).toEqual([]);
  });

  /** A popped-out pane live at 1111 whose window reported `statuses`, the
   *  pane itself 800×600; its pop-in waits for `resolvePopIn`. */
  async function poppedOut(...statuses: object[]) {
    const host = relaunchHost();
    const popIn = pending();
    host.answers.launch = (request) => request.headed ? Promise.resolve({ ok: true, stream: 3456 }) : popIn.promise;
    const controller = withPort('id', { session: 'sess', renderMode: 'agent-browser-popout', url: 'https://page.example/' }, 1111);
    const sink = makeSink();
    layOut(sink.viewport, () => ({ width: 800, height: 600 }));
    controller.attachView(sink);
    await flushMicrotasks();
    for (const status of statuses) streamSocket(1111)!.emitMessage(JSON.stringify({ type: 'status', screencasting: false, ...status }));
    return { host, controller, sink, resolvePopIn: popIn.resolve };
  }

  it.each([
    ['its window closes', () => streamSocket(1111)!.emitMessage(JSON.stringify({ type: 'status', connected: false, screencasting: false }))],
    ['Pop back in is pressed', () => getAgentBrowserSurfaceController('id')!.popIn()],
  ])('a pop-in when %s fixes the screencast at the window\'s last resolution, once the headless browser is live', async (_name, popIn) => {
    const { host, sink, resolvePopIn } = await poppedOut(
      // The daemon's configured viewport, which the window does not follow.
      { connected: true, viewportWidth: 1280, viewportHeight: 720 },
      { connected: true, viewportWidth: 1100, viewportHeight: 657, devicePixelRatio: 2 },
      // Resized, then moved to another display.
      { connected: true, viewportWidth: 1200, viewportHeight: 736, devicePixelRatio: 1.5 },
    );
    popIn();
    expect(host.relaunches(false)).toEqual([expect.objectContaining(onSess({ op: 'launch', url: 'https://page.example/', headed: false }))]);
    expect(sink.updateParameters).toHaveBeenCalledWith({ browserViewport: { mode: 'fixed', width: 1200, height: 736, dpr: 1.5 } });
    // Nothing reaches the browser the relaunch is replacing.
    expect(host.requests('viewport')).toEqual([]);

    resolvePopIn({ ok: true, stream: 5555 });
    await flushMicrotasks();
    expect(host.requests('viewport')).toEqual([onSess({ op: 'viewport', width: 1200, height: 736, dpr: 1.5, endsSync: expect.any(String) })]);
    // The Display modal shows Fixed, at those numbers.
    expect(getAgentBrowserScreenController('id')!.snapshot()).toMatchObject({
      renderMode: 'agent-browser-screencast', syncEngaged: false, viewport: { w: 1200, h: 736, dpr: 1.5 },
    });
  });

  it('a resolution picked during the pop-in wins, and a fixed ratio describes only the browser it was set on', async () => {
    const { host, controller, resolvePopIn } = await poppedOut({ connected: true, viewportWidth: 1200, viewportHeight: 736, devicePixelRatio: 1.5 });
    const screen = getAgentBrowserScreenController('id')!;
    controller.popIn();
    screen.actions.engageSync();
    resolvePopIn({ ok: true, stream: 5555 });
    await flushMicrotasks();
    expect(syncs(5555)).toEqual([[800, 600, 1]]);
    expect(host.requests('viewport')).toEqual([]);

    // The modal reports the ratio it fixed, until another resolution is picked.
    await screen.actions.applyViewportSetting?.({ mode: 'fixed', width: 1024, height: 768, dpr: 3 });
    expect(screen.snapshot()).toMatchObject({ syncEngaged: false, viewport: { dpr: 3 } });
    screen.actions.engageSync();
    await flushMicrotasks();
    expect(screen.snapshot()?.viewport.dpr).toBe(1);
    // Or until another browser streams.
    await screen.actions.applyViewportSetting?.({ mode: 'fixed', width: 1024, height: 768, dpr: 3 });
    controller.handOver(4321);
    await flushMicrotasks();
    emitFrame(streamSocket(4321), 'provisional', 1, { width: 1024, height: 768 });
    expect(screen.snapshot()?.viewport.dpr).toBe(1);
  });

  it('a fixed resolution picked while a pop-out opens never sizes the window', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    const screen = getAgentBrowserScreenController('id')!;
    screen.actions.setRenderMode?.('agent-browser-popout');
    void screen.actions.applyViewportSetting?.({ mode: 'fixed', width: 1024, height: 768, dpr: 2 }).catch(() => {});
    host.resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    expect(controller.snapshot()).toMatchObject({ poppedOut: true, phase: 'live' });
    expect(host.requests('viewport')).toEqual([]);
  });

  it('a pop-in with no resolution from this window keeps resizing with the pane', async () => {
    const { host, controller, resolvePopIn } = await poppedOut({ connected: true, viewportWidth: 1100, viewportHeight: 657, devicePixelRatio: 2 });
    controller.popIn();
    resolvePopIn({ ok: true, stream: 5555 });
    await flushMicrotasks();
    const screen = getAgentBrowserScreenController('id')!;
    screen.actions.engageSync();
    host.browser.mockClear();

    // Out again: this window reports only the daemon's viewport.
    screen.actions.setRenderMode?.('agent-browser-popout');
    await flushMicrotasks();
    streamSocket(3456)!.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: false, viewportWidth: 1280, viewportHeight: 720 }));
    host.answers.launch = (request) => Promise.resolve({ ok: true, stream: request.headed ? 3456 : 5556 });
    controller.popIn();
    await flushMicrotasks();
    expect(syncs(5556)).toEqual([[800, 600, 1]]);
    expect(host.requests('viewport')).toEqual([]);
    expect(screen.snapshot()).toMatchObject({ syncEngaged: true, viewport: { dpr: 1 } });
  });

  it('a pop-out asked for with a page relaunches there instead of navigating into the gap', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess', url: 'https://before.example/' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();

    // The pane context menu's reuse of an existing port target.
    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout', { url: 'http://localhost:5173/' });
    expect(host.relaunches(true)).toEqual([onSess({ op: 'launch', url: 'http://localhost:5173/', headed: true })]);
    host.resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    expect(host.requests('navigate')).toEqual([]);
  });

  it('a navigation to the page a relaunch is opening loads it once', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess', url: 'https://page.example/' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    getAgentBrowserScreenController('id')!.chromeActions.navigate('https://page.example/');
    host.resolvePopOut({ ok: true, stream: 3456 });
    await flushMicrotasks();
    expect(host.relaunches(true)).toEqual([expect.objectContaining({ url: 'https://page.example/' })]);
    expect(opens(host)).toEqual([]);
  });

  it.each([
    ['the page asked for while it was parked', undefined, 'https://next.example/'],
    ['the page it asks for, over one asked for earlier', 'http://localhost:5173/', 'http://localhost:5173/'],
  ])('a pop-out from a parked pane opens %s, once', async (_name, asked, opened) => {
    vi.useFakeTimers();
    try {
      const host = relaunchHost();
      const controller = withPort('id', { session: 'sess', url: 'https://page.example/' }, 1111);
      controller.attachView(makeSink());
      await vi.advanceTimersByTimeAsync(0);
      controller.setVisible(false);
      await vi.advanceTimersByTimeAsync(HIDDEN_PARK_DELAY_MS + 50);
      expect(controller.isParked()).toBe(true);

      getAgentBrowserScreenController('id')!.chromeActions.navigate('https://next.example/');
      getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout', asked ? { url: asked } : undefined);
      expect(host.relaunches(true)).toEqual([expect.objectContaining({ url: opened })]);
      host.resolvePopOut({ ok: true, stream: 3456 });
      await vi.advanceTimersByTimeAsync(0);
      expect(opens(host)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a pop-out asked for before the browser is bound, and runs it with its page once live', async () => {
    const host = relaunchHost();
    const attach = pending();
    host.answers.attach = () => attach.promise;
    const controller = acquireAgentBrowserSurfaceController('id', { session: 'sess', url: 'https://page.example/' });
    // Before any view mounts it, as for a Door the context menu reveals.
    controller.setRenderMode('agent-browser-popout', { url: 'http://localhost:5173/' });
    controller.attachView(makeSink());
    await flushMicrotasks();
    expect(host.requests('attach')).toHaveLength(1);
    expect(host.relaunches(true)).toEqual([]);

    attach.resolve({ ok: true, stream: 1111 });
    await flushMicrotasks();
    expect(host.relaunches(true)).toEqual([onSess({ op: 'launch', url: 'http://localhost:5173/', headed: true })]);
  });

  it('keeps a Fixed size the Display modal picks before the browser is bound, and applies it once live', async () => {
    const host = relaunchHost();
    const attach = pending();
    host.answers.attach = () => attach.promise;
    const controller = acquireAgentBrowserSurfaceController('id', { session: 'sess', url: 'https://page.example/' });
    controller.attachView(makeSink());
    await flushMicrotasks();
    await getAgentBrowserScreenController('id')!.actions.applyViewportSetting!({ mode: 'fixed', width: 800, height: 600, dpr: 1 });
    expect(host.requests('viewport')).toEqual([]);

    attach.resolve({ ok: true, stream: 1111 });
    await flushMicrotasks();
    expect(host.requests('viewport').map(({ width, height }) => [width, height])).toEqual([[800, 600]]);
  });

  it('a failed pop-out comes back in the pane, relaunching headless at its page if no daemon came up', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess', url: 'https://page.example/' }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    getAgentBrowserScreenController('id')?.actions.setRenderMode?.('agent-browser-popout');
    host.resolvePopOut({ ok: false });
    await flushMicrotasks();
    expect(host.requests('attach')).toEqual([expect.objectContaining(onSess({ op: 'attach', url: 'https://page.example/', headed: false }))]);
    expect(sink.updateParameters).toHaveBeenCalledWith({ renderMode: 'agent-browser-screencast' });
    expect(controller.snapshot()).toMatchObject({ poppedOut: false, phase: 'live' });
    expect(streamSocket(9999)?.readyState).toBe(1);
  });

  it('a `dor agent-browser` re-run handing over a new port reconnects there and asks the daemon nothing', async () => {
    const host = relaunchHost();
    const controller = withPort('id', { session: 'sess', url: 'https://x.example/' }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    expect(streamSocket(1111)?.readyState).toBe(1);

    controller.handOver(4321);
    await flushMicrotasks();
    expect(streamSocket(1111)?.readyState).toBe(3);
    expect(streamSockets(4321)).toHaveLength(1);
    expect(host.requests('attach')).toEqual([]);
  });
});

it('persists an agent-browser DPR-only change after measuring the native browser', async () => {
  const host = installBrowserHost({ measure: () => ({ ok: true, viewport: { width: 1024, height: 768, dpr: 2 } }) });
  const controller = withPort('ab', {
    session: 's', browserViewport: { mode: 'fixed', width: 1024, height: 768 },
  }, 4321);
  const sink = makeSink();
  controller.attachView(sink);
  await flushMicrotasks();
  streamSocket(4321)!.emitMessage(JSON.stringify({
    type: 'status', connected: true, screencasting: true,
    viewportWidth: 1024, viewportHeight: 768, devicePixelRatio: 2,
  }));
  await flushMicrotasks();

  expect(host.requests('measure')).toHaveLength(1);
  expect(sink.updateParameters).toHaveBeenCalledWith({
    browserViewport: { mode: 'fixed', width: 1024, height: 768, dpr: 2 },
  });
});

describe('Playwright provider', () => {
  it('keeps native DPR separate from the viewport replayed after an unmounted Surface binds', () => {
    const native = viewportFromMeasurement('playwright', { mode: 'fixed', width: 1440, height: 900 },
      { width: 390, height: 844, dpr: 3 });
    expect(native).toEqual({ mode: 'fixed', width: 390, height: 844 });
    expect(viewportFromMeasurement('playwright', native, { width: 390, height: 844, dpr: 3 })).toEqual(native);
    expect(viewportFromMeasurement('playwright', { mode: 'fixed', width: 390, height: 844, dpr: 2 },
      { width: 390, height: 844, dpr: 2 })).toEqual({ mode: 'fixed', width: 390, height: 844, dpr: 2 });
  });

  it('keeps a native measured DPR out of the next Playwright open setting', async () => {
    const host = installBrowserHost({ measure: () => ({ ok: true, viewport: { width: 1024, height: 768, dpr: 3 } }) });
    const controller = withPort('pw', {
      renderMode: 'playwright-screencast', session: 's',
      browserViewport: { mode: 'fixed', width: 900, height: 700 },
    }, 4321);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    streamSocket(4321)!.emitMessage(JSON.stringify({
      type: 'status', connected: true, screencasting: true,
      viewportWidth: 1024, viewportHeight: 768, devicePixelRatio: 3,
    }));
    await flushMicrotasks();

    expect(host.requests('measure')).toHaveLength(1);
    expect(sink.updateParameters).toHaveBeenCalledWith({
      browserViewport: { mode: 'fixed', width: 1024, height: 768 },
    });
    expect(getAgentBrowserScreenController('pw')!.snapshot().viewport.dpr).toBe(3);
  });

  it('retains an explicit DPR when Playwright still measures that ratio', async () => {
    const host = installBrowserHost({ measure: () => ({ ok: true, viewport: { width: 1024, height: 768, dpr: 2 } }) });
    const controller = withPort('pw', {
      renderMode: 'playwright-screencast', session: 's',
      browserViewport: { mode: 'fixed', width: 900, height: 700, dpr: 2 },
    }, 4321);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    streamSocket(4321)!.emitMessage(JSON.stringify({
      type: 'status', connected: true, screencasting: true,
      viewportWidth: 1024, viewportHeight: 768, devicePixelRatio: 2,
    }));
    await flushMicrotasks();

    expect(host.requests('measure')).toHaveLength(1);
    expect(sink.updateParameters).toHaveBeenCalledWith({
      browserViewport: { mode: 'fixed', width: 1024, height: 768, dpr: 2 },
    });
  });

  it('pastes as whole-text messages the host inserts, not a key pair per character', async () => {
    const host = installBrowserHost();
    const pasted = `${'x'.repeat(VIEWER_TEXT_INPUT_MAX + 10)}\r\nend`;
    (host.platform as PlatformAdapter).readClipboardText = vi.fn(async () => pasted);
    const controller = withPort('pw', { renderMode: 'playwright-screencast', session: 's' }, 4321);
    controller.attachView(makeSink());
    await flushMicrotasks();

    controller.handleKeyDownLike({ key: 'v', code: 'KeyV', metaKey: IS_MAC, ctrlKey: !IS_MAC, altKey: false, shiftKey: false });
    await flushMicrotasks();

    // Two messages, where a key pair per character was ~16k: the host's input
    // queue closes the viewer at 256.
    const sent = streamSocket(4321)!.sent.map((raw) => JSON.parse(raw) as { type: string; text: string });
    expect(sent.map((message) => message.type)).toEqual(['input_text', 'input_text']);
    expect(sent.map((message) => message.text).join('')).toBe(pasted.replace('\r\n', '\n'));
  });

  it('shows the ratio its browser measures, which Playwright keeps as its own', async () => {
    installBrowserHost();
    const controller = withPort('pw', { renderMode: 'playwright-screencast', session: 's' }, 4321);
    controller.attachView(makeSink());
    await flushMicrotasks();
    const screen = getAgentBrowserScreenController('pw')!;
    void screen.actions.applyViewportSetting!({ mode: 'fixed', width: 1024, height: 768, dpr: 2 });
    streamSocket(4321)!.emitMessage(JSON.stringify({ type: 'status', connected: true, screencasting: true, viewportWidth: 1024, viewportHeight: 768, devicePixelRatio: 1 }));
    expect(screen.snapshot()?.viewport).toEqual({ w: 1024, h: 768, dpr: 1 });
  });

  it('names Playwright in a failed host command warning', async () => {
    installBrowserHost({ history: async () => ({ ok: false, error: 'boom' }) });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const controller = withPort('pw', { renderMode: 'playwright-screencast', session: 's' }, 4321);
    controller.attachView(makeSink());
    getAgentBrowserScreenController('pw')!.chromeActions.reload();
    await flushMicrotasks();
    expect(warn).toHaveBeenCalledWith('[playwright] reload failed:', 'boom');
  });

  it('uses the shared controller with provider-scoped host calls and cwd', async () => {
    // The swap back to agent-browser is offered only where the host can launch one.
    const host = installBrowserHost();
    const controller = withPort('pw', { renderMode: 'playwright-screencast', session: 'shared-name', cwd: '/first-project' }, 4321);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    getAgentBrowserScreenController('pw')!.chromeActions.navigate('https://example.com/next');
    await flushMicrotasks();
    expect(host.requests('navigate')).toEqual([{
      provider: 'playwright', binding: { session: 'shared-name', cwd: '/first-project' }, op: 'navigate', url: 'https://example.com/next',
    }]);
    expect(host.browser.mock.calls.filter(([request]) => request.provider !== 'playwright')).toEqual([]);
    expect(getAgentBrowserScreenController('pw')!.snapshot().renderMode).toBe('playwright-screencast');
    getAgentBrowserScreenController('pw')!.actions.setRenderMode?.('agent-browser-screencast');
    expect(sink.requestRenderSwap).toHaveBeenCalledWith('agent-browser-screencast', undefined);
    controller.updateParams({ renderMode: 'playwright-popout', session: 'shared-name', cwd: '/first-project' });
    expect(getAgentBrowserScreenController('pw')!.snapshot().renderMode).toBe('playwright-popout');
  });
});

describe('tabs across relaunches (docs/specs/dor-browser.md → "Tabs")', () => {
  const [A, B, C] = ['https://a.example/', 'https://b.example/', 'https://c.example/'];
  type Tab = { tabId: string; url: string; active?: boolean };
  const tabsMessage = (port: number, tabs: Tab[]) => streamSocket(port)?.emitMessage(JSON.stringify({
    type: 'tabs', tabs: tabs.map((tab) => ({ title: null, active: false, ...tab })),
  }));
  /** The param writes naming tabs, in order. */
  const tabWrites = (sink: ReturnType<typeof makeSink>) => sink.updateParameters.mock.calls.map(([params]) => params).filter((params) => 'tabs' in params);

  it('names its http(s) tabs in params, with the page it is on, in one write: in order, the active one\'s index, a blank active tab\'s left neighbour, none for one page', async () => {
    const controller = withPort('id', { session: 'sess', url: A }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();

    tabsMessage(1111, [{ tabId: 't1', url: A }, { tabId: 't2', url: 'about:blank' }, { tabId: 't3', url: C, active: true }]);
    tabsMessage(1111, [{ tabId: 't1', url: A }, { tabId: 't3', url: C }, { tabId: 't4', url: 'chrome://newtab/', active: true }]);
    tabsMessage(1111, [{ tabId: 't1', url: A }, { tabId: 't4', url: 'about:blank', active: true }, { tabId: 't3', url: C }]);
    tabsMessage(1111, [{ tabId: 't1', url: A, active: true }]);
    expect(tabWrites(sink)).toEqual([
      { url: C, tabs: [A, C], activeTab: 1 },
      { url: A, tabs: [A, C], activeTab: 0 },
      { tabs: undefined, activeTab: undefined },
    ]);
    expect(sink.updateParameters).not.toHaveBeenCalledWith({ url: C });
  });

  it('names none for a Tool, whose page is one document', async () => {
    const controller = withPort('id', { surfaceType: 'tool', session: 'sess', url: A }, 1111);
    const sink = makeSink();
    controller.attachView(sink);
    await flushMicrotasks();
    tabsMessage(1111, [{ tabId: 't1', url: A, active: true }, { tabId: 't2', url: B }]);
    expect(tabWrites(sink)).toEqual([]);
  });

  it('pops out both pages when a blank tab opens after an inactive page', async () => {
    const host = installBrowserHost({ launch: async () => ({ ok: true, stream: 3456 }) });
    const controller = withPort('id', { session: 'sess', url: A }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    tabsMessage(1111, [{ tabId: 't1', url: A, active: true }, { tabId: 't2', url: B }]);
    tabsMessage(1111, [{ tabId: 't1', url: A }, { tabId: 't2', url: B }, { tabId: 't3', url: 'about:blank', active: true }]);
    getAgentBrowserScreenController('id')!.actions.setRenderMode?.('agent-browser-popout');
    await flushMicrotasks();
    expect(host.requests('launch')).toEqual([expect.objectContaining(onSess({ op: 'launch', url: B, tabs: { urls: [A, B], active: 1 }, headed: true }))]);
  });

  it('a restored pane asks its attach to reopen the tabs params name, opening none itself', async () => {
    const host = installBrowserHost({ attach: async () => ({ ok: true, stream: 2222, relaunched: true }) });
    acquireAgentBrowserSurfaceController('id', { session: 'sess', url: B, tabs: [A, B, C], activeTab: 1 }).attachView(makeSink());
    await flushMicrotasks();
    expect(host.requests('attach')).toEqual([expect.objectContaining(onSess({ op: 'attach', url: B, tabs: { urls: [A, B, C], active: 1 }, headed: false }))]);
    expect(host.requests('tab')).toEqual([]);
  });

  it('a session-less pane launches with its tabs', async () => {
    const host = installBrowserHost({ launch: async () => ({ ok: true, session: 'dormouse_1_gui-abc', stream: 4321 }) });
    acquireAgentBrowserSurfaceController('id', { renderMode: 'agent-browser-screencast', url: B, tabs: [A, B, C], activeTab: 1 }).attachView(makeSink());
    await flushMicrotasks();
    expect(host.requests('launch')).toEqual([expect.objectContaining({ op: 'launch', url: B, tabs: { urls: [A, B, C], active: 1 } })]);
  });

  it('a pop-out and a pop-in carry every tab, a navigation pending in the active one\'s place', async () => {
    const host = installBrowserHost({ launch: async () => ({ ok: true, stream: 3456 }) });
    const controller = withPort('id', { session: 'sess', url: A }, 1111);
    controller.attachView(makeSink());
    await flushMicrotasks();
    tabsMessage(1111, [{ tabId: 't1', url: A }, { tabId: 't2', url: B, active: true }]);

    getAgentBrowserScreenController('id')!.actions.setRenderMode?.('agent-browser-popout');
    await flushMicrotasks();
    expect(host.requests('launch')).toEqual([expect.objectContaining(onSess({ op: 'launch', url: B, tabs: { urls: [A, B], active: 1 }, headed: true }))]);

    getAgentBrowserScreenController('id')!.actions.setRenderMode?.('agent-browser-screencast', { url: C });
    await flushMicrotasks();
    expect(host.requests('launch').at(-1)).toEqual(expect.objectContaining(onSess({ op: 'launch', url: C, tabs: { urls: [A, C], active: 1 }, headed: false })));
    // The relaunch opened it: no page loads twice.
    expect(opens(host)).toEqual([]);
  });
});
