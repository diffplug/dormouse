/**
 * A page pushed to an iOS Home Screen app: the worker opens this app at a
 * fragment naming it, since iOS opens any page the worker names inside the
 * app; this page alone can send it to Safari.
 */

import { pushUrl } from 'remote-lib-common';

export const PUSHED_PAGE_HASH = '#open=';

function takePushedPage(): void {
  const { hash, pathname, search } = window.location;
  if (!hash.startsWith(PUSHED_PAGE_HASH)) return;
  history.replaceState(null, '', pathname + search);
  let url: string | null = null;
  try {
    url = pushUrl(decodeURIComponent(hash.slice(PUSHED_PAGE_HASH.length)));
  } catch {
    // A malformed escape opens nothing.
  }
  if (url) window.location.href = `x-safari-${url}`;
}

/** Take a pushed page from this load's fragment, and from each later one. */
export function openPushedPages(): void {
  takePushedPage();
  window.addEventListener('hashchange', takePushedPage);
}
