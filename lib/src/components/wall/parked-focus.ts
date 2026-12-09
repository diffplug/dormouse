/**
 * Where DOM focus lands decides who holds the keyboard. A parked leaf and a
 * hidden Workspace are out of sight, but no style and no `inert` stops a framed
 * page inside either from focusing itself, and every key then goes to a page
 * nobody can see. While anything is parked or another Workspace exists, the
 * active Wall runs this one watch: focus the user cannot see, in any Wall, is
 * taken back, and focus moving into the other shown Wall hands that Wall the
 * keyboard.
 */
import { getActiveWorkspaceId, setActiveWorkspace } from '../../lib/workspace-store';
import { listWallHandles } from './wall-handles';

/** How often to look: focus moving from one frame into another fires nothing
 *  in this document, so only a look catches it. */
export const PARKED_FOCUS_POLL_MS = 250;

/** The element holding DOM focus where the user cannot see it — a hidden
 *  Workspace, an inert subtree, or a leaf its Wall still holds parked — or null.
 *  A leaf the store has already unparked (a restore focusing its page) does not
 *  count. */
export function unseenFocusHolder(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  if (active.closest('[inert], [data-workspace-shown="false"]')) return active;
  const leafId = active.closest<HTMLElement>('[data-lath-parked]')?.dataset.lathLeaf;
  if (leafId === undefined) return null;
  return listWallHandles().some((handle) => handle.parksSurface(leafId)) ? active : null;
}

/**
 * Watch where DOM focus lands, for the active Wall: take it out of anything
 * `unseenFocusHolder` names, then let `refocus` place it for the current mode;
 * and when it moves into another shown Wall, give that Workspace the keyboard.
 * Only a move counts, so a frame that kept focus through a hand-off the other
 * way never pulls the keyboard back. Returns the teardown.
 *
 * Cost against a page refocusing itself in a loop: at most one deferred look is
 * pending at a time, a reclaim is a fixed handful of focus calls, and the only
 * event a reclaim can cause here (a blur, when `refocus` puts focus in a visible
 * frame) schedules one look that finds nothing. So the work is one reclaim per
 * steal plus one look per poll tick, paced by the page's own timer.
 */
export function watchKeyboardFocus(refocus: () => void): () => void {
  // Blurring a cross-origin frame does not reliably hand focus back to this
  // document on WebKit; focusing an element here does. The sink is focused and
  // blurred at once, so focus rests on `<body>` until `refocus` places it.
  const sink = document.createElement('div');
  sink.tabIndex = -1;
  sink.setAttribute('aria-hidden', 'true');
  sink.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;outline:none';
  document.body.appendChild(sink);

  let last = document.activeElement;
  const look = () => {
    const holder = unseenFocusHolder();
    if (holder) {
      holder.blur();
      sink.focus({ preventScroll: true });
      sink.blur();
      refocus();
      last = document.activeElement;
      return;
    }
    const next = document.activeElement;
    if (next === last) return;
    last = next;
    const id = next?.closest<HTMLElement>('[data-workspace-wall][data-workspace-shown="true"]')?.dataset.workspaceWall;
    if (id !== undefined && id !== getActiveWorkspaceId()) setActiveWorkspace(id);
  };

  // A frame taking focus blurs this window, but inside that handler
  // `activeElement` can still read as what held it while the frame receives
  // every key: the move into the frame is still settling. One task later it
  // has settled. A focus move inside this document is looked at a task later
  // too, so every look sees focus where it settled.
  let pending: ReturnType<typeof setTimeout> | null = null;
  const settleThenLook = () => {
    if (pending !== null) return;
    pending = setTimeout(() => {
      pending = null;
      look();
    }, 0);
  };
  window.addEventListener('blur', settleThenLook);
  document.addEventListener('focusin', settleThenLook);
  const poll = setInterval(look, PARKED_FOCUS_POLL_MS);

  return () => {
    window.removeEventListener('blur', settleThenLook);
    document.removeEventListener('focusin', settleThenLook);
    clearInterval(poll);
    if (pending !== null) clearTimeout(pending);
    sink.remove();
  };
}
