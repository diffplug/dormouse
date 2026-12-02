/**
 * A page pushed to a running Pocket on iOS or iPadOS: the worker messages it here, since
 * iOS opens any page the worker names inside the app; this page alone can
 * send it to Safari. With no Pocket running the worker opens
 * `OPEN_PAGE_PATH` instead (`open-page.ts`).
 */

import { pushUrl } from 'remote-lib-common';

export const PUSHED_PAGE_KEY = 'pushedPage';
export const OPEN_PAGE_PATH = '/open/';

/**
 * Set on the worker's script URL by a page on iOS or iPadOS, where a Home
 * Screen app opens every page a worker names inside itself. The worker cannot
 * tell an iPad (whose user agent is a Mac's) from a Mac; the page can, by touch.
 */
export const SAFARI_HANDOFF_PARAM = 'safari';

export function needsSafariHandoff(): boolean {
  const { userAgent, maxTouchPoints } = navigator;
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

export function openPushedPages(): void {
  navigator.serviceWorker?.addEventListener('message', (event) => {
    const url = pushUrl((event.data as Record<string, unknown> | null)?.[PUSHED_PAGE_KEY]);
    if (url) window.location.href = `x-safari-${url}`;
  });
}
