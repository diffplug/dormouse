import { useEffect, useRef } from "react";

/** /rsi's scroll plumbing: every motion on the page is a function of where
 *  the reader has scrolled to, never of how long they have been there. */

export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/** `t`'s progress through `[from, to]`, clamped. */
export const between = (t: number, from: number, to: number) => clamp01((t - from) / (to - from));

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

export const easeOut = (t: number) => 1 - (1 - t) ** 3;

/** How far `element`, taller than the viewport, has scrolled past its pinned
 *  span: 0 as its top reaches the viewport's top, 1 as its bottom reaches the
 *  viewport's bottom. */
export function pinnedProgress(element: HTMLElement): number {
  const box = element.getBoundingClientRect();
  return clamp01(-box.top / Math.max(1, box.height - innerHeight));
}

/** How far `element` has come up the viewport: 0 as its top enters at the
 *  bottom, 1 once its top is `at` of the way up from the bottom. */
export function riseProgress(element: HTMLElement, at = 0.35): number {
  const top = element.getBoundingClientRect().top;
  return clamp01((innerHeight - top) / (innerHeight * at));
}

/** How far `element` has travelled through the viewport: 0 as its top enters
 *  at the bottom, 1 as its bottom leaves at the top. */
export function throughProgress(element: HTMLElement): number {
  const box = element.getBoundingClientRect();
  return clamp01((innerHeight - box.top) / (innerHeight + box.height));
}

/** Calls `onScroll` once per frame in which the page scrolled or resized, and
 *  once at mount. */
export function useOnScroll(onScroll: () => void): void {
  const latest = useRef(onScroll);
  latest.current = onScroll;
  useEffect(() => {
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        latest.current();
      });
    };
    addEventListener("scroll", schedule, { passive: true });
    addEventListener("resize", schedule);
    latest.current();
    return () => {
      removeEventListener("scroll", schedule);
      removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
}
