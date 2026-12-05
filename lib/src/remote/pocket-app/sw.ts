/**
 * Pocket's service worker: a push transport, and deliberately nothing more
 * (`docs/specs/pocket-app.md` -> Installable web app).
 *
 * **This is where a push is finally readable** — the Burrow seals to this
 * Client's own static and the Relay forwards ciphertext
 * (`docs/specs/remote-security-model.md` -> Push sealing) — which is why the
 * worker is bundled rather than hand-copied, and imports the same `openPush`
 * and `boundedPushText` the rest of the system runs.
 *
 * The pure functions here take their scope and store as arguments, so
 * `sw.test.ts` drives the decision table directly and `sw-entry.ts` is the only
 * file that names the real globals.
 */

import {
  boundedPushText,
  fromBase64Url,
  isE2eId,
  isSealedPushV1,
  openPush,
  pushUrl,
  utf8Decode,
  type PushPlaintext,
} from 'remote-lib-common';

import type { KnownBurrowStore } from '../client/pocket-db';
import { OPEN_PAGE_PATH, PUSHED_PAGE_KEY, SAFARI_HANDOFF_PARAM, handOffPushedPage } from './pushed-page';

/**
 * Longest title/body this sink will render. The Burrow caps the same fields
 * before sealing them; this is the belt to that suspenders, applied where the
 * untrusted string is finally displayed and where — unlike before the seal —
 * it is the *only* remaining boundary, since the Relay cannot read what it
 * forwards (`docs/specs/alert.md` -> Push notifications).
 */
const PUSH_TEXT_LIMIT = 200;

/**
 * What a push we cannot read still has to show. Every failure lands here rather
 * than returning early, because `userVisibleOnly: true` makes showing nothing a
 * browser-substituted notice charged against the subscription
 * (`docs/specs/pocket-app.md` -> Installable web app).
 */
export const GENERIC_PUSH_NOTIFICATION: PocketNotification = {
  title: 'Dormouse',
  body: 'A terminal needs attention.',
};

/** One notification, already bounded and safe to hand the OS. */
export interface PocketNotification {
  readonly title: string;
  readonly body: string;
  /** Per-Session collapse key (`docs/specs/alert.md` -> Push notifications). */
  readonly tag?: string;
  /** The page a tap opens (`docs/specs/dor-browser.md` -> "Push to phone"). */
  readonly url?: string;
}

/**
 * Turn one delivered payload into the notification to show.
 *
 * **Never throws and never answers nothing**: its input is whatever a push
 * service handed the browser.
 */
export async function notificationForPush(
  payload: unknown,
  store: Pick<KnownBurrowStore, 'get'>,
): Promise<PocketNotification> {
  try {
    return (await openNotification(payload, store)) ?? GENERIC_PUSH_NOTIFICATION;
  } catch {
    return GENERIC_PUSH_NOTIFICATION;
  }
}

/** The readable case, or `null` for every way it can fail to be one. */
async function openNotification(
  payload: unknown,
  store: Pick<KnownBurrowStore, 'get'>,
): Promise<PocketNotification | null> {
  if (!payload || typeof payload !== 'object') return null;
  const envelope = payload as { burrowId?: unknown };
  // Bounded before it becomes a database key.
  if (!isE2eId(envelope.burrowId) || !isSealedPushV1(payload)) return null;

  const record = await store.get(envelope.burrowId);
  // A `pairing-required` record kept its pin but lost its authorization, so it
  // is not a live Client and its Burrow's pushes are not ours to render — the
  // same "cannot decrypt" as an unknown Burrow
  // (`docs/specs/remote-security-model.md` -> Connection).
  if (!record || record.authorization.state !== 'paired') return null;

  // Which seal by the record, never by the envelope: a record paired with a
  // pairing secret opens only under its push subkey too.
  const plaintext = await openPush({
    clientStaticPrivateKey: record.clientStaticKeyPair.privateKey,
    burrowStaticPublicKey: fromBase64Url(record.burrowStaticPublicKey),
    pushKey: record.pairingKeys?.push,
    sealed: payload,
  });
  if (!plaintext) return null;

  const fields: unknown = JSON.parse(utf8Decode(plaintext));
  if (!fields || typeof fields !== 'object') return null;
  const { title, body, tag, url } = fields as { [K in keyof PushPlaintext]?: unknown };
  // Re-validated and re-bounded at the sink even though the Burrow bounded it:
  // this text is terminal-supplied, and the Relay can no longer be the second
  // pair of eyes it used to be.
  const bounded = (value: unknown, fallback: string) =>
    boundedPushText(value, { limit: PUSH_TEXT_LIMIT, fallback });
  return {
    title: bounded(title, GENERIC_PUSH_NOTIFICATION.title),
    body: bounded(body, GENERIC_PUSH_NOTIFICATION.body),
    // A tag is never displayed, so an empty one is simply no tag rather than a
    // fallback string — collapsing onto a shared literal would make unrelated
    // Sessions replace each other's notifications.
    tag: bounded(tag, '') || undefined,
    // Checked again here, the sink that opens it: anything but http(s) opens Pocket.
    url: pushUrl(url) ?? undefined,
  };
}

/** Options for one `showNotification` call; the icons are the app's own. */
function notificationOptions(notification: PocketNotification): NotificationOptionsLike {
  return {
    body: notification.body,
    // An alarm leaves `renotify` at its default, so replacing does not buzz again.
    tag: notification.tag,
    // A pushed page buzzes even when it replaces the last one.
    ...(notification.url ? { data: { url: notification.url }, renotify: true } : {}),
    // Renaming lib/pocket/public/icon-192.png silently breaks these outside iOS.
    icon: '/icon-192.png',
    badge: '/icon-192.png',
  };
}

/** Wire this worker's four handlers onto `scope`. */
export function installPocketWorker(scope: WorkerScope, store: Pick<KnownBurrowStore, 'get'>): void {
  scope.addEventListener('install', () => {
    // Nothing to precache, so there is no reason to wait for the old worker.
    scope.skipWaiting();
  });

  scope.addEventListener('activate', (event) => {
    event.waitUntil(scope.clients.claim());
  });

  scope.addEventListener('push', (event) => {
    // Read inside the handler's own guard: `json()` throws on a body that is
    // not JSON, and a throw here would be a delivery with no notification.
    let payload: unknown = null;
    try {
      payload = event.data ? event.data.json() : null;
    } catch {
      payload = null;
    }
    event.waitUntil(
      notificationForPush(payload, store)
        .then((notification) =>
          scope.registration.showNotification(notification.title, notificationOptions(notification)),
        )
        // `notificationForPush` is total, but `showNotification` still rejects —
        // on a revoked permission, where nothing helps, and on options the UA
        // refuses, where the content-free notice still lands. Retried once for
        // the second case, then swallowed: a rejected `waitUntil` is an
        // unhandled rejection in a worker, and there is nothing left to try.
        .catch(() =>
          scope.registration.showNotification(
            GENERIC_PUSH_NOTIFICATION.title,
            notificationOptions(GENERIC_PUSH_NOTIFICATION),
          ),
        )
        .catch(() => undefined),
    );
  });

  scope.addEventListener('notificationclick', (event) => {
    event.notification.close();
    // A pushed page opens itself, rechecked at this sink; on iOS by way of a
    // page of Pocket's, the one place that can hand it to Safari: a running
    // Pocket by message, else the open page, which takes the page only from
    // this worker, by a nonce it claims once. Known gap: a Pocket launched from
    // its Home Screen icon never sees this event on iOS 26, until it is killed
    // and a tap launches it.
    const url = pushUrl(event.notification.data?.url);
    if (url && opensInsideApp(scope)) {
      event.waitUntil(scope.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
        for (const client of windows) client.postMessage({ [PUSHED_PAGE_KEY]: url });
        const [running] = windows;
        if (running?.focus) return running.focus();
        return handOffPushedPage(url).then((nonce) => scope.clients.openWindow(`${OPEN_PAGE_PATH}#${nonce}`));
      }));
      return;
    }
    if (url) {
      event.waitUntil(scope.clients.openWindow(url));
      return;
    }
    // Preserve an existing window's screen, or start the app at its root.
    // An alarm's payload carries no Pane navigation target.
    event.waitUntil(
      scope.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((windows) => {
          for (const client of windows) {
            if (client.focus) return client.focus();
          }
          return scope.clients.openWindow('/');
        }),
    );
  });
}

/**
 * An iOS Home Screen app opens every page inside itself, even one
 * `openWindow` names, and accepts an `x-safari-` URL there without opening
 * anything; only its own page can hand one to Safari. The page says so on this
 * worker's URL (`SAFARI_HANDOFF_PARAM`).
 */
function opensInsideApp(scope: WorkerScope): boolean {
  return new URL(scope.location.href).searchParams.has(SAFARI_HANDOFF_PARAM);
}

// ---------------------------------------------------------------------------
// The slice of `ServiceWorkerGlobalScope` this worker uses. Declared rather
// than imported: `lib.webworker.d.ts` cannot be loaded beside `lib.dom.d.ts`,
// which the rest of `lib/src` needs — and this module is in the same program as
// the DOM app, since it shares `pocket-db.ts` with it.

interface ExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface PushEventLike extends ExtendableEventLike {
  readonly data?: { json(): unknown } | null;
}

interface NotificationClickEventLike extends ExtendableEventLike {
  readonly notification: { close(): void; readonly data?: { url?: unknown } | null };
}

interface WindowClientLike {
  focus?: () => Promise<unknown>;
  postMessage(message: unknown): void;
}

interface NotificationOptionsLike {
  body: string;
  tag?: string;
  data?: { url: string };
  renotify?: boolean;
  icon: string;
  badge: string;
}

export interface WorkerScope {
  addEventListener(type: 'install', listener: () => void): void;
  addEventListener(type: 'activate', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'push', listener: (event: PushEventLike) => void): void;
  addEventListener(
    type: 'notificationclick',
    listener: (event: NotificationClickEventLike) => void,
  ): void;
  skipWaiting(): void;
  readonly location: { readonly href: string };
  readonly clients: {
    claim(): Promise<void>;
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<unknown>;
  };
  readonly registration: {
    showNotification(title: string, options: NotificationOptionsLike): Promise<void>;
  };
}
