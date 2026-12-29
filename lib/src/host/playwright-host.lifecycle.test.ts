// @vitest-environment node
import { neutralBrowserCwd } from './browser-neutral-cwd';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createBrowserCaptures } from './browser-capture';
import { createBrowserHost, type BrowserProvider } from './browser-host';
import { openViewer, syncStates } from './browser-host-test-utils';
import { SYNC_SETTLE_MS } from './browser-sync';
import { WINDOW_GONE_GRACE_MS } from './browser-viewer';
import { createPlaywrightProvider } from './playwright-host';
import { BROWSER_REQUEST_TIMEOUT_MS, VIEWER_TEXT_INPUT_MAX, viewerTextInputs, type BrowserOp, type BrowserRequestBinding } from '../lib/platform/browser-automation';

const mocks = vi.hoisted(() => ({ cli: vi.fn(), connect: vi.fn(), clipboard: vi.fn(), workspace: vi.fn() }));
vi.mock('dor-lib-common', async importOriginal => ({ ...await importOriginal<typeof import('dor-lib-common')>(), spawnAndCapture: mocks.cli }));
vi.mock('./playwright-install', async importOriginal => ({
  isInstallLibrary: (await importOriginal<typeof import('./playwright-install')>()).isInstallLibrary,
  resolvePlaywrightInstall: () => ({
    binary: '/tools/playwright-cli', libraryPath: process.cwd(),
    library: { chromium: { connect: mocks.connect } },
  }),
  playwrightWorkspace: (cwd: string) => mocks.workspace(cwd),
}));

let host: ReturnType<typeof createBrowserHost>;
let provider: BrowserProvider<any>;
let page: EventEmitter & Record<string, any>;
let browser: EventEmitter & Record<string, any>;
let cdp: { send: ReturnType<typeof vi.fn>; detach: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };
let attach: ReturnType<typeof vi.fn>;
const binding = { cwd: process.cwd(), session: 'test' };
/** One Playwright request through the shared host, bound to `b`. */
const pw = (op: BrowserOp, b: BrowserRequestBinding = binding) => host.request({ provider: 'playwright', binding: b, ...op });
let captures: ReturnType<typeof createBrowserCaptures>;
/** One crisp capture, as the host takes it for a viewer socket: joined per
 *  browser. */
const capture = () => {
  const b = provider.bind({ ...binding });
  return captures.take(provider.identity(b), (file) => provider.screenshot(b, file)).then(() => true, () => false);
};
/** A viewer socket onto the session's live browser. */
const viewSession = async () => {
  const { stream } = await pw({ op: 'attach' });
  return openViewer((await pw({ op: 'view', stream: stream! })).url!);
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.workspace.mockImplementation(() => process.cwd());
  cdp = { send: vi.fn().mockResolvedValue({ data: 'aGVsbG8=' }), detach: vi.fn().mockResolvedValue(undefined), on: vi.fn() };
  attach = vi.fn().mockResolvedValue(cdp);
  page = Object.assign(new EventEmitter(), {
    context: () => ({ newCDPSession: attach }), isClosed: () => false,
    title: async () => 'Test', url: () => 'http://localhost/',
    evaluate: async () => ({ width: 640, height: 480, dpr: 1 }), viewportSize: () => ({ width: 640, height: 480 }),
  });
  browser = Object.assign(new EventEmitter(), {
    contexts: () => [{ pages: () => [page] }], isConnected: () => true,
    close: vi.fn().mockResolvedValue(undefined),
  });
  mocks.connect.mockResolvedValue(browser);
  mocks.cli.mockImplementation(async (_binary, args) => ({
    ok: true, exitCode: 0, stderr: '',
    stdout: JSON.stringify(args.includes('list') ? { servers: [{
      title: args[0].slice('--session='.length), workspaceDir: process.cwd(), playwrightLib: process.cwd(),
      endpoint: '/tmp/test-playwright.pipe', browser: { browserName: 'chromium' },
    }] } : { result: '- 0: (current) Test' }),
  }));
  provider = createPlaywrightProvider();
  captures = createBrowserCaptures();
  host = createBrowserHost({ writeClipboardText: mocks.clipboard, providers: { playwright: () => provider } });
});
afterEach(async () => { await host.close(); await captures.remove(); vi.restoreAllMocks(); });

test('concurrent captures join one, a concurrent control shares its CDP attachment, and close detaches it once', async () => {
  page.setViewportSize = vi.fn(async () => {});
  const [first, second, sized] = await Promise.all([
    capture(),
    capture(),
    pw({ op: 'viewport', width: 640, height: 480, dpr: 1 }),
  ]);
  expect([first, second]).toEqual([true, true]);
  expect(sized.ok).toBe(true);
  expect(attach).toHaveBeenCalledTimes(1);
  expect(cdp.send.mock.calls.filter(([method]) => method === 'Page.captureScreenshot')).toHaveLength(1);
  expect((await pw({ op: 'close' })).ok).toBe(true);
  expect(cdp.detach).toHaveBeenCalledTimes(1);
  expect(browser.close).toHaveBeenCalledTimes(1);
});

test("a new-headless Chrome window Playwright sized to the viewport gets the frame it draws, on every write", async () => {
  page.setViewportSize = vi.fn(async () => {});
  // Playwright below 1.66 leaves the window at the viewport, until a later
  // one adds the frame itself.
  const frame = process.platform === 'win32' ? 90 : 87;
  let addsFrame = false;
  cdp.send.mockImplementation(async (method: string) => {
    if (method === 'Browser.getVersion') return { product: 'Chrome/158.0.8127.88' };
    if (method === 'Browser.getWindowForTarget') {
      const { width, height } = vi.mocked(page.setViewportSize).mock.lastCall![0];
      return { windowId: 7, bounds: { width, height: height + (addsFrame ? frame : 0) } };
    }
    return {};
  });
  expect((await pw({ op: 'viewport', width: 640, height: 480 })).ok).toBe(true);
  expect((await pw({ op: 'viewport', width: 300, height: 600 })).ok).toBe(true);
  addsFrame = true;
  expect((await pw({ op: 'viewport', width: 900, height: 600 })).ok).toBe(true);
  expect(cdp.send.mock.calls.filter(([method]) => method === 'Browser.getVersion')).toHaveLength(1);
  expect(cdp.send.mock.calls.filter(([method]) => method === 'Browser.setWindowBounds').map(([, params]) => params)).toEqual([
    { windowId: 7, bounds: { width: 640, height: 480 + frame } },
    { windowId: 7, bounds: { width: 300, height: 600 + frame } },
  ]);
});

test('the headless shell, which draws no frame, is never resized', async () => {
  page.setViewportSize = vi.fn(async () => {});
  cdp.send.mockImplementation(async (method: string) =>
    method === 'Browser.getVersion' ? { product: 'HeadlessChrome/154.0.8037.0' } : {});
  expect((await pw({ op: 'viewport', width: 640, height: 480 })).ok).toBe(true);
  expect(cdp.send.mock.calls.filter(([method]) => method.startsWith('Browser.') && method !== 'Browser.getVersion')).toEqual([]);
});

test('a CDP capture that never answers fails at its bound, and the next starts afresh', async () => {
  await pw({ op: 'attach' });
  vi.useFakeTimers();
  try {
    cdp.send.mockImplementation((method: string) => method === 'Page.captureScreenshot' ? new Promise(() => {}) : Promise.resolve({}));
    const wedged = capture();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await wedged).toBe(false);
    cdp.send.mockResolvedValue({ data: 'aGVsbG8=' });
    expect(await capture()).toBe(true);
    expect(cdp.send.mock.calls.filter(([method]) => method === 'Page.captureScreenshot')).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test('an explicit different DPR is refused before resizing', async () => {
  page.setViewportSize = vi.fn(async () => {});
  const result = await pw({ op: 'viewport', width: 390, height: 844, dpr: 2 });
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining('cannot change DPR') });
  expect(page.setViewportSize).not.toHaveBeenCalled();
  expect(cdp.send).not.toHaveBeenCalled();
});

test('a page that never answers its title or measurement holds a refresh only so long', async () => {
  page.goto = vi.fn(async () => null);
  expect((await pw({ op: 'attach' })).ok).toBe(true);
  vi.useFakeTimers();
  try {
    page.title = () => new Promise(() => {});
    page.evaluate = () => new Promise(() => {});
    let navigated: unknown;
    void pw({ op: 'navigate', url: 'http://localhost/next' }).then((r) => { navigated = r; });
    // Two refreshes, before and after the navigation, each waiting out both bounds.
    await vi.advanceTimersByTimeAsync(40_000);
    expect(navigated).toMatchObject({ ok: true });
    expect(page.goto).toHaveBeenCalledWith('http://localhost/next', { waitUntil: 'commit' });
  } finally {
    vi.useRealTimers();
  }
});

test('a screencast whose CDP attachment never answers holds a viewer refresh only so long', async () => {
  page.goto = vi.fn(async () => null);
  attach.mockImplementationOnce(() => new Promise(() => {}));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const viewer = await viewSession();
  try {
    await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    let first: unknown;
    void pw({ op: 'navigate', url: 'http://localhost/first' }).then((r) => { first = r; });
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.waitFor(() => expect(first).toBeDefined());
    // The page was forgotten with the attachment: the next request starts afresh.
    expect(await pw({ op: 'navigate', url: 'http://localhost/next' })).toMatchObject({ ok: true });
    expect(page.goto).toHaveBeenCalledWith('http://localhost/next', { waitUntil: 'commit' });
  } finally {
    viewer.socket.terminate();
    vi.useRealTimers();
  }
});

test('closing during a CDP attachment releases it without capturing', async () => {
  let complete!: (value: typeof cdp) => void;
  attach.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  await pw({ op: 'attach' });
  const captured = capture();
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  const closing = pw({ op: 'close' });
  // The close releases the connection, whose disposal waits on the attachment.
  await new Promise((resolve) => setTimeout(resolve, 20));
  complete(cdp);
  expect(await captured).toBe(false);
  expect((await closing).ok).toBe(true);
  expect(cdp.send).not.toHaveBeenCalled();
  expect(cdp.detach).toHaveBeenCalledTimes(1);
});

test('a failed attachment can be retried', async () => {
  attach.mockRejectedValueOnce(new Error('Tab detached'));
  expect(await capture()).toBe(false);
  expect(await capture()).toBe(true);
  expect(attach).toHaveBeenCalledTimes(2);
});

test('captures reuse recent tab state but refresh it when it expires', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10000);
  browser.contexts = () => [{ pages: () => [page, Object.assign(new EventEmitter(), page)] }];
  expect((await pw({ op: 'attach' })).ok).toBe(true);
  // No viewer yet, so attach left the tab state to the first capture.
  expect(await capture()).toBe(true);
  mocks.cli.mockClear();
  page.evaluate = vi.fn(async () => ({ width: 640, height: 480, dpr: 1 }));
  for (let i = 0; i < 10; i++) expect(await capture()).toBe(true);
  expect(page.evaluate).not.toHaveBeenCalled();
  now.mockReturnValue(10750);
  expect(await capture()).toBe(true);
  expect(page.evaluate).toHaveBeenCalled();
});

test('a multi-page browser asks the CLI for its selection only when a page opens or closes, or the last answer is 5 s old', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10000);
  let pages = [page, Object.assign(new EventEmitter(), page)];
  browser.contexts = () => [{ pages: () => pages }];
  const tabLists = () => mocks.cli.mock.calls.filter(([, args]) => args.includes('tab-list')).length;
  expect(await capture()).toBe(true);
  expect(tabLists()).toBe(1);
  // Refreshes at the poll's cadence reuse the answer.
  for (let t = 10750; t < 15000; t += 750) { // to 14500
    now.mockReturnValue(t);
    expect(await capture()).toBe(true);
  }
  expect(tabLists()).toBe(1);
  now.mockReturnValue(15250);
  expect(await capture()).toBe(true);
  expect(tabLists()).toBe(2);
  // A page opens: asked at the next refresh.
  pages = [...pages, Object.assign(new EventEmitter(), page)];
  now.mockReturnValue(16000);
  expect(await capture()).toBe(true);
  expect(tabLists()).toBe(3);
  // One closes: asked again.
  pages = pages.slice(0, 2);
  now.mockReturnValue(16750);
  expect(await capture()).toBe(true);
  expect(tabLists()).toBe(4);
});

describe('tabs', () => {
  const pageAt = (url: string) => Object.assign(new EventEmitter(), page, { url: () => url });
  /** The tab ids the viewer last heard, by URL. */
  const tabIds = (viewer: Awaited<ReturnType<typeof viewSession>>) => {
    const tabs = viewer.states.filter((state) => state.type === 'tabs').at(-1);
    return Object.fromEntries(tabs?.type === 'tabs' ? tabs.tabs.map((tab) => [tab.url, tab.tabId]) : []);
  };
  const cliCalls = () => mocks.cli.mock.calls.map(([, args]) => args.slice(1));

  test('names a tab by a key its page keeps for life, translated to the CLI\'s index when asked', async () => {
    const [a, b, c] = ['http://localhost/a', 'http://localhost/b', 'http://localhost/c'].map(pageAt);
    let pages = [a, b, c];
    browser.contexts = () => [{ pages: () => pages }];
    const viewer = await viewSession();
    await vi.waitFor(() => expect(Object.keys(tabIds(viewer))).toHaveLength(3));
    const ids = tabIds(viewer);
    // An agent closes the first tab: the others move down an index, keeping their ids.
    pages = [b, c];
    await vi.waitFor(() => expect(tabIds(viewer)).toEqual({ 'http://localhost/b': ids['http://localhost/b'], 'http://localhost/c': ids['http://localhost/c'] }), { timeout: 3000 });
    mocks.cli.mockClear();
    expect((await pw({ op: 'tab', action: 'close', tabId: ids['http://localhost/c'] })).ok).toBe(true);
    expect(cliCalls()).toContainEqual(['tab-close', '1']);
    expect(await pw({ op: 'tab', action: 'select', tabId: ids['http://localhost/a'] })).toEqual({ ok: false, error: `tab ${ids['http://localhost/a']} is gone` });
    viewer.socket.terminate();
  });

  test('a pane\'s select shows its page at once, asking the CLI nothing more', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(10000);
    const second = pageAt('http://localhost/second');
    browser.contexts = () => [{ pages: () => [page, second] }];
    const viewer = await viewSession();
    await vi.waitFor(() => expect(Object.keys(tabIds(viewer))).toHaveLength(2));
    mocks.cli.mockClear();
    expect((await pw({ op: 'tab', action: 'select', tabId: tabIds(viewer)['http://localhost/second'] })).ok).toBe(true);
    expect(await capture()).toBe(true);
    expect(attach).toHaveBeenLastCalledWith(second);
    expect(cliCalls()).toEqual([['tab-select', '1']]);
    viewer.socket.terminate();
  });

  test.each([
    [undefined, ['tab-new']],
    ['https://example.com/', ['tab-new', 'https://example.com/']],
  ])('a new tab (%s) opens through the CLI and is shown once its page arrives, asking the CLI nothing more', async (url, argv) => {
    vi.spyOn(Date, 'now').mockReturnValue(10000);
    const opened = pageAt(url ?? 'about:blank');
    let pages = [page];
    const context = Object.assign(new EventEmitter(), {
      pages: () => pages,
      waitForEvent: (event: string) => new Promise((resolve) => context.once(event, resolve)),
    });
    browser.contexts = () => [context];
    expect(await capture()).toBe(true);
    const originalCli = mocks.cli.getMockImplementation()!;
    mocks.cli.mockImplementation(async (binary, args, options) => {
      // The page reaches the host's connection after the CLI answers.
      if (args.includes('tab-new')) {
        setTimeout(() => {
          pages = [page, opened];
          context.emit('page', opened);
        }, 60);
      }
      return originalCli(binary, args, options);
    });
    mocks.cli.mockClear();
    expect((await pw({ op: 'tab', action: 'new', ...(url === undefined ? {} : { url }) })).ok).toBe(true);
    expect(await capture()).toBe(true);
    expect(attach).toHaveBeenLastCalledWith(opened);
    expect(cliCalls()).toEqual([argv]);
  });
});

test('a native reopen in headless mode clears headed shutdown ownership', async () => {
  const originalCli = mocks.cli.getMockImplementation()!;
  let headless = false;
  mocks.cli.mockImplementation(async (binary, args, options) => {
    const result = await originalCli(binary, args, options);
    if (args.includes('list')) {
      const registry = JSON.parse(result.stdout);
      registry.servers[0].browser.launchOptions = { headless };
      result.stdout = JSON.stringify(registry);
    }
    return result;
  });
  expect((await pw({ op: 'attach' })).headed).toBe(true);
  browser.emit('disconnected');
  headless = true;
  expect((await pw({ op: 'attach' })).headed).toBe(false);
  mocks.cli.mockClear();
  await host.close();
  expect(mocks.cli).not.toHaveBeenCalled();
});

test('a single-page browser refreshes without asking the CLI for its selection', async () => {
  expect((await pw({ op: 'attach' })).ok).toBe(true);
  expect(mocks.cli.mock.calls.map(([, args]) => args[1])).toEqual(['list']);
});

test('a binding whose project directory was removed closes through the workspace above it, still in place', async () => {
  const gone = mkdtempSync(path.join(os.tmpdir(), 'dor-pw-gone-'));
  rmSync(gone, { recursive: true });
  expect((await pw({ op: 'close' }, { cwd: gone, session: 'test' })).ok).toBe(true);
  const close = mocks.cli.mock.calls.find(([, args]) => args[1] === 'close');
  expect(close?.[2].cwd).toBe(process.cwd());
});

test('with no workspace left above it, a removed directory closes an unscoped session from the neutral directory, never one scoped to a removed workspace', async () => {
  const gone = mkdtempSync(path.join(os.tmpdir(), 'dor-pw-gone-'));
  const realGone = realpathSync(gone);
  rmSync(gone, { recursive: true });
  mocks.workspace.mockImplementation(() => undefined);
  const registry = (workspaceDir?: string) => mocks.cli.mockImplementation(async (_binary, args) => ({
    ok: true, exitCode: 0, stderr: '',
    stdout: JSON.stringify(args.includes('list') ? { servers: [{
      title: 'test', ...(workspaceDir ? { workspaceDir } : {}), playwrightLib: process.cwd(),
      endpoint: '/tmp/test-playwright.pipe', browser: { browserName: 'chromium' },
    }] } : { result: '' }),
  }));
  const closes = () => mocks.cli.mock.calls.filter(([, args]) => args[1] === 'close');

  registry();
  expect((await pw({ op: 'close' }, { cwd: gone, session: 'test' })).ok).toBe(true);
  expect(closes().map(([, , options]) => options.cwd)).toEqual([neutralBrowserCwd()]);

  // Scoped to a removed workspace holding the directory: refused.
  mocks.cli.mockClear();
  registry(realGone);
  const refused = await pw({ op: 'close' }, { cwd: gone, session: 'test' });
  expect(refused.ok).toBe(false);
  expect(refused.error).toContain('which was removed');
  expect(closes()).toEqual([]);

  // A same-named session in an unrelated removed workspace is not this one.
  mocks.cli.mockClear();
  registry(path.join(realGone + '-elsewhere', 'other'));
  expect((await pw({ op: 'close' }, { cwd: gone, session: 'test' })).ok).toBe(true);
  expect(closes().map(([, , options]) => options.cwd)).toEqual([neutralBrowserCwd()]);
});

test('a neutral directory removed mid-session is made again, never left for a workspace above it', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dor-pw-home-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  try {
    const neutral = neutralBrowserCwd();
    expect(neutral.startsWith(home)).toBe(true);
    rmSync(neutral, { recursive: true });
    expect((await pw({ op: 'close' }, { cwd: neutral, session: 'test' })).ok).toBe(true);
    expect(mocks.cli.mock.calls.length).toBeGreaterThan(0);
    for (const [, , options] of mocks.cli.mock.calls) expect(options.cwd).toBe(neutral);
  } finally {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});

test('a removed directory that held its own workspace inside an outer one is not closed in the outer scope', async () => {
  const outer = mkdtempSync(path.join(os.tmpdir(), 'dor-pw-outer-'));
  const gone = path.join(outer, 'pkg');
  const realGone = path.join(realpathSync(outer), 'pkg');
  mocks.workspace.mockImplementation(() => realpathSync(outer));
  mocks.cli.mockImplementation(async (_binary, args) => ({
    ok: true, exitCode: 0, stderr: '',
    stdout: JSON.stringify(args.includes('list') ? { servers: [{
      title: 'test', workspaceDir: realGone, playwrightLib: process.cwd(),
      endpoint: '/tmp/test-playwright.pipe', browser: { browserName: 'chromium' },
    }] } : { result: '' }),
  }));
  try {
    const refused = await pw({ op: 'close' }, { cwd: gone, session: 'test' });
    expect(refused.ok).toBe(false);
    expect(mocks.cli.mock.calls.filter(([, args]) => args[1] === 'close')).toEqual([]);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test('a launch no binding names a project for runs the CLI in the neutral directory, not the host\'s', async () => {
  page.goto = vi.fn(async () => null);
  const opened = await pw({ op: 'launch', url: 'http://localhost/', headed: false }, {});
  expect(opened.cwd).toBe(neutralBrowserCwd());
  expect(mocks.cli.mock.calls.length).toBeGreaterThan(0);
  for (const [, , options] of mocks.cli.mock.calls) expect(options.cwd).toBe(neutralBrowserCwd());
});

test('a GUI open launches its fresh session without closing it first; a named launch navigates it in its mode and relaunches it into the other', async () => {
  page.goto = vi.fn(async () => null);
  const opened = await pw({ op: 'launch', url: 'http://localhost/', headed: false }, { cwd: process.cwd() });
  expect(opened.error).toBeUndefined();
  expect(mocks.cli.mock.calls.map(([, args]) => args[1])).not.toContain('close');
  const named = { ...binding, session: opened.session! };

  // Up headless (a Tool re-announced): its page opens there, and nothing an
  // agent drives is stopped.
  mocks.cli.mockClear();
  expect(await pw({ op: 'launch', url: 'http://localhost/next', headed: false }, named)).toMatchObject({ ok: true, headed: false });
  expect(mocks.cli.mock.calls.map(([, args]) => args[1])).not.toContain('close');
  expect(mocks.cli.mock.calls.map(([, args]) => args[1])).not.toContain('open');
  await vi.waitFor(() => expect(page.goto).toHaveBeenCalledWith('http://localhost/next', { waitUntil: 'commit' }));

  // A pop-out asks for the other mode: a relaunch, closing first.
  mocks.cli.mockClear();
  expect((await pw({ op: 'launch', url: 'http://localhost/', headed: true }, named)).ok).toBe(true);
  expect(mocks.cli.mock.calls[0][1]).toEqual([`--session=${opened.session}`, 'close']);
});

test('a relaunch without an http(s) page reopens blank; a GUI open still needs one', async () => {
  // A bare `dor playwright open` pane sits on about:blank; a headed window can be left
  // on a file, data or error page when the user closes it. Each is a pop-out
  // of the headless browser up, so a relaunch.
  for (const url of [undefined, 'about:blank', 'file:///etc/passwd', 'data:text/html,hi', 'chrome-error://chromewebdata/']) {
    mocks.cli.mockClear();
    const result = await pw({ op: 'launch', headed: true, ...(url === undefined ? {} : { url }) });
    expect(result.error, url).toBeUndefined();
    const open = mocks.cli.mock.calls.find(([, args]) => args[1] === 'open')![1];
    expect(open, url).toEqual(['--session=test', 'open', '--browser=chromium', '--headed']);
  }
  mocks.cli.mockClear();
  expect((await pw({ op: 'launch', url: 'http://localhost/next', headed: true })).ok).toBe(true);
  expect(mocks.cli.mock.calls.find(([, args]) => args[1] === 'open')![1]).toContain('http://localhost/next');
  expect((await pw({ op: 'launch', url: 'file:///etc/passwd', headed: false }, { cwd: process.cwd() })).error).toBe('Browser navigation requires an http(s) URL');
});

test.each(['attach', 'startScreencast'] as const)('a screencast whose %s fails mid-navigation is retried on the next poll', async (failing) => {
  const { stream } = await pw({ op: 'attach' });
  const starts = () => cdp.send.mock.calls.filter(([method]) => method === 'Page.startScreencast').length;
  if (failing === 'attach') attach.mockRejectedValueOnce(new Error('Target navigated'));
  else {
    cdp.send.mockImplementationOnce(async (method: string) => {
      if (method === 'Page.startScreencast') throw new Error('Target navigated');
      return { data: 'aGVsbG8=' };
    });
  }
  const viewer = await openViewer((await pw({ op: 'view', stream: stream! })).url!);
  try {
    // The next 750 ms poll attaches again and starts the screencast.
    await vi.waitFor(() => expect(starts()).toBe(failing === 'attach' ? 1 : 2), { timeout: 3000 });
  } finally {
    viewer.socket.terminate();
  }
});

describe('attach', () => {
  // The registry lists the session only once `open` has run for it.
  let running: boolean;
  let browserName: string;
  beforeEach(() => {
    running = false;
    browserName = 'chromium';
    mocks.cli.mockImplementation(async (_binary, args) => {
      if (args[1] === 'open') running = true;
      const servers = running ? [{
        title: 'test', workspaceDir: process.cwd(), playwrightLib: process.cwd(),
        endpoint: '/tmp/test-playwright.pipe', browser: { browserName },
      }] : [];
      return { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify(args[1] === 'list' ? { servers } : { result: '- 0: (current) Test' }) };
    });
  });
  const verbs = () => mocks.cli.mock.calls.map(([, args]) => args[1]);

  test('a live session answers its viewer port without launching', async () => {
    running = true;
    const attached = await pw({ op: 'attach', url: 'http://localhost/' });
    expect(attached).toMatchObject({ ok: true, headed: false, stream: expect.any(Number) });
    expect(attached).not.toHaveProperty('relaunched');
    expect(verbs()).not.toContain('open');
  });

  test('a gone session relaunches at the page named, and fails without one', async () => {
    expect((await pw({ op: 'attach' })).error).toBe('playwright session is not open or has no viewable endpoint');
    expect(verbs()).not.toContain('open');

    const attached = await pw({ op: 'attach', url: 'http://localhost/', headed: true });
    // Opened at the page, so the caller has no navigation left to run.
    expect(attached).toMatchObject({ ok: true, stream: expect.any(Number), relaunched: true });
    expect(mocks.cli.mock.calls.map(([, args]) => args)).toContainEqual(['--session=test', 'open', 'http://localhost/', '--browser=chromium', '--headed']);
  });

  test('refreshes tab state only for viewers already connected', async () => {
    running = true;
    // Two tabs, so a refresh would ask the CLI which is selected.
    browser.contexts = () => [{ pages: () => [page, Object.assign(new EventEmitter(), page)] }];
    expect((await pw({ op: 'attach' })).ok).toBe(true);
    expect(verbs()).toEqual(['list']);
  });

  test('relaunches a session no registry entry names without closing it first', async () => {
    expect((await pw({ op: 'attach', url: 'http://localhost/' })).ok).toBe(true);
    expect(verbs()).not.toContain('close');
  });

  test('a session it cannot view is never relaunched', async () => {
    running = true;
    browserName = 'firefox';
    expect((await pw({ op: 'attach', url: 'http://localhost/' })).ok).toBe(false);
    expect(verbs()).not.toContain('open');
  });
});

test('copy runs the shared edit script and never overwrites the clipboard with an empty selection', async () => {
  page.evaluate = vi.fn(async (script: unknown) => typeof script === 'string' ? '' : { width: 640, height: 480, dpr: 1 });
  expect(await pw({ op: 'edit', edit: 'copy' })).toMatchObject({ ok: true, text: '' });
  expect(mocks.clipboard).not.toHaveBeenCalled();
  page.evaluate = vi.fn(async (script: unknown) => typeof script === 'string' ? 'hello' : { width: 640, height: 480, dpr: 1 });
  expect(await pw({ op: 'edit', edit: 'copy' })).toMatchObject({ ok: true, text: 'hello' });
  expect(mocks.clipboard).toHaveBeenCalledExactlyOnceWith('hello');
  expect((await pw({ op: 'edit', edit: 'constructor' as never })).error).toBe("unknown edit op 'constructor'");
});

test('viewers get tabs, url and status only when they change, and the current state when they connect', async () => {
  const viewers: Awaited<ReturnType<typeof viewSession>>[] = [];
  const connectViewer = async () => {
    const viewer = await viewSession();
    viewers.push(viewer);
    return () => viewer.states.map((state) => state.type);
  };
  try {
    const first = await connectViewer();
    await vi.waitFor(() => expect(first()).toEqual(['url', 'tabs', 'status']));
    await pw({ op: 'attach' });
    await pw({ op: 'attach' });
    page.url = () => 'http://localhost/next';
    await pw({ op: 'attach' });
    // A repeated state message would have arrived ahead of the navigation.
    await vi.waitFor(() => expect(first()).toEqual(['url', 'tabs', 'status', 'url', 'tabs']));
    const second = await connectViewer();
    await vi.waitFor(() => expect(second()).toEqual(['url', 'tabs', 'status']));
    expect(first()).toHaveLength(5);
  } finally {
    for (const viewer of viewers) viewer.socket.terminate();
  }
});

test('a long paste reaches the page whole without tripping the input backlog', async () => {
  const viewer = await viewSession();
  const closed = vi.fn();
  viewer.socket.on('close', closed);
  try {
    // Past 128 characters, a key pair per character overflowed the 256-message
    // queue. The first message would end between an emoji's two halves.
    const text = `${'x'.repeat(VIEWER_TEXT_INPUT_MAX - 1)}🙂${'é🙂\n'.repeat(40_000)}`;
    for (const message of viewerTextInputs(text)) viewer.send(message);
    const insertions = () => cdp.send.mock.calls.filter(([method]) => method === 'Input.insertText').map(([, params]) => params.text as string);
    const inserted = () => insertions().join('');
    await vi.waitFor(() => expect(inserted()).toBe(text));
    expect(insertions().every(chunk => chunk.isWellFormed())).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    // Text past the per-message bound is refused, like oversized key input.
    cdp.send.mockClear();
    viewer.send({ type: 'input_text', text: 'x'.repeat(VIEWER_TEXT_INPUT_MAX + 1) });
    viewer.send({ type: 'input_text', text: 'ok' });
    await vi.waitFor(() => expect(inserted()).toBe('ok'));
  } finally {
    viewer.socket.terminate();
  }
});

test('closes a viewer socket whose input backs up behind CDP', async () => {
  const viewer = await viewSession();
  // CDP stops answering input.
  cdp.send.mockImplementation((method: string) => method.startsWith('Input.') ? new Promise(() => {}) : Promise.resolve({ data: 'aGVsbG8=' }));
  for (let i = 0; i < 300; i++) viewer.send({ type: 'input_mouse', eventType: 'mouseMoved', x: i, y: 1 });
  expect(await viewer.closed).toBe(1008);
});

test('frames reach the viewer as binary, decoded once, their acks paced to ~20 a second', async () => {
  const handlers = new Map<string, (event: unknown) => void>();
  cdp.on.mockImplementation((event: string, handler: (event: unknown) => void) => { handlers.set(event, handler); });
  const viewer = await viewSession();
  try {
    await vi.waitFor(() => expect(handlers.has('Page.screencastFrame')).toBe(true));
    const acks = () => cdp.send.mock.calls.filter(([method]) => method === 'Page.screencastFrameAck');
    const screencastFrame = (n: number) => handlers.get('Page.screencastFrame')!({
      // The metadata measures the window, not the viewport.
      data: Buffer.from([0xff, 0xd8, n]).toString('base64'), sessionId: n, metadata: { deviceWidth: 500, deviceHeight: 413 },
    });
    screencastFrame(1);
    await vi.waitFor(() => expect(acks()).toHaveLength(1));
    const start = Date.now();
    screencastFrame(2);
    await vi.waitFor(() => expect(acks()).toHaveLength(2));
    // Chrome sends the next frame only once this one is acknowledged.
    expect(Date.now() - start).toBeGreaterThanOrEqual(40);
    await vi.waitFor(() => expect(viewer.frames.length).toBeGreaterThan(0));
    expect(viewer.frames[0]).toMatchObject({ kind: 'provisional', size: { width: 640, height: 480 }, windowWidth: 500 });
    expect([...viewer.frames[0].jpeg]).toEqual([0xff, 0xd8, 1]);
    // A capture makes Chrome send the frame it last sent again: acknowledged,
    // never forwarded, so it pulses no capture of its own.
    const captures = () => cdp.send.mock.calls.filter(([method]) => method === 'Page.captureScreenshot').length;
    await vi.waitFor(() => expect(captures()).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const taken = captures();
    for (let i = 0; i < 5; i++) {
      screencastFrame(2);
      await vi.waitFor(() => expect(acks()).toHaveLength(3 + i));
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(captures()).toBe(taken);
  } finally {
    viewer.socket.terminate();
  }
});

test('the page left current when the current one closes is sized at the Fixed viewport, though its tab id is unchanged', async () => {
  const second = Object.assign(new EventEmitter(), page, { url: () => 'http://localhost/second', setViewportSize: vi.fn(async () => {}) });
  page.setViewportSize = vi.fn(async () => {});
  let pages = [page, second];
  browser.contexts = () => [{ pages: () => pages }];
  const viewer = await viewSession();
  await vi.waitFor(() => expect(viewer.states.map((state) => state.type)).toContain('tabs'));
  expect((await pw({ op: 'viewport', width: 800, height: 600 })).ok).toBe(true);
  expect(page.setViewportSize).toHaveBeenCalledExactlyOnceWith({ width: 800, height: 600 });
  // Tab 0 closes: the page at index 1 is current at index 0.
  pages = [second];
  await vi.waitFor(() => expect(second.setViewportSize).toHaveBeenCalledExactlyOnceWith({ width: 800, height: 600 }), { timeout: 3000 });
  viewer.socket.terminate();
});

test('a browser that disconnects on its own tells its viewers it is gone', async () => {
  const viewer = await viewSession();
  await vi.waitFor(() => expect(viewer.states.map((state) => state.type)).toContain('status'));
  browser.emit('disconnected');
  expect(await viewer.closed).toBe(1000);
  expect(viewer.states.at(-1)).toEqual({ type: 'status', connected: false, screencasting: false });
});

describe('a headed window', () => {
  let pages: unknown[];
  beforeEach(() => {
    pages = [page];
    browser.contexts = () => [{ pages: () => pages }];
    // The host's own measure, run as the page would.
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 736);
    vi.stubGlobal('devicePixelRatio', 2);
    page.evaluate = async (measure: () => unknown) => measure();
    // The CLI launched it headed.
    const originalCli = mocks.cli.getMockImplementation()!;
    mocks.cli.mockImplementation(async (binary, args, options) => {
      const result = await originalCli(binary, args, options);
      if (!args.includes('list')) return result;
      const registry = JSON.parse(result.stdout);
      registry.servers[0].browser.launchOptions = { headless: false };
      return { ...result, stdout: JSON.stringify(registry) };
    });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  /** A popped-out pane's viewer socket onto the session's browser. */
  const viewWindow = async () => {
    const { stream } = await pw({ op: 'attach' });
    return openViewer((await pw({ op: 'view', stream: stream!, headed: true })).url!);
  };

  test('reports its viewport and ratio, as its page measures them', async () => {
    const viewer = await viewWindow();
    try {
      await vi.waitFor(() => expect(viewer.states).toContainEqual(
        { type: 'status', connected: true, screencasting: false, viewportWidth: 1200, viewportHeight: 736, devicePixelRatio: 2 },
      ));
    } finally {
      viewer.socket.terminate();
    }
  });

  test('shows as active the tab its window shows, which the CLI\'s selection does not follow', async () => {
    const shown = (visibility: string) => async (fn: () => unknown) => (String(fn).includes('visibilityState') ? visibility : fn());
    page.evaluate = shown('hidden');
    pages = [page, Object.assign(new EventEmitter(), page, { url: () => 'http://localhost/second', evaluate: shown('visible') })];
    const viewer = await viewWindow();
    try {
      await vi.waitFor(() => expect(viewer.states.filter((state) => state.type === 'tabs').at(-1)).toMatchObject({ tabs: [
        { url: 'http://localhost/', active: false }, { url: 'http://localhost/second', active: true },
      ] }));
    } finally {
      viewer.socket.terminate();
    }
  });

  test('is gone once every page of its browser has closed, though the browser runs on', async () => {
    const viewer = await viewWindow();
    await vi.waitFor(() => expect(viewer.states.map((state) => state.type)).toContain('status'));
    pages = [];
    // A refresh reports the pages it sees, as the poll does.
    await pw({ op: 'attach' });
    expect(await viewer.closed).toBe(1000);
    expect(viewer.states.at(-1)).toEqual({ type: 'status', connected: false, screencasting: false });
  });

  test('is not gone when a tab closed is replaced', async () => {
    const viewer = await viewWindow();
    try {
      await vi.waitFor(() => expect(viewer.states.map((state) => state.type)).toContain('status'));
      pages = [];
      await pw({ op: 'attach' });
      pages = [Object.assign(new EventEmitter(), page)];
      await pw({ op: 'attach' });
      await new Promise((resolve) => setTimeout(resolve, 2 * WINDOW_GONE_GRACE_MS));
      expect(viewer.socket.readyState).toBe(WebSocket.OPEN);
    } finally {
      viewer.socket.terminate();
    }
  });
});

describe('a GUI launch that gives up', () => {
  const ok = { ok: true, exitCode: 0, stdout: '', stderr: '' };
  let events: string[];
  let open: PromiseWithResolvers<typeof ok>;
  let listed: () => boolean;
  // A wedged playwright-cli: the verbs here never finish on their own, and end
  // only as a bounded `spawnAndCapture` would, at their `timeoutMs`.
  let hung: (verb: string) => boolean;
  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    open = Promise.withResolvers();
    listed = () => false;
    hung = () => false;
    mocks.cli.mockImplementation(async (_binary, args, options?: { timeoutMs?: number }) => {
      events.push(args[1]);
      if (hung(args[1])) {
        return new Promise((resolve) => {
          if (options?.timeoutMs !== undefined) setTimeout(() => resolve({ ok: false, error: { code: 'ETIMEDOUT', message: `${args[1]} timed out` } }), options.timeoutMs);
        });
      }
      if (args[1] === 'open') return open.promise;
      if (args[1] === 'list') {
        const servers = listed() ? [{ title: 'test', workspaceDir: process.cwd(), playwrightLib: process.cwd(), endpoint: '/tmp/test-playwright.pipe', browser: { browserName: 'chromium' } }] : [];
        return { ...ok, stdout: JSON.stringify({ servers }) };
      }
      return ok;
    });
  });
  // Shutdown's own CLI calls must not meet a wedged CLI once the clock is real.
  afterEach(() => { hung = () => false; vi.useRealTimers(); });

  const popOut = () => {
    const done = { at: -1 };
    const start = Date.now();
    const answer = pw({ op: 'launch', url: 'http://localhost/', headed: true }).then((r) => { done.at = Date.now() - start; return r; });
    return { answer, done };
  };

  test('lets its open land before closing the session', async () => {
    const { answer } = popOut();
    // The endpoint never appears; the open is still starting the browser.
    await vi.advanceTimersByTimeAsync(31_000);
    expect(events.filter(verb => verb === 'close')).toHaveLength(1); // the relaunch's own
    events.push('open landed');
    open.resolve(ok);
    await vi.advanceTimersByTimeAsync(0);
    expect((await answer).ok).toBe(false);
    expect(events.slice(events.indexOf('open landed'))).toContain('close');
  });

  test('closes an open that lands after it answered, unless a newer launch owns the session', async () => {
    const { answer, done } = popOut();
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    expect((await answer).ok).toBe(false);
    expect(done.at).toBeLessThan(BROWSER_REQUEST_TIMEOUT_MS);
    const closes = () => events.filter(verb => verb === 'close').length;
    const before = closes();
    open.resolve(ok);
    await vi.advanceTimersByTimeAsync(0);
    expect(closes()).toBe(before + 1);

    // A newer launch of the session: the earlier open landing must not close it.
    const stale = open = Promise.withResolvers();
    const gaveUp = popOut();
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    await gaveUp.answer;
    open = Promise.withResolvers();
    const newer = popOut();
    await vi.advanceTimersByTimeAsync(1_000);
    const settled = closes();
    stale.resolve(ok);
    await vi.advanceTimersByTimeAsync(0);
    expect(closes()).toBe(settled);
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    await newer.answer;
  });

  test('answers inside the transport budget when the endpoint appears only as time runs out', async () => {
    // An 8 s connect started at the last moment used to run past the webview's wait.
    const start = Date.now();
    listed = () => Date.now() - start >= 29_800;
    mocks.connect.mockImplementation((_endpoint: string, { timeout }: { timeout: number }) => new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error('connect timed out')), timeout);
    }));
    const { answer, done } = popOut();
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    expect((await answer).ok).toBe(false);
    expect(done.at).toBeGreaterThan(0);
    expect(done.at).toBeLessThan(BROWSER_REQUEST_TIMEOUT_MS);
  });

  test('a launch queued behind a slow one still answers inside its own budget', async () => {
    const first = popOut();
    await vi.advanceTimersByTimeAsync(1_000);
    const second = popOut();
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    expect((await first.answer).ok).toBe(false);
    expect((await second.answer).ok).toBe(false);
    expect(second.done.at).toBeLessThan(BROWSER_REQUEST_TIMEOUT_MS);
  });

  test('a wedged CLI cannot hold a launch past its budget', async () => {
    // A GUI open: the CLI lists nothing until the last second of startup, then
    // wedges, and wedges again on the closing call.
    const start = Date.now();
    hung = (verb) => verb === 'close' || (verb === 'list' && Date.now() - start >= 29_000);
    let at = -1;
    const answer = pw({ op: 'launch', url: 'http://localhost/', headed: false }, { cwd: process.cwd() }).then((r) => { at = Date.now() - start; return r; });
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    expect((await answer).ok).toBe(false);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(BROWSER_REQUEST_TIMEOUT_MS);
  });

  test('a wedged close before a queued relaunch ends it at its startup deadline', async () => {
    // The first launch's two closes finish; the queued one's own close wedges.
    hung = (verb) => verb === 'close' && events.filter(e => e === 'close').length > 2;
    const first = popOut();
    await vi.advanceTimersByTimeAsync(7_000);
    // The first gives up about 34 s in; the second then starts with 3 s of its 30 s left.
    const second = popOut();
    await vi.advanceTimersByTimeAsync(BROWSER_REQUEST_TIMEOUT_MS);
    expect((await first.answer).ok).toBe(false);
    expect((await second.answer).ok).toBe(false);
    expect(second.done.at).toBeLessThanOrEqual(30_000);
  });
});

describe('sync-to-pane', () => {
  // The page's viewport as Chrome settles it: Playwright's own emulated size.
  let emulated: { width: number; height: number };
  /** Held, a `setViewportSize` lands only once released. */
  let landing: PromiseWithResolvers<void> | undefined;
  /** Held, a measurement answers what it saw only once released. */
  let answering: PromiseWithResolvers<void> | undefined;
  beforeEach(() => {
    emulated = { width: 640, height: 480 };
    landing = answering = undefined;
    page.setViewportSize = vi.fn(async (size: { width: number; height: number }) => {
      await landing?.promise;
      emulated = size;
    });
    page.evaluate = vi.fn(async () => {
      const seen = emulated;
      await answering?.promise;
      return { ...seen, dpr: 1 };
    });
  });
  /** The poll's next measurement, as a `dor playwright` command's attach runs it. */
  const poll = () => pw({ op: 'attach' });

  test('a rejected DPR request leaves pane sync engaged and its size unchanged', async () => {
    const viewer = await viewSession();
    try {
      viewer.send({ type: 'sync', width: 800, height: 600, dpr: 2, engagement: 'e1' });
      await vi.waitFor(() => expect(emulated).toEqual({ width: 800, height: 600 }));
      await poll();
      await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));
      const writes = vi.mocked(page.setViewportSize).mock.calls.length;
      expect((await pw({ op: 'viewport', width: 390, height: 844, dpr: 2, endsSync: 'e1' })).ok).toBe(false);
      expect(vi.mocked(page.setViewportSize).mock.calls).toHaveLength(writes);
      expect(syncStates(viewer)).not.toContain('off');
      viewer.send({ type: 'sync', width: 820, height: 600, dpr: 2, engagement: 'e1' });
      await vi.waitFor(() => expect(emulated).toEqual({ width: 820, height: 600 }));
      await poll();
      await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));
    } finally { viewer.socket.terminate(); }
  });

  test('sizes a page only through Playwright\'s own setViewportSize', async () => {
    expect((await pw({ op: 'viewport', width: 900, height: 600 })).ok).toBe(true);
    expect(page.setViewportSize).toHaveBeenLastCalledWith({ width: 900, height: 600 });
    expect((await pw({ op: 'viewport', width: 820, height: 600 })).ok).toBe(true);
    expect(page.setViewportSize).toHaveBeenLastCalledWith({ width: 820, height: 600 });
    // No metrics override: a second writer Chrome re-applies on navigation.
    expect(cdp.send.mock.calls.filter(([method]) => method.startsWith('Emulation.'))).toEqual([]);
  });

  test('a poll begun before a sync write landed never stops the sync', async () => {
    const viewer = await viewSession();
    try {
      viewer.send({ type: 'sync', width: 800, height: 600, dpr: 2, engagement: 'e1' });
      await vi.waitFor(() => expect(emulated).toEqual({ width: 800, height: 600 }));
      await poll();
      await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));

      // The drag's next size is being written when the poll starts measuring;
      // the poll answers the size before it only once the write has landed.
      landing = Promise.withResolvers();
      viewer.send({ type: 'sync', width: 900, height: 600, dpr: 2, engagement: 'e1' });
      await vi.waitFor(() => expect(page.setViewportSize).toHaveBeenLastCalledWith({ width: 900, height: 600 }));
      answering = Promise.withResolvers();
      const measured = vi.mocked(page.evaluate).mock.calls.length;
      const stale = poll();
      await vi.waitFor(() => expect(vi.mocked(page.evaluate).mock.calls.length).toBeGreaterThan(measured));
      landing.resolve();
      await vi.waitFor(() => expect(emulated).toEqual({ width: 900, height: 600 }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      answering.resolve();
      answering = undefined;
      await stale;
      await new Promise((resolve) => setTimeout(resolve, SYNC_SETTLE_MS + 100));
      expect(syncStates(viewer)).not.toContain('off');
      await poll();
      await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));
    } finally {
      viewer.socket.terminate();
    }
  });

  test('a navigation never stops the sync; an agent\'s resize does', async () => {
    const viewer = await viewSession();
    try {
      viewer.send({ type: 'sync', width: 800, height: 600, dpr: 2, engagement: 'e1' });
      await vi.waitFor(() => expect(page.setViewportSize).toHaveBeenCalled());
      await poll();
      await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('synced'));
      page.url = () => 'http://localhost/next';
      await poll();
      await new Promise((resolve) => setTimeout(resolve, SYNC_SETTLE_MS + 100));
      expect(syncStates(viewer)).not.toContain('off');
      // An agent's `resize` is another writer.
      emulated = { width: 1024, height: 768 };
      await poll();
      await vi.waitFor(() => expect(syncStates(viewer).at(-1)).toBe('off'));
    } finally {
      viewer.socket.terminate();
    }
  });
});
