/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakePtyAdapter, setPlatform } from '../../lib/platform';
import type { PlatformAdapter } from '../../lib/platform/types';
import { rememberBrowserProvider, preferredBrowserProvider } from './BrowserProviderSwitch';
import { AgentBrowserScreenModal } from './AgentBrowserScreenModal';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { installBrowserHost, registerStubScreen, STUB_SCREEN } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

/** A Fixed size button: a preset's name, or `custom`. */
const sizeButton = (name: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(button => button.textContent === name)!;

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

describe('AgentBrowserScreenModal', () => {
  it('applies a fixed preset without linking the browser to pane size', () => {
    installBrowserHost();
    const registration = registerStubScreen('preset', { snapshot: { ...STUB_SCREEN, syncEngaged: false } });
    const controller = getAgentBrowserScreenController('preset')!;
    act(() => root.render(<AgentBrowserScreenModal controller={controller} label="surface:3" onClose={() => {}} />));
    act(() => sizeButton('phone').click());
    act(() => [...document.body.querySelectorAll('button')].find((button) => button.textContent?.endsWith('Apply'))!.click());
    expect(vi.mocked(controller.actions.applyViewportSetting)).toHaveBeenCalledWith({ mode: 'fixed', width: 390, height: 844 });
    registration.dispose();
  });

  it('fills preset dimensions, then edits them as Custom without pinning measured DPR', () => {
    installBrowserHost();
    const registration = registerStubScreen('editable', {
      snapshot: { ...STUB_SCREEN, syncEngaged: false, viewport: { w: 1440, h: 900, dpr: 2 } },
    });
    const controller = getAgentBrowserScreenController('editable')!;
    act(() => root.render(<AgentBrowserScreenModal controller={controller} label="surface:3" onClose={() => {}} />));
    const field = (name: string) => document.body.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
    const edit = (name: string, value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(name), value);
      field(name).dispatchEvent(new Event('input', { bubbles: true }));
    });
    const apply = () => act(() => [...document.body.querySelectorAll('button')].find(button => button.textContent?.endsWith('Apply'))!.click());
    act(() => sizeButton('phone').click());
    expect(field('W').value).toBe('390');
    expect(field('H').value).toBe('844');
    expect(field('DPR').value).toBe('2.00');
    act(() => field('W').focus());
    expect(sizeButton('phone').getAttribute('aria-pressed')).toBe('true');
    edit('W', '400');
    expect(sizeButton('phone').getAttribute('aria-pressed')).toBe('false');
    expect(sizeButton('custom').getAttribute('aria-pressed')).toBe('true');
    expect(document.body.querySelector('input[name="screen-target"]:checked')?.closest('label')?.textContent).toContain('Fixed size');
    apply();
    expect(controller.actions.applyViewportSetting).toHaveBeenLastCalledWith({ mode: 'fixed', width: 400, height: 844 });
    act(() => field('DPR').focus());
    edit('DPR', '1.5');
    expect(field('DPR').value).toBe('1.5');
    act(() => field('DPR').blur());
    expect(field('DPR').value).toBe('1.50');
    apply();
    expect(controller.actions.applyViewportSetting).toHaveBeenLastCalledWith({ mode: 'fixed', width: 400, height: 844, dpr: 1.5 });
    edit('DPR', '1.25');
    apply();
    expect(controller.actions.applyViewportSetting).toHaveBeenLastCalledWith({ mode: 'fixed', width: 400, height: 844, dpr: 1.25 });
    registration.dispose();
  });

  it('shows the screencast resolution greyed, never hidden, while another renderer is chosen', () => {
    installBrowserHost();
    const registration = registerStubScreen('popped', { snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-popout' } });
    act(() => root.render(<AgentBrowserScreenModal controller={getAgentBrowserScreenController('popped')!} label="surface:3" onClose={() => {}} />));
    const resolution = () => document.body.querySelector<HTMLFieldSetElement>('fieldset[aria-label="Resolution"]')!;
    expect(resolution().disabled).toBe(true);
    expect(sizeButton('desktop')).toBeDefined();
    const screencast = [...document.body.querySelectorAll('label')].find(label => label.textContent === 'screencast to this pane')!;
    act(() => screencast.querySelector<HTMLInputElement>('input')!.click());
    expect(resolution().disabled).toBe(false);
    registration.dispose();
  });

  it('reopens at the saved phone size without selecting desktop', () => {
    installBrowserHost();
    const registration = registerStubScreen('phone', {
      snapshot: { ...STUB_SCREEN, syncEngaged: false, viewport: { w: 390, h: 844, dpr: 1 } },
      viewportSetting: () => ({ mode: 'fixed', width: 390, height: 844 }),
    });
    const controller = getAgentBrowserScreenController('phone')!;
    act(() => root.render(<AgentBrowserScreenModal controller={controller} label="surface:4" onClose={() => {}} />));
    expect(sizeButton('phone').getAttribute('aria-pressed')).toBe('true');
    expect(sizeButton('desktop').getAttribute('aria-pressed')).toBe('false');
    expect(document.body.querySelector<HTMLInputElement>('input[name="screen-target"]:checked')?.closest('label')?.textContent).toContain('Fixed size');
    registration.dispose();
  });

  it('composes compact capability and presentation glyphs through the modal hierarchy', () => {
    const registration = registerStubScreen('browser-1', {
      snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-screencast' },
    });
    const controller = getAgentBrowserScreenController('browser-1');
    expect(controller).not.toBeNull();

    act(() => root.render(
      <AgentBrowserScreenModal controller={controller!} label="surface:3" onClose={() => {}} />,
    ));

    const option = (title: string) =>
      [...document.body.querySelectorAll('label')].find((label) => label.textContent?.includes(title));

    // Only the provider's two render options carry the robot; the nested
    // resolution rows and the iframe option are presentation-only.
    for (const [label, glyphs, robot] of [
      ['screencast to this pane', 1, true],
      ['Resize with pane', 1, false],
      ['Fixed size', 1, false],
      ['pop-out in its own window', 2, true],
      ['iframe embed', 1, false],
    ] as const) {
      const row = option(label);
      expect(row, label).toBeDefined();
      expect(row?.querySelectorAll('svg'), label).toHaveLength(glyphs);
      const capability = row?.querySelector('[data-agent-capability-icon="robot-wide"]');
      if (robot) expect(capability, label).not.toBeNull();
      else expect(capability, label).toBeNull();
    }

    for (const icon of document.body.querySelectorAll('label svg')) {
      expect(icon.getAttribute('width')).toBe('14');
      expect(icon.getAttribute('height')).toBe('14');
    }

    registration.dispose();
  });

  it('offers Playwright sizing without emulation and dispatches the selected provider', () => {
    installBrowserHost();
    const registration = registerStubScreen('playwright', { snapshot: { ...STUB_SCREEN, renderMode: 'playwright-screencast' } });
    const controller = getAgentBrowserScreenController('playwright')!;
    act(() => root.render(<AgentBrowserScreenModal controller={controller} label="surface:4" onClose={() => {}} />));
    expect(document.body.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('playwright');
    expect(document.body.querySelectorAll('input[name="screen-target"]')).toHaveLength(2);
    expect(document.body.textContent).not.toContain('Emulate');
    expect(document.body.textContent).not.toContain('Galaxy S25');
    const popout = [...document.body.querySelectorAll('label')].find(label => label.textContent === 'pop-out in its own window')!;
    act(() => popout.querySelector<HTMLInputElement>('input')!.click());
    act(() => [...document.body.querySelectorAll('button')].find(button => button.textContent?.endsWith('Apply'))!.click());
    expect(controller.actions.setRenderMode).toHaveBeenCalledWith('playwright-popout');
    registration.dispose();
  });

  it('switches providers without duplicating presentations or applying before confirmation', () => {
    installBrowserHost();
    rememberBrowserProvider('playwright');
    const registration = registerStubScreen('switch-provider', {
      snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-popout' },
    });
    const controller = getAgentBrowserScreenController('switch-provider')!;
    const close = vi.fn();
    act(() => root.render(<AgentBrowserScreenModal controller={controller} label="surface:8" onClose={close} />));
    expect(document.body.querySelector('button[aria-label="switch to playwright"]')).not.toBeNull();
    expect(document.body.querySelectorAll('input[name="render-mode"]')).toHaveLength(3);
    act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="switch to playwright"]')!.click());
    expect(controller.actions.setRenderMode).not.toHaveBeenCalled();
    act(() => [...document.body.querySelectorAll('button')].find(button => button.textContent?.endsWith('Apply'))!.click());
    expect(controller.actions.setRenderMode).toHaveBeenCalledWith('playwright-popout');
    expect(preferredBrowserProvider(['agent-browser', 'playwright'])).toBe('playwright');
    expect(close).toHaveBeenCalledOnce();
    registration.dispose();
  });

  it('offers only the render modes the controller declares, whatever the host supports', () => {
    // A tool on a host with every provider: Playwright and popout would strand it.
    installBrowserHost();
    const registration = registerStubScreen('tool', {
      snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-screencast' },
      renderModes: ['agent-browser-screencast', 'iframe'],
    });
    act(() => root.render(
      <AgentBrowserScreenModal controller={getAgentBrowserScreenController('tool')!} label="surface:5" onClose={() => {}} />,
    ));
    const options = [...document.body.querySelectorAll('input[name="render-mode"]')]
      .map((input) => input.closest('label')?.textContent);
    expect(options).toEqual(['screencast to this pane', 'iframe embed']);
    registration.dispose();
  });

  it.each(['https', 'HTTPS', 'hTtPs'])('tells the user the embed drops logins, and refuses %s pages on a proxying host', (scheme) => {
    const platform: PlatformAdapter = new FakePtyAdapter();
    platform.createIframeProxyUrl = async () => ({ ok: true, url: 'http://127.0.0.1:61234/' });
    setPlatform(platform);
    const iframeRow = () => [...document.body.querySelectorAll('label')].find((label) => label.textContent?.includes('iframe embed'))!;

    const secure = registerStubScreen('secure', {
      snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-screencast' },
      chrome: { url: `${scheme}://example.com/account`, displayUrl: 'example.com/account', title: null, key: null },
    });
    act(() => root.render(<AgentBrowserScreenModal controller={getAgentBrowserScreenController('secure')!} label="surface:5" onClose={() => {}} />));
    expect(iframeRow().parentElement!.textContent).toContain('logins');
    expect(iframeRow().querySelector('input')!.disabled).toBe(true);
    expect(iframeRow().textContent).toContain('the embedded view frames http:// pages only');
    secure.dispose();

    // Nothing but http(s) is framed at all.
    const file = registerStubScreen('file', {
      snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-screencast' },
      chrome: { url: 'file:///tmp/report.html', displayUrl: 'report.html', title: null, key: null },
    });
    act(() => root.render(<AgentBrowserScreenModal controller={getAgentBrowserScreenController('file')!} label="surface:7" onClose={() => {}} />));
    expect(iframeRow().querySelector('input')!.disabled).toBe(true);
    file.dispose();

    const local = registerStubScreen('local', {
      snapshot: { ...STUB_SCREEN, renderMode: 'agent-browser-screencast' },
      chrome: { url: 'http://localhost:5173/', displayUrl: 'localhost:5173/', title: null, key: null },
    });
    act(() => root.render(<AgentBrowserScreenModal controller={getAgentBrowserScreenController('local')!} label="surface:6" onClose={() => {}} />));
    expect(iframeRow().querySelector('input')!.disabled).toBe(false);
    // The page can move to https after iframe was picked: Apply then stands down.
    act(() => iframeRow().querySelector<HTMLInputElement>('input')!.click());
    const apply = () => [...document.body.querySelectorAll('button')].find((button) => button.textContent?.endsWith('Apply'))!;
    expect(apply().disabled).toBe(false);
    act(() => local.updateChrome({ url: 'https://example.com/', displayUrl: 'example.com/', title: null, key: null }));
    expect(apply().disabled).toBe(true);
    local.dispose();
  });

  it('offers an iframe embed the swap to screencast at Resize with pane', () => {
    installBrowserHost();
    const registration = registerStubScreen('embed', {
      snapshot: { ...STUB_SCREEN, renderMode: 'iframe', syncEngaged: false, viewport: { w: 0, h: 0, dpr: 0 } },
      hostCapable: false,
      viewportSetting: () => ({ mode: 'pane-sync' }),
    });
    const controller = getAgentBrowserScreenController('embed')!;
    act(() => root.render(<AgentBrowserScreenModal controller={controller} label="surface:9" onClose={() => {}} />));
    const screencast = [...document.body.querySelectorAll('label')].find(label => label.textContent === 'screencast to this pane')!;
    act(() => screencast.querySelector<HTMLInputElement>('input')!.click());
    expect(document.body.querySelector('input[name="screen-target"]:checked')?.closest('label')?.textContent).toContain('Resize with pane');
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="W"]')!.value).toBe('1440');
    const apply = [...document.body.querySelectorAll('button')].find(button => button.textContent?.endsWith('Apply'))!;
    expect(apply.disabled).toBe(false);
    act(() => apply.click());
    expect(controller.actions.setRenderMode).toHaveBeenCalledWith('agent-browser-screencast', { viewport: { mode: 'pane-sync' } });
    registration.dispose();
  });

  it('keeps resize selected while an engaged sync is transiently scaled', () => {
    const registration = registerStubScreen('browser-transient', {
      snapshot: {
        ...STUB_SCREEN,
        renderMode: 'agent-browser-screencast',
        syncEngaged: true,
      },
    });
    const controller = getAgentBrowserScreenController('browser-transient');
    expect(controller).not.toBeNull();

    act(() => root.render(
      <AgentBrowserScreenModal controller={controller!} label="surface:3" onClose={() => {}} />,
    ));

    const optionInput = (title: string) =>
      [...document.body.querySelectorAll('label')]
        .find((label) => label.textContent?.includes(title))
        ?.querySelector<HTMLInputElement>('input[type="radio"]');

    expect(optionInput('Resize with pane')?.checked).toBe(true);
    expect(optionInput('Fixed size')?.checked).toBe(false);

    const apply = [...document.body.querySelectorAll('button')]
      .find((button) => button.textContent?.endsWith('Apply'));
    act(() => apply?.click());
    expect(controller!.actions.engageSync).toHaveBeenCalledOnce();
    expect(controller!.actions.applyViewportSetting).not.toHaveBeenCalled();

    registration.dispose();
  });
});
