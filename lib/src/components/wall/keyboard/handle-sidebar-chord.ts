import { IS_MAC } from '../../../lib/platform';
import { isSidebarChord, type SidebarChordModifier } from '../../../lib/sidebar-chord';
import { getWorkspacesSnapshot } from '../../../lib/workspace-store';
import { toggleSidebar } from '../workspace-lifecycle';

let menuChord = false;

/** The host binds `⌘B` as a macOS menu item that toggles the sidebar. */
export function declareSidebarMenuChord(): void {
  menuChord = true;
}

/** The sidebar chord the app toggles on now, or null: none pinned, or macOS
 *  with no menu item, where `⌘B` stays the focused page's or program's. */
export function sidebarChordModifier(mac = IS_MAC, menu = menuChord): SidebarChordModifier | null {
  if (!getWorkspacesSnapshot().sidebar) return null;
  if (!mac) return 'ctrl';
  return menu ? 'meta' : null;
}

/** `Ctrl+B` off macOS, while a sidebar is pinned; macOS's `⌘B` is the View menu's. */
export function handleSidebarChord(e: KeyboardEvent, mac = IS_MAC): boolean {
  if (sidebarChordModifier(mac) !== 'ctrl' || !isSidebarChord(e, 'ctrl')) return false;
  e.preventDefault();
  e.stopPropagation();
  toggleSidebar();
  return true;
}
