/**
 * The dormouse that peeks from behind a button, shared by the homepage's
 * download buttons and the plan cards' buy buttons (which Hosted renders too).
 * The host is a `group`; the mouse sits behind the button face, and on hover
 * or focus it rises past the face's top edge. Still for readers who ask for
 * less motion.
 */
// Not inlined: a page draws up to fourteen of them, and one file caches once.
import mouseUrl from "../assets/icon-tiny-dark.png?no-inline";

export const PEEK_MOUSE_SRC = mouseUrl;

export const PEEK_EASE = "transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

/** The mouse image's own classes; add a position and its motion. */
export const PEEK_MOUSE_BASE = `pointer-events-none absolute z-0 size-6 ${PEEK_EASE} motion-reduce:group-hover:translate-y-0 motion-reduce:group-focus-visible:translate-y-0`;

/** A mouse at the face's top left or top right corner, rising and tilting outward. */
export const PEEK_MOUSE_TOP_LEFT =
  "left-3 top-1.5 -rotate-6 group-hover:-translate-y-4 group-hover:-rotate-12 group-focus-visible:-translate-y-4 group-focus-visible:-rotate-12 motion-reduce:group-hover:-rotate-6 motion-reduce:group-focus-visible:-rotate-6";
export const PEEK_MOUSE_TOP_RIGHT =
  "right-3 top-1.5 rotate-6 group-hover:-translate-y-4 group-hover:rotate-12 group-focus-visible:-translate-y-4 group-focus-visible:rotate-12 motion-reduce:group-hover:rotate-6 motion-reduce:group-focus-visible:rotate-6";
