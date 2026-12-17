import { useEffect, useRef } from "react";

/** /rsi's scroll plumbing: every motion on the page is a function of where
 *  the reader has scrolled to, never of how long they have been there. The
 *  one exception is the demo's tour, which follows the scroll at a capped speed
 *  and holds the page back from running far ahead of it. */

export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/** `t`'s progress through `[from, to]`, clamped. */
export const between = (t: number, from: number, to: number) => clamp01((t - from) / (to - from));

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export { easeInOut } from "../pocket-demo/finger";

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
