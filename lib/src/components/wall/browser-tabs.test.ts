import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { closeTabFromMenu, dispatchTabChord, runTabCommand, tabChord, type TabCommand } from './browser-tabs';
import { getActiveWorkspaceId } from '../../lib/workspace-store';
import { registerWallHandle, stubWallHandle } from './wall-handles';
import { registerStubScreen } from './wall-test-utils';

type Chord = Partial<{ key: string; code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>;
const press = (chord: Chord) => ({ key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...chord });
const letter = (l: string) => ({ key: l, code: `Key${l.toUpperCase()}` });
const digit = (d: number) => ({ key: String(d), code: `Digit${d}` });

describe('tabChord', () => {
  const both: [string, Chord, Chord, TabCommand][] = [
    ['new tab', { metaKey: true, ...letter('t') }, { ctrlKey: true, ...letter('t') }, 'open'],
    ['close tab', { metaKey: true, ...letter('w') }, { ctrlKey: true, ...letter('w') }, 'close'],
    ['next tab', { ctrlKey: true, key: 'Tab', code: 'Tab' }, { ctrlKey: true, key: 'Tab', code: 'Tab' }, 'next'],
    ['previous tab', { ctrlKey: true, shiftKey: true, key: 'Tab', code: 'Tab' }, { ctrlKey: true, shiftKey: true, key: 'Tab', code: 'Tab' }, 'prev'],
    ['first tab', { metaKey: true, ...digit(1) }, { ctrlKey: true, ...digit(1) }, 1],
    ['eighth tab', { metaKey: true, ...digit(8) }, { ctrlKey: true, ...digit(8) }, 8],
    ['last tab', { metaKey: true, ...digit(9) }, { ctrlKey: true, ...digit(9) }, 'last'],
  ];
  it.each(both)('binds %s on macOS and on Windows and Linux', (_name, mac, other, command) => {
    expect(tabChord(press(mac), true)).toBe(command);
    expect(tabChord(press(other), false)).toBe(command);
    // Each platform's chord is the other's page key.
    if (mac.metaKey) expect(tabChord(press(mac), false)).toBeNull();
    if (other.ctrlKey && other.key !== 'Tab') expect(tabChord(press(other), true)).toBeNull();
  });

  it('binds ⌘⇧] / ⌘⇧[ on macOS alone', () => {
    expect(tabChord(press({ metaKey: true, shiftKey: true, key: '}', code: 'BracketRight' }), true)).toBe('next');
    expect(tabChord(press({ metaKey: true, shiftKey: true, key: '{', code: 'BracketLeft' }), true)).toBe('prev');
    expect(tabChord(press({ ctrlKey: true, shiftKey: true, key: '}', code: 'BracketRight' }), false)).toBeNull();
  });

  it('binds Ctrl+PgDn / Ctrl+PgUp and Ctrl+F4 on Windows and Linux alone', () => {
    expect(tabChord(press({ ctrlKey: true, key: 'PageDown', code: 'PageDown' }), false)).toBe('next');
    expect(tabChord(press({ ctrlKey: true, key: 'PageUp', code: 'PageUp' }), false)).toBe('prev');
    expect(tabChord(press({ ctrlKey: true, key: 'F4', code: 'F4' }), false)).toBe('close');
    expect(tabChord(press({ metaKey: true, key: 'PageDown', code: 'PageDown' }), true)).toBeNull();
    expect(tabChord(press({ ctrlKey: true, key: 'PageDown', code: 'PageDown' }), true)).toBeNull();
  });

  it('reads a letter by the key it types, and by position on a non-Latin layout', () => {
    // Dvorak's T sits where QWERTY's K does.
    expect(tabChord(press({ metaKey: true, key: 't', code: 'KeyK' }), true)).toBe('open');
    expect(tabChord(press({ metaKey: true, key: 'k', code: 'KeyT' }), true)).toBeNull();
    // Russian ЙЦУКЕН: Е is on the T key.
    expect(tabChord(press({ ctrlKey: true, key: 'е', code: 'KeyT' }), false)).toBe('open');
    expect(tabChord(press({ metaKey: true, key: '&', code: 'Digit1' }), true)).toBe(1);
  });

  it('leaves Reopen, AltGr, other modifiers, and plain keys to their owners', () => {
    for (const [chord, mac] of [
      [{ metaKey: true, shiftKey: true, ...letter('t') }, true],
      [{ ctrlKey: true, shiftKey: true, ...letter('t') }, false],
      [{ ctrlKey: true, altKey: true, ...letter('t') }, false],
      [{ metaKey: true, altKey: true, ...letter('w') }, true],
      [{ ctrlKey: true, ...letter('t') }, true],
      [{ metaKey: true, ctrlKey: true, ...letter('t') }, true],
      [{ ...letter('t') }, true],
      [{ key: 'Tab', code: 'Tab' }, false],
      [{ metaKey: true, ...letter('a') }, true],
    ] as [Chord, boolean][]) {
      expect(tabChord(press(chord), mac), JSON.stringify(chord)).toBeNull();
    }
  });
});

describe('runTabCommand', () => {
  let dispose = () => {};
  afterEach(() => dispose());
  /** Registers, replacing any registered before, so a case can try a second renderer. */
  function tabsOf(count: number, active: number, { open = true, chords = true } = {}) {
    dispose();
    let tabs: AgentBrowserTab[] = Array.from({ length: count }, (_, i) => ({ tabId: `t${i + 1}`, title: null, url: `https://${i + 1}.example/`, active: i === active }));
    const select = vi.fn((tabId: string) => { tabs = tabs.map((tab) => ({ ...tab, active: tab.tabId === tabId })); });
    const close = vi.fn();
    const opened = vi.fn();
    const registration = registerStubScreen('pane-tabs', { tabs: { snapshot: () => tabs, select, close, ...(open ? { open: opened } : {}), chords } });
    const urlEditor = vi.fn();
    getAgentBrowserScreenController('pane-tabs')!.urlEditor = urlEditor;
    dispose = registration.dispose;
    return { select, close, open: opened, urlEditor, run: (command: TabCommand) => runTabCommand('pane-tabs', command) };
  }

  it('steps to the next and previous tab, wrapping at either end', () => {
    const { run, select } = tabsOf(3, 2);
    for (const command of ['next', 'next', 'prev', 'prev'] as const) run(command);
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t1', 't2', 't1', 't3']);
  });

  it('selects the nth tab and the last, and nothing past the last or already active', () => {
    const { run, select } = tabsOf(3, 0);
    for (const command of [2, 4, 2, 'last'] as const) run(command);
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t2', 't3']);
  });

  it('closes the active tab, never the last one', () => {
    const one = tabsOf(1, 0);
    one.run('close');
    one.run('next');
    expect(one.close).not.toHaveBeenCalled();
    expect(one.select).not.toHaveBeenCalled();
    const two = tabsOf(2, 1);
    two.run('close');
    expect(two.close).toHaveBeenCalledExactlyOnceWith('t2');
  });

  it('opens a tab into the header\'s URL editor, and runs nothing where the renderer offers none', () => {
    const tabbed = tabsOf(1, 0);
    expect(tabbed.run('open')).toBe(true);
    expect(tabbed.open).toHaveBeenCalledOnce();
    expect(tabbed.urlEditor).toHaveBeenCalledOnce();
    const tool = tabsOf(1, 0, { open: false });
    expect(tool.run('open')).toBe(false);
    expect(tool.urlEditor).not.toHaveBeenCalled();
    expect(runTabCommand('pane-none', 'next')).toBe(false);
  });

  it('runs a chord only where the pane takes them', () => {
    const tabbed = tabsOf(3, 0);
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...digit(9) }), true)).toBe(true);
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...letter('a') }), true)).toBe(false);
    expect(tabbed.select).toHaveBeenCalledExactlyOnceWith('t3');
    const tool = tabsOf(3, 0, { chords: false });
    expect(dispatchTabChord('pane-tabs', press({ metaKey: true, ...digit(9) }), true)).toBe(false);
    expect(tool.select).not.toHaveBeenCalled();
  });
});

describe('closeTabFromMenu', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });
  /** The active Workspace, with `keyboard` the pane holding the keyboard, and
   *  `pane-tabs` a browser of `count` tabs. */
  function window(keyboard: string | null, count: number, { chords = true, tabbed = true } = {}) {
    const tabs: AgentBrowserTab[] = Array.from({ length: count }, (_, i) => ({ tabId: `t${i + 1}`, title: null, url: `https://${i + 1}.example/`, active: i === count - 1 }));
    const close = vi.fn();
    const screen = registerStubScreen('pane-tabs', tabbed ? { tabs: { snapshot: () => tabs, select: vi.fn(), close, chords } } : {});
    cleanups.push(screen.dispose, registerWallHandle(stubWallHandle(getActiveWorkspaceId(), { keyboardPane: () => keyboard })));
    return close;
  }

  it('closes the active tab of the tabbed browser pane holding the keyboard, keeping its last tab and the window', () => {
    const close = window('pane-tabs', 2);
    expect(closeTabFromMenu()).toBe(true);
    expect(close).toHaveBeenCalledExactlyOnceWith('t2');
    for (const cleanup of cleanups.splice(0)) cleanup();
    const last = window('pane-tabs', 1);
    expect(closeTabFromMenu()).toBe(true);
    expect(last).not.toHaveBeenCalled();
  });

  it('leaves the window to close where no tabbed pane takes the chord', () => {
    const cases: [string | null, { chords?: boolean; tabbed?: boolean }][] = [
      [null, {}],
      ['pane-terminal', {}],
      // A Tool's page, and the single-page iframe renderer.
      ['pane-tabs', { chords: false }],
      ['pane-tabs', { tabbed: false }],
    ];
    for (const [keyboard, options] of cases) {
      const close = window(keyboard, 2, options);
      expect(closeTabFromMenu(), JSON.stringify([keyboard, options])).toBe(false);
      expect(close).not.toHaveBeenCalled();
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });
});
