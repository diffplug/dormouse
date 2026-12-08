import { getLeaderGesture, subscribeToCommandModeGesture } from './command-mode-gesture';
import { onIframeRequest } from './iframe-request';

/** Keep a proxied frame's shim on the app's command-mode gesture: sent now,
 *  on each change, and whenever a document in it asks at load. */
export function connectIframeLeaderGesture(frame: HTMLIFrameElement, origin: string): () => void {
  const send = () => frame.contentWindow?.postMessage({ __dormouse: 'leader-gesture', gesture: getLeaderGesture() }, origin);
  const stopAnswering = onIframeRequest(frame, origin, 'leader-gesture-request', send);
  const unsubscribe = subscribeToCommandModeGesture(send);
  send();
  return () => {
    stopAnswering();
    unsubscribe();
  };
}
