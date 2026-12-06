/** Target normalization shared by `dor iframe` and `dor agent-browser open`; see
 * docs/specs/dor-cli.md → "Browser Open Target Resolution". */

import { commandError } from './errors.js';
import { workspaceParam } from './shared.js';
import type { ControlClient } from './types.js';

// A schemeless target: a host, a port, or both, then an optional path. The host
// is `localhost`, a hostname or IPv4 (`box.ts.net`, `192.168.1.5`), or a
// bracketed IPv6 (`[::1]`); an empty one before a `:port` is localhost. The
// absence of `//` keeps this from matching an absolute URL (`http://…`), which
// flows through the URL path with its scheme.
const SCHEMELESS = /^([A-Za-z0-9._-]*|\[[0-9A-Fa-f:]+\])(:\d{1,5})?(?:[/?#].*)?$/;

/** A dor Surface handle used as a browser-open target: `surface:N`,
 *  `surface:self`, or `surface:focused`. Every form carries the `surface:`
 *  prefix, which a real URL never does. */
export function isSurfaceOpenTarget(target: string): boolean {
  return target.startsWith('surface:');
}

/**
 * Infer a URL for a schemeless target: `http://` when it has a port (a dev or
 * infra server) or a loopback host, else `https://`, as a browser's address bar
 * does. A portless target counts only when `portless` and it looks like a host:
 * `localhost`, dotted, or bracketed. Null otherwise, and for a host of digits and
 * dots but no dotted quad (`800:600`, `1.2`), which `new URL` would pack into a
 * bogus IPv4 — so `dor agent-browser open`'s shape-scan cannot rewrite a stray
 * `n:n` flag value into a URL.
 */
export function inferredUrl(target: string, portless: boolean): string | null {
  const [, host, port] = SCHEMELESS.exec(target) ?? [];
  if (host === undefined || (!port && !(portless && /^localhost$|\.|^\[/i.test(host)))) return null;
  if (/^[\d.]+$/.test(host) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  try {
    const url = new URL(`http://${host ? '' : 'localhost'}${target}`);
    // `isLoopbackHostname` in lib/src/lib/ip-literal.ts, over the canonical forms `new URL` leaves.
    const h = url.hostname;
    const loopback = h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127(?:\.\d+){3}$/.test(h);
    if (!port && !loopback) url.protocol = 'https:';
    return url.href;
  } catch {
    return null;
  }
}

/** A target dor resolves/normalizes itself before it becomes a URL the browser
 *  surface can open — a Surface handle, a bare `:port`, or a schemeless
 *  `host:port`. A URL with an explicit scheme is not special and is forwarded
 *  verbatim. */
export function isSpecialOpenTarget(target: string): boolean {
  return isSurfaceOpenTarget(target) || inferredUrl(target, false) !== null;
}

/**
 * Normalize a concrete (non-Surface) browser-open target to a URL: a schemeless
 * one (`inferredUrl`), or an absolute http(s) URL. Throws `SyntaxError` for
 * anything else — a non-http(s) scheme, or an input that is none of those.
 */
export function normalizeConcreteOpenUrl(target: string): string {
  const inferred = inferredUrl(target, true);
  if (inferred) return inferred;

  let url: { href: string; protocol: string };
  try {
    url = new URL(target);
  } catch {
    throw new SyntaxError('URL must be an absolute http:// or https:// URL, a hostname, a host:port, or a :port');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SyntaxError('URL must use http:// or https://');
  }
  return url.href;
}

/**
 * Resolve a Surface-handle open target to its dev-server URL via the host port
 * scan (`surface.resolveOpen`). The host groups listening records by port and
 * fails clearly on zero or multiple candidate ports; that failure surfaces here
 * as the returned error.
 */
export async function resolveSurfaceOpenTarget(
  target: string,
  client: ControlClient,
  workspace?: string,
): Promise<string | Error> {
  try {
    return (await client.resolveOpenTarget({ surface: target, ...workspaceParam(workspace) })).url;
  } catch (error) {
    return commandError(error);
  }
}
