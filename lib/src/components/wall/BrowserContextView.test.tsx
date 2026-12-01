// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserContextView, type BrowserContextViewProps } from './BrowserContextView';
import { ensureResizeObserver } from './wall-test-utils';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { rememberBrowserProvider } from './BrowserProviderSwitch';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let props: BrowserContextViewProps;
beforeEach(() => {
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
const press = async (key: string) => { await act(async () => { container.querySelector('[data-terminal-context]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); };

it('shows the page, its origin terminal, where it shows, and that agents cannot drive a webview', () => {
  render();
  expect(container.querySelector('[data-context-kind="browser"]')).not.toBeNull();
  expect(container.querySelector('[data-context-page-title]')!.textContent).toContain('Settings · Dormouse');
  expect(container.querySelector('[data-context-url]')!.textContent).toContain('http://localhost:5173/settings');
  expect(container.querySelector('[data-context-origin]')!.textContent).toContain('pnpm dev :5173');
  expect(button('Open in native webview').getAttribute('aria-pressed')).toBe('true');
  expect(button('Open in iframe embed').getAttribute('aria-pressed')).toBe('false');
  expect(container.querySelector('[data-context-agent]')!.textContent).toBe('agents can’t drive a webview');
  expect(container.querySelector('[data-context-size]')).toBeNull();
});

it('names the command that drives an automated browser, and says when no terminal matched its port', () => {
  props.agentCommand = 'dor agent-browser --key checkout';
  props.served = { port: 5173 };
  props.current = 'agent-browser-screencast';
  render();
  expect(container.querySelector('[data-context-agent]')!.textContent).toContain('dor agent-browser --key checkout');
  expect(container.querySelector('[data-context-origin]')!.textContent).toBe('no terminal matched :5173');
  expect(button('Open in agent-browser screencast').getAttribute('aria-pressed')).toBe('true');
});

it('answers its keys from a keyboard opening: copies, TODO, origin, display, and history', async () => {
  props.shortcuts = true;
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
  // The system browser is the second display target, as on a terminal's port row.
  await press('2');
  expect(props.onDisplay).toHaveBeenCalledWith('system');
  expect(props.onClose).toHaveBeenCalledOnce();
  await press('o');
  expect(props.served!.onFocus).toHaveBeenCalledOnce();
});

it('disables only what the Surface cannot take, naming why: a page the iframe refuses, a provider the host cannot pop out', () => {
  // A restored Playwright screencast on a host without Playwright keeps only its screencast.
  props.current = 'playwright-screencast';
  props.offered = ['playwright-screencast', 'iframe', 'webview'];
  props.iframeRefusal = 'the embedded view frames http:// pages only';
  render();
  expect(button('Open in playwright screencast').disabled).toBe(false);
  expect(button('playwright unavailable on this host').disabled).toBe(true);
  expect(button('the embedded view frames http:// pages only').disabled).toBe(true);
});

it('keeps a failed display choice open with its reason', async () => {
  props.onDisplay = vi.fn(async () => { throw new Error('No browser opens this link'); });
  render();
  await act(async () => { button('Open in system browser').click(); });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe('No browser opens this link');
  expect(props.onClose).not.toHaveBeenCalled();
});

it('sizes a screencast at desktop, phone, or with the pane, the other presets in a list, and any other size in the Display modal', async () => {
  const size = { resize: false, preset: 'laptop', presets: { desktop: { width: 1440, height: 900 }, laptop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } }, onResize: vi.fn(), onPreset: vi.fn(), onCustom: vi.fn() };
  props.size = size;
  props.shortcuts = true;
  render();
  const row = container.querySelector('[data-context-size]')!;
  expect([...row.querySelectorAll('button')].map(b => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['[d]esktop', 'false'], ['[p]hone', 'false'], ['resi[z]e with pane', 'false']]);
  // A preset without a button shows where the list opens.
  expect(row.textContent).toContain('laptop');
  await press('p');
  expect(size.onPreset).toHaveBeenCalledWith('phone');
  await press('z');
  expect(size.onResize).toHaveBeenCalledOnce();
  const select = row.querySelector<HTMLSelectElement>('select[aria-label="Other sizes"]')!;
  expect([...select.options].map(option => option.value)).toEqual(['', 'laptop', 'custom']);
  await act(async () => { select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(size.onCustom).toHaveBeenCalledOnce();
});
