/**
 * `/open/#<nonce>`: the page the worker opens when a pushed page is tapped and
 * no Pocket is running on iOS, where a Home Screen app opens every page inside
 * itself. A page of its own can hand one to Safari; this one does it before
 * loading anything else, then becomes Pocket once Safari is in front. It opens
 * only the page the worker handed off under that nonce, and only once, so a
 * link to it opens nothing.
 */

import { pushUrl } from 'remote-lib-common';
import { claimPushedPage } from '../client/pocket-db';

const nonce = location.hash.slice(1);
history.replaceState(null, '', location.pathname);

/** Settles once the page is handed to Safari or found not to be one; for tests. */
export const opening = claimPushedPage(nonce).catch(() => null).then((claimed) => {
  const url = pushUrl(claimed);
  if (!url) return;
  const link = document.getElementById('open') as HTMLAnchorElement;
  link.href = `x-safari-${url}`;
  link.hidden = false;
  location.href = link.href;
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) location.replace('/');
});
