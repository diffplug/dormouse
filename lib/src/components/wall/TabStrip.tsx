/** The tab strip every tabbed browser renderer draws under its header
 *  (docs/specs/dor-browser.md → "Tabs"). */
import { clsx } from 'clsx';
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { tabDisplayTitle } from './browser-url';

/** Absent with fewer than two tabs. Middle-click closes a tab; a double-click
 *  on the strip's own space, between or past the tabs, opens one (`onOpen`). */
export function TabStrip({ tabs, onSelect, onClose, onOpen }: {
  tabs: readonly AgentBrowserTab[];
  onSelect(tabId: string): void;
  onClose(tabId: string): void;
  onOpen?(): void;
}) {
  if (tabs.length < 2) return null;
  return (
    <div
      data-tab-strip
      className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-surface-raised px-1 py-0.5"
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget) onOpen?.();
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
          )}
          onClick={() => {
            if (!tab.active) onSelect(tab.tabId);
          }}
          // A middle press would start the browser's autoscroll.
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
          onAuxClick={(e) => {
            if (e.button !== 1) return;
            e.preventDefault();
            onClose(tab.tabId);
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
              onClose(tab.tabId);
            }}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
