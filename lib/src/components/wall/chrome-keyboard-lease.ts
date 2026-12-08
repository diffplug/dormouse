import { getActiveWorkspaceId } from '../../lib/workspace-store';
import { createDialogKeyboardCoordinator, type AcquireDialogKeyboard } from './wall-context';
import { getWallHandle } from './wall-handles';

/**
 * Command-mode keyboard suppression for chrome that lives OUTSIDE every Wall —
 * the Workspace strip's editors, menus, and dialogs in the AppBar, and host
 * confirmations such as quit (`docs/specs/layout.md` → "Keyboard shortcuts (command mode)").
 * The Wall's dispatch listener is capture-phase on `window`, so a field up there
 * cannot stop it with `stopPropagation`; it takes a lease instead.
 *
 * One window-wide flag, reference-counted by the same coordinator a Wall uses for
 * its own dialogs, so overlapping holders each release only their own. When the
 * last one goes, the editor or menu that held it has usually unmounted with DOM
 * focus, leaving it on `<body>`: the visible Wall takes it back in passthrough,
 * as it does when its own last dialog closes.
 */
const held = { current: false };
const returnFocus = () => getWallHandle(getActiveWorkspaceId())?.refocusPassthrough();
let coordinator = createDialogKeyboardCoordinator(held, returnFocus);

/** Take one lease; the returned release drops it (idempotent). Stable identity,
 *  so `useDialogKeyboardOwner` can hold it in a dependency list. */
export const acquireChromeKeyboardLease: AcquireDialogKeyboard = () => coordinator();

export function chromeKeyboardHeld(): boolean {
  return held.current;
}

/** Drop every lease (tests). The coordinator is replaced rather than zeroed, so a
 *  release still outstanding cannot resurrect the flag. */
export function resetChromeKeyboardLeases(): void {
  coordinator = createDialogKeyboardCoordinator(held, returnFocus);
  held.current = false;
}
