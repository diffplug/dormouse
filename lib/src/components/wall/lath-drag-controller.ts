// One imperative pane/Door gesture owner per LathHost mount; both paths share the
// threshold, live-tree hit test, slide anchoring, cancel, and preview machinery.

import type { SurfaceWorkspaceDrag } from './surface-workspace-drag';
import type { MutableRefObject, RefObject } from 'react';
import { type Rect, rectKey } from '../../lib/lath/model';
import type { DropTarget } from '../../lib/lath/ops';
import { type DropCandidate, hitTest } from '../../lib/lath/hit-test';
import { type LathWallSnapshot, LATH_LAYOUT_OPTS } from './lath-wall-store';
import { DRAG_THRESHOLD_PX } from '../design';
import { shieldFrames } from '../../lib/frame-shield';
import { subscribeDragCancel } from '../../lib/drag-cancel';

/** Opacity applied to the dragged leaf while its drop preview floats elsewhere. */
const DRAG_DIM = 0.6;
/** A pause this long on an edge anchors a slide. Without the pause, sweeping a header
 *  along the row of headers (every pane's top band) would stretch a group from the
 *  dragged pane instead of naming one pane at a time. */
export const SLIDE_ARM_MS = 300;

export type DragPreview = {
  rect: Rect;
  scopeRect: Rect | null;
  /** For a swap, where the hovered pane goes: the dragged pane's slot. */
  swapRect: Rect | null;
  /** "swap", or the scope's label once a slide is anchored or it spans several panes. */
  badge: string | null;
};

/** A live pane / Door drag session. Each frame hit-tests against the *live* store
 *  tree (read fresh, so a background `dor split`/`dor kill` commit mid-drag is
 *  reflected); a pause on an edge anchors a slide that widens the drop scope. */
type PaneDragState = {
  /** The dragged leaf (internal) or the Door being dragged in (external). */
  id: string;
  external: boolean;
  /** The pressing pointer, or null when the press carried none: only its moves,
   *  release, and cancel drive the drag, so a second finger or pen cannot finish it. */
  pointerId: number | null;
  /** Crossed the drag threshold. Both internal and external drags start INACTIVE and
   *  apply the same threshold before activating. */
  active: boolean;
  startX: number;
  startY: number;
  candidate: DropCandidate | null;
  /** Wall-coordinate point where the current slide began, or null before a pause. */
  anchor: { x: number; y: number } | null;
  armTimer: ReturnType<typeof setTimeout> | null;
  lastX: number;
  lastY: number;
  rafId: number | null;
};

/** Stable methods for the one pane/Door drag session. Built once per LathHost mount
 *  (a `useRef` factory), so the window handlers keep the same identity for the whole
 *  gesture and nothing re-subscribes on a Wall re-render. */
export type DragController = {
  /** Begin an internal pane drag from a header press. Starts INACTIVE — the threshold
   *  gate runs in `onMove`, so a sub-threshold press keeps its click behavior. */
  beginInternal(id: string, clientX: number, clientY: number, pointerId?: number): void;
  /** Begin an external Door drag from its baseboard press. Also starts INACTIVE and
   *  applies the same threshold before activating. */
  beginExternal(id: string, startX: number, startY: number, pointerId?: number): void;
  /** The Wall cleared `externalDrag` (drop handled elsewhere / teardown) — stop any
   *  in-flight external drag cleanly. */
  endExternal(): void;
  /** Whether a pane/Door drag currently owns the pointer (the sash-drag guard). */
  hasDrag(): boolean;
  /** Another Wall's pane or Door drag is over this one at client `point`:
   *  preview its drop here and answer the target, or clear (`null`). Hit-tested
   *  as a Door drag in, so no swap; a zoomed leaf takes none. */
  hoverForeign(point: { x: number; y: number } | null): DropTarget | null;
  /** Compose drag dimming with the animator's opacity on every paint. */
  opacityFor(id: string, opacity: number): number;
  /** Unmount teardown: detach the window listeners and cancel any pending frame. */
  dispose(): void;
};

/** The mutable prop/snapshot surface the controller reads through, plus the stable
 *  React refs/setters it drives. All identities are stable across renders. */
export type DragControllerDeps = {
  latestRef: MutableRefObject<{
    workspaceDrag?: SurfaceWorkspaceDrag;
    onDragStart?: (id: string) => void;
    onProposeMove?: (id: string, target: DropTarget) => void;
    onProposeMinimize?: (id: string) => void;
    onExternalDrop?: (target: DropTarget | null) => void;
  }>;
  /** Read the store directly: React may not have rendered a synchronous commit yet. */
  getSnapshot: () => LathWallSnapshot;
  containerRef: RefObject<HTMLDivElement | null>;
  rectRef: MutableRefObject<Rect>;
  leafElsRef: MutableRefObject<Map<string, HTMLDivElement>>;
  /** Sash-drag session — the pane drag never starts while one is live. Read-only
   *  here; the session's shape is LathHost's own concern. */
  sashDragRef: { readonly current: object | null };
  setDragPreview: (preview: DragPreview | null) => void;
  suppressNextClickRef: MutableRefObject<boolean>;
};

export function createDragController(deps: DragControllerDeps): DragController {
  // The live drag session (mutated in place by the window handlers).
  let drag: PaneDragState | null = null;
  let releaseShield: (() => void) | null = null;
  let unsubscribeCancel: (() => void) | null = null;
  // The last preview rect published to React state (`x,y,w,h`); a frame that lands in
  // the same band skips the redundant setState (and its forced re-layout).
  let lastPreviewKey = '';

  const publishPreview = (candidate: DropCandidate | null): void => {
    if (candidate === null) {
      if (lastPreviewKey !== '') {
        lastPreviewKey = '';
        deps.setDragPreview(null);
      }
      return;
    }
    const { target } = candidate;
    const anchored = !!drag?.anchor;
    let badge: string | null = target.kind === 'swap' ? '⇄ swap' : null;
    if (target.kind === 'edge' && (anchored || candidate.scopeLeafCount > 1)) {
      badge = target.path.length === 0 && !target.range ? 'whole layout'
        : candidate.scopeLeafCount === 1 ? 'one pane' : candidate.scopeLeafCount + ' panes';
      if (anchored && candidate.canWiden) badge += ' \u00b7 slide along the edge to widen';
    }
    const preview: DragPreview = {
      rect: candidate.previewRect,
      scopeRect: target.kind === 'edge' ? candidate.scopeRect : null,
      swapRect: candidate.swapRect ?? null,
      badge,
    };
    const key = [rectKey(preview.rect), preview.scopeRect && rectKey(preview.scopeRect), preview.swapRect && rectKey(preview.swapRect), preview.badge].join('|');
    if (key === lastPreviewKey) return;
    lastPreviewKey = key;
    deps.setDragPreview(preview);
  };

  const detach = (): void => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    unsubscribeCancel?.();
    unsubscribeCancel = null;
    releaseShield?.();
    releaseShield = null;
    if (drag?.rafId != null) {
      cancelAnimationFrame(drag.rafId);
      drag.rafId = null;
    }
    if (drag?.armTimer != null) {
      clearTimeout(drag.armTimer);
      drag.armTimer = null;
    }
  };

  /** Open an INACTIVE session from the press and take the window listeners. */
  const start = (id: string, external: boolean, x: number, y: number, pointerId: number | undefined): void => {
    drag = {
      id, external, pointerId: pointerId ?? null, active: false, startX: x, startY: y,
      candidate: null, anchor: null, armTimer: null, lastX: x, lastY: y, rafId: null,
    };
    attach();
  };

  const attach = (): void => {
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    unsubscribeCancel = subscribeDragCancel(() => finish(false));
    // From the press, not the threshold: a pane's iframe starts right under its
    // header, so the pointer can reach it before the window sees the drag start,
    // and the frame would then take the moves and the release.
    releaseShield = shieldFrames();
  };

  const runHitTest = (): void => {
    const d = drag;
    if (!d || !d.active) return;
    if (deps.latestRef.current.workspaceDrag?.hover(d.id, d.lastX, d.lastY)) {
      clearHit(d); return;
    }
    const containerEl = deps.containerRef.current;
    if (!containerEl) return;
    const cr = containerEl.getBoundingClientRect();
    // An internal drag below the wall is the baseboard minimize zone — no drop
    // candidates (the minimize is decided at `finish` from the pointer position). A Door
    // dropped there just cancels (dragged back down it stays a Door), so external skips it.
    if (!d.external && d.lastY > cr.bottom) {
      clearHit(d);
      return;
    }
    const point = { x: d.lastX - cr.left, y: d.lastY - cr.top };
    // Hit-test the LIVE store tree so a background `dor split`/`dor kill` commit
    // mid-drag is reflected in the very next frame.
    const hit = hitTest(deps.getSnapshot().tree, deps.rectRef.current, point, d.external ? null : d.id, LATH_LAYOUT_OPTS, d.anchor);
    if (!hit.anchored) d.anchor = null; // left the slide's line
    d.candidate = hit.candidate;
    publishPreview(hit.candidate);
  };

  const clearHit = (d: PaneDragState): void => {
    d.candidate = null;
    d.anchor = null;
    publishPreview(null);
  };

  // A pause on an edge drop anchors a slide there; a pause mid-slide keeps the anchor.
  // A rejected drop never anchors: every pane drag starts in its own header's band.
  const arm = (): void => {
    const d = drag;
    if (!d) return;
    d.armTimer = null;
    const containerEl = deps.containerRef.current;
    if (!d.active || d.anchor || d.candidate?.target.kind !== 'edge' || !containerEl) return;
    const cr = containerEl.getBoundingClientRect();
    d.anchor = { x: d.lastX - cr.left, y: d.lastY - cr.top };
    runHitTest();
  };

  const scheduleHitTest = (): void => {
    const d = drag;
    if (!d || d.rafId !== null) return;
    d.rafId = requestAnimationFrame(() => {
      if (!drag) return;
      drag.rafId = null;
      runHitTest();
    });
  };

  const finish = (commit: boolean): void => {
    const d = drag;
    detach();
    drag = null;
    publishPreview(null);
    if (!d) return;
    if (!d.external) {
      const el = deps.leafElsRef.current.get(d.id);
      if (el) el.style.opacity = ''; // un-dim (the move commit tweens it into place)
    }
    deps.latestRef.current.workspaceDrag?.end();
    if (!d.active) {
      // Sub-threshold press: the click behavior stands (a Door click-reattaches; a
      // header selects). An external press that never became a drag still tells the Wall
      // to drop its transient door-drag state; no click suppression, so the Door's own
      // click still fires.
      if (d.external) deps.latestRef.current.onExternalDrop?.(null);
      return;
    }
    // A real drag happened → swallow the click the browser fires on pointerup so a drop
    // over a header/button/door does not also fire its click.
    deps.suppressNextClickRef.current = true;
    setTimeout(() => {
      deps.suppressNextClickRef.current = false;
    }, 0);
    const chosen = d.candidate;
    // Escape, or a release the Workspace strip took: a Door goes back.
    if (!commit || deps.latestRef.current.workspaceDrag?.drop(d.id, d.lastX, d.lastY)) {
      if (d.external) deps.latestRef.current.onExternalDrop?.(null);
      return;
    }
    if (d.external) {
      deps.latestRef.current.onExternalDrop?.(chosen ? chosen.target : null);
      return;
    }
    // Internal: a release below the wall minimizes (derived here from the last pointer
    // position); otherwise commit the chosen move.
    const cr = deps.containerRef.current?.getBoundingClientRect();
    if (cr && d.lastY > cr.bottom) {
      deps.latestRef.current.onProposeMinimize?.(d.id);
      return;
    }
    if (chosen) deps.latestRef.current.onProposeMove?.(d.id, chosen.target);
  };

  const isOtherPointer = (e: PointerEvent): boolean =>
    drag !== null && drag.pointerId !== null && e.pointerId !== drag.pointerId;

  function onMove(e: PointerEvent): void {
    const d = drag;
    if (!d || isOtherPointer(e)) return;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    if (!d.active) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD_PX) return;
      d.active = true;
      if (!d.external) {
        deps.latestRef.current.onDragStart?.(d.id); // Wall applies its selection policy
        const el = deps.leafElsRef.current.get(d.id);
        if (el) el.style.opacity = String(DRAG_DIM);
      }
    }
    scheduleHitTest();
    if (d.armTimer !== null) clearTimeout(d.armTimer);
    d.armTimer = setTimeout(arm, SLIDE_ARM_MS);
  }

  function onCancel(e: PointerEvent): void {
    if (!isOtherPointer(e)) finish(false);
  }

  function onUp(e: PointerEvent): void {
    if (isOtherPointer(e)) return;
    if (drag) { drag.lastX = e.clientX; drag.lastY = e.clientY; }
    // A release can beat the queued rAF (or follow a background tree commit).
    // Resolve once synchronously so the proposal uses the latest pointer and tree.
    runHitTest();
    finish(true);
  }

  return {
    beginInternal(id, clientX, clientY, pointerId) {
      // One drag at a time; never during a sash drag or while a leaf is zoomed.
      if (drag || deps.sashDragRef.current) return;
      if (deps.getSnapshot().zoomedId !== null) return;
      start(id, false, clientX, clientY, pointerId);
    },
    beginExternal(id, startX, startY, pointerId) {
      if (drag) return;
      // A zoomed leaf hides the layout a Door would drop into, so no drag starts,
      // as for a pane; the Wall still clears its transient Door drag.
      if (deps.getSnapshot().zoomedId !== null) {
        deps.latestRef.current.onExternalDrop?.(null);
        return;
      }
      start(id, true, startX, startY, pointerId);
    },
    endExternal() {
      if (drag?.external) {
        detach();
        drag = null;
        deps.latestRef.current.workspaceDrag?.end();
        publishPreview(null);
      }
    },
    hasDrag() {
      return drag !== null;
    },
    hoverForeign(point) {
      const snapshot = deps.getSnapshot();
      const cr = deps.containerRef.current?.getBoundingClientRect();
      const candidate = point && cr && snapshot.zoomedId === null
        ? hitTest(snapshot.tree, deps.rectRef.current, { x: point.x - cr.left, y: point.y - cr.top }, null, LATH_LAYOUT_OPTS).candidate
        : null;
      publishPreview(candidate);
      return candidate?.target ?? null;
    },
    opacityFor(id, opacity) {
      return drag?.active && !drag.external && drag.id === id ? opacity * DRAG_DIM : opacity;
    },
    dispose() {
      finish(false);
    },
  };
}
