// @vitest-environment node
import { test, expect, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnAndCapture } from 'dor-lib-common';
import { createAgentBrowserProvider } from './agent-browser-host';
import { createBrowserHost } from './browser-host';
import { openViewer } from './browser-host-test-utils';

// Opt-in: the installed agent-browser and Chromium, in a private socket dir.
// No CI job sets the variable; run it by hand after changing the provider:
// `DORMOUSE_AGENT_BROWSER_TEST_BIN=$(which agent-browser) pnpm exec vitest run src/host/agent-browser-host.real.test.ts` in lib.
const binaryPath = process.env.DORMOUSE_AGENT_BROWSER_TEST_BIN;
type Host = ReturnType<typeof createBrowserHost>;

/** Run `fn` against a browser host in a private socket dir, beside a local
 *  server answering every request with `page`; tears both down after. */
async function withSocketDir(
  session: string,
  page: (url: string) => string,
  fn: (env: { origin: string; host: Host; clipboard: string[]; binding: { session: string; binaryPath?: string } }) => Promise<void>,
): Promise<void> {
  const socketDir = await mkdtemp(path.join(os.tmpdir(), 'av-'));
  const priorSocketDir = process.env.AGENT_BROWSER_SOCKET_DIR;
  process.env.AGENT_BROWSER_SOCKET_DIR = socketDir;
  const server = createServer((req, res) => { res.end(page(req.url ?? '/')); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const clipboard: string[] = [];
  const host = createBrowserHost({ writeClipboardText: text => { clipboard.push(text); }, providers: { 'agent-browser': () => createAgentBrowserProvider() } });
  const binding = { session, binaryPath };
  try {
    await fn({ origin, host, binding, clipboard });
  } finally {
    await host.request({ provider: 'agent-browser', binding, op: 'close' });
    await host.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (priorSocketDir === undefined) delete process.env.AGENT_BROWSER_SOCKET_DIR;
    else process.env.AGENT_BROWSER_SOCKET_DIR = priorSocketDir;
    await rm(socketDir, { recursive: true, force: true });
  }
}

test.skipIf(!binaryPath)('real agent-browser: first destination script sees initial viewport and DPR', () => withSocketDir(
  'av',
  () => '<title>loading</title><script>document.title = `first:${innerWidth}x${innerHeight}@${devicePixelRatio}`</script>',
  async ({ origin, host, binding }) => {
    const opened = await host.request({ provider: 'agent-browser', binding, op: 'launch', url: `${origin}/`, headed: false,
      initialViewport: { mode: 'fixed', width: 1440, height: 900, dpr: 2 } });
    expect(opened.ok, opened.error).toBe(true);
    let title = '';
    for (let attempt = 0; attempt < 50; attempt++) {
      const result = await spawnAndCapture(binaryPath!, ['--session', binding.session, 'get', 'title'], { timeoutMs: 5000 });
      if (result.ok && result.exitCode === 0) title = result.stdout.trim();
      if (title.includes('first:')) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    expect(title).toContain('first:1440x900@2');
    expect(await host.request({ provider: 'agent-browser', binding, op: 'measure' })).toEqual({ ok: true, viewport: { width: 1440, height: 900, dpr: 2 } });
    expect((await host.request({ provider: 'agent-browser', binding, op: 'viewport', width: 800, height: 600 })).ok).toBe(true);
    expect(await host.request({ provider: 'agent-browser', binding, op: 'measure' })).toEqual({ ok: true, viewport: { width: 800, height: 600, dpr: 2 } });
  },
), 60_000);

test.skipIf(!binaryPath)('real agent-browser: a new tab opens active, and closing the active tab activates its right neighbour, else its left', () => withSocketDir(
  'avtabs',
  (url) => `<title>${url}</title>`,
  async ({ origin, host, binding }) => {
    const tabs = async () => {
      const result = await spawnAndCapture(binaryPath!, ['--session', binding.session, 'tab', 'list', '--json'], { timeoutMs: 5000 });
      const listed = JSON.parse(result.ok ? result.stdout : '{}').data?.tabs as { tabId: string; url: string; active: boolean }[];
      return listed.map(({ tabId, url, active }) => `${tabId}${active ? '*' : ''} ${url.replace(origin, '')}`);
    };
    const tab = (op: object) => host.request({ provider: 'agent-browser', binding, op: 'tab', ...op } as Parameters<Host['request']>[0]);
    expect((await host.request({ provider: 'agent-browser', binding, op: 'launch', url: `${origin}/a`, headed: false })).ok).toBe(true);
    expect((await tab({ action: 'new', url: `${origin}/b` })).ok).toBe(true);
    expect((await tab({ action: 'new' })).ok).toBe(true);
    expect(await tabs()).toEqual(['t1 /a', 't2 /b', 't3* about:blank']);
    expect((await tab({ action: 'select', tabId: 't2' })).ok).toBe(true);
    expect((await tab({ action: 'close', tabId: 't2' })).ok).toBe(true);
    expect(await tabs()).toEqual(['t1 /a', 't3* about:blank']);
    expect((await tab({ action: 'close', tabId: 't3' })).ok).toBe(true);
    expect(await tabs()).toEqual(['t1* /a']);
  },
), 60_000);

test.skipIf(!binaryPath)('real agent-browser: a relaunch reopens its tabs in order, the active one selected, headless, headed and back, and a live browser reopens none', () => withSocketDir(
  'avreopen',
  (url) => `<title>${url}</title>`,
  async ({ origin, host, binding }) => {
    const tabs = { urls: ['/a', '/b', '/c'].map((page) => `${origin}${page}`), active: 1 };
    const launch = async (headed: boolean) => {
      const launched = await host.request({ provider: 'agent-browser', binding, op: 'launch', url: tabs.urls[1], tabs, headed });
      expect(launched.ok, launched.error).toBe(true);
      return launched;
    };
    const listed = async () => {
      const result = await spawnAndCapture(binaryPath!, ['--session', binding.session, 'tab', 'list', '--json'], { timeoutMs: 5000 });
      const daemon = JSON.parse(result.ok ? result.stdout : '{}').data?.tabs as { url: string; active: boolean }[];
      return daemon.map(({ url, active }) => `${url.replace(origin, '')}${active ? '*' : ''}`).join(' ');
    };
    await launch(false);
    expect(await listed()).toBe('/a /b* /c');
    const headed = await launch(true);
    expect(await listed()).toBe('/a /b* /c');
    // The window as its viewer reports it: the selection left CDP's target
    // order most recently used first, so only the daemon's names the strip.
    const viewer = await openViewer((await host.request({ provider: 'agent-browser', binding, op: 'view', stream: headed.stream!, headed: true })).url!);
    try {
      const strip = () => {
        const last = [...viewer.states].reverse().find((state) => state.type === 'tabs');
        return last?.type === 'tabs' ? last.tabs.map((t) => `${t.url.replace(origin, '')}${t.active ? '*' : ''}`).join(' ') : '';
      };
      const deadline = Date.now() + 10_000;
      while (strip() !== '/a /b* /c' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(strip()).toBe('/a /b* /c');
      expect(viewer.frames).toEqual([]);
    } finally {
      viewer.socket.terminate();
    }
    await launch(false);
    expect(await listed()).toBe('/a /b* /c');
    // Found live in the mode asked for: its tabs stand, none reopened over them.
    await launch(false);
    expect(await listed()).toBe('/a /b* /c');
  },
), 90_000);

test.skipIf(!binaryPath)('real agent-browser: page Copy button, paste event, selection and custom copy', () => withSocketDir(
  'avclip',
  () => `<title>Ready</title><meta charset="utf-8"><style>button { width:300px;height:100px }</style>
    <button onclick="navigator.clipboard.writeText('button text'); document.querySelector('textarea').focus()">Copy</button>
    <textarea onpaste="this.value = 'paste:' + event.clipboardData.getData('text/plain'); event.preventDefault()"></textarea>
    <input oncopy="event.clipboardData.setData('text/plain','custom'); event.preventDefault()">
    <textarea onkeydown="if(event.key === 'Enter') this.value = 'unexpected Enter'"></textarea>`,
  async ({ origin, host, binding, clipboard }) => {
    const req = { provider: 'agent-browser', binding } as const;
    const opened = await host.request({ ...req, op: 'launch', url: origin, headed: false });
    const viewer = await openViewer((await host.request({ ...req, op: 'view', stream: opened.stream! })).url!);
    try {
      await vi.waitFor(() => expect(viewer.frames.length).toBeGreaterThan(0), { timeout: 5000 });
      const edit = (edit: 'selectAll' | 'copy') => host.request({ ...req, op: 'edit', edit });
      await vi.waitFor(async () => {
        const title = await spawnAndCapture(binaryPath!, ['--session', binding.session, 'get', 'title'], { timeoutMs: 5000 });
        expect(title.ok && title.stdout.trim()).toBe('Ready');
      }, { timeout: 5000 });
      for (const eventType of ['mousePressed', 'mouseReleased']) {
        viewer.send({ type: 'input_mouse', eventType, button: 'left', x: 50, y: 50, buttons: eventType === 'mousePressed' ? 1 : 0, clickCount: 1 });
      }
      await vi.waitFor(() => expect(clipboard).toEqual(['button text']), { timeout: 3000 });
      const text = "a\nb'🙂";
      viewer.send({ type: 'input_text', text });
      await vi.waitFor(async () => {
        await edit('selectAll');
        expect((await edit('copy')).text).toBe('paste:' + text);
      });
      const tab = () => viewer.send({ type: 'input_keyboard', eventType: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      tab();
      await vi.waitFor(async () => expect((await edit('copy')).text).toBe('custom'));
      tab();
      await vi.waitFor(async () => expect((await edit('copy')).text).toBe(''));
      viewer.send({ type: 'input_text', text });
      await vi.waitFor(async () => {
        await edit('selectAll');
        expect((await edit('copy')).text).toBe(text);
      });
    } finally {
      viewer.socket.terminate();
    }
  },
), 60_000);
