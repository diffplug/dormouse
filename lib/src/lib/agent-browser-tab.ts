/**
 * A browser tab as reported by agent-browser. The same record shape arrives over
 * two channels — the live stream's `tabs` messages and the CLI's `tab list
 * --json` — so the parse lives here once, shared by the connection (webview) and
 * the host (Node). Some CLI builds report the identifier as `id` instead of
 * `tabId`, so both forms are accepted.
 */
export interface AgentBrowserTab {
  tabId: string;
  title: string | null;
  url: string;
  active: boolean;
}

/** A tab as the daemon lists it, with the browser target it binds when it says. */
export type ListedTab = AgentBrowserTab & { targetId?: string };

export function parseAgentBrowserTabs(raw: unknown): ListedTab[] {
  const tabs: ListedTab[] = [];
  if (!Array.isArray(raw)) return tabs;
  for (const tab of raw) {
    const tabId = typeof tab?.tabId === 'string' ? tab.tabId : tab?.id;
    if (typeof tabId !== 'string' || !tabId) continue;
    tabs.push({
      tabId,
      title: typeof tab.title === 'string' ? tab.title : null,
      url: typeof tab.url === 'string' ? tab.url : '',
      active: tab.active === true,
      ...(typeof tab.targetId === 'string' ? { targetId: tab.targetId } : {}),
    });
  }
  return tabs;
}
