import type { IncomingMessage } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { HOST_SAVE_ROUTE, HOST_STATE_ROUTE } from './host-save.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/** This listener owns its URLs: a per-process 256-bit capability authorizes
 * each request. Host and Origin checks also reject rebinding and foreign scripts.
 * See docs/specs/security-local.md -> Local-file viewer. The Host/Origin rule is
 * the one `lib/src/host/loopback-guard.ts` states for every loopback listener;
 * `dor` cannot import `lib`, so it is restated here with case-insensitive Host comparison.
 *
 * `post` admits the viewers' POST routes (the folder's select/activate, the
 * editors' save/state/save-poll, the Markdown editor's image/rename), only with an
 * `Origin` naming this listener: every browser sends one on a POST, so an
 * absent, `null`, or foreign one is a caller other than the page we served.
 * With `hostSave`, the reverse holds for `HOST_SAVE_ROUTE` and
 * `HOST_STATE_ROUTE` alone: they take only the host's POST, which carries no
 * `Origin`. */
export function allowsFileViewerRequest(req: IncomingMessage, port: number, prefix: string, { post = false, hostSave = false } = {}): boolean {
  const origins = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  const read = req.method === 'GET' || req.method === 'HEAD';
  const route = req.url?.slice(prefix.length);
  const fromHost = hostSave && (route === HOST_SAVE_ROUTE || route === HOST_STATE_ROUTE);
  return (read || (post && req.method === 'POST'))
    && origins.includes(`http://${(req.headers.host ?? '').toLowerCase()}`)
    && (read ? !req.headers.origin || origins.includes(req.headers.origin)
      : fromHost ? req.headers.origin === undefined : origins.includes(req.headers.origin ?? ''))
    // Hash both sides so malformed lengths cannot make timingSafeEqual throw.
    && timingSafeEqual(sha256(req.url?.slice(0, prefix.length) ?? ''), sha256(prefix));
}
