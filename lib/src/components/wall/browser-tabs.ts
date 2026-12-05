/** The tab contract every tabbed browser renderer serves, the keys that drive
 *  it, and the relative moves built on its primitives; see
 *  docs/specs/dor-browser.md → "Tabs". */
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';

export type BrowserTab = AgentBrowserTab;

/** One Surface's tabs, as its screen controller exposes them. Command-mode
 *  keys, chords, the strip and the header drive tabs only through this. */
export interface BrowserTabs {
  subscribe(listener: () => void): () => void;
  /** In strip order. */
  snapshot(): readonly BrowserTab[];
  /** Open a blank tab, make it active, and hand the keyboard to the header's
   *  URL editor. */
  open(): void;
  select(tabId: string): void;
  /** A no-op on the last tab. */
  close(tabId: string): void;
  /** The next or previous tab, wrapping. */
  next(): void;
  prev(): void;
  /** The `n`th tab, counted from 1; nothing past the last. */
  nth(n: number): void;
  last(): void;
}

type TabPrimitives = Pick<BrowserTabs, 'subscribe' | 'snapshot' | 'open' | 'select' | 'close'>;

/** `core` with the moves every renderer shares: relative selection, and a
 *  close that never takes the last tab. */
export function withTabMoves(core: TabPrimitives): BrowserTabs {
  const activeIndex = (tabs: readonly BrowserTab[]) => Math.max(0, tabs.findIndex((tab) => tab.active));
  const selectAt = (index: number) => {
    const tab = core.snapshot()[index];
    if (tab && !tab.active) core.select(tab.tabId);
  };
  const step = (delta: number) => {
    const tabs = core.snapshot();
    if (tabs.length > 1) selectAt((activeIndex(tabs) + delta + tabs.length) % tabs.length);
  };
  return {
    ...core,
    close: (tabId) => {
      if (core.snapshot().length > 1) core.close(tabId);
    },
    next: () => step(1),
    prev: () => step(-1),
    nth: (n) => selectAt(n - 1),
    last: () => selectAt(core.snapshot().length - 1),
  };
}

/** What a tab chord asks: a number is the nth tab, counted from 1. */
export type TabCommand = 'open' | 'close' | 'next' | 'prev' | 'last' | number;

export function runTabCommand(tabs: BrowserTabs, command: TabCommand): void {
  if (typeof command === 'number') tabs.nth(command);
  else if (command === 'close') {
    const active = tabs.snapshot().find((tab) => tab.active);
    if (active) tabs.close(active.tabId);
  } else tabs[command]();
}

type ChordKey = { key: string; code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };

/** The digit a key's position names, on any layout. */
function digitOf(code: string): number | null {
  const match = /^(?:Digit|Numpad)([1-9])$/.exec(code);
  return match ? Number(match[1]) : null;
}

/** The letter a key types, or on a non-Latin layout the one at its position. */
function letterOf(e: ChordKey): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
}

/**
 * The tab command Chrome binds to `e` on this platform, or null. macOS takes
 * ⌘ (and ⌃Tab); Windows and Linux take Ctrl. Shift+T is none: macOS ⌘⇧T is
 * Reopen's.
 */
export function tabChord(e: ChordKey, mac: boolean): TabCommand | null {
  if (e.altKey) return null;
  // ⌃Tab / ⌃⇧Tab on every platform.
  if (e.ctrlKey && !e.metaKey && e.key === 'Tab') return e.shiftKey ? 'prev' : 'next';
  const primary = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!primary) return null;
  if (e.shiftKey) {
    if (!mac) return null;
    return e.code === 'BracketRight' ? 'next' : e.code === 'BracketLeft' ? 'prev' : null;
  }
  const digit = digitOf(e.code);
  if (digit !== null) return digit === 9 ? 'last' : digit;
  const letter = letterOf(e);
  if (letter === 't') return 'open';
  if (letter === 'w' || (!mac && e.key === 'F4')) return 'close';
  if (!mac && e.key === 'PageDown') return 'next';
  if (!mac && e.key === 'PageUp') return 'prev';
  return null;
}
