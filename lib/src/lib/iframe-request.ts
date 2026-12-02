/** Call `answer` each time a document in `frame` posts `{ __dormouse: request }`:
 *  from `frame` itself at `origin`, never another window. Returns the removal. */
export function onIframeRequest(frame: HTMLIFrameElement, origin: string, request: string, answer: () => void): () => void {
  const receive = (event: MessageEvent) => {
    if (event.origin === origin && event.source === frame.contentWindow && event.data?.__dormouse === request) answer();
  };
  window.addEventListener('message', receive);
  return () => window.removeEventListener('message', receive);
}
