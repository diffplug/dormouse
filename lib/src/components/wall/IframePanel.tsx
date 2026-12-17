import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';
import { XIcon } from '@phosphor-icons/react';
import { modalActionButton, PaneMessage, PopupButtonRow, popupButton, TERMINAL_BOTTOM_RADIUS_CLASS } from '../design';
import { getPlatform } from '../../lib/platform';
import { registerSurfaceFocusHandle } from '../../lib/terminal-registry';
import type { IframeNetworkOffer, IframeProxyResult } from '../../lib/platform/types';
import { IFRAME_HTTP_ONLY } from '../../lib/platform/iframe-proxy-types';
import type { PaneProps } from './pane-props';
import { usePaneChrome } from './use-pane-chrome';
import { PassthroughPaneIdContext, PaneWriteContext, WallActionsContext, WorkspaceActiveContext } from './wall-context';
import { keyboardFocusLost } from './parked-focus';
import {
  openAgentBrowserScreenModal,
  registerAgentBrowserScreen,
  type ChromeActions,
  type ChromeSnapshot,
  type RenderMode,
  type ScreenActions,
  type ScreenRegistration,
} from './agent-browser-screen';
import { isToolParams, toolFirstLoadUrl } from './browser-surface';
import type { BrowserTabs } from './browser-tabs';
import { focusPaneDialog, useTabSwapGate } from './TabStrip';
import { usePanePrompt } from './pane-prompt';
import { withoutRehydrateParam } from '@dor-tools/api/osc';
import { IFRAME_ALLOW, useIframeSandbox } from '../../lib/iframe-policy';
import { connectIframeTheme } from '../../lib/themes/iframe-theme';
import { connectIframeValue, onIframeRequest } from '../../lib/iframe-request';
import { getLeaderGesture, subscribeToCommandModeGesture } from '../../lib/command-mode-gesture';
import { subscribeToWorkspaces } from '../../lib/workspace-store';
import { sidebarChordModifier } from './keyboard/chords';
import { toggleSidebar } from './workspace-lifecycle';
import { withToolEditorConsent } from '../../lib/tool-editor';
import { BROWSER_PROVIDER_GUI, hostBrowserProviders, offeredRenderModes, surfaceProvider } from './browser-automation';
import { preferredBrowserProvider } from './BrowserProviderSwitch';
import { BROWSER_PROVIDER_IDS, renderModeFor } from 'dor-lib-common/browser-providers';
import { browserSurfaceUrl, hostPathDisplay, iframeRefusal, sameUrl } from './browser-url';
import { isRealBlur } from '../../lib/window-focus';
import { isSeenObserved } from '../../lib/surface-sight';
import { useSurfaceSight } from './use-surface-visibility';
import { useOccludePaneWebviews } from '../../lib/pane-webview-occlusion';
import { changeNetworkPolicy, getNetworkPolicySnapshot, subscribeToNetworkPolicy } from '../../remote/burrow/network-policy-store';
import { ALLOWED_NETWORK_REACH, activeAllowedNetworks, networkingTurnedOn, withAllowedNetworks } from '../../remote/network-policy';
import { useBusyAction } from '../remote-control-shared';

// Uninstrumented documents (docs/specs/dor-browser.md → "Iframe Shim"). After a
// load, a load report or the shim's answer to a ping clears the frame. The ping
// is for WebKit, which fires load for a fragment navigation too: the document
// stays, so no load report follows. The lead admits the shim's pageshow report,
// which races the frame's load event to the parent. The proxy instruments HTML
// only, so a frame is judged only once its shim has reported: a proxied image,
// PDF or JSON document served from the start is working, not lost.
const SHIM_REPORT_TIMEOUT_MS = 1000;
const SHIM_REPORT_LEAD_MS = 250;
// A frame is transparent until its first document loads, so the pane's themed
// background shows instead of the frame's white canvas: transparent, not
// hidden, so it still lays out and loads. One whose load never fires shows
// after this.
const FIRST_PAINT_FALLBACK_MS = 1000;

/** What shows a page the embed cannot, by name and the command that opens it. */
interface Remedy { label: string; open: string }
const WEBVIEW_REMEDY: Remedy = { label: 'webview', open: 'dor webview' };

/** Whether an `open-window` already skipped the confirm under the app window's
 * current activation, which every panel shares. Like a popup blocker, only the
 * first does: a click handler looping `window.open()` gets prompts for the rest,
 * and so does a second real click inside the same activation window. The flag
 * clears once that activation lapses. */
let openedThisActivation = false;
function clearWhenActivationLapses() {
  const timer = setInterval(() => {
    if (navigator.userActivation?.isActive) return;
    openedThisActivation = false;
    clearInterval(timer);
  }, 250);
}

type Resolution =
  | { kind: 'empty' }
  | { kind: 'resolving' }
  | { kind: 'proxied'; src: string; origin: string; upstream: string }
  // The host can't run a proxy (e.g. the web host) — keep the blind raw-iframe
  // fallback rather than hiding the surface.
  | { kind: 'raw'; src: string }
  // The upstream is off this machine, on a public address or a network the
  // policy does not allow (docs/specs/dor-browser.md → "Iframe External Origins").
  | { kind: 'external'; origin: string; publicAddress: boolean; offer?: IframeNetworkOffer }
  // 'non-http' is the panel's own refusal of a non-http(s) `params.url`;
  // 'scheme'/'unreachable' come back from the proxy.
  | { kind: 'error'; reason: 'unreachable' | 'scheme' | 'non-http'; detail?: string };

type IframeHistory = {
  entries: string[];
  index: number;
};

/**
 * The allowed networks previews read, as one value, so a change to them — or
 * networking turned off or on — is seen; `null` until the policy is read.
 */
function allowedNetworksKey(): string | null {
  const state = getNetworkPolicySnapshot();
  return state.kind === 'ready' ? [...activeAllowedNetworks(state.network.policy)].sort().join(' ') : null;
}

/** Whether networking is off, so allowing a network must also turn it on; `false` until the policy is read. */
function networkingOffNow(): boolean {
  const state = getNetworkPolicySnapshot();
  return state.kind === 'ready' && state.network.policy.level === 'nothing';
}

const networksOf = (key: string) => new Set(key.split(' ').filter(Boolean));

/**
 * Add `prefixes` to the allowed networks, from the service's latest answer,
 * turning networking on if it is off — the prompt's button says so. Whether
 * the networks previews read changed.
 */
async function allowNetworks(prefixes: readonly string[]): Promise<boolean> {
  let changed = false;
  await changeNetworkPolicy(({ policy, levels }) => {
    // At the level networking was turned off from, so a phone restriction stays.
    const on = networkingTurnedOn(policy, levels);
    const next = withAllowedNetworks(on, prefixes) ?? (on === policy ? null : on);
    changed = next !== null;
    return next;
  });
  return changed;
}

/** What the panel shows for the host's answer to framing `url`. */
function resolutionOf(url: string, result: IframeProxyResult): Resolution {
  if (result.ok) return { kind: 'proxied', src: result.url, origin: originOf(result.url), upstream: url };
  if (result.reason !== 'external') return { kind: 'error', reason: result.reason, detail: result.detail };
  return { kind: 'external', origin: originOf(url) || url, publicAddress: result.publicAddress === true, offer: result.offer };
}

/** The renderer an iframe page's new tab opens in: a pane webview where the
 *  host has them, else an iframe, or, for a page the iframe would refuse, the
 *  remembered provider's screencast where the host can launch one. */
export function newTabRenderMode(url: string): RenderMode {
  if (getPlatform().paneWebview) return 'webview';
  const providers = iframeRefusal(url) !== null ? hostBrowserProviders() : [];
  return providers.length ? renderModeFor(preferredBrowserProvider(providers), 'screencast') : 'iframe';
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** A redirect: `nextUrl` takes the place of the entry that redirected, when
 *  that is the current one, so Back does not land on it to redirect again. */
function redirectHistory(history: IframeHistory, fromUrl: string | null, nextUrl: string): IframeHistory {
  const current = history.entries[history.index];
  if (current !== undefined && sameUrl(current, nextUrl)) return history;
  if (current === undefined || fromUrl === null || !sameUrl(current, fromUrl)) return appendHistory(history, nextUrl);
  return { entries: [...history.entries.slice(0, history.index), nextUrl], index: history.index };
}

/** The most entries a pane's Back and Forward keep; past it the oldest go. */
const IFRAME_HISTORY_MAX_ENTRIES = 50;

function appendHistory(history: IframeHistory, nextUrl: string): IframeHistory {
  const current = history.entries[history.index] ?? '';
  if (!nextUrl || sameUrl(current, nextUrl)) return history;
  const entries = [...history.entries.slice(0, history.index + 1), nextUrl];
  const dropped = Math.max(0, entries.length - IFRAME_HISTORY_MAX_ENTRIES);
  return { entries: entries.slice(dropped), index: entries.length - 1 - dropped };
}

/** The page's `replaceState`: the current entry becomes `nextUrl`. */
function replaceHistory(history: IframeHistory, nextUrl: string): IframeHistory {
  const current = history.entries[history.index];
  if (current === undefined) return appendHistory(history, nextUrl);
  if (sameUrl(current, nextUrl)) return history;
  const entries = [...history.entries];
  entries[history.index] = nextUrl;
  return { entries, index: history.index };
}

/** The page moved through its own history: onto the neighbouring entry it
 *  names, else the current entry becomes it. Never an entry more. */
function traverseHistory(history: IframeHistory, nextUrl: string): IframeHistory {
  const { entries, index } = history;
  const at = (i: number) => entries[i] !== undefined && sameUrl(entries[i], nextUrl);
  if (at(index)) return history;
  if (at(index - 1)) return { entries, index: index - 1 };
  if (at(index + 1)) return { entries, index: index + 1 };
  return replaceHistory(history, nextUrl);
}

/** How a `location` report's `nav` moves the history. */
function historyStep(nav: unknown): (history: IframeHistory, nextUrl: string) => IframeHistory {
  return nav === 'replace' ? replaceHistory : nav === 'traverse' ? traverseHistory : appendHistory;
}

/** The upstream address of a frame at `frameUrl`: the page framed, when the
 *  frame is still at the `src` the proxy gave it, since a proxy may serve it
 *  from another path; else the same path on the upstream's origin. */
function upstreamUrlFromFrameLocation(frameUrl: unknown, targetUrl: string, proxied: Extract<Resolution, { kind: 'proxied' }> | null): string | null {
  if (typeof frameUrl !== 'string' || !targetUrl || !proxied) return null;
  try {
    const frame = new URL(frameUrl);
    if (frame.origin !== proxied.origin) return null;
    if (frame.href === new URL(proxied.src).href) return proxied.upstream;
    const target = new URL(targetUrl);
    return `${target.origin}${frame.pathname}${frame.search}${frame.hash}`;
  } catch {
    return null;
  }
}

export function IframePanel({ id, title, params, parked, onReady }: PaneProps & {
  /** A frame after a document loads. */
  onReady?: () => void;
}) {
  const actions = useContext(WallActionsContext);
  const paneWrite = useContext(PaneWriteContext);
  const workspaceActive = useContext(WorkspaceActiveContext);
  const passthroughPaneId = useContext(PassthroughPaneIdContext);
  const keyboard = workspaceActive && passthroughPaneId === id;
  const keyboardRef = useRef(keyboard);
  keyboardRef.current = keyboard;
  const elRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  usePaneChrome(id, elRef);
  const rawUrl = typeof params?.url === 'string' ? params.url : '';
  // Normalize once, at the source. `sourceUrl` is not only what gets framed: it
  // seeds `liveUrl` and the history entries, and it is the upstream base
  // `upstreamUrlFromFrameLocation` parses. Normalizing only at the frame would
  // leave a schemeless `host:port` parsed as scheme `host:` everywhere else —
  // `.origin` is the string "null", so an in-frame navigation would map to
  // `null/<path>` and Back would persist that into `params.url`. A non-http(s)
  // URL has no normalized form, so it survives raw and the refusal below fires.
  const framedUrl = browserSurfaceUrl(rawUrl);
  const sourceUrl = framedUrl ?? rawUrl;
  const isTool = isToolParams(params);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const [liveUrl, setLiveUrl] = useState(sourceUrl);
  // A new-tab/window request from the proxy shim with no click behind it,
  // pending the user's choice to open it (docs/specs/dor-browser.md → "Iframe Shim").
  const [pendingOpenUrl, setPendingOpenUrl] = useState<string | null>(null);
  // The prompt hides every pane webview, so a pane out of sight holds it back.
  const seen = isSeenObserved(useSurfaceSight(parked, id));
  // The proxied frame loaded a document with no shim in it (docs/specs/dor-browser.md
  // → "Iframe Shim").
  const [uninstrumented, setUninstrumented] = useState(false);
  const lastShimReportRef = useRef(Number.NEGATIVE_INFINITY);
  const shimCheckRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [history, setHistory] = useState<IframeHistory>(() => (
    sourceUrl ? { entries: [sourceUrl], index: 0 } : { entries: [], index: -1 }
  ));
  // Mirror the live index into a ref so the back/forward actions stay stable —
  // otherwise chromeActions (and the screen registration depending on it) would
  // churn on every navigation.
  const historyIndexRef = useRef(history.index);
  historyIndexRef.current = history.index;
  const historyRef = useRef(history);
  historyRef.current = history;
  // Bumped by the header's reload button to re-resolve the proxy (a cross-origin
  // frame can't be reloaded via its contentWindow).
  const [reloadNonce, setReloadNonce] = useState(0);

  // Params are still the persisted/source URL for session restore and
  // render-swaps. Keep a small browser-like history on top so iframe chrome
  // Back/Forward are real even though the cross-origin frame history itself is
  // not reachable from the parent webview.
  useEffect(() => {
    if (!sourceUrl) {
      setLiveUrl('');
      setHistory({ entries: [], index: -1 });
      return;
    }
    setLiveUrl(sourceUrl);
    setHistory((prev) => appendHistory(prev, sourceUrl));
  }, [sourceUrl]);

  // Show a URL in the frame chrome + history. `persist` writes it back to the
  // panel params (a real navigation we initiated); an observed frame URL does
  // not, since params stay the source/restore URL.
  const applyFrameUrl = useCallback((nextUrl: string, persist: boolean, step = appendHistory) => {
    if (!nextUrl) return;
    setLiveUrl(nextUrl);
    setHistory((prev) => step(prev, nextUrl));
    if (persist) paneWrite.updateParams(id, { url: nextUrl });
    paneWrite.setTitle(id, hostPathDisplay(nextUrl, true));
  }, [paneWrite, id]);

  const commitUrl = useCallback((nextUrl: string) => applyFrameUrl(nextUrl, true), [applyFrameUrl]);
  // The proxy answered a frame load's redirect off its upstream origin
  // (docs/specs/dor-browser.md → "Iframe External Origins"): open the target
  // here, through the same gate as the URL bar.
  const followRedirect = useCallback((fromUrl: string | null, nextUrl: string) => {
    setLiveUrl(nextUrl);
    setHistory((prev) => redirectHistory(prev, fromUrl, nextUrl));
    paneWrite.updateParams(id, { url: nextUrl });
    paneWrite.setTitle(id, hostPathDisplay(nextUrl, true));
    setReloadNonce((n) => n + 1);
  }, [paneWrite, id]);
  const observeFrameUrl = useCallback((nextUrl: string, nav: unknown) => applyFrameUrl(nextUrl, false, historyStep(nav)), [applyFrameUrl]);
  // The first document a resolved frame reports is the entry it loaded, or
  // where the server redirected that entry: it takes the entry's place, so
  // Back does not land on the redirecting URL only to be sent on again.
  const observeFrameLoad = useCallback((nextUrl: string) => {
    setLiveUrl(nextUrl);
    setHistory((prev) => redirectHistory(prev, prev.entries[prev.index] ?? null, nextUrl));
    paneWrite.setTitle(id, hostPathDisplay(nextUrl, true));
  }, [paneWrite, id]);

  const goToHistoryIndex = useCallback((nextIndex: number) => {
    const prev = historyRef.current;
    if (nextIndex < 0 || nextIndex >= prev.entries.length) return;
    const nextUrl = prev.entries[nextIndex];
    setLiveUrl(nextUrl);
    setHistory({ ...prev, index: nextIndex });
    paneWrite.updateParams(id, { url: nextUrl });
    paneWrite.setTitle(id, hostPathDisplay(nextUrl, true));
    // Force a proxy re-resolution so the frame actually reloads. After an
    // observed in-frame navigation, params.url stays at the source URL, so a
    // Back to that same URL is a no-op write — without bumping the nonce the
    // proxy effect (deps: sourceUrl, reloadNonce) wouldn't re-fire and the frame
    // would keep showing the navigated page while the chrome shows the target.
    setReloadNonce((n) => n + 1);
  }, [paneWrite, id]);

  // Ask the host to front the target with its transparent proxy. The returned
  // URL is a loopback origin that serves the page's bytes (instrumented for
  // loopback) so Dormouse — now the server — gets a keyboard side-channel, an
  // accurate focus model, and real error pages. Reachability is diagnosed by
  // the proxy and shown as a served page inside the frame.
  const [resolution, setResolution] = useState<Resolution>(() => (sourceUrl ? { kind: 'resolving' } : { kind: 'empty' }));
  // The allowed networks, read here so an answer can tell whether they changed
  // while it was in flight (the re-ask effect below skips a resolving pane).
  const allowedKey = useSyncExternalStore(subscribeToNetworkPolicy, allowedNetworksKey);
  const networkingOff = useSyncExternalStore(subscribeToNetworkPolicy, networkingOffNow);
  const allowedKeyRef = useRef(allowedKey);
  allowedKeyRef.current = allowedKey;
  const resolutionRef = useRef(resolution);
  resolutionRef.current = resolution;
  // This mounted view's lease on its proxy grant (docs/specs/dor-browser.md →
  // "Iframe Proxy Leases"): Reload, Back and Forward keep the grant and its
  // origin, and unmounting — a kill, a swap, a transfer — ends it. Minted by
  // the effect that releases it, so a released id is never asked for again:
  // StrictMode's mount, unmount, mount gets a second lease, and no transport
  // can deliver a create of the first after its release.
  const [lease, setLease] = useState<string | null>(null);
  useEffect(() => {
    const minted = `${id}#${globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)}`;
    setLease(minted);
    return () => getPlatform().releaseIframeProxy?.(minted);
  }, [id]);
  useEffect(() => {
    if (!isTool || resolution.kind !== 'proxied' || !iframeRef.current) return;
    return connectIframeTheme(iframeRef.current, resolution.origin);
  }, [isTool, resolution]);
  useEffect(() => {
    if (resolution.kind !== 'proxied' || !iframeRef.current) return;
    const frame = iframeRef.current, origin = resolution.origin;
    const stops = [
      connectIframeValue(frame, origin, 'leader-gesture-request', getLeaderGesture, (gesture) => ({ __dormouse: 'leader-gesture', gesture }), subscribeToCommandModeGesture),
      connectIframeValue(frame, origin, 'sidebar-chord-request', sidebarChordModifier, (modifier) => ({ __dormouse: 'sidebar-chord', modifier }), subscribeToWorkspaces),
    ];
    return () => stops.forEach((stop) => stop());
  }, [resolution]);
  useEffect(() => {
    if (!sourceUrl) {
      setResolution({ kind: 'empty' });
      return;
    }
    // The raw fallback hands the string straight to `<iframe src>` under a
    // sandbox that keeps allow-same-origin, and `normalizeNavUrl` keeps a typed
    // `javascript:` or `data:` scheme on purpose. React blanks a `javascript:`
    // src and nothing else, which is not a boundary to rely on.
    // `framedUrl` is the string this guard checks and `sourceUrl` is the string
    // that gets framed, so they are the same value wherever one exists at all.
    if (!framedUrl) {
      setResolution({ kind: 'error', reason: 'non-http' });
      return;
    }
    // A Tool run's first load carries the state held for it, and only that load
    // (docs/specs/dor-tool.md -> Serving); spent once the frame has its source.
    const firstLoad = toolFirstLoadUrl(paramsRef.current?.toolFirstLoad, sourceUrl);
    const createProxy = getPlatform().createIframeProxyUrl;
    if (!createProxy) {
      setResolution({ kind: 'raw', src: firstLoad ?? sourceUrl });
      if (firstLoad) paneWrite.updateParams(id, { toolFirstLoad: undefined });
      return;
    }
    setResolution({ kind: 'resolving' });
    // The lease arrives with the first effect pass.
    if (lease === null) return;
    let cancelled = false;
    const askedUnder = allowedKeyRef.current;
    createProxy(firstLoad ?? sourceUrl, lease).then(
      (result: IframeProxyResult) => {
        if (cancelled) return;
        // The host may have read the networks before the change: ask again under the new ones.
        if (askedUnder !== null && allowedKeyRef.current !== askedUnder) setReloadNonce((n) => n + 1);
        else {
          setResolution(resolutionOf(sourceUrl, result));
          if (firstLoad) paneWrite.updateParams(id, { toolFirstLoad: undefined });
        }
      },
      () => {
        if (!cancelled) setResolution({ kind: 'error', reason: 'unreachable' });
      },
    );
    return () => { cancelled = true; };
  }, [sourceUrl, reloadNonce, lease]);

  // A change to the allowed networks — from this pane's warning, another's, or
  // Settings, in any window — re-asks the host where it could matter: a
  // refused page once one is added, and a framed one once one is removed, so
  // that preview closes with its grant. The first reading is the baseline the
  // pane was resolved under.
  const seenAllowedKeyRef = useRef(allowedKey);
  useEffect(() => {
    const before = seenAllowedKeyRef.current;
    seenAllowedKeyRef.current = allowedKey;
    if (before === null || allowedKey === null || before === allowedKey) return;
    const was = networksOf(before);
    const now = networksOf(allowedKey);
    const current = resolutionRef.current;
    const affected = current.kind === 'external' ? [...now].some((cidr) => !was.has(cidr))
      : current.kind === 'proxied' && [...was].some((cidr) => !now.has(cidr));
    const createProxy = getPlatform().createIframeProxyUrl;
    if (!affected || !createProxy || lease === null) return;
    let cancelled = false;
    createProxy(sourceUrl, lease).then((result) => {
      if (cancelled || resolutionRef.current !== current) return;
      const next = resolutionOf(sourceUrl, result);
      if (current.kind !== 'proxied' || next.kind !== 'proxied' || next.origin !== current.origin) setResolution(next);
    }, () => {});
    return () => { cancelled = true; };
  }, [allowedKey, sourceUrl, lease]);

  // A Tool offers only its declarable renders, so never a pop-out.
  const renderModes = useMemo(() => offeredRenderModes(isTool, null), [isTool]);
  // Where a page the embed cannot show opens instead: a pane webview where
  // this Surface can take one, else the remembered provider's screencast,
  // among those it can take.
  const remedyProviders = BROWSER_PROVIDER_IDS.filter((provider) => renderModes.includes(renderModeFor(provider, 'screencast')));
  const remedyProvider = remedyProviders.length ? preferredBrowserProvider(remedyProviders) : null;
  const provider = BROWSER_PROVIDER_GUI[remedyProvider ?? 'agent-browser'];
  const webview = renderModes.includes('webview');
  const remedy = webview ? WEBVIEW_REMEDY : { label: provider.label, open: `${provider.cli} open` };
  // A Tool's header (`ToolPaneHeader`) navigates through its own history
  // buttons, never `back`/`forward` here; reload is its one chrome action that
  // replaces the document.
  const chromeActions = useMemo<ChromeActions>(() => ({
    // A URL-bar Enter always loads: the pane's own params.url after an
    // in-frame navigation is a no-op write the proxy effect never sees.
    navigate(next) { commitUrl(next); setReloadNonce((n) => n + 1); },
    back() { goToHistoryIndex(historyIndexRef.current - 1); },
    forward() { goToHistoryIndex(historyIndexRef.current + 1); },
    reload() {
      const reload = () => {
        const current = historyRef.current.entries[historyIndexRef.current];
        if (current) paneWrite.updateParams(id, { url: current });
        // Unmount even a raw frame: assigning its unchanged src does not reload
        // it. The resolving effect then mounts the current page on the same lease.
        setResolution({ kind: 'resolving' });
        setReloadNonce((n) => n + 1);
      };
      if (isTool) withToolEditorConsent(id, reload); else reload();
    },
  }), [id, isTool, paneWrite, commitUrl, goToHistoryIndex]);
  // The iframe src is driven only by sourceUrl; the chrome follows liveUrl.
  const { setRenderMode } = useUndrivenScreen(id, 'iframe', renderModes, liveUrl, title ?? null, chromeActions);
  // At the pane's size, as the Display modal preselects for an embed (`viewportSetting`).
  const openInProvider = setRenderMode && remedyProvider
    ? () => setRenderMode(renderModeFor(remedyProvider, 'screencast'), { viewport: { mode: 'pane-sync' } }) : undefined;
  const openInWebview = setRenderMode && webview ? () => setRenderMode('webview') : undefined;
  const openInRemedy = openInWebview ?? openInProvider;

  // Trust postMessage from this frame's origin only while the proxied surface is live.
  const proxied = resolution.kind === 'proxied' ? resolution : null;
  const proxyOrigin = proxied?.origin ?? null;

  // A new frame source starts over: no verdict until its shim reports.
  useEffect(() => {
    setUninstrumented(false);
    lastShimReportRef.current = Number.NEGATIVE_INFINITY;
    return () => clearTimeout(shimCheckRef.current);
  }, [resolution]);
  const onFrameLoad = useCallback(() => {
    if (!proxyOrigin || lastShimReportRef.current === Number.NEGATIVE_INFINITY) return;
    const loadedAt = performance.now();
    iframeRef.current?.contentWindow?.postMessage({ __dormouse: 'ping' }, proxyOrigin);
    clearTimeout(shimCheckRef.current);
    shimCheckRef.current = setTimeout(() => {
      if (lastShimReportRef.current < loadedAt - SHIM_REPORT_LEAD_MS) setUninstrumented(true);
    }, SHIM_REPORT_TIMEOUT_MS);
  }, [proxyOrigin]);

  // A focused cross-origin frame owns the keyboard and the mouse, so the Wall
  // sees neither its clicks nor its chords, and on WebKit the iframe element's
  // own `focus` event doesn't fire for a click either. The shim posts
  // `pointerdown`, `leader`, and `sidebar-toggle` out instead. The page shares
  // the shim's origin and can post any of them with no gesture, so each counts
  // only from this frame while it holds focus: the shim takes focus before it
  // posts a press, and focus reaches this document first. A frame without focus
  // moves no selection, mode, Workspace, or focus.
  useEffect(() => {
    if (!proxyOrigin) return;
    const fromFocusedFrame = (e: MessageEvent) => {
      const frame = iframeRef.current;
      return document.activeElement === frame && e.source === frame?.contentWindow;
    };
    const onMessage = (e: MessageEvent) => {
      // Its own frame, at its own proxy origin: panes that share an origin
      // (the website's playground frames every page from its own) never speak
      // for one another.
      if (e.origin !== proxyOrigin || e.source !== iframeRef.current?.contentWindow) return;
      const data = e.data as { __dormouse?: unknown; url?: unknown; loaded?: unknown; nav?: unknown; from?: unknown } | null;
      if (data?.__dormouse === 'pointerdown' || data?.__dormouse === 'leader' || data?.__dormouse === 'sidebar-toggle') {
        if (!fromFocusedFrame(e)) return;
        if (data.__dormouse === 'leader') actions.onFrameLeader();
        // Only while the app takes the chord, so a page's unbidden post never
        // shows the how-to-pin notice.
        else if (data.__dormouse === 'sidebar-toggle') { if (sidebarChordModifier()) toggleSidebar(); }
        else actions.onClickPanel(id);
        return;
      }
      if (data?.__dormouse === 'open-window' && typeof data.url === 'string') {
        // Single-frame renderer: a new-tab/window request becomes a new pane.
        // Map a proxy-origin URL back to the upstream; pass externals through.
        // The framed page chose this string, so the scheme is checked here and
        // not left to the confirm prompt — which is consent, not a boundary.
        const mapped = browserSurfaceUrl(
          upstreamUrlFromFrameLocation(data.url, liveUrl || sourceUrl, proxied) ?? data.url,
        );
        if (!mapped) return;
        // A click is behind it: this window's transient activation, which a
        // click in a child frame gives its ancestors and no page can give this
        // window, while this frame holds focus, and the first open under it.
        // Otherwise the user confirms.
        const activated = navigator.userActivation?.isActive ?? false;
        if (activated && !openedThisActivation && fromFocusedFrame(e)) {
          openedThisActivation = true;
          clearWhenActivationLapses();
          actions.onOpenBrowserPane?.(id, mapped);
        } else setPendingOpenUrl(mapped);
        return;
      }
      if (data?.__dormouse === 'navigate' && typeof data.url === 'string') {
        // Any document on the proxy origin can send this, not only the proxy's
        // redirect page, so it is a URL-bar entry: re-checked, then gated.
        const next = browserSurfaceUrl(data.url);
        if (next) followRedirect(upstreamUrlFromFrameLocation(data.from, liveUrl || sourceUrl, proxied), next);
        return;
      }
      if (data?.__dormouse === 'pong') {
        // Only once the frame has reported: a late answer from a replaced
        // frame's document must not stand in for the new one's first report.
        if (lastShimReportRef.current === Number.NEGATIVE_INFINITY) return;
        lastShimReportRef.current = performance.now();
        setUninstrumented(false);
        return;
      }
      if (data?.__dormouse === 'location') {
        // Only a location on the proxy origin is the shim reporting its own
        // document; a clicked link's href can name anywhere.
        const reported = upstreamUrlFromFrameLocation(data.url, liveUrl || sourceUrl, proxied);
        if (!reported) return;
        // A Tool page's address before it drops what its first load carried.
        const nextUrl = isTool ? withoutRehydrateParam(reported) : reported;
        // Only a load report vouches for the document that just loaded: a
        // clicked link's report comes from the page being left.
        const firstLoad = data.loaded === true && lastShimReportRef.current === Number.NEGATIVE_INFINITY;
        if (data.loaded === true) lastShimReportRef.current = performance.now();
        setUninstrumented(false);
        if (firstLoad) observeFrameLoad(nextUrl);
        else observeFrameUrl(nextUrl, data.nav);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [id, isTool, proxied, proxyOrigin, actions, liveUrl, sourceUrl, observeFrameUrl, observeFrameLoad, followRedirect]);

  // Raw fallback frames have no injected shim, but focusing a cross-origin
  // iframe still blurs the parent window while the document itself remains
  // focused. Adopt that as entering the pane so hosts without a proxy keep the
  // same click/focus behavior, albeit without the proxied leader side-channel.
  // Focus alone is no gesture, so it acknowledges nothing.
  useEffect(() => {
    if (resolution.kind !== 'raw') return;
    const onWindowBlur = () => {
      if (!isRealBlur() && document.activeElement === iframeRef.current) {
        actions.onEnterPanel(id);
      }
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [id, resolution.kind, actions]);

  // Register a focus handle so onClickPanel → enterPassthrough can focus the
  // frame like any other surface, and enterCommandMode can hand focus back.
  // Focusing the element moves keyboard focus into the frame.
  useEffect(() => {
    if (resolution.kind !== 'proxied' && resolution.kind !== 'raw' && resolution.kind !== 'external') return;
    const handle = {
      // An open prompt takes it instead. Skip if the frame already holds focus:
      // re-focusing a cross-origin frame on WebKit can blank it (the frame is
      // already focused after a click).
      focus: () => {
        if (focusPaneDialog(elRef.current)) return;
        if (document.activeElement !== iframeRef.current) iframeRef.current?.focus();
      },
      // Pull focus back into the top document so the Wall's window keydown
      // listener receives command-mode keys after the leader exits passthrough —
      // blurring a cross-origin frame doesn't reliably hand focus back on WebKit.
      blur: () => {
        iframeRef.current?.blur();
        elRef.current?.focus();
      },
    };
    const unregister = registerSurfaceFocusHandle(id, handle);
    // A pane created or swapped in while selected in passthrough had its focus
    // asked for before the proxy resolved, when there was no frame to take it.
    if (keyboardRef.current && keyboardFocusLost()) handle.focus();
    return unregister;
  }, [id, resolution.kind]);

  const src = resolution.kind === 'proxied' || resolution.kind === 'raw' ? resolution.src : '';
  const sandbox = useIframeSandbox(src);
  // Declining an external page goes back to the page before it, or, with none,
  // closes the pane it would have opened in.
  const cancelExternal = () => {
    if (historyIndexRef.current > 0) goToHistoryIndex(historyIndexRef.current - 1);
    else actions.onKill(id);
  };

  // Shown from the first load on: navigation, reload, and history re-resolve
  // the proxy and mount a new frame, which must not hide again. Only losing the
  // URL starts over. A Tool's first page waits, too, until it wears the app's
  // theme, which reaches it a message after it starts: WebKit paints it in the
  // browser's own white or black between its load and that message.
  const awaitsTheme = isTool && resolution.kind === 'proxied';
  const [painted, setPainted] = useState(false);
  const firstPage = useRef({ loaded: false, themed: false });
  useEffect(() => {
    if (sourceUrl) return;
    setPainted(false);
    firstPage.current = { loaded: false, themed: false };
  }, [sourceUrl]);
  useEffect(() => {
    if (painted || !src) return;
    const timer = setTimeout(() => setPainted(true), FIRST_PAINT_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [painted, src]);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const reveal = useCallback(() => {
    setPainted(true);
    requestAnimationFrame(() => onReadyRef.current?.());
  }, []);
  const onLoad = useCallback(() => {
    onFrameLoad();
    firstPage.current.loaded = true;
    if (!awaitsTheme || firstPage.current.themed) reveal();
  }, [onFrameLoad, awaitsTheme, reveal]);
  useEffect(() => {
    const frame = iframeRef.current;
    if (!awaitsTheme || resolution.kind !== 'proxied' || !frame) return;
    return onIframeRequest(frame, resolution.origin, 'themed', () => {
      if (firstPage.current.themed) return;
      firstPage.current.themed = true;
      if (firstPage.current.loaded) reveal();
    });
  }, [awaitsTheme, resolution, reveal]);

  // Where the Wall opens a new tab, which the prompt names.
  const newTab = pendingOpenUrl ? newTabRenderMode(pendingOpenUrl) : 'iframe';
  const newTabLabel = newTab === 'webview' ? WEBVIEW_REMEDY.label : newTab === 'iframe' ? null : BROWSER_PROVIDER_GUI[surfaceProvider(newTab)].label;
  const newTabRefusal = pendingOpenUrl ? iframeRefusal(pendingOpenUrl) : null;
  return (
    <div
      ref={elRef}
      // tabIndex makes this focusable so the focus handle can park focus here
      // (in the top document) when the frame blurs; outline-none hides the ring.
      tabIndex={-1}
      className={`relative h-full w-full overflow-hidden bg-terminal-bg outline-none ${TERMINAL_BOTTOM_RADIUS_CLASS}`}
      // A cross-origin iframe is an out-of-process frame; Chromium maps pointer
      // events to it relative to its nearest compositing/containing ancestor. If that
      // ancestor is a far-away layout-contained root, clicks land offset by the pane's
      // distance from it. translateZ(0) gives this container its own layer co-located
      // with the frame, collapsing the offset to ~0. It's identity, so
      // getBoundingClientRect (overlay measurement) is unaffected.
      style={{ transform: 'translateZ(0)' }}
      onMouseDown={() => actions.onClickPanel(id)}
    >
      {src ? (
        <iframe
          ref={iframeRef}
          // White for pages that assume a white canvas, once one has loaded.
          className={`block h-full w-full border-0 bg-white${painted ? '' : ' opacity-0'}`}
          src={src}
          title={title ?? liveUrl}
          allow={IFRAME_ALLOW}
          sandbox={sandbox}
          {...(resolution.kind === 'proxied' ? { 'data-dormouse-proxy': 'true' } : {})}
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={onLoad}
        />
      ) : resolution.kind === 'external' ? (
        <ExternalPreviewPrompt
          id={id}
          origin={resolution.origin}
          publicAddress={resolution.publicAddress}
          offer={resolution.offer}
          networkingOff={networkingOff}
          onAllow={resolution.offer ? async () => {
            // The policy's event re-asks; an offer already allowed meanwhile does not move it.
            if (!await allowNetworks(resolution.offer!.prefixes)) setReloadNonce((n) => n + 1);
          } : undefined}
          onOpenInWebview={openInWebview}
          onOpenInAgentBrowser={openInProvider}
          remedyLabel={provider.label}
          onOpenInBrowser={getPlatform().openExternal ? () => {
            getPlatform().openExternal?.(sourceUrl);
            cancelExternal();
          } : undefined}
          onCancel={cancelExternal}
        />
      ) : (
        <PanelMessage resolution={resolution} url={sourceUrl} remedy={remedy} onOpenRemedy={openInRemedy} />
      )}
      {uninstrumented && (
        <PopupButtonRow
          className="absolute inset-x-1 top-1 z-10 flex-wrap"
          role="status"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <span className="min-w-0 flex-1 px-1.5 py-0.5 text-muted">
            Dormouse can’t follow this page — it isn’t an HTML page on the proxy, so the URL bar and leader chord stop at it.
          </span>
          <button type="button" className={popupButton()} onClick={() => chromeActions.reload()}>Reload</button>
          {openInRemedy && (
            <button type="button" className={popupButton()} onClick={openInRemedy}>Open in {remedy.label}</button>
          )}
          <button type="button" className={popupButton()} aria-label="Dismiss" onClick={() => setUninstrumented(false)}>
            <XIcon size={12} weight="bold" />
          </button>
        </PopupButtonRow>
      )}
      {pendingOpenUrl && seen && (
        <NewTabPrompt
          id={id}
          url={pendingOpenUrl}
          label={newTabLabel}
          hint={newTabLabel
            ? newTabRefusal && `It is an https:// page, and ${newTabRefusal}.`
            : `Pages that open many tabs work better in ${provider.label} — open the chip → Display.`}
          onOpen={() => {
            setPendingOpenUrl(null);
            actions.onOpenBrowserPane?.(id, pendingOpenUrl);
          }}
          onCancel={() => setPendingOpenUrl(null)}
        />
      )}
    </div>
  );
}

/**
 * Registers the browser chrome of a renderer no agent drives, on every host:
 * the URL bar and the far-left chip show for each such Surface. It renders at
 * the pane size, so a swap to a screencast follows the pane. Returns the swap
 * to another of `renderModes`, absent with none to offer, and the confirm a
 * swap that would close its `tabs` waits on.
 */
export function useUndrivenScreen(
  id: string,
  renderMode: 'iframe' | 'webview',
  renderModes: readonly RenderMode[],
  url: string,
  title: string | null,
  chromeActions: ChromeActions,
  tabs?: BrowserTabs,
): { setRenderMode: ScreenActions['setRenderMode']; swapConfirm: ReactNode } {
  const actions = useContext(WallActionsContext);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const { gate, overlay } = useTabSwapGate(tabs?.snapshot().length ?? 0);
  const swapCapable = renderModes.some((mode) => mode !== renderMode);
  const screenActions = useMemo<ScreenActions>(() => ({
    engageSync() {},
    openModal() { openAgentBrowserScreenModal(id); },
    setRenderMode: swapCapable ? (mode, opts) => {
      if (mode === renderMode || !renderModes.includes(mode)) return;
      gate(mode, () => {
        if (opts?.viewport) actionsRef.current.onSwapRenderMode(id, mode, opts.viewport);
        else actionsRef.current.onSwapRenderMode(id, mode);
      });
    } : undefined,
  }), [id, renderMode, swapCapable, renderModes, gate]);
  const chrome = useMemo<ChromeSnapshot>(() => ({ url, displayUrl: hostPathDisplay(url), title, key: null }), [url, title]);
  const registrationRef = useRef<ScreenRegistration | null>(null);
  useEffect(() => {
    const registration = registerAgentBrowserScreen(id, {
      snapshot: { renderMode, viewport: { w: 0, h: 0, dpr: 1 }, syncEngaged: false },
      actions: screenActions,
      chrome,
      chromeActions,
      tabs,
      hostCapable: false,
      renderModes,
      viewportSetting: () => ({ mode: 'pane-sync' }),
    });
    registrationRef.current = registration;
    return () => { registration.dispose(); registrationRef.current = null; };
  }, [id, renderMode, screenActions, chromeActions, tabs, renderModes]);
  useEffect(() => { registrationRef.current?.updateChrome(chrome); }, [chrome]);
  return { setRenderMode: screenActions.setRenderMode, swapConfirm: overlay };
}

// What it asks is where the page is: a public address never frames, and a
// private one frames once its network is allowed, which also lets it reach
// this computer's own services — so the consent names the network, and says so.
export function ExternalPreviewPrompt({ id, origin, publicAddress, offer, networkingOff = false, onAllow, onOpenInWebview, onOpenInAgentBrowser, remedyLabel = 'agent-browser', onOpenInBrowser, onCancel }: {
  /** The pane it is drawn in. */
  id: string;
  origin: string;
  /** Some address it is on is public, so no network can be allowed for it. */
  publicAddress: boolean;
  /** This machine's networks holding it, which `onAllow` allows. */
  offer?: IframeNetworkOffer;
  /** Networking is off, which `onAllow` turns on, since previews read no network meanwhile. */
  networkingOff?: boolean;
  onAllow?: () => Promise<void>;
  /** Shows the page at its own origin, which no network policy gates. */
  onOpenInWebview?: () => void;
  onOpenInAgentBrowser?: () => void;
  /** The provider `onOpenInAgentBrowser` opens. */
  remedyLabel?: string;
  onOpenInBrowser?: () => void;
  onCancel: () => void;
}) {
  const { busy, error, run } = useBusyAction();
  const press = (action: () => void) => ({
    onMouseDown: (e: MouseEvent) => e.stopPropagation(),
    onClick: (e: MouseEvent) => { e.stopPropagation(); action(); },
  });
  const titleId = useId();
  const prompt = usePanePrompt(id, onCancel);
  return (
    <div {...prompt} role="alertdialog" aria-labelledby={titleId} className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-terminal-bg px-6 text-center outline-none">
      <div className="max-w-md text-sm text-foreground">
        <div id={titleId} className="font-semibold">{publicAddress ? 'Website on the internet' : 'Page on another device'}</div>
        <div className="mt-1 break-all font-mono text-xs text-muted">{origin}</div>
        <p className="mt-2 text-muted">
          {publicAddress
            ? 'Previews show pages on this computer and on private networks you allow, never the internet.'
            : offer
              ? `It is on ${offer.label} (${offer.prefixes.join(', ')}), which you haven’t allowed${networkingOff ? ', and networking is off' : ''}. ${ALLOWED_NETWORK_REACH}`
              : `It is on a private network none of this computer’s connections is on. To preview it, ${networkingOff ? 'turn on networking and ' : ''}add its range in Settings → Network. ${ALLOWED_NETWORK_REACH}`}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {offer && onAllow && (
          <button type="button" disabled={busy} {...press(() => void run(onAllow))} className={modalActionButton({ tone: 'secondary' })}>
            {networkingOff ? 'Enable networking and allow' : 'Allow'} {offer.label} ({offer.prefixes.join(', ')})
          </button>
        )}
        {onOpenInWebview && (
          <button type="button" {...press(onOpenInWebview)} className={modalActionButton({ tone: 'primary' })}>
            Open in {WEBVIEW_REMEDY.label}
          </button>
        )}
        {onOpenInAgentBrowser && (
          <button type="button" {...press(onOpenInAgentBrowser)} className={modalActionButton({ tone: onOpenInWebview ? 'secondary' : 'primary' })}>
            Open in {remedyLabel}
          </button>
        )}
        {onOpenInBrowser && (
          <button
            type="button"
            {...press(onOpenInBrowser)}
            className={modalActionButton({ tone: onOpenInWebview || onOpenInAgentBrowser ? 'secondary' : 'primary' })}
          >
            Open in browser
          </button>
        )}
        <button type="button" {...press(onCancel)} className={modalActionButton({ tone: 'secondary' })}>
          Cancel
        </button>
      </div>
      {error ? <div role="alert" className="max-w-md text-sm text-error">{error}</div> : null}
    </div>
  );
}

function NewTabPrompt({ id, url, label, hint, onOpen, onCancel }: {
  /** The pane it is drawn in. */
  id: string;
  url: string;
  /** The renderer the page opens in, as `newTabRenderMode` decides; null for a new iframe pane. */
  label: string | null;
  hint: string | null;
  onOpen: () => void;
  onCancel: () => void;
}) {
  useOccludePaneWebviews(true);
  const prompt = usePanePrompt(id, onCancel);
  return (
    <div {...prompt} className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-terminal-bg/95 px-6 text-center outline-none">
      <div className="max-w-sm text-sm text-foreground">
        This page wants to open a new tab:
        <div className="mt-1 break-all font-mono text-xs text-muted">{url}</div>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onOpen(); }}
          className={modalActionButton({ tone: 'primary' })}
        >
          {label ? `Open in ${label}` : 'Open in new pane'}
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onCancel(); }}
          className={modalActionButton({ tone: 'secondary' })}
        >
          Cancel
        </button>
      </div>
      {hint && <div className="text-xs text-muted/80">{hint}</div>}
    </div>
  );
}

function PanelMessage({ resolution, url, remedy, onOpenRemedy }: {
  resolution: Resolution;
  url: string;
  /** What `onOpenRemedy` opens, and the command that opens it. */
  remedy: Remedy;
  onOpenRemedy?: () => void;
}) {
  if (resolution.kind === 'resolving') {
    return <PaneMessage className="text-muted">Connecting to <span className="ml-1 font-semibold">{url}</span>…</PaneMessage>;
  }
  if (resolution.kind === 'empty') {
    return <PaneMessage className="text-muted">No iframe URL was provided.</PaneMessage>;
  }
  // proxied/raw render the iframe itself, never this fallback.
  if (resolution.kind !== 'error') return null;
  // 'error' — the proxy turned a dead end into something actionable. (Unreachable
  // cases are served as a page inside the frame; this covers the synchronous
  // ones, chiefly an unproxyable scheme such as https://.)
  // The remedy is offered only where the URL itself is fine and the proxy
  // can't front it. It refuses a non-http(s) target too (`normalizeConcreteOpenUrl`),
  // so pointing a refused scheme at it would be a dead end.
  const command = <code className="rounded bg-app-bg px-1 py-0.5">{remedy.open} {url}</code>;
  return (
    <PaneMessage className="text-muted" contentClassName="flex flex-col gap-2">
      <div>{messageFor(resolution)}</div>
      {resolution.reason === 'non-http' ? (
        <div className="text-xs text-muted/80">Enter an http:// address in the URL bar above.</div>
      ) : onOpenRemedy ? (
        <div className="flex flex-col items-start gap-1.5 text-xs text-muted/80">
          <button
            type="button"
            className={modalActionButton({ tone: 'primary' })}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={onOpenRemedy}
          >
            Open in {remedy.label}
          </button>
          <span>or run {command}</span>
        </div>
      ) : (
        <div className="text-xs text-muted/80">Open it in {remedy.label}: {command}</div>
      )}
    </PaneMessage>
  );
}

function messageFor(resolution: Extract<Resolution, { kind: 'error' }>): string {
  switch (resolution.reason) {
    case 'non-http':
    case 'scheme':
      return `Can’t frame this URL — ${resolution.detail ?? IFRAME_HTTP_ONLY}.`;
    case 'unreachable':
    default:
      return resolution.detail ? `Couldn’t reach the server — ${resolution.detail}.` : 'Couldn’t reach the server.';
  }
}
