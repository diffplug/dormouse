import { IS_MAC } from '../../../lib/platform';
import { isSidebarChord, type SidebarChordModifier } from '../../../lib/sidebar-chord';
import { getWorkspacesSnapshot } from '../../../lib/workspace-store';
import type { KeyLike } from '../agent-browser-input';

/** Copy/cut chord: `⌘` on macOS, `Ctrl` elsewhere. macOS keeps the clean
 *  separation where `Ctrl+C` stays the running program's interrupt
 *  (`docs/specs/mouse-and-clipboard.md` §4.3). */
export function hasCopyModifier(e: KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey : e.ctrlKey;
}

/** The platform's command modifier alone: `⌘` on macOS, `Ctrl` elsewhere,
 *  never both, so a Mac's `Ctrl` chords stay the program's keys. */
export function hasPrimaryModifier(e: Pick<KeyLike, 'ctrlKey' | 'metaKey'>, mac = IS_MAC): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** {@link hasPrimaryModifier}'s modifier as a chord's label spells it, before its key. */
export const PRIMARY_MODIFIER_LABEL = IS_MAC ? '⌘' : 'Ctrl+';

/** The copy chord: `c` with the copy modifier, Shift or not. */
export function isCopyChord(e: KeyboardEvent): boolean {
  return hasCopyModifier(e) && e.key.toLowerCase() === 'c';
}

/** The copy chord as hints spell it. */
export const COPY_CHORD_LABEL = IS_MAC ? 'Cmd+C' : 'Ctrl+C';

/** A bare modifier press, such as the `Ctrl` of a coming chord. */
export function isBareModifierKey(e: KeyboardEvent): boolean {
  return ['Shift', 'Meta', 'Control', 'Alt'].includes(e.key);
}

/** Paste chord: either modifier on every platform, matching VS Code's terminal
 *  and the muscle memory of users coming from Linux/Windows (§8.2). */
export function hasPasteModifier(e: KeyboardEvent): boolean {
  return e.metaKey || e.ctrlKey;
}

/** The letter a key types, or on a non-Latin layout the one at its position. */
export function letterOf(e: Pick<KeyLike, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  return /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
}

let sidebarMenuChord = false;

/** The host binds `⌘B` as a macOS menu item that toggles the sidebar. */
export function declareSidebarMenuChord(): void {
  sidebarMenuChord = true;
}

/** The sidebar chord the app toggles on now, or null: none pinned, or macOS
 *  with no menu item, where `⌘B` stays the focused page's or program's. */
export function sidebarChordModifier(mac = IS_MAC, menu = sidebarMenuChord): SidebarChordModifier | null {
  if (!getWorkspacesSnapshot().sidebar) return null;
  if (!mac) return 'ctrl';
  return menu ? 'meta' : null;
}

/** The ⌘ chords of the macOS app menu no pane ever owns: Quit, Hide, Hide
 *  Others, Minimize, Enter Full Screen, Reopen Closed. */
const APP_MENU_CHORDS = new Set(['q', 'h', '⌥h', 'm', '⌃f', '⇧t']);

/** Whether `e` is an {@link APP_MENU_CHORDS} chord, or `⌘B` while the menu's
 *  Toggle Sidebar takes it. A pane holding the keyboard leaves it uncancelled,
 *  so the menu takes it. */
export function isAppMenuChord(e: KeyLike, mac = IS_MAC): boolean {
  if (!mac || !e.metaKey) return false;
  if (sidebarChordModifier(mac) === 'meta' && isSidebarChord(e, 'meta')) return true;
  return APP_MENU_CHORDS.has(`${e.ctrlKey ? '⌃' : ''}${e.altKey ? '⌥' : ''}${e.shiftKey ? '⇧' : ''}${letterOf(e)}`);
}
