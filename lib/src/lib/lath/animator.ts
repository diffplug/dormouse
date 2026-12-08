// Lath animator: the headless motion core (docs/specs/tiling-engine.md →
// "Animation"). Turns committed layout changes into presentation frames as a *pure
// function of time* — no DOM, React, timers, or Date/performance. Time always comes
// in as a `now` argument, so every renderer animates identically and tests assert
// real interpolated values against a fake clock. The HTML adapter (LathHost) drives
// it from a rAF loop; a Three.js adapter would drive it from its render loop.

import { rectsClose, type Edge, type Rect } from './model';

/** Renderer-neutral stacking bands. Adapters map these to their own z-order. */
export const LATH_LAYER_TILED = 0;
export const LATH_LAYER_DYING = 1;
export const LATH_LAYER_ELEVATED = 2;

/** A presentation frame for one leaf at a given instant. `layer` is discrete: a
 *  rising leaf adopts the higher layer before it moves, while a lowering leaf keeps
 *  the higher layer until its motion finishes. */
export type Frame = { rect: Rect; opacity: number; layer: number };

/** Where an entering leaf's frames begin: collapsed against one `Edge` of its target
 *  (zero extent along that edge's axis), `'top-left'` (both dims zero at the target's
 *  top-left — the auto-spawn refill), or an explicit full-opacity rect. The explicit
 *  rect lets a still-mounted parked leaf resume from the viewport it held rather than
 *  passing through a collapsed viewport on reattach. */
export type EnterFrom = Edge | 'top-left' | Rect;

/** Pane motion: split, kill, minimize, reattach, zoom, swap, and the Workspace
 *  switch. Mostly keyboard answers, so it stays under 300ms. */
export const LATH_MOTION_MS = 280;

/** A `t → eased` progress mapping, carrying its own analytic derivative. */
export interface Easing {
  (t: number): number;
  /** `dEased/dt` at `t`, in eased-units per t-unit. Callers that need a *rate*
   *  (rather than a position) should use this instead of finite-differencing
   *  successive samples: differencing costs a frame of lag, cannot report
   *  anything on the first frame, and under-reports a curve that is bending —
   *  all three of which are visible on a short ease-out. Clamped to the
   *  endpoints' one-sided slopes outside `[0, 1]`. */
  slope(t: number): number;
}

/** Cubic-bezier easing solver: `(x1,y1)`/`(x2,y2)` are the two control points of a
 *  curve from `(0,0)` to `(1,1)`. Returns a `t → eased` progress mapping (Newton–
 *  Raphson with a bisection fallback), exact at the endpoints, plus `slope()` for
 *  its derivative. Exported for tests. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): Easing {
  // Polynomial coefficients of the cubic bezier in each axis (P0 = 0, P3 = 1).
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (s: number): number => ((ax * s + bx) * s + cx) * s;
  const sampleY = (s: number): number => ((ay * s + by) * s + cy) * s;
  const sampleDX = (s: number): number => (3 * ax * s + 2 * bx) * s + cx;
  const sampleDY = (s: number): number => (3 * ay * s + 2 * by) * s + cy;

  const solveX = (x: number): number => {
    // Newton–Raphson from x as the initial guess.
    let s = x;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(s) - x;
      if (Math.abs(err) < 1e-6) return s;
      const d = sampleDX(s);
      if (Math.abs(d) < 1e-6) break;
      s -= err / d;
    }
    // Bisection fallback (guaranteed to converge on the monotone x mapping).
    let lo = 0;
    let hi = 1;
    s = x;
    for (let i = 0; i < 32; i++) {
      const err = sampleX(s) - x;
      if (Math.abs(err) < 1e-6) return s;
      if (err > 0) hi = s;
      else lo = s;
      s = (lo + hi) / 2;
    }
    return s;
  };

  const eased = (t: number): number => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return sampleY(solveX(t));
  };

  // dy/dt = (dy/ds) / (dx/ds), both evaluated at the parametric s the solver
  // already finds for this t. Endpoints are clamped inward rather than evaluated
  // outside [0,1], where the curve is undefined; the `dx` guard covers a control
  // point sitting on the axis (x1 === 0), which makes dx/ds vanish at t = 0.
  const slope = (t: number): number => {
    const s = solveX(t <= 0 ? 0 : t >= 1 ? 1 : t);
    const dx = sampleDX(s);
    return Math.abs(dx) < 1e-6 ? 0 : sampleDY(s) / dx;
  };

  return Object.assign(eased, { slope });
}

/** The house ease-out (`cubic-bezier(0.22, 1, 0.36, 1)`): a leaf entering or
 *  leaving, and every other JS tween that enters or travels. */
export const LATH_EASING = cubicBezier(0.22, 1, 0.36, 1);

/** The in-out (`cubic-bezier(0.77, 0, 0.175, 1)`) for a leaf already on screen
 *  moving or resizing. */
export const LATH_MOVE_EASING = cubicBezier(0.77, 0, 0.175, 1);

export interface LathAnimator {
  /** Ingest a committed layout. Every existing (non-dying) leaf retargets FROM its
   *  current interpolated frame at `now` (interruptible by construction). A leaf new
   *  to the animator starts from `enters.get(id)` when provided — an edge collapses
   *  the target rect at opacity 0, while an explicit rect starts at full opacity —
   *  else it appears instantly at its target. A leaf currently dying is left dying
   *  if still in `targets`, dropped otherwise. Leaves absent from `targets` (and not
   *  dying) are dropped immediately.
   *  `opts.snap` starts every leaf already at its target (no tween) — used when the
   *  user placed the geometry by hand (sash-drag commit) or on a container resize.
   *  `opts.layers` supplies presentation stacking independently of geometry.
   *  `opts.answer` moves leaves already on screen on the ease-out, not the in-out:
   *  a zoom, which answers a key or click directly, must start at once. */
  retarget(
    targets: ReadonlyMap<string, Rect>,
    now: number,
    enters?: ReadonlyMap<string, EnterFrom>,
    opts?: { snap?: boolean; layers?: ReadonlyMap<string, number>; answer?: boolean },
  ): void;
  /** Exit phase 1: freeze the leaf's rect (or, with `shrinkTowardBottomRight`, tween
   *  it toward its own bottom-right corner at zero size — the last-pane kill) and fade
   *  opacity → 0 over the duration, `layer` 1. The leaf stays tracked until the next
   *  `retarget` that omits it (the caller commits `remove` when the fade completes).
   *  Idempotent per id; a no-op for an unknown leaf. */
  markDying(id: string, now: number, opts?: { shrinkTowardBottomRight?: boolean }): void;
  /** Whether `id` is mid-exit. */
  isDying(id: string): boolean;
  /** Interpolated presentation frames — a pure function of `now`. */
  framesAt(now: number): Map<string, Frame>;
  /** True when nothing is mid-flight at `now` (adapters stop ticking). */
  settledAt(now: number): boolean;
}

/** One leaf's motion segment: interpolate `from → to` over `[start, start+duration]`
 *  along `easing`. The duration is read when the segment starts, so a live
 *  reduced-motion change applies from the next motion on. */
type Segment = { from: Frame; to: Frame; start: number; duration: number; easing: Easing };

/** The entering rect: collapsed against `edge` of `to` (zero extent along that axis),
 *  so the leaf grows from that boundary. `'top-left'` collapses both dims. */
function collapsedRect(to: Rect, edge: Exclude<EnterFrom, Rect>): Rect {
  switch (edge) {
    case 'left':
      return { x: to.x, y: to.y, width: 0, height: to.height };
    case 'right':
      return { x: to.x + to.width, y: to.y, width: 0, height: to.height };
    case 'top':
      return { x: to.x, y: to.y, width: to.width, height: 0 };
    case 'bottom':
      return { x: to.x, y: to.y + to.height, width: to.width, height: 0 };
    case 'top-left':
      return { x: to.x, y: to.y, width: 0, height: 0 };
  }
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function lerpFrame(from: Frame, to: Frame, t: number, settled: boolean): Frame {
  return {
    rect: {
      x: lerp(from.rect.x, to.rect.x, t),
      y: lerp(from.rect.y, to.rect.y, t),
      width: lerp(from.rect.width, to.rect.width, t),
      height: lerp(from.rect.height, to.rect.height, t),
    },
    opacity: lerp(from.opacity, to.opacity, t),
    // Stacking is discrete, not interpolated. Rise before motion starts; on the
    // return trip remain elevated until the geometry has stopped overlapping its
    // neighbors, then settle into the lower target band.
    layer: settled ? to.layer : Math.max(from.layer, to.layer),
  };
}

/** Whether two frames are close enough to treat as "no visual change" (so the
 *  segment can start already-settled, keeping `settledAt` honest). */
function framesClose(a: Frame, b: Frame): boolean {
  return rectsClose(a.rect, b.rect, 0.01) && Math.abs(a.opacity - b.opacity) < 0.01 && a.layer === b.layer;
}

export function createAnimator(opts: { durationMs: number | (() => number) }): LathAnimator {
  const { durationMs } = opts;
  const currentDuration = typeof durationMs === 'number' ? () => durationMs : durationMs;

  // Live (tiled/entering) segments and exiting (dying) segments. A leaf is in at most
  // one map at a time; `markDying` moves it from `anims` to `dying`.
  let anims = new Map<string, Segment>();
  const dying = new Map<string, Segment>();

  const sample = (seg: Segment, now: number): Frame => {
    const raw = seg.duration <= 0 ? 1 : (now - seg.start) / seg.duration;
    const clamped = raw < 0 ? 0 : raw > 1 ? 1 : raw;
    return lerpFrame(seg.from, seg.to, seg.easing(clamped), clamped >= 1);
  };

  const framesAt = (now: number): Map<string, Frame> => {
    const out = new Map<string, Frame>();
    for (const [id, seg] of anims) out.set(id, sample(seg, now));
    for (const [id, seg] of dying) out.set(id, sample(seg, now));
    return out;
  };

  return {
    retarget(targets, now, enters, retargetOpts) {
      const snap = retargetOpts?.snap ?? false;
      // Snapshot current frames BEFORE mutating so each retarget starts from the
      // leaf's present position (interruptible by construction).
      const current = framesAt(now);
      const next = new Map<string, Segment>();
      const duration = currentDuration();

      for (const [id, toRect] of targets) {
        // A dying leaf still in the tree stays dying (frozen/shrinking); do not
        // resurrect it into a tiled tween.
        if (dying.has(id)) continue;

        const to: Frame = { rect: toRect, opacity: 1, layer: retargetOpts?.layers?.get(id) ?? LATH_LAYER_TILED };
        let from: Frame;
        // A leaf already on screen moves on the in-out; one entering eases out.
        let easing = LATH_EASING;
        if (snap) {
          from = to;
        } else if (anims.has(id)) {
          from = current.get(id) ?? to;
          if (!retargetOpts?.answer) easing = LATH_MOVE_EASING;
        } else {
          const enter = enters?.get(id);
          if (!enter) from = to;
          // An edge grows the leaf out of that boundary from nothing; an explicit rect
          // is a still-mounted parked leaf resuming from the viewport it held.
          else if (typeof enter === 'string') from = { rect: collapsedRect(toRect, enter), opacity: 0, layer: to.layer };
          else from = { rect: enter, opacity: 1, layer: to.layer };
        }
        // Unchanged (or snapped) leaves start already-settled so `settledAt` and the
        // adapter's tick loop don't spin on frames that never move.
        const start = snap || framesClose(from, to) ? now - duration : now;
        next.set(id, { from, to, start, duration, easing });
      }

      // Drop dying leaves the tree no longer contains (their fade already ran). A Map
      // tolerates deletion during its own key iteration, so no snapshot is needed.
      for (const id of dying.keys()) {
        if (!targets.has(id)) dying.delete(id);
      }
      anims = next;
    },

    markDying(id, now, dyingOpts) {
      if (dying.has(id)) return; // idempotent
      // Sample this leaf's own live segment directly (it is not dying, per the guard
      // above) instead of building the whole frame map just to read one entry.
      const seg = anims.get(id);
      if (!seg) return; // unknown leaf — nothing to fade
      const cur = sample(seg, now);
      const fromRect = cur.rect;
      const toRect = dyingOpts?.shrinkTowardBottomRight
        ? { x: fromRect.x + fromRect.width, y: fromRect.y + fromRect.height, width: 0, height: 0 }
        : fromRect;
      dying.set(id, {
        from: { rect: fromRect, opacity: cur.opacity, layer: Math.max(cur.layer, LATH_LAYER_DYING) },
        to: { rect: toRect, opacity: 0, layer: Math.max(cur.layer, LATH_LAYER_DYING) },
        start: now,
        duration: currentDuration(),
        easing: LATH_EASING,
      });
      anims.delete(id);
    },

    isDying: (id) => dying.has(id),

    framesAt,

    settledAt(now) {
      for (const seg of anims.values()) if (now < seg.start + seg.duration) return false;
      for (const seg of dying.values()) if (now < seg.start + seg.duration) return false;
      return true;
    },
  };
}
