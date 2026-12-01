/**
 * A page pushed to an iOS Home Screen app: the worker hands it here, by a
 * message to an open window or a fragment on a new one, since iOS opens any
 * page the worker names inside the app; this page alone can send it to Safari.
 */

import { pushUrl } from 'remote-lib-common';

export const PUSHED_PAGE_KEY = 'pushedPage';
export const PUSHED_PAGE_HASH = '#open=';

function openInSafari(value: unknown): void {
  const url = pushUrl(value);
  if (url) window.location.href = `x-safari-${url}`;
}

/** Take a pushed page from this load's fragment, and from later worker messages. */
export function openPushedPages(): void {
  const { hash, pathname, search } = window.location;
  if (hash.startsWith(PUSHED_PAGE_HASH)) {
    history.replaceState(null, '', pathname + search);
    try {
      openInSafari(decodeURIComponent(hash.slice(PUSHED_PAGE_HASH.length)));
    } catch {
      // A malformed escape opens nothing.
    }
  }
  navigator.serviceWorker?.addEventListener('message', (event) => {
    openInSafari((event.data as Record<string, unknown> | null)?.[PUSHED_PAGE_KEY]);
  });
}
