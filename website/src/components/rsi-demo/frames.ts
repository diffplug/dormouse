import { BOUNDARIES, CHAPTERS } from "./chapters";

/**
 * Where the reader has scrolled the tour to, given how far each frame's
 * window has risen through the band its chapter plays over: the
 * last frame to start rising, that far through its chapter. With `snap`, a
 * chapter that has started is at its end, for a reader who asked for reduced
 * motion.
 */
export function targetFor(rises: readonly number[], snap = false): number {
  let i = rises.length - 1;
  while (i >= 0 && rises[i] <= 0) i--;
  if (i < 0) return 0;
  // A chapter's end exactly, which `a + 1 * (b - a)` need not be: the
  // tour's end is the reader's turn, and the bake waits on each end.
  if (snap || rises[i] >= 1) return BOUNDARIES[i + 1];
  return BOUNDARIES[i] + rises[i] * (BOUNDARIES[i + 1] - BOUNDARIES[i]);
}

/** The frame the live window sits on with the tour at `x`: its chapter's,
 *  where a chapter's end is its own frame's, not the next's start. */
export function slotAt(x: number): number {
  let i = 0;
  while (i < CHAPTERS.length - 1 && x > BOUNDARIES[i + 1]) i++;
  return i;
}

/** The tour one step of at most `step` toward `target`. A target past the
 *  next chapter is jumped to the near edge of its own first: the frames
 *  between are off the screen. */
export function follow(x: number, target: number, step: number): number {
  const from = slotAt(x);
  const to = slotAt(target);
  if (Math.abs(to - from) > 1) x = to > from ? BOUNDARIES[to] : BOUNDARIES[to + 1];
  return Math.abs(target - x) <= step ? target : x + Math.sign(target - x) * step;
}
