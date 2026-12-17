import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { clsx } from 'clsx';
import { PlusIcon, SidebarSimpleIcon, XIcon } from '@phosphor-icons/react';
import { InlineEditInput } from './wall/InlineEditInput';
import { RowMenu, type RowMenuItem } from './RowMenu';
import { WorkspaceKillConfirm } from './WorkspaceKillConfirm';
import { WorkspaceTabMenu } from './WorkspaceTabMenu';
import { useTodoPillContent } from './TodoPillBody';
import { AlertRingInset, useAlertRingBurst } from './alert-ring';
import { programPhaseLabel, ProgramStatusSlot } from './ProgramStatusSlot';
import { AUTO_NAME_CLASS, chromeButton, DOOR_TAB_CLASS, HEADER_PALETTE, ModalChoiceButton, ModalFrame, OVERLAY_MAX_HEIGHT, PRESS_SHRINK_CLASS, TAB_INACTIVE_FADE_STYLE, TERMINAL_TOP_RADIUS_CLASS, TODO_PILL_TRACKING_CLASS } from './design';
import { createWorkspaceStripDrag, type StripDragHost } from './workspace-strip-drag';
import { acquireChromeKeyboardLease } from './wall/chrome-keyboard-lease';
import { getWallHandle } from './wall/wall-handles';
import { useDialogKeyboardOwner } from './wall/wall-context';
import { enterWorkspace, nameWorkspace, requestWorkspaceClose, requestWorkspaceMenu, requestWorkspaceRename, toggleSidebar } from './wall/workspace-lifecycle';
import { getActivitySnapshot, subscribeToActivity } from '../lib/terminal-registry';
import { getWorkspaceSurfacesSnapshot, subscribeToWorkspaceSurfaces } from '../lib/workspace-surfaces';
import { computeWorkspaceUnion, type NextMemberKind, type WorkspaceUnion } from '../lib/workspace-union';
import { spotlightTodo } from '../lib/todo-spotlight';
import {
  closeOverflowMenu,
  closeWorkspaceMenu,
  getWorkspaceUiSnapshot,
  openOverflowMenu,
  setOverflowWorkspaces,
  settleConfirmation,
  setWorkspaceMoveError,
  setRenamingWorkspace,
  subscribeToWorkspaceUi,
} from '../lib/workspace-ui-store';
import {
  createWorkspace,
  getWorkspacesSnapshot,
  isWorkspaceShown,
  moveWorkspace,
  setActiveWorkspace,
  subscribeToWorkspaces,
} from '../lib/workspace-store';
import type { WorkspaceId } from '../lib/session-types';
import { SHOWN_TAB_SELECTOR, WORKSPACE_MORE, workspaceTabElement } from './workspace-tab-elements';
import { settledWidth, useWorkspaceTabTween } from './workspace-tab-tween';
import { fitWorkspaceTabs } from './workspace-strip-fit';
import { useMainColumnAlignment } from './workspace-strip-align';

/**
 * The Window's Workspace tabs. Store-driven end to end (Workspaces, membership,
 * Activity, and the strip's own UI state), so it renders in the AppBar — outside
 * every Wall's React tree — and shows the rename editor and confirmation the
 * Workspace verbs open (`docs/specs/layout.md` → "Workspaces";
 * `docs/specs/standalone.md` → AppBar).
 * The close verb itself lives in `wall/workspace-lifecycle.ts`; this renders it.
 */
export function WorkspaceStrip({
  className,
  onDragOutsideWindow,
  onDragBackInsideStrip,
  onDropOnOtherWindow,
  onDragCancelled,
  onMoveToNewWindow,
  afterNew,
  gapAttributes,
}: {
  className?: string;
  /** The four cross-Window drag hooks (`StripDragHost`). A composition with no
   *  Windows — Storybook, the website playground — supplies none. */
  onDragOutsideWindow?: StripDragHost['onDragOutsideWindow'];
  onDragBackInsideStrip?: StripDragHost['onDragBackInsideStrip'];
  onDropOnOtherWindow?: StripDragHost['onDropOnOtherWindow'];
  onDragCancelled?: StripDragHost['onDragCancelled'];
  /** The tab menu's Move to new window: the host's tear-out. A host with one
   *  window supplies none, and the menu offers no such row. */
  onMoveToNewWindow?: (id: WorkspaceId) => void;
  /** A host's own control, just after `+` (the website playground's reset). */
  afterNew?: ReactNode;
  /** The host's attributes for the empty space beside the sidebar's tab — a
   *  title bar's drag region. That space is the press target there, and no tab
   *  carries them. */
  gapAttributes?: Record<`data-${string}`, string | boolean>;
}) {
  const snapshot = useSyncExternalStore(subscribeToWorkspaces, getWorkspacesSnapshot);
  const { workspaces, activeId, sidebar } = snapshot;
  const membership = useSyncExternalStore(subscribeToWorkspaceSurfaces, getWorkspaceSurfacesSnapshot);
  const activity = useSyncExternalStore(subscribeToActivity, getActivitySnapshot);
  const { renamingId, confirmation, moveError, menu, overflowIds, overflowMenu } = useSyncExternalStore(subscribeToWorkspaceUi, getWorkspaceUiSnapshot);
  const [draggingId, setDraggingId] = useState<WorkspaceId | null>(null);
  const draggingRef = useRef(draggingId);
  draggingRef.current = draggingId;

  const tabElementsRef = useRef(new Map<WorkspaceId, HTMLElement>());
  const stripRef = useRef<HTMLDivElement | null>(null);
  /** The strip with the host's space after it: the room the fit divides. */
  const roomRef = useRef<HTMLDivElement | null>(null);
  const sidebarSlotRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const spacerRef = useRef<HTMLDivElement | null>(null);
  const moveErrorClose = useRef<HTMLButtonElement>(null);

  // The editor, the confirmation, and the menus all sit outside every Wall,
  // so a capture-phase command-mode shortcut would still fire behind them.
  useDialogKeyboardOwner(
    renamingId !== null || confirmation !== null || moveError !== null || menu !== null || overflowMenu,
    acquireChromeKeyboardLease,
  );

  const activate = useCallback((id: WorkspaceId) => {
    getWallHandle(id)?.enterCommandMode();
    setActiveWorkspace(id);
  }, []);

  // The TODO pill's or blocked mark's click: activation entering the next
  // member of its kind as a click on it would — or plain activation in command
  // mode when none is any more, never a rename — and, from the pill, a
  // spotlight on the pill it landed on (`docs/specs/layout.md` → "Workspace tabs").
  const enterNext = useCallback((id: WorkspaceId, kind: NextMemberKind) => {
    const target = getWallHandle(id)?.enterNextMember(kind) ?? null;
    if (target === null) {
      activate(id);
      return;
    }
    setActiveWorkspace(id);
    if (kind === 'todo') spotlightTodo(target);
  }, [activate]);
  const peekNext = useCallback((id: WorkspaceId, kind: NextMemberKind) => getWallHandle(id)?.peekNextMember(kind) ?? null, []);

  // Before the tween and the fit: both measure where the main tabs begin.
  useMainColumnAlignment(sidebarSlotRef, sidebar);
  // A menu holds the anchor it opened at, so the tabs moving under it close it.
  const expanded = sidebar !== null && !sidebar.collapsed;
  useLayoutEffect(() => () => { closeWorkspaceMenu(); closeOverflowMenu(); }, [expanded]);
  useWorkspaceTabTween(stripRef);

  // Which main tabs fit at their natural widths, the rest going behind "N more…"
  // (`docs/specs/layout.md` → "Workspace tabs"). After the tween's play, so a
  // change it publishes is captured and tweened by the next commit. Every tab
  // stays mounted, a hidden one out of flow, so each width is its own.
  const fit = useCallback(() => {
    const list = listRef.current;
    const spacer = spacerRef.current;
    const more = moreRef.current;
    const controls = controlsRef.current;
    if (!list || !spacer || !more || !controls) return;
    // Unlaid out (`display: none`, jsdom): no room is known, so none is short.
    const space = list.clientWidth + spacer.clientWidth;
    if (space === 0) {
      setOverflowWorkspaces([]);
      return;
    }
    const state = getWorkspacesSnapshot();
    const ids = state.workspaces.map((workspace) => workspace.id).filter((id) => id !== state.sidebar?.id);
    const { renamingId: renaming } = getWorkspaceUiSnapshot();
    setOverflowWorkspaces(fitWorkspaceTabs({
      ids,
      widths: new Map(ids.map((id) => {
        const tab = tabElementsRef.current.get(id);
        return [id, tab ? settledWidth(tab) : 0];
      })),
      // The list and the host's space share what the sidebar's slot leaves;
      // the space keeps its floor, and `+` (with any host control) its width.
      room: space - STRIP_SPACE_FLOOR_PX - controls.offsetWidth,
      gap: STRIP_GAP_PX,
      moreWidth: settledWidth(more),
      pinned: new Set(ids.filter((id) => isWorkspaceShown(id, state) || id === renaming || id === draggingRef.current)),
    }));
  }, []);
  // On what decides it — the tabs, which is shown, the rename, the drag. The
  // observer below takes every change of width, an Activity mark's included.
  useLayoutEffect(fit, [fit, snapshot, renamingId, draggingId]);
  // A tab's width can change without the strip rendering (its TODO pill), and
  // the window's resize never renders it.
  const [resizeObserver] = useState(() => (typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => fit())));
  useLayoutEffect(() => {
    if (!resizeObserver) return;
    const elements = [roomRef.current, spacerRef.current, moreRef.current, controlsRef.current];
    for (const element of elements) if (element) resizeObserver.observe(element);
    // Each its own, never `disconnect`: the tabs' refs observe theirs.
    return () => { for (const element of elements) if (element) resizeObserver.unobserve(element); };
  }, [resizeObserver]);
  // The strip's overflow is its own; gone with it, nothing is hidden.
  useLayoutEffect(() => () => setOverflowWorkspaces([]), []);

  // Stable across renders: the tab's own `data-workspace-tab` says which entry
  // it is, and the returned cleanup is what React 19 calls on detach.
  const registerElement = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const id = element.dataset.workspaceTab!;
    tabElementsRef.current.set(id, element);
    resizeObserver?.observe(element);
    return () => {
      tabElementsRef.current.delete(id);
      resizeObserver?.unobserve(element);
    };
  }, [resizeObserver]);

  // An emptied editor hands the name back to auto-naming; an untouched one
  // never submits (`submitUntouched` below), so opening it cannot pin an
  // auto-name (`docs/specs/layout.md` → "Workspace names").
  const finishRename = useCallback((id: WorkspaceId, value: string) => {
    // A Workspace that began a move while the editor was open keeps its name.
    nameWorkspace(id, value.trim() ? value : null);
    setRenamingWorkspace(null);
  }, []);
  const cancelRename = useCallback(() => setRenamingWorkspace(null), []);

  // The cross-Window hooks are read through a ref refreshed each render, so a
  // host that supplies them after first paint is not captured stale by the
  // controller.
  const windowHooksRef = useRef({ onDragOutsideWindow, onDragBackInsideStrip, onDropOnOtherWindow, onDragCancelled });
  windowHooksRef.current = { onDragOutsideWindow, onDragBackInsideStrip, onDropOnOtherWindow, onDragCancelled };

  const dragRef = useRef<ReturnType<typeof createWorkspaceStripDrag> | null>(null);
  if (dragRef.current === null) {
    dragRef.current = createWorkspaceStripDrag({
      order: () => getWorkspacesSnapshot().workspaces.map((workspace) => workspace.id),
      // A tab in the dropdown is no place to drag past.
      tabElement: (id) => {
        const element = tabElementsRef.current.get(id);
        return element?.matches(SHOWN_TAB_SELECTOR) ? element : null;
      },
      stripRect: () => stripRef.current?.getBoundingClientRect() ?? null,
      move: (id, toIndex) => { moveWorkspace(id, toIndex); },
      setDragging: setDraggingId,
      onDragOutsideWindow: (point) => windowHooksRef.current.onDragOutsideWindow?.(point),
      onDragBackInsideStrip: () => windowHooksRef.current.onDragBackInsideStrip?.(),
      onDropOnOtherWindow: (id, point, insideStrip) =>
        windowHooksRef.current.onDropOnOtherWindow?.(id, point, insideStrip),
      onDragCancelled: () => windowHooksRef.current.onDragCancelled?.(),
    });
  }
  const drag = dragRef.current;
  useEffect(() => () => drag.dispose(), [drag]);
  const press = useCallback(
    (id: WorkspaceId, event: ReactPointerEvent<HTMLElement>) => drag.press(id, event.nativeEvent),
    [drag],
  );

  // Anchored to the Window's content area, not the tab: a 24px tab is too small
  // a box to center a dialog over, and every Wall shares one grid cell, so the
  // confirmation lands in the same place whichever Workspace it is about. No
  // Window (Storybook) leaves it viewport-centered.
  const confirmTarget = useMemo(
    () => (confirmation || moveError ? document.querySelector<HTMLElement>('[data-workspace-content]') : null),
    [confirmation, moveError],
  );

  // One union per tab, computed in the loop it is rendered in: every tab shows
  // its TODO pill, the visible one included, so selecting a Workspace never
  // makes its pill appear or vanish.
  // "N more…" keeps its own entry, as one more tab would.
  const unionsRef = useRef(new Map<WorkspaceId | typeof WORKSPACE_MORE, WorkspaceUnion>());
  // Closed Workspaces leave the strip and must leave this cache with them, or a
  // long session accumulates one entry per Workspace it ever had.
  for (const key of unionsRef.current.keys()) {
    if (key !== WORKSPACE_MORE && !workspaces.some((workspace) => workspace.id === key)) unionsRef.current.delete(key);
  }
  const unionFor = (key: WorkspaceId | typeof WORKSPACE_MORE, members: Iterable<string>, shown: boolean): WorkspaceUnion => {
    const projected = computeWorkspaceUnion(members, activity);
    const previous = unionsRef.current.get(key);
    // One uninterrupted ringing interval per hidden tab: while the Workspace
    // stays ringing its summons is the first moment it did, so attending the
    // member that set `ringingSince` must not advance it to a survivor's later
    // start and re-burst the tab. The visible tab wears no inset, so it carries
    // nothing: leaving it clocks the summons from the rings still sounding.
    const next = !shown && previous?.ringing && projected.ringing
      ? { ...projected, ringingSince: previous.ringingSince }
      : projected;
    // Hand back the previous object when nothing in it changed, so a memoized
    // tab re-renders only when its own indicators do.
    if (previous && previous.ringing === next.ringing && previous.todo === next.todo
      && previous.phase === next.phase && previous.count === next.count && previous.ringingSince === next.ringingSince) return previous;
    unionsRef.current.set(key, next);
    return next;
  };

  const menuWorkspace = menu ? workspaces.find((workspace) => workspace.id === menu.id) : undefined;
  const hidden = new Set(overflowIds);

  // A tab's selected look and its `×` follow what is on screen; its rename on
  // click follows the keyboard.
  const renderTab = (workspace: (typeof workspaces)[number]) => {
    const shown = isWorkspaceShown(workspace.id, snapshot);
    return (
      <WorkspaceTab
        key={workspace.id}
        id={workspace.id}
        name={workspace.name}
        nameIsAuto={workspace.nameIsAuto}
        shown={shown}
        overflowed={hidden.has(workspace.id)}
        holdsKeyboard={workspace.id === activeId}
        sidebar={workspace.id === sidebar?.id ? (sidebar.collapsed ? 'collapsed' : 'expanded') : null}
        union={unionFor(workspace.id, membership.get(workspace.id) ?? [], shown)}
        renaming={renamingId === workspace.id}
        dragging={draggingId === workspace.id}
        registerElement={registerElement}
        onActivate={activate}
        onEnterNext={enterNext}
        onPeekNext={peekNext}
        onStartRename={requestWorkspaceRename}
        onFinishRename={finishRename}
        onCancelRename={cancelRename}
        onRequestClose={requestWorkspaceClose}
        onOpenMenu={requestWorkspaceMenu}
        onPress={press}
        wasDragged={drag.dragged}
      />
    );
  };
  const pinned = sidebar ? workspaces.find((workspace) => workspace.id === sidebar.id) : undefined;
  const hiddenWorkspaces = workspaces.filter((workspace) => hidden.has(workspace.id));

  // The strip and the host's space after it fill the host's room: tabs at
  // their natural widths, "N more…" for those with no room, `+`. The sidebar's tab leads
  // them and never overflows, its slot reaching over the sidebar column while
  // expanded. The slot's padding, not a flex gap, spaces the main tabs from it,
  // so all the space between them is the slot's. The store keeps the sidebar
  // first, so DOM order is strip order.
  return (
    <div ref={roomRef} className={clsx('flex min-w-0 flex-1 items-end', className)}>
      <div ref={stripRef} data-workspace-strip className="flex min-w-0 items-end self-stretch">
        {pinned && (
          <div ref={sidebarSlotRef} {...gapAttributes} data-workspace-strip-sidebar className="flex shrink-0 items-end self-stretch pr-1.5">
            {renderTab(pinned)}
          </div>
        )}
        {/* `relative`: a hidden tab is placed, unseen, inside the list. Clipping
            is the last resort of a shown tab wider than the whole room. */}
        <div ref={listRef} className="relative flex min-w-0 items-end gap-1.5 overflow-hidden">
          {workspaces.filter((workspace) => workspace !== pinned).map(renderTab)}
          <WorkspaceMore
            ref={moreRef}
            count={overflowIds.length}
            union={unionFor(WORKSPACE_MORE, overflowIds.flatMap((id) => membership.get(id) ?? []), false)}
            open={overflowMenu}
          />
          <div ref={controlsRef} className="flex shrink-0 items-end gap-1.5">
            <button
              type="button"
              data-workspace-new
              className={chromeButton({ kind: 'icon', class: 'mb-0.5 shrink-0' })}
              aria-label="New workspace"
              title="New workspace"
              onClick={() => { void enterWorkspace(createWorkspace().id); }}
            >
              <PlusIcon size={12} weight="bold" aria-hidden="true" />
            </button>
            {afterNew}
          </div>
        </div>
        {overflowMenu && hiddenWorkspaces.length > 0 && (
          <RowMenu
            anchor={workspaceTabElement(WORKSPACE_MORE)}
            widthPx={OVERFLOW_MENU_WIDTH_PX}
            items={hiddenWorkspaces.map((workspace): RowMenuItem => ({
              key: workspace.id,
              label: workspace.name,
              // The tab's own union, projected as it rendered above.
              hint: attentionHint(unionsRef.current.get(workspace.id)!),
              run: () => activate(workspace.id),
            }))}
            onClose={closeOverflowMenu}
            rowAttribute="data-workspace-more-item"
            label="More workspaces"
            data-workspace-more-menu=""
          />
        )}
        {menu && menuWorkspace && (
          <WorkspaceTabMenu
            // Beside the sidebar's tab, which is keyed by the same id.
            key={`menu:${menu.id}`}
            menu={menu}
            workspace={menuWorkspace}
            onMoveToNewWindow={onMoveToNewWindow}
            onlyWorkspace={workspaces.length === 1}
            onActivate={activate}
          />
        )}
        {/* Rename owns its input until it ends, and the confirmation waits behind
            it; a refusal waits behind both (`docs/specs/layout.md` → "Workspace
            lifecycle"). */}
        {moveError && !confirmation && !renamingId && (
          <ModalFrame titleId="workspace-move-error" targetElement={confirmTarget} initialFocusRef={moveErrorClose}
            onEscape={() => setWorkspaceMoveError(null)} className={clsx("w-80 max-w-full overflow-auto text-sm", OVERLAY_MAX_HEIGHT.modal)}>
            <h2 id="workspace-move-error" className="mb-2 font-semibold">Move could not complete</h2>
            <p role="alert" className="mb-3 break-words">{moveError.reason}</p>
            <ModalChoiceButton ref={moveErrorClose} choiceKey="Esc" tone="primary" onClick={() => setWorkspaceMoveError(null)}>Close</ModalChoiceButton>
          </ModalFrame>
        )}
        {confirmation && !renamingId && (
          <WorkspaceKillConfirm
            char={confirmation.char}
            title={confirmation.title}
            detail={confirmation.detail}
            cancelHint={confirmation.cancelHint}
            canConfirm={confirmation.canConfirm}
            targetElement={confirmTarget}
            onConfirm={() => settleConfirmation(confirmation, true)}
            onCancel={() => settleConfirmation(confirmation, false)}
          />
        )}
      </div>
      <div ref={spacerRef} {...gapAttributes} className="min-w-8 flex-1 self-stretch" />
    </div>
  );
}

/** The list's `gap-1.5`, which follows each tab and "N more…". */
const STRIP_GAP_PX = 6;
/** The host's space after the strip never shrinks below this (`min-w-8`), so a
 *  title bar keeps somewhere to drag the window by. */
const STRIP_SPACE_FLOOR_PX = 32;
/** Fixed for the anchor's start/end flip; a long name truncates. */
const OVERFLOW_MENU_WIDTH_PX = 260;

/** Out of flow and unseen, but laid out at its natural width for the fit. */
const MEASURE_ONLY_STYLE = { position: 'absolute', left: 0, top: 0, visibility: 'hidden' } as const;

/** What a dropdown row says its Workspace owes, in the tab's own order. */
function attentionHint(union: WorkspaceUnion): string | undefined {
  const parts = [union.ringing && 'ringing', union.todo && 'TODO', union.phase && programPhaseLabel(union.phase)].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** A union's marks on a tab-shaped control: the blocked mark, which takes the
 *  TODO pill's place while any member is blocked (the TODO itself stands), the
 *  pill, and the alarm inset's burst while `ringing` shows it. */
function useUnionMarks(union: WorkspaceUnion, ringing: boolean) {
  const blocked = union.phase === 'blocked';
  const todoPill = useTodoPillContent(union.todo, blocked);
  const burst = useAlertRingBurst(
    ringing ? 'ringing' : null,
    union.ringingSince === null ? null : { startedAt: union.ringingSince },
  );
  return { blocked, todoPill, burst };
}

/**
 * "N more…": the main tabs the strip has no room for, opening them as a
 * dropdown. It wears what they owe together, as one more hidden tab would: the
 * alarm inset, the blocked mark, the TODO pill. With nothing hidden it stays
 * laid out, unseen, so the fit knows its width.
 */
const WorkspaceMore = memo(function WorkspaceMore({ ref, count, union, open }: {
  ref: Ref<HTMLButtonElement>;
  count: number;
  union: WorkspaceUnion;
  open: boolean;
}) {
  const { blocked, todoPill, burst } = useUnionMarks(union, union.ringing);
  const shown = count > 0;
  const label = `${count} more ${count === 1 ? 'workspace' : 'workspaces'}${union.count > 0 ? `, ${union.count} needing attention` : ''}`;
  return (
    <button
      ref={ref}
      type="button"
      data-workspace-more={shown ? 'shown' : 'measure'}
      className={clsx(DOOR_TAB_CLASS, 'w-max shrink-0 gap-1 px-2.5', HEADER_PALETTE.inactive)}
      style={shown ? TAB_INACTIVE_FADE_STYLE : { ...TAB_INACTIVE_FADE_STYLE, ...MEASURE_ONLY_STYLE }}
      inert={!shown}
      aria-hidden={shown ? undefined : true}
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={() => (open ? closeOverflowMenu() : openOverflowMenu())}
    >
      <span className="whitespace-pre">{`${Math.max(count, 1)} more…`}</span>
      {blocked && <ProgramStatusSlot phase="blocked" />}
      {todoPill.visible && (
        <span
          className={clsx('todo-pill-shell text-xs font-semibold', TODO_PILL_TRACKING_CLASS)}
          data-flourishing={todoPill.flourishing ? 'true' : 'false'}
        >
          {todoPill.body}
        </span>
      )}
      {union.ringing && <AlertRingInset ground="header-inactive" burst={burst} className={TERMINAL_TOP_RADIUS_CLASS} />}
    </button>
  );
});

/** The `×`'s box, which the rename editor keeps as slack. */
const TAB_CLOSE_SLOT_CLASS = 'flex h-full shrink-0 items-center pl-0.5 pr-2';
/** The button in that slot: the `×`, or the sidebar's toggle. */
const TAB_END_BUTTON_CLASS = clsx(TAB_CLOSE_SLOT_CLASS, 'rounded hover:bg-current/10');

/** A tab's TODO pill or blocked mark: its name, tooltip, and click. Where it
 *  lands depends on the Wall's selection, which renders nothing here, so the
 *  tooltip is read as the pointer or focus arrives and after each click moves
 *  it on. */
function useNextMemberButton(
  id: WorkspaceId,
  name: string,
  kind: NextMemberKind,
  onEnterNext: (id: WorkspaceId, kind: NextMemberKind) => void,
  onPeekNext: (id: WorkspaceId, kind: NextMemberKind) => string | null,
  wasDragged: () => boolean,
) {
  const [target, setTarget] = useState<string | null>(null);
  const noun = kind === 'todo' ? 'TODO' : 'blocked';
  const peek = () => setTarget(onPeekNext(id, kind));
  return {
    'aria-label': `Next ${noun} in ${name}`,
    title: target === null ? `Next ${noun} in ${name}` : `Next ${noun}: ${target}`,
    onMouseEnter: peek,
    onFocus: peek,
    onClick: () => {
      if (wasDragged()) return;
      onEnterNext(id, kind);
      peek();
    },
  };
}

/** Memoized: every callback below is stable and takes the Workspace id, so a tab
 *  re-renders only when its own name, state, or union changes. */
const WorkspaceTab = memo(function WorkspaceTab({
  id,
  name,
  nameIsAuto,
  shown,
  overflowed,
  holdsKeyboard,
  sidebar,
  union,
  renaming,
  dragging,
  registerElement,
  onActivate,
  onEnterNext,
  onPeekNext,
  onStartRename,
  onFinishRename,
  onCancelRename,
  onRequestClose,
  onOpenMenu,
  onPress,
  wasDragged,
}: {
  id: WorkspaceId;
  name: string;
  nameIsAuto: boolean;
  /** On screen: the selected look, and the `×`. */
  shown: boolean;
  /** In the "N more…" dropdown: mounted, measured, never seen. */
  overflowed: boolean;
  /** Holding the keyboard: a click renames rather than activates. */
  holdsKeyboard: boolean;
  /** The sidebar's tab: never dragged, and its toggle in the `×`'s place. */
  sidebar: 'expanded' | 'collapsed' | null;
  union: WorkspaceUnion;
  renaming: boolean;
  dragging: boolean;
  registerElement: (element: HTMLElement | null) => (() => void) | undefined;
  onActivate: (id: WorkspaceId) => void;
  onEnterNext: (id: WorkspaceId, kind: NextMemberKind) => void;
  /** The label of the Surface the pill's or blocked mark's click would enter, or null. */
  onPeekNext: (id: WorkspaceId, kind: NextMemberKind) => string | null;
  onStartRename: (id: WorkspaceId) => void;
  onFinishRename: (id: WorkspaceId, value: string) => void;
  onCancelRename: () => void;
  onRequestClose: (id: WorkspaceId) => void;
  /** Open the tab's context menu under it; `keyboard` when a key opened it,
   *  so Escape hands focus back to the tab. */
  onOpenMenu: (id: WorkspaceId, keyboard: boolean) => void;
  onPress: (id: WorkspaceId, event: ReactPointerEvent<HTMLElement>) => void;
  wasDragged: () => boolean;
}) {
  // The TODO pill shows whichever Workspace is visible, as a pane's does. The
  // alarm inset is a hidden Workspace's summons: a shown one's panes ring.
  const showAlarmInset = !shown && union.ringing;
  const { blocked, todoPill, burst } = useUnionMarks(union, showAlarmInset);
  const endSlot = sidebar !== null || shown;
  const toggleLabel = sidebar === 'expanded' ? 'Collapse sidebar' : 'Expand sidebar';
  const showTodoPill = todoPill.visible;
  const named = [name, union.phase && programPhaseLabel(union.phase)].filter(Boolean).join(', ');
  const label = (showAlarmInset || union.todo) && union.count > 0
    ? `${named}, ${union.count} needing attention` : named;
  const nextTodoButton = useNextMemberButton(id, name, 'todo', onEnterNext, onPeekNext, wasDragged);
  const nextBlockedButton = useNextMemberButton(id, name, 'blocked', onEnterNext, onPeekNext, wasDragged);

  return (
    <div
      ref={registerElement}
      data-workspace-tab={id}
      data-workspace-tab-shown={shown ? 'true' : 'false'}
      data-workspace-tab-sidebar={sidebar ?? undefined}
      data-workspace-tab-overflow={overflowed ? '' : undefined}
      inert={overflowed}
      aria-hidden={overflowed ? true : undefined}
      role="group"
      className={clsx(
        DOOR_TAB_CLASS,
        // Natural width always: one with no room goes into the dropdown.
        'w-max shrink-0',
        HEADER_PALETTE[shown ? 'active' : 'inactive'],
        dragging && 'opacity-60',
      )}
      // No Door floor: a short name keeps its own width.
      style={{ ...(!shown && TAB_INACTIVE_FADE_STYLE), minWidth: 0, ...(overflowed && MEASURE_ONLY_STYLE) }}
      onPointerDown={(event) => {
        // The close button has its own click, and a press inside the open rename
        // editor is a text selection — neither may start a reorder drag. The
        // sidebar never moves.
        if (renaming || sidebar) return;
        if (event.target instanceof Element && event.target.closest('[data-workspace-tab-close]')) return;
        onPress(id, event);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        // A middle-click in the open rename editor is a paste (the primary
        // selection on Linux), never the close verb.
        if (event.target instanceof Element && event.target.closest('[data-workspace-rename-for]')) return;
        event.preventDefault();
        onRequestClose(id);
      }}
      onContextMenu={(event) => {
        // The rename editor keeps the platform's own text menu.
        if (renaming) return;
        event.preventDefault();
        onOpenMenu(id, false);
      }}
      onKeyDown={(event) => {
        if (renaming || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
        event.preventDefault();
        event.stopPropagation();
        onOpenMenu(id, true);
      }}
    >
      {renaming ? (
        <div className="grid h-full min-w-0 flex-1">
          {/* The tab as it was, unseen and sharing the editor's cell: the space
              its `×` held is slack the draft fills before the tab has to grow. */}
          <span data-workspace-rename-slack aria-hidden="true" className="invisible col-start-1 row-start-1 flex">
            <span className={clsx('whitespace-pre pl-2.5', endSlot ? 'pr-1' : 'pr-2.5', nameIsAuto && AUTO_NAME_CLASS)}>{name}</span>
            {endSlot && <span className={TAB_CLOSE_SLOT_CLASS}><XIcon size={11} weight="bold" /></span>}
          </span>
          <InlineEditInput
            data-workspace-rename-for={id}
            initialValue={name}
            // Content-box, so the floor less its padding fills the cell.
            className="col-start-1 row-start-1 box-content h-full min-w-[calc(100%-1.25rem)] bg-transparent px-2.5 text-sm outline-none"
            fitDraft
            blurAction="submit"
            submitUntouched={false}
            onSubmit={(value) => onFinishRename(id, value)}
            onCancel={onCancelRename}
          />
        </div>
      ) : (
        <>
          <button
            type="button"
            className={clsx(
              'flex h-full min-w-0 flex-1 items-center overflow-hidden pl-2.5 text-left',
              blocked || showTodoPill || endSlot ? 'pr-1' : 'pr-2.5',
            )}
            aria-label={label}
            title={label}
            aria-description="Right-click or press Shift+F10 for workspace actions."
            aria-current={shown ? 'true' : undefined}
            onClick={() => {
              if (wasDragged()) return;
              if (holdsKeyboard) onStartRename(id);
              else onActivate(id);
            }}
          >
            <span className={clsx('min-w-0 truncate', nameIsAuto && AUTO_NAME_CLASS)}>{name}</span>
            {union.phase === 'working' && <ProgramStatusSlot phase="working" className="ml-1" />}
          </button>
          {/* This and the pill are siblings of the tab's button, never inside
              it: each its own click target, reached by the keyboard as one. */}
          {blocked && (
            <button
              type="button"
              data-workspace-tab-blocked={id}
              className={clsx(
                // Where the slot sat inside the name button: its `ml-1` is now
                // that button's `pr-1`, and that button's right padding this
                // margin, so neither the name nor what follows moves.
                'flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded',
                // Dimmed, never resized, under the pointer: 70% still reads on
                // the inactive and the active tab in both themes.
                PRESS_SHRINK_CLASS, 'hover:opacity-70',
                'focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-current',
                endSlot ? 'mr-1' : 'mr-2.5',
              )}
              {...nextBlockedButton}
            >
              <ProgramStatusSlot phase="blocked" />
            </button>
          )}
          {showTodoPill && (
            <button
              type="button"
              data-workspace-tab-todo={id}
              className={clsx(
                // Borderless text, as a Door's pill, on a rounded hit area that
                // takes the washes: 20px tall in the 24px tab, its text where
                // the tab's padding put it.
                'todo-pill-shell shrink-0 cursor-pointer rounded px-1 py-0.5 text-xs font-semibold',
                TODO_PILL_TRACKING_CLASS,
                PRESS_SHRINK_CLASS, 'hover:bg-current/10 active:bg-current/20',
                // Current-coloured, as a theme's focus ring can match the active tab.
                'focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-current',
                !endSlot && 'mr-1.5',
              )}
              data-flourishing={todoPill.flourishing ? 'true' : 'false'}
              {...nextTodoButton}
            >
              {todoPill.body}
            </button>
          )}
        </>
      )}
      {sidebar !== null && !renaming && (
        <button
          type="button"
          data-workspace-sidebar-toggle={id}
          className={TAB_END_BUTTON_CLASS}
          aria-label={toggleLabel}
          aria-pressed={sidebar === 'expanded'}
          title={toggleLabel}
          onClick={(event) => {
            event.stopPropagation();
            toggleSidebar();
          }}
        >
          <SidebarSimpleIcon size={11} weight={sidebar === 'expanded' ? 'fill' : 'regular'} aria-hidden="true" />
        </button>
      )}
      {sidebar === null && shown && !renaming && (
        <button
          type="button"
          data-workspace-tab-close={id}
          className={TAB_END_BUTTON_CLASS}
          aria-label={`Close ${name}`}
          title={`Close ${name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRequestClose(id);
          }}
        >
          <XIcon size={11} weight="bold" aria-hidden="true" />
        </button>
      )}
      {showAlarmInset && (
        <AlertRingInset ground="header-inactive" burst={burst} className={TERMINAL_TOP_RADIUS_CLASS} />
      )}
    </div>
  );
});
