// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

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
  // Enough for xterm.js to open and measure glyphs: its own key handling is under test.
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: () => ({ width: 8 }) } as never);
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
