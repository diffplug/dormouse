/**
 * @vitest-environment jsdom
 *
 * The copy editor's travel against a fake clock and rAF: frames run only when
 * a test advances them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cfg } from '../cfg';
import { LATH_EASING } from '../lib/lath/animator';
import type { RingRect } from '../lib/rect-tween';
import { FOCUS_MOTION_MS } from './design';
import { installFakeFrames } from './motion-test-utils';
import { createRectMotion } from './rect-motion';

const frames = installFakeFrames();
const frame = (ms: number) => frames.advance(ms);
let previousAnimate: boolean;

beforeEach(() => {
  previousAnimate = cfg.layout.animate;
  cfg.layout.animate = true;
});

afterEach(() => {
  cfg.layout.animate = previousAnimate;
});

const A: RingRect = { top: 0, left: 0, width: 100, height: 40 };
const B: RingRect = { top: 200, left: 300, width: 160, height: 60 };
const C: RingRect = { top: 500, left: 20, width: 160, height: 60 };

/** The offset `t` of the way from `from` to `to`, on the house curve. */
const offset = (from: { x: number; y: number }, t: number) => {
  const rest = 1 - LATH_EASING(t);
  return { x: from.x * rest, y: from.y * rest };
};

/** The shift is `from + (to - from) * eased` less the target: equal to `offset` up to rounding. */
const near = ({ x, y }: { x: number; y: number }) => ({ x: expect.closeTo(x, 9), y: expect.closeTo(y, 9) });

/** A motion whose layouts, offsets, and visibility land in one log, in order. */
function motion() {
  const writes: RingRect[] = [];
  const shifts: { x: number; y: number }[] = [];
  const log: (RingRect | { x: number; y: number } | 'shown' | 'hidden')[] = [];
  const m = createRectMotion({
    write: (r) => { writes.push(r); log.push(r); },
    shift: (x, y) => { shifts.push({ x, y }); log.push({ x, y }); },
    show: (visible) => log.push(visible ? 'shown' : 'hidden'),
  });
  return { m, writes, log, shifts, shift: () => shifts[shifts.length - 1] };
}

describe('createRectMotion', () => {
  it('snaps the first target, then lays out a later one at once and glides to it by a shift', () => {
    const { m, writes, shift } = motion();
    m.setTarget(A);
    expect(writes).toEqual([A]);
    expect(frames.pending).toBe(0);
    m.setTarget(B);
    // Each axis starts from the edge that moved least: here the left and the top.
    expect(writes).toEqual([A, B]);
    expect(shift()).toEqual({ x: -300, y: -200 });
    frame(16);
    expect(shift()).toEqual(near(offset({ x: -300, y: -200 }, 16 / FOCUS_MOTION_MS)));
    frame(FOCUS_MOTION_MS);
    expect(shift()).toEqual({ x: 0, y: 0 });
    expect(writes).toEqual([A, B, B]);
    expect(frames.pending).toBe(0);
  });

  it('keeps the edge that moved least where it shows, snapping a resize against it', () => {
    const { m, writes, shift } = motion();
    const above = { top: 100, left: 20, width: 200, height: 40 };
    m.setTarget(above);
    // Taller and wider, its bottom and left edges where they were.
    const grown = { top: 60, left: 20, width: 260, height: 80 };
    m.setTarget(grown);
    expect(writes).toEqual([above, grown]);
    expect(shift()).toEqual({ x: 0, y: 0 });
    expect(frames.pending).toBe(0);
    // Moving down 50 while growing 10 more below glides the top, the steadier edge.
    m.setTarget({ ...grown, top: 110, height: 90 });
    expect(shift()).toEqual({ x: 0, y: -50 });
  });

  it('continues a mid-flight change from where it shows, on a fresh clock', () => {
    const { m, shift } = motion();
    m.setTarget(A);
    m.setTarget(B);
    frame(100);
    const shown = { x: B.left + shift().x, y: B.top + shift().y };
    m.setTarget(C);
    // C is B's size, so it glides whole.
    const start = { x: shown.x - C.left, y: shown.y - C.top };
    expect(shift()).toEqual(start);
    frame(16);
    expect(shift()).toEqual(near(offset(start, 16 / FOCUS_MOTION_MS)));
    // The old tween would have landed by now; the new one has not.
    frame(FOCUS_MOTION_MS - 100);
    expect(shift()).not.toEqual({ x: 0, y: 0 });
    frame(100);
    expect(shift()).toEqual({ x: 0, y: 0 });
  });

  it('starts a second target in the same frame from where the first one shows it', () => {
    const { m, shift } = motion();
    m.setTarget({ top: 0, left: 0, width: 100, height: 40 });
    // Wider: its left edge stays at 0, so it shows at left 0, width 200.
    m.setTarget({ top: 0, left: 50, width: 200, height: 40 });
    expect(shift()).toEqual({ x: -50, y: 0 });
    // Narrower still, its right edge (200 as shown) is the steadier one.
    m.setTarget({ top: 0, left: 300, width: 50, height: 40 });
    expect(shift()).toEqual({ x: 200 - 350, y: 0 });
  });

  it('ignores an equal target rather than restarting the tween', () => {
    const { m, shift } = motion();
    m.setTarget(A);
    m.setTarget(B);
    frame(50);
    m.setTarget({ ...B });
    frame(16);
    expect(shift()).toEqual(near(offset({ x: -300, y: -200 }, 66 / FOCUS_MOTION_MS)));
  });

  it('lays out on whole pixels; only the shift in flight is fractional', () => {
    const { m, writes, shift } = motion();
    m.setTarget({ top: 10.4, left: 20.6, width: 300.5, height: 99.2 });
    expect(writes).toEqual([{ top: 10, left: 21, width: 301, height: 99 }]);
    m.setTarget({ top: 50.3, left: 20.6, width: 300.5, height: 99.2 });
    expect(writes.at(-1)).toEqual({ top: 50, left: 21, width: 301, height: 99 });
    frame(16);
    expect(Number.isInteger(shift().y)).toBe(false);
    frame(FOCUS_MOTION_MS);
    expect(shift()).toEqual({ x: 0, y: 0 });
  });

  it('snaps every target while motion is instant, cancelling a tween in flight', () => {
    const { m, writes, shift } = motion();
    m.setTarget(A);
    m.setTarget(B);
    expect(frames.pending).toBe(1);
    cfg.layout.animate = false;
    m.setTarget(C);
    expect(writes.at(-1)).toEqual(C);
    expect(shift()).toEqual({ x: 0, y: 0 });
    expect(frames.pending).toBe(0);
    m.setTarget(A);
    expect(writes).toEqual([A, B, C, A]);
  });

  it('shows on its first frame and hides once, snapping the first target after', () => {
    const { m, log } = motion();
    const visibility = () => log.filter((entry) => typeof entry === 'string');
    m.setTarget(A);
    expect(log).toEqual([A, { x: 0, y: 0 }, 'shown']);
    m.setTarget(B);
    frame(16);
    frame(FOCUS_MOTION_MS);
    expect(visibility()).toEqual(['shown']);
    m.hide();
    m.hide();
    expect(visibility()).toEqual(['shown', 'hidden']);
    expect(frames.pending).toBe(0);
    // The same target as before hiding shows again, snapped there.
    m.setTarget(B);
    expect(log.slice(-3)).toEqual([B, { x: 0, y: 0 }, 'shown']);
    expect(frames.pending).toBe(0);
  });
});
