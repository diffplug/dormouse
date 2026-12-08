// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserContextView, type BrowserContextViewProps } from './BrowserContextView';
import { ensureResizeObserver } from './wall-test-utils';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { rememberBrowserProvider } from './BrowserProviderSwitch';
import type { PhoneUrl } from '../../host/remote/service-protocol';

const phone = vi.hoisted(() => ({ urls: null as PhoneUrl[] | null, asked: [] as string[], pushed: [] as unknown[][] }));
vi.mock('../../remote/burrow/burrow-status-store', async (importOriginal) => ({
  ...await importOriginal<object>(),
  loadPhoneUrls: async (url: string) => { phone.asked.push(url); return phone.urls; },
  pushUrlToPhone: async (...args: unknown[]) => { phone.pushed.push(args); },
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let props: BrowserContextViewProps;
beforeEach(() => {
  phone.urls = null; phone.asked = []; phone.pushed = [];
  rememberBrowserProvider('agent-browser');
  setPlatform(new FakePtyAdapter()); ensureResizeObserver();
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  props = {
    surfaceId: 'surface:12', title: 'Settings · Dormouse', url: 'http://localhost:5173/settings', todo: false,
    served: { label: 'pnpm dev', port: 5173, onFocus: vi.fn() },
    current: 'webview', offered: ['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe', 'webview'],
    onClose: vi.fn(), onTodo: vi.fn(), onBack: vi.fn(), onForward: vi.fn(), onReload: vi.fn(),
    onCopy: vi.fn(async () => {}), onDisplay: vi.fn(),
  };
});
afterEach(() => { act(() => root.unmount()); container.remove(); });
const render = () => act(() => root.render(<BrowserContextView {...props} />));
const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
// A key goes down and comes back up: a context's keys act on release.
const press = async (key: string) => { await act(async () => {
  const target = container.contains(document.activeElement) ? document.activeElement! : container.querySelector('[data-terminal-context]')!;
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }));
}); };
const switchTo = async () => { await act(async () => button('Switch where this page shows').click()); };

it('shows the page, its origin terminal, where it shows, and that agents cannot drive a webview', async () => {
  render();
  expect(container.querySelector('[data-context-kind="browser"]')).not.toBeNull();
  expect(container.querySelector('[data-context-page-title]')!.textContent).toContain('Settings · Dormouse');
  expect(container.querySelector('[data-context-url]')!.textContent).toContain('http://localhost:5173/settings');
  expect(container.querySelector('[data-context-origin]')!.textContent).toContain('pnpm dev :5173');
  expect(container.querySelector('[data-context-display]')!.textContent).toBe('native webviewsw[i]tch…');
  expect(container.querySelector('[data-context-agent]')!.textContent).toBe('agents can’t drive a webview');
  expect(container.querySelector('[data-context-size]')).toBeNull();
  // The list names every target, the one showing now marked.
  await switchTo();
  const rows = [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] [data-choice]')];
  expect(rows.map(row => row.textContent)).toEqual(['[1]native webviewcurrent', '[2]iframe embed', '[3]agent-browser screencast', '[4]agent-browser popout', '[5]playwright screencast', '[6]playwright popout', '[7]system browser']);
  expect(rows.map(row => row.getAttribute('aria-current'))).toEqual(['true', null, null, null, null, null, null]);
});

it('names the command that drives an automated browser, and says when no terminal matched its port', async () => {
  props.agentCommand = 'dor agent-browser --key checkout';
  props.served = { port: 5173 };
  props.current = 'agent-browser-screencast';
  render();
  expect(container.querySelector('[data-context-agent]')!.textContent).toContain('dor agent-browser --key checkout');
  expect(container.querySelector('[data-context-origin]')!.textContent).toBe('no terminal matched :5173');
  expect(container.querySelector('[data-context-display]')!.textContent).toContain('agent-browser screencast');
  // Its provider first, whichever is remembered.
  rememberBrowserProvider('playwright');
  await switchTo();
  expect(container.querySelector('[role="dialog"] [aria-current="true"]')!.getAttribute('aria-label')).toBe('Open in agent-browser screencast');
  expect(container.querySelector('[role="dialog"] [data-choice-key="3"]')!.getAttribute('aria-label')).toBe('Open in agent-browser screencast');
});

it('answers its keys: copies, TODO, origin, display, and history', async () => {
  render();
  await press('c');
  expect(props.onCopy).toHaveBeenLastCalledWith('Settings · Dormouse');
  await press('u');
  expect(props.onCopy).toHaveBeenLastCalledWith('http://localhost:5173/settings');
  await press('s');
  expect(props.onCopy).toHaveBeenLastCalledWith('surface:12');
  await press('t');
  expect(props.onTodo).toHaveBeenCalledOnce();
  await press('[');
  await press(']');
  await press('r');
  expect([props.onBack, props.onForward, props.onReload].map(fn => vi.mocked(fn).mock.calls.length)).toEqual([1, 1, 1]);
  // The system browser, which leaves the app, is the last display target, as on a terminal's port row.
  await press('i');
  await press('7');
  expect(props.onDisplay).toHaveBeenCalledWith('system');
  expect(props.onClose).toHaveBeenCalledOnce();
  await press('o');
  expect(props.served!.onFocus).toHaveBeenCalledOnce();
});

it('disables only what the Surface cannot take, naming why: a page the iframe refuses, a provider the host cannot pop out', async () => {
  // A restored Playwright screencast on a host without Playwright keeps only its screencast.
  props.current = 'playwright-screencast';
  props.offered = ['playwright-screencast', 'iframe', 'webview'];
  props.iframeRefusal = 'the embedded view frames http:// pages only';
  render();
  await switchTo();
  expect(button('Open in playwright screencast').disabled).toBe(false);
  expect(button('playwright unavailable on this host').disabled).toBe(true);
  expect(button('the embedded view frames http:// pages only').disabled).toBe(true);
});

it('keeps a failed display choice open with its reason', async () => {
  props.onDisplay = vi.fn(async () => { throw new Error('No browser opens this link'); });
  render();
  await switchTo();
  await act(async () => { button('Open in system browser').click(); });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('No browser opens this link');
  expect(props.onClose).not.toHaveBeenCalled();
});

it('sizes a screencast at desktop, phone, or with the pane, the other presets in a list, and any other size in the Display modal', async () => {
  const size = { resize: false, preset: 'laptop', presets: { desktop: { width: 1440, height: 900 }, laptop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } }, onResize: vi.fn(), onPreset: vi.fn(), onCustom: vi.fn() };
  props.size = size;
  render();
  const row = container.querySelector('[data-context-size]')!;
  // A preset without a button names itself where the list opens.
  expect([...row.querySelectorAll('button')].map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['[d]esktop', 'false'], ['[p]hone', 'false'], ['resi[z]e with pane', 'false'], ['laptop…[v]', 'true']]);
  await press('p');
  expect(size.onPreset).toHaveBeenCalledWith('phone');
  await press('z');
  expect(size.onResize).toHaveBeenCalledOnce();
  await press('v');
  // The list says what it is, marks the size showing now, and names the way out.
  expect(container.querySelector('[role="dialog"]')!.textContent).toBe('Other sizes[1]laptop 1280 × 800current[2]custom…[Esc]back');
  await press('2');
  expect(size.onCustom).toHaveBeenCalledOnce();
});

it('offers push to phone once the Burrow service answers, one action per allowed network, a refused one naming why', async () => {
  phone.urls = [
    { url: 'http://192.168.1.5:5173/settings', network: 'Local network' },
    { url: 'http://100.101.102.103:5173/settings', network: 'Tailscale', refusal: 'Nothing answers at 100.101.102.103:5173' },
  ];
  await act(async () => root.render(<BrowserContextView {...props} />));
  expect(phone.asked).toEqual(['http://localhost:5173/settings']);
  await press('i');
  expect(button('Push http://192.168.1.5:5173/settings to your phone').textContent).toBe('[8]push to phone · Local network');
  expect(button('Nothing answers at 100.101.102.103:5173').disabled).toBe(true);
  // After the seven display targets.
  await press('8');
  expect(phone.pushed).toEqual([['http://192.168.1.5:5173/settings', 'Settings · Dormouse']]);
  expect(props.onDisplay).not.toHaveBeenCalled();
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('offers one plain push action where the page goes as it is', async () => {
  phone.urls = [{ url: 'https://example.com/' }];
  await act(async () => root.render(<BrowserContextView {...props} />));
  await switchTo();
  expect(button('Push https://example.com/ to your phone').textContent).toBe('[8]push to phone');
});
