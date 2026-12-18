/** The tab contract every tabbed browser renderer serves, and the one path
 *  every caller drives it through; see docs/specs/dor-browser.md → "Tabs". */
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { IS_MAC } from '../../lib/platform';
import { isBrowsableUrl } from '../../lib/platform/browser-automation';
import type { TabCommand } from '../../lib/platform/types';
import { pushReopenRecord } from '../../lib/reopen-stack';
import type { KeyLike } from './agent-browser-input';
import { triggerDevServerRescan } from './agent-browser-ports';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { hasPrimaryModifier, letterOf, PRIMARY_MODIFIER_LABEL } from './keyboard/chords';

/** One Surface's tabs, as its renderer registers them on its screen. */
export interface BrowserTabs {
  /** In strip order. */
  snapshot(): readonly AgentBrowserTab[];
  select(tabId: string): void;
  close(tabId: string): void;
  /** Reload a tab that is not active, keeping the selection where the
   *  renderer can; one that reloads only its active tab selects it first. */
  reload(tabId: string): void;
  /** Open a tab, blank or at `url`, at the end of the strip and make it
   *  active; absent where the renderer offers none (a Tool's page). Without
   *  it the tab chords are the page's, which may bind them itself. */
  open?(url?: string): void;
  /** Move a tab to `index` in the strip, keeping its page and which tab is
   *  active; absent where the renderer cannot reorder its tabs. */
  move?(tabId: string, index: number): void;
}

/**
 * Run `command` on the Surface's tabs: next and previous wrap, an nth past
 * the last tab does nothing, the last tab never closes, and a new tab hands
 * the keyboard to its header's URL editor. Back, forward, and reload drive the
 * active page, and a reload re-validates its dev-server port. False when the
 * Surface has no tabs to run it on.
 */
export function runTabCommand(surfaceId: string, command: TabCommand): boolean {
  const screen = getAgentBrowserScreenController(surfaceId);
  if (!screen) return false;
  if (command === 'back' || command === 'forward' || command === 'reload') {
    screen.chromeActions[command]();
    if (command === 'reload') triggerDevServerRescan();
    return true;
  }
  const tabs = screen.tabs;
  if (!tabs) return false;
  if (command === 'open') {
    if (!tabs.open) return false;
    tabs.open();
    screen.urlEditor?.();
    return true;
  }
  const all = tabs.snapshot();
  if (!all.length) return true;
  const active = all.findIndex(tab => tab.active);
  if (command === 'close') {
    if (active >= 0 && all.length > 1) closeKnownTab(surfaceId, tabs, all[active]);
    return true;
  }
  const index = typeof command === 'number' ? command - 1
    : command === 'last' ? all.length - 1
      : (Math.max(0, active) + (command === 'next' ? 1 : all.length - 1)) % all.length;
  const tab = all[index];
  if (tab && !tab.active) tabs.select(tab.tabId);
  return true;
}

/**
 * The user closes the Surface's tab `tabId`: from its strip, a chord, or a
 * command. A tab with an http(s) page, on a Surface that can open one again,
 * joins the Reopen record (docs/specs/reopen.md). The last tab never closes.
 */
export function closeTab(surfaceId: string, tabId: string): void {
  const tabs = getAgentBrowserScreenController(surfaceId)?.tabs;
  const all = tabs?.snapshot();
  if (!tabs || !all || all.length < 2) return;
  const tab = all.find(candidate => candidate.tabId === tabId);
  if (tab) closeKnownTab(surfaceId, tabs, tab);
}

function closeKnownTab(surfaceId: string, tabs: BrowserTabs, tab: AgentBrowserTab): void {
  if (tabs.open && isBrowsableUrl(tab.url)) pushReopenRecord({ kind: 'tab', closedAt: Date.now(), surfaceId, url: tab.url });
  tabs.close(tab.tabId);
}

/** Whether the tab chords are the Surface's: only where its tabs can open
 *  one. Elsewhere (a Tool's page) they are the page's, which may bind them. */
export function tabChordsApply(surfaceId: string): boolean {
  return !!getAgentBrowserScreenController(surfaceId)?.tabs?.open;
}

/** Run the tab chord `e` on the Surface's tabs, for every renderer's key path.
 *  True when the chord was the pane's, so neither its keydown nor its keyup
 *  may reach the page. */
export function dispatchTabChord(surfaceId: string, e: KeyLike, mac = IS_MAC): boolean {
  const command = tabChordsApply(surfaceId) ? tabChord(e, mac) : null;
  if (command === null) return false;
  runTabCommand(surfaceId, command);
  return true;
}

/** {@link dispatchTabChord} for a DOM key path: a chord the pane took is
 *  cancelled, so macOS's menu skips it, and stopped. */
export function consumeTabChord(surfaceId: string, e: KeyLike & { preventDefault(): void; stopPropagation(): void }): void {
  if (!dispatchTabChord(surfaceId, e)) return;
  e.preventDefault();
  e.stopPropagation();
}

/** Reload's chord as plain text, for a menu row or a native tooltip. */
export const RELOAD_CHORD = `${PRIMARY_MODIFIER_LABEL}R`;
/** Close tab's chord as plain text. */
export const CLOSE_TAB_CHORD = `${PRIMARY_MODIFIER_LABEL}W`;

/** The chord that selects the tab at `index` of `count`, if one does. */
export function tabPositionChord(index: number, count: number): string | null {
  return index < 8 ? `${PRIMARY_MODIFIER_LABEL}${index + 1}` : index === count - 1 ? `${PRIMARY_MODIFIER_LABEL}9` : null;
}

/** The page chords as a tooltip names them, each key bracketed for `renderShortcuts`. */
export const NAV_CHORD_HINTS = IS_MAC
  ? { back: `[${PRIMARY_MODIFIER_LABEL}[]`, forward: `[${PRIMARY_MODIFIER_LABEL}]]`, reload: `[${RELOAD_CHORD}]` }
  : { back: '[Alt+←]', forward: '[Alt+→]', reload: `[${RELOAD_CHORD}] or [F5]` };

/**
 * The tab command Chrome binds to `e` on this platform, or null. macOS takes
 * ⌘ (and ⌃Tab); Windows and Linux take Ctrl, Alt+←/→, and F5. Shift+T is
 * none: macOS ⌘⇧T is Reopen's. ⌘←/→ are none: they swap Surfaces.
 */
export function tabChord(e: KeyLike, mac: boolean): TabCommand | null {
  const bare = !e.ctrlKey && !e.metaKey && !e.shiftKey;
  if (e.altKey) {
    if (mac || !bare) return null;
    return e.key === 'ArrowLeft' ? 'back' : e.key === 'ArrowRight' ? 'forward' : null;
  }
  if (!mac && bare && e.key === 'F5') return 'reload';
  // ⌃Tab / ⌃⇧Tab on every platform.
  if (e.ctrlKey && !e.metaKey && e.key === 'Tab') return e.shiftKey ? 'prev' : 'next';
  if (!hasPrimaryModifier(e, mac)) return null;
  if (mac && e.code === 'BracketLeft') return e.shiftKey ? 'prev' : 'back';
  if (mac && e.code === 'BracketRight') return e.shiftKey ? 'next' : 'forward';
  if (e.shiftKey) return null;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
  if (digit) return digit === '9' ? 'last' : Number(digit);
  const letter = letterOf(e);
  if (letter === 't') return 'open';
  if (letter === 'r') return 'reload';
  if (letter === 'w' || (!mac && e.key === 'F4')) return 'close';
  if (!mac && e.key === 'PageDown') return 'next';
  if (!mac && e.key === 'PageUp') return 'prev';
  return null;
}
