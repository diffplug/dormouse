/**
 * @vitest-environment jsdom
 */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import type { PlatformAdapter } from '../../lib/platform/types';
import { rememberBrowserProvider, preferredBrowserProvider } from './BrowserProviderSwitch';
import { AgentBrowserScreenModal } from './AgentBrowserScreenModal';
import { getAgentBrowserScreenController, type RenderMode, type ScreenController } from './agent-browser-screen';
import { useTabSwapGate } from './TabStrip';
import { installBrowserHost, registerStubScreen, STUB_SCREEN } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  rememberBrowserProvider('agent-browser');
  setPlatform(new FakePtyAdapter());
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setPlatform(new FakePtyAdapter());
});

const open = (id: string, onClose: () => void = () => {}): ScreenController => {
  const controller = getAgentBrowserScreenController(id)!;
  act(() => root.render(<AgentBrowserScreenModal key={id} controller={controller} label="surface:3" onClose={onClose} />));
  return controller;
};
const rows = () => [...document.body.querySelectorAll<HTMLButtonElement>('button[data-modal-key]')];
const row = (label: string) => rows().find(button => button.textContent?.includes(label))!;
const button = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent === label)!;
const press = (key: string, target: Element = document.activeElement ?? document.body) =>
  act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const field = (name: string) => document.body.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const edit = (name: string, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(name), value);
  field(name).dispatchEvent(new Event('input', { bubbles: true }));
});

describe('AgentBrowserScreenModal', () => {
  const listed = () => rows().map(button => [button.dataset.modalKey, button.textContent?.match(/[\w-]+ (screencast|popout)|iframe embed|native webview/)?.[0]]);

  it('numbers webview, iframe, then the showing provider\'s renderers first, marking and focusing the current one', () => {
    const registration = registerStubScreen('list', {
      snapshot: { ...STUB_SCREEN, renderMode: 'playwright-popout' },
      renderModes: ['agent-browser-screencast', 'agent-browser-popout', 'playwright-screencast', 'playwright-popout', 'iframe', 'webview'],
    });
    open('list');
    expect(listed()).toEqual([
      ['1', 'native webview'],
      ['2', 'iframe embed'],
      ['3', 'playwright screencast'],
      ['4', 'playwright popout'],
      ['5', 'agent-browser screencast'],
      ['6', 'agent-browser popout'],
    ]);
    expect(rows().filter(button => button.getAttribute('aria-pressed') === 'true')).toEqual([row('playwright popout')]);
    expect(document.activeElement).toBe(row('playwright popout'));
    // A popout's window owns its size.
    expect(document.body.textContent).not.toContain('Resolution');
    registration.dispose();
  });

  it('swaps at once on a number or a click, remembering the provider, and ignores the current one', () => {
    installBrowserHost();
    const registration = registerStubScreen('swap', { snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-popout' } });
    const close = vi.fn();
    const controller = open('swap', close);
    press('3');
    expect(controller.actions.setRenderMode).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    press('5');
    expect(controller.actions.setRenderMode).toHaveBeenCalledExactlyOnceWith('playwright-popout', undefined);
    expect(preferredBrowserProvider(['agent-browser', 'playwright'])).toBe('playwright');
    expect(close).toHaveBeenCalledOnce();
    act(() => row('iframe embed').click());
    expect(controller.actions.setRenderMode).toHaveBeenLastCalledWith('iframe', undefined);
    expect(close).toHaveBeenCalledTimes(2);
    registration.dispose();
  });

  it('hands the keyboard to the tab swap confirm its swap raises, which ignores the choosing key held down', () => {
    const registration = registerStubScreen('handover', { snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-screencast' } });
    const controller = getAgentBrowserScreenController('handover')!;
    const swapped = vi.fn();
    function Pane() {
      const [open, setOpen] = useState(true);
      const { gate, overlay } = useTabSwapGate(3);
      vi.mocked(controller.actions.setRenderMode!).mockImplementation((mode: RenderMode) => gate(mode, swapped));
      return <>{open && <AgentBrowserScreenModal controller={controller} label="surface:3" onClose={() => setOpen(false)} />}<div className="relative">{overlay}</div></>;
    }
    act(() => root.render(<Pane />));
    press('1');
    expect(document.body.textContent).not.toContain('iframe embed');
    expect(document.activeElement?.textContent).toBe('[1] Continue and close 2 other tabs');
    act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: '1', repeat: true, bubbles: true, cancelable: true })));
    expect(swapped).not.toHaveBeenCalled();
    press('1');
    expect(swapped).toHaveBeenCalledOnce();
    registration.dispose();
  });

  it('carries an embed\'s pane sizing into its swap to a screencast', () => {
    installBrowserHost();
    const registration = registerStubScreen('embed', {
      snapshot: { ...STUB_SCREEN, renderMode: 'iframe', syncEngaged: false, viewport: { w: 0, h: 0, dpr: 0 } },
      hostCapable: false,
      viewportSetting: () => ({ mode: 'pane-sync' }),
    });
    const controller = open('embed');
    press('2');
    expect(controller.actions.setRenderMode).toHaveBeenCalledWith('agent-browser-screencast', { viewport: { mode: 'pane-sync' } });
    registration.dispose();
  });

  it('leads with the remembered provider where none is showing', () => {
    rememberBrowserProvider('playwright');
    const registration = registerStubScreen('remembered', { snapshot: { ...STUB_SCREEN, renderMode: 'iframe' } });
    open('remembered');
    expect(listed().map(([, label]) => label)).toEqual(['iframe embed', 'playwright screencast', 'playwright popout', 'agent-browser screencast', 'agent-browser popout']);
    registration.dispose();
  });

  it('offers only the render modes the controller declares, whatever the host supports', () => {
    // A tool on a host with every provider: Playwright and popout would strand it.
    installBrowserHost();
    const registration = registerStubScreen('tool', { renderModes: ['agent-browser-screencast', 'iframe'] });
    open('tool');
    expect(listed()).toEqual([['1', 'iframe embed'], ['2', 'agent-browser screencast']]);
    expect(document.body.textContent).not.toContain('playwright');
    registration.dispose();
  });

  it('composes compact capability and presentation glyphs on each renderer', () => {
    const registration = registerStubScreen('glyphs');
    open('glyphs');
    for (const [label, robot] of [['agent-browser screencast', true], ['agent-browser popout', true], ['iframe embed', false]] as const) {
      const capability = row(label).querySelector('[data-agent-capability-icon="robot-wide"]');
      if (robot) expect(capability, label).not.toBeNull();
      else expect(capability, label).toBeNull();
    }
    registration.dispose();
  });

  it.each(['https', 'HTTPS', 'hTtPs'])('tells the user the embed drops logins, and refuses %s pages on a proxying host', (scheme) => {
    const platform: PlatformAdapter = new FakePtyAdapter();
    platform.createIframeProxyUrl = async () => ({ ok: true, url: 'http://127.0.0.1:61234/' });
    setPlatform(platform);

    const secure = registerStubScreen('secure', {
      chrome: { url: `${scheme}://example.com/account`, displayUrl: 'example.com/account', title: null, key: null },
    });
    const controller = open('secure');
    expect(document.body.textContent).toContain('no logins/cookies');
    expect(row('iframe embed').disabled).toBe(true);
    expect(row('iframe embed').dataset.modalKey).toBe('1');
    expect(row('iframe embed').textContent).toContain('the embedded view frames http:// pages only');
    press('1');
    expect(controller.actions.setRenderMode).not.toHaveBeenCalled();
    secure.dispose();

    // Nothing but http(s) is framed at all.
    const file = registerStubScreen('file', {
      chrome: { url: 'file:///tmp/report.html', displayUrl: 'report.html', title: null, key: null },
    });
    open('file');
    expect(row('iframe embed').disabled).toBe(true);
    file.dispose();

    // The page can move to https while the modal is open.
    const local = registerStubScreen('local', {
      chrome: { url: 'http://localhost:5173/', displayUrl: 'localhost:5173/', title: null, key: null },
    });
    open('local');
    expect(row('iframe embed').disabled).toBe(false);
    act(() => local.updateChrome({ url: 'https://example.com/', displayUrl: 'example.com/', title: null, key: null }));
    expect(row('iframe embed').disabled).toBe(true);
    local.dispose();
  });

  it('applies a preset at once and closes, without linking the browser to pane size', async () => {
    installBrowserHost();
    const registration = registerStubScreen('preset', { snapshot: { ...STUB_SCREEN, syncEngaged: false } });
    const close = vi.fn();
    const controller = open('preset', close);
    await act(async () => button('phone · 390 × 844').click());
    expect(controller.actions.applyViewportSetting).toHaveBeenCalledWith({ mode: 'fixed', width: 390, height: 844 });
    expect(controller.actions.engageSync).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    registration.dispose();
  });

  it('keeps the modal open with the reason when a size fails to apply', async () => {
    installBrowserHost();
    const registration = registerStubScreen('fails', { snapshot: { ...STUB_SCREEN, syncEngaged: false } });
    const close = vi.fn();
    const controller = open('fails', close);
    vi.mocked(controller.actions.applyViewportSetting!).mockRejectedValueOnce(new Error('DPR 3 is not this context\'s'));
    await act(async () => button('phone · 390 × 844').click());
    expect(close).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('DPR 3 is not this context\'s');
    registration.dispose();
  });

  it('marks the saved preset, and Resize with pane while an engaged sync is transiently scaled', () => {
    const phone = registerStubScreen('phone', {
      snapshot: { ...STUB_SCREEN, syncEngaged: false, viewport: { w: 390, h: 844, dpr: 1 } },
      viewportSetting: () => ({ mode: 'fixed', width: 390, height: 844 }),
    });
    open('phone');
    const pressed = () => [...document.body.querySelectorAll('button[aria-pressed="true"]:not([data-modal-key])')].map(b => b.textContent);
    expect(pressed()).toEqual(['phone · 390 × 844']);
    phone.dispose();

    const synced = registerStubScreen('synced', { snapshot: { ...STUB_SCREEN, syncEngaged: true, viewport: { w: 1100, h: 700, dpr: 1 } } });
    const controller = open('synced');
    expect(pressed()).toEqual(['Resize with pane']);
    act(() => button('Resize with pane').click());
    expect(controller.actions.engageSync).toHaveBeenCalledOnce();
    expect(controller.actions.applyViewportSetting).not.toHaveBeenCalled();
    synced.dispose();
  });

  it('applies a typed size on Enter without pinning measured DPR, and leaves typed digits to the fields', async () => {
    installBrowserHost();
    const registration = registerStubScreen('custom', {
      snapshot: { ...STUB_SCREEN, syncEngaged: false, viewport: { w: 1000, h: 700, dpr: 2 } },
    });
    const controller = open('custom');
    expect(field('W').value).toBe('1000');
    expect(field('DPR').value).toBe('2.00');
    act(() => field('W').focus());
    press('3', field('W'));
    expect(controller.actions.setRenderMode).not.toHaveBeenCalled();
    edit('W', '400');
    const submit = () => act(async () => field('W').form!.requestSubmit());
    await submit();
    expect(controller.actions.applyViewportSetting).toHaveBeenLastCalledWith({ mode: 'fixed', width: 400, height: 700 });
    edit('DPR', '1.5');
    await submit();
    expect(controller.actions.applyViewportSetting).toHaveBeenLastCalledWith({ mode: 'fixed', width: 400, height: 700, dpr: 1.5 });
    registration.dispose();
  });

  it('shows the size fields whatever is marked, as the browser context\'s custom… opens it for them, and offers no resolution where the host cannot drive it', () => {
    const preset = registerStubScreen('fields', { viewportSetting: () => ({ mode: 'fixed', width: 1440, height: 900 }), snapshot: { ...STUB_SCREEN, syncEngaged: false } });
    open('fields');
    expect(button('desktop · 1440 × 900').getAttribute('aria-pressed')).toBe('true');
    expect(field('W').value).toBe('1440');
    preset.dispose();

    const incapable = registerStubScreen('incapable', { hostCapable: false });
    open('incapable');
    expect(document.body.textContent).not.toContain('Resolution');
    expect(document.body.textContent).toContain('can\'t drive the browser viewport');
    incapable.dispose();
  });
});
