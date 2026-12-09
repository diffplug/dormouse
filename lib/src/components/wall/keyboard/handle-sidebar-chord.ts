import { IS_MAC } from '../../../lib/platform';
import { getWorkspacesSnapshot } from '../../../lib/workspace-store';
import { toggleSidebar } from '../workspace-lifecycle';
import { letterOf } from './chords';

/** `Ctrl+B` off macOS toggles the sidebar in either mode, but only while one
 *  is pinned: otherwise it is the terminal's (tmux's prefix, readline's
 *  back-char). macOS's `⌘B` is the View menu's, which the page leaves alone. */
export function handleSidebarChord(e: KeyboardEvent, mac = IS_MAC): boolean {
  if (mac || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || letterOf(e) !== 'b') return false;
  if (!getWorkspacesSnapshot().sidebar) return false;
  e.preventDefault();
  e.stopPropagation();
  toggleSidebar();
  return true;
}
