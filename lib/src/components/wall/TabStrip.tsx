/** The tab strip every tabbed browser renderer draws under its header
 *  (docs/specs/dor-browser.md → "Tabs"). */
import { type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { PlusIcon } from '@phosphor-icons/react';
import { renderModeHasTabs } from 'dor-lib-common/browser-providers';
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { useOccludePaneWebviews } from '../../lib/pane-webview-occlusion';
import { isBrowsableUrl } from '../../lib/platform/browser-automation';
import { answerModalChoice, blockRepeatActivation, HEADER_PALETTE, ModalChoiceButton, useHoldKeysPastClose, modalOverlay, ModalSurface } from '../design';
import { RowMenu, type RowMenuItem } from '../RowMenu';
import { createWorkspaceStripDrag } from '../workspace-strip-drag';
import { getAgentBrowserScreenController, type RenderMode } from './agent-browser-screen';
import { CLOSE_TAB_CHORD, closeTab, RELOAD_CHORD, runTabCommand, tabChordsApply, tabPositionChord } from './browser-tabs';
import { tabDisplayTitle } from './browser-url';
import { useActiveHeader, useDialogKeyboardOwner, WorkspaceShownContext } from './wall-context';

/** The Surface's `tabs`, driven through its screen's. Absent with fewer than
 *  two tabs. Middle-click closes a tab and right-click opens its menu; a
 *  double-click on the strip's own space, between or past the tabs, or its
 *  trailing +, opens one where the Surface offers it; a tab drags to a new
 *  place where the Surface can move one. */
export function TabStrip({ surfaceId, tabs }: { surfaceId: string; tabs: readonly AgentBrowserTab[] }) {
  // Read at each event, as the screen registers its tabs after this renders.
  const tabsOf = () => getAgentBrowserScreenController(surfaceId)?.tabs;
  const stripRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [dragging, setDragging] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ tabId: string; anchor: HTMLElement } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const workspaceShown = useContext(WorkspaceShownContext);
  // A hidden Workspace keeps the strip mounted, but not its portaled menu.
  useEffect(() => { if (!workspaceShown) setMenu(null); }, [workspaceShown]);
  const activeHeader = useActiveHeader(surfaceId);
  const [drag] = useState(() => createWorkspaceStripDrag({
    order: () => tabsRef.current.map((tab) => tab.tabId),
    tabElement: (id) => stripRef.current?.querySelector<HTMLElement>(`[data-tab-id="${id}"]`) ?? null,
    stripRect: () => null,
    move: (id, index) => tabsOf()?.move?.(id, index),
    setDragging,
  }));
  useEffect(() => () => drag.dispose(), [drag]);
  if (tabs.length < 2) return null;
  const menuTab = menu && tabs.find((tab) => tab.tabId === menu.tabId);
  return (
    <div
      ref={stripRef}
      data-tab-strip
      role="tablist"
      className="flex shrink-0 select-none items-center gap-0.5 overflow-x-auto border-b border-border bg-surface-raised px-1 py-0.5"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) runTabCommand(surfaceId, 'open');
      }}
    >
      {tabs.map((tab, i) => (
        <div
          key={tab.tabId}
          data-tab-id={tab.tabId}
          role="tab"
          aria-selected={tab.active}
          title={[tab.url, tabChordsApply(surfaceId) && tabPositionChord(i, tabs.length)].filter(Boolean).join('\n')}
          className={clsx(
            'group flex min-w-0 max-w-48 cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-xs',
            // The selected tab wears its pane header's palette, changing with it.
            tab.active ? HEADER_PALETTE[activeHeader ? 'active' : 'inactive'] : 'text-muted hover:bg-terminal-bg/60',
            dragging === tab.tabId && 'opacity-60',
          )}
          onClick={() => {
            if (!drag.dragged() && !tab.active) tabsOf()?.select(tab.tabId);
          }}
          onPointerDown={(e) => {
            if (tabsOf()?.move && !(e.target as Element).closest('button')) drag.press(tab.tabId, e.nativeEvent);
          }}
          // A middle press would start the browser's autoscroll; a menu's
          // press must not reach the pane, which would take the focus.
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
            if (e.button === 2 || e.ctrlKey) e.stopPropagation();
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ tabId: tab.tabId, anchor: e.currentTarget });
          }}
          onAuxClick={(e) => {
            if (e.button !== 1) return;
            e.preventDefault();
            closeTab(surfaceId, tab.tabId);
          }}
        >
          <span className="truncate">{tabDisplayTitle(tab)}</span>
          <button
            type="button"
            aria-label="Close tab"
            className={clsx(
              'shrink-0 rounded px-0.5 transition-[opacity,color]',
              tab.active ? 'opacity-70 hover:opacity-100' : 'text-muted hover:text-foreground opacity-0 group-hover:opacity-100',
            )}
            onClick={(e) => {
              e.stopPropagation();
              closeTab(surfaceId, tab.tabId);
            }}
          >
            ×
          </button>
        </div>
      ))}
      {tabsOf()?.open && (
        <button
          type="button"
          aria-label="New tab"
          title="New tab"
          className="flex shrink-0 items-center rounded px-1 py-0.5 text-muted hover:bg-terminal-bg/60 hover:text-foreground"
          onClick={() => runTabCommand(surfaceId, 'open')}
        >
          <PlusIcon size={12} />
        </button>
      )}
      {menuTab && <TabMenu key={menuTab.tabId} surfaceId={surfaceId} tab={menuTab} all={tabs} anchor={menu.anchor} onClose={closeMenu} />}
    </div>
  );
}

const TAB_MENU_WIDTH_PX = 272;

/** A tab's context menu, under it. Every close goes through `closeTab`,
 *  right to left, so Reopen brings the tabs back in strip order. */
function TabMenu({ surfaceId, tab, all, anchor, onClose }: {
  surfaceId: string;
  tab: AgentBrowserTab;
  all: readonly AgentBrowserTab[];
  anchor: HTMLElement;
  onClose(): void;
}) {
  useDialogKeyboardOwner(true);
  const tabs = getAgentBrowserScreenController(surfaceId)?.tabs;
  const index = all.indexOf(tab);
  const chord = (text: string) => (tabChordsApply(surfaceId) ? text : undefined);
  const closeEach = (closing: readonly AgentBrowserTab[]) => {
    for (const other of [...closing].reverse()) closeTab(surfaceId, other.tabId);
  };
  const items: RowMenuItem[] = [
    { key: 'reload', label: 'Reload', hint: chord(RELOAD_CHORD), run: () => (tab.active ? runTabCommand(surfaceId, 'reload') : tabs?.reload(tab.tabId)) },
    {
      key: 'duplicate',
      label: 'Duplicate',
      disabledReason: !tabs?.open ? 'A Tool\'s page opens no new tab' : !isBrowsableUrl(tab.url) ? 'This tab has no page to duplicate' : undefined,
      run: () => {
        if (!tabs?.open) return;
        const before = new Set(tabs.snapshot().map((other) => other.tabId));
        tabs.open(tab.url);
        // A renderer that opens at once can place it right after the original.
        const added = tabs.snapshot().find((other) => !before.has(other.tabId));
        if (added) tabs.move?.(added.tabId, index + 1);
      },
    },
    { key: 'close', label: 'Close', hint: chord(CLOSE_TAB_CHORD), separatorBefore: true, run: () => closeTab(surfaceId, tab.tabId) },
    { key: 'close-others', label: 'Close other tabs', run: () => closeEach(all.filter((other) => other !== tab)) },
    {
      key: 'close-right',
      label: 'Close tabs to the right',
      disabledReason: index === all.length - 1 ? 'No tabs to the right' : undefined,
      run: () => closeEach(all.slice(index + 1)),
    },
  ];
  return (
    <RowMenu
      anchor={anchor}
      widthPx={TAB_MENU_WIDTH_PX}
      items={items}
      onClose={onClose}
      rowAttribute="data-tab-menu-item"
      label="Tab actions"
      isolate
      data-tab-menu-for={tab.tabId}
    />
  );
}

/** Holds a swap to a renderer that keeps only the active tab behind
 *  `TabSwapConfirm` while `count` tabs would close to one; `overlay` is the
 *  confirm to draw over the pane. */
export function useTabSwapGate(count: number): { gate(mode: RenderMode, swap: () => void): void; overlay: ReactNode } {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const countRef = useRef(count);
  countRef.current = count;
  const gate = useCallback((mode: RenderMode, swap: () => void) => {
    if (!renderModeHasTabs(mode) && countRef.current >= 2) setPending(() => swap);
    else swap();
  }, []);
  const overlay = pending && (
    <TabSwapConfirm
      others={Math.max(0, count - 1)}
      onContinue={() => {
        setPending(null);
        pending();
      }}
      onCancel={() => setPending(null)}
    />
  );
  return { gate, overlay };
}

/** Where the pane would take the focus, its open confirm takes it instead,
 *  on its default, or itself with none, unless already inside: the confirm
 *  answers its keys, the pane frame never does. False with none open. */
export function focusPaneDialog(pane: HTMLElement | null): boolean {
  const dialog = pane?.querySelector<HTMLElement>('[data-pane-dialog]');
  if (!dialog) return false;
  if (!dialog.contains(document.activeElement)) (dialog.querySelector<HTMLElement>('[data-modal-key="1"]') ?? dialog).focus({ preventScroll: true });
  return true;
}

/** The confirm, over the pane, before a swap to a renderer that keeps only
 *  the active tab closes the `others`. Drawn inside the pane, not as a
 *  window-wide modal: it answers only keys typed into it, so other panes keep
 *  theirs, and it hides and goes inert with its Workspace. It takes the focus as
 *  it appears, or from a press anywhere in it, and holds the dialog lease only
 *  while it has the focus, so a command-mode key typed here is its own. Closed
 *  by any route, it hands the focus back to its pane. */
function TabSwapConfirm({ others, onContinue, onCancel }: {
  others: number;
  onContinue(): void;
  onCancel(): void;
}) {
  // A hidden Workspace keeps it mounted: occlude only while its Workspace shows.
  useOccludePaneWebviews(useContext(WorkspaceShownContext));
  const [focused, setFocused] = useState(true);
  useDialogKeyboardOwner(focused);
  const holdPastClose = useHoldKeysPastClose();
  const ref = useRef<HTMLDivElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    continueRef.current?.focus();
    const pane = ref.current?.parentElement?.closest<HTMLElement>('[tabindex]');
    // The focused button went with it, leaving the focus on <body>.
    return () => { if (!document.activeElement || document.activeElement === document.body) pane?.focus(); };
  }, []);
  return (
    // Stops the pane, which would forward presses and keys, from seeing them.
    <div
      ref={ref}
      data-pane-dialog
      className={clsx(modalOverlay({ scope: 'target' }), 'absolute inset-0 z-10')}
      onMouseDown={(e) => {
        e.stopPropagation();
        // A press off its buttons would focus the pane frame, which its keys never reach.
        if ((e.target as Element).closest('button')) return;
        e.preventDefault();
        continueRef.current?.focus();
      }}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        holdPastClose(e.nativeEvent);
        if (blockRepeatActivation(e.nativeEvent)) return;
        if (e.key === 'Escape') onCancel();
        else answerModalChoice(e.currentTarget, e.nativeEvent);
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <ModalSurface role="dialog" aria-labelledby="tab-swap-title" padding="spacious" align="center">
        <p id="tab-swap-title" className="max-w-sm text-sm text-foreground">This view shows one page, so only the active tab is kept.</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2 text-xs">
          <ModalChoiceButton ref={continueRef} choiceKey="1" tone="primary" onClick={onContinue}>
            Continue and close {others} other tab{others === 1 ? '' : 's'}
          </ModalChoiceButton>
          <ModalChoiceButton choiceKey="Esc" onClick={onCancel}>Cancel</ModalChoiceButton>
        </div>
      </ModalSurface>
    </div>
  );
}
