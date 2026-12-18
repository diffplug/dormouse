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
import { isRecord } from '../../lib/is-record';
import { browserTabsFromParams, browserUrlFromParams, tabPages, tabsToParams } from './browser-surface';
import { runTabCommand, type BrowserTabs } from './browser-tabs';
import { samePage } from './browser-url';

/** One tab. Its `tabId` is its view's id with the host, view `n`. */
export interface WebviewTab extends AgentBrowserTab {
  readonly n: number;
  /** What its view opens at: the newest http(s) page it reported, else the
   *  address it was given. */
  readonly target: string;
  /** A still of its page, for its placeholder while its view is hidden: the
   *  active tab's alone, as no other is drawn. */
  readonly still: ImageBitmap | null;
}

/** The host id of the Surface's view `n`: `<surfaceId>#<n>`, `n` a positive
 *  integer, so no Surface's ids can name another's. */
function viewId(surfaceId: string, n: number): string {
  return `${surfaceId}#${n}`;
}

/** The tabs params name — their targets, the active one, and each one's
 *  view: the number `views` gives it, unless they are not a distinct positive
 *  integer per tab (params come off the persisted session blob), else 1, 2, …. */
function tabsFromParams(params: unknown): { targets: string[]; active: number; views: number[] } {
  const saved = browserTabsFromParams(params);
  const targets = saved?.urls ?? [browserUrlFromParams(params) ?? ''];
  const views = isRecord(params) ? params.views : undefined;
  const valid = Array.isArray(views) && views.length === targets.length && new Set(views).size === views.length
    && views.every((n) => Number.isSafeInteger(n) && n > 0);
  return { targets, active: saved?.active ?? 0, views: valid ? views : targets.map((_, i) => i + 1) };
}

/** The app's CSP admits no `data:` image, so a still is decoded for a canvas. */
async function decodeStill(url: string | null): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
    return await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  } catch {
    return null;
  }
}

export class WebviewTabs implements BrowserTabs {
  private tabs: WebviewTab[];
  /** Never reused while this Surface's tabs live, so a closed view's late
   *  report can reach no other tab. */
  private next: number;
  /** The tabs whose view is open in this window, which a panel places at once. */
  private readonly opened = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly handlers = new Map<string, (event: PaneWebviewEvent) => void>();
  private pendingStill?: { tabId: string; url: string };

  /** The tabs `params` name, each on the view `views` gives it: a move to
   *  another window adopts each as it is first shown there. */
  constructor(readonly surfaceId: string, params: unknown, private readonly host: PaneWebviewHost) {
    const { targets, active, views } = tabsFromParams(params);
    this.next = Math.max(...views) + 1;
    this.tabs = targets.map((target, i) => this.tab(views[i], target, i === active));
  }

  private tab(n: number, target: string, active: boolean): WebviewTab {
    return { tabId: viewId(this.surfaceId, n), n, target, url: target, title: null, active, still: null };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** In strip order; the same array until a tab changes. */
  snapshot = (): readonly WebviewTab[] => this.tabs;

  /** A blank tab or `target`, at the end of the strip and active. */
  open = (target = 'about:blank'): void => {
    this.set([...this.tabs.map((other) => ({ ...other, active: false })), this.tab(this.next++, target, true)]);
  };

  select = (tabId: string): void => {
    if (!this.tabs.some((tab) => tab.tabId === tabId && !tab.active)) return;
    this.set(this.tabs.map((tab) => ({ ...tab, active: tab.tabId === tabId })));
  };

  /** A view never opened has no page to reload: it loads when first shown. */
  reload = (tabId: string): void => {
    if (this.opened.has(tabId)) this.host.history(tabId, 'reload');
  };

  move = (tabId: string, index: number): void => {
    const tab = this.tabs.find((candidate) => candidate.tabId === tabId);
    const rest = this.tabs.filter((candidate) => candidate !== tab);
    if (!tab || this.tabs[index] === tab) return;
    this.set([...rest.slice(0, index), tab, ...rest.slice(index)]);
  };

  /** Close the tab and its view; a closed active tab hands over to its right
   *  neighbour, else its left. The last tab never closes. */
  close = (tabId: string): void => {
    const index = this.tabs.findIndex((tab) => tab.tabId === tabId);
    if (index < 0 || this.tabs.length < 2) return;
    this.closeView(tabId);
    const rest = this.tabs.filter((tab) => tab.tabId !== tabId);
    const active = (this.tabs[index].active ? rest[index] ?? rest[index - 1] : rest.find((tab) => tab.active))!.tabId;
    this.set(rest.map((tab) => ({ ...tab, active: tab.tabId === active })));
  };

  /** Hear `id`'s events, which the shown tab's panel answers; returns the
   *  unsubscribe. A dialog from a view nobody hears is answered no. */
  onViewEvent(id: string, handler: (event: PaneWebviewEvent) => void): () => void {
    this.handlers.set(id, handler);
    return () => { if (this.handlers.get(id) === handler) this.handlers.delete(id); };
  }

  isOpen(tabId: string): boolean {
    return this.opened.has(tabId);
  }

  /** Open the tab's view at `url`, or adopt the one it has, here or in another window. */
  async openView(tabId: string, url: string): ReturnType<PaneWebviewHost['open']> {
    const result = await this.host.open(tabId, url);
    if (result.ok && this.tabs.some((tab) => tab.tabId === tabId)) this.opened.add(tabId);
    return result;
  }

  /** Destroy the tab's view, which its next showing opens anew. */
  closeView(tabId: string): void {
    this.host.close(tabId);
    this.ended(tabId);
  }

  /** Point a tab with no page at `target`, where its view opens. */
  retarget(tabId: string, target: string): void {
    this.update(tabId, (tab) => ({ ...tab, target, url: target, title: null }));
  }

  /** The page a tab's view reports: shown in its strip and chrome, and an
   *  http(s) one is where it reopens. A new URL drops its still. */
  report(tabId: string, page: Pick<PaneWebviewPage, 'url' | 'title'>): void {
    if (!page.url) return;
    this.update(tabId, (tab) => ({
      ...tab,
      url: page.url,
      title: page.title || null,
      target: isBrowsableUrl(page.url) ? page.url : tab.target,
      still: page.url === tab.url ? tab.still : null,
    }));
  }

  /** Keep a still of the active tab's page, unless the page moved on, or
   *  another tab became active, before it came. */
  takeStill(tabId: string): void {
    const tab = this.tabs.find(tab => tab.tabId === tabId);
    if (!tab?.active) return;
    const pending = this.pendingStill = { tabId, url: tab.url };
    void this.host.snapshot(tabId).then(decodeStill).then((still) => {
      if (pending !== this.pendingStill) return still?.close();
      this.pendingStill = undefined;
      if (still) this.update(tabId, tab => ({ ...tab, still }));
    });
  }

  /** The params that name these tabs (docs/specs/dor-browser.md -> "Tabs")
   *  and their views. When only blank tabs remain, clear the closed pages. */
  params(): Record<string, unknown> {
    const named = tabPages(this.tabs.map((tab) => ({ url: tab.target, active: tab.active })));
    const pages = this.tabs.filter((tab) => isBrowsableUrl(tab.target));
    const shown = pages[named?.active ?? 0];
    if (!shown) {
      const blank = this.tabs.find(tab => tab.active && tab.target === 'about:blank');
      return blank ? { ...tabsToParams(null), url: blank.target, views: [blank.n] } : {};
    }
    return { ...tabsToParams(named), url: shown.target, views: pages.map((tab) => tab.n) };
  }

  /** Route the host's `event` for one of these tabs' views: false when no
   *  panel hears it. A tab chord runs as the app webview's would. */
  hear(event: PaneWebviewEvent): boolean {
    if (event.kind === 'tab-key') return runTabCommand(this.surfaceId, event.command);
    if (event.kind === 'page') this.report(event.id, event);
    else if (event.kind === 'crashed' || event.kind === 'closed') this.ended(event.id);
    const handler = this.handlers.get(event.id);
    handler?.(event);
    return !!handler;
  }

  private ended(tabId: string): void {
    if (this.pendingStill?.tabId === tabId) this.pendingStill = undefined;
    this.opened.delete(tabId);
    this.update(tabId, (tab) => ({ ...tab, still: null }));
  }

  private update(tabId: string, change: (tab: WebviewTab) => WebviewTab): void {
    const tab = this.tabs.find((candidate) => candidate.tabId === tabId);
    const next = tab && change(tab);
    if (!next || (Object.keys(next) as (keyof WebviewTab)[]).every((key) => next[key] === tab[key])) return;
    this.set(this.tabs.map((candidate) => candidate === tab ? next : candidate));
  }

  /** A still that is no longer kept — replaced, or its tab inactive or
   *  closed — is released. */
  private set(tabs: WebviewTab[]): void {
    const pending = this.pendingStill;
    if (pending && !tabs.some(tab => tab.active && tab.tabId === pending.tabId && tab.url === pending.url)) this.pendingStill = undefined;
    const next = tabs.map((tab) => tab.active || !tab.still ? tab : { ...tab, still: null });
    const kept = new Set(next.map((tab) => tab.still));
    for (const tab of this.tabs) if (tab.still && !kept.has(tab.still)) tab.still.close();
    this.tabs = next;
    for (const listener of this.listeners) listener();
  }
}

const registry = new Map<string, WebviewTabs>();
/** The host whose events `route` hears. */
let heard: PaneWebviewHost | null = null;

/** Hand a host event to the Surface whose view it names; a dialog no panel
 *  hears is answered no, as is one from a view no Surface here has. */
function route(host: PaneWebviewHost, event: PaneWebviewEvent): void {
  const tabs = registry.get(event.id.slice(0, event.id.lastIndexOf('#')));
  if (!tabs?.hear(event) && event.kind === 'dialog') host.answer(event.id, false);
}

/** The Surface's tabs, made from its params the first time it is shown here. */
export function acquireWebviewTabs(surfaceId: string, params: unknown): WebviewTabs {
  const host = getPlatform().paneWebview!;
  if (heard !== host) {
    heard = host;
    host.onEvent((event) => route(host, event));
  }
  let tabs = registry.get(surfaceId);
  if (!tabs) registry.set(surfaceId, tabs = new WebviewTabs(surfaceId, params, host));
  return tabs;
}

/** Select the Surface's tab showing `url`'s page, else open `url` in a new
 *  active tab, whether or not a panel shows the Surface; returns the params
 *  that name its tabs now. */
export function showInWebviewTab(surfaceId: string, params: unknown, url: string): Record<string, unknown> {
  const tabs = acquireWebviewTabs(surfaceId, params);
  const shown = tabs.snapshot().find((tab) => samePage(tab.url, url));
  if (shown) tabs.select(shown.tabId);
  else tabs.open(url);
  return tabs.params();
}

/** Destroy every tab's view, from any window, for a kill or a swap to
 *  another renderer: those params name when no panel showed the Surface here. */
export function closeWebviewTabs(surfaceId: string, params: unknown): void {
  const host = getPlatform().paneWebview;
  if (!host) return;
  const views = registry.get(surfaceId)?.snapshot().map((tab) => tab.n) ?? tabsFromParams(params).views;
  for (const n of views) host.close(viewId(surfaceId, n));
  registry.delete(surfaceId);
}

/** Let go of the Surface's tabs, closing nothing: a move to another window,
 *  which adopts each view as it shows it. */
export function forgetWebviewTabs(surfaceId: string): void {
  registry.delete(surfaceId);
}

/** For tests: a suite reusing a Surface id starts from its params. */
export function forgetAllWebviewTabs(): void {
  registry.clear();
}
