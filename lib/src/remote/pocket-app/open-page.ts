/**
 * `/open/#<url>`: the page the worker opens when a pushed page is tapped and
 * no Pocket is running on iOS, where a Home Screen app opens every page inside
 * itself. A page of its own can hand one to Safari; this one does it before
 * loading anything else, then becomes Pocket once Safari is in front.
 */

import { pushUrl } from 'remote-lib-common';
import { handOffUrl } from './pushed-page';

let url: string | null = null;
try {
  url = pushUrl(decodeURIComponent(location.hash.slice(1)));
} catch {
  // A malformed escape opens nothing.
}
history.replaceState(null, '', location.pathname);
if (url) {
  const link = document.getElementById('open') as HTMLAnchorElement;
  link.href = handOffUrl(url);
  link.hidden = false;
  location.href = link.href;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) location.replace('/');
});
