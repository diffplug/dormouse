/**
 * A `webview` Surface's tabs (docs/specs/webview-pane.md -> "Lifetime"): one
 * pane webview per tab, created when the tab is first shown. Kept per Surface,
 * not per panel, so a remount or a move between Workspaces finds every tab
 * and its page where it was.
 */
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { getPlatform } from '../../lib/platform';
import { isBrowsableUrl } from '../../lib/platform/browser-automation';
import type { PaneWebviewEvent, PaneWebviewHost, PaneWebviewPage } from '../../lib/platform/types';
import { browserTabsFromParams, browserUrlFromParams, savedTabsParams } from './browser-surface';
import type { BrowserTabs } from './browser-tabs';

/** One tab. Its `tabId` is its view's id with the host. */
export interface WebviewTab extends AgentBrowserTab {
  /** What its view opens at: the newest http(s) page it reported, else the
   *  address it was given. */
  readonly target: string;
}

/** The host id of the Surface's `n`th view: the first is the Surface id
 *  itself, every later one `<surfaceId>#<n>`. */
function viewId(surfaceId: string, n: number): string {
  return n === 0 ? surfaceId : `${surfaceId}#${n}`;
}

/** The `n` of the view `activeView` in params names, or null when it names
 *  none of this Surface's. Params come off the persisted session blob, and a
 *  view id naming another Surface's would adopt that Surface's page. */
function viewIndex(surfaceId: string, value: unknown): number | null {
  if (value === surfaceId) return 0;
  if (typeof value !== 'string' || !value.startsWith(`${surfaceId}#`)) return null;
  const n = value.slice(surfaceId.length + 1);
  return /^[1-9]\d{0,8}$/.test(n) ? Number(n) : null;
}

export class WebviewTabs {
  private tabs: WebviewTab[];
  /** Never reused while this Surface's tabs live, so a closed view's late
   *  report can reach no other tab. */
  private next: number;
  private readonly listeners = new Set<() => void>();
  private readonly handlers = new Map<string, (event: PaneWebviewEvent) => void>();
  private readonly unsubscribe: () => void;
  /** What the screen controller registers (docs/specs/dor-browser.md -> "Tabs"). */
  readonly api: BrowserTabs;

  /** The tabs `params` name, the active one keeping the view `activeView`
   *  names (a move to another window adopts it), the rest unopened. */
  constructor(readonly surfaceId: string, params: unknown, private readonly host: PaneWebviewHost) {
    const saved = browserTabsFromParams(params);
    const targets = saved?.urls ?? [browserUrlFromParams(params) ?? ''];
    const active = saved?.active ?? 0;
    const shown = viewIndex(surfaceId, (params as { activeView?: unknown } | null | undefined)?.activeView) ?? 0;
    this.next = shown + 1;
    this.tabs = targets.map((target, i) => ({
      tabId: i === active ? viewId(surfaceId, shown) : viewId(surfaceId, this.next++),
      target,
      url: target,
      title: null,
      active: i === active,
    }));
    this.api = {
      snapshot: () => this.tabs,
      select: (tabId) => this.select(tabId),
      close: (tabId) => this.close(tabId),
      open: () => this.open('about:blank'),
      chords: true,
    };
    this.unsubscribe = host.onEvent((event) => {
      if (!this.tabs.some((tab) => tab.tabId === event.id)) return;
      if (event.kind === 'page') this.report(event.id, event);
      const handler = this.handlers.get(event.id);
      if (handler) handler(event);
      // No panel shows this page, so nobody can be asked.
      else if (event.kind === 'dialog') host.answer(event.id, false);
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** In strip order; the same array until a tab changes. */
  snapshot = (): readonly WebviewTab[] => this.tabs;

  active(): WebviewTab {
    return this.tabs.find((tab) => tab.active)!;
  }

  /** Hear `id`'s events, which the shown tab's panel answers; returns the
   *  unsubscribe. A dialog from a view nobody hears is answered no. */
  listen(id: string, handler: (event: PaneWebviewEvent) => void): () => void {
    this.handlers.set(id, handler);
    return () => { if (this.handlers.get(id) === handler) this.handlers.delete(id); };
  }

  /** A blank tab or `target`, at the end of the strip and active. */
  open(target: string): void {
    const tab = { tabId: viewId(this.surfaceId, this.next++), target, url: target, title: null, active: true };
    this.set([...this.tabs.map((other) => ({ ...other, active: false })), tab]);
  }

  select(tabId: string): void {
    if (!this.tabs.some((tab) => tab.tabId === tabId && !tab.active)) return;
    this.set(this.tabs.map((tab) => ({ ...tab, active: tab.tabId === tabId })));
  }

  /** Close the tab and its view; a closed active tab hands over to its right
   *  neighbour, else its left. The last tab never closes. */
  close(tabId: string): void {
    const index = this.tabs.findIndex((tab) => tab.tabId === tabId);
    if (index < 0 || this.tabs.length < 2) return;
    this.host.close(tabId);
    const rest = this.tabs.filter((tab) => tab.tabId !== tabId);
    const active = this.tabs[index].active ? (rest[index] ?? rest[index - 1]).tabId : this.active().tabId;
    this.set(rest.map((tab) => ({ ...tab, active: tab.tabId === active })));
  }

  /** Point a tab with no page at `target`, where its view opens. */
  retarget(tabId: string, target: string): void {
    this.set(this.tabs.map((tab) => tab.tabId === tabId ? { ...tab, target, url: target, title: null } : tab));
  }

  /** The page a tab's view reports: shown in its strip and chrome, and an
   *  http(s) one is where it reopens. */
  report(tabId: string, page: Pick<PaneWebviewPage, 'url' | 'title'>): void {
    const tab = this.tabs.find((candidate) => candidate.tabId === tabId);
    if (!tab || !page.url) return;
    const next = { ...tab, url: page.url, title: page.title || null, target: isBrowsableUrl(page.url) ? page.url : tab.target };
    if (next.url === tab.url && next.title === tab.title && next.target === tab.target) return;
    this.set(this.tabs.map((candidate) => candidate === tab ? next : candidate));
  }

  /** The tab a relaunch shows: the one `activeTab` names, or the only page. */
  private savedActive(): WebviewTab | undefined {
    const { activeTab } = savedTabsParams(this.pages(), false);
    return this.tabs.filter((tab) => isBrowsableUrl(tab.target))[activeTab ?? 0];
  }

  private pages(): { url: string; active: boolean }[] {
    return this.tabs.map((tab) => ({ url: tab.target, active: tab.active }));
  }

  /** The params that name these tabs (docs/specs/dor-browser.md -> "Tabs"):
   *  nothing while no tab has a page. */
  params(): Record<string, unknown> {
    const shown = this.savedActive();
    if (!shown) return {};
    return {
      ...savedTabsParams(this.pages(), false),
      url: shown.target,
      activeView: shown.tabId === this.surfaceId ? undefined : shown.tabId,
    };
  }

  /** Destroy every tab's view: a kill, or a swap to another renderer. */
  closeAll(): void {
    for (const tab of this.tabs) this.host.close(tab.tabId);
    this.forget();
  }

  /** Hand the Surface to another window, which adopts the view `params`
   *  names; every other tab's view closes, and reopens its page there. */
  release(): void {
    const kept = this.savedActive()?.tabId;
    for (const tab of this.tabs) if (tab.tabId !== kept) this.host.close(tab.tabId);
    this.forget();
  }

  /** Stop hearing the host, closing nothing. */
  forget(): void {
    this.unsubscribe();
    if (registry.get(this.surfaceId) === this) registry.delete(this.surfaceId);
  }

  private set(tabs: WebviewTab[]): void {
    this.tabs = tabs;
    for (const listener of this.listeners) listener();
  }
}

const registry = new Map<string, WebviewTabs>();

/** The Surface's tabs, made from its params the first time it is shown here. */
export function acquireWebviewTabs(surfaceId: string, params: unknown): WebviewTabs {
  let tabs = registry.get(surfaceId);
  if (!tabs) registry.set(surfaceId, tabs = new WebviewTabs(surfaceId, params, getPlatform().paneWebview!));
  return tabs;
}

/** Destroy every view of the Surface, which no panel may have shown here. */
export function closeWebviewTabs(surfaceId: string, params: unknown): void {
  const tabs = registry.get(surfaceId);
  if (tabs) tabs.closeAll();
  else getPlatform().paneWebview?.close(viewId(surfaceId, viewIndex(surfaceId, (params as { activeView?: unknown } | null | undefined)?.activeView) ?? 0));
}

/** Let go of the Surface's tabs for a move to another window. */
export function releaseWebviewTabs(surfaceId: string): void {
  registry.get(surfaceId)?.release();
}

/** For tests: a suite reusing a Surface id starts from its params. */
export function forgetAllWebviewTabs(): void {
  for (const tabs of [...registry.values()]) tabs.forget();
}
