/** The tab strip every tabbed browser renderer draws under its header
 *  (docs/specs/dor-browser.md → "Tabs"). */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { clsx } from 'clsx';
import { PlusIcon } from '@phosphor-icons/react';
import { renderModeHasTabs } from 'dor-lib-common/browser-providers';
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { useOccludePaneWebviews } from '../../lib/pane-webview-occlusion';
import { Shortcut } from '../design';
import { getAgentBrowserScreenController, type RenderMode } from './agent-browser-screen';
import { closeTab, runTabCommand } from './browser-tabs';
import { tabDisplayTitle } from './browser-url';

/** How far a press must travel before it drags its tab rather than clicks it. */
const DRAG_THRESHOLD_PX = 4;

/** A press on a tab that may become a drag: where it started, and each tab's
 *  centre then, against which the drop is placed. */
interface TabPress {
  readonly tabId: string;
  readonly x: number;
  readonly centers: readonly number[];
  dragging: boolean;
}

/** The Surface's `tabs`, driven through its screen's. Absent with fewer than
 *  two tabs. Middle-click closes a tab; a double-click on the strip's own
 *  space, between or past the tabs, or its trailing +, opens one where the
 *  Surface offers it; a tab drags to a new place where the Surface can move
 *  one, the pointer captured so the drag survives a pass over a native view. */
export function TabStrip({ surfaceId, tabs }: { surfaceId: string; tabs: readonly AgentBrowserTab[] }) {
  const press = useRef<TabPress | null>(null);
  // A click ending a drag selects nothing.
  const dragged = useRef(false);
  const [drag, setDrag] = useState<{ tabId: string; dx: number } | null>(null);
  if (tabs.length < 2) return null;
  // Read at each event, as the screen registers its tabs after this renders.
  const tabsOf = () => getAgentBrowserScreenController(surfaceId)?.tabs;
  const endPress = (clientX?: number) => {
    const ended = press.current;
    press.current = null;
    setDrag(null);
    if (!ended?.dragging || clientX === undefined) return;
    dragged.current = true;
    const from = tabs.findIndex((tab) => tab.tabId === ended.tabId);
    const center = ended.centers[from] + clientX - ended.x;
    tabsOf()?.move?.(ended.tabId, ended.centers.filter((other, i) => i !== from && other < center).length);
  };
  return (
    <div
      data-tab-strip
      className="flex shrink-0 select-none items-center gap-0.5 overflow-x-auto border-b border-border bg-surface-raised px-1 py-0.5"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) runTabCommand(surfaceId, 'open');
      }}
    >
      {tabs.map((tab) => (
        <div
          key={tab.tabId}
          data-tab-id={tab.tabId}
          title={tab.url}
          className={clsx(
            'group flex min-w-0 max-w-48 cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-xs',
            tab.active ? 'bg-terminal-bg text-foreground' : 'text-muted hover:bg-terminal-bg/60',
            drag?.tabId === tab.tabId && 'relative z-10 bg-terminal-bg',
          )}
          style={drag?.tabId === tab.tabId ? { transform: `translateX(${drag.dx}px)` } : undefined}
          onClick={() => {
            if (dragged.current) dragged.current = false;
            else if (!tab.active) tabsOf()?.select(tab.tabId);
          }}
          onPointerDown={(e) => {
            dragged.current = false;
            if (!tabsOf()?.move || e.button !== 0 || (e.target as Element).closest('button')) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const chips = [...e.currentTarget.parentElement!.querySelectorAll('[data-tab-id]')];
            const centers = chips.map((chip) => {
              const rect = chip.getBoundingClientRect();
              return rect.left + rect.width / 2;
            });
            press.current = { tabId: tab.tabId, x: e.clientX, centers, dragging: false };
          }}
          onPointerMove={(e) => {
            const held = press.current;
            if (held?.tabId !== tab.tabId) return;
            const dx = e.clientX - held.x;
            if (!held.dragging && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
            held.dragging = true;
            setDrag({ tabId: tab.tabId, dx });
          }}
          onPointerUp={(e) => endPress(e.clientX)}
          onPointerCancel={() => endPress()}
          // A middle press would start the browser's autoscroll.
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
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
              'shrink-0 rounded px-0.5 text-muted transition-opacity hover:text-foreground',
              tab.active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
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
    </div>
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

/** The typed confirm before a swap to a renderer that keeps only the active
 *  tab closes the `others`. It takes the keyboard as it appears, so the
 *  typed key is its own. */
function TabSwapConfirm({ others, onContinue, onCancel }: {
  others: number;
  onContinue(): void;
  onCancel(): void;
}) {
  useOccludePaneWebviews(true);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-terminal-bg/95 px-6 text-center outline-none"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'c' || e.key === 'C') onContinue();
        else if (e.key === 'Escape') onCancel();
      }}
    >
      <div className="max-w-sm text-sm text-foreground">
        This view shows one page, so only the active tab is kept.{' '}
        <span className="font-semibold">{others} other tab{others === 1 ? '' : 's'}</span> will be closed.
      </div>
      <div className="text-xs text-muted">
        <Shortcut>c</Shortcut> to continue · <Shortcut>Esc</Shortcut> to cancel
      </div>
    </div>
  );
}
