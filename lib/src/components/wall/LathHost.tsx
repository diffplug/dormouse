// Lath's HTML adapter. Leaves use stable id-sorted DOM order and geometric
// positioning only; gestures surface as proposals and never activate/focus.
// See docs/specs/tiling-engine.md → "The HTML adapter (LathHost)".

import type { SurfaceWorkspaceDrag } from './surface-workspace-drag';
import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { type LathTree, type Rect, leaves } from '../../lib/lath/model';
import { layout, sashes } from '../../lib/lath/layout';
import { LATH_LAYER_DYING, LATH_LAYER_ELEVATED, LATH_LAYER_TILED } from '../../lib/lath/animator';
import { type DropTarget, resize } from '../../lib/lath/ops';
import { useFocusRingColor } from '../../lib/themes/use-focus-ring-color';
import { ELEVATED_PANE_SHADOW, PANE_HEADER_HEIGHT_PX, SASH_HIT_PX } from '../design';
import type { PaneProps } from './pane-props';
import { type LeafMeta, LATH_LAYOUT_OPTS } from './lath-wall-store';
import { nowMs, type LathWallEngine } from './lath-wall-engine';
import { type DragController, type DragPreview, createDragController } from './lath-drag-controller';
import { shieldFrames } from '../../lib/frame-shield';
import { isEditableTarget, isTerminalInputProxy } from '../../lib/dom';
import { subscribeDragCancel } from '../../lib/drag-cancel';
import { LathDropPreview } from './LathDropPreview';
import { TerminalPanel } from './TerminalPanel';
import { BrowserPanel } from './BrowserPanel';
import { ToolPanel } from './ToolPanel';
import { isPreviewSlotParams, isToolParams } from './browser-surface';
import { ToolPaneHeader } from './ToolPaneHeader';
import { TerminalPaneHeader } from './TerminalPaneHeader';
import { SurfacePaneHeader } from './SurfacePaneHeader';
import { AlertRingIndicator } from './AlertRingIndicator';
import { TerminalContextOverlay } from './TerminalContextOverlay';
import type { ContextSide } from './terminal-context-placement';
import { LayoutFramesContext, TerminalContextContext, TerminalResizeContext } from './wall-context';
import { sidebarResizing, subscribeSidebarSettled } from '../SidebarDivider';

/** Leaf stacking bands (mapped from the animator's discrete `Frame.layer`). Tiled
 *  survivors sit at 0; a dying leaf fades above them (and above the z-30 sashes);
 *  the zoomed leaf is highest. */
const Z_TILED = 0;
const Z_DYING = 35;
const Z_ZOOMED = 40;
/** The drop-preview overlay floats above every tiled/dying leaf (a drag can't start
 *  while a leaf is zoomed, so it never competes with `Z_ZOOMED`). */
const Z_PREVIEW = 45;
/** Reveal half a pane header of tiled layout around an elevated zoomed pane: the thin
 *  perimeter plus the shadow read as "floating above the wall", not replacing it, so
 *  the user trusts unzoom to put everything back. */
export const LATH_ZOOM_MARGIN = PANE_HEADER_HEIGHT_PX / 2;
/** Soft app-chrome halo separates the elevated pane from tiled content below. */
export const LATH_ZOOM_SHADOW = ELEVATED_PANE_SHADOW;

const PANE_HEADER_STYLE: CSSProperties = {
  flex: `0 0 ${PANE_HEADER_HEIGHT_PX}px`,
  height: PANE_HEADER_HEIGHT_PX,
};

function zoomRect(rect: Rect): Rect {
  const inset = Math.min(LATH_ZOOM_MARGIN, rect.width / 2, rect.height / 2);
  return {
    x: rect.x + inset,
    y: rect.y + inset,
    width: Math.max(0, rect.width - inset * 2),
    height: Math.max(0, rect.height - inset * 2),
  };
}

function zIndexForLayer(layer: number): number {
  if (layer >= LATH_LAYER_ELEVATED) return Z_ZOOMED;
  if (layer >= LATH_LAYER_DYING) return Z_DYING;
  return Z_TILED;
}

/** Apply presentation-only zoom without touching the split tree beneath it. */
function presentationTargets(tree: LathTree, rect: Rect, zoomedId: string | null) {
  const targets = layout(tree, rect, LATH_LAYOUT_OPTS);
  const layers = new Map<string, number>();
  if (zoomedId && targets.has(zoomedId)) {
    targets.set(zoomedId, zoomRect(rect));
    layers.set(zoomedId, LATH_LAYER_ELEVATED);
  }
  return { targets, layers };
}

/** Test seam: swap the resolved body/tab/overlay components (keyed by component
 *  name) so jsdom tests never mount the real TerminalPane/xterm. */
export type LathComponentsOverride = {
  bodies?: Record<string, ComponentType<PaneProps>>;
  tabs?: Record<string, ComponentType<PaneProps>>;
  overlays?: Record<string, ComponentType<PaneProps>>;
};

// Body components keyed by `leafMeta.component`; `surface` headers to
// SurfacePaneHeader. Every browser surface resolves to the unified BrowserPanel.
const BODY_COMPONENTS: Record<string, ComponentType<PaneProps>> = {
  terminal: TerminalPanel,
  browser: BrowserPanel,
  // A tool is both, one Session deep; ToolPanel keeps each mounted and flips
  // visibility (docs/specs/dor-tool.md).
  tool: ToolPanel,
};
const TAB_COMPONENTS: Record<string, ComponentType<PaneProps>> = {
  terminal: TerminalPaneHeader,
  surface: SurfacePaneHeader,
  tool: ToolPaneHeader,
};

/** Alerts stay attached to their source leaf; context lives above the Wall. */
function TerminalLeafOverlay({ id }: PaneProps) {
  return <AlertRingIndicator sessionId={id} />;
}

// Whole-leaf overlays keyed by `leafMeta.component`: chrome spanning header *and*
// body, which neither the Body nor the Tab slot can cover. Keyed off the same
// metadata as those two so leaf content resolves one way, not one way plus a
// surface-kind branch in the render path.
const OVERLAY_COMPONENTS: Record<string, ComponentType<PaneProps>> = {
  terminal: TerminalLeafOverlay,
  // A tool has a PTY, so it rings like a terminal whichever half is forward.
  tool: TerminalLeafOverlay,
};

type DragState = {
  splitPath: number[];
  boundary: number;
  /** `'row'` split → the boundary is a vertical divider (col-resize). */
  dir: 'row' | 'col';
  startX: number;
  startY: number;
  /** The tree at drag start; every preview frame re-runs `resize` from it. */
  tree: LathTree;
  delta: number;
};

/** Stable per-id callbacks handed to each `LathLeaf`, cached so the memoized leaf
 *  never re-renders just because a parent commit minted a fresh closure. */
type LeafCallbacks = {
  registerEl: (el: HTMLDivElement | null) => void;
  onHeaderPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
};

/** A leaf's content: the header band atop a filling body. Memoized on its content
 *  identity (id / meta / parked / resolved components / the stable header-press
 *  handler), so a geometry-only frame — a sash-drag preview or a resize commit
 *  re-renders the positioned wrapper — never re-renders the header or body. Returned
 *  as a fragment so the header/body and the whole-leaf overlay stay direct children
 *  of `.lath-leaf`. `parked` is the one non-meta pane prop: a parked leaf stays
 *  mounted while showing nothing, so a body streaming pixels needs to know
 *  (docs/specs/tiling-engine.md → "Pane props contract"). */
const LathLeafContent = memo(function LathLeafContent({
  id,
  meta,
  parked,
  Body,
  Tab,
  Overlay,
  onHeaderPointerDown,
}: {
  id: string;
  meta: LeafMeta | undefined;
  parked: boolean;
  Body: ComponentType<PaneProps> | undefined;
  Tab: ComponentType<PaneProps> | undefined;
  Overlay: ComponentType<PaneProps> | undefined;
  /** Header-press → maybe a pane drag (threshold-gated in the drag controller). Stable. */
  onHeaderPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const paneProps: PaneProps = { id, title: meta?.title, params: meta?.params, parked };
  return (
    <>
      <div className="lath-leaf-header" style={PANE_HEADER_STYLE} onPointerDown={onHeaderPointerDown}>
        {Tab ? <Tab {...paneProps} /> : null}
      </div>
      <div className="lath-leaf-body">{Body ? <Body {...paneProps} /> : null}</div>
      {Overlay ? <Overlay {...paneProps} /> : null}
    </>
  );
});

/** One leaf div: the positioned wrapper (geometry only), wrapping the memoized
 *  `LathLeafContent`. Memoized so a store commit or a drag frame only re-renders the
 *  wrappers whose props actually changed. React writes the *target* geometry; while an
 *  animation is in flight LathHost imperatively overrides left/top/width/height/opacity
 *  on the registered div, so a re-render here can't snap a mid-tween leaf back to its
 *  resting rect. Inline styles carry ONLY dynamic values; the rest is `.lath-leaf` CSS. */
const LathLeaf = memo(function LathLeaf({
  id,
  meta,
  Body,
  Tab,
  Overlay,
  left,
  top,
  width,
  height,
  zIndex,
  hidden,
  parked,
  receded,
  registerEl,
  onHeaderPointerDown,
  onLeafFocused,
}: {
  id: string;
  meta: LeafMeta | undefined;
  Body: ComponentType<PaneProps> | undefined;
  Tab: ComponentType<PaneProps> | undefined;
  Overlay: ComponentType<PaneProps> | undefined;
  left: number;
  top: number;
  width: number;
  height: number;
  zIndex: number;
  /** A leaf with no frame (not laid out and not zoomed) hides rather than tiling. */
  hidden: boolean;
  /** Parked: mounted but out of the tree, holding its last rect so the guest's
   *  viewport survives (docs/specs/tiling-engine.md → "Parked leaves"). */
  parked: boolean;
  /** Another pane's terminal context is open (DESIGN.md → "Terminal Context Teeth"). */
  receded: boolean;
  registerEl: (el: HTMLDivElement | null) => void;
  /** Header-press → maybe a pane drag (threshold-gated in the drag controller). Stable. */
  onHeaderPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onLeafFocused?: (id: string) => void;
}) {
  // A parked leaf paints nothing and takes no pointer input, but KEEPS its rect: sizing it
  // to zero (or `display: none`) would report a 0×0 viewport to the guest document
  // and make it reflow on the way out and back. `opacity`/`boxShadow`/`pointerEvents`
  // are restated because `applyFrames` may have written them imperatively — React
  // only clears the style keys it set itself.
  const style: CSSProperties = hidden
    ? { display: 'none' }
    : {
        left,
        top,
        width,
        height,
        zIndex,
        ...(parked
          ? { opacity: 1, boxShadow: 'none', pointerEvents: 'none', visibility: 'hidden' as const }
          : {}),
      };
  return (
    <div
      data-lath-leaf={id}
      data-lath-parked={parked ? '' : undefined}
      data-receded={receded ? '' : undefined}
      className="lath-leaf"
      style={style}
      ref={registerEl}
      onFocusCapture={(event) => {
        // A text field of ours (a rename or URL editor) is focused by a gesture
        // that already chose what to select; adopting it would hand focus to
        // the pane body and blur the editor shut.
        if (isEditableTarget(event.target) && !isTerminalInputProxy(event.target)) return;
        onLeafFocused?.(id);
      }}
    >
      <LathLeafContent
        id={id}
        meta={meta}
        parked={parked}
        Body={Body}
        Tab={Tab}
        Overlay={Overlay}
        onHeaderPointerDown={onHeaderPointerDown}
      />
    </div>
  );
});

export function LathHost({
  lath,
  onCommitResize,
  onLeafFocused,
  onDragStart,
  onProposeMove,
  onProposeMinimize,
  externalDrag,
  onExternalDrop,
  workspaceDrag,
  foreignDropRef,
  componentsOverride,
}: {
  /** The Wall's engine handle: LathHost reads `lath.store`, drives `lath.animator`,
   *  drains `lath.store.consumeEnterHints`, and pumps `lath.notifyFrames`. */
  lath: LathWallEngine;
  /** Wall commits the resize (as an op proposal) once the drag ends. */
  onCommitResize: (splitPath: number[], boundary: number, deltaPx: number) => void;
  /** focusin inside a leaf's subtree (embed self-focus adoption). */
  onLeafFocused?: (id: string) => void;
  /** A pane drag crossed its threshold — the Wall applies its selection policy. */
  onDragStart?: (id: string) => void;
  /** Drop of an internal pane drag onto a hit-tested target (the Wall commits `move`). */
  onProposeMove?: (id: string, target: DropTarget) => void;
  /** Drop of an internal pane drag onto the baseboard zone (the Wall minimizes it). */
  onProposeMinimize?: (id: string) => void;
  /** When set, a Door press began in the baseboard: LathHost starts an INACTIVE
   *  external drag from `{startX, startY}`, applies its own threshold, and once active
   *  hit-tests with `dragged: null` (no ghost — the chip stays in the baseboard) and
   *  reports the drop. A sub-threshold release reports `null` so the Wall clears the
   *  transient state and the Door's own click-reattach stands. */
  externalDrag?: { id: string; startX: number; startY: number } | null;
  /** Drop of an external (Door) drag: a hit-tested target, or `null` on cancel / a
   *  release over no candidate — the Wall leaves the Door where it is. */
  onExternalDrop?: (target: DropTarget | null) => void;
  workspaceDrag?: SurfaceWorkspaceDrag;
  /** Filled with the drag controller, for a drag from another Wall (`hoverForeign`). */
  foreignDropRef?: MutableRefObject<DragController | null>;
  componentsOverride?: LathComponentsOverride;
}) {
  const { mounted: terminalContext, mode: contextMode, focusRequest } = useContext(TerminalContextContext);
  const contextPreferences = useRef(new Map<string, ContextSide>());
  const store = lath.store;
  const animator = lath.animator;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    for (const id of contextPreferences.current.keys()) {
      if (!snapshot.leafMeta.has(id)) contextPreferences.current.delete(id);
    }
  }, [snapshot.leafMeta]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  // Measure before the ancestor's entrance layout effect, then use the observer's
  // untransformed content box while workspace presentation is moving (equal to the
  // border box: `.lath-host` has no padding or border). The direct call keeps
  // `getBoundingClientRect`, which jsdom tests can stub.
  // Reporting geometry from the measurement itself — not a passive effect reading
  // the rendered `size` — is load-bearing: this runs in the layout phase with the
  // real laid-out rect, so it is set before the Wall's seed passive effect reads it
  // (`autoEdge`). A lagging passive report left geometry at the initial 0×0 on
  // mount, so the seed's aspect heuristic saw a square and stacked every pane
  // vertically instead of laying them out by aspect.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = (entries?: ResizeObserverEntry[]) => {
      // Workspace presentation can scale this subtree; layout stays full-size.
      const r = entries?.[0]?.contentRect ?? el.getBoundingClientRect();
      store.setLayoutGeometry({ x: 0, y: 0, width: r.width, height: r.height });
      setSize((prev) => (prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [store]);

  const rect = { x: 0, y: 0, width: size.width, height: size.height };
  const rectRef = useRef(rect);
  rectRef.current = rect;

  // The drop-preview overlay is painted in the selection ring's color (translucent
  // fill + solid border), so it reads as "this pane, dropped here".
  const selectionColor = useFocusRingColor();

  // --- Pane / Door drag (docs/specs/tiling-engine.md → "Hierarchical drag and
  // drop"). All pointer-event based (no HTML5 DnD), so it is CDP-testable and never
  // races React's synthetic events. One `DragController` (built once from
  // `lath-drag-controller.ts`) owns the window listeners and is entered two ways: an
  // internal pane drag (a threshold-gated header press) or an external Door drag (the
  // Wall sets `externalDrag`, carrying the press point). Both feed the same core
  // `hitTest` and render one preview overlay. ---

  // Wall callbacks are mirrored each render; the controller reads the store
  // directly so a synchronous commit cannot race a release.
  const latestRef = useRef({ onDragStart, onProposeMove, onProposeMinimize, onExternalDrop, workspaceDrag });
  latestRef.current = { onDragStart, onProposeMove, onProposeMinimize, onExternalDrop, workspaceDrag };

  // The current preview overlay rect (null → no overlay). The dragged leaf itself is
  // dimmed imperatively; only this rect is React state.
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  // Set when a real drag ends so the click the browser synthesizes on pointerup does
  // not re-fire header/door click behavior; cleared by the click suppressor (or a tick).
  const suppressNextClickRef = useRef(false);
  // Stable map of each leaf's live div, written by `registerEl` and driven imperatively
  // by the animator frames + the drag-dim.
  const leafElsRef = useRef(new Map<string, HTMLDivElement>());

  // Sash drag: a local preview tree takes over layout until pointerup.
  const dragRef = useRef<DragState | null>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<LathTree | null>(null);
  // Set on the store commit that ends a drag so the animator snaps rather than
  // tweens — the user placed the boundary by hand, and the animator's "from" would
  // otherwise be the pre-drag rects (the preview never touched it). Cleared by the
  // retarget effect that consumes it.
  const snapNextRef = useRef(false);
  // The zoom the last retarget drew, so a change to it moves as an answer (`answer`).
  const zoomedIdRef = useRef(snapshot.zoomedId);
  const framesSettledRef = useRef(false);
  const terminalFitListeners = useRef(new Set<() => void>());
  const terminalResize = useMemo(() => ({
    // Read painted settlement, not elapsed animation time: the final frame may
    // still be waiting for rAF. Sash previews, the sidebar's moving edge, and
    // dying panes must never resize PTYs.
    canFit: (id: string) => framesSettledRef.current && !dragRef.current && !sidebarResizing() && !lath.isDying(id),
    subscribe: (listener: () => void) => {
      terminalFitListeners.current.add(listener);
      return () => { terminalFitListeners.current.delete(listener); };
    },
  }), [lath]);
  useEffect(() => subscribeSidebarSettled(() => terminalFitListeners.current.forEach((listener) => listener())), []);

  // The single pane/Door drag controller, built once (window handlers stay stable for
  // the whole gesture; nothing re-subscribes on a Wall re-render).
  const dragControllerRef = useRef<DragController | null>(null);
  if (dragControllerRef.current === null) {
    dragControllerRef.current = createDragController({
      latestRef,
      getSnapshot: store.getSnapshot,
      containerRef,
      rectRef,
      leafElsRef,
      sashDragRef: dragRef,
      setDragPreview,
      suppressNextClickRef,
    });
  }
  const dragController = dragControllerRef.current;
  // Unmount teardown (the only lifecycle effect the controller needs — it is otherwise
  // driven imperatively).
  useEffect(() => () => dragController.dispose(), [dragController]);
  useLayoutEffect(() => {
    if (!foreignDropRef) return;
    foreignDropRef.current = dragController;
    return () => { foreignDropRef.current = null; };
  }, [foreignDropRef, dragController]);

  useEffect(() => {
    if (!dragging) return;
    // Coalesce pointermove: stash the latest cumulative delta and recompute the
    // preview at most once per animation frame (the resize itself is cheap, but a
    // React commit per pointer event is not).
    let rafId: number | null = null;
    const flush = () => {
      rafId = null;
      const d = dragRef.current;
      if (!d) return;
      setPreview(resize(d.tree, d.splitPath, d.boundary, d.delta, rectRef.current, LATH_LAYOUT_OPTS).tree);
    };
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      d.delta = d.dir === 'row' ? e.clientX - d.startX : e.clientY - d.startY;
      if (rafId === null) rafId = requestAnimationFrame(flush);
    };
    const end = (commit: boolean) => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      const d = dragRef.current;
      dragRef.current = null;
      setDragging(false);
      setPreview(null);
      if (commit && d) {
        snapNextRef.current = true; // the resulting resize commit snaps, doesn't tween
        onCommitResize(d.splitPath, d.boundary, d.delta);
      }
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (d) d.delta = d.dir === 'row' ? e.clientX - d.startX : e.clientY - d.startY;
      end(true);
    };
    const onCancel = () => end(false);
    // Paths belong to the drag-start tree. A live structural change invalidates
    // the gesture, while metadata writes remain harmless.
    const unsubscribe = store.subscribe(() => {
      const d = dragRef.current;
      const current = store.getSnapshot();
      if (d && (current.tree !== d.tree || current.zoomedId !== null)) end(false);
    });
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    const unsubscribeCancel = subscribeDragCancel(() => end(false)); // revert the preview, commit nothing
    const releaseShield = shieldFrames();
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      unsubscribe();
      unsubscribeCancel();
      releaseShield();
    };
  }, [dragging, onCommitResize, store]);

  const activeTree = preview ?? snapshot.tree;
  const { targets: frames, layers } = presentationTargets(activeTree, rect, snapshot.zoomedId);
  const previewFramesRef = useRef(frames);
  previewFramesRef.current = frames;
  const contextSource = terminalContext && frames.get(terminalContext.id);
  // Peers come back as the exit starts, alongside the ring.
  const recedeFor = contextSource && !terminalContext.closing ? terminalContext.id : undefined;
  const contextMeta = terminalContext && snapshot.leafMeta.get(terminalContext.id);
  const sashList = sashes(activeTree, rect, LATH_LAYOUT_OPTS);

  // DOM order is sorted-by-id and STABLE across layout changes; z-index (not DOM
  // order) lifts the zoomed leaf, so keyed siblings never reorder. Parked leaves
  // join the same sorted list — they left the TREE, not the DOM, and parking is one
  // store commit, so a leaf never blinks out of the child list on its way to being
  // parked (docs/specs/tiling-engine.md → "Parked leaves").
  // Memoized on the two snapshot fields it reads: `commit` reuses both by identity
  // when untouched, so this recomputes only when the id set can actually change —
  // not on every geometry-only render (a sash drag re-renders per rAF).
  const sortedIds = useMemo(
    () => [...leaves(snapshot.tree), ...snapshot.parked.keys()].sort(),
    [snapshot.tree, snapshot.parked],
  );

  // Create-once-per-id callback bundle so the memoized LathLeaf sees a stable
  // `registerEl` identity across commits.
  const leafCallbacksRef = useRef(new Map<string, LeafCallbacks>());
  // Pruned by membership, never on a ref detach: StrictMode detaches a mounted
  // leaf's ref, and evicting there would mint fresh callbacks on the next render,
  // which detaches the ref again, so every leaf would re-render on every host render.
  useEffect(() => {
    const live = new Set(sortedIds);
    for (const id of leafCallbacksRef.current.keys()) if (!live.has(id)) leafCallbacksRef.current.delete(id);
  }, [sortedIds]);
  const leafCallbacks = (id: string): LeafCallbacks => {
    let cb = leafCallbacksRef.current.get(id);
    if (!cb) {
      cb = {
        registerEl: (el) => {
          if (el) {
            leafElsRef.current.set(id, el);
          } else {
            // Ref DETACHED — which is NOT the same as "the leaf is gone": React also
            // detaches and re-attaches whenever the callback's identity changes, and
            // StrictMode does both on mount. Only bookkeeping that is re-established on the matching attach
            // may be dropped here; anything a leaf must REMEMBER across a detach — a
            // parked leaf's rect, say — belongs in the store, not in a ref pruned from
            // this branch.
            leafElsRef.current.delete(id);
          }
        },
        onHeaderPointerDown: (e) => {
          // Primary button only; leave header buttons / the rename input alone so a
          // press on them keeps its click behavior (they never start a drag). The
          // header's own onMouseDown (select / passthrough) still runs — a plain
          // click below the threshold is untouched.
          if (e.button !== 0) return;
          const t = e.target as HTMLElement;
          if (t.closest('button, input, textarea, [contenteditable]')) return;
          dragController.beginInternal(id, e.clientX, e.clientY);
        },
      };
      leafCallbacksRef.current.set(id, cb);
    }
    return cb;
  };

  // Mirror the Wall's `externalDrag` (a Door press in the baseboard) into the
  // controller. Keyed on the id so the Wall passing a fresh object each render never
  // re-fires; the press coords are read from the render where the id became non-null.
  const externalDragId = externalDrag?.id ?? null;
  useEffect(() => {
    if (externalDrag) dragController.beginExternal(externalDrag.id, externalDrag.startX, externalDrag.startY);
    else dragController.endExternal();
  }, [externalDragId]);

  // Swallow the one click the browser synthesizes after a real drag (so a drop over a
  // header/button/door does not also fire its click), and the dblclick after it when
  // the drag was a burst's second press (so it never keeps a preview slot). Capture
  // phase, so React's own bubble-phase handlers never run.
  useEffect(() => {
    const onClickCapture = (e: MouseEvent): void => {
      if (!suppressNextClickRef.current) return;
      if (e.type === 'dblclick' || e.detail !== 2) suppressNextClickRef.current = false;
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('click', onClickCapture, true);
    window.addEventListener('dblclick', onClickCapture, true);
    return () => {
      window.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('dblclick', onClickCapture, true);
    };
  }, []);

  // --- Animation: imperatively apply the animator's interpolated frames to the leaf
  // divs (docs/specs/tiling-engine.md → "Animation"). React renders the
  // TARGET geometry; these writes override it while a tween/fade is in flight. ---

  const rafRef = useRef<number | null>(null);
  // Holds the latest `step` for the rAF schedule inside `pump`, so `pump` needn't take
  // `step` as a dependency (they reference each other).
  const stepRef = useRef<() => void>(() => {});
  const applyFrames = useCallback(
    (t: number) => {
      const paint = animator.framesAt(t);
      // A live sash owns geometry, including when a previous layout is still
      // tweening. Keep those animation ticks from overwriting the drag preview.
      if (dragRef.current) {
        for (const [id, rect] of previewFramesRef.current) {
          const frame = paint.get(id);
          if (frame && !animator.isDying(id)) paint.set(id, { ...frame, rect });
        }
      }
      for (const [id, el] of leafElsRef.current) {
        const f = paint.get(id);
        if (!f) continue; // not tracked (e.g. just-removed) — leave React's styles
        el.style.left = `${f.rect.x}px`;
        el.style.top = `${f.rect.y}px`;
        el.style.width = `${f.rect.width}px`;
        el.style.height = `${f.rect.height}px`;
        const opacity = dragController.opacityFor(id, f.opacity);
        el.style.opacity = opacity >= 1 ? '' : `${opacity}`;
        el.style.zIndex = `${zIndexForLayer(f.layer)}`;
        el.style.boxShadow = f.layer >= LATH_LAYER_ELEVATED ? LATH_ZOOM_SHADOW : '';
        // Elevated zoom is interactive; only the animator's dying state makes a
        // pane inert while it fades.
        el.style.pointerEvents = animator.isDying(id) ? 'none' : '';
      }
      // Inside the paint, before `pump` calls `notifyFrames`, so the selection ring
      // measures the Terminal Context panel where it was just painted.
      lath.placeContext(paint);
    },
    [animator, lath, dragController],
  );

  // The single tick body and the loop's entry point (from the retarget effects and the
  // markDying wake): paint now — this runs pre-paint when called from a layout effect,
  // so the first frame is correct — tell chrome, and schedule the loop while anything is
  // still moving. Reschedules only when no frame is already pending.
  const pump = useCallback((layoutCommit = false) => {
    const t = nowMs();
    applyFrames(t);
    const settled = animator.settledAt(t);
    // Terminals fit on painted, final geometry: whenever motion starts or ends, and on
    // every layout commit (which may land already-settled). Fitting is gated by
    // `canFit`, so the starting edge only drops a pending fit.
    const settlementChanged = framesSettledRef.current !== settled;
    framesSettledRef.current = settled;
    if (settlementChanged || layoutCommit) {
      for (const listener of terminalFitListeners.current) listener();
    }
    lath.notifyFrames(settled);
    if (!settled && rafRef.current === null) rafRef.current = requestAnimationFrame(stepRef.current);
  }, [applyFrames, animator, lath]);

  // The scheduled rAF callback: clear the handle it just consumed, then re-enter `pump`
  // (whose reschedule guard now passes, continuing the loop while still unsettled).
  const step = useCallback(() => {
    rafRef.current = null;
    pump();
  }, [pump]);
  stepRef.current = step;

  // A committed layout or zoom change. Retarget every leaf FROM its current
  // interpolated frame (interruptible); a sash-drag commit snaps instead. Zoom is
  // only presentation geometry + stacking, so the split tree stays unchanged.
  useLayoutEffect(() => {
    const { targets, layers } = presentationTargets(snapshot.tree, rectRef.current, snapshot.zoomedId);
    const answer = zoomedIdRef.current !== snapshot.zoomedId;
    zoomedIdRef.current = snapshot.zoomedId;
    animator.retarget(targets, nowMs(), lath.store.consumeEnterHints(), { snap: snapNextRef.current, layers, answer });
    snapNextRef.current = false;
    // Notify fitting AFTER painting the committed geometry: a sash commit can land on
    // its last preview size, so neither a ResizeObserver event nor a settlement change
    // would fire — including a final pointermove whose rAF never ran before pointerup.
    pump(true);
  }, [snapshot.tree, snapshot.zoomedId]);

  // A container resize re-lays out instantly (snap) — tweening every resize frame
  // would lag. Skipped before the first measurement.
  useLayoutEffect(() => {
    if (size.width === 0 && size.height === 0) return;
    const { targets, layers } = presentationTargets(snapshot.tree, rectRef.current, snapshot.zoomedId);
    animator.retarget(targets, nowMs(), undefined, { snap: true, layers });
    pump();
  }, [size.width, size.height]);

  // After EVERY React commit, re-assert the animator frames while unsettled — a
  // mid-tween re-render (e.g. a meta/title change) would otherwise snap the div's
  // inline styles back to the resting target. Cheap: bails the instant we're settled.
  useLayoutEffect(() => {
    if (!animator.settledAt(nowMs())) pump();
  });

  // Wake the tick loop when the animator becomes busy WITHOUT a store commit —
  // `markDying` starts a fade but does not touch the tree, so no retarget effect fires.
  useEffect(() => lath.subscribeWake(pump), [lath, pump]);

  // Stop the loop on unmount.
  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  const resolveBody = (component: string): ComponentType<PaneProps> | undefined =>
    componentsOverride?.bodies?.[component] ?? BODY_COMPONENTS[component];
  const resolveTab = (tabComponent: string): ComponentType<PaneProps> | undefined =>
    componentsOverride?.tabs?.[tabComponent] ?? TAB_COMPONENTS[tabComponent];
  const resolveOverlay = (component: string): ComponentType<PaneProps> | undefined =>
    componentsOverride?.overlays?.[component] ?? OVERLAY_COMPONENTS[component];

  const content = (
    <div ref={containerRef} className="lath-host">
      {sortedIds.map((id) => {
        const cb = leafCallbacks(id);
        // `parked` is keyed by leaf id with the held rect as its value, so `has`
        // distinguishes "parked, rect unknown" from "not parked".
        const isParked = snapshot.parked.has(id);
        const meta = snapshot.leafMeta.get(id);
        // A laid-out leaf tiles at its frame; a parked one holds the rect the store
        // captured when it left the tree (falling back to the whole wall if it was
        // parked before it ever laid out); anything else has nowhere to be and hides.
        // Stacking comes from the same layer bands the animator tweens, so this
        // pre-tween frame agrees with every frame applyFrames writes afterward.
        const f = frames.get(id) ?? (isParked ? snapshot.parked.get(id) ?? rect : undefined);
        const geom = f
          ? {
              left: f.x,
              top: f.y,
              width: f.width,
              height: f.height,
              // A parked leaf is never in `layers` (it left the tree) and never zoomed
              // (`detachLeaf` clears `zoomedId`), so this already resolves to `Z_TILED`.
              zIndex: zIndexForLayer(layers.get(id) ?? LATH_LAYER_TILED),
              hidden: false,
              parked: isParked,
            }
          : { left: 0, top: 0, width: 0, height: 0, zIndex: Z_TILED, hidden: true, parked: false };
        return (
          <LathLeaf
            key={id}
            id={id}
            meta={meta}
            Body={meta ? resolveBody(meta.component) : undefined}
            Tab={meta ? resolveTab(meta.tabComponent) : undefined}
            Overlay={meta ? resolveOverlay(meta.component) : undefined}
            {...geom}
            receded={recedeFor !== undefined && id !== recedeFor}
            registerEl={cb.registerEl}
            onHeaderPointerDown={cb.onHeaderPointerDown}
            onLeafFocused={onLeafFocused}
          />
        );
      })}

      {sashList.map((sash) => {
        const vertical = sash.dir === 'row'; // a 'row' split's boundary is a vertical divider
        // Inline carries ONLY geometry + cursor; position/z-index/touch-action are
        // the `.lath-sash` CSS (z-index 30 sits above tiled leaves at z 0 and below
        // the zoomed leaf at z 40, which hides them).
        const style: CSSProperties = vertical
          ? {
              left: sash.rect.x - (SASH_HIT_PX - sash.rect.width) / 2,
              top: sash.rect.y,
              width: SASH_HIT_PX,
              height: sash.rect.height,
              cursor: 'col-resize',
            }
          : {
              left: sash.rect.x,
              top: sash.rect.y - (SASH_HIT_PX - sash.rect.height) / 2,
              width: sash.rect.width,
              height: SASH_HIT_PX,
              cursor: 'row-resize',
            };
        return (
          <div
            key={`sash-${sash.splitPath.join('.')}-${sash.boundary}`}
            data-lath-sash={`${sash.splitPath.join('.')}-${sash.boundary}`}
            className="lath-sash"
            style={style}
            onPointerDown={(e) => {
              if (e.button !== 0 || dragRef.current) return;
              const current = store.getSnapshot();
              // The displayed sash belongs to this render, not a newer tree.
              if (current.tree !== snapshot.tree || current.zoomedId !== null) return;
              if (dragController.hasDrag()) return; // a pane drag has the pointer
              e.preventDefault();
              (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
              dragRef.current = {
                splitPath: sash.splitPath,
                boundary: sash.boundary,
                dir: sash.dir,
                startX: e.clientX,
                startY: e.clientY,
                tree: snapshot.tree,
                delta: 0,
              };
              setDragging(true);
              setPreview(snapshot.tree);
            }}
          />
        );
      })}

      {contextSource && (
        <TerminalContextOverlay key={terminalContext!.id} context={terminalContext!} mode={contextMode} focusRequest={focusRequest}
          title={contextMeta?.title} tool={isToolParams(contextMeta?.params)} preview={isPreviewSlotParams(contextMeta?.params)} params={contextMeta?.params}
          lath={lath} wall={rect} source={contextSource}
          multiPane={!snapshot.zoomedId && frames.size > 1} preferences={contextPreferences.current} />
      )}

      {dragPreview && <LathDropPreview preview={dragPreview} wall={rect} color={selectionColor} zIndex={Z_PREVIEW} />}
    </div>
  );
  return (
    <LayoutFramesContext.Provider value={lath.subscribeFrames}>
      <TerminalResizeContext.Provider value={terminalResize}>{content}</TerminalResizeContext.Provider>
    </LayoutFramesContext.Provider>
  );
}
