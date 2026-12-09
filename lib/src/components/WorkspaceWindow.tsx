import { useEffect, useRef, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { WorkspaceMotion } from './WorkspaceMotion';
import { Wall } from './Wall';
import { listWallHandles } from './wall/wall-handles';
import { getWorkspaceBootPlan, resetWorkspaceBootPlans, seedWorkspaceBootPlans } from './wall/workspace-boot-plans';
import { getPlatform } from '../lib/platform';
import { getWorkspacesSnapshot, isWorkspaceShown, resetWorkspaces, setActiveWorkspace, subscribeToWorkspaces } from '../lib/workspace-store';
import type { SessionFlushRequest } from '../lib/platform/types';
import { installWorkspaceAutoNaming } from '../lib/workspace-autoname-controller';
import type { WallBootPlans, WallBootProps, WallEvent, WallMode } from './wall/wall-types';
import type { WorkspaceId } from '../lib/session-types';
import { RingHandoffContext } from './wall/wall-context';
import type { RingFrame } from '../lib/rect-tween';
import { PendingKillOverlay } from './PendingKillOverlay';
import { getHeldWorkspaces, subscribeToHeldWorkspaces } from './wall/workspace-lifecycle';
import { PANE_GUTTER_PX } from './design';
import { SIDEBAR_DRAG_VAR, SidebarDivider, setSidebarResizing } from './SidebarDivider';
import { LATH_MOTION_MS } from '../lib/lath/animator';
import { motionIsInstant } from '../lib/ui-geometry';

/** The sidebar's width where none is stored. */
export const SIDEBAR_DEFAULT_WIDTH_PX = 360;
/** The sidebar's width as shown: a live drag's, else the stored width, at
 *  least 200px and never more than half the content area, which wins. The
 *  one conversion from the stored width (`docs/specs/layout.md` → "Sidebar"). */
export const SIDEBAR_WIDTH = `min(max(200px, var(${SIDEBAR_DRAG_VAR}, var(--sidebar-px))), 50%)`;

/** Back to one fresh Workspace with no parked boot plans, for a page that mounts
 *  a `WorkspaceWindow` again in the same document (the website playground on a
 *  revisit): both stores outlive the component. */
export function resetWorkspaceWindow(): void {
  resetWorkspaces();
  resetWorkspaceBootPlans();
}

/**
 * One Window's Workspaces: a mounted `<Wall>` each, every one but the sidebar
 * in the main column's grid cell, so a switch never changes a Wall's box and
 * the reattach fit finds the same grid (docs/specs/layout.md → "Workspaces").
 * Switching flips which Wall is shown and active; nothing re-seeds, re-parents,
 * or unmounts a leaf — only a hidden Wall's terminal elements detach, as
 * minimize does, so they hold no GL context.
 */
export function WorkspaceWindow({
  baseboardNotice,
  dialogHost,
  enableBurrow,
  initialMode,
  onEvent,
  initialPlans,
  ...boot
}: WallBootProps & {
  baseboardNotice?: ReactNode;
  dialogHost?: ReactNode;
  enableBurrow?: boolean;
  /** Every Wall's mode at mount, the seeded one's and each new Workspace's. */
  initialMode?: WallMode;
  /** Every Wall's events, inactive ones' included. */
  onEvent?: (event: WallEvent) => void;
  /** One record per Workspace, from the restored Window. Takes precedence over
   *  the single-record props, which stay for the compositions that restore one
   *  Session (stories, the website playground). */
  initialPlans?: WallBootPlans;
}) {
  const snapshot = useSyncExternalStore(subscribeToWorkspaces, getWorkspacesSnapshot);
  const { workspaces, activeId, mainId, sidebar } = snapshot;
  // A pending or finalizing Workspace is off the strip but keeps its Wall.
  const held = useSyncExternalStore(subscribeToHeldWorkspaces, getHeldWorkspaces);
  // Mounted in the order each first appeared, never strip order: the active
  // Wall stacks on top regardless, and moving a Wall's DOM would reload every
  // iframe in it — a pending Workspace leaving the strip and coming back, or a
  // reorder.
  const mountOrder = useRef<WorkspaceId[]>([]);
  const live = new Set([...workspaces.map(workspace => workspace.id), ...held]);
  mountOrder.current = [...mountOrder.current.filter(id => live.has(id)), ...[...live].filter(id => !mountOrder.current.includes(id))];
  const mounted = mountOrder.current;
  // The command-mode hint sits once, at the Window's far left.
  const leftmost = sidebar && !sidebar.collapsed ? sidebar.id : mainId;
  const ringHandoff = useRef<RingFrame | null>(null);
  // One shape for both callers, fixed at first render: without per-Workspace
  // plans the single boot record belongs to the Workspace that was active then.
  // Every later read — including a Workspace arriving from another Window, which
  // parks its own plan before it is created — goes to the same store, so a
  // Workspace that leaves and comes back mounts from the record it brought.
  // A Workspace with no entry takes Lath's fresh branch and spawns exactly one
  // default-shell pane.
  seedWorkspaceBootPlans(initialPlans ?? { [activeId]: boot });

  // The Window, not each Wall, answers the host's flush request: the adapter
  // completes on the FIRST notification, so a per-Wall answer would let a quit
  // proceed once one Workspace had written.
  useEffect(() => {
    const platform = getPlatform();
    const handleFlushRequest = (detail: SessionFlushRequest) => {
      const options = { probeCwd: detail.probeCwd };
      void Promise.all(listWallHandles().map((handle) => handle.flushPersistence(options).catch(() => undefined)))
        .finally(() => platform.notifySessionFlushComplete(detail.requestId));
    };
    platform.onRequestSessionFlush(handleFlushRequest);
    return () => platform.offRequestSessionFlush(handleFlushRequest);
  }, []);

  useEffect(() => {
    const platform = getPlatform();
    const home = platform.terminalContext?.({ op: 'home' }).then((info) => info.home);
    return installWorkspaceAutoNaming(platform.gitInfo?.bind(platform), home);
  }, []);

  return (
    // One grid cell holds every Wall but the sidebar, so each keeps the same box
    // whether or not it is the visible one; the sidebar keeps its width while
    // collapsed, the first column then closing, so expanding it resizes no
    // terminal of its own. Main's box starts one pane gutter inside the
    // sidebar's, so their panes sit a split's gutter apart; the ring in that
    // gutter is drawn outside both (`RingHandoffContext`).
    //
    // The strip anchors its close confirmation here, not on its tab:
    // ModalOverlay centers in its target's box without clamping to the
    // viewport, so a tab-anchored dialog was clipped at the top of the window.
    <RingHandoffContext.Provider value={ringHandoff}>
      <div
        data-workspace-content
        className="grid min-h-0 flex-1 grid-rows-1 overflow-hidden bg-app-bg"
        style={sidebar ? {
          '--sidebar-px': `${sidebar.width ?? SIDEBAR_DEFAULT_WIDTH_PX}px`,
          // Collapse and expand slide main's edge, its terminals fitting once
          // the slide stops. A divider drag turns the transition off.
          gridTemplateColumns: `${sidebar.collapsed ? '0px' : `calc(${SIDEBAR_WIDTH} - ${PANE_GUTTER_PX}px)`} minmax(0, 1fr)`,
          transition: motionIsInstant() ? undefined : `grid-template-columns ${LATH_MOTION_MS}ms var(--motion-ease-out)`,
        } as CSSProperties : { gridTemplateColumns: 'minmax(0, 1fr)' }}
        // A reversal cancels one slide as the next runs.
        onTransitionRun={(e) => { if (e.target === e.currentTarget) setSidebarResizing(true, 2 * LATH_MOTION_MS); }}
        onTransitionEnd={(e) => { if (e.target === e.currentTarget) setSidebarResizing(false); }}
        onTransitionCancel={(e) => { if (e.target === e.currentTarget) setSidebarResizing(false); }}
      >
        {mounted.map((workspaceId) => {
          const active = workspaceId === activeId;
          const shown = isWorkspaceShown(workspaceId, snapshot);
          const isSidebar = workspaceId === sidebar?.id;
          const plan = getWorkspaceBootPlan(workspaceId);
          return (
            <WorkspaceMotion
              key={workspaceId}
              id={workspaceId}
              shown={shown}
              // The sidebar keeps its own width over every column, under main,
              // so main slides across it and collapsing resizes none of it.
              place={!sidebar ? { gridColumn: '1' }
                : isSidebar ? { gridColumn: '1 / -1', justifySelf: 'start', width: SIDEBAR_WIDTH, zIndex: 5 }
                  : { gridColumn: '2' }}
              inPlace={isSidebar}
              onPress={shown && !active ? () => setActiveWorkspace(workspaceId) : undefined}
            >
              <Wall
                {...plan}
                workspaceId={workspaceId}
                shown={shown}
                active={active}
                // The window-level Baseboard controls stay with the main area,
                // wherever the keyboard is.
                baseboardNotice={workspaceId === mainId ? baseboardNotice : undefined}
                baseboardControls={!isSidebar}
                baseboardHint={workspaceId === leftmost}
                dialogHost={active ? dialogHost : undefined}
                enableBurrow={enableBurrow}
                initialMode={initialMode}
                onEvent={onEvent}
              />
            </WorkspaceMotion>
          );
        })}
        {sidebar && !sidebar.collapsed && <SidebarDivider sidebarId={sidebar.id} />}
      </div>
      <PendingKillOverlay />
    </RingHandoffContext.Provider>
  );
}
