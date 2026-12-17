// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWorkspace, getWorkspacesSnapshot, pinSidebar, resetWorkspaces } from '../../../lib/workspace-store';
import { sidebarChordModifier } from './chords';
import { handleSidebarChord } from './handle-sidebar-chord';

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
