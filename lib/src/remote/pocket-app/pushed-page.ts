/**
 * A page pushed to a running Pocket on Apple's platforms: the worker messages it here, since
 * iOS opens any page the worker names inside the app; this page alone can
 * send it to Safari. With no Pocket running the worker opens
 * `OPEN_PAGE_PATH` instead (`open-page.ts`).
 */

import { pushUrl } from 'remote-lib-common';

export const PUSHED_PAGE_KEY = 'pushedPage';
export const OPEN_PAGE_PATH = '/open/';

/**
 * Where to send this page to open `url` in the browser: Safari's own scheme on
 * iOS and iPadOS (whose user agent is a Mac's; touch tells it apart), else the
 * page itself, which a Mac's web app opens in the browser.
 */
export function handOffUrl(url: string): string {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 ? `x-safari-${url}` : url;
}

export function openPushedPages(): void {
  navigator.serviceWorker?.addEventListener('message', (event) => {
    const url = pushUrl((event.data as Record<string, unknown> | null)?.[PUSHED_PAGE_KEY]);
    if (url) window.location.href = handOffUrl(url);
  });
}
