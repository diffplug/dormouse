// The desktop playground's viewer relay (docs/specs/tutorial.md -> Playground
// filesystem). Stateless, since an idle worker is stopped: viewer assets come
// from the static build, every other request goes to the playground windows,
// and the window that owns the URL's token answers it.
const SCOPE = '/playground-fs/';
const ASSETS = '/builtin-viewer/';
const TIMEOUT_MS = 5000;
/** A save poll's own limit, past the viewer's 20 s hold (`HOLD_MS` in
 * dor-tools/scaffold/src/host-save.ts), which answers it empty first. */
const POLL_TIMEOUT_MS = 25000;
/** How often a held save poll checks that its page is still there. */
const PAGE_CHECK_MS = 1000;
/** Posted on a request's channels once its page is gone (`CLOSED_MESSAGE` in
 * website/src/lib/playground-fs/sw-relay.ts), so the viewer drops its poll
 * rather than hand the host's next save to a page that will never answer. */
const CLOSED = 'playground-fs-closed';

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  const match = /^([0-9a-f-]{36})\/(.*)$/.exec(url.pathname.slice(SCOPE.length));
  if (!match) return; // the worker script itself, or nothing
  const [, token, route] = match;
  const asset = /^assets\/([\w.-]+)$/.exec(route);
  event.respondWith(asset ? fetch(ASSETS + asset[1]) : relay(event.request, event.clientId, token, route, url.search));
});

async function relay(request, clientId, token, rawRoute, search) {
  let route;
  try { route = decodeURIComponent(rawRoute); } catch { return new Response('', { status: 400 }); }
  // A body (an image paste or save) crosses as a Blob, which every window
  // receives by reference; only the one that answers reads its bytes.
  const [body, windows] = await Promise.all([
    request.method === 'POST' ? request.blob() : new Blob(),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
  ]);
  const contentType = request.headers.get('Content-Type') ?? '';
  const message = { type: 'playground-fs-request', token, method: request.method, route, search, contentType, body };
  const channels = [];
  const asks = windows.filter((client) => client.frameType === 'top-level').map((client) => new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    channels.push(channel);
    channel.port1.onmessage = ({ data }) => (data ? resolve(data) : reject());
    client.postMessage(message, [channel.port2]);
  }));
  let timer, check;
  const timeout = new Promise((_, reject) => { timer = setTimeout(reject, route === 'save-poll' ? POLL_TIMEOUT_MS : TIMEOUT_MS); });
  if (route === 'save-poll') {
    // A reloaded or closed frame's poll would otherwise stay held. The client
    // check covers a browser whose request signal does not abort.
    const gone = () => {
      clearInterval(check);
      request.signal.removeEventListener('abort', gone);
      for (const channel of channels) channel.port1.postMessage(CLOSED);
    };
    request.signal.addEventListener('abort', gone);
    if (clientId) check = setInterval(() => { void self.clients.get(clientId).then((client) => { if (!client) gone(); }); }, PAGE_CHECK_MS);
  }
  try {
    const { status, headers, body: answer } = await Promise.race([Promise.any(asks), timeout]);
    return new Response(answer, { status, headers });
  } catch {
    return new Response('This viewer has closed.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  } finally {
    clearTimeout(timer);
    clearInterval(check);
    // A window that holds no viewer, or no playground at all, never answers.
    for (const channel of channels) channel.port1.close();
  }
}
