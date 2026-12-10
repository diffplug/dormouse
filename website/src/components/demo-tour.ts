import { useEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "dormouse-lib/lib/ui-geometry";
import { DemoStopped, Finger } from "./pocket-demo/finger";

export interface DemoTourOptions {
  /** How much of the root must show before the tour plays (default 0.35). */
  threshold?: number;
  /** False until what the tour drives is ready (default true). */
  enabled?: boolean;
  /** Plays under reduced motion too, as a tour that sets one pose and holds it;
   *  otherwise reduced motion runs no tour. */
  stillPose?: boolean;
  /** Puts back what a stopped tour left mid-way. */
  onStop?: () => void;
  /** Hands the window to the reader for good once they press in it, or focus
   *  moves into a frame in it (a video they play). */
  yieldToReader?: boolean;
}

/**
 * Runs `tour` with a `Finger` on `cursor` over `root` while the root is on
 * screen: it starts once `threshold` of it shows and is stopped, with a
 * `DemoStopped` reason, once none does.
 */
export function useDemoTour(
  rootRef: RefObject<HTMLElement | null>,
  cursorRef: RefObject<HTMLElement | null>,
  tour: (finger: Finger, signal: AbortSignal) => Promise<void>,
  { threshold = 0.35, enabled = true, stillPose = false, onStop, yieldToReader = false }: DemoTourOptions = {},
): void {
  // The latest closures, so a re-render neither restarts the tour nor runs a stale one.
  const latest = useRef({ tour, onStop });
  latest.current = { tour, onStop };

  useEffect(() => {
    const root = rootRef.current;
    const cursor = cursorRef.current;
    const reduced = prefersReducedMotion();
    if (!enabled || !root || !cursor || (reduced && !stillPose)) return;
    let controller: AbortController | null = null;
    let yielded = false;
    const stop = () => {
      if (!controller) return;
      controller.abort(new DemoStopped());
      controller = null;
      latest.current.onStop?.();
    };
    const play = () => {
      if (controller || yielded) return;
      const run = new AbortController();
      controller = run;
      latest.current.tour(new Finger(root, cursor, run.signal), run.signal).catch((error: unknown) => {
        if (!(error instanceof DemoStopped)) console.error(error);
      });
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio >= threshold) play();
      // A held pose stays put.
      else if (!entry.isIntersecting && !reduced) stop();
    }, { threshold: [0, threshold] });
    observer.observe(root);
    const yieldNow = () => {
      yielded = true;
      stop();
      cursor.style.opacity = "0";
    };
    const onBlur = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLIFrameElement && root.contains(focused)) yieldNow();
    };
    if (yieldToReader) {
      root.addEventListener("pointerdown", yieldNow, { capture: true });
      window.addEventListener("blur", onBlur);
    }
    return () => {
      observer.disconnect();
      root.removeEventListener("pointerdown", yieldNow, { capture: true });
      window.removeEventListener("blur", onBlur);
      stop();
    };
  }, [rootRef, cursorRef, enabled, threshold, stillPose, yieldToReader]);
}
