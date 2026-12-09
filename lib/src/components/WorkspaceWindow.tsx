import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { WorkspaceMotion } from './WorkspaceMotion';
import { Wall } from './Wall';
import { listWallHandles } from './wall/wall-handles';
import { getWorkspaceBootPlan, resetWorkspaceBootPlans, seedWorkspaceBootPlans } from './wall/workspace-boot-plans';
import { getPlatform } from '../lib/platform';
import { getActiveWorkspaceId, getWorkspacesSnapshot, isWorkspaceShown, resetWorkspaces, setActiveWorkspace, subscribeToWorkspaces } from '../lib/workspace-store';
import type { SessionFlushRequest } from '../lib/platform/types';
import { installWorkspaceAutoNaming } from '../lib/workspace-autoname-controller';
import type { WallBootPlans, WallBootProps, WallEvent, WallMode } from './wall/wall-types';
import type { WorkspaceId } from '../lib/session-types';
import { RingHandoffContext } from './wall/wall-context';
import type { RingFrame } from '../lib/rect-tween';
import { PendingKillOverlay } from './PendingKillOverlay';
import { getHeldWorkspaces, subscribeToHeldWorkspaces } from './wall/workspace-lifecycle';
import { PARKED_FOCUS_POLL_MS } from './wall/parked-focus';

/** The sidebar column's width: a fixed default, never more than half the
 *  content area (`docs/specs/layout.md` → "Sidebar"). */
export const SIDEBAR_WIDTH = 'min(360px, 50%)';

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

  // With two Walls on screen, DOM focus decides which holds the keyboard: a
  // page in the other one focusing itself, or a press into its frame, hands it
  // over. Only a move of focus counts, so a frame that kept focus through a
  // hand-off the other way never pulls the keyboard back.
  const twoShown = sidebar !== null && !sidebar.collapsed;
  useEffect(() => {
    if (!twoShown) return;
    let holder = document.activeElement;
    const check = () => {
      const next = document.activeElement;
      if (next === holder) return;
      holder = next;
      const id = next?.closest<HTMLElement>('[data-workspace-wall][data-workspace-shown="true"]')?.dataset.workspaceWall;
      if (id !== undefined && id !== getActiveWorkspaceId()) setActiveWorkspace(id);
    };
    // Focus moving from one frame into another fires nothing in this document;
    // a frame taking it from this document blurs the window, settled a task later.
    let pending: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => { clearTimeout(pending); pending = setTimeout(check, 0); };
    document.addEventListener('focusin', check);
    window.addEventListener('blur', onBlur);
    const poll = setInterval(check, PARKED_FOCUS_POLL_MS);
    return () => {
      document.removeEventListener('focusin', check);
      window.removeEventListener('blur', onBlur);
      clearInterval(poll);
      clearTimeout(pending);
    };
  }, [twoShown]);

  return (
    // One grid cell holds every Wall but the sidebar, so each keeps the same box
    // whether or not it is the visible one; the sidebar's column keeps its width
    // while collapsed, the main column then spanning both, so expanding it
    // resizes no terminal of its own. The strip anchors its close confirmation
    // here, not on its tab: ModalOverlay centers in its target's box without
    // clamping to the viewport, so a tab-anchored dialog was clipped at the top
    // of the window.
    <RingHandoffContext.Provider value={ringHandoff}>
      <div
        data-workspace-content
        className="grid min-h-0 flex-1 grid-rows-1 overflow-hidden bg-app-bg"
        style={{ gridTemplateColumns: sidebar ? `${SIDEBAR_WIDTH} minmax(0, 1fr)` : 'minmax(0, 1fr)' }}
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
              column={isSidebar || !sidebar ? '1' : sidebar.collapsed ? '1 / -1' : '2'}
              // A press in the shown Wall without the keyboard hands it over.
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
                dialogHost={active ? dialogHost : undefined}
                enableBurrow={enableBurrow}
                initialMode={initialMode}
                onEvent={onEvent}
              />
            </WorkspaceMotion>
          );
        })}
      </div>
      <PendingKillOverlay />
    </RingHandoffContext.Provider>
  );
}
