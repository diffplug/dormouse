/**
 * @vitest-environment jsdom
 *
 * The focus ring's travel is a JS tween driven off a rAF loop (rect-tween.ts +
 * WorkspaceSelectionOverlay). jsdom has no layout, so each pane's element gets a
 * stubbed `getBoundingClientRect`; time and rAF are a controllable fake clock so
 * the tween is stepped deterministically without real timers.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceSelectionOverlay, type LathOverlayStore } from './WorkspaceSelectionOverlay';
import {
  DoorElementsContext,
  PaneElementsContext,
  RingHandoffContext,
  WindowFocusedContext,
  type PaneElementsState,
} from './wall-context';
import type { WallMode, WallSelectionKind } from './wall-types';
import type { ContextPanel } from './lath-wall-engine';
import { cfg } from '../../cfg';
import { FOCUS_MOTION_MS } from '../design';
import { ringPerimeter } from '../../lib/ring-geometry';
import type { RingFrame } from '../../lib/rect-tween';
import { resetWorkspaceUi, setRenamingWorkspace } from '../../lib/workspace-ui-store';
import { installFakeFrames } from '../motion-test-utils';
import { createWorkspaceMotion } from '../workspace-motion';
import { LATH_MOTION_MS } from '../../lib/lath/animator';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Rectish = { top: number; left: number; width: number; height: number };

function stubRect(el: HTMLElement, r: Rectish): void {
  el.getBoundingClientRect = () => ({
    top: r.top, left: r.left, width: r.width, height: r.height,
    right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top,
    toJSON() {},
  }) as DOMRect;
}

/** A minimal Lath store: `commit()` bumps revision + notifies (the overlay
 *  re-measures on that signal via `useSyncExternalStore`). */
function makeStore() {
  let revision = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    getSnapshot() { return { revision }; },
    commit() { revision++; for (const l of listeners) l(); },
  } satisfies LathOverlayStore & { commit(): void };
}

const frames = installFakeFrames();

let container: HTMLDivElement;
let root: Root;

function paneCtx(elements: Map<string, HTMLElement>): PaneElementsState {
  return { elements, version: 0, bumpVersion: () => {} };
}

function Harness({ selectedId, selectedType = 'pane', mode, store, panes, doors = new Map(), active = true, subscribeFrames = null, contextPanel }: {
  selectedId: string | null;
  selectedType?: WallSelectionKind;
  mode: WallMode;
  store: LathOverlayStore;
  panes: Map<string, HTMLElement>;
  doors?: Map<string, HTMLElement>;
  active?: boolean;
  subscribeFrames?: ((cb: (settled: boolean) => void) => () => void) | null;
  contextPanel?: () => ContextPanel | null;
}) {
  return (
    <PaneElementsContext.Provider value={paneCtx(panes)}>
      <DoorElementsContext.Provider value={paneCtx(doors)}>
        <WindowFocusedContext.Provider value={true}>
          <WorkspaceSelectionOverlay
            lathStore={store}
            subscribeLathFrames={subscribeFrames}
            selectedId={selectedId}
            selectedType={selectedType}
            mode={mode}
            active={active}
            contextPanel={contextPanel}
          />
        </WindowFocusedContext.Provider>
      </DoorElementsContext.Provider>
    </PaneElementsContext.Provider>
  );
}

/** The overlay's root (fixed-position) div, or null when the ring is hidden. */
function ring(): HTMLElement | null {
  return document.querySelector('[data-ring="outline"]')?.closest('svg')?.parentElement ?? null;
}
function ringRect() {
  const el = ring();
  if (!el) return null;
  return {
    top: parseFloat(el.style.top),
    left: parseFloat(el.style.left),
    width: parseFloat(el.style.width),
    height: parseFloat(el.style.height),
  };
}

/** Advance the clock and run the rAF callbacks queued as of now (ticks scheduled
 *  by those callbacks wait for the next flush). */
async function frame(ms: number): Promise<void> {
  await act(async () => frames.advance(ms));
}

const A: Rectish = { top: 0, left: 0, width: 100, height: 40 };
const B: Rectish = { top: 200, left: 300, width: 160, height: 60 };
const INFLATE = 4; // SELECTION_RING_INFLATE_PX for panes

beforeEach(() => {
  resetWorkspaceUi();
  globalThis.ResizeObserver ??= class {
    observe() {} unobserve() {} disconnect() {}
  } as unknown as typeof ResizeObserver;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  // Some tests unmount explicitly (rAF-cancel coverage); a second unmount is a no-op.
  try { act(() => root.unmount()); } catch { /* already unmounted */ }
  container.remove();
});

/** Two panes, `a` and `b`, both connected to the document. */
function twoPanes(a: Rectish = A, b: Rectish = B): Map<string, HTMLElement> {
  const elA = document.createElement('div');
  const elB = document.createElement('div');
  stubRect(elA, a);
  stubRect(elB, b);
  document.body.append(elA, elB);
  return new Map([['a', elA], ['b', elB]]);
}

describe('WorkspaceSelectionOverlay ring travel', () => {
  it('pauses while a workspace is renamed, then resumes marching', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    const path = container.querySelector<SVGPathElement>('[data-ring="outline"]')!;
    await act(async () => setRenamingWorkspace('ws-a'));
    expect(path.style.animationPlayState).toBe('paused');
    await act(async () => setRenamingWorkspace(null));
    expect(container.querySelector('[data-ring="outline"]')).toBe(path);
    expect(path.style.animationPlayState).toBe('running');
    expect(path.style.animation).toContain('marching-ants');
  });

  it('carries the last visible ring across Walls instead of their stale pane positions', async () => {
    const store = makeStore();
    const panes = twoPanes();
    const handoff = { current: null as RingFrame | null };
    const tab = document.createElement('div');
    tab.dataset.workspaceTab = 'ws-b';
    const tabRect = { top: 6, left: 160, width: 100, height: 24 };
    stubRect(tab, tabRect);
    document.body.append(tab);
    const render = (firstActive: boolean, onTab = false) => act(async () => root.render(
      <RingHandoffContext.Provider value={handoff}>
        <Harness selectedId={onTab ? 'ws-b' : 'a'} selectedType={onTab ? 'workspace' : 'pane'} mode="command" store={store} panes={panes} active={firstActive} />
        <Harness selectedId="b" mode="passthrough" store={store} panes={panes} active={!firstActive} />
      </RingHandoffContext.Provider>,
    ));
    await render(false); // the second Wall has a stale pane frame to return to
    await render(true, true);
    await frame(300);
    expect(ringRect()).toEqual(tabRect);
    await render(false);
    expect(ringRect()).toEqual(tabRect);
    await frame(80);
    expect(ringRect()!.top).toBeGreaterThan(tabRect.top);
    expect(ringRect()!.top).toBeLessThan(B.top - INFLATE);
    await frame(200);
    expect(ringRect()!.top).toBe(B.top - INFLATE);
    tab.remove();
  });

  it('moves onto + and follows its horizontal scroll position', async () => {
    const store = makeStore();
    const panes = twoPanes();
    const plus = document.createElement('button');
    plus.dataset.workspaceNew = '';
    stubRect(plus, { top: 8, left: 400, width: 20, height: 20 });
    document.body.append(plus);
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    await act(async () => root.render(<Harness selectedId="+" selectedType="workspace-new" mode="command" store={store} panes={panes} />));
    await frame(300);
    expect(ringRect()).toEqual({ top: 8, left: 400, width: 20, height: 20 });
    stubRect(plus, { top: 8, left: 200, width: 20, height: 20 });
    await act(async () => document.dispatchEvent(new Event('scroll')));
    expect(ringRect()!.left).toBe(200);
    plus.remove();
  });

  it.each(['detached', 'empty'])('restores from the last painted Door through a %s target', async (missing) => {
    const store = makeStore();
    const panes = twoPanes();
    const door = document.createElement('div');
    const doorRect = { top: 500, left: 10, width: 100, height: 24 };
    stubRect(door, doorRect);
    document.body.append(door);
    const doors = new Map([['b', door]]);
    const render = (selectedType: WallSelectionKind) => act(async () => root.render(
      <Harness selectedId="b" selectedType={selectedType} mode={selectedType === 'door' ? 'command' : 'passthrough'} store={store} panes={panes} doors={doors} />,
    ));
    await render('pane');
    await render('door');
    await frame(250);
    expect(ringRect()).toEqual(doorRect);

    // A stale observer/store notification arrives before the Door unregisters.
    if (missing === 'detached') door.remove();
    else stubRect(door, { top: 0, left: 0, width: 0, height: 0 });
    await act(async () => store.commit());
    expect(ringRect()).toEqual(doorRect);

    await render('pane');
    expect(ringRect()).toEqual(doorRect);
    await frame(80);
    expect(ringRect()!.top).toBeLessThan(doorRect.top);
    expect(ringRect()!.top).toBeGreaterThan(B.top - INFLATE);
    await frame(200);
    expect(ringRect()!.top).toBe(B.top - INFLATE);
    door.remove();
  });

  it('tweens A→B through a strictly-intermediate rect, landing exactly on B', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));

    // First appearance snaps: no tween, ring already on A (inflated by 4px).
    expect(frames.pending).toBe(0);
    expect(ringRect()).toEqual({ top: A.top - INFLATE, left: A.left - INFLATE, width: A.width + INFLATE * 2, height: A.height + INFLATE * 2 });

    // Selecting b starts a tween and schedules the loop.
    await act(async () => root.render(<Harness selectedId="b" mode="passthrough" store={store} panes={panes} />));
    expect(frames.pending).toBe(1);

    await frame(FOCUS_MOTION_MS / 2); // halfway through the travel
    const mid = ringRect()!;
    // Strictly between A and B on every axis — actually moving, not snapped.
    expect(mid.top).toBeGreaterThan(A.top - INFLATE);
    expect(mid.top).toBeLessThan(B.top - INFLATE);
    expect(mid.left).toBeGreaterThan(A.left - INFLATE);
    expect(mid.left).toBeLessThan(B.left - INFLATE);
    expect(mid.width).toBeGreaterThan(A.width + INFLATE * 2);
    expect(mid.width).toBeLessThan(B.width + INFLATE * 2);

    await frame(FOCUS_MOTION_MS); // now past the travel
    expect(ringRect()).toEqual({ top: B.top - INFLATE, left: B.left - INFLATE, width: B.width + INFLATE * 2, height: B.height + INFLATE * 2 });
    // Tween cleared: the loop stops scheduling.
    expect(frames.pending).toBe(0);
  });

  it('snaps instantly under reduced motion (no tween, no rAF)', async () => {
    frames.reduceMotion();

    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));
    await act(async () => root.render(<Harness selectedId="b" mode="passthrough" store={store} panes={panes} />));

    // Landed on B immediately, no frame stepping.
    expect(frames.pending).toBe(0);
    expect(ringRect()).toEqual({ top: B.top - INFLATE, left: B.left - INFLATE, width: B.width + INFLATE * 2, height: B.height + INFLATE * 2 });
  });

  it('snaps a same-identity geometry change 1:1 (no tween)', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));

    // The selected pane moves/resizes in place (a sash drag); a store commit
    // re-measures. Same identity + no tween → snap straight to the new geometry.
    const moved: Rectish = { top: 50, left: 80, width: 120, height: 44 };
    stubRect(panes.get('a')!, moved);
    await act(async () => store.commit());

    expect(frames.pending).toBe(0);
    expect(ringRect()).toEqual({ top: moved.top - INFLATE, left: moved.left - INFLATE, width: moved.width + INFLATE * 2, height: moved.height + INFLATE * 2 });
  });

  it('clears to null when selection is cleared mid-tween', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));
    await act(async () => root.render(<Harness selectedId="b" mode="passthrough" store={store} panes={panes} />));
    await frame(110); // mid-tween, a rAF is pending
    expect(frames.pending).toBe(1);

    await act(async () => root.render(<Harness selectedId={null} mode="passthrough" store={store} panes={panes} />));
    expect(ring()).toBeNull();
    // The in-flight loop is cancelled.
    expect(frames.pending).toBe(0);
  });

  it('cancels the rAF loop on unmount', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));
    await act(async () => root.render(<Harness selectedId="b" mode="passthrough" store={store} panes={panes} />));
    expect(frames.pending).toBe(1);

    await act(async () => root.unmount());
    expect(frames.pending).toBe(0);
  });

  it('follows its Wall\'s reveal out of the tab, and drops it once the Wall rests', async () => {
    const animate = cfg.layout.animate;
    cfg.layout.animate = true;
    const wall = document.createElement('div');
    wall.dataset.workspaceWall = 'ws-r';
    wall.dataset.workspaceShown = 'true';
    stubRect(wall, { top: 40, left: 0, width: 1000, height: 600 });
    const tab = document.createElement('div');
    tab.dataset.workspaceTab = 'ws-r';
    stubRect(tab, { top: 8, left: 100, width: 100, height: 24 });
    const panes = twoPanes();
    wall.append(panes.get('a')!);
    document.body.append(wall, tab);
    const motion = createWorkspaceMotion(wall, 'ws-r');
    try {
      await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={makeStore()} panes={panes} />));
      await act(async () => motion.expand());
      await frame(40);
      expect(ring()!.style.maskImage).toContain('circle at');
      await frame(LATH_MOTION_MS);
      expect(ring()!.style.maskImage).toBe('');
      expect(ring()!.style.opacity).toBe('');
    } finally {
      motion.dispose();
      wall.remove();
      tab.remove();
      cfg.layout.animate = animate;
    }
  });
});

describe('SelectionRing settled render', () => {
  // A resting ring (first-appearance snap → no tween → null velocity) carries no
  // motion smear at all — this is what keeps Selfie renders deterministic — and the
  // passthrough ring is a 1px solid stroke, pixel-parity with the retired CSS border.
  it('is a 1px non-dashed stroke with no motion smear', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));

    expect(frames.pending).toBe(0); // settled: no tween running
    const path = container.querySelector('[data-ring="outline"]');
    expect(path).not.toBeNull();
    expect(path!.getAttribute('stroke-width')).toBe('1');
    expect(path!.getAttribute('stroke-dasharray')).toBeNull();
    // A settled ring carries neither smear attribute (deterministic snapshots).
    expect(path!.getAttribute('transform')).toBeNull();
    expect(path!.getAttribute('stroke-opacity')).toBeNull();
  });

  // jsdom applies no stylesheet, so the gate is pinned where it lives. It must
  // outrank the inline `animation` and leave the dash in place.
  it('holds the ants still under reduced motion', async () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../wall.css'), 'utf8');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\[data-ring='outline'\] \{ animation: none !important; \}/);

    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    const path = container.querySelector<SVGPathElement>('[data-ring="outline"]')!;
    expect(path.getAttribute('stroke-dasharray')).not.toBeNull();
    expect(path.style.animation).toContain('marching-ants');
  });

  it('marches for as long as command mode lasts, across selection changes', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));

    const path = container.querySelector('[data-ring="outline"]') as SVGPathElement;
    expect(path.style.animation).toBe('');

    // jsdom serializes the shorthand with the name last.
    const marching = `${cfg.marchingAnts.cycleDuration}s linear infinite marching-ants`;
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    expect(container.querySelector('[data-ring="outline"]')).toBe(path);
    expect(path.style.animation).toBe(marching);
    expect(path.style.animationPlayState).toBe('running');

    // One outline for the whole of command mode: nothing remounts it to restart.
    await act(async () => root.render(<Harness selectedId="b" mode="command" store={store} panes={panes} />));
    expect(container.querySelector('[data-ring="outline"]')).toBe(path);
    expect(path.style.animation).toBe(marching);
  });

  // The dash is an imperative write React never reconciles away, so the reverse
  // mode flip must clear it or the 1px solid ring stays dotted.
  it('clears the ants dash when flipping command → passthrough', async () => {
    const store = makeStore();
    const panes = twoPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));

    const path = container.querySelector<SVGPathElement>('[data-ring="outline"]');
    expect(path!.getAttribute('stroke-dasharray')).not.toBeNull();

    await act(async () => root.render(<Harness selectedId="a" mode="passthrough" store={store} panes={panes} />));
    expect(path!.getAttribute('stroke-width')).toBe('1');
    expect(path!.getAttribute('stroke-dasharray')).toBeNull();
    expect(path!.style.getPropertyValue('--march-offset')).toBe('');
  });
});

describe('SelectionRing motion smear', () => {
  /** The eight smear pieces, looked up by `data-piece` — deliberately not by
   *  index, so render order stays presentational. */
  function smearPieces() {
    const group = container.querySelector('[data-ring="smear"]') as SVGGElement;
    const at = (name: string) => group.querySelector(`[data-piece="${name}"]`) as SVGPathElement;
    return {
      group,
      top: at('top'), right: at('right'), bottom: at('bottom'), left: at('left'),
      tr: at('tr'), br: at('br'), bl: at('bl'), tl: at('tl'),
    };
  }
  const widthOf = (el: SVGPathElement) => Number(el.getAttribute('stroke-width'));
  const opacityOf = (el: SVGPathElement) => Number(el.getAttribute('stroke-opacity'));

  // Two panes flush at the top, differing in height — the layout that motivated
  // the per-edge model. Travelling A→B the top edge translates purely sideways,
  // so it never crosses itself and must not smear at all, while the bottom edge
  // moves diagonally and smears hard. A single ring-center velocity would average
  // those into the same wrong answer for both.
  const FLUSH_A: Rectish = { top: 0, left: 0, width: 100, height: 200 };
  const FLUSH_B: Rectish = { top: 0, left: 300, width: 100, height: 60 };

  const flushPanes = () => twoPanes(FLUSH_A, FLUSH_B);

  it('smears each edge by its own perpendicular motion, not the ring centre', async () => {
    const store = makeStore();
    const panes = flushPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    expect(smearPieces().group.style.display).toBe('none'); // settled: no smear

    await act(async () => root.render(<Harness selectedId="b" mode="command" store={store} panes={panes} />));
    await frame(16); // one tick is enough — velocity is analytic, not differenced

    const p = smearPieces();
    expect(p.group.style.display).toBe('');
    // Tops are flush, so the top edge has zero perpendicular speed: base width,
    // and fully transparent so it lays no band under the crisp ring.
    expect(widthOf(p.top)).toBe(cfg.marchingAnts.strokeWidth);
    expect(opacityOf(p.top)).toBe(0);
    // The bottom edge jumps 140px, so it smears — strictly wider and visible.
    expect(widthOf(p.bottom)).toBeGreaterThan(widthOf(p.top));
    expect(opacityOf(p.bottom)).toBeGreaterThan(0);
    // Both vertical edges translate sideways at the same rate, so they match.
    expect(widthOf(p.left)).toBeCloseTo(widthOf(p.right));
    expect(widthOf(p.left)).toBeGreaterThan(widthOf(p.top));

    await frame(400); // settle
    expect(smearPieces().group.style.display).toBe('none');
  });

  // The regression this file exists to hold: velocity is highest on the opening
  // frame, so the smear must be too. Differencing rendered positions could not do
  // it — there is no previous sample on frame one, so the smear used to be hidden
  // outright for the frame covering ~31% of the travel, then peaked mid-flight.
  it('is strongest on the very first frame and decays from there', async () => {
    const store = makeStore();
    const panes = flushPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    await act(async () => root.render(<Harness selectedId="b" mode="command" store={store} panes={panes} />));

    const widths: number[] = [];
    for (let i = 0; i < 8; i++) {
      await frame(16);
      const p = smearPieces();
      if (p.group.style.display === 'none') break;
      widths.push(widthOf(p.left));
    }

    expect(widths.length).toBeGreaterThan(3);
    // Already smearing on the opening frame — it is never crisp. Deliberately not
    // asserting the cap: this harness's travel is short enough that it stays under
    // `smearFullSpeed`, which is the proportional behaviour working, not a failure.
    expect(widths[0]).toBeGreaterThan(cfg.marchingAnts.strokeWidth);
    // ...and that opening frame is the peak: non-increasing after, ending narrower.
    for (let i = 1; i < widths.length; i++) {
      expect(widths[i]).toBeLessThanOrEqual(widths[i - 1]);
    }
    expect(widths[widths.length - 1]).toBeLessThan(widths[0]);
  });

  it('tapers each corner between the two edge widths it joins', async () => {
    const store = makeStore();
    const panes = flushPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));
    await act(async () => root.render(<Harness selectedId="b" mode="command" store={store} panes={panes} />));
    await frame(16);

    const p = smearPieces();
    // A corner is stroked at unit width and scaled, so `scale(a b)` renders the
    // vertical neighbour's width where its tangent is vertical and the horizontal
    // neighbour's where it is horizontal — no seam at either join.
    expect(widthOf(p.tr)).toBe(1);
    expect(p.tr.getAttribute('transform'))
      .toBe(`scale(${widthOf(p.right)} ${widthOf(p.top)})`);
    expect(p.bl.getAttribute('transform'))
      .toBe(`scale(${widthOf(p.left)} ${widthOf(p.bottom)})`);
  });

  // The ring itself is never transformed or re-dashed: keeping it one unbroken
  // path is what makes the marching-ants phase continuous around the perimeter,
  // and the smear lives in a sibling layer precisely so this stays true.
  it('leaves the ants ring crisp and unbroken while smearing', async () => {
    const store = makeStore();
    const panes = flushPanes();
    await act(async () => root.render(<Harness selectedId="a" mode="command" store={store} panes={panes} />));

    const path = container.querySelector<SVGPathElement>('[data-ring="outline"]')!;
    // Real geometry, not a stubbed perimeter: pane A inflated by 4 is 108x208 with
    // 12px radii on a 0.5 inset, so `ringPerimeter` is the length the dash divides.
    const dashOf = (el: Element) => el.getAttribute('stroke-dasharray')!.split(' ').map(Number);
    const settled = ringPerimeter(
      { top: 0, left: 0, width: FLUSH_A.width + INFLATE * 2, height: FLUSH_A.height + INFLATE * 2 },
      { tl: 12, tr: 12, br: 12, bl: 12, inset: INFLATE - 3.5 },
    );
    const period = settled / Math.round(settled / cfg.marchingAnts.segLen);
    const [dash, gap] = dashOf(path);
    expect(dash + gap).toBeCloseTo(period, 9);
    expect(dash / (dash + gap)).toBeCloseTo(cfg.marchingAnts.dashFraction, 9);
    expect(path.style.getPropertyValue('--march-offset')).toBe(`-${period}px`);

    await act(async () => root.render(<Harness selectedId="b" mode="command" store={store} panes={panes} />));
    await frame(16);

    // Mid-travel the ring is a different size, so the dash resizes with it — but
    // the period must still be exactly one dash+gap or the keyframe jumps.
    // The selection change keeps the same outline node; the new geometry lands on it.
    expect(container.querySelector('[data-ring="outline"]')).toBe(path);
    const [d2, g2] = dashOf(path);
    expect(path.style.getPropertyValue('--march-offset')).toBe(`-${d2 + g2}px`);
    expect(d2 / (d2 + g2)).toBeCloseTo(cfg.marchingAnts.dashFraction, 9);
    expect(path.getAttribute('transform')).toBeNull();
    expect(path.getAttribute('stroke-opacity')).toBeNull();
  });
});

it('animates the source/aux terminal union on opening, side changes and interrupted close, tracking same-side resizes 1:1', async () => {
  const store = makeStore();
  const source = document.createElement('div');
  const element = document.createElement('div');
  document.body.append(source, element);
  stubRect(source, { left: 0, top: 0, width: 500, height: 600 });
  stubRect(element, { left: 484, top: 0, width: 400, height: 300 });
  const panes = new Map([['a', source]]);
  // LathHost's paint: publish the placed aux terminal, then notify frames.
  let aux: ContextPanel | null = null;
  const frames = new Set<(settled: boolean) => void>();
  const subscribeFrames = (cb: (settled: boolean) => void) => { frames.add(cb); return () => { frames.delete(cb); }; };
  const paint = (next: ContextPanel | null) => act(async () => { aux = next; for (const cb of frames) cb(true); });
  const harness = (mode: WallMode) => <Harness selectedId="a" mode={mode} store={store} panes={panes} subscribeFrames={subscribeFrames} contextPanel={() => aux} />;
  try {
    await act(async () => root.render(harness('passthrough')));
    const sourceBounds = ringRect();
    await paint({ sourceId: 'b', element, side: 'right' });
    expect(ringRect()).toEqual(sourceBounds);
    await frame(220);
    expect(ringRect()).toEqual(sourceBounds);
    await paint({ sourceId: 'a', element, side: 'right' });
    expect(ringRect()).toEqual(sourceBounds);
    await frame(30);
    expect(ringRect()!.width).toBeGreaterThan(508);
    expect(ringRect()!.width).toBeLessThan(892);
    await frame(220);
    const path = container.querySelector<SVGPathElement>('[data-ring="outline"]')!;
    expect(path.dataset.contextUnion).toBe('true');
    expect(ringRect()?.width).toBe(892);
    stubRect(element, { left: 484, top: 0, width: 440, height: 300 });
    await paint({ sourceId: 'a', element, side: 'right' });
    expect(ringRect()?.width).toBe(932);
    const original = path.getAttribute('d');
    stubRect(element, { left: 0, top: 584, width: 400, height: 300 });
    await paint({ sourceId: 'a', element, side: 'bottom' });
    expect(path.getAttribute('d')).toBe(original);
    await frame(30);
    expect(ringRect()!.height).toBeGreaterThan(608);
    expect(ringRect()!.height).toBeLessThan(892);
    expect(path.getAttribute('d')).not.toBe(original);
    const midMove = ringRect();
    await act(async () => root.render(harness('command')));
    await paint(null);
    expect(ringRect()).toEqual(midMove);
    await frame(30);
    expect(ringRect()!.height).toBeGreaterThan(608);
    expect(ringRect()!.height).toBeLessThan(midMove!.height);
    await frame(220);
    expect(path.dataset.contextUnion).toBe('false');
    expect(ringRect()?.width).toBe(508);
    expect(path.getAttribute('stroke-dasharray')).toBeTruthy();
  } finally { source.remove(); element.remove(); }
});
