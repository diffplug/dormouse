import { describe, expect, it, vi } from 'vitest';
import { runTabCommand, tabChord, withTabMoves, type BrowserTab, type TabCommand } from './browser-tabs';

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

describe('withTabMoves', () => {
  function tabsOf(count: number, active: number) {
    let tabs: BrowserTab[] = Array.from({ length: count }, (_, i) => ({ tabId: `t${i + 1}`, title: null, url: `https://${i + 1}.example/`, active: i === active }));
    const select = vi.fn((tabId: string) => { tabs = tabs.map((tab) => ({ ...tab, active: tab.tabId === tabId })); });
    const close = vi.fn();
    const open = vi.fn();
    const moves = withTabMoves({ subscribe: () => () => {}, snapshot: () => tabs, open, select, close });
    return { moves, select, close, open };
  }

  it('steps to the next and previous tab, wrapping at either end', () => {
    const { moves, select } = tabsOf(3, 2);
    moves.next();
    moves.next();
    moves.prev();
    moves.prev();
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t1', 't2', 't1', 't3']);
  });

  it('selects the nth tab and the last, and nothing past the last or already active', () => {
    const { moves, select } = tabsOf(3, 0);
    moves.nth(2);
    moves.nth(4);
    moves.nth(2);
    moves.last();
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t2', 't3']);
  });

  it('never closes the last tab', () => {
    const one = tabsOf(1, 0);
    runTabCommand(one.moves, 'close');
    one.moves.close('t1');
    one.moves.next();
    expect(one.close).not.toHaveBeenCalled();
    expect(one.select).not.toHaveBeenCalled();
    const two = tabsOf(2, 1);
    runTabCommand(two.moves, 'close');
    expect(two.close).toHaveBeenCalledExactlyOnceWith('t2');
  });

  it('runs a chord\'s command', () => {
    const { moves, select, open } = tabsOf(3, 0);
    for (const command of ['open', 'next', 'last', 1] as TabCommand[]) runTabCommand(moves, command);
    expect(open).toHaveBeenCalledOnce();
    expect(select.mock.calls.map(([id]) => id)).toEqual(['t2', 't3', 't1']);
  });
});
