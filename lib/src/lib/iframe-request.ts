/** Call `answer` each time a document in `frame` posts `{ __dormouse: request }`:
 *  from `frame` itself at `origin`, never another window. Returns the removal. */
export function onIframeRequest(frame: HTMLIFrameElement, origin: string, request: string, answer: () => void): () => void {
  const receive = (event: MessageEvent) => {
    if (event.origin === origin && event.source === frame.contentWindow && event.data?.__dormouse === request) answer();
  };
  window.addEventListener('message', receive);
  return () => window.removeEventListener('message', receive);
}

/** Keep a proxied frame's shim on a value of the app's, posting `message(read())`
 *  now, when a `subscribe` notice changes the value, and on each `request` from
 *  a document in the frame. Returns the disconnection. */
export function connectIframeValue<T>(
  frame: HTMLIFrameElement,
  origin: string,
  request: string,
  read: () => T,
  message: (value: T) => object,
  subscribe: (listener: () => void) => () => void,
): () => void {
  let sent: T;
  const send = () => frame.contentWindow?.postMessage(message(sent = read()), origin);
  const stopAnswering = onIframeRequest(frame, origin, request, send);
  const unsubscribe = subscribe(() => { if (read() !== sent) send(); });
  send();
  return () => {
    stopAnswering();
    unsubscribe();
  };
}
