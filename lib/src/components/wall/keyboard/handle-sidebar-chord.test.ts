// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspace, getWorkspacesSnapshot, pinSidebar, resetWorkspaces } from '../../../lib/workspace-store';
import { getWorkspaceUiSnapshot, openWorkspaceMenu, resetWorkspaceUi } from '../../../lib/workspace-ui-store';
import { registerWallHandle, resetWallHandles, stubWallHandle } from '../wall-handles';
import { NO_SIDEBAR_NOTICE, toggleSidebar } from '../workspace-lifecycle';
import { handleSidebarChord } from './handle-sidebar-chord';

const press = (mods: string, key = 'b', code = 'KeyB') => new KeyboardEvent('keydown', {
  key, code, cancelable: true,
  ctrlKey: mods.includes('⌃'), metaKey: mods.includes('⌘'), altKey: mods.includes('⌥'), shiftKey: mods.includes('⇧'),
});

let first: string;

beforeEach(() => {
  resetWorkspaces();
  resetWallHandles();
  first = getWorkspacesSnapshot().workspaces[0].id;
  createWorkspace({ id: 'workspace:2', name: 'docs', activate: false });
});

afterEach(() => {
  resetWorkspaceUi();
  resetWallHandles();
  resetWorkspaces();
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

  // A non-Latin layout types another letter on the B key.
  it('matches the letter typed, else the key position', () => {
    pinSidebar(first);
    expect(handleSidebarChord(press('⌃', 'и', 'KeyB'), false)).toBe(true);
    expect(handleSidebarChord(press('⌃', 'x', 'KeyB'), false)).toBe(false);
  });

  it.each([['⌃', true], ['⌘', true], ['⌘', false], ['⌃⇧', false], ['⌃⌥', false], ['⌃⌘', false], ['', false]])(
    'leaves %s+B alone (macOS %s)', (mods, mac) => {
      pinSidebar(first);
      expect(handleSidebarChord(press(mods), mac)).toBe(false);
      expect(getWorkspacesSnapshot().sidebar?.collapsed).toBe(false);
    },
  );
});

describe('toggleSidebar', () => {
  it('says how to pin a sidebar when none is pinned', () => {
    const showNotice = vi.fn();
    registerWallHandle(stubWallHandle(first, { showNotice }));
    toggleSidebar();
    expect(showNotice).toHaveBeenCalledWith(NO_SIDEBAR_NOTICE);
  });

  it('dismisses an open tab menu, whose tab it moves', () => {
    pinSidebar(first);
    openWorkspaceMenu({ id: 'workspace:2', keyboard: false });
    toggleSidebar();
    expect(getWorkspaceUiSnapshot().menu).toBeNull();
  });
});
