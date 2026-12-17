/**
 * @vitest-environment jsdom
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ reapsTools: false }));
vi.mock('../lib/platform', () => ({
  IS_MAC: false,
  IS_WINDOWS: false,
  getPlatform: () => ({ alertPublishSettings: vi.fn(), reapsTools: platform.reapsTools }),
  getPlatformOrNull: () => ({ alertPublishSettings: vi.fn() }),
}));

import { recordToolDirty, resetToolDirty } from '../lib/tool-dirty-store';
import { Baseboard, type BaseboardProps } from './Baseboard';
import { installLocalStorageStub } from '../lib/local-storage-test-utils';
import { applyAlertSettingsFromHost, DEFAULT_ALERT_SETTINGS, getAlertSettings } from '../lib/alert-settings';
import { createDialogKeyboardCoordinator, DialogKeyboardContext, SelectedIdContext, WorkspaceActiveContext, WorkspaceIdContext } from './wall/wall-context';
import { createWorkspace, getWorkspace, resetWorkspaces } from '../lib/workspace-store';
import type { DoorChip } from './wall/wall-types';
import { RETAINED_PAGES_WARN_ABOVE } from './RetainedPagesIndicator';
import {
  addInstalledTheme,
  getActiveThemeId,
  setActiveThemeId,
  setDefaultThemeId,
  type DormouseTheme,
} from '../lib/themes';
import { resetShellStore, seedShellStore } from '../lib/shell-store';
import { resetPushDevices, setPushDevices, setPushDevicesRefresher } from '../lib/push-devices';
import { clearTerminalActivity, setTerminalActivity } from '../lib/session-activity-store';
import { createAlertEpisode } from '../lib/alert-episode';
import { makeStubBurrowLink, SELF_HOST_UNENROLLED_STATUS, UNENROLLED_STATUS } from '../host/remote/test-burrow-link';
import { ALARM_UPSELL_SHOWN_AT_KEY } from '../lib/alarm-upsell';
import type { BurrowConsoleStatus } from '../host/remote/service-protocol';
import type { ManagedVoicePort } from '../lib/platform/managed-voice-types';
import { makeStubManagedVoicePort } from '../lib/platform/test-ports';
import { networkPolicyResult, nothingPolicy } from '../remote/network-policy';
import { FLIP_AFTER_MS } from './SettingsPreview';
import { paneWebviewsOccluded } from '../lib/pane-webview-occlusion';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const KIMBIE_DARK = 'vscode.theme-kimbie-dark.kimbie-dark';
const INSTALLED_THEME: DormouseTheme = {
  id: 'review.installed-theme',
  label: 'Review Installed',
  type: 'dark',
  swatch: '#111111',
  accent: '#eeeeee',
  vars: {},
  origin: {
    kind: 'installed',
    extensionId: 'review/installed-theme',
    installedAt: '2026-08-17T00:00:00.000Z',
  },
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  installLocalStorageStub();
  window.localStorage.clear();
  applyAlertSettingsFromHost(DEFAULT_ALERT_SETTINGS);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

/** Render `doors`, with `selected` as the selected Door. */
function renderBaseboard(doors: DoorChip[], selected: string | null = null): void {
  act(() => root.render(
    <SelectedIdContext.Provider value={selected}><Baseboard items={doors} onReattach={() => {}} /></SelectedIdContext.Provider>,
  ));
}

/** A 244px baseboard whose always-present right cluster is 72px, every other
 *  element measuring `widthOf` it. */
function stubBaseboardWidths(widthOf: (element: HTMLElement) => number): void {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: HTMLElement) {
      const width = target.classList.contains('h-7') ? 244 : 72;
      const entry: ResizeObserverEntry = {
        target,
        // The baseboard reads only the width.
        contentRect: { width } as DOMRectReadOnly,
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      };
      this.callback([entry], this as unknown as ResizeObserver);
    }
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return widthOf(this);
  });
}

afterEach(() => {
  // Module state, so it outlives the component under test.
  setDefaultThemeId(null);
  resetShellStore();
  act(() => root.unmount());
  resetWorkspaces();
  resetPushDevices();
  container.remove();
  applyAlertSettingsFromHost(DEFAULT_ALERT_SETTINGS);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Baseboard command-mode hint', () => {
  const hintShown = () => container.textContent!.includes('to enter command mode');
  /** The baseboard `width` wide and its right cluster `cluster` wide. */
  function widths(width: number, cluster: number): void {
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: HTMLElement) {
        const entry = { target, contentRect: { width: target.classList.contains('h-7') ? width : cluster } } as unknown as ResizeObserverEntry;
        this.callback([entry], this as unknown as ResizeObserver);
      }
      disconnect() {}
    });
  }
  const render = (props: Partial<BaseboardProps>, doors: DoorChip[] = []) => act(() => root.render(<Baseboard items={doors} onReattach={() => {}} {...props} />));

  it('measures its room beside the right cluster, so a sidebar\'s Baseboard has room at its default width', () => {
    // A 360px sidebar's Baseboard: no controls, so all its width is room.
    widths(346, 0);
    render({ controls: false });
    expect(hintShown()).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    // The same width beside the window-level controls is too little.
    widths(346, 76);
    render({});
    expect(hintShown()).toBe(false);
  });

  it('yields to any Door, and shows only where the Window puts it', () => {
    widths(1000, 76);
    render({});
    expect(hintShown()).toBe(true);
    render({}, [{ id: 'a', title: 'a', kind: 'terminal' }]);
    expect(hintShown()).toBe(false);
    render({ hint: false });
    expect(hintShown()).toBe(false);
  });
});

describe('Baseboard settings controls', () => {
  it('reveals a selected overflow Door and keeps it visible after its predecessor is deleted', () => {
    const items = ['a', 'b', 'c'].map(id => ({ id, title: id, kind: 'terminal' as const }));
    // The zero-width test viewport fits exactly one Door.
    renderBaseboard(items, 'a');
    renderBaseboard(items, 'c');
    expect(container.querySelector('[data-door-id="c"]')).not.toBeNull();
    renderBaseboard(items.slice(1), 'c');
    expect(container.querySelector('[data-door-id="c"]')).not.toBeNull();
    expect(container.querySelector('[data-door-id="b"]')).toBeNull();
  });

  it('keeps the off-screen measuring Doors out of the tab order', () => {
    renderBaseboard(['a', 'b'].map(id => ({ id, title: id, kind: 'terminal' as const })));
    const hiddenTabStops = [...container.querySelectorAll<HTMLButtonElement>('[aria-hidden] button')]
      .filter(button => button.tabIndex >= 0 && !button.closest('[inert]'));
    expect(hiddenTabStops).toEqual([]);
  });

  // #610: minimized iframes are never evicted, so many of them earn a quiet note.
  it('counts the minimized pages that stay live, quietly, only past the threshold', () => {
    const doors = (n: number): DoorChip[] => Array.from({ length: n }, (_, i) => ({
      id: `page-${i}`, title: `page ${i}`, kind: 'browser' as const, browserDisplay: 'iframe' as const, livePage: true,
    }));
    const screencast: DoorChip = { id: 'cast', title: 'cast', kind: 'browser', browserDisplay: 'agent-browser-resize' };
    renderBaseboard([...doors(RETAINED_PAGES_WARN_ABOVE), screencast]);
    expect(container.querySelector('[data-retained-pages]')).toBeNull();
    renderBaseboard([...doors(RETAINED_PAGES_WARN_ABOVE + 1), screencast]);
    const indicator = container.querySelector('[data-retained-pages]');
    expect(indicator?.getAttribute('data-retained-pages')).toBe(String(RETAINED_PAGES_WARN_ABOVE + 1));
    expect(indicator?.getAttribute('title')).toContain('still running');
    expect(indicator?.querySelector('button')).toBeNull();
  });

  it('keeps separate speech, push, and general settings buttons', () => {
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));

    expect(container.querySelectorAll('[data-alarm-setting]')).toHaveLength(2);
    expect(container.querySelector('[data-alarm-setting="speech"]')?.getAttribute('aria-pressed'))
      .toBe('false');
    expect(container.querySelector('[data-alarm-setting="push"]')?.getAttribute('aria-pressed'))
      .toBe('false');
    expect(container.querySelector('[data-open-settings]')).not.toBeNull();
  });

  it('offers the Improve Dormouse wrench only on a host that reaps Tools, and opens its dialog', () => {
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    expect(container.querySelector('[aria-label="Improve Dormouse"]')).toBeNull();
    platform.reapsTools = true;
    try {
      act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
      act(() => container.querySelector<HTMLButtonElement>('[aria-label="Improve Dormouse"]')?.click());
      expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby')).toBe('improve-dormouse-title');
    } finally {
      platform.reapsTools = false;
    }
  });

  it('reflects enabled states and opens the shared dialog from Settings', () => {
    applyAlertSettingsFromHost({
      ...DEFAULT_ALERT_SETTINGS,
      speakEnabled: true,
      pushEnabled: true,
    });
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));

    const speech = container.querySelector<HTMLButtonElement>('[data-alarm-setting="speech"]');
    const push = container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]');
    expect(speech?.getAttribute('aria-pressed')).toBe('true');
    expect(push?.getAttribute('aria-pressed')).toBe('true');

    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Settings');
    // Not a VS Code host, so the Theme row is offered (`hostOwnsTheme` absent).
    expect(dialog?.textContent).toContain('Theme:');
  });

  it('hides Settings and releases its keyboard lease while its Workspace is hidden', () => {
    const keyboardActive = { current: false };
    const keyboardOwner = createDialogKeyboardCoordinator(keyboardActive);
    const render = (active: boolean) => act(() => root.render(
      <WorkspaceActiveContext.Provider value={active}>
        <DialogKeyboardContext.Provider value={keyboardOwner}>
          <Baseboard items={[]} onReattach={() => {}} />
        </DialogKeyboardContext.Provider>
      </WorkspaceActiveContext.Provider>,
    ));
    render(true);
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(keyboardActive.current).toBe(true);

    render(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(keyboardActive.current).toBe(false);

    render(true);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it.each(['speech', 'push'])('opens workspace controls from %s and restores inheritance', (sink) => {
    createWorkspace({ id: 'alarms', name: 'Builds', alertDelivery: { speakEnabled: true, pushEnabled: true } });
    const keyboardActive = { current: false };
    const keyboardOwner = createDialogKeyboardCoordinator(keyboardActive);
    act(() => root.render(
      <WorkspaceIdContext.Provider value="alarms">
        <DialogKeyboardContext.Provider value={keyboardOwner}>
          <Baseboard items={[]} onReattach={() => {}} />
        </DialogKeyboardContext.Provider>
      </WorkspaceIdContext.Provider>,
    ));
    const trigger = container.querySelector<HTMLButtonElement>(`[data-alarm-setting="${sink}"]`)!;
    act(() => trigger.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('This workspace: Builds');
    expect(dialog.querySelector('[aria-label^="Voice for this workspace:"]')).not.toBeNull();
    expect(dialog.textContent).not.toContain('Theme:');
    expect(keyboardActive.current).toBe(true);
    const reset = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'Use application defaults')!;
    act(() => reset.click());
    expect(getWorkspace('alarms')?.alertDelivery).toBeUndefined();
    expect(getAlertSettings()).toEqual(DEFAULT_ALERT_SETTINGS);
    act(() => applyAlertSettingsFromHost({ ...DEFAULT_ALERT_SETTINGS, speakEnabled: true }));
    expect(container.querySelector('[data-alarm-setting="speech"]')?.getAttribute('aria-pressed')).toBe('true');
    act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(keyboardActive.current).toBe(false);
    act(() => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('This workspace: Builds');
  });

  it.each([
    ['speech', 'speakEnabled', "Speak out loud if not attended", 'Delay before speaking:'],
    ['push', 'pushEnabled', "Send push notification if not attended", 'Delay before push:'],
  ] as const)('toggles only %s and previews its stored setting without taking the keyboard', (sink, field, label, delay) => {
    vi.useFakeTimers();
    const keyboardActive = { current: false };
    act(() => root.render(
      <DialogKeyboardContext.Provider value={createDialogKeyboardCoordinator(keyboardActive)}>
        <Baseboard items={[]} onReattach={() => {}} />
      </DialogKeyboardContext.Provider>,
    ));
    const button = container.querySelector<HTMLButtonElement>(`[data-alarm-setting="${sink}"]`)!;
    const terminalInput = document.createElement('textarea');
    container.appendChild(terminalInput);
    terminalInput.focus();
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    button.dispatchEvent(mouseDown);
    // jsdom does not perform the native focus change; assert its prevention too.
    expect(mouseDown.defaultPrevented).toBe(true);
    act(() => button.click());

    expect(getAlertSettings()).toEqual({ ...DEFAULT_ALERT_SETTINGS, [field]: true });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).toBe(terminalInput);
    expect(keyboardActive.current).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const preview = document.querySelector('[role="status"]');
    expect(preview?.textContent).toContain(label);
    expect(preview?.textContent).toContain(delay);
    // It opens on the old position and flips in view.
    expect(preview?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
    act(() => vi.advanceTimersByTime(FLIP_AFTER_MS));
    expect(preview?.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    expect(preview?.querySelector('input')?.value).toBe(sink === 'speech' ? '10' : '20');
    expect(preview?.querySelector('[inert]')).not.toBeNull();
    expect(preview?.textContent).not.toContain('Theme:');

    act(() => vi.advanceTimersByTime(2000 - FLIP_AFTER_MS));
    expect(preview?.classList.contains('opacity-0')).toBe(true);
    act(() => vi.advanceTimersByTime(250));
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(getAlertSettings()[field]).toBe(true);

    act(() => button.click());
    expect(getAlertSettings()).toEqual(DEFAULT_ALERT_SETTINGS);
    expect(document.querySelector('[role="status"] [role="switch"]')?.getAttribute('aria-checked')).toBe('true');
    act(() => vi.advanceTimersByTime(FLIP_AFTER_MS));
    expect(document.querySelector('[role="status"] [role="switch"]')?.getAttribute('aria-checked')).toBe('false');
  });

  it('hides pane webviews while a preview with no live line shows', () => {
    vi.useFakeTimers();
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    expect(paneWebviewsOccluded()).toBe(false);
    act(() => container.querySelector<HTMLButtonElement>('[data-alarm-setting="speech"]')!.click());
    expect(document.querySelector('[data-alarm-upsell]')).toBeNull();
    expect(paneWebviewsOccluded()).toBe(true);
    act(() => vi.advanceTimersByTime(2000 + 250));
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(paneWebviewsOccluded()).toBe(false);
  });

  it('flips at once on a toggle while open, from its button or its own switch', () => {
    vi.useFakeTimers();
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    const button = container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]')!;
    const terminalInput = document.createElement('textarea');
    container.appendChild(terminalInput);
    terminalInput.focus();
    act(() => button.click());
    const preview = document.querySelector('[role="status"]')!;
    const shown = () => preview.querySelector('[role="switch"]')!.getAttribute('aria-checked');
    // Even before its first flip.
    act(() => vi.advanceTimersByTime(100));
    expect(shown()).toBe('false');

    act(() => button.click());
    expect(document.querySelector('[role="status"]')).toBe(preview);
    expect(getAlertSettings().pushEnabled).toBe(false);
    expect(shown()).toBe('false');

    const popupSwitch = preview.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(popupSwitch.tabIndex).toBe(-1);
    expect(popupSwitch.closest('[inert]')).toBeNull();
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    popupSwitch.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);
    act(() => vi.advanceTimersByTime(1900));
    act(() => popupSwitch.click());
    expect(getAlertSettings().pushEnabled).toBe(true);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(shown()).toBe('true');
    expect(document.activeElement).toBe(terminalInput);
    // Each toggle restarts the countdown.
    act(() => vi.advanceTimersByTime(1900));
    expect(preview.classList.contains('opacity-100')).toBe(true);
    act(() => vi.advanceTimersByTime(100));
    expect(preview.classList.contains('opacity-0')).toBe(true);
  });

  it('holds the preview while the pointer is over it or its button', () => {
    vi.useFakeTimers();
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    const button = container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]')!;
    act(() => button.click());
    const preview = document.querySelector('[role="status"]')!;
    act(() => button.dispatchEvent(new PointerEvent('pointerenter')));
    act(() => vi.advanceTimersByTime(10_000));
    expect(preview.classList.contains('opacity-100')).toBe(true);
    act(() => button.dispatchEvent(new PointerEvent('pointerleave')));
    act(() => preview.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    act(() => vi.advanceTimersByTime(10_000));
    expect(preview.classList.contains('opacity-100')).toBe(true);
    act(() => preview.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
    act(() => vi.advanceTimersByTime(2000));
    expect(preview.classList.contains('opacity-0')).toBe(true);
  });

  it('holds the preview while the window is hidden, then shows it its full time', () => {
    vi.useFakeTimers();
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]')!.click());
    act(() => vi.advanceTimersByTime(1000));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    act(() => vi.advanceTimersByTime(10_000));
    const preview = document.querySelector('[role="status"]');
    expect(preview?.classList.contains('opacity-100')).toBe(true);
    visibility.mockRestore();
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    act(() => vi.advanceTimersByTime(1999));
    expect(preview?.classList.contains('opacity-100')).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(preview?.classList.contains('opacity-0')).toBe(true);
  });

  it('keeps cached push targets in the preview and refreshes them when Settings opens', () => {
    setPushDevices({ status: 'ready', devices: [{ label: 'iPhone' }] });
    const refresh = vi.fn(() => setPushDevices({ status: 'loading', devices: [] }));
    setPushDevicesRefresher(refresh);
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]')?.click());

    expect(refresh).not.toHaveBeenCalled();
    expect(document.querySelector('[role="status"]')?.textContent).toContain('Push will be sent to iPhone');
    expect(document.querySelector('[role="status"]')?.textContent).not.toContain('Looking for phones');

    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());
    expect(refresh).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Looking for phones');
    act(() => setPushDevices({ status: 'ready', devices: [{ label: 'Pixel' }] }));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Push will be sent to Pixel');
  });

  it.each([
    ['push', 'Push is off while networking is. Turn it on in Settings → Network.', 'Connect this machine'],
    ['speech', 'Natural Voice is off while networking is', 'Uses Natural Voice'],
  ] as const)('previews %s under Nothing with its off line from the first frame', async (sink, off, on) => {
    const platform = await import('../lib/platform');
    vi.spyOn(platform, 'getPlatform').mockReturnValue({
      alertPublishSettings: vi.fn(),
      burrow: makeStubBurrowLink({ network: networkPolicyResult(nothingPolicy(), 'hosted', []) }),
      managedVoice: makeStubManagedVoicePort(true),
    } as unknown as ReturnType<typeof platform.getPlatform>);
    await act(async () => root.render(<Baseboard items={[]} onReattach={() => {}} />));

    // Synchronous: the preview's first frame, before any read it started could land.
    act(() => container.querySelector<HTMLButtonElement>(`[data-alarm-setting="${sink}"]`)!.click());
    const preview = document.querySelector('[role="status"]')?.textContent;
    expect(preview).toContain(off);
    expect(preview).not.toContain(on);
  });

  it('restarts feedback on repeat toggles and replaces it when another setting changes', () => {
    vi.useFakeTimers();
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    const speech = container.querySelector<HTMLButtonElement>('[data-alarm-setting="speech"]')!;
    const push = container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]')!;
    act(() => speech.click());
    act(() => vi.advanceTimersByTime(2100));
    act(() => speech.click());
    expect(document.querySelector('[role="status"]')?.classList.contains('opacity-100')).toBe(true);
    act(() => vi.advanceTimersByTime(150));
    expect(document.querySelector('[role="status"]')).not.toBeNull();
    act(() => push.click());
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(document.querySelector('[role="status"]')?.textContent).toContain('Push notifications enabled');
    act(() => vi.advanceTimersByTime(1850));
    expect(document.querySelector('[role="status"]')?.classList.contains('opacity-100')).toBe(true);

    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    act(() => vi.advanceTimersByTime(2250));
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('hides the Theme row when the host owns the theme', async () => {
    const platform = await import('../lib/platform');
    vi.spyOn(platform, 'getPlatform').mockReturnValue({
      alertPublishSettings: vi.fn(),
      hostOwnsTheme: true,
    } as unknown as ReturnType<typeof platform.getPlatform>);

    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    const button = container.querySelector<HTMLButtonElement>('[data-open-settings]');
    act(() => button?.dispatchEvent(new MouseEvent('click', { bubbles: true })));

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Settings');
    expect(dialog?.textContent).not.toContain('Theme:');
  });

  it('offers the Shell row once the host has detected more than one shell', () => {
    seedShellStore([
      { name: 'zsh', path: '/bin/zsh' },
      { name: 'bash', path: '/bin/bash' },
    ]);

    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Shell:');
    // The picker itself, not just the label: it renders nothing without shells.
    expect(dialog?.querySelector('[aria-label="Shell: zsh"]')).not.toBeNull();
  });

  it('closes Settings when a shell is selected', () => {
    seedShellStore([
      { name: 'zsh', path: '/bin/zsh' },
      { name: 'bash', path: '/bin/bash' },
    ]);

    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Shell: zsh"]')?.click());
    act(() => {
      const bash = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find((item) => item.textContent?.includes('bash'));
      bash?.click();
    });

    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('distinguishes shell rows that share an executable path', () => {
    const wslPath = 'C:\\Windows\\System32\\wsl.exe';
    seedShellStore([
      { name: 'Ubuntu', path: wslPath, args: ['-d', 'Ubuntu'] },
      { name: 'Debian', path: wslPath, args: ['-d', 'Debian'] },
    ]);

    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Shell: Ubuntu"]')?.click());

    const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(rows.map((row) => row.textContent)).toEqual(['Ubuntu[1]', 'Debian[2]']);
    expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false']);
  });

  it('hides the Shell row when the host owns shell selection', async () => {
    const platform = await import('../lib/platform');
    vi.spyOn(platform, 'getPlatform').mockReturnValue({
      alertPublishSettings: vi.fn(),
      hostOwnsShells: true,
    } as unknown as ReturnType<typeof platform.getPlatform>);
    seedShellStore([
      { name: 'zsh', path: '/bin/zsh' },
      { name: 'bash', path: '/bin/bash' },
    ]);

    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Settings');
    expect(dialog?.textContent).not.toContain('Shell:');
  });

  it('hides the Shell row on a host that never seeded the shell store', () => {
    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Settings');
    expect(dialog?.textContent).not.toContain('Shell:');
  });

  // No `window.confirm` stub on purpose. Mocking it to `true` is what let this
  // test pass while the shipped standalone app silently uninstalled nothing:
  // there, the `confirm` call returned without ever showing a dialog.
  // Uninstall is a plain click now, exactly as exercised here.
  it('uses the host fallback after uninstalling the active installed theme', () => {
    addInstalledTheme(INSTALLED_THEME);
    setActiveThemeId(INSTALLED_THEME.id);
    // The host declares its fallback once at boot; nothing is threaded through
    // Wall/Baseboard to reach the picker.
    setDefaultThemeId(KIMBIE_DARK);

    act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')?.click());

    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Theme: Review Installed"]');
    expect(trigger).not.toBeNull();
    act(() => trigger?.click());
    const uninstall = document.querySelector<HTMLButtonElement>(
      '[aria-label="Uninstall Review Installed"]',
    );
    expect(uninstall).not.toBeNull();
    act(() => uninstall?.click());
    // The × asks first, in its row.
    expect(getActiveThemeId()).toBe(INSTALLED_THEME.id);
    act(() => [...document.querySelectorAll('button')].find((button) => button.textContent === 'Uninstall')!.click());

    expect(getActiveThemeId()).toBe(KIMBIE_DARK);
    expect(document.querySelector('[aria-label="Theme: Kimbie Dark"]')).not.toBeNull();
  });

  it('reopens Settings from the gear while its collapse is still playing', () => {
    vi.useFakeTimers();
    // jsdom lays out nothing and has no Web Animations: give every element a
    // box and make `animate` a no-op, so the close collapses on a timer.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
    );
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: () => ({ cancel() {} }) });
    try {
      act(() => root.render(<Baseboard items={[]} onReattach={() => {}} />));
      const gear = container.querySelector<HTMLButtonElement>('[data-open-settings]')!;
      act(() => gear.click());
      const backdrop = document.querySelector<HTMLElement>('[role="dialog"]')!.parentElement!;
      act(() => {
        backdrop.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        backdrop.click();
      });
      // The collapsing overlay lets clicks through, so the gear takes this one.
      expect(backdrop.style.pointerEvents).toBe('none');
      act(() => gear.click());
      act(() => vi.runAllTimers());

      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog!.parentElement!.style.pointerEvents).not.toBe('none');
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    }
  });
});

describe('Baseboard alarm upsell', () => {
  const openExternal = vi.fn();
  const HOSTED_ENROLLED: BurrowConsoleStatus = { ...UNENROLLED_STATUS, enrolled: true, serving: true, burrowId: 'burrow-1', connection: 'connected' };

  /** A desktop build whose Burrow service answers `status`; Hosted and not enrolled by default. */
  async function renderBuild({ status = UNENROLLED_STATUS, voice = makeStubManagedVoicePort(false) as ManagedVoicePort | null } = {}) {
    const platform = await import('../lib/platform');
    vi.spyOn(platform, 'getPlatform').mockReturnValue({
      alertPublishSettings: vi.fn(),
      openExternal,
      burrow: makeStubBurrowLink({ status }),
      managedVoice: voice ?? undefined,
    } as unknown as ReturnType<typeof platform.getPlatform>);
    // Rendered, and the network policy answered.
    await act(async () => root.render(<Baseboard items={[]} onReattach={() => {}} />));
  }
  /** Toggle, then let the line's decision land. */
  const toggle = async (sink: 'speech' | 'push') => {
    act(() => container.querySelector<HTMLButtonElement>(`[data-alarm-setting="${sink}"]`)!.click());
    await act(async () => {});
  };
  const line = () => document.querySelector<HTMLElement>('[data-alarm-upsell]');
  const lineButton = () => line()?.querySelector('button') ?? null;
  const preview = () => document.querySelector('[role="status"]');

  beforeEach(() => openExternal.mockReset());

  it('adds one live line that keeps the keyboard with the terminal, and opens Settings', async () => {
    await renderBuild();
    const terminalInput = document.createElement('textarea');
    container.appendChild(terminalInput);
    terminalInput.focus();
    await toggle('speech');

    expect(line()?.dataset.alarmUpsell).toBe('voice-turn-on');
    expect(line()?.closest('[inert]')).toBeNull();
    expect(lineButton()?.textContent).toBe('Turn on Natural Voice in Settings → Notifications');
    expect(document.activeElement).toBe(terminalInput);
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    lineButton()!.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);

    act(() => lineButton()!.click());
    expect(preview()).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Settings');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('shows once a day, across both buttons, and never on turning off', async () => {
    await renderBuild();
    await toggle('speech');
    expect(line()).not.toBeNull();
    await toggle('speech');
    expect(preview()).not.toBeNull();
    expect(line()).toBeNull();
    await toggle('push');
    expect(line()).toBeNull();

    localStorage.removeItem(ALARM_UPSELL_SHOWN_AT_KEY);
    await toggle('push');
    expect(line()).toBeNull();
  });

  it('stays up longer with a line, past a plain preview’s life', async () => {
    vi.useFakeTimers();
    await renderBuild();
    await toggle('speech');
    act(() => vi.advanceTimersByTime(2500));
    expect(preview()?.classList.contains('opacity-100')).toBe(true);
    act(() => vi.advanceTimersByTime(3500));
    expect(preview()?.classList.contains('opacity-0')).toBe(true);
    act(() => vi.advanceTimersByTime(250));
    expect(preview()).toBeNull();
  });

  it('brings back a fading preview when its line arrives', async () => {
    vi.useFakeTimers();
    const platform = await import('../lib/platform');
    const link = makeStubBurrowLink({ status: UNENROLLED_STATUS });
    const command = link.command;
    // A status read slower than the plain preview's life, inside the cap.
    link.command = (cmd, params) => cmd === 'status'
      ? new Promise((resolve) => setTimeout(() => resolve(command(cmd, params)), 2100))
      : command(cmd, params);
    vi.spyOn(platform, 'getPlatform').mockReturnValue({
      alertPublishSettings: vi.fn(),
      burrow: link,
    } as unknown as ReturnType<typeof platform.getPlatform>);
    await act(async () => root.render(<Baseboard items={[]} onReattach={() => {}} />));
    await toggle('push');
    act(() => vi.advanceTimersByTime(2000));
    expect(preview()?.classList.contains('opacity-0')).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    expect(line()?.dataset.alarmUpsell).toBe('push-hosted-relay');
    expect(preview()?.classList.contains('opacity-100')).toBe(true);
  });

  it('holds while the line is hovered or focused, then shows the plain while once let go', async () => {
    vi.useFakeTimers();
    await renderBuild();
    await toggle('speech');
    const hold = line()!.parentElement!;
    act(() => hold.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })));
    act(() => vi.advanceTimersByTime(10_000));
    expect(preview()?.classList.contains('opacity-100')).toBe(true);
    act(() => hold.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })));
    act(() => vi.advanceTimersByTime(2000));
    expect(preview()?.classList.contains('opacity-0')).toBe(true);
    act(() => vi.advanceTimersByTime(250));
    expect(preview()).toBeNull();

    localStorage.removeItem(ALARM_UPSELL_SHOWN_AT_KEY);
    await toggle('speech');
    await toggle('speech');
    act(() => lineButton()!.focus());
    act(() => vi.advanceTimersByTime(10_000));
    expect(preview()?.classList.contains('opacity-100')).toBe(true);
    act(() => lineButton()!.blur());
    act(() => vi.advanceTimersByTime(2250));
    expect(preview()).toBeNull();
  });

  it('closes on Escape, heard before the terminal and left for it, or on a press off the line', async () => {
    await renderBuild();
    await toggle('speech');
    const terminalInput = document.createElement('textarea');
    container.appendChild(terminalInput);
    // A terminal stops its own keys from bubbling.
    const terminalHeard = vi.fn((event: Event) => event.stopPropagation());
    terminalInput.addEventListener('keydown', terminalHeard);
    act(() => terminalInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(preview()).toBeNull();
    expect(terminalHeard).toHaveBeenCalledOnce();

    localStorage.removeItem(ALARM_UPSELL_SHOWN_AT_KEY);
    await toggle('speech');
    await toggle('speech');
    act(() => line()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(preview()).not.toBeNull();
    act(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    expect(preview()).toBeNull();
  });

  it('neither shows nor spends an offer whose preview closed before it was decided', async () => {
    await renderBuild();
    act(() => container.querySelector<HTMLButtonElement>('[data-alarm-setting="push"]')!.click());
    // Settings opened before the status read landed.
    act(() => container.querySelector<HTMLButtonElement>('[data-open-settings]')!.click());
    await act(async () => {});
    expect(localStorage.getItem(ALARM_UPSELL_SHOWN_AT_KEY)).toBeNull();
  });

  it('links the plans with the offer’s ref where the account has none', async () => {
    await renderBuild({ status: { ...HOSTED_ENROLLED, connection: 'not-entitled' } });
    await toggle('push');
    expect(line()?.dataset.alarmUpsell).toBe('push-plans');
    // The inert device line above says why, without a link of its own.
    expect(preview()?.querySelector('[inert]')?.textContent).toContain('Your account has no Hosted plan, so no push is sent.');
    expect(preview()?.querySelector('[inert]')?.textContent).not.toContain('See Hosted plans');
    act(() => lineButton()!.click());
    expect(openExternal).toHaveBeenCalledWith('https://dormouse.sh/hosted/?ref=upsell-push#pricing');
    expect(preview()).toBeNull();
  });

  it('never names Hosted in a build without Hosted mode', async () => {
    await renderBuild({ status: SELF_HOST_UNENROLLED_STATUS, voice: null });
    await toggle('speech');
    expect(line()).toBeNull();
    localStorage.removeItem(ALARM_UPSELL_SHOWN_AT_KEY);
    await toggle('push');
    expect(line()?.dataset.alarmUpsell).toBe('push-set-up-phone');
    expect(preview()?.textContent).not.toContain('Hosted');
    act(() => lineButton()!.click());
    expect(openExternal).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('offers nothing to a member', async () => {
    await renderBuild({ status: HOSTED_ENROLLED, voice: makeStubManagedVoicePort(true) });
    await toggle('speech');
    await toggle('push');
    await toggle('push');
    expect(line()).toBeNull();
    expect(localStorage.getItem(ALARM_UPSELL_SHOWN_AT_KEY)).toBeNull();
  });
});

describe('Baseboard one-time connection', () => {
  it('shows a connected phone in the measured right cluster, after the notice', async () => {
    const platform = await import('../lib/platform');
    vi.spyOn(platform, 'getPlatform').mockReturnValue({
      alertPublishSettings: vi.fn(),
      burrow: makeStubBurrowLink({ oneTime: { status: 'connected', label: 'Pixel 9', since: 1 } }),
    } as unknown as ReturnType<typeof platform.getPlatform>);

    await act(async () => root.render(
      <Baseboard items={[]} onReattach={() => {}} notice={<span data-notice>update</span>} />,
    ));

    const end = container.querySelector('button[aria-label="End the one-time connection"]');
    expect(end).not.toBeNull();
    // Inside the cluster the Door fit subtracts, between the host's notice and
    // the Settings buttons (docs/specs/layout.md -> Baseboard).
    const notice = container.querySelector('[data-notice]')!;
    const cluster = notice.parentElement!;
    expect(cluster.contains(end)).toBe(true);
    expect(notice.compareDocumentPosition(end!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      end!.compareDocumentPosition(container.querySelector('[data-alarm-setting="speech"]')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('Baseboard browser Doors', () => {
  it('keeps the browser display icon and page label instead of deriving a terminal idle title', () => {
    act(() => root.render(
      <Baseboard
        items={[{ id: 'browser-1', kind: 'browser', title: 'localhost:5173/app', browserDisplay: 'agent-browser-fixed' }]}
        onReattach={() => {}}
      />,
    ));

    const door = container.querySelector<HTMLButtonElement>('[data-door-id="browser-1"]');
    expect(door?.textContent).toContain('localhost:5173/app');
    expect(door?.textContent).not.toContain('<idle>');
    expect(door?.querySelector('[data-browser-display-mode="agent-browser-fixed"] svg')).not.toBeNull();
    expect(door?.querySelectorAll('[data-browser-display-mode="agent-browser-fixed"] svg')).toHaveLength(2);
    expect(door?.getAttribute('aria-label')).toBe(
      'localhost:5173/app, agent-browser fixed size',
    );
  });
});


describe('Baseboard overflow alerts', () => {
  afterEach(() => act(() => clearTerminalActivity()));

  const items = ['a', 'b', 'c', 'd'].map(id => ({ id, title: id, kind: 'terminal' as const }));
  const arrow = (direction: 'left' | 'right') => container.querySelector<HTMLButtonElement>(`[data-overflow-arrow="${direction}"]`);

  it('marks an overflow arrow for the ringing and TODO Doors it hides', () => {
    act(() => {
      setTerminalActivity('b', { status: 'ALERT_RINGING', episode: createAlertEpisode() });
      setTerminalActivity('c', { todo: true });
      setTerminalActivity('d', { status: 'ALERT_RINGING', episode: createAlertEpisode(), todo: true });
    });
    // The zero-width test viewport fits exactly one Door.
    renderBaseboard(items, 'a');
    const right = arrow('right');
    expect(right?.getAttribute('aria-label')).toBe('3 more, 2 ringing, 2 TODO');
    expect(right?.querySelector('[data-alert-ring-inset="door"]')).not.toBeNull();
    expect(right?.textContent).toContain('TODO');
    // Static: the arrow never replays the arrival burst.
    expect(right?.querySelector('[data-alert-ring-inset]')?.className).not.toContain('animate');
    expect(arrow('left')).toBeNull();

    // The same on the other side, for exactly the Doors hidden there.
    renderBaseboard(items, 'd');
    expect(arrow('left')?.getAttribute('aria-label')).toBe('3 more, 1 ringing, 1 TODO');
    expect(arrow('right')).toBeNull();
  });

  it('leaves an arrow plain while the Doors it hides owe nothing', () => {
    act(() => setTerminalActivity('a', { status: 'ALERT_RINGING', episode: createAlertEpisode(), todo: true }));
    renderBaseboard(items, 'a');
    const right = arrow('right');
    expect(right?.getAttribute('aria-label')).toBe('3 more');
    expect(right?.querySelector('[data-alert-ring-inset]')).toBeNull();
    expect(right?.textContent).not.toContain('TODO');
  });

  it('reserves the TODO arrow\'s width whatever an arrow hides', () => {
    // Budget 244 - 72 = 172: two 60px Doors fit beside a 20px plain arrow, not
    // beside the 60px TODO one.
    stubBaseboardWidths((element) => {
      if (element.getAttribute('role') === 'group') return 60;
      if (element.tagName === 'BUTTON') return element.textContent?.includes('TODO') ? 60 : 20;
      return 16;
    });
    const three = items.slice(0, 3);
    renderBaseboard(three);
    expect(container.querySelectorAll('[data-door-id]')).toHaveLength(1);
    expect(arrow('right')?.getAttribute('aria-label')).toBe('2 more');
    // A hidden TODO widens the arrow into the room already reserved for it.
    act(() => setTerminalActivity('c', { todo: true }));
    expect(container.querySelectorAll('[data-door-id]')).toHaveLength(1);
    expect(arrow('right')?.getAttribute('aria-label')).toBe('2 more, 1 TODO');
  });
});

describe('Baseboard preview slot', () => {
  it('marks a preview slot\'s Door with italics alone and names it Preview', () => {
    const door = (id: string) => container.querySelector<HTMLElement>(`[data-door-id="${id}"]`)!;
    renderBaseboard([{ id: 'slot', kind: 'tool', title: 'viewer', preview: true }]);
    // A Tool Door's label is header-derived: `<idle>` with no Session state.
    expect(door('slot').title).toBe('<idle> — Preview');
    expect(door('slot').getAttribute('aria-label')).toBe('<idle>, Preview');
    expect(door('slot').querySelector('.italic')?.textContent).toBe('<idle>');
    // The italic label is the whole mark.
    expect(door('slot').textContent).toBe('<idle>');
    renderBaseboard([{ id: 'kept', kind: 'tool', title: 'viewer' }]);
    expect(door('kept').title).toBe('<idle>');
    expect(door('kept').querySelector('.italic')).toBeNull();
  });
});

describe('Baseboard Tool unsaved changes', () => {
  afterEach(() => act(() => resetToolDirty()));

  it('refits Door overflow when a live dirty report changes a measured width', () => {
    stubBaseboardWidths((element) => {
      if (element.getAttribute('role') !== 'group') return 16;
      return element.querySelector('[aria-label="Unsaved changes"]') ? 94 : 80;
    });
    const id = 'dirty-door-fit';
    renderBaseboard([
      { id, kind: 'tool', title: 'Editor' },
      { id: 'other-door', kind: 'terminal', title: 'Shell' },
    ]);
    expect(container.querySelectorAll('[data-door-id]')).toHaveLength(2);
    act(() => recordToolDirty(id, true));
    expect(container.querySelectorAll('[data-door-id]')).toHaveLength(1);
    act(() => recordToolDirty(id, false));
    expect(container.querySelectorAll('[data-door-id]')).toHaveLength(2);
  });

  it('updates a terminal-faced Tool Door and suppresses reports for other kinds', () => {
    const id = 'dirty-door';
    const renderKind = (kind: 'tool' | 'terminal' | 'browser') => act(() => root.render(
      <Baseboard items={[{ id, kind, title: 'Editor' }]} onReattach={() => {}} />,
    ));
    const visibleDot = () => container.querySelector(`[data-door-id="${id}"] [aria-label="Unsaved changes"]`);
    renderKind('tool');
    expect(visibleDot()).toBeNull();
    act(() => recordToolDirty(id, true));
    expect(visibleDot()).not.toBeNull();
    // The hidden measurement pass and the visible Door must grow together.
    expect(container.querySelectorAll('[role="img"][aria-label="Unsaved changes"]')).toHaveLength(2);
    expect(container.querySelector(`[data-door-id="${id}"]`)?.getAttribute('aria-label')).toContain('Unsaved changes');
    renderKind('terminal');
    expect(visibleDot()).toBeNull();
    renderKind('browser');
    expect(visibleDot()).toBeNull();
    renderKind('tool');
    expect(visibleDot()).not.toBeNull();
    act(() => recordToolDirty(id, false));
    expect(visibleDot()).toBeNull();
    act(() => recordToolDirty(id, null));
    expect(visibleDot()).toBeNull();
  });
});
