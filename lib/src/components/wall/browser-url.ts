/**
 * Small URL helpers for the browser surface
 * (see docs/specs/dor-browser.md → "Browser Chrome").
 *
 * The header shows a tab's URL as host+path (Chrome-style, the scheme and any
 * query/hash dropped) and, when that URL is loopback, correlates its port to a
 * Dormouse terminal pane. `browserSurfaceUrl` and `iframeRefusal` guard what a
 * browser pane may frame; `iframeRefusal` alone reads the platform, to learn
 * whether this host has the iframe proxy. The rest is pure string parsing kept
 * out of the components so it can be unit-tested directly.
 */
import type { AgentBrowserTab } from '../../lib/agent-browser-tab';
import { isLoopbackHostname } from 'dor-lib-common/ip-literal';
import { getPlatformOrNull } from '../../lib/platform';
import { IFRAME_HTTP_ONLY } from '../../lib/platform/iframe-proxy-types';
import { isBlankUrl } from '../../lib/platform/browser-automation';

/** Host + path of a URL (e.g. `localhost:5173/app`) — the browser header's
 *  primary text, and the iframe surface's title. Pass `includeSearch` to keep
 *  the query string (iframes do; the browser header drops it). Falls back to the
 *  raw string for anything `URL` can't parse. */
export function hostPathDisplay(rawUrl: string, includeSearch = false): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.host}${path}${includeSearch ? parsed.search : ''}` || rawUrl;
  } catch {
    return rawUrl;
  }
}

/** A tab's display label for the browser tab strip and surface title: 'New
 *  tab' while it shows nothing, else its trimmed page title, falling back to
 *  the URL's host+path, then 'untitled'. */
export function tabDisplayTitle(tab: Pick<AgentBrowserTab, 'title' | 'url'>): string {
  if (isBlankUrl(tab.url)) return 'New tab';
  const title = tab.title?.trim();
  if (title) return title;
  return hostPathDisplay(tab.url) || 'untitled';
}

/** A URL as parsed, its `#fragment` dropped unless `hash`; unparseable, as is. */
function canonicalUrl(raw: string, hash: boolean): string {
  try {
    const url = new URL(raw);
    if (!hash) url.hash = '';
    return url.href;
  } catch {
    return raw;
  }
}

/** Whether two URLs are equal once parsed. */
export function sameUrl(a: string, b: string): boolean {
  return canonicalUrl(a, true) === canonicalUrl(b, true);
}

/** Whether two URLs name the same page: equal once parsed, ignoring any `#fragment`. */
export function samePage(a: string, b: string): boolean {
  return canonicalUrl(a, false) === canonicalUrl(b, false);
}

/** Path only (e.g. `/app`), used when a dev-server chip already shows the
 *  host+port so the domain would be redundant. Falls back to the raw string for
 *  anything `URL` can't parse. */
export function pathDisplay(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname || '/';
  } catch {
    return rawUrl;
  }
}

/** Turn a typed address-bar value into a navigable URL: keep an explicit scheme,
 *  otherwise add one. An explicit port picks `http://` — a bare `host:port` is a
 *  dev/infra server (the port is the signal), matching `dor iframe` / `dor agent-browser
 *  open` (docs/specs/dor-cli.md → Browser Open Target Resolution). Without a
 *  port, `http://` for loopback hosts (a bare `localhost` speaks http, and
 *  `https` there just SSL-errors) and `https://` for everything else. Empty
 *  input ⇒ '' (caller skips navigation). */
export function normalizeNavUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // A hierarchical scheme (http://, https://, file://, …) or a known schemeless
  // one (about:, data:, mailto:, …) — leave it be. A bare `host:port` such as
  // `localhost:5173` is NOT a scheme (no `//`), so it falls through to get one.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  if (/^(about|data|blob|mailto|tel|javascript|view-source|chrome):/i.test(trimmed)) return trimmed;
  // A bare `:port` is localhost, as the CLI reads it.
  if (/^:\d{1,5}(?:[/?#].*)?$/.test(trimmed)) return `http://localhost${trimmed}`;
  const authority = trimmed.split(/[/?#]/, 1)[0];
  const hostname = authorityHostname(authority);
  const scheme = /:\d+$/.test(authority) || isLoopbackHostname(hostname) ? 'http' : 'https';
  return `${scheme}://${trimmed}`;
}

/**
 * A URL a browser Surface may be pointed at, or `null` — `http:` and `https:`
 * and nothing else.
 *
 * The CLI validates its own arguments (`normalizeConcreteOpenUrl` in
 * `dor/src/commands/open-target.ts`), but the control socket is a wire protocol
 * rather than the CLI: anything holding the control token reaches
 * `surface.iframe` directly, and a proxied page's `open-window` message reaches
 * the same sink through the confirm prompt. On a host with no iframe proxy the
 * value becomes a raw `<iframe src>`, where a `javascript:` URL runs in the
 * embedding document's origin — so the check belongs at the handler, not only
 * at the callers that happen to have one today.
 */
export function browserSurfaceUrl(raw: string): string | null {
  const normalized = normalizeNavUrl(raw);
  if (!normalized) return null;
  try {
    const { protocol } = new URL(normalized);
    return protocol === 'http:' || protocol === 'https:' ? normalized : null;
  } catch {
    return null;
  }
}

/** Why this host cannot show `url` in an iframe pane, or null when it can (or
 *  when there is no URL yet): nothing but http(s) is framed, and a host with the
 *  iframe proxy frames http:// only (docs/specs/dor-browser.md → "Iframe
 *  Renderer"). The raw fallback of a proxy-less host frames https too. */
export function iframeRefusal(url: string): string | null {
  if (!url) return null;
  const framed = browserSurfaceUrl(url);
  if (!framed) return IFRAME_HTTP_ONLY;
  return new URL(framed).protocol === 'https:' && getPlatformOrNull()?.createIframeProxyUrl ? IFRAME_HTTP_ONLY : null;
}

/** The host part of a schemeless authority, minus any `:port`. An IPv6 literal
 *  is bracketed and full of colons, so splitting on the first `:` would yield
 *  `[` — take everything through the closing bracket instead, which keeps the
 *  form `isLoopbackHostname` recognizes. */
function authorityHostname(authority: string): string {
  if (!authority.startsWith('[')) return authority.split(':', 1)[0];
  const close = authority.indexOf(']');
  return close === -1 ? authority : authority.slice(0, close + 1);
}

/** The TCP port of a loopback URL, or null if the URL is not loopback / has no
 *  resolvable port. Defaults the port from the scheme (http→80, https→443) so a
 *  bare `http://localhost` still correlates. */
export function loopbackPort(rawUrl: string): number | null {
  try {
    const parsed = new URL(rawUrl);
    if (!isLoopbackHostname(parsed.hostname)) return null;
    const port = parsed.port
      ? Number(parsed.port)
      : parsed.protocol === 'https:'
        ? 443
        : parsed.protocol === 'http:'
          ? 80
          : NaN;
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}
