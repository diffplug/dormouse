/**
 * On iOS and iPadOS, the worker messages a running Pocket or opens
 * `OPEN_PAGE_PATH` with a one-time nonce. Both pages use the same rules
 * to choose between normal navigation and the HTTPS hand-off to Safari.
 */

import { pushUrl, randomBase64Url } from 'remote-lib-common';

export const PUSHED_PAGE_KEY = 'pushedPage';
export const OPEN_PAGE_PATH = '/open/';

/**
 * Set on the worker's script URL by a page on iOS or iPadOS, where a Home
 * Screen app opens every page a worker names inside itself. The worker cannot
 * tell an iPad (whose user agent is a Mac's) from a Mac; the page can.
 */
export const SAFARI_HANDOFF_PARAM = 'safari';

/** Safari rejects x-safari-http: for plain HTTP servers. Let iOS open those in-app. */
export function pushedPageHref(value: unknown): string | null {
  const url = pushUrl(value);
  return url?.startsWith('https:') ? `x-safari-${url}` : url;
}

export function openPushedPages(): void {
  navigator.serviceWorker?.addEventListener('message', (event) => {
    const href = pushedPageHref((event.data as Record<string, unknown> | null)?.[PUSHED_PAGE_KEY]);
    if (href) window.location.href = href;
  });
}

/**
 * The hand-off to the open page: one slot, so a newer one replaces one never
 * opened, in a database of its own, so it never moves Pocket's
 * (`lib/src/remote/client/pocket-db.ts`) version, and kept out of that module
 * so the open page loads none of Pocket's key storage before it redirects.
 */
const HANDOFF_DB = 'dormouse-pocket-pushed-page';
const HANDOFF_SLOT = 'pending';

async function inHandOffSlot(run: (store: IDBObjectStore) => void): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(HANDOFF_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(HANDOFF_DB);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDOFF_DB, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
      run(tx.objectStore(HANDOFF_DB));
    });
  } finally {
    db.close();
  }
}

/** Keep `url` for the open page, returning the nonce that claims it. */
export async function handOffPushedPage(url: string): Promise<string> {
  const nonce = randomBase64Url(16);
  await inHandOffSlot((store) => store.put({ nonce, url }, HANDOFF_SLOT));
  return nonce;
}

/** The URL handed off under `nonce`, once; `null` for any other nonce. */
export async function claimPushedPage(nonce: string): Promise<string | null> {
  let url: string | null = null;
  await inHandOffSlot((store) => {
    const read = store.get(HANDOFF_SLOT);
    read.onsuccess = () => {
      const saved = read.result as { nonce?: unknown; url?: unknown } | undefined;
      if (saved?.nonce !== nonce || typeof saved.url !== 'string') return;
      store.delete(HANDOFF_SLOT);
      url = saved.url;
    };
  });
  return url;
}
