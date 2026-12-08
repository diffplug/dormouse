import { describe, it, expect } from 'vitest';
import {
  createAnimator,
  cubicBezier,
  LATH_EASING,
  LATH_LAYER_DYING,
  LATH_LAYER_ELEVATED,
  LATH_LAYER_TILED,
  LATH_MOTION_MS,
  LATH_MOVE_EASING,
} from './animator';
import type { Rect } from './model';
import { R } from './test-util';

const A = R(0, 0, 100, 100);
const B = R(200, 50, 300, 400);

// A fixed clock: the animator takes `now` as an argument, so tests pass plain numbers.
const T0 = 1000;
const DUR = 400;

function make(durationMs = DUR) {
  return createAnimator({ durationMs });
}

describe('cubicBezier', () => {
  it('is exact and monotone at the endpoints', () => {
    const e = cubicBezier(0.22, 1, 0.36, 1);
    expect(e(0)).toBe(0);
    expect(e(1)).toBe(1);
    expect(e(-5)).toBe(0);
    expect(e(5)).toBe(1);
  });

  it('is monotone increasing across the unit interval', () => {
    const e = LATH_EASING;
    let prev = -1;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const v = e(t);
      expect(v).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = v;
    }
  });

  it('recovers x from the curve (solver correctness): linear bezier is identity', () => {
    const linear = cubicBezier(1 / 3, 1 / 3, 2 / 3, 2 / 3);
    expect(linear(0.25)).toBeCloseTo(0.25, 5);
    expect(linear(0.5)).toBeCloseTo(0.5, 5);
    expect(linear(0.8)).toBeCloseTo(0.8, 5);
  });

  it('house easing (0.22,1,0.36,1) leads its input (fast-out)', () => {
    expect(LATH_EASING(0.5)).toBeGreaterThan(0.5);
    expect(LATH_MOTION_MS).toBe(280);
  });

  it('move easing (0.77,0,0.175,1) starts and ends at rest', () => {
    expect(LATH_MOVE_EASING.slope(0)).toBeCloseTo(0, 5);
    expect(LATH_MOVE_EASING.slope(1)).toBeCloseTo(0, 5);
    expect(LATH_MOVE_EASING(0.25)).toBeLessThan(0.25);
    expect(LATH_MOVE_EASING(0.75)).toBeGreaterThan(0.75);
  });
});

describe('cubicBezier slope', () => {
  it('is 1 everywhere on a linear curve', () => {
    const linear = cubicBezier(1 / 3, 1 / 3, 2 / 3, 2 / 3);
    for (const t of [0, 0.25, 0.5, 0.8, 1]) {
      expect(linear.slope(t)).toBeCloseTo(1, 5);
    }
  });

  it('opens at y1/x1 on the house curve and decays to rest', () => {
    // dy/dx at t=0 is 3*y1 / 3*x1 — the ease-out's peak, 4.545x its average.
    expect(LATH_EASING.slope(0)).toBeCloseTo(1 / 0.22, 5);
    expect(LATH_EASING.slope(1)).toBeCloseTo(0, 5);
  });

  it('decreases monotonically across the unit interval', () => {
    let prev = Infinity;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const v = LATH_EASING.slope(t);
      expect(v).toBeLessThanOrEqual(prev + 1e-9);
      prev = v;
    }
  });

  it('clamps to the endpoint slopes outside [0,1]', () => {
    expect(LATH_EASING.slope(-5)).toBe(LATH_EASING.slope(0));
    expect(LATH_EASING.slope(5)).toBe(LATH_EASING.slope(1));
  });

  it('returns 0 rather than dividing by zero when a control point sits on the axis', () => {
    // x1 === 0 makes dx/ds vanish at t=0; nothing in-repo uses such a curve, but
    // the guard exists so a future easing cannot produce Infinity/NaN.
    expect(cubicBezier(0, 1, 0.36, 1).slope(0)).toBe(0);
    expect(Number.isFinite(cubicBezier(0, 1, 0.36, 1).slope(0.5))).toBe(true);
  });
});

describe('animator retarget + framesAt', () => {
  it('appears instantly at the target when there is no enter hint', () => {
    const a = make();
    a.retarget(new Map([['x', B]]), T0);
    const f = a.framesAt(T0).get('x')!;
    expect(f.rect).toEqual(B);
    expect(f.opacity).toBe(1);
    expect(f.layer).toBe(0);
    expect(a.settledAt(T0)).toBe(true);
  });

  it('enters from an explicit held rect at full opacity', () => {
    const a = make();
    a.retarget(new Map([['x', B]]), T0, new Map([['x', A]]));
    const start = a.framesAt(T0).get('x')!;
    expect(start.rect).toEqual(A);
    expect(start.opacity).toBe(1);

    const mid = a.framesAt(T0 + DUR / 2).get('x')!;
    expect(mid.rect.width).toBeCloseTo(A.width + (B.width - A.width) * LATH_EASING(0.5), 5);
    expect(mid.opacity).toBe(1);
  });

  it('moves a leaf already on screen through the in-out midpoint', () => {
    const a = make();
    // Seed at A (instant), then retarget to B.
    a.retarget(new Map([['x', A]]), T0);
    a.retarget(new Map([['x', B]]), T0);
    const mid = a.framesAt(T0 + DUR / 4).get('x')!;
    const e = LATH_MOVE_EASING(0.25);
    expect(mid.rect.x).toBeCloseTo(A.x + (B.x - A.x) * e, 5);
    expect(mid.rect.width).toBeCloseTo(A.width + (B.width - A.width) * e, 5);
    expect(a.settledAt(T0 + DUR / 4)).toBe(false);
    // End.
    const end = a.framesAt(T0 + DUR).get('x')!;
    expect(end.rect).toEqual(B);
    expect(a.settledAt(T0 + DUR)).toBe(true);
  });

  it('moves a leaf already on screen on the ease-out when the move answers the user (a zoom)', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0);
    a.retarget(new Map([['x', B]]), T0, undefined, { answer: true });
    const early = a.framesAt(T0 + DUR / 4).get('x')!;
    expect(early.rect.x).toBeCloseTo(A.x + (B.x - A.x) * LATH_EASING(0.25), 5);
  });

  it('retargets mid-flight FROM the current interpolated frame', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0);
    a.retarget(new Map([['x', B]]), T0); // A → B
    const midFrame = a.framesAt(T0 + DUR / 2).get('x')!;
    const C = R(-100, -100, 10, 10);
    a.retarget(new Map([['x', C]]), T0 + DUR / 2); // interrupt → new from = midFrame
    // Immediately after the interrupt, the frame equals where it was.
    const at = a.framesAt(T0 + DUR / 2).get('x')!;
    expect(at.rect.x).toBeCloseTo(midFrame.rect.x, 5);
    expect(at.rect.width).toBeCloseTo(midFrame.rect.width, 5);
    // ...and converges on C.
    const conv = a.framesAt(T0 + DUR / 2 + DUR).get('x')!.rect;
    expect(conv.x).toBeCloseTo(C.x, 6);
    expect(conv.y).toBeCloseTo(C.y, 6);
    expect(conv.width).toBeCloseTo(C.width, 6);
    expect(conv.height).toBeCloseTo(C.height, 6);
  });

  it('enters from each edge collapsed against that edge of the target', () => {
    const target = R(100, 100, 200, 80);
    const check = (edge: 'left' | 'right' | 'top' | 'bottom' | 'top-left', expected: Rect) => {
      const a = make();
      a.retarget(new Map([['n', target]]), T0, new Map([['n', edge]]));
      const f0 = a.framesAt(T0).get('n')!;
      expect(f0.rect).toEqual(expected);
      expect(f0.opacity).toBe(0);
      expect(a.settledAt(T0)).toBe(false);
      // Eases out: past half its opacity by a quarter of the way.
      expect(a.framesAt(T0 + DUR / 4).get('n')!.opacity).toBeCloseTo(LATH_EASING(0.25), 5);
      // Grows to the full target.
      expect(a.framesAt(T0 + DUR).get('n')!.rect).toEqual(target);
      expect(a.framesAt(T0 + DUR).get('n')!.opacity).toBe(1);
    };
    check('left', R(100, 100, 0, 80));
    check('right', R(300, 100, 0, 80));
    check('top', R(100, 100, 200, 0));
    check('bottom', R(100, 180, 200, 0));
    check('top-left', R(100, 100, 0, 0));
  });

  it('drops leaves absent from the new targets', () => {
    const a = make();
    a.retarget(new Map([['x', A], ['y', B]]), T0);
    a.retarget(new Map([['x', A]]), T0);
    const frames = a.framesAt(T0);
    expect(frames.has('x')).toBe(true);
    expect(frames.has('y')).toBe(false);
  });

  it('snap starts every leaf already at its target (no tween), even mid-flight', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0);
    a.retarget(new Map([['x', B]]), T0); // tween A→B
    // Snap to C mid-flight.
    const C = R(5, 5, 5, 5);
    a.retarget(new Map([['x', C]]), T0 + DUR / 2, undefined, { snap: true });
    expect(a.framesAt(T0 + DUR / 2).get('x')!.rect).toEqual(C);
    expect(a.settledAt(T0 + DUR / 2)).toBe(true);
  });

  it('rises before moving and stays elevated until its return motion settles', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0);

    a.retarget(new Map([['x', B]]), T0, undefined, {
      layers: new Map([['x', LATH_LAYER_ELEVATED]]),
    });
    expect(a.framesAt(T0).get('x')!.layer).toBe(LATH_LAYER_ELEVATED);
    expect(a.framesAt(T0 + DUR).get('x')!.layer).toBe(LATH_LAYER_ELEVATED);

    a.retarget(new Map([['x', A]]), T0 + DUR);
    expect(a.framesAt(T0 + DUR).get('x')!.layer).toBe(LATH_LAYER_ELEVATED);
    expect(a.framesAt(T0 + DUR + DUR / 2).get('x')!.layer).toBe(LATH_LAYER_ELEVATED);
    expect(a.framesAt(T0 + DUR * 2).get('x')!.layer).toBe(LATH_LAYER_TILED);
  });
});

describe('animator markDying', () => {
  it('fades opacity → 0 over the duration with the rect frozen in the dying layer', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0);
    a.markDying('x', T0);
    expect(a.isDying('x')).toBe(true);
    const start = a.framesAt(T0).get('x')!;
    expect(start.opacity).toBe(1);
    expect(start.layer).toBe(LATH_LAYER_DYING);
    expect(start.rect).toEqual(A); // frozen

    const mid = a.framesAt(T0 + DUR / 2).get('x')!;
    expect(mid.rect).toEqual(A); // still frozen
    expect(mid.opacity).toBeCloseTo(1 - LATH_EASING(0.5), 5);
    expect(a.settledAt(T0 + DUR / 2)).toBe(false);

    expect(a.framesAt(T0 + DUR).get('x')!.opacity).toBe(0);
    expect(a.settledAt(T0 + DUR)).toBe(true);
  });

  it('shrinks toward the bottom-right corner at zero size', () => {
    const a = make();
    a.retarget(new Map([['x', R(10, 20, 100, 60)]]), T0);
    a.markDying('x', T0, { shrinkTowardBottomRight: true });
    const end = a.framesAt(T0 + DUR).get('x')!;
    expect(end.rect).toEqual(R(110, 80, 0, 0)); // x+w, y+h, 0, 0
    expect(end.opacity).toBe(0);
  });

  it('is idempotent per id', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0);
    a.markDying('x', T0);
    // A second markDying at a later time must NOT reset the fade timeline.
    a.markDying('x', T0 + 999, { shrinkTowardBottomRight: true });
    expect(a.framesAt(T0 + DUR).get('x')!.opacity).toBe(0); // finished on the ORIGINAL clock
    expect(a.framesAt(T0 + DUR).get('x')!.rect).toEqual(A); // still frozen, not shrunk
  });

  it('keeps a dying leaf dying across a retarget that still includes it, drops it once absent', () => {
    const a = make();
    a.retarget(new Map([['x', A], ['y', B]]), T0);
    a.markDying('x', T0);
    // A commit while x is still in the tree (e.g. another pane resized): x stays dying.
    a.retarget(new Map([['x', A], ['y', B]]), T0);
    expect(a.isDying('x')).toBe(true);
    expect(a.framesAt(T0).get('x')!.layer).toBe(LATH_LAYER_DYING);
    // The remove commits: x is gone from the targets → dropped.
    a.retarget(new Map([['y', B]]), T0 + DUR);
    expect(a.isDying('x')).toBe(false);
    expect(a.framesAt(T0 + DUR).has('x')).toBe(false);
  });

  it('is a no-op for an unknown leaf', () => {
    const a = make();
    a.markDying('ghost', T0);
    expect(a.isDying('ghost')).toBe(false);
    expect(a.framesAt(T0).has('ghost')).toBe(false);
  });

  it('keeps an elevated leaf elevated while it dies', () => {
    const a = make();
    a.retarget(new Map([['x', A]]), T0, undefined, {
      layers: new Map([['x', LATH_LAYER_ELEVATED]]),
    });
    a.markDying('x', T0);
    expect(a.framesAt(T0).get('x')!.layer).toBe(LATH_LAYER_ELEVATED);
  });
});

describe('animator zero duration (reduced motion)', () => {
  it('snaps every transition instantly through the same code path', () => {
    const a = make(0);
    a.retarget(new Map([['x', A]]), T0, new Map([['x', 'left']])); // enter hint ignored — instant
    expect(a.framesAt(T0).get('x')!.rect).toEqual(A);
    expect(a.framesAt(T0).get('x')!.opacity).toBe(1);
    expect(a.settledAt(T0)).toBe(true);

    a.retarget(new Map([['x', B]]), T0);
    expect(a.framesAt(T0).get('x')!.rect).toEqual(B);
    expect(a.settledAt(T0)).toBe(true);

    a.markDying('x', T0);
    expect(a.framesAt(T0).get('x')!.opacity).toBe(0);
    expect(a.settledAt(T0)).toBe(true);
  });
});
