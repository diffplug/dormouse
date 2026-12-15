/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceMotion, collapseWorkspace, restoreWorkspaceMotion, workspaceInTravel, workspaceIsCollapsed, workspaceRevealMask } from './workspace-motion';
import { LATH_EASING, LATH_MOTION_MS } from '../lib/lath/animator';
import { cfg } from '../cfg';
import { MOTION_MS } from './design';

let wall: HTMLDivElement;
let tab: HTMLDivElement;
let motion: ReturnType<typeof createWorkspaceMotion>;
let now: number;
let callbacks: Map<number, FrameRequestCallback>;
let nextId: number;
const animated = cfg.layout.animate;
/** The tab's centre (150, 20) from the Wall's corner (0, 40), and the distance
 *  from it to the Wall's farthest corner (1000, 640). */
const ORIGIN = { x: 150, y: -20 };
const REACH = Math.hypot(1000 - ORIGIN.x, 600 - ORIGIN.y);

/** The circle a reveal mask draws: centre, solid core, and outer edge. */
function circle(mask: string) {
  const match = /circle at (\S+)px (\S+)px, (?:#000|rgb\(0, 0, 0\)) (\S+)px, transparent (\S+)px/.exec(mask);
  if (!match) throw new Error(`not a reveal: ${mask}`);
  const [x, y, solid, edge] = match.slice(1).map(Number);
  return { x, y, solid, edge };
}

function frame(ms: number) {
  now += ms;
  const pending = [...callbacks.values()];
  callbacks.clear();
  pending.forEach(callback => callback(now));
}

beforeEach(() => {
  vi.useFakeTimers();
  now = 0;
  nextId = 0;
  callbacks = new Map();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.set(++nextId, callback);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  cfg.layout.animate = true;
  wall = document.createElement('div');
  wall.dataset.workspaceShown = 'true';
  wall.getBoundingClientRect = () => ({ left: 0, top: 40, width: 1000, height: 600 }) as DOMRect;
  tab = document.createElement('div');
  tab.dataset.workspaceTab = 'ws-a';
  tab.getBoundingClientRect = () => ({ left: 100, top: 8, width: 100, height: 24 }) as DOMRect;
  document.body.append(wall, tab);
  motion = createWorkspaceMotion(wall, 'ws-a');
});

afterEach(() => {
  motion.dispose();
  wall.remove();
  tab.remove();
  cfg.layout.animate = animated;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('workspace motion', () => {
  it('is in travel exactly while its Wall is presented away from its grid box', () => {
    expect(workspaceInTravel('ws-a')).toBe(false);
    motion.expand();
    expect(workspaceInTravel('ws-a')).toBe(true);
    frame(LATH_MOTION_MS / 2);
    expect(workspaceInTravel('ws-a')).toBe(true);
    frame(LATH_MOTION_MS / 2);
    expect(workspaceInTravel('ws-a')).toBe(false);
    void motion.collapse();
    frame(LATH_MOTION_MS);
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    expect(workspaceInTravel('ws-a')).toBe(true);
    expect(workspaceInTravel('ws-other')).toBe(false);
  });

  it('enters in place, with no travel, where it is told to: the sidebar main uncovers', () => {
    wall.dataset.workspaceInPlace = 'true';
    motion.expand();
    expect(workspaceInTravel('ws-a')).toBe(false);
    expect(wall.style.transform).toBe('');
    expect(wall.style.opacity).toBe('');
  });

  it('expands from its tab with pane timing/easing, without changing layout dimensions', () => {
    motion.expand();
    // A uniform scale about the tab's centre, never one that stretches text.
    expect(wall.style.transformOrigin).toBe('150px -20px');
    expect(wall.style.transform).toBe('scale(0.9)');
    expect(wall.style.opacity).toBe('0');
    frame(LATH_MOTION_MS / 2);
    expect(Number(wall.style.opacity)).toBeCloseTo(LATH_EASING(0.5));
    expect(wall.style.width).toBe('');
    expect(wall.style.height).toBe('');
    frame(LATH_MOTION_MS / 2);
    expect(wall.style.transform).toBe('');
    expect(wall.style.opacity).toBe('');
  });

  it('reveals the Wall with a soft circle growing out of its tab, gone at rest', () => {
    motion.expand();
    const start = circle(wall.style.maskImage);
    expect(start).toMatchObject(ORIGIN);
    // Nothing shows at the tab yet: the soft edge itself starts there.
    expect(start.edge).toBe(0);
    expect(start.solid).toBeLessThan(0);
    frame(40);
    const middle = circle(wall.style.maskImage);
    expect(middle.solid).toBeGreaterThan(0);
    expect(middle.edge).toBeGreaterThan(middle.solid);
    expect(middle.edge).toBeLessThan(REACH);
    frame(LATH_MOTION_MS - 40);
    expect(wall.style.maskImage).toBe('');
  });

  it('enters whole, never masked, when its tab cannot be measured', () => {
    tab.remove();
    motion.expand();
    expect(wall.style.maskImage).toBe('');
    expect(wall.style.opacity).toBe('');
    expect(callbacks.size).toBe(0);
  });

  it('reveals the selection ring with the Wall, from the tab as the Wall scales about it', () => {
    expect(workspaceRevealMask('ws-a', 0, 0)).toBe('');
    motion.expand();
    frame(40);
    const own = circle(wall.style.maskImage);
    const scale = Number(/scale\((.+)\)/.exec(wall.style.transform)![1]);
    // A ring with its corner at (400, 300) in the viewport, where the tab's centre is (150, 20).
    const ring = circle(workspaceRevealMask('ws-a', 400, 300));
    expect(ring.x).toBe(150 - 400);
    expect(ring.y).toBe(20 - 300);
    expect(ring.solid).toBeCloseTo(own.solid * scale, 1);
    expect(ring.edge).toBeCloseTo(own.edge * scale, 1);
    frame(LATH_MOTION_MS - 40);
    expect(workspaceRevealMask('ws-a', 400, 300)).toBe('');
    expect(workspaceRevealMask('ws-other', 400, 300)).toBe('');
  });

  it('dims the outgoing Wall on the house curve to half opacity before releasing its rendering', () => {
    const visibility = vi.fn();
    motion.dispose();
    motion = createWorkspaceMotion(wall, 'ws-a', visibility);
    motion.expand();
    frame(LATH_MOTION_MS);
    visibility.mockClear();
    motion.fade();
    frame(LATH_MOTION_MS / 2);
    expect(wall.style.transform).toBe('');
    expect(Number(wall.style.opacity)).toBeCloseTo(1 - 0.5 * LATH_EASING(0.5));
    expect(visibility).not.toHaveBeenCalled();
    frame(LATH_MOTION_MS / 2);
    expect(visibility).toHaveBeenCalledWith(false);
    expect(wall.style.opacity).toBe('0.5');
  });

  it('reverses a rapid switch without jumping or hiding the reactivated Wall', () => {
    const visibility = vi.fn();
    motion.dispose();
    motion = createWorkspaceMotion(wall, 'ws-a', visibility);
    motion.expand();
    frame(100);
    motion.fade();
    frame(50);
    const displayed = { transform: wall.style.transform, opacity: wall.style.opacity };
    // The active tab grows to fit its close button on reactivation.
    tab.getBoundingClientRect = () => ({ left: 110, top: 8, width: 120, height: 24 }) as DOMRect;
    visibility.mockClear();
    motion.expand();
    expect({ transform: wall.style.transform, opacity: wall.style.opacity }).toEqual(displayed);
    frame(LATH_MOTION_MS);
    expect(wall.style.transform).toBe('');
    expect(wall.style.opacity).toBe('');
    expect(visibility).not.toHaveBeenCalledWith(false);
  });

  it('releases a fade without frames and cancels its completion on disposal', async () => {
    const visibility = vi.fn();
    motion.dispose();
    motion = createWorkspaceMotion(wall, 'ws-a', visibility);
    motion.expand();
    frame(LATH_MOTION_MS);
    motion.fade();
    await vi.advanceTimersByTimeAsync(LATH_MOTION_MS);
    expect(visibility).toHaveBeenLastCalledWith(false);
    motion.expand();
    frame(LATH_MOTION_MS);
    motion.fade();
    visibility.mockClear();
    motion.dispose();
    await vi.advanceTimersByTimeAsync(LATH_MOTION_MS);
    expect(visibility).not.toHaveBeenCalled();
    expect(callbacks.size).toBe(0);
  });

  it('holds the collapsed workspace until removal and can expand after a refusal', async () => {
    const finished = vi.fn();
    const pending = collapseWorkspace('ws-a').then(finished);
    frame(LATH_MOTION_MS / 2);
    expect(finished).not.toHaveBeenCalled();
    expect(workspaceIsCollapsed('ws-a')).toBe(false);
    frame(LATH_MOTION_MS / 2);
    await pending;
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    expect(wall.style.transform).toBe('scale(0.9)');
    expect(wall.style.opacity).toBe('0');
    restoreWorkspaceMotion('ws-a');
    frame(LATH_MOTION_MS);
    expect(workspaceIsCollapsed('ws-a')).toBe(false);
    expect(wall.style.transform).toBe('');
  });

  it('reverses an expansion from the frame on screen, over only the distance it came', async () => {
    motion.expand();
    frame(30);
    const visible = wall.style.transform;
    const pending = motion.collapse();
    expect(wall.style.transform).toBe(visible);
    frame(LATH_MOTION_MS * LATH_EASING(30 / LATH_MOTION_MS) + 1);
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    await pending;
  });

  it.each(['hidden', 'fading'] as const)('keeps an inactive %s Workspace hidden after a refused close, then expands on activation', async (state) => {
    const visibility = vi.fn();
    motion.dispose();
    motion = createWorkspaceMotion(wall, 'ws-a', visibility);
    if (state === 'fading') {
      motion.expand();
      frame(LATH_MOTION_MS);
      motion.fade();
      frame(100);
    }
    wall.dataset.workspaceShown = 'false';
    await motion.collapse();
    visibility.mockClear();
    restoreWorkspaceMotion('ws-a');
    expect(visibility).not.toHaveBeenCalledWith(true);
    expect(visibility).toHaveBeenLastCalledWith(false);
    expect(workspaceIsCollapsed('ws-a')).toBe(false);
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    wall.dataset.workspaceShown = 'true';
    motion.expand();
    expect(wall.style.opacity).toBe('0');
    expect(wall.style.transform).toBe('scale(0.9)');
    frame(LATH_MOTION_MS);
    expect(wall.style.opacity).toBe('');
    expect(visibility).toHaveBeenLastCalledWith(true);
  });

  it('finishes a departure when a background window stops painting frames', async () => {
    const pending = motion.collapse();
    await vi.advanceTimersByTimeAsync(LATH_MOTION_MS);
    await pending;
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    expect(callbacks.size).toBe(0);
  });

  it('does not reopen a departing workspace when it is selected again', async () => {
    const pending = motion.collapse();
    frame(100);
    motion.hide();
    await pending;
    motion.expand();
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    expect(wall.style.opacity).toBe('0');
  });

  it('crossfades in place under reduced motion, never scaling or wiping', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }) as MediaQueryList);
    const visibility = vi.fn();
    motion.dispose();
    motion = createWorkspaceMotion(wall, 'ws-a', visibility);
    motion.expand();
    expect(wall.style.transform).toBe('');
    expect(wall.style.opacity).toBe('0');
    frame(MOTION_MS.fast / 2);
    expect(wall.style.transform).toBe('');
    expect(wall.style.maskImage).toBe('');
    expect(workspaceRevealMask('ws-a', 0, 0)).toBe('');
    expect(Number(wall.style.opacity)).toBeCloseTo(LATH_EASING(0.5));
    frame(MOTION_MS.fast / 2);
    expect(wall.style.opacity).toBe('');
    motion.fade();
    frame(MOTION_MS.fast);
    expect(wall.style.opacity).toBe('0.5');
    expect(visibility).toHaveBeenLastCalledWith(false);
    const pending = motion.collapse();
    frame(MOTION_MS.fast / 2);
    expect(wall.style.transform).toBe('');
    frame(MOTION_MS.fast / 2);
    await pending;
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    expect(wall.style.opacity).toBe('0');
  });

  it('snaps with disabled motion and removes pending callbacks on disposal', async () => {
    cfg.layout.animate = false;
    motion.expand();
    expect(wall.style.transform).toBe('');
    await motion.collapse();
    expect(workspaceIsCollapsed('ws-a')).toBe(true);
    cfg.layout.animate = true;
    restoreWorkspaceMotion('ws-a');
    motion.dispose();
    expect(callbacks.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(workspaceIsCollapsed('ws-a')).toBe(false);
  });
});
