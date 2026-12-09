// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspace, getWorkspacesSnapshot, pinSidebar, renameWorkspace, resetWorkspaces, unpinSidebar } from '../../../lib/workspace-store';
import { connectIframeSidebarChord, declareSidebarMenuChord, handleSidebarChord, sidebarChordModifier, toggleSidebarFromFrame } from './handle-sidebar-chord';
import { registerWallHandle, resetWallHandles, stubWallHandle } from '../wall-handles';

const press = (mods: string) => new KeyboardEvent('keydown', {
  key: 'b', code: 'KeyB', cancelable: true,
  ctrlKey: mods.includes('⌃'), metaKey: mods.includes('⌘'), altKey: mods.includes('⌥'), shiftKey: mods.includes('⇧'),
});

let first: string;

beforeEach(() => {
  resetWorkspaces();
  first = getWorkspacesSnapshot().workspaces[0].id;
  createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
});

afterEach(() => {
  resetWorkspaces();
  resetWallHandles();
  document.body.textContent = '';
  vi.restoreAllMocks();
});

describe('handleSidebarChord', () => {
  it('collapses and expands a pinned sidebar on Ctrl+B off macOS, the keyboard going with it', () => {
    pinSidebar(first);
    const collapse = press('⌃');
    expect(handleSidebarChord(collapse, false)).toBe(true);
    expect(collapse.defaultPrevented).toBe(true);
    expect(getWorkspacesSnapshot()).toMatchObject({ sidebar: { id: first, collapsed: true }, activeId: 'workspace:2' });
    expect(handleSidebarChord(press('⌃'), false)).toBe(true);
    expect(getWorkspacesSnapshot()).toMatchObject({ sidebar: { id: first, collapsed: false }, activeId: first });
  });

  it('leaves Ctrl+B to the terminal while no sidebar is pinned', () => {
    const e = press('⌃');
    expect(handleSidebarChord(e, false)).toBe(false);
    expect(e.defaultPrevented).toBe(false);
  });

  it.each([['⌃', true], ['⌘', false], ['⌃⇧', false], ['⌃⌥', false], ['⌃⌘', false]])(
    'leaves %s+B alone (macOS %s)', (mods, mac) => {
      pinSidebar(first);
      expect(handleSidebarChord(press(mods), mac)).toBe(false);
      expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(false);
    },
  );
});


describe('sidebarChordModifier', () => {
  it('names the chord the app toggles on: Ctrl off macOS, ⌘ only behind the menu item, none with no sidebar', () => {
    expect(sidebarChordModifier(false, true)).toBeNull();
    pinSidebar(first);
    expect(sidebarChordModifier(false, false)).toBe('ctrl');
    expect(sidebarChordModifier(true, false)).toBeNull();
    expect(sidebarChordModifier(true, true)).toBe('meta');
  });
});

// As standalone does, so a pinned sidebar's chord is claimed on every platform.
declareSidebarMenuChord();

describe('connectIframeSidebarChord', () => {
  const ORIGIN = 'http://localhost:4000';

  it('answers only its own frame, sends each change of the chord, and stops after disposal', () => {
    const frame = document.createElement('iframe'); document.body.append(frame);
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const dispose = connectIframeSidebarChord(frame, ORIGIN);
    const sent = (modifier: string | null) => [{ __dormouse: 'sidebar-chord', modifier }, ORIGIN];
    expect(post.mock.calls).toEqual([sent(null)]);
    const request = (origin: string, source = frame.contentWindow) => window.dispatchEvent(new MessageEvent('message', {
      origin, source, data: { __dormouse: 'sidebar-chord-request' },
    }));
    request('https://elsewhere.test'); request(ORIGIN, window);
    expect(post).toHaveBeenCalledTimes(1);
    pinSidebar(first);
    const claimed = sidebarChordModifier();
    expect(claimed).not.toBeNull();
    expect(post).toHaveBeenLastCalledWith(...sent(claimed));
    // A change that leaves the chord as it was sends nothing.
    renameWorkspace('workspace:2', 'notes');
    expect(post).toHaveBeenCalledTimes(2);
    request(ORIGIN);
    expect(post).toHaveBeenCalledTimes(3);
    unpinSidebar();
    expect(post).toHaveBeenLastCalledWith(...sent(null));
    dispose(); pinSidebar(first); request(ORIGIN);
    expect(post).toHaveBeenCalledTimes(4);
  });
});

describe('toggleSidebarFromFrame', () => {
  it('toggles a pinned sidebar while the app takes the chord, and never shows the pin notice', () => {
    const showNotice = vi.fn();
    registerWallHandle(stubWallHandle(getWorkspacesSnapshot().activeId, { showNotice }));
    toggleSidebarFromFrame();
    expect(showNotice).not.toHaveBeenCalled();
    pinSidebar(first);
    toggleSidebarFromFrame();
    expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(true);
  });
});
