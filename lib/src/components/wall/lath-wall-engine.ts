// Wall-facing presentation/vocabulary/persistence layer over lath-wall-store.
// State and geometry stay on `store`; selection/focus/mode stay in Wall.

import {
  type Edge,
  type LathTree,
  leafTree,
  leaves,
} from '../../lib/lath/model';
import type { Direction } from '../../lib/lath/layout';
import {
  type Frame,
  type LathAnimator,
  LATH_EASING,
  LATH_MOTION_MS,
  createAnimator,
} from '../../lib/lath/animator';
import { motionIsInstant } from '../../lib/ui-geometry';
import { UNNAMED_PANEL_TITLE } from '../../lib/terminal-registry';
import type { ResolvedSplitDirection as DorResolvedSplitDirection } from 'dor/commands/types';
import {
  type LathWallSnapshot,
  type LathWallStore,
  type LeafMeta,
  createLathWallStore,
} from './lath-wall-store';
import {
  type LathPersistedLayout,
  isLathPersistedLayout,
  lathLayoutFromStore,
} from '../../lib/lath/persistence';
import type { VisiblePane } from './wall-types';
import { isToolParams } from './browser-surface';
import { toolCommandFromParams } from '../../lib/session-save';
import type { PersistedDoor } from '../../lib/session-types';

/** Wall-clock reader for the animator (the single definition — LathHost imports it
 *  rather than duplicating one). Kept out of the pure core, which always takes `now`
 *  as an argument; isolated here so tests can mock `performance.now`. */
export const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** dor split direction → Lath edge. `'up'`/`'down'` map to the vertical axis. */
export function edgeForDorDirection(direction: DorResolvedSplitDirection): Edge {
  switch (direction) {
    case 'left':
      return 'left';
    case 'right':
      return 'right';
    case 'up':
      return 'top';
    case 'down':
      return 'bottom';
  }
}

/** Lath edge → dor resolved split direction (for `direction: 'auto'` resolution at
 *  the dor handler). `autoEdge` only ever returns `'right'`/`'bottom'`, but the full
 *  map is exhaustive. */
export function dorDirectionForEdge(edge: Edge): DorResolvedSplitDirection {
  switch (edge) {
    case 'left':
      return 'left';
    case 'right':
      return 'right';
    case 'top':
      return 'up';
    case 'bottom':
      return 'down';
  }
}

/** Keyboard arrow → Lath spatial direction. */
export function directionForArrow(key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): Direction {
  switch (key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
  }
}

/** Default meta for a freshly-spawned terminal leaf (the Pane-props contract's
 *  read side; live titles still come from the terminal-state stores). */
export function terminalLeafMeta(title: string = UNNAMED_PANEL_TITLE): LeafMeta {
  return { component: 'terminal', tabComponent: 'terminal', title };
}

/** Meta for a browser (iframe / agent-browser) leaf. */
export function browserLeafMeta(title: string, params: Record<string, unknown>): LeafMeta {
  return { component: 'browser', tabComponent: 'surface', title, params };
}

/** Meta for a `tool` leaf — one Session with a terminal and, once it serves, a
 *  browser (`docs/specs/dor-tool.md`). Its own tab component, because the
 *  header follows whichever half is forward. */
export function toolLeafMeta(title: string, params: Record<string, unknown>): LeafMeta {
  return { component: 'tool', tabComponent: 'tool', title, params };
}

/** The tool leaf a Surface becomes in place — a take-over, or a retarget to
 *  another Tool. A rename the user made outlives it; the unnamed fallback, or
 *  the previous Tool's default title, becomes `title`. */
export function becomeToolMeta(meta: LeafMeta, title: string, params: Record<string, unknown>): LeafMeta {
  const previous = meta.params;
  const previousTitle = isToolParams(previous)
    ? (typeof previous.toolName === 'string' ? previous.toolName : toolCommandFromParams(previous))
    : null;
  return toolLeafMeta(meta.title === UNNAMED_PANEL_TITLE || meta.title === previousTitle ? title : meta.title, params);
}

/** The terminal leaf a Tool becomes in place once its designation ends
 *  (`docs/specs/dor-tool.md` -> Run end): a user rename outlives it, and any
 *  other title — the Tool's default, a page's — falls back to unnamed. */
export function becomeTerminalMeta(meta: LeafMeta, userTitle: string | null): LeafMeta {
  return terminalLeafMeta(userTitle !== null && meta.title === userTitle ? userTitle : UNNAMED_PANEL_TITLE);
}

/**
 * A tool's browser is derived, never restored: its port is whatever the command
 * bound *this* run, so a persisted `url` would frame a dead address — and a
 * persisted agent-browser `session` would name a daemon that is gone
 * (`docs/specs/dor-tool.md` -> Persistence and hosts). A restored tool is a
 * terminal running its command until it serves again, which is the same state a
 * cold spawn passes through. Everything else about the leaf persists, a
 * take-over's shared-shell mark included: a resume keeps the same shell, and a
 * cold restore drops it (`withToolCommand` in lib/session-restore.ts).
 */
export function persistableLeafMeta(meta: LeafMeta): LeafMeta {
  if (meta.component !== 'tool' || !meta.params) return meta;
  // A tool awaiting approval, or whose line is not yet written
  // (`toolUnstarted`), persists as a plain empty terminal: a restore would run
  // a command that never ran, a pending one's in a repo nobody approved, whose
  // prompt cannot be restored, since its grant was never made
  // (`docs/specs/dor-tool.md` -> Trust rule 2).
  if (meta.params.toolPending !== undefined || meta.params.toolUnstarted === true) {
    return { component: 'terminal', tabComponent: 'terminal', title: meta.title };
  }
  const {
    url: _url,
    session: _session,
    launchSession: _launchSession,
    launchFallback: _launchFallback,
    renderMode: _renderMode,
    toolPortConflict: _toolPortConflict,
    toolAnnouncedPort: _toolAnnouncedPort,
    toolAnnouncedPath: _toolAnnouncedPath,
    toolHistory: _toolHistory,
    toolNavigating: _toolNavigating,
    toolNavigationError: _toolNavigationError,
    toolRehydrate: _toolRehydrate,
    toolFirstLoad: _toolFirstLoad,
    ...rest
  } = meta.params;
  return { ...meta, params: rest };
}

/** Hydration-only Door-row projection; runtime metadata stays in the store. */
export function leafMetaFromPersistedDoor(item: PersistedDoor): LeafMeta {
  return {
    component: item.component ?? 'terminal',
    tabComponent: item.tabComponent ?? 'terminal',
    title: item.title,
    params: item.params,
  };
}

/** Whether minimizing this leaf should park it rather than remove it: true when the
 *  Surface's state lives in its DOM. Browser Surfaces qualify (an iframe document, a
 *  screencast canvas); terminals do not — the registry retains their xterm instance
 *  and remounts it (docs/specs/tiling-engine.md → "Parked leaves"). */
export function shouldParkOnMinimize(meta: LeafMeta): boolean {
  // A tool parks for the same reason a browser does: once it serves, its
  // framed document lives in the pane's DOM and no registry can replay it.
  return meta.component === 'browser' || meta.component === 'tool';
}

/** The open terminal context's panel, outlined by the selection ring with its source. */
export type ContextPanel = { sourceId: string; element: HTMLElement; side: Edge };
/** Places the open context's panel from one painted frame; null hides it from the ring. */
export type ContextPlacer = (paint: ReadonlyMap<string, Frame>) => ContextPanel | null;

export type LathWallEngine = {
  /** The underlying headless store — the state machine + geometry every state op and
   *  query goes through directly (`lath.store.*`), and the reader LathHost + the
   *  persistence subscription subscribe to. */
  store: LathWallStore;

  // --- animation (docs/specs/tiling-engine.md → "Animation") ---
  /** The headless motion core the HTML adapter drives from its rAF loop. Its
   *  duration is 0 under reduced motion, so the same code path snaps instantly. */
  animator: LathAnimator;
  /** The kill-fade duration (ms) the Wall waits before committing `remove`. Equals
   *  the animator duration (0 under reduced motion), read now. */
  readonly exitMs: number;
  /** Begin a leaf's exit fade (phase 1 of a kill); `shrinkTowardBottomRight` also
   *  collapses it toward its bottom-right corner (the last-pane kill). Idempotent. */
  markDying(id: string, opts?: { shrinkTowardBottomRight?: boolean }): void;
  /** Whether `id` is mid-fade — the Wall's re-entrant-kill guard. */
  isDying(id: string): boolean;
  /** Presentation-frame signal for chrome (the selection ring). LathHost's tick
   *  calls `notifyFrames(settled)`; subscribers re-measure. Returns an unsubscribe. */
  subscribeFrames(cb: (settled: boolean) => void): () => void;
  notifyFrames(settled: boolean): void;
  /** Wake signal for the adapter's tick loop — fired when presentation changes
   *  without a store commit (`markDying`, `setContextPlacer`). Returns an unsubscribe. */
  subscribeWake(cb: () => void): () => void;
  /** Register the open context's placer (null on unmount) and wake the tick loop, so
   *  the panel is repainted and chrome re-measures it. */
  setContextPlacer(placer: ContextPlacer | null): void;
  /** LathHost's paint calls this with the frames it just wrote, before `notifyFrames`,
   *  so chrome measures the panel where it is painted. */
  placeContext(paint: ReadonlyMap<string, Frame>): void;
  /** The context panel the last paint placed, or null. */
  contextPanel(): ContextPanel | null;

  // --- reads / projections over the store ---
  /** Visible leaves in tree pre-order, each with its meta title + params. Parked
   *  leaves are not visible and are not listed. */
  listPanes(): VisiblePane[];
  /** The leaf's metadata, or undefined. Resolves Doored leaves (parked or not) too —
   *  the store is the single authority for a minimized Surface's live title/params,
   *  so this is what every Door reader calls. */
  getMeta(id: string): LeafMeta | undefined;

  // --- persistence ---
  serializeLayout(): LathPersistedLayout;

  /** Hydration: a persisted Lath layout when usable, else a fresh tree from
   *  `initialPaneIds` (or one generated id). Returns the resulting pane ids
   *  (pre-order) and whether the fresh path was taken, which is what tells the
   *  Wall's seed effect to prime default-shell opts for the generated ids. */
  seed(
    lathBlob: unknown,
    initialPaneIds: string[] | undefined,
    mintSurfaceId: () => string,
    /** Persisted Doors restored alongside the tree. Their meta is seeded into the
     *  store in the same commit, because the store — not the Door record — is the
     *  authority for a minimized Surface's title/params from then on. */
    doors?: readonly PersistedDoor[],
  ): { paneIds: string[]; fresh: boolean };
};

export function createLathWallEngine(
  store: LathWallStore = createLathWallStore(),
  opts?: { durationMs?: number },
): LathWallEngine {
  const snapshot = (): LathWallSnapshot => store.getSnapshot();

  // 0 when motion must be instant (reduced motion, or the Argos snapshot run's animate=false),
  // so entry/exit/tween all collapse to instant through the very same code path.
  // Tests inject a fixed duration (or 0) via `opts`. Read per motion, so an OS
  // reduced-motion toggle applies at once, as it does to the ring.
  const durationMs = (): number =>
    opts?.durationMs ?? (motionIsInstant() ? 0 : LATH_MOTION_MS);
  const animator = createAnimator({ durationMs, easing: LATH_EASING });

  // Presentation-only side state (never in the store snapshot): the frame/wake
  // listener sets. Enter hints live in the store; dying state lives in the animator.
  const frameListeners = new Set<(settled: boolean) => void>();
  const wakeListeners = new Set<() => void>();
  let contextPlacer: ContextPlacer | null = null;
  let contextPanel: ContextPanel | null = null;

  return {
    store,

    animator,
    get exitMs() { return durationMs(); },
    markDying(id, markOpts) {
      // The animator owns dying state (idempotent per id); wake the tick loop, since
      // a fade starts no store commit and so fires no retarget effect.
      animator.markDying(id, nowMs(), markOpts);
      for (const l of wakeListeners) l();
    },
    isDying: (id) => animator.isDying(id),
    subscribeFrames(cb) {
      frameListeners.add(cb);
      return () => frameListeners.delete(cb);
    },
    notifyFrames(settled) {
      for (const l of frameListeners) l(settled);
    },
    subscribeWake(cb) {
      wakeListeners.add(cb);
      return () => wakeListeners.delete(cb);
    },
    setContextPlacer(placer) {
      contextPlacer = placer;
      for (const l of wakeListeners) l();
    },
    placeContext(paint) {
      contextPanel = contextPlacer?.(paint) ?? null;
    },
    contextPanel: () => contextPanel,

    listPanes() {
      const meta = snapshot().leafMeta;
      return store.leafIds().map((id) => {
        const m = meta.get(id);
        return { id, title: m?.title, params: m?.params };
      });
    },
    getMeta: (id) => snapshot().leafMeta.get(id),

    serializeLayout: () => {
      const snap = snapshot();
      return lathLayoutFromStore({
        tree: snap.tree,
        leafMeta: new Map([...snap.leafMeta].map(([id, meta]) => [id, persistableLeafMeta(meta)])),
      });
    },

    seed(lathBlob, initialPaneIds, mintSurfaceId, doors) {
      // Doors ride into `leafMeta` beside the tree's leaves: a restored Door is a
      // detached leaf, and detachment is a tree fact, not a metadata one.
      const doorMeta = (doors ?? []).map(
        (door) => [door.id, leafMetaFromPersistedDoor(door)] as const,
      );

      // 1. A persisted Lath layout (must validate; empty trees fall through so the
      //    Wall always seeds ≥1 pane).
      if (isLathPersistedLayout(lathBlob)) {
        const tree = lathBlob.tree as LathTree;
        if (leaves(tree).length > 0) {
          store.seed(tree, [...Object.entries(lathBlob.leafMeta), ...doorMeta]);
          return { paneIds: store.leafIds(), fresh: false };
        }
      }

      // 2. Fresh tree from the restored session ids (or one generated id), splitting
      //    successive panes via the store's autoEdge — the `null` position every
      //    Wall-level add without a reference pane uses.
      const ids = initialPaneIds && initialPaneIds.length > 0 ? initialPaneIds : [mintSurfaceId()];
      store.seed(leafTree(ids[0]), [[ids[0], terminalLeafMeta()], ...doorMeta]);
      for (let i = 1; i < ids.length; i++) {
        store.addLeaf(ids[i], terminalLeafMeta(), null);
      }
      return { paneIds: store.leafIds(), fresh: true };
    },
  };
}
