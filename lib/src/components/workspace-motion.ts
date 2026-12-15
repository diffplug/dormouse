import { LATH_EASING, LATH_MOTION_MS } from '../lib/lath/animator';
import { motionIsInstant, prefersReducedMotion } from '../lib/ui-geometry';
import { cfg } from '../cfg';
import { MOTION_MS } from './design';
import { workspaceTabElement } from './workspace-tab-elements';

/** The Wall's scale at its tab: uniform and near full size, so text never
 *  stretches; opacity and the reveal carry the rest of the entrance. */
const START_SCALE = 0.9;
/** The reveal's soft edge, as a share of its reach. */
const FEATHER = 0.25;

const controllers = new Map<string, ReturnType<typeof createWorkspaceMotion>>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());

export function subscribeWorkspaceMotionFrames(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function collapseWorkspace(id: string): Promise<void> {
  return controllers.get(id)?.collapse() ?? Promise.resolve();
}

export function restoreWorkspaceMotion(id: string): void {
  controllers.get(id)?.expand(true);
}

export function workspaceIsCollapsed(id: string): boolean {
  return controllers.get(id)?.collapsed() ?? false;
}

/** True while the Workspace's Wall is presented away from its grid box:
 *  travelling to or from its tab, or collapsed onto it. */
export function workspaceInTravel(id: string): boolean {
  return controllers.get(id)?.inTravel() ?? false;
}

/** The mask revealing the Workspace's Wall, for what is drawn over the Wall
 *  from outside its subtree (the selection ring) with its corner at the
 *  viewport's `left`, `top`; '' while the Wall is not being revealed. */
export function workspaceRevealMask(id: string, left: number, top: number): string {
  return controllers.get(id)?.revealMask(left, top) ?? '';
}

/** Presentation only: the grid box stays full-size, so terminals never fit to
 * intermediate dimensions. The ring lives outside this transformed subtree. */
export function createWorkspaceMotion(element: HTMLElement, id: string, onVisibilityChange: (visible: boolean) => void = () => {}) {
  let progress = 1;
  let alpha = 1;
  let visible = false;
  const setVisible = (next: boolean) => {
    visible = next;
    onVisibilityChange(next);
  };
  let raf: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let complete: (() => void) | undefined;
  let departing = false;
  /** Reduced motion: the Wall crossfades in place, never scaling. */
  let still = false;
  /** The tab's centre, where the Wall grows out of, in the Wall's own
   *  coordinates and the viewport's, and its distance to the Wall's farthest corner. */
  let origin = { x: 0, y: 0, viewX: 0, viewY: 0, reach: 0 };

  const scale = () => START_SCALE + (1 - START_SCALE) * progress;
  /** A soft-edged circle out of the tab, centred at `x`, `y` in the masked
   *  element's own coordinates: its solid core reaches the farthest corner at
   *  progress 1, and squaring progress spreads its sweep past the fade's
   *  front-loaded ease-out, so the direction reads. */
  const reveal = (x: number, y: number, size = 1) => {
    const edge = origin.reach * FEATHER;
    const solid = (origin.reach + edge) * progress ** 2 - edge;
    return `radial-gradient(circle at ${x}px ${y}px, #000 ${solid * size}px, transparent ${(solid + edge) * size}px)`;
  };
  const paint = () => {
    if (progress === 1 || still) {
      element.style.transform = '';
      element.style.transformOrigin = '';
      element.style.maskImage = '';
    } else {
      element.style.transformOrigin = `${origin.x}px ${origin.y}px`;
      element.style.transform = `scale(${scale()})`;
      element.style.maskImage = reveal(origin.x, origin.y);
    }
    element.style.opacity = progress * alpha === 1 ? '' : String(progress * alpha);
    element.style.pointerEvents = departing ? 'none' : '';
    notify();
  };
  const cancel = () => {
    if (raf !== null) cancelAnimationFrame(raf);
    raf = null;
    clearTimeout(timer);
    complete?.();
    complete = undefined;
  };
  const measure = () => {
    // Temporarily remove our own transform to measure the stable layout box.
    const transform = element.style.transform;
    element.style.transform = '';
    const rect = element.getBoundingClientRect();
    // The tab sits outside this subtree: read it under the same layout flush.
    const tab = workspaceTabElement(id)?.getBoundingClientRect();
    element.style.transform = transform;
    if (!tab || tab.width <= 0 || tab.height <= 0 || rect.width <= 0 || rect.height <= 0) return false;
    const viewX = tab.left + tab.width / 2;
    const viewY = tab.top + tab.height / 2;
    const x = viewX - rect.left;
    const y = viewY - rect.top;
    origin = { x, y, viewX, viewY, reach: Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y)) };
    return true;
  };
  const animate = (to: number, toAlpha = 1, onFinish?: () => void): Promise<void> => {
    cancel();
    // Keep the same origin when reversing a partial transform: tab widths can
    // change on activation, but the frame already on screen must not jump.
    // Measuring forces layout, so it runs last, only when a tween will start.
    const measurable = () => (progress > 0 && progress < 1) || measure();
    // Reduced motion keeps the switch's crossfade and drops its travel.
    still = cfg.layout.animate && prefersReducedMotion();
    if ((motionIsInstant() && !still) || (progress === to && alpha === toAlpha) || (!still && !measurable())) {
      progress = to;
      alpha = toAlpha;
      paint();
      onFinish?.();
      return Promise.resolve();
    }
    const from = progress;
    const fromAlpha = alpha;
    // Only the distance left: a reversal runs back from where it is. Alpha's
    // whole travel is 1 ↔ 0.5, so it counts double.
    const duration = (still ? MOTION_MS.fast : LATH_MOTION_MS) * Math.max(Math.abs(to - from), Math.abs(toAlpha - fromAlpha) * 2);
    const start = performance.now();
    paint();
    return new Promise(resolve => {
      complete = resolve;
      const finish = () => {
        progress = to;
        alpha = toAlpha;
        paint();
        cancel();
        onFinish?.();
      };
      const tick = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - start) / duration));
        const eased = LATH_EASING(t);
        progress = from + (to - from) * eased;
        alpha = fromAlpha + (toAlpha - fromAlpha) * eased;
        paint();
        if (t === 1) finish();
        else raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      // A backgrounded window can stop rAF; a close/transfer must still finish.
      timer = setTimeout(finish, duration);
    });
  };
  const motion = {
    expand(restore = false) {
      // Switching away and back must not undo an accepted close or transfer.
      if (departing && !restore) return;
      departing = false;
      // A refused background close must not reveal the Wall or leave a
      // cancelled outgoing fade visible. Showing it again owns the expand.
      if (restore && element.dataset.workspaceShown !== 'true') {
        motion.hide();
        return;
      }
      // `data-workspace-in-place`: enter where it stands, at full size, not
      // from its tab: the sidebar, which main's edge uncovers as it slides.
      if (!visible && raf === null) { progress = element.dataset.workspaceInPlace ? 1 : 0; alpha = 1; }
      setVisible(true);
      void animate(1);
    },
    collapse() {
      departing = true;
      if (element.dataset.workspaceShown !== 'true') {
        cancel();
        progress = 0;
        paint();
        return Promise.resolve();
      }
      return animate(0);
    },
    collapsed: () => departing && progress === 0,
    inTravel: () => progress !== 1,
    // Scaling about the tab leaves its centre fixed in the viewport and scales
    // the circle's radius with the Wall.
    revealMask: (left: number, top: number) => progress === 1 || still ? '' : reveal(origin.viewX - left, origin.viewY - top, scale()),
    fade() {
      if (!visible || departing) { motion.hide(); return; }
      // Keep half its opacity until the incoming Wall fully covers it.
      void animate(progress, 0.5, () => setVisible(false));
    },
    hide() {
      cancel();
      progress = departing ? 0 : 1;
      alpha = 1;
      setVisible(false);
      paint();
    },
    dispose() {
      cancel();
      if (controllers.get(id) === motion) controllers.delete(id);
    },
  };
  controllers.set(id, motion);
  return motion;
}
