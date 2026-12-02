/**
 * A page pushed to an iOS Home Screen app: the worker hands it to this page,
 * by a message to an open window and a fragment on a new one, since iOS opens
 * any page the worker names inside the app; this page alone can send it to
 * Safari.
 */

import { pushUrl } from 'remote-lib-common';

export const PUSHED_PAGE_HASH = '#open=';
export const PUSHED_PAGE_KEY = 'pushedPage';

let pending: ReturnType<typeof setTimeout> | undefined;

function openInSafari(value: unknown): void {
  const url = pushUrl(value);
  if (!url) return;
  // The message and the fragment can both arrive: one hand-off between them,
  // after iOS settles from the notification tap.
  clearTimeout(pending);
  pending = setTimeout(() => { window.location.href = `x-safari-${url}`; }, 500);
}

function takePushedPage(): void {
  const { hash, pathname, search } = window.location;
  if (!hash.startsWith(PUSHED_PAGE_HASH)) return;
  history.replaceState(null, '', pathname + search);
  try {
    openInSafari(decodeURIComponent(hash.slice(PUSHED_PAGE_HASH.length)));
  } catch {
    // A malformed escape opens nothing.
  }
}

/** Take a pushed page from this load's fragment, each later one, and the worker's messages. */
export function openPushedPages(): void {
  takePushedPage();
  window.addEventListener('hashchange', takePushedPage);
  navigator.serviceWorker?.addEventListener('message', (event) => {
    openInSafari((event.data as Record<string, unknown> | null)?.[PUSHED_PAGE_KEY]);
  });
}
