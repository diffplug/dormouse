import { IS_MAC } from '../../../lib/platform';
import { isSidebarChord } from '../../../lib/sidebar-chord';
import { toggleSidebar } from '../workspace-lifecycle';
import { sidebarChordModifier } from './chords';

/** `Ctrl+B` off macOS, while a sidebar is pinned; macOS's `⌘B` is the View menu's. */
export function handleSidebarChord(e: KeyboardEvent, mac = IS_MAC): boolean {
  if (sidebarChordModifier(mac) !== 'ctrl' || !isSidebarChord(e, 'ctrl')) return false;
  e.preventDefault();
  e.stopPropagation();
  toggleSidebar();
  return true;
}
