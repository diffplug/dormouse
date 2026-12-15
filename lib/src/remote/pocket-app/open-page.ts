/**
 * When Pocket isn't running on iOS, the worker opens `/open/#<nonce>`.
 * Claim the worker's URL once before loading anything else. A link to this
 * page cannot supply a destination of its own.
 */

import { claimPushedPage, pushedPageHref } from './pushed-page';

const nonce = location.hash.slice(1);
history.replaceState(null, '', location.pathname);

/** Settles after the navigation attempt, for tests. */
export const opening = claimPushedPage(nonce).catch(() => null).then((claimed) => {
  const href = pushedPageHref(claimed);
  if (!href) return;
  const link = document.getElementById('open') as HTMLAnchorElement;
  link.href = href;
  link.hidden = false;
  location.href = link.href;
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) location.replace('/');
});
