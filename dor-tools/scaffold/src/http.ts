/** The browser-safe half of the Tool server (`server.ts`): what the website
 * playground's virtual viewers share with it. */
import { REHYDRATE_PARAM, serveSequence } from '@dor-tools/api/osc';

/** C0, DEL, and C1 controls. */
export const CONTROLS = /[\x00-\x1f\x7f-\x9f]/;

/**
 * True for a path opening with two separators in either spelling: a UNC share
 * (`\\host\share`, `//host/share`) or a device path (`\\?\`, `\\.\`), which
 * Windows reaches on another machine or past its own path normalization;
 * even a `stat` of one reaches that machine. Also for the NT namespace's
 * `\??\`, in which libuv reads back a link to a device path it does not
 * rewrite as a drive or share path.
 */
export function isUncOrDevicePath(path: string): boolean {
  return /^(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(path);
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** `s` as HTML text or a quoted attribute value. */
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => HTML_ESCAPES[c]!);

/** Thrown by a route to answer with `status` and `message` as plain text. */
export class HttpError extends Error {
  constructor(readonly status: number, message = '') { super(message); }
}

/** A `Content-Type` header's media type, lowercased, without parameters. */
export const mediaType = (header: string): string => header.split(';')[0].trim().toLowerCase();

/** A POST's JSON body: 415 unless its media `type` is `application/json`, 413
 * past `limit` bytes (as `read` refuses them), 400 unparsable. */
export async function parseJsonBody(type: string, limit: number, read: (limit: number) => Promise<Uint8Array>): Promise<unknown> {
  if (type !== 'application/json') throw new HttpError(415);
  const bytes = await read(limit);
  try { return JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)); } catch { throw new HttpError(400); }
}

/** The headers every Tool server response carries, under its page's `csp`. */
export function responseHeaders(csp: string): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': csp,
  };
}

/** `path`'s `/` segments; null when its spelling alone could leave a root: a
 * backslash or a `.` or `..` segment, and when `strict`, an empty segment or a
 * control character. Containment is decided on the realpath. */
export function pathSegments(path: string, { strict = false } = {}): string[] | null {
  const parts = path.split('/');
  const refused = path.includes('\\') || (strict && CONTROLS.test(path))
    || parts.some(part => part === '.' || part === '..' || (strict && part === ''));
  return refused ? null : parts;
}

/** The state a host handed this run's page in its first load's request URL
 * (`REHYDRATE_PARAM`), decoded, for `readDehydrated`; undefined when absent.
 * A Tool reads it from its first page request alone: a reload, a renderer
 * change, or a second view of the page may load the same URL again. */
export function rehydrateParam(url: string): string | undefined {
  try { return new URL(url, 'http://localhost').searchParams.get(REHYDRATE_PARAM) ?? undefined; } catch { return undefined; }
}

/** In a page: drops `REHYDRATE_PARAM` from its own address, keeping the rest
 * of the query as spelled, so the URL a reload, the host's renderer, or a
 * copied link remembers no longer carries the state. Nothing outside a page. */
export function forgetRehydrateParam(): void {
  if (typeof location === 'undefined' || typeof history === 'undefined') return;
  const url = new URL(location.href);
  const kept = url.search.slice(1).split('&').filter(part => part.split('=', 1)[0] !== REHYDRATE_PARAM);
  if (kept.length === url.search.slice(1).split('&').length) return;
  url.search = kept.join('&');
  history.replaceState(history.state, '', url.href);
}

/** What a Tool prints for its caller: an OSC 2 `title`, when it has one, with
 * its controls dropped, since a file name can carry an OSC terminator, then the
 * OSC 367 `serve` announcement, with the Tool's `save` path when it has one,
 * declaring `dehydrate` when the Tool emits its state on the graceful-stop
 * signal. */
export function toolAnnouncement(tool: { port: number; path: string; save?: string }, title?: string, { dehydrate = false } = {}): string {
  const osc2 = title === undefined ? '' : `\x1b]2;${Array.from(title).filter(c => !CONTROLS.test(c)).join('')}\x07`;
  return `${osc2}${serveSequence({ port: tool.port, path: tool.path, save: tool.save, dehydrate: dehydrate || undefined })}`;
}
