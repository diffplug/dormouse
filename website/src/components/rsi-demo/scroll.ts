import { useEffect, useRef } from "react";

/** /tools' scroll plumbing and easing: every motion on the page follows
 *  where the reader has scrolled to, and nothing on it moves their scroll.
 *  The one lag is the demo's, which plays toward the scroll at a capped
 *  speed. */

export const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

/** `t`'s progress through `[from, to]`, clamped. */
export const between = (t: number, from: number, to: number) => clamp01((t - from) / (to - from));

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export { easeInOut } from "../pocket-demo/finger";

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
