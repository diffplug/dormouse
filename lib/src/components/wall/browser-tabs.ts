/** The tab contract every tabbed browser renderer serves, and the one path
 *  every caller drives it through; see docs/specs/dor-browser.md → "Tabs". */
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { IS_MAC } from '../../lib/platform';
import type { TabCommand } from '../../lib/platform/types';
import { getActiveWorkspaceId } from '../../lib/workspace-store';
import type { KeyLike } from './agent-browser-input';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { hasPrimaryModifier } from './keyboard/chords';
import { getWallHandle } from './wall-handles';

/** One Surface's tabs, as its renderer registers them on its screen. */
export interface BrowserTabs {
  /** In strip order. */
  snapshot(): readonly AgentBrowserTab[];
  select(tabId: string): void;
  close(tabId: string): void;
  /** Open a blank tab and make it active; absent where the renderer offers
   *  none (a Tool's page). */
  open?(): void;
  /** Whether the tab chords are the pane's; off, they reach the page, which
   *  may bind them itself (a Tool's page). */
  readonly chords: boolean;
}

export type { TabCommand };

/**
 * Run `command` on the Surface's tabs: next and previous wrap, an nth past
 * the last tab does nothing, the last tab never closes, and a new tab hands
 * the keyboard to its header's URL editor. False when the Surface has no tabs
 * to run it on.
 */
export function runTabCommand(surfaceId: string, command: TabCommand): boolean {
  const screen = getAgentBrowserScreenController(surfaceId);
  const tabs = screen?.tabs;
  if (!tabs) return false;
  if (command === 'open') {
    if (!tabs.open) return false;
    tabs.open();
    screen.urlEditor?.();
    return true;
  }
  const all = tabs.snapshot();
  const active = all.findIndex((tab) => tab.active);
  if (command === 'close') {
    if (active >= 0 && all.length > 1) tabs.close(all[active].tabId);
    return true;
  }
  const index = typeof command === 'number' ? command - 1
    : command === 'last' ? all.length - 1
      : (Math.max(0, active) + (command === 'next' ? 1 : all.length - 1)) % all.length;
  const tab = all[index];
  if (tab && !tab.active) tabs.select(tab.tabId);
  return true;
}

/** Run the tab chord `e` on the Surface's tabs, for every renderer's key path.
 *  True when the chord was the pane's, so neither its keydown nor its keyup
 *  may reach the page. */
export function dispatchTabChord(surfaceId: string, e: KeyLike, mac = IS_MAC): boolean {
  const command = getAgentBrowserScreenController(surfaceId)?.tabs?.chords ? tabChord(e, mac) : null;
  if (command === null) return false;
  runTabCommand(surfaceId, command);
  return true;
}

/**
 * The macOS Close Window item (`docs/specs/standalone.md` -> "Application
 * menu"): close the active tab of the tabbed browser pane holding the
 * keyboard, as its ⌘W chord would. False, leaving the window to close, where
 * none does.
 */
export function closeTabFromMenu(): boolean {
  const id = getWallHandle(getActiveWorkspaceId())?.keyboardPane() ?? null;
  if (id === null || !getAgentBrowserScreenController(id)?.tabs?.chords) return false;
  return runTabCommand(id, 'close');
}

/** The digit a key's position names, on any layout. */
function digitOf(code: string): number | null {
  const match = /^(?:Digit|Numpad)([1-9])$/.exec(code);
  return match ? Number(match[1]) : null;
}

/** The letter a key types, or on a non-Latin layout the one at its position. */
function letterOf(e: KeyLike): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
}

/**
 * The tab command Chrome binds to `e` on this platform, or null. macOS takes
 * ⌘ (and ⌃Tab); Windows and Linux take Ctrl. Shift+T is none: macOS ⌘⇧T is
 * Reopen's.
 */
export function tabChord(e: KeyLike, mac: boolean): TabCommand | null {
  if (e.altKey) return null;
  // ⌃Tab / ⌃⇧Tab on every platform.
  if (e.ctrlKey && !e.metaKey && e.key === 'Tab') return e.shiftKey ? 'prev' : 'next';
  if (!hasPrimaryModifier(e, mac)) return null;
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
