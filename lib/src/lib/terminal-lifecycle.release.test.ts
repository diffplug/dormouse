// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The two teardown verbs differ in exactly one thing — whether the process
 * dies — and that difference is what makes a Workspace transfer possible
 * (`docs/specs/transport.md` → "Transferring a Workspace").
 */

vi.mock('@xterm/xterm', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-fit', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-unicode-graphemes', () => import('./xterm-test-mock'));

vi.mock('./platform', async () => {
  const actual = await vi.importActual<typeof import('./platform')>('./platform');
  const fakePlatform = new actual.FakePtyAdapter();
  return { ...actual, getPlatform: () => fakePlatform, __fakePlatform: fakePlatform };
});

import * as platformModule from './platform';
import { getSizeHolds, holdSize } from './size-hold-store';
import type { FakePtyAdapter } from './platform';
import { FitAddon } from '@xterm/addon-fit';
import {
  disposeSession,
  getOrCreateTerminal,
  getTerminalInstance,
  mountElement,
  releaseSession,
  setTerminalFontSize,
} from './terminal-registry';
import { parkElement } from './terminal-lifecycle';
import { _resetTerminalFontSettingForTesting, updateTerminalFontSetting } from './terminal-font-settings';

const platform = (platformModule as unknown as { __fakePlatform: FakePtyAdapter }).__fakePlatform;

let killed: string[];

beforeEach(() => {
  killed = [];
  vi.spyOn(platform, 'killPty').mockImplementation((id: string) => void killed.push(id));
});

describe('releaseSession', () => {
  // The kill is also what removes the host's alert entry, which is the
  // Session's, not this Window's: a departure or a refused arrival that removed
  // it would wipe a ring or TODO the other Window is showing
  // (docs/specs/alert.md → Live Workspace transfer).
  it('never kills the PTY, unlike disposeSession', () => {
    getOrCreateTerminal('pane-1');
    releaseSession('pane-1');
    expect(killed).toEqual([]);

    getOrCreateTerminal('pane-2');
    disposeSession('pane-2');
    expect(killed).toEqual(['pane-2']);
  });

  it("drops this webview's half of the Session", () => {
    getOrCreateTerminal('pane-1');
    expect(getTerminalInstance('pane-1')).not.toBeNull();
    releaseSession('pane-1');
    // The registry entry and the xterm instance are gone: the target Window
    // builds its own over the same, still-running PTY.
    expect(getTerminalInstance('pane-1')).toBeNull();
  });

  it('is a no-op for an id the registry does not hold', () => {
    expect(() => releaseSession('never-existed')).not.toThrow();
    expect(killed).toEqual([]);
  });
});

describe('a size hold', () => {
  // A remote session holding a pane that goes away must not leave a strip for a
  // later Session reusing the id (docs/specs/remote-api.md → "Size authority").
  it('goes with the Session, however it leaves this webview', () => {
    const hold = { holder: 'session-a', label: 'iPhone', lease: '1', serviceId: 'service-1', cols: 51, rows: 14 };
    getOrCreateTerminal('pane-1');
    holdSize('pane-1', hold);
    disposeSession('pane-1');
    expect(getSizeHolds('pane-1')).toEqual([]);

    getOrCreateTerminal('pane-2');
    holdSize('pane-2', hold);
    releaseSession('pane-2');
    expect(getSizeHolds('pane-2')).toEqual([]);
  });
});

describe('setTerminalFontSize', () => {
  // The fit addon reads a detached terminal's box as zero and resizes it to
  // 2×1, rewrapping its buffer; the pane fits it when it mounts.
  it('sets the size on every terminal but refits only a mounted one', () => {
    const fit = vi.spyOn(FitAddon.prototype, 'fit');
    getOrCreateTerminal('font-mounted');
    getOrCreateTerminal('font-detached');
    const container = document.body.appendChild(document.createElement('div'));
    mountElement('font-mounted', container);
    try {
      setTerminalFontSize(23);
      expect(getTerminalInstance('font-mounted')?.options.fontSize).toBe(23);
      expect(getTerminalInstance('font-detached')?.options.fontSize).toBe(23);
      expect(fit).toHaveBeenCalledTimes(1);
    } finally {
      setTerminalFontSize(null);
      disposeSession('font-mounted');
      disposeSession('font-detached');
      container.remove();
    }
  });

  // A held pane's grid is its remote holder's, and a parked aux terminal's hidden
  // box measures as no size at all (docs/specs/remote-api.md → "Size authority").
  it('never refits a held pane or a parked aux terminal', () => {
    const fit = vi.spyOn(FitAddon.prototype, 'fit');
    fit.mockClear();
    getOrCreateTerminal('font-held');
    getOrCreateTerminal('font-parked');
    const container = document.body.appendChild(document.createElement('div'));
    mountElement('font-held', container);
    holdSize('font-held', { holder: 'session-a', label: 'iPhone', lease: '1', serviceId: 'service-1', cols: 51, rows: 14 });
    parkElement('font-parked');
    try {
      setTerminalFontSize(19);
      expect(getTerminalInstance('font-held')?.options.fontSize).toBe(19);
      expect(getTerminalInstance('font-parked')?.options.fontSize).toBe(19);
      expect(fit).not.toHaveBeenCalled();
    } finally {
      setTerminalFontSize(null);
      disposeSession('font-held');
      disposeSession('font-parked');
      container.remove();
    }
  });
});

describe('the Settings dialog font', () => {
  it('reaches live terminals, under the mobile size and over the theme', () => {
    getOrCreateTerminal('font-setting');
    try {
      updateTerminalFontSetting({ family: 'Fira Code', size: 17 });
      const options = getTerminalInstance('font-setting')!.options;
      expect(options.fontSize).toBe(17);
      // The theme's family stays behind it as the fallback.
      expect(options.fontFamily).toMatch(/^"Fira Code", .*monospace$/);

      setTerminalFontSize(21);
      expect(options.fontSize).toBe(21);
      setTerminalFontSize(null);
      expect(options.fontSize).toBe(17);

      updateTerminalFontSetting({ family: null, size: null });
      expect(options.fontFamily).not.toContain('Fira Code');
      expect(options.fontSize).toBe(12);
    } finally {
      _resetTerminalFontSettingForTesting();
      disposeSession('font-setting');
    }
  });
});
