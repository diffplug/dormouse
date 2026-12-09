import { IS_MAC } from '../../../lib/platform';
import { getWorkspacesSnapshot } from '../../../lib/workspace-store';
import { toggleSidebar } from '../workspace-lifecycle';
import { hasPrimaryModifier, letterOf } from './chords';

/** `Ctrl+B` off macOS, while a sidebar is pinned; macOS's `⌘B` is the View menu's. */
export function handleSidebarChord(e: KeyboardEvent, mac = IS_MAC): boolean {
  if (mac || !hasPrimaryModifier(e, false) || e.altKey || e.shiftKey || letterOf(e) !== 'b') return false;
  if (!getWorkspacesSnapshot().sidebar) return false;
  e.preventDefault();
  e.stopPropagation();
  toggleSidebar();
  return true;
}
