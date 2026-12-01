/**
 * Delivering a push (`docs/specs/alert.md` -> Push notifications): what the Burrow
 * posts, and the rule that the Burrow's own ACL — read at send time — chooses who
 * is reached. The transport those calls run under is `burrow-fetch.ts`, shared
 * with the setup-token mint.
 *
 * Only the send lives here, because it needs the enrollment and the ACL, which
 * only the Burrow holds. *When* is the host's delivery scheduler
 * (`lib/src/lib/alert-delivery-scheduler.ts`), which hands a due push to the
 * Burrow in its own process; *what the Session is called* is the Pane label the
 * realm showing it published to that host. Nothing here touches the DOM or a
 * store.
 *
 * Delivery is an HTTP POST to the Relay rather than a relay frame: the relay
 * routes between two live sockets, and the whole point of a push is reaching a
 * phone whose app is closed.
 */

import {
  API_ROUTES,
  MAX_PUSH_QUERY_DELIVERY_IDS,
  PUSH_SEND_DEADLINE_MS,
  boundedPushText,
  knownPairingDeviceLabel,
  pushUrl,
  PUSH_URL_REFUSAL,
  type PushPlaintext,
  utf8Encode,
  type BurrowAclRecord,
  type PushDevicesResponse,
  type PushSendRequest,
  type PushSendResponse,
  type SealedPushRecipient,
  type SealedPushV1,
} from 'remote-lib-common';
import type { PushSendSummary } from '../../host/remote/service-protocol';
import type { PushDevice } from '../../lib/push-devices';
import { burrowFetch, type BurrowFetchOptions } from './burrow-fetch';

/**
 * Longest label we put in a notification title. Every OS truncates well before
 * this on a lock screen; the cap exists so a pathological title cannot bloat
 * the encrypted payload toward the ~4KB Web Push limit.
 */
const PUSH_TITLE_LIMIT = 100;

/** Shown as the notification body; the Pane name carries the information. */
const PUSH_BODY = 'Needs attention';

/**
 * Longest collapse tag we seal. A tag is an internal id and is never displayed,
 * so this is a size bound on the plaintext rather than a sanitization rule —
 * but it runs through the same `boundedPushText`, so the worker re-applying
 * that rule at the sink cannot change what the Burrow sent.
 */
const PUSH_TAG_LIMIT = 64;

/**
 * The Settings dialog's test push. The title says plainly that nothing is
 * actually waiting, so a test that arrives on a phone hours later — or on
 * someone else's phone — cannot be mistaken for a real alarm.
 */
export const PUSH_TEST_TITLE = 'Dormouse test — nothing needs attention';

/** Collapse key for the test, so repeated presses replace rather than stack. */
export const PUSH_TEST_TAG = 'dormouse-push-test';

/**
 * Headroom over the Relay's own per-attempt deadline, covering the round trip
 * and the fan-out's bookkeeping. Small on purpose: the timeout is still there
 * to stop a wedged relay holding the Burrow.
 *
 * This is the one Burrow→Relay call that runs *past* the webview's 15 s command
 * budget, and deliberately: a send is normally fired by the alert path inside
 * the Burrow process, where no webview is waiting at all. Only the Settings
 * dialog's test push is webview-initiated, and there the button giving up first
 * is the right answer — the send it started still finishes.
 */
const PUSH_SEND_MARGIN_MS = 5_000;

/**
 * Apply this sink's bounds to a Pane label. The rule itself is
 * `boundedPushText` in `remote-lib-common`, shared with the worker that
 * re-bounds at the render sink; this wrapper only names the limit and fallback.
 */
export function toPushText(label: unknown, fallback = 'terminal'): string {
  return boundedPushText(label, { limit: PUSH_TITLE_LIMIT, fallback });
}

/** A `BurrowFetchOptions`'s Relay and guarded fetch, plus the authority on who is reached. */
export interface AlertPushDeps extends Pick<BurrowFetchOptions, 'enrollment' | 'fetch'> {
  /** The Burrow's active ACL records — the authority on who may be reached. */
  readonly activeRecords: () => readonly BurrowAclRecord[];
  /**
   * Seal one plaintext to one paired Client's static, or `null` when that
   * Client's static will not seal. A capability, never the key
   * (`docs/specs/remote-security-model.md` -> Push sealing).
   */
  readonly seal: (
    clientStaticPublicKey: string,
    plaintext: Uint8Array,
  ) => Promise<SealedPushV1 | null>;
}

/**
 * The send route refuses the whole POST above its recipient bound. Approval
 * order places replacements after stale statics, so both sending and its
 * preview select the newest records before intersecting Relay subscriptions.
 * Keeping this choice shared prevents Settings naming phones a send omits.
 */
function pushTargets(records: readonly BurrowAclRecord[]): readonly BurrowAclRecord[] {
  return records.slice(-MAX_PUSH_QUERY_DELIVERY_IDS);
}

/**
 * The devices the settings dialog names: subscribed on the Relay **and** still
 * active in the Burrow's ACL, joined by `deliveryId` to the ACL's device labels.
 *
 * Only the Burrow can do this join — it holds the records that mint delivery ids,
 * and the Relay never learns a label. The send path does not need it: the
 * Relay intersects a send's targets with its subscriptions anyway, so asking
 * first would only cost the alarm a round trip; see {@link sendPush}.
 *
 * **The delivery id is the join key and stops here.** It is a bearer capability
 * for that Client's push rows, the caller is the webview realm, and the dialog
 * renders labels only (`docs/specs/security-remote.md` → "What crosses the boundary").
 */
export async function loadPushDevices(deps: AlertPushDeps): Promise<PushDevice[]> {
  const response = await burrowFetch(deps, API_ROUTES.pushDevices);
  const body = (await response.json()) as PushDevicesResponse;

  const labels = new Map(pushTargets(deps.activeRecords()).map((r) => [r.deliveryId, r.label]));
  return body.devices
    .filter((device) => labels.has(device.deliveryId))
    // A record's label is the phone's choice, and one off disk may predate the
    // closed set: shown only as a member (`docs/specs/remote-security-model.md` -> Pairing).
    .map((device) => ({ label: knownPairingDeviceLabel(labels.get(device.deliveryId)) }));
}

/**
 * Push `title` for one Session to every device the ACL still authorizes.
 *
 * `title` is the Pane label the realm showing the Session published to its host,
 * passed in by the host's delivery scheduler: the pane stores live in the
 * renderer, so the Burrow is told what the Session is called and never guesses.
 *
 * **One ciphertext per recipient**, sealed to that ACL record's own Client
 * static (`docs/specs/remote-security-model.md` -> Push sealing).
 */
export async function sendPush(
  deps: AlertPushDeps,
  sessionId: string,
  title: string,
): Promise<PushSendSummary> {
  return sendSealed(deps, {
    title: toPushText(title),
    body: PUSH_BODY,
    tag: boundedPushText(sessionId, { limit: PUSH_TAG_LIMIT, fallback: 'dormouse' }),
  });
}

/** One collapse key for every pushed page, so the latest replaces the last. */
const URL_PUSH_TAG = 'dormouse-url';
/** Longest page address shown as the notification's body; the push opens the whole URL. */
const URL_BODY_LIMIT = 120;

/**
 * Push to phone (`docs/specs/dor-browser.md` -> "Push to phone"): a
 * notification whose tap opens `url`, to the same targets as {@link sendPush}.
 * Throws for a URL `pushUrl` refuses.
 */
export async function sendUrlPush(deps: AlertPushDeps, url: unknown, title: unknown): Promise<PushSendSummary> {
  const href = pushUrl(url);
  if (!href) throw new Error(PUSH_URL_REFUSAL);
  const { host, pathname } = new URL(href);
  const page = boundedPushText(`${host}${pathname === '/' ? '' : pathname}`, { limit: URL_BODY_LIMIT, fallback: host });
  // The page's own title leads where it says more than its address, which the body then names.
  const named = toPushText(title, '');
  const titled = named !== '' && named !== page;
  return sendSealed(deps, {
    title: titled ? named : page,
    body: titled ? `Tap to open ${page}` : 'Tap to open',
    tag: URL_PUSH_TAG,
    url: href,
  });
}

/** Seal `fields` to each target's own Client static and send them through the Relay. */
async function sendSealed(
  deps: AlertPushDeps,
  fields: PushPlaintext,
): Promise<PushSendSummary> {
  // Read at send time, so a revocation during the ring delay takes effect
  // (`docs/specs/alert.md` -> Push notifications owns the recipient rule).
  const all = deps.activeRecords();
  if (all.length === 0) return { targeted: 0, delivered: 0, failed: 0 };
  const records = pushTargets(all);
  if (records.length !== all.length) {
    console.warn(
      `burrow: ${all.length} devices are paired; pushing to the ${MAX_PUSH_QUERY_DELIVERY_IDS} most recent`,
    );
  }

  // Bounded here, before it is sealed, because this is the last layer that can
  // read it: what the worker re-sanitizes at the sink is whatever this
  // produced.
  const plaintext = utf8Encode(JSON.stringify(fields));
  const recipients: SealedPushRecipient[] = [];
  for (const record of records) {
    const sealed = await deps.seal(record.clientStaticPublicKey, plaintext);
    if (sealed) recipients.push({ deliveryId: record.deliveryId, sealed });
  }
  if (recipients.length === 0) {
    // Records none of which would seal reach nobody, and silently
    // would be indistinguishable from having no phones paired.
    console.warn('burrow: no push could be sealed for any paired device');
    return { targeted: 0, delivered: 0, failed: 0 };
  }

  const response = await burrowFetch(
    // The one call that outlives the shared budget: the Relay holds a send open
    // for up to `PUSH_SEND_DEADLINE_MS` per attempt, so aborting at the default
    // 10 s would report deliveries that actually succeeded as failures. Derived
    // from the Relay's own bound plus a margin for the round trip.
    { ...deps, timeoutMs: PUSH_SEND_DEADLINE_MS + PUSH_SEND_MARGIN_MS },
    API_ROUTES.pushSend,
    { recipients } satisfies PushSendRequest,
  );
  // `burrowFetch` threw on a non-2xx; this is the quieter failure class — the
  // Relay accepted the send but a push service refused delivery, which it
  // reports in counts on an HTTP 200. Without this check an all-failed fan-out
  // is indistinguishable from success.
  const result = (await response.json()) as PushSendResponse;
  if (result.failed > 0 || result.delivered === 0) {
    console.warn('burrow: push was not delivered to every device', result);
  }
  return { targeted: recipients.length, delivered: result.delivered, failed: result.failed };
}
