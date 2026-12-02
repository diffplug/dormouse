/**
 * The last keydown, when it was a left Meta or Alt that can start the gesture.
 * `Control` is a left Alt followed by the left Control an AltGr layout on
 * Windows sends just before its AltGr, and keeps the Alt's time.
 */
export interface DualTapState {
  left: { key: string; time: number } | null;
}

export function newDualTapState(): DualTapState {
  return { left: null };
}

/**
 * Feed every keydown; true when it completes the leader gesture: left-then-right
 * Meta, or Alt, less than 500 ms apart; AltGr (`AltGraph`) is a right Alt. Any
 * other key in between, the other modifier included, cancels it: a left-Alt
 * chord, a word, then a right-Alt chord is typing. The one exception is AltGr's
 * own left Control, once, after a left Alt.
 *
 * The iframe shim embeds this function's source (iframe-proxy-rewrite.ts), so it
 * must stay self-contained: no imports, no module-scope references, no syntax a
 * bundler lowers to a helper, no inner named functions.
 */
export function dualTap(s: DualTapState, e: { key: string; location: number }): boolean {
  const left = s.left;
  s.left = null;
  if (e.key === 'Control' && e.location === 1 && left !== null && left.key === 'Alt') {
    s.left = { key: 'Control', time: left.time };
    return false;
  }
  const key = e.key === 'AltGraph' ? 'Alt' : e.key;
  if (key !== 'Meta' && key !== 'Alt') return false;
  const now = Date.now();
  if (e.location === 1) {
    s.left = { key: key, time: now };
    return false;
  }
  if (left === null || now - left.time >= 500) return false;
  return left.key === key || (key === 'Alt' && left.key === 'Control');
}
