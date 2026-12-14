// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** xterm.js's own key handling is what's under test, so only its addons are mocked. */
vi.mock('@xterm/addon-fit', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-unicode-graphemes', () => ({ UnicodeGraphemesAddon: class { activate(): void {} dispose(): void {} } }));
vi.mock('@xterm/xterm', async () => {
  const xterm = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm');
  return { Terminal: class extends xterm.Terminal { override loadAddon(): void {} } };
});
const writePty = vi.hoisted(() => vi.fn());
vi.mock('./platform', async () => {
  const actual = await vi.importActual<typeof import('./platform')>('./platform');
  const platform = Object.assign(new actual.FakePtyAdapter(), { writePty });
  return { ...actual, IS_MAC: true, getPlatform: () => platform };
});

import { declareSidebarMenuChord } from '../components/wall/keyboard/chords';
import { disposeAllSessions, getOrCreateTerminal } from './terminal-registry';
import { createWorkspace, pinSidebar, resetWorkspaces } from './workspace-store';

beforeAll(() => {
  // Enough of a canvas for xterm.js to measure glyphs and open.
  HTMLCanvasElement.prototype.getContext = (() => ({ measureText: () => ({ width: 8 }) })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  declareSidebarMenuChord();
});

afterEach(() => {
  disposeAllSessions();
  resetWorkspaces();
});

/** A terminal whose program pushed the kitty keyboard protocol, as Claude Code does. */
async function kittyTerminal() {
  const { terminal } = getOrCreateTerminal('pane-kitty');
  await new Promise<void>((resolve) => terminal.write('\x1b[>1u', resolve));
  writePty.mockClear();
  return (key: string, mods: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true, ...mods });
    terminal.textarea!.dispatchEvent(event);
    return { cancelled: event.defaultPrevented, sent: writePty.mock.calls.splice(0).map(([, data]) => data) };
  };
}

describe('a macOS menu chord under the kitty keyboard protocol', () => {
  it('leaves ⌘B to the menu only while a sidebar is pinned', async () => {
    const press = await kittyTerminal();
    expect(press('b', { metaKey: true })).toEqual({ cancelled: true, sent: ['\x1b[98;9u'] });
    createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
    pinSidebar('workspace:2');
    expect(press('b', { metaKey: true })).toEqual({ cancelled: false, sent: [] });
    expect(press('b', { ctrlKey: true })).toEqual({ cancelled: true, sent: ['\x1b[98;5u'] });
  });

  it('leaves the app menu its own chords', async () => {
    const press = await kittyTerminal();
    expect(press('q', { metaKey: true })).toEqual({ cancelled: false, sent: [] });
    expect(press('T', { metaKey: true, shiftKey: true })).toEqual({ cancelled: false, sent: [] });
  });
});
