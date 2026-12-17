import { VIEWER_SCOPE, type PlaygroundViewers, type ViewerRequest, type ViewerResponse } from "./viewers";

/** What `public/playground-fs/sw.js` posts to every top-level window. */
export interface RelayMessage extends Omit<ViewerRequest, "closed"> {
  type: "playground-fs-request";
  token: string;
}

/** What the worker posts on a request's channel once the page that sent it is gone. */
export const CLOSED_MESSAGE = "playground-fs-closed";

/** Every viewer host in this window. The worker asks a window once, on one
 * channel, and takes its first answer, so one listener answers for them all. */
const hosts = new Set<PlaygroundViewers>();

function onMessage(event: MessageEvent) {
  const data = event.data as RelayMessage | undefined;
  const port = event.ports[0];
  if (data?.type !== "playground-fs-request" || !port) return;
  const owner = [...hosts].find((viewers) => viewers.owns(data.token));
  if (owner) void respond(owner, data, port);
  else port.postMessage(null);
}

/**
 * Registers the `/playground-fs/` service worker (`public/playground-fs/sw.js`)
 * and answers its requests for `viewers`' tokens. Resolves once the worker is
 * active, so a viewer announced after it can be framed; rejects where the
 * browser has no service worker (a plain-http LAN origin, some private modes).
 */
export async function connectViewerRelay(viewers: PlaygroundViewers): Promise<() => void> {
  const container = navigator.serviceWorker;
  if (!container) throw new Error("this browser has no service worker, which the playground's viewers need");
  if (!hosts.size) {
    container.addEventListener("message", onMessage);
    // The page is outside the worker's scope, so it is never controlled and
    // `ready` never settles; messages wait for this call instead.
    container.startMessages();
  }
  hosts.add(viewers);
  const registration = await container.register(`${VIEWER_SCOPE}sw.js`, { scope: VIEWER_SCOPE });
  await activated(registration);
  return () => {
    hosts.delete(viewers);
    if (!hosts.size) container.removeEventListener("message", onMessage);
  };
}

function activated(registration: ServiceWorkerRegistration): Promise<void> {
  const worker = registration.active ?? registration.waiting ?? registration.installing;
  if (!worker) return Promise.reject(new Error("the playground's service worker did not install"));
  if (worker.state === "activated") return Promise.resolve();
  return new Promise((resolve, reject) => {
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated") resolve();
      else if (worker.state === "redundant") reject(new Error("the playground's service worker failed to start"));
    });
  });
}

/** Answers one relayed request on `port`; null (no answer) when this window
 * holds no such viewer, or answering failed. The request's `closed` aborts
 * when the worker reports its page gone on `port`. */
export async function respond(viewers: PlaygroundViewers, request: RelayMessage, port: MessagePort): Promise<void> {
  const closed = new AbortController();
  port.onmessage = ({ data }) => { if (data === CLOSED_MESSAGE) closed.abort(); };
  let response: ViewerResponse | null;
  try {
    response = await viewers.handle(request.token, { ...request, closed: closed.signal });
  } catch (error) {
    console.error("playground viewer request failed", error);
    response = null;
  }
  port.onmessage = null;
  port.postMessage(response);
}
