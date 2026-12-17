// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserHost } from './browser-host';
import { neutralBrowserCwd } from './browser-neutral-cwd';
import { fakeProvider, openViewer, syncStates } from './browser-host-test-utils';
import { SYNC_SETTLE_MS } from './browser-sync';
import { BROWSER_REQUEST_TIMEOUT_MS } from '../lib/platform/browser-automation';

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve)); };

describe('createBrowserHost', () => {
  it('sizes a new agent-browser before navigating and measures the page independently of its frame', async () => {
    const fake = fakeProvider();
    fake.provider.evaluate = async () => ({ width: 1440, height: 900, dpr: 2 });
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const browser = { provider: 'agent-browser', binding: { session: 'sized' } } as const;
    try {
      expect(await host.request({ ...browser, op: 'launch', headed: false, url: 'https://example.com/', initialViewport: { mode: 'fixed', width: 1440, height: 900, dpr: 2 } })).toMatchObject({ ok: true });
      expect(fake.calls.slice(0, 4)).toEqual(['stop sized', 'open sized blank', 'viewport sized 1440x900@2', 'navigate sized']);
      fake.provider.find = async () => ({ stream: 4321 });
      expect(await host.request({ ...browser, op: 'measure' })).toEqual({ ok: true, viewport: { width: 1440, height: 900, dpr: 2 } });
    } finally { await host.close(); }
  });

  it('never navigates a staged launch closed while its initial size is pending', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const browser = { provider: 'agent-browser', binding: { session: 'cancelled' } } as const;
    fake.gate('viewport cancelled 1440x900@2');
    try {
      const launching = host.request({ ...browser, op: 'launch', headed: false, url: 'https://example.com/',
        initialViewport: { mode: 'fixed', width: 1440, height: 900, dpr: 2 } });
      await vi.waitFor(() => expect(fake.calls).toContain('viewport cancelled 1440x900@2'));
      const closing = host.request({ ...browser, op: 'close' });
      fake.release('viewport cancelled 1440x900@2');
      expect(await launching).toMatchObject({ ok: false, error: 'the browser was closed' });
      expect(await closing).toEqual({ ok: true });
      expect(fake.calls).not.toContain('navigate cancelled');
      expect(fake.calls.filter((call) => call === 'close cancelled')).toHaveLength(1);
    } finally { await host.close(); }
  });

  it('waits for a queued viewport write before measuring and rejects fractions', async () => {
    const fake = fakeProvider();
    fake.provider.find = async () => ({ stream: 4321 });
    fake.provider.evaluate = async () => ({ width: 800, height: 600, dpr: 1 });
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const browser = { provider: 'agent-browser', binding: { session: 'measured' } } as const;
    try {
      expect((await host.request({ ...browser, op: 'viewport', width: 800.5, height: 600 })).ok).toBe(false);
      fake.gate('viewport measured 800x600@undefined');
      const sizing = host.request({ ...browser, op: 'viewport', width: 800, height: 600 });
      await flush();
      const measured = host.request({ ...browser, op: 'measure' });
      await flush();
      expect(fake.calls).toEqual(['viewport measured 800x600@undefined']);
      fake.release('viewport measured 800x600@undefined');
      expect((await sizing).ok).toBe(true);
      expect(await measured).toEqual({ ok: true, viewport: { width: 800, height: 600, dpr: 1 } });
    } finally { await host.close(); }
  });

  it('rejects a different explicit playwright DPR before navigating the destination', async () => {
    const fake = fakeProvider();
    fake.provider.evaluate = async () => ({ width: 1440, height: 900, dpr: 1 });
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { playwright: () => fake.provider } });
    try {
      const result = await host.request({ provider: 'playwright', binding: { session: 'retina' }, op: 'launch', headed: false, url: 'https://example.com/', initialViewport: { mode: 'fixed', width: 1440, height: 900, dpr: 2 } });
      expect(result).toMatchObject({ ok: false, error: expect.stringContaining('cannot change DPR') });
      expect(fake.calls).toEqual(['stop retina', 'open retina blank', 'close retina']);
    } finally { await host.close(); }
  });

  it('answers diagnostics read-only, mid-launch too without asking the provider, and never resolving a launch environment', async () => {
    const fake = fakeProvider();
    const find = vi.fn(async () => ({ stream: 4321 }));
    fake.provider.find = find;
    const launchEnv = vi.fn(async () => ({}));
    const host = createBrowserHost({ writeClipboardText: vi.fn(), launchEnv, providers: { 'agent-browser': () => fake.provider } });
    const browser = { provider: 'agent-browser', binding: { session: 'diag' } } as const;
    try {
      // Read-only: the provider is asked only where the browser streams.
      expect((await host.request({ ...browser, op: 'diagnostics' })).ok).toBe(true);
      expect(find).toHaveBeenCalledOnce();
      expect(fake.calls).toEqual([]);
      expect(launchEnv).not.toHaveBeenCalled();

      // Mid-launch, nothing reaches the provider.
      find.mockResolvedValue({ gone: 'not running', named: false } as never);
      fake.gate('stop diag');
      const launching = host.request({ ...browser, op: 'launch', headed: false, url: 'https://example.com/' });
      await vi.waitFor(() => expect(fake.calls).toContain('stop diag'));
      find.mockClear();
      const calls = fake.calls.length;
      expect((await host.request({ ...browser, op: 'diagnostics' })).ok).toBe(true);
      expect(find).not.toHaveBeenCalled();
      expect(fake.calls).toHaveLength(calls);
      fake.release('stop diag');
      await launching;
    } finally { await host.close(); }
  });

  it('finishes a close of a session before a launch into it begins', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const session = { session: 'dormouse_1_default' };
    fake.gate('close dormouse_1_default');
    const closing = host.request({ provider: 'agent-browser', binding: session, op: 'close' });
    // A failed swap reopening the browser it had just closed.
    const launching = host.request({ provider: 'agent-browser', binding: session, op: 'launch', url: 'http://localhost:5173/', headed: false });
    await flush();
    expect(fake.calls).toEqual(['close dormouse_1_default']);
    fake.release('close dormouse_1_default');
    expect(await closing).toEqual({ ok: true });
    expect(await launching).toMatchObject({ ok: true, session: 'dormouse_1_default', stream: 4321 });
    expect(fake.calls).toEqual(['close dormouse_1_default', 'stop dormouse_1_default', 'open dormouse_1_default http://localhost:5173/']);
  });

  it('closes a browser after the launch of it still running, superseding one sent before the close that has not begun', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const tool = { provider: 'agent-browser', binding: { session: 'dormouse_1_tool-t' } } as const;
    const launch = { ...tool, op: 'launch', url: 'http://localhost:6006/', headed: false } as const;
    fake.gate('stop dormouse_1_tool-t');
    // A Tool's browser still coming up when its Surface closes; the next
    // Surface to launch the name is closed too before its turn comes, and a
    // third launches it after both closes.
    const first = host.request(launch);
    await flush();
    const closes = [host.request({ ...tool, op: 'close' })];
    const superseded = host.request(launch);
    closes.push(host.request({ ...tool, op: 'close' }));
    const third = host.request(launch);
    fake.release('stop dormouse_1_tool-t');
    expect(await first).toMatchObject({ ok: true, stream: 4321 });
    expect(await superseded).toEqual({ ok: false, error: 'the browser was closed' });
    expect(await Promise.all(closes)).toEqual([{ ok: true }, { ok: true }]);
    expect(await third).toMatchObject({ ok: true, stream: 4321 });
    expect(fake.calls).toEqual([
      'stop dormouse_1_tool-t', 'open dormouse_1_tool-t http://localhost:6006/',
      'close dormouse_1_tool-t', 'close dormouse_1_tool-t',
      'stop dormouse_1_tool-t', 'open dormouse_1_tool-t http://localhost:6006/',
    ]);
  });

  it('opens nothing for a request a close cancelled before it arrived, for as long and as many as it keeps', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    const launch = (requestId: string) => host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: false, requestId });
    // The Surface's launch was sent first; the transport delivered its close first.
    expect(await host.request({ ...s1, op: 'close', cancels: ['launch-1'] })).toEqual({ ok: true });
    expect(await launch('launch-1')).toEqual({ ok: false, error: 'the browser was closed' });
    expect(await host.request({ ...s1, op: 'attach', url: 'http://localhost:5173/', requestId: 'launch-1' })).toMatchObject({ ok: true });
    expect(fake.calls).toEqual(['close s1', 'open s1 http://localhost:5173/']);

    // Forgotten after five minutes, and past the newest 256.
    const now = Date.now();
    await host.request({ ...s1, op: 'close', cancels: ['stale'] });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60_000 + 1);
    try {
      expect(await launch('stale')).toMatchObject({ ok: true });
    } finally {
      clock.mockRestore();
    }
    for (let batch = 0; batch < 9; batch++) {
      await host.request({ ...s1, op: 'close', cancels: Array.from({ length: 32 }, (_, i) => `r${batch * 32 + i}`) });
    }
    expect(await launch('r0')).toMatchObject({ ok: true });
    expect(await launch('r287')).toEqual({ ok: false, error: 'the browser was closed' });
  });

  it('drives no browser a launch is replacing or a close is ending until it is done', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    const drive = () => Promise.all([
      host.request({ ...s1, op: 'navigate', url: 'http://localhost:5173/next' }),
      host.request({ ...s1, op: 'viewport', width: 800, height: 600, dpr: 2 }),
      host.request({ ...s1, op: 'edit', edit: 'selectAll' }),
      host.request({ ...s1, op: 'view', stream: 4321 }),
    ]);
    const refused = { ok: false, error: 'the browser is being relaunched or closed' };
    for (const [step, op] of [['stop s1', { op: 'launch', url: 'http://localhost:5173/', headed: true }], ['close s1', { op: 'close' }]] as const) {
      fake.gate(step);
      const settling = host.request({ ...s1, ...op });
      await flush();
      expect(await drive()).toEqual([refused, refused, refused, refused]);
      fake.release(step);
      expect((await settling).ok).toBe(true);
    }
    // A pop-out's relaunch holds the browser from its stop until it is up.
    expect(fake.calls).not.toContain('navigate s1');
    expect((await drive()).map((result) => result.ok)).toEqual([true, true, true, true]);
    expect(fake.calls).toContain('navigate s1');
    await host.close();
  });

  it('relays a browser over one viewer socket: its state, a provisional frame, the capture that sharpens it, and input back', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    try {
      const { url } = await host.request({ ...s1, op: 'view', stream: 4321 });
      const viewer = await openViewer(url!);
      await vi.waitFor(() => expect(fake.views).toHaveLength(1));
      const [view] = fake.views;
      expect(view).toMatchObject({ session: 's1', stream: 4321, headed: false });
      view.sink.state({ type: 'url', url: 'http://localhost:5173/' });
      view.sink.frame(new Uint8Array([0xff, 0xd8, 0xaa]), { width: 800, height: 600 });
      await vi.waitFor(() => expect(viewer.frames.map((frame) => frame.kind)).toEqual(['provisional', 'crisp']));
      expect(viewer.states).toEqual([{ type: 'url', url: 'http://localhost:5173/' }]);
      expect([...viewer.frames[1].jpeg]).toEqual([0xff, 0xd8, 1]);
      viewer.send({ type: 'input_text', text: 'hi' });
      await vi.waitFor(() => expect(view.inputs).toEqual([{ type: 'input_text', text: 'hi' }]));
      // The URL was good for this one socket.
      await expect(openViewer(url!)).rejects.toThrow('403');
      viewer.socket.close();
      await vi.waitFor(() => expect(view.closed).toBe(true));
    } finally {
      await host.close();
    }
  });

  it('joins one capture for every viewer of a browser, and ends them all when a launch or close replaces it', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    const view = async () => openViewer((await host.request({ ...s1, op: 'view', stream: 4321 })).url!);
    try {
      // Two Surfaces on one session: a Workspace transfer's two ends.
      const viewers = [await view(), await view()];
      await vi.waitFor(() => expect(fake.views).toHaveLength(2));
      fake.gate('screenshot s1');
      for (const { sink } of fake.views) sink.frame(new Uint8Array([0xff, 0xd8, 0xaa]));
      await vi.waitFor(() => expect(fake.calls).toContain('screenshot s1'));
      fake.release('screenshot s1');
      await vi.waitFor(() => {
        for (const viewer of viewers) expect(viewer.frames.map((frame) => frame.kind)).toEqual(['provisional', 'crisp']);
      });
      expect(fake.calls.filter((call) => call === 'screenshot s1')).toHaveLength(1);

      // A URL granted before a relaunch opens nothing on the browser after it.
      const { url: granted } = await host.request({ ...s1, op: 'view', stream: 4321 });
      await host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: true });
      expect(await Promise.all(viewers.map((viewer) => viewer.closed))).toEqual([1001, 1001]);
      await vi.waitFor(() => expect(fake.views.map((v) => v.closed)).toEqual([true, true]));
      const late = await openViewer(granted!);
      expect(await late.closed).toBe(1001);
      expect(fake.views).toHaveLength(2);
    } finally {
      await host.close();
    }
  });

  it('paints the stream at once after an editing op, as after input', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    try {
      const viewer = await openViewer((await host.request({ ...s1, op: 'view', stream: 4321 })).url!);
      await vi.waitFor(() => expect(fake.views).toHaveLength(1));
      const { sink } = fake.views[0];
      sink.frame(new Uint8Array([0xff, 0xd8, 1]));
      await vi.waitFor(() => expect(viewer.frames.map((frame) => frame.kind)).toEqual(['provisional', 'crisp']));
      await new Promise((resolve) => setTimeout(resolve, 300));
      // At rest, a changed frame only pulses the crisp loop.
      sink.frame(new Uint8Array([0xff, 0xd8, 2]));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(viewer.frames.filter((frame) => frame.kind === 'provisional')).toHaveLength(1);
      // Select-all changed the page without any input on the socket.
      await host.request({ ...s1, op: 'edit', edit: 'selectAll' });
      sink.frame(new Uint8Array([0xff, 0xd8, 3]));
      await vi.waitFor(() => expect(viewer.frames.filter((frame) => frame.kind === 'provisional')).toHaveLength(2));
    } finally {
      await host.close();
    }
  });

  // ws refuses a close reason past 123 UTF-8 bytes by throwing; a provider's
  // error — CLI stderr, a path under a non-ASCII home — can be any length.
  it('ends a viewer whose provider cannot subscribe, whatever its error says', async () => {
    const fake = fakeProvider();
    const said = `Échec: ${'é'.repeat(200)}`;
    fake.provider.view = async () => { throw new Error(said); };
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    try {
      const viewer = await openViewer((await host.request({ provider: 'agent-browser', binding: { session: 's1' }, op: 'view', stream: 4321 })).url!);
      expect(await viewer.closed).toBe(1011);
      expect(Buffer.byteLength(viewer.reason!)).toBeLessThanOrEqual(123);
      expect(said.startsWith(viewer.reason!)).toBe(true);
    } finally {
      await host.close();
    }
  });

  it('rejects nothing when a subscription that lands after its viewer left throws as it is dropped', async () => {
    const fake = fakeProvider();
    let land!: () => void;
    const landed = new Promise<void>((resolve) => { land = resolve; });
    fake.provider.view = async () => {
      await landed;
      return { capturable: true, input: () => true, close: () => { throw new Error('upstream already gone'); } };
    };
    const log = vi.fn();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), log, providers: { 'agent-browser': () => fake.provider } });
    try {
      const viewer = await openViewer((await host.request({ provider: 'agent-browser', binding: { session: 's1' }, op: 'view', stream: 4321 })).url!);
      viewer.socket.close();
      await viewer.closed;
      await new Promise((resolve) => setTimeout(resolve, 20));
      land();
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[browser-host] upstream already gone'));
    } finally {
      await host.close();
    }
  });

  it('joins no capture of the browser a relaunch replaced', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    const view = async () => openViewer((await host.request({ ...s1, op: 'view', stream: 4321 })).url!);
    try {
      await view();
      await vi.waitFor(() => expect(fake.views).toHaveLength(1));
      // The old browser's capture is still running when the relaunch lands.
      fake.gate('screenshot s1');
      fake.views[0].sink.frame(new Uint8Array([0xff, 0xd8, 0xaa]));
      await vi.waitFor(() => expect(fake.calls).toContain('screenshot s1'));
      await host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: false });
      const viewer = await view();
      await vi.waitFor(() => expect(fake.views).toHaveLength(2));
      fake.views[1].sink.frame(new Uint8Array([0xff, 0xd8, 0xbb]));
      await vi.waitFor(() => expect(fake.calls.filter((call) => call === 'screenshot s1')).toHaveLength(2));
      fake.release('screenshot s1');
      await vi.waitFor(() => expect(viewer.frames.map((frame) => frame.kind)).toEqual(['provisional', 'crisp']));
    } finally {
      await host.close();
    }
  });

  it('refuses a request id or cancel list it cannot bound', async () => {
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fakeProvider().provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    for (const requestId of ['has space', 'x'.repeat(65), 7, '']) {
      expect(await host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: false, requestId })).toEqual({ ok: false, error: 'invalid request id' });
    }
    for (const cancels of ['r1', [7], ['has space'], Array.from({ length: 33 }, (_, i) => `r${i}`)]) {
      expect(await host.request({ ...s1, op: 'close', cancels })).toEqual({ ok: false, error: 'invalid cancelled request ids' });
    }
  });

  it('bounds a close, so a hung one holds its browser\'s later requests, and shutdown, only so long', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeProvider();
      // A daemon that never answers: its close ends when the bound kills the CLI.
      fake.provider.close = (_b, timeoutMs) => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('close timed out')), timeoutMs); });
      const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
      const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
      const closing = host.request({ ...s1, op: 'close' });
      const launching = host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: false });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(fake.calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await closing).toEqual({ ok: false, error: 'close timed out' });
      expect(await launching).toMatchObject({ ok: true });

      // One that ignores its bound still leaves shutdown only that long.
      fake.provider.close = () => new Promise(() => {});
      void host.request({ ...s1, op: 'close' });
      let shutDown = false;
      void host.close().then(() => { shutDown = true; });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(shutDown).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds a staged launch\'s sizing and a release, so neither holds the browser\'s queue', async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeProvider();
      const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
      const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
      // A daemon that never answers the initial sizing.
      fake.gate('viewport s1 1440x900@undefined');
      let launched: unknown;
      void host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: false, initialViewport: { mode: 'fixed', width: 1440, height: 900 } }).then((r) => { launched = r; });
      await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
      expect(launched).toMatchObject({ ok: false, error: 'sizing the new browser timed out' });
      // A provider connection that never lets go still leaves the close to run.
      fake.provider.release = () => new Promise(() => {});
      fake.calls.length = 0;
      let closed: unknown;
      void host.request({ ...s1, op: 'close' }).then((r) => { closed = r; });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(closed).toEqual({ ok: true });
      expect(fake.calls).toEqual(['close s1']);
      await host.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('sweeps the blank tabs a launch leaves once its open returns, last first, and only beside a real page', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    fake.setTabs([{ tabId: 't1', url: 'about:blank' }, { tabId: 't2', url: 'http://localhost:5173/' }, { tabId: 't3', url: 'about:blank' }]);
    fake.gate('open s1 http://localhost:5173/');
    const launched = await Promise.race([
      host.request({ provider: 'agent-browser', binding: { session: 's1' }, op: 'launch', url: 'http://localhost:5173/', headed: false }),
      flush().then(() => null),
    ]);
    // Up before the page loads: nothing reaches the browser while `open` holds it.
    expect(launched).toMatchObject({ ok: true, stream: 4321 });
    expect(fake.calls.filter((call) => call.startsWith('tab'))).toEqual([]);
    fake.release('open s1 http://localhost:5173/');
    await flush();
    expect(fake.calls.filter((call) => call.startsWith('tab'))).toEqual(['tab s1 close t3', 'tab s1 close t1']);

    // The sole tab, or blank tabs with no real page beside them, are left.
    fake.setTabs([{ tabId: 't1', url: 'about:blank' }, { tabId: 't2', url: 'about:blank' }]);
    await host.request({ provider: 'agent-browser', binding: { session: 's2' }, op: 'launch', url: 'http://localhost:5173/', headed: false });
    await flush();
    expect(fake.calls.filter((call) => call.startsWith('tab s2'))).toEqual([]);
  });

  it('opens a new tab only once the launch\'s sweep has run, so the sweep never closes it', async () => {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    const page = { tabId: 't1', url: 'http://localhost:5173/' };
    fake.setTabs([page]);
    const act = fake.provider.act;
    fake.provider.act = async (b, request) => {
      const result = await act(b, request);
      if (request.op === 'tab' && request.action === 'new') fake.setTabs([page, { tabId: 't2', url: 'about:blank' }]);
      return result;
    };
    fake.gate('open s1 http://localhost:5173/');
    await host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: false });
    // ⌘T while the page still loads.
    const opened = host.request({ ...s1, op: 'tab', action: 'new' });
    await flush();
    fake.release('open s1 http://localhost:5173/');
    expect(await opened).toMatchObject({ ok: true });
    await flush();
    expect(fake.calls.filter((call) => call.startsWith('tab'))).toEqual(['tab s1 new blank']);
    await host.close();
  });

  describe('a launch\'s tabs (docs/specs/dor-browser.md → "Tabs")', () => {
    const [a, b, c] = ['http://a.test/', 'http://b.test/', 'http://c.test/'];
    const tabs = { urls: [a, b, c], active: 1 };
    const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
    function tabHost() {
      const fake = fakeProvider();
      const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
      return { fake, host, tabCalls: (session = 's1') => fake.calls.filter((call) => call.startsWith(`tab ${session}`)) };
    }

    it('come up at the first, the rest opening in order after the sweep, the active one selected, before the launch answers', async () => {
      const { fake, host, tabCalls } = tabHost();
      fake.setTabs([{ tabId: 't0', url: 'about:blank' }, { tabId: 't1', url: a }]);
      fake.gate(`open s1 ${a}`);
      fake.gate('tab s1 select #1');
      let answered = false;
      const launched = host.request({ ...s1, op: 'launch', url: b, tabs, headed: false }).then((result) => { answered = true; return result; });
      await flush();
      expect(fake.calls).toContain(`open s1 ${a}`);
      expect(tabCalls()).toEqual([]);
      fake.release(`open s1 ${a}`);
      await flush();
      expect(tabCalls()).toEqual(['tab s1 close t0', `tab s1 new ${b}`, `tab s1 new ${c}`, 'tab s1 select #1']);
      expect(answered).toBe(false);
      fake.release('tab s1 select #1');
      expect(await launched).toMatchObject({ ok: true, stream: 4321 });
      await host.close();
    });

    it('open none in a browser found live, by an attach or a named launch', async () => {
      const { fake, host, tabCalls } = tabHost();
      fake.provider.find = async () => ({ stream: 4321 });
      expect(await host.request({ ...s1, op: 'attach', url: b, tabs })).toMatchObject({ ok: true });
      expect(await host.request({ ...s1, op: 'launch', url: b, tabs, headed: false })).toMatchObject({ ok: true });
      await flush();
      expect(fake.calls).not.toContain(`open s1 ${a}`);
      expect(tabCalls()).toEqual([]);
      await host.close();
    });

    it('stop at one that fails to open, and the launch still answers', async () => {
      const { fake, host, tabCalls } = tabHost();
      const act = fake.provider.act;
      fake.provider.act = async (binding, op) => {
        const result = await act(binding, op);
        return op.op === 'tab' && op.action === 'new' && op.url === b ? { ok: false, error: 'boom' } : result;
      };
      expect(await host.request({ ...s1, op: 'launch', url: c, tabs: { urls: [a, b, c], active: 2 }, headed: false })).toMatchObject({ ok: true });
      expect(tabCalls()).toEqual([`tab s1 new ${b}`]);
      await host.close();
    });

    it('stop at the request\'s deadline, and the launch still answers', async () => {
      vi.useFakeTimers();
      try {
        const { fake, host, tabCalls } = tabHost();
        fake.gate(`tab s1 new ${b}`);
        let launched: unknown;
        void host.request({ ...s1, op: 'launch', url: b, tabs, headed: false }).then((result) => { launched = result; });
        await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS - 2_000);
        expect(launched).toMatchObject({ ok: true });
        expect(tabCalls()).toEqual([`tab s1 new ${b}`]);
        await host.close();
      } finally {
        vi.useRealTimers();
      }
    });

    it('are dropped, the launch opening its page alone, unless two to 64 bounded http(s) pages and an index among them', async () => {
      const { fake, host, tabCalls } = tabHost();
      const refused = [
        { urls: ['javascript:alert(1)', b], active: 1 },
        { urls: [b], active: 0 },
        { urls: Array.from({ length: 65 }, (_, i) => `http://t${i}.test/`), active: 0 },
        { urls: [a, `http://b.test/${'x'.repeat(8192)}`], active: 0 },
        { urls: [a, b], active: 2 },
        { urls: [a, b], active: 0.5 },
        [a, b],
      ];
      for (const [i, bad] of refused.entries()) {
        const session = `bad${i}`;
        expect(await host.request({ provider: 'agent-browser', binding: { session }, op: 'launch', url: b, tabs: bad, headed: false } as never)).toMatchObject({ ok: true });
        expect(fake.calls).toContain(`open ${session} ${b}`);
        expect(tabCalls(session)).toEqual([]);
      }
      await host.close();
    });
  });

  it('makes each provider on its first request, and shuts down closing only the browsers launched headed', async () => {
    const fake = fakeProvider();
    const playwright = vi.fn(() => fake.provider);
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { playwright } });
    expect(playwright).not.toHaveBeenCalled();
    await host.request({ provider: 'playwright', binding: { session: 'shown' }, op: 'launch', headed: true });
    await host.request({ provider: 'playwright', binding: { session: 'hidden' }, op: 'launch', headed: false });
    // A browser relaunched headless leaves shutdown's list.
    await host.request({ provider: 'playwright', binding: { session: 'back' }, op: 'launch', headed: true });
    await host.request({ provider: 'playwright', binding: { session: 'back' }, op: 'launch', headed: false });
    expect(playwright).toHaveBeenCalledOnce();
    fake.calls.length = 0;
    await host.close();
    expect(fake.calls).toEqual(['close shown']);
    // A headed launch still waiting on its browser is closed at once, so a
    // window whose page never loads is not orphaned.
    const slow = fakeProvider();
    slow.provider.probe = async () => undefined;
    slow.gate('open slow blank headed');
    const quitting = createBrowserHost({ writeClipboardText: vi.fn(), providers: { playwright: () => slow.provider } });
    const launching = quitting.request({ provider: 'playwright', binding: { session: 'slow' }, op: 'launch', headed: true });
    await flush();
    void quitting.close();
    await flush();
    expect(slow.calls).toContain('close slow');
    slow.release('open slow blank headed');
    expect((await launching).ok).toBe(false);
    // A provider no request needed is never made, not even to shut down.
    const unused = vi.fn(() => fake.provider);
    await createBrowserHost({ writeClipboardText: vi.fn(), providers: { playwright: unused } }).close();
    expect(unused).not.toHaveBeenCalled();
  });
});

// Each case waits out the real settle window, some several times: past the
// default 5 s on a loaded machine.
describe('sync-to-pane', { timeout: 20_000 }, () => {
  const s1 = { provider: 'agent-browser', binding: { session: 's1' } } as const;
  const hosts: ReturnType<typeof createBrowserHost>[] = [];
  afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.close())); });
  const settled = () => new Promise((resolve) => setTimeout(resolve, SYNC_SETTLE_MS + 100));

  /** A pane's viewer socket on browser `s1`, streaming at 4321. */
  async function paneOn({ headed = false } = {}) {
    const fake = fakeProvider();
    const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { 'agent-browser': () => fake.provider } });
    hosts.push(host);
    const viewer = await openViewer((await host.request({ ...s1, op: 'view', stream: 4321, ...(headed ? { headed } : {}) })).url!);
    await vi.waitFor(() => expect(fake.views).toHaveLength(1));
    return {
      fake,
      host,
      viewer,
      /** The provider's word on the browser's viewport, taken at `takenAt`. */
      seen: (width: number, height: number, takenAt = performance.now()) => fake.views[0].sink.viewport({ width, height }, takenAt),
      /** The pane's size, once the host has answered it. */
      async size(width: number, height: number, engagement = 'e1') {
        const answered = syncStates(viewer).length;
        viewer.send({ type: 'sync', width, height, dpr: 2, engagement });
        await vi.waitFor(() => expect(syncStates(viewer).length).toBeGreaterThan(answered));
      },
      writes: () => fake.calls.filter((call) => call.startsWith('viewport ')),
      state: () => syncStates(viewer).at(-1),
    };
  }

  it('writes one size at a time, and a drag coalesces to the last size asked for meanwhile', async () => {
    const pane = await paneOn();
    pane.fake.gate('viewport s1 800x600@2');
    await pane.size(800, 600);
    for (let width = 810; width <= 900; width += 10) await pane.size(width, 600);
    expect(pane.writes()).toEqual(['viewport s1 800x600@2']);
    expect(pane.state()).toBe('applying');
    pane.fake.release('viewport s1 800x600@2');
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 800x600@2', 'viewport s1 900x600@2']));
    await flush();
    pane.seen(900, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));
    // A size it holds is not written again.
    await pane.size(900, 600);
    expect(pane.writes()).toHaveLength(2);
  });

  it('judges a write only by a viewport taken after it landed, never by one begun before', async () => {
    const pane = await paneOn();
    await pane.size(800, 600);
    await vi.waitFor(() => expect(pane.writes()).toHaveLength(1));
    await flush();
    pane.seen(800, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));

    // A poll begins measuring while the drag's next size is written, and
    // answers the size before it only once that write has landed.
    pane.fake.gate('viewport s1 900x600@2');
    await pane.size(900, 600);
    const begun = performance.now();
    pane.seen(800, 600, begun);
    pane.fake.release('viewport s1 900x600@2');
    await flush();
    pane.seen(800, 600, begun);
    await settled();
    expect(pane.state()).toBe('applying');
    pane.seen(900, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));
  });

  it('stops syncing a browser another writer sized after its write settled, until the pane engages again', async () => {
    const pane = await paneOn();
    await pane.size(800, 600);
    await vi.waitFor(() => expect(pane.writes()).toHaveLength(1));
    await flush();
    // A frame in flight as the write landed is replaced within the settle time.
    pane.seen(1280, 720);
    pane.seen(800, 600);
    await settled();
    expect(pane.state()).toBe('synced');

    // An agent's `set viewport`.
    pane.seen(1024, 768);
    await vi.waitFor(() => expect(pane.state()).toBe('off'));
    // The pane's next size writes nothing; choosing Resize with pane again
    // reclaims the viewport, at a size it wrote before too.
    await pane.size(820, 600);
    expect(pane.state()).toBe('off');
    expect(pane.writes()).toHaveLength(1);
    await pane.size(800, 600, 'e2');
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 800x600@2', 'viewport s1 800x600@2']));
  });

  it('sizes a page shown anew, never reading its own size as another writer', async () => {
    const pane = await paneOn();
    const tabs = (active: string) => pane.fake.views[0].sink.shown(active);
    tabs('t1');
    await pane.size(800, 600);
    await vi.waitFor(() => expect(pane.writes()).toHaveLength(1));
    await flush();
    pane.seen(800, 600);

    // An agent opens a tab, which comes up at its own size.
    tabs('t2');
    pane.seen(1280, 720);
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 800x600@2', 'viewport s1 800x600@2']));
    await flush();
    pane.seen(800, 600);
    await settled();
    expect(pane.state()).toBe('synced');
  });

  it('gives a page shown anew the Fixed viewport last written, until the pane engages sync', async () => {
    const pane = await paneOn();
    const shown = (page: string) => pane.fake.views[0].sink.shown(page);
    shown('t1');
    expect((await pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1 })).ok).toBe(true);
    // A popup the daemon made active, then the opener again once it closes.
    shown('t2');
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 1024x768@1', 'viewport s1 1024x768@1']));
    // The page the Fixed write was made on, and one written since, have it.
    shown('t2');
    shown('t1');
    shown('t2');
    await flush();
    expect(pane.writes()).toHaveLength(2);

    // Resize with pane owns every page's size from here.
    await pane.size(800, 600, 'e2');
    await vi.waitFor(() => expect(pane.writes().at(-1)).toBe('viewport s1 800x600@2'));
    shown('t1');
    await vi.waitFor(() => expect(pane.writes()).toEqual([...Array(2).fill('viewport s1 1024x768@1'), 'viewport s1 800x600@2', 'viewport s1 800x600@2']));

    // Another writer ends the sync: a page shown anew keeps its own size, and
    // never the Fixed one sync replaced.
    await flush();
    pane.seen(800, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));
    pane.seen(1280, 720);
    await vi.waitFor(() => expect(pane.state()).toBe('off'));
    shown('t2');
    await flush();
    expect(pane.writes()).toHaveLength(4);
  });

  for (const provider of ['agent-browser', 'playwright'] as const) {
    it(`gives a ${provider} page shown anew the Fixed size its headless launch came up at`, async () => {
      const fake = fakeProvider();
      fake.provider.evaluate = async () => ({ width: 1440, height: 900, dpr: 1 });
      const host = createBrowserHost({ writeClipboardText: vi.fn(), providers: { [provider]: () => fake.provider } });
      hosts.push(host);
      const browser = { provider, binding: { session: 's1' } } as const;
      expect(await host.request({ ...browser, op: 'launch', headed: false, url: 'https://example.com/', initialViewport: { mode: 'fixed', width: 1440, height: 900, dpr: 1 } })).toMatchObject({ ok: true });
      await openViewer((await host.request({ ...browser, op: 'view', stream: 4321 })).url!);
      await vi.waitFor(() => expect(fake.views).toHaveLength(1));
      const writes = () => fake.calls.filter((call) => call.startsWith('viewport '));
      const before = writes().length;
      fake.views[0].sink.shown('page-1');
      fake.views[0].sink.shown('page-2');
      await vi.waitFor(() => expect(writes().slice(before)).toEqual(['viewport s1 1440x900@1']));
    });
  }

  it('ends sync for a Fixed resolution, which lands after the write in flight', async () => {
    const pane = await paneOn();
    pane.fake.gate('viewport s1 800x600@2');
    await pane.size(800, 600);
    const fixed = pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1 });
    expect(pane.state()).toBe('applying');
    expect(pane.writes()).toEqual(['viewport s1 800x600@2']);
    pane.fake.release('viewport s1 800x600@2');
    expect((await fixed).ok).toBe(true);
    await vi.waitFor(() => expect(pane.state()).toBe('off'));
    expect(pane.writes()).toEqual(['viewport s1 800x600@2', 'viewport s1 1024x768@1']);
    // A pane size still on its way is not a new engagement.
    await pane.size(820, 600);
    expect(pane.writes()).toHaveLength(2);
  });

  it('cancels unseen sync intents when a Fixed viewport arrives first', async () => {
    const pane = await paneOn();
    expect((await pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1, endsSync: 'e1' })).ok).toBe(true);
    // Sent before Fixed on the socket, but delivered after its host request.
    await pane.size(800, 600, 'e1');
    expect(pane.state()).toBe('off');
    expect(pane.writes()).toHaveLength(1);
    // A fresh choice can sync; replaying the cancelled engagement cannot
    // overwrite it or resurrect the cancelled pane size.
    await pane.size(900, 600, 'e2');
    await vi.waitFor(() => expect(pane.writes()).toHaveLength(2));
    await pane.size(800, 600, 'e1');
    expect(pane.writes()).toHaveLength(2);
    await flush();
    pane.seen(900, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));
    expect(pane.viewer.states.at(-1)).toMatchObject({ engagement: 'e2' });
  });

  it('rejects malformed ended engagements before writing a viewport', async () => {
    const pane = await paneOn();
    for (const endsSync of ['', 'has space', 'x'.repeat(65), 7]) {
      expect(await pane.host.request({ ...s1, op: 'viewport', width: 800, height: 600, dpr: 1, endsSync })).toEqual({ ok: false, error: 'invalid sync engagement' });
    }
    expect(pane.writes()).toEqual([]);
  });

  it('finishes a Fixed write before a newer sync engagement writes the pane size', async () => {
    const pane = await paneOn();
    pane.fake.gate('viewport s1 1024x768@1');
    const fixed = pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1 });
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 1024x768@1']));
    await pane.size(800, 600);
    expect(pane.writes()).toEqual(['viewport s1 1024x768@1']);
    pane.fake.release('viewport s1 1024x768@1');
    expect((await fixed).ok).toBe(true);
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 1024x768@1', 'viewport s1 800x600@2']));
    await flush();
    pane.seen(800, 600);
    await settled();
    expect(pane.state()).toBe('synced');
  });

  it('lets a newer pane engagement win when a prior Fixed request commits', async () => {
    const pane = await paneOn();
    await pane.size(800, 600, 'e1');
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 800x600@2']));
    await flush();
    pane.seen(800, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));
    pane.fake.gate('viewport s1 1024x768@1');
    const fixed = pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1, endsSync: 'e1' });
    await vi.waitFor(() => expect(pane.writes()).toContain('viewport s1 1024x768@1'));
    await pane.size(900, 600, 'e2');
    expect(pane.state()).toBe('applying');
    pane.fake.release('viewport s1 1024x768@1');
    expect((await fixed).ok).toBe(true);
    await vi.waitFor(() => expect(pane.writes()).toEqual(['viewport s1 800x600@2', 'viewport s1 1024x768@1', 'viewport s1 900x600@2']));
    await flush();
    pane.seen(900, 600);
    await vi.waitFor(() => expect(pane.state()).toBe('synced'));
    await pane.size(800, 600, 'e1');
    expect(pane.writes()).toHaveLength(3);
  });

  it('drops a Fixed resolution that waited on a write once a launch replaces the browser', async () => {
    const pane = await paneOn();
    pane.fake.gate('viewport s1 800x600@2');
    await pane.size(800, 600);
    const fixed = pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1 });
    await flush();
    pane.fake.gate('stop s1');
    const relaunch = pane.host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/', headed: true });
    await vi.waitFor(() => expect(pane.fake.calls).toContain('stop s1'));
    pane.fake.release('viewport s1 800x600@2');
    expect(await fixed).toEqual({ ok: false, error: 'the browser is being relaunched or closed' });
    pane.fake.release('stop s1');
    expect((await relaunch).ok).toBe(true);
    expect(pane.writes()).toEqual(['viewport s1 800x600@2']);
  });

  it('drops a Fixed resolution that waited on a write through a whole relaunch', async () => {
    const pane = await paneOn();
    pane.fake.gate('viewport s1 800x600@2');
    await pane.size(800, 600);
    const fixed = pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1 });
    await flush();
    expect((await pane.host.request({ ...s1, op: 'launch', url: 'http://localhost:5173/' })).ok).toBe(true);
    pane.fake.release('viewport s1 800x600@2');
    expect(await fixed).toEqual({ ok: false, error: 'the browser is being relaunched or closed' });
    expect(pane.writes()).toEqual(['viewport s1 800x600@2']);
  });

  it('drops a Fixed resolution that waited on a write through shutdown', async () => {
    const pane = await paneOn();
    pane.fake.gate('viewport s1 800x600@2');
    await pane.size(800, 600);
    const fixed = pane.host.request({ ...s1, op: 'viewport', width: 1024, height: 768, dpr: 1 });
    await flush();
    await pane.host.close();
    pane.fake.release('viewport s1 800x600@2');
    expect(await fixed).toEqual({ ok: false, error: 'the browser host is shutting down' });
    expect(pane.writes()).toEqual(['viewport s1 800x600@2']);
  });

  it('never sizes a popped-out window', async () => {
    const pane = await paneOn({ headed: true });
    pane.viewer.send({ type: 'sync', width: 800, height: 600, dpr: 2, engagement: 'e1' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pane.writes()).toEqual([]);
    expect(pane.state()).toBeUndefined();
  });
});

describe('launch environment', () => {
  const envRequest = { provider: 'agent-browser', binding: { session: 'shell-test' }, op: 'launch', headed: false, url: 'https://example.com' } as const;
  it('keeps the directory a WSL caller\'s dor translated, which this machine serves', async () => {
    const fake = fakeProvider();
    const bind = vi.spyOn(fake.provider, 'bind');
    const cwd = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app';
    const host = createBrowserHost({ writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      await host.request({ ...envRequest, binding: { ...envRequest.binding, cwd } });
      expect(bind.mock.calls.at(-1)?.[0].cwd).toBe(cwd);
    } finally { await host.close(); }
  });
  it('resolves a binding with no directory in the neutral one, not the host\'s', async () => {
    const launchEnv = vi.fn(async () => ({}));
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fakeProvider().provider } });
    try {
      await host.request(envRequest);
      expect(launchEnv).toHaveBeenCalledExactlyOnceWith(neutralBrowserCwd());
    } finally { await host.close(); }
  });
  it.each(['\\\\host\\share\\repo', '//host/share/repo', '\\\\?\\C:\\repo', '\\\\wsl.localhost.example\\Ubuntu\\repo', '\\\\wsl.localhost\\Ubuntu\\..\\..\\host\\share'])('never hands %s to a provider or the launch shell', async (cwd) => {
    const fake = fakeProvider();
    const bind = vi.spyOn(fake.provider, 'bind');
    const launchEnv = vi.fn(async () => ({}));
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      await host.request({ ...envRequest, binding: { ...envRequest.binding, cwd } });
      expect(launchEnv).toHaveBeenCalledExactlyOnceWith(neutralBrowserCwd());
      expect(bind).toHaveBeenCalled();
      expect(bind.mock.calls.every(([b]) => b.cwd === undefined)).toBe(true);
    } finally { await host.close(); }
  });
  it('retains one host-only environment per session and refreshes after close', async () => {
    const fake = fakeProvider();
    const env = { PATH: '/shell/bin', SECRET: 'private' };
    const launchEnv = vi.fn(async () => env);
    const bind = vi.spyOn(fake.provider, 'bind');
    // A provider may describe its whole binding; the host still answers without the environment.
    vi.spyOn(fake.provider, 'describe').mockImplementation((b) => b as never);
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      const results = await Promise.all([host.request(envRequest), host.request(envRequest)]);
      expect(results.every(r => r.ok)).toBe(true);
      expect(JSON.stringify(results)).not.toContain('private');
      expect(launchEnv).toHaveBeenCalledTimes(1);
      expect(bind.mock.calls.every(([b]) => b.env === env)).toBe(true);
      await host.request({ ...envRequest, op: 'close' });
      await host.request(envRequest);
      expect(launchEnv).toHaveBeenCalledTimes(2);
    } finally { await host.close(); }
  });
  it.each([true, false])('cancels startup before opening (request ids: %s)', async (withId) => {
    const fake = fakeProvider();
    let resolve!: (env: NodeJS.ProcessEnv) => void;
    const launchEnv = vi.fn(() => new Promise<NodeJS.ProcessEnv>(r => { resolve = r; }));
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      const opening = host.request({ ...envRequest, ...(withId ? { requestId: 'shell-opening' } : {}) });
      const closing = host.request({ ...envRequest, op: 'close', ...(withId ? { cancels: ['shell-opening'] } : {}) });
      // Close must finish even while startup remains pending indefinitely.
      expect(await closing).toMatchObject({ ok: true });
      resolve({ PATH: '/shell/bin' });
      expect(await opening).toMatchObject({ ok: false, error: 'the browser was closed' });
      expect(fake.calls.some(c => c.startsWith('open '))).toBe(false);
    } finally { await host.close(); }
  });
  it('runs a launch arriving during a close after it, on a fresh environment', async () => {
    const fake = fakeProvider();
    const launchEnv = vi.fn(async () => ({ PATH: '/shell/bin' }));
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      fake.gate('close shell-test');
      const closing = host.request({ ...envRequest, op: 'close' });
      await flush();
      const relaunch = host.request(envRequest);
      await flush();
      fake.release('close shell-test');
      expect(await closing).toMatchObject({ ok: true });
      expect(await relaunch).toMatchObject({ ok: true });
      expect(launchEnv).toHaveBeenCalledTimes(1);
      expect(fake.calls.indexOf('close shell-test')).toBeLessThan(fake.calls.findIndex(c => c.startsWith('open shell-test')));
    } finally { await host.close(); }
  });
  it('closes a restored binding without starting a potentially broken shell', async () => {
    const fake = fakeProvider();
    const launchEnv = vi.fn(async () => { throw new Error('broken startup'); });
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      expect(await host.request({ ...envRequest, op: 'close' })).toEqual({ ok: true });
      expect(launchEnv).not.toHaveBeenCalled();
      expect(fake.calls).toContain('close shell-test');
    } finally { await host.close(); }
  });
  it('keeps a resolved environment through an unrelated failure, for the close after it', async () => {
    const fake = fakeProvider();
    fake.provider.act = async () => { throw new Error('page gone'); };
    const close = vi.spyOn(fake.provider, 'close');
    const env = { PATH: '/shell/bin' };
    const launchEnv = vi.fn(async () => env);
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      expect(await host.request({ ...envRequest, op: 'navigate', url: 'https://example.com/next' })).toMatchObject({ ok: false, error: 'page gone' });
      expect(await host.request({ ...envRequest, op: 'close' })).toEqual({ ok: true });
      expect(close.mock.calls.at(-1)?.[0].env === env).toBe(true);
    } finally { await host.close(); }
  });
  it('retries shell initialization after failure', async () => {
    const fake = fakeProvider();
    const launchEnv = vi.fn().mockRejectedValueOnce(new Error('shell failed')).mockResolvedValue({ PATH: '/shell/bin' });
    const host = createBrowserHost({ launchEnv, writeClipboardText() {}, providers: { 'agent-browser': () => fake.provider } });
    try {
      expect(await host.request(envRequest)).toMatchObject({ ok: false, error: 'shell failed' });
      expect(await host.request(envRequest)).toMatchObject({ ok: true });
      expect(launchEnv).toHaveBeenCalledTimes(2);
    } finally { await host.close(); }
  });
});
