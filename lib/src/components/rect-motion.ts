// The copy editor's eased travel: an imperative rAF driver over the pure
// `RectTween` (rect-tween.ts). It keeps no React state: `write` lays the
// element out once per target, `shift` moves it by a transform each frame, and
// `show` toggles its visibility.

import { FOCUS_MOTION_MS } from './design';
import { rectsEqual, sampleRectTween, startRectTween, type RectTween, type RingRect } from '../lib/rect-tween';
import { motionIsInstant } from '../lib/ui-geometry';

export interface RectMotion {
  /** Move toward `rect`: snap, showing the element, when nothing is shown or
   *  motion is instant. Otherwise the size snaps and the element glides from
   *  where it shows, keeping on each axis the edge that moves least, so a
   *  resize against the selection stays put. An equal target is a no-op. Not
   *  `retargetRingTween`: its old clock reaches a target that jumped spots
   *  almost at once. */
  setTarget(rect: RingRect): void;
  /** Stop, hide the element, and forget the displayed rect, so the next target
   *  snaps. A no-op while hidden. */
  hide(): void;
}

const roundRect = (r: RingRect): RingRect => ({
  top: Math.round(r.top),
  left: Math.round(r.left),
  width: Math.round(r.width),
  height: Math.round(r.height),
});

/** Where to start the edge of `to` from: the nearer of the start and end edges of `shown`. */
const steadier = (shown: number, shownSize: number, to: number, toSize: number) => {
  const start = shown - to;
  const end = shown + shownSize - (to + toSize);
  return to + (Math.abs(start) <= Math.abs(end) ? start : end);
};

export function createRectMotion(o: {
  /** The element's layout, whole pixels, once per target. */
  write(rect: RingRect): void;
  /** Its transform offset from that layout; 0, 0 once settled. */
  shift(x: number, y: number): void;
  /** True after the first frame written since hiding, false on hiding. */
  show(visible: boolean): void;
}): RectMotion {
  /** Where the element shows: its layout plus its shift. */
  let displayed: RingRect | null = null;
  let target: RingRect | null = null;
  let tween: RectTween | null = null;
  let frame: number | null = null;

  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };
  const settle = (rect: RingRect) => {
    const hidden = !displayed;
    tween = null;
    displayed = rect;
    o.write(rect);
    o.shift(0, 0);
    if (hidden) o.show(true);
  };
  const tick = () => {
    frame = null;
    if (!tween) return;
    const { rect, done } = sampleRectTween(tween, performance.now());
    if (done) {
      settle(tween.to);
      return;
    }
    displayed = rect;
    o.shift(rect.left - tween.to.left, rect.top - tween.to.top);
    frame = requestAnimationFrame(tick);
  };

  return {
    setTarget(rect) {
      if (target && rectsEqual(target, rect)) return;
      target = rect;
      const to = roundRect(rect);
      const from = displayed && !motionIsInstant()
        ? {
          ...to,
          left: steadier(displayed.left, displayed.width, to.left, to.width),
          top: steadier(displayed.top, displayed.height, to.top, to.height),
        }
        : to;
      if (from.left === to.left && from.top === to.top) {
        cancel();
        settle(to);
        return;
      }
      tween = startRectTween(from, to, performance.now(), FOCUS_MOTION_MS);
      o.write(to);
      o.shift(from.left - to.left, from.top - to.top);
      displayed = from;
      frame ??= requestAnimationFrame(tick);
    },
    hide() {
      cancel();
      tween = target = null;
      if (!displayed) return;
      displayed = null;
      o.show(false);
    },
  };
}
