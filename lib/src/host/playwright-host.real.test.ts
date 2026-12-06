// @vitest-environment node
import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnAndCapture } from 'dor-lib-common';
import type { BrowserOp, BrowserRequestBinding, ViewerState } from '../lib/platform/browser-automation';
import { createBrowserHost } from './browser-host';
import { openViewer, type TestViewer } from './browser-host-test-utils';
import { createPlaywrightProvider } from './playwright-host';

/** A JPEG's pixel width, from its start-of-frame segment. */
function jpegWidth(jpeg: Uint8Array): number {
  for (let i = 2; i + 8 < jpeg.length;) {
    if (jpeg[i] !== 0xff) return 0;
    const marker = jpeg[i + 1];
    if (marker >= 0xc0 && marker <= 0xc3) return (jpeg[i + 7] << 8) | jpeg[i + 8];
    i += 2 + ((jpeg[i + 2] << 8) | jpeg[i + 3]);
  }
  return 0;
}

// Opt-in: tests the user's real CLI and matching Chromium, with a private session.
// No CI job sets the variable; run it by hand after changing the provider, with
// `DORMOUSE_PLAYWRIGHT_TEST_BIN` naming the CLI's binary.
const binaryPath = process.env.DORMOUSE_PLAYWRIGHT_TEST_BIN;
test.skipIf(!binaryPath)('real CLI: GUI launch, viewer sockets, native tabs, input, crisp captures, relaunch and close', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'dor-pw-test-'));
  await mkdir(path.join(cwd, '.playwright'));
  await mkdir(path.join(cwd, 'nested'));
  const server = createServer((_req, res) => { res.end('<title>Playwright fixture</title><script>document.title = `first:${innerWidth}x${innerHeight}@${devicePixelRatio}`</script><input autofocus value="hello"><a href="/next">Next</a>'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  let clipboard = '';
  const host = createBrowserHost({ writeClipboardText: text => { clipboard = text; }, providers: { playwright: () => createPlaywrightProvider() } });
  const pw = (op: BrowserOp, binding: BrowserRequestBinding) => host.request({ provider: 'playwright', binding, ...op });
  let session = '';
  let viewer: TestViewer | undefined;
  const waitFor = async (predicate: () => boolean) => {
    const until = Date.now() + 10000;
    while (!predicate() && Date.now() < until) await new Promise(r => setTimeout(r, 50));
    expect(predicate()).toBe(true);
  };
  try {
    const opened = await pw({ op: 'launch', url, headed: false, initialViewport: { mode: 'fixed', width: 1440, height: 900 } }, { cwd, binaryPath });
    expect(opened.error).toBeUndefined();
    expect(opened.ok).toBe(true);
    session = opened.session!;
    const req = { cwd, binaryPath, session };
    const nested = await pw({ op: 'attach' }, { ...req, cwd: path.join(cwd, 'nested') });
    expect(nested.stream).toBe(opened.stream);
    expect(nested.nativeIdentity).toBe(opened.nativeIdentity);
    const { url: viewUrl } = await pw({ op: 'view', stream: opened.stream! }, req);
    viewer = await openViewer(viewUrl!);
    await waitFor(() => viewer!.frames.length > 0 && viewer!.states.some(m => m.type === 'tabs'));
    await waitFor(() => viewer!.states.some(m => m.type === 'tabs' && m.tabs.some(t => t.title?.startsWith('first:1440x900@'))));
    await expect(openViewer(viewUrl!)).rejects.toThrow('403');
    // Parking drops the viewer socket, then reconnects to the same CLI browser.
    viewer.socket.close();
    await viewer.closed;
    expect((await pw({ op: 'attach' }, req)).stream).toBe(opened.stream);
    viewer = await openViewer((await pw({ op: 'view', stream: opened.stream! }, req)).url!);
    await waitFor(() => viewer!.frames.length > 0);
    expect((await pw({ op: 'edit', edit: 'selectAll' }, req)).ok).toBe(true);
    expect((await pw({ op: 'edit', edit: 'copy' }, req)).ok).toBe(true);
    expect(clipboard).toBe('hello');
    viewer.send({ type: 'input_keyboard', eventType: 'keyDown', key: 'x', code: 'KeyX', text: 'x', windowsVirtualKeyCode: 88 });
    await new Promise(r => setTimeout(r, 200));
    await pw({ op: 'edit', edit: 'selectAll' }, req);
    await pw({ op: 'edit', edit: 'copy' }, req);
    expect(clipboard).toBe('x');
    // The typed key changed the page, so the host sharpened its stream frame.
    await waitFor(() => viewer!.frames.some(f => f.kind === 'crisp'));
    const native = await spawnAndCapture(binaryPath!, [`--session=${session}`, 'tab-new', `${url}/second`], { cwd });
    expect(native.ok && native.exitCode).toBe(0);
    await waitFor(() => viewer!.states.some(m => m.type === 'tabs' && m.tabs.length === 2 && m.tabs[1].active));
    const lastTabs = () => [...viewer!.states].reverse().find((m): m is Extract<ViewerState, { type: 'tabs' }> => m.type === 'tabs');
    const tabState = () => lastTabs()?.tabs.map(t => `${t.tabId}${t.active ? '*' : ''}`).join(' ');
    expect((await pw({ op: 'tab', action: 'select', tabId: lastTabs()!.tabs[0].tabId }, req)).ok).toBe(true);
    await waitFor(() => !!lastTabs()?.tabs[0].active);
    // A pane's new tab opens active.
    expect((await pw({ op: 'tab', action: 'new', url: `${url}/third` }, req)).ok).toBe(true);
    await waitFor(() => lastTabs()?.tabs.length === 3 && !!lastTabs()?.tabs[2].active);
    const [a, b, c] = lastTabs()!.tabs.map(t => t.tabId);
    // Closing an earlier tab leaves the others their ids; closing the active
    // tab activates its right neighbour.
    expect((await pw({ op: 'tab', action: 'close', tabId: a }, req)).ok).toBe(true);
    await waitFor(() => tabState() === `${b} ${c}*`);
    expect((await pw({ op: 'tab', action: 'select', tabId: b }, req)).ok).toBe(true);
    await waitFor(() => tabState() === `${b}* ${c}`);
    expect((await pw({ op: 'tab', action: 'close', tabId: b }, req)).ok).toBe(true);
    await waitFor(() => tabState() === `${c}*`);
    const current = await pw({ op: 'measure' }, req);
    expect(current.ok).toBe(true);
    const differentDpr = current.viewport!.dpr === 2 ? 1 : 2;
    expect((await pw({ op: 'viewport', width: 640, height: 480, dpr: differentDpr }, req)).ok).toBe(false);
    const viewport = await pw({ op: 'viewport', width: 640, height: 480 }, req);
    expect(viewport.ok).toBe(true);
    // Captured at device resolution, unlike the CSS-resolution stream.
    await waitFor(() => viewer!.frames.some(f => f.kind === 'crisp' && jpegWidth(f.jpeg) === 640 * current.viewport!.dpr));
    // No operation outside the typed set reaches the CLI.
    expect((await host.request({ provider: 'playwright', binding: req, op: 'eval', script: 'process.exit()' })).ok).toBe(false);
    const popped = await pw({ op: 'launch', url, headed: true }, req);
    expect(popped.ok, popped.error).toBe(true);
    expect((await pw({ op: 'attach' }, req)).headed).toBe(true);
    await new Promise(r => setTimeout(r, 1000));
    // The relaunch swept its startup blank tab.
    let popTabs = await spawnAndCapture(binaryPath!, [`--session=${session}`, 'tab-list', '--json'], { cwd });
    const tabCount = () => popTabs.ok ? (String(JSON.parse(popTabs.stdout).result).match(/(?:^|\n)- \d+:/g)?.length ?? 0) : 0;
    for (let attempt = 0; attempt < 10 && tabCount() > 1; attempt++) {
      await new Promise(r => setTimeout(r, 200));
      popTabs = await spawnAndCapture(binaryPath!, [`--session=${session}`, 'tab-list', '--json'], { cwd });
    }
    expect(tabCount()).toBe(1);
    const relaunched = await pw({ op: 'launch', url, headed: false }, req);
    expect(relaunched.ok, relaunched.error).toBe(true);
    expect(relaunched.stream).not.toBe(opened.stream);
    // The relaunch ended the old browser's viewer, and nothing views it again.
    expect(await viewer.closed).toBe(1001);
    const stale = await openViewer((await pw({ op: 'view', stream: opened.stream! }, req)).url!);
    expect(await stale.closed).toBe(1011);
    expect((await pw({ op: 'close' }, req)).ok).toBe(true);
    expect((await pw({ op: 'attach' }, req)).ok).toBe(false);
  } finally {
    viewer?.socket.terminate();
    if (session) await pw({ op: 'close' }, { cwd, binaryPath, session });
    await host.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(cwd, { recursive: true, force: true });
  }
}, 60000);

test.skipIf(!binaryPath)('real CLI: a relaunch reopens its tabs in order, the active one selected, headless, headed and back, and a live browser reopens none', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'dor-pw-test-'));
  await mkdir(path.join(cwd, '.playwright'));
  const server = createServer((req, res) => { res.end(`<title>${req.url}</title>`); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const host = createBrowserHost({ writeClipboardText: () => {}, providers: { playwright: () => createPlaywrightProvider() } });
  const binding = { cwd, binaryPath, session: 'dor-pw-reopen' };
  const tabs = { urls: ['/a', '/b', '/c'].map(page => `${origin}${page}`), active: 1 };
  const launch = async (headed: boolean) => {
    const launched = await host.request({ provider: 'playwright', binding, op: 'launch', url: tabs.urls[1], tabs, headed });
    expect(launched.ok, launched.error).toBe(true);
  };
  // The CLI's own view, `- 1: (current) [title](url)` a line.
  const listed = async () => {
    const result = await spawnAndCapture(binaryPath!, [`--session=${binding.session}`, 'tab-list', '--json'], { cwd });
    const text = String(JSON.parse(result.ok ? result.stdout : '{}').result ?? '');
    return [...text.matchAll(/^- \d+: (\(current\) )?\[.*\]\((.*)\)$/gm)].map(([, current, url]) => `${url.replace(origin, '')}${current ? '*' : ''}`).join(' ');
  };
  try {
    await launch(false);
    expect(await listed()).toBe('/a /b* /c');
    await launch(true);
    expect(await listed()).toBe('/a /b* /c');
    await launch(false);
    expect(await listed()).toBe('/a /b* /c');
    // Found live in the mode asked for: its tabs stand, none reopened over them.
    await launch(false);
    expect(await listed()).toBe('/a /b* /c');
  } finally {
    await host.request({ provider: 'playwright', binding, op: 'close' });
    await host.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(cwd, { recursive: true, force: true });
  }
}, 90000);
