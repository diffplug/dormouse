import { useLayoutEffect, useRef, type RefObject } from 'react';
import { LATH_MOTION_MS } from '../lib/lath/animator';
import { motionIsInstant } from '../lib/ui-geometry';
import { MOTION_MS } from './design';

/** The expand travels as a Workspace does from its tab: `LATH_MOTION_MS` on
 *  `--motion-ease-out`. The collapse is an exit into a point, so it is faster
 *  and accelerates, on `--motion-fast` and `--motion-ease-in` (DESIGN.md ->
 *  "Motion"). The expand holds no fill: Chromium makes a surface with a
 *  transform animation in effect the containing block for its fixed menus,
 *  which then land off their triggers. */
const EXPAND = { duration: LATH_MOTION_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'none' } as const;
const COLLAPSE = { duration: MOTION_MS.fast, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' } as const;

/** The transform that lays the untransformed `surface` over `anchor`, or null
 *  when either has no size to travel between. */
function collapsedOnto(surface: HTMLElement, anchor: HTMLElement | null): string | null {
  const box = surface.getBoundingClientRect();
  const tab = anchor?.getBoundingClientRect();
  if (!tab || tab.width <= 0 || tab.height <= 0 || box.width <= 0 || box.height <= 0) return null;
  return `translate(${tab.left - box.left}px, ${tab.top - box.top}px) scale(${tab.width / box.width}, ${tab.height / box.height})`;
}

/**
 * A `ModalFrame` that expands out of `anchor` when it mounts and collapses back
 * into it on the returned `close`, as a Workspace does from its tab
 * (`createWorkspaceMotion`). Presentation only: the surface lays out full-size
 * throughout, and its overlay's opacity carries the fade, backdrop and all.
 * `close` runs `onClosed` once the collapse lands, at once when nothing can
 * animate, and ignores repeats while collapsing.
 */
export function useAnchoredModalMotion(
  surfaceRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<HTMLElement | null>,
  onClosed: () => void,
): () => void {
  const animations = useRef<Animation[]>([]);
  const closing = useRef(false);

  const cancel = () => {
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
  };
  const play = (surface: HTMLElement, transforms: [string, string], opacities: [number, number], timing: KeyframeAnimationOptions) => {
    animations.current = [
      surface.animate(transforms.map((transform) => ({ transform, transformOrigin: '0 0' })), timing),
      surface.parentElement!.animate(opacities.map((opacity) => ({ opacity })), timing),
    ];
  };
  // jsdom has no Web Animations.
  const surfaceToAnimate = () => {
    const surface = surfaceRef.current;
    return surface?.parentElement && !motionIsInstant() && typeof surface.animate === 'function' ? surface : null;
  };

  useLayoutEffect(() => {
    const surface = surfaceToAnimate();
    const from = surface && collapsedOnto(surface, anchorRef.current);
    if (surface && from) play(surface, [from, 'none'], [0, 1], EXPAND);
    // StrictMode's second run must measure the surface untransformed.
    return cancel;
    // Mount only: the expand plays once.
  }, []);

  return () => {
    if (closing.current) return;
    const surface = surfaceToAnimate();
    if (!surface) {
      onClosed();
      return;
    }
    // Reverse an unfinished expand from the frame on screen.
    const transform = getComputedStyle(surface).transform;
    const opacity = Number(getComputedStyle(surface.parentElement!).opacity);
    cancel();
    const to = collapsedOnto(surface, anchorRef.current);
    if (!to) {
      onClosed();
      return;
    }
    closing.current = true;
    surface.parentElement!.style.pointerEvents = 'none';
    play(surface, [transform, to], [opacity, 0], COLLAPSE);
    // A timer, not `finished`: a backgrounded window can stall animations, and
    // the close must still land.
    setTimeout(onClosed, COLLAPSE.duration);
  };
}
