/**
 * Dormouse Pocket — the phone-side app (docs/specs/pocket-app.md).
 *
 * Auth screens over {@link PocketClient} — scan a computer's code (or sign in,
 * on a browser that has been here) → pick a paired computer → connect — then,
 * on a successful connect, the real mobile experience: a {@link RemotePtyAdapter}
 * over the session drives `MobileTerminalUi`/`MobileWall` (the same composition
 * the website playground proves out with `FakePtyAdapter`). No bespoke terminal
 * UI.
 *
 * The whole shell — auth screens included — renders on the shared `--vscode-*`
 * design tokens, painted on <body> before first paint by the shell's boot tag
 * and restored before the first render by restorePocketTheme() in main.tsx. Chrome draws only on the three list pairs — see
 * `pocket-chrome.tsx` and docs/specs/theme.md.
 */

import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { clsx } from 'clsx';
import {
  PocketClient,
  RelayRefusalError,
  SessionExpiredError,
  SetupCodeOtherAccountError,
  SetupTokenInvalidError,
  PasskeyUnavailableError,
  BURROW_UNAVAILABLE_MESSAGE,
  type ConnectResult,
  type PocketSocket,
} from '../client/pocket-client';
import { PasskeyAlreadyRegisteredError, browserWebAuthn } from '../client/webauthn';
import { deploymentDirectPeer, frameDomainFor, pocketDeploymentSource, type PocketDeployment } from './deployment';
import { BURROW_IS_AN_APP, SCAN_LABEL, SETUP_PATH } from '../setup-copy';
import {
  UNMINTED_DELIVERY_ID_ERROR,
  probeNoiseSupport,
  type PairingInvitation,
  type SetupBeginResponse,
} from 'remote-lib-common';
import {
  indexedDbKnownBurrowStore,
  indexedDbPendingDeletionStore,
  requirePocketKeyStorage,
  type KnownBurrowSummary,
} from '../client/pocket-db';
import {
  getPushAvailability,
  hasCurrentPushSubscription,
  needsHomeScreenInstall,
  subscribeToPushInBrowser,
  unsubscribeFromPushInBrowser,
  type PushAvailability,
} from '../client/push-subscribe';
import type { RemotePtyAdapter } from '../client/remote-adapter';
import { disposeAllSessions } from '../../lib/terminal-registry';
import { frameSalt } from './frame-salt';
import { PocketWall, type PocketBrowsers } from './PocketWall';
import { ScanInvitation, type StartScan } from './ScanInvitation';
import { ErrorRow, PK, pkButton } from './pocket-chrome';
import { useConfirmStep } from '../../components/escape-layers';
import { mountRemoteWall } from './remote-wall';
import {
  PairingCodeView,
  RELAYED_TRANSPORT,
  ConnectionHeader,
  UnsupportedBrowser,
  Waiting,
  deviceLabel,
  type TransportView,
} from './views';

/**
 * Which screen is up, carrying whatever only that screen has. The two pieces
 * that used to sit beside it — the pairing digits and the connected Burrow — are
 * in here because they are meaningless anywhere else, and keeping them in
 * lockstep with a separate `phase` string was four places to get it wrong.
 */
type Phase =
  /** A session kept from an earlier launch, before its first read answers. */
  | { readonly at: 'restoring' }
  | { readonly at: 'auth' }
  | { readonly at: 'scan' }
  /** `code` is null for the moment between the handshake and the sampled code. */
  | { readonly at: 'pairing'; readonly code: string | null }
  | { readonly at: 'burrows' }
  | { readonly at: 'wall'; readonly burrow: BurrowView; readonly classical: boolean };

/** One row of the Burrows view: a pinned record, plus what the Relay knows. */
export interface BurrowView {
  burrowId: string;
  label: string;
  online: boolean;
  /**
   * The pinned record has lost its authorization — an authenticated
   * `pairing-required`, or a local removal that has not finished. The row
   * offers *Pair again* rather than a Connect that can only fail.
   */
  needsPairing: boolean;
  /**
   * The Relay's list, read successfully, no longer names this Burrow: it was
   * removed from the account or the Relay. The row offers *Forget* alone.
   * Absent is listed.
   */
  removed?: boolean;
  /**
   * The record was paired under an account other than the signed-in one, so
   * this session's Relay does not hold the Burrow. The row keeps its offline
   * face; absent is the signed-in account's.
   */
  otherAccount?: boolean;
}

/**
 * A Burrow push can be registered against: paired, of the signed-in account,
 * and still on the Relay's list, whose `pushSubscribe` refuses a Burrow the
 * session's account does not hold.
 */
function isPushTarget(burrow: BurrowView): boolean {
  return !burrow.needsPairing && !burrow.removed && !burrow.otherAccount;
}

/** What a removed Burrow's row says, by who serves this Pocket. */
export const BURROW_REMOVED_COPY: Record<PocketDeployment, string> = {
  hosted: 'Removed from your account',
  'self-host': 'No longer enrolled with this Relay',
};

type PushConfigState =
  | { status: 'loading' }
  | { status: 'ready'; key: string }
  | { status: 'disabled' }
  | { status: 'error' };

export type PushConfigStatus = PushConfigState['status'];

/** The copy a run that arrived from the phone's own camera leads with. */
export const CAMERA_BOOTSTRAP_MESSAGE = 'Scan again from inside Dormouse Pocket';

export default function App({
  arrivedByCamera = false,
  startScan,
}: {
  /** This run was opened from a `#pair?` link the native camera followed. */
  arrivedByCamera?: boolean;
  /** Test/story seam for the camera; see {@link ScanInvitation}. */
  startScan?: StartScan;
}): React.ReactElement {
  /**
   * Who serves this Pocket, read off its own origin: read at mount, and **awaited
   * before every Connect and pairing**, which fail retryably on a read that does
   * not complete, so no direct peer is built before it is known.
   */
  const deploymentSource = useMemo(() => pocketDeploymentSource(window.fetch.bind(window), location.host), []);
  const [deployment, setDeployment] = useState<PocketDeployment>('self-host');
  const requireDeployment = useCallback(async (): Promise<PocketDeployment> => {
    const which = await deploymentSource.require();
    setDeployment(which);
    return which;
  }, [deploymentSource]);
  useEffect(() => {
    // A failure here is reported by the Connect or pairing that reads again.
    requireDeployment().catch(() => {});
  }, [requireDeployment]);
  const client = useMemo(
    () =>
      new PocketClient({
        wsBase: location.origin.replace(/^http/, 'ws'),
        fetch: window.fetch.bind(window),
        webauthn: browserWebAuthn,
        createWebSocket: (url) => new WebSocket(url) as unknown as PocketSocket,
        // Hosted's Pocket gathers through Cloudflare STUN, a self-host Relay's
        // through none: one bundle, told apart by what its origin serves.
        createDirectPeer: deploymentDirectPeer(deploymentSource),
        knownBurrows: indexedDbKnownBurrowStore(),
        pendingDeletions: indexedDbPendingDeletionStore(),
      }),
    [deploymentSource],
  );

  /**
   * Whether this runtime can run the protocol at all. **Null until the probe
   * settles, and no remote operation happens before it does**: a runtime
   * without X25519 is gated, never degraded
   * (`docs/specs/remote-security-model.md` → Burrow identity).
   */
  const [noiseSupported, setNoiseSupported] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    // The probe never throws — every rejection, a missing WebCrypto included,
    // is `false`.
    void probeNoiseSupport().then((ok) => {
      if (live) setNoiseSupported(ok);
    });
    return () => {
      live = false;
    };
  }, []);

  /**
   * iOS in a browser tab. Probed once at mount — installing means relaunching
   * from the Home Screen, which is a different app instance (and a different
   * storage partition) than the one asking, so the answer cannot change under
   * this run.
   */
  const [needsInstall] = useState(needsHomeScreenInstall);

  /**
   * The authenticator refused to register because it already holds a passkey
   * the Relay has. Not stored: we learn that one exists, never its id or its
   * key, and {@link PocketClient.hasPriorUse} answers from material this
   * browser can actually use. So it lives here, for this screen, until the
   * sign-in it steers to caches the real thing.
   */
  const [passkeyAlreadyRegistered, setPasskeyAlreadyRegistered] = useState(false);

  const [phase, setPhase] = useState<Phase>(() => ({
    at: client.sessionToken === null ? 'auth' : 'restoring',
  }));
  /**
   * The list's copy of the native-camera notice: a kept session skips the
   * sign-in screen that carries it, and it is moot once a scan is opened here.
   */
  const [cameraNoticeOnList, setCameraNoticeOnList] = useState(arrivedByCamera);
  /**
   * The last failure. Unkeyed, because every screen that reports one owns its
   * whole viewport: whatever failed last is the only thing there is to say.
   */
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [burrows, setBurrows] = useState<BurrowView[]>([]);
  /** Set by Cancel on the waiting screen, so the abort is not reported as a failure. */
  const cancelledPairingRef = useRef(false);
  const [pushState, setPushState] = useState<PushAvailability | null>(null);
  /** Null while the Relay's answer is unknown — see the effect below. */
  const [pushSubscribedBurrowIds, setPushSubscribedBurrowIds] = useState<Set<string> | null>(null);
  const [pushSubscriptionCurrent, setPushSubscriptionCurrent] = useState(false);
  const [pushConfig, setPushConfig] = useState<PushConfigState>({ status: 'loading' });
  /**
   * A monotonic token: every push read commits only while it is still the
   * current one, so anything newer — a later load, or a completed registration
   * — supersedes a load whole rather than each continuation carrying a guard.
   * Cheaper than a cleanup, and it survives the hop onto the wall.
   */
  const pushLoadRunRef = useRef(0);
  const adapterRef = useRef<RemotePtyAdapter | null>(null);

  /**
   * The Relay's VAPID key, and whether this browser's subscription still
   * matches it. One operation, two callers: the Burrows-entry load below (which
   * commits only while its run token is current) and the Retry action.
   */
  const loadPushConfig = useCallback(
    async (commit: () => boolean) => {
      setPushConfig({ status: 'loading' });
      try {
        const key = await client.getPushConfig();
        const subscriptionCurrent =
          key !== null &&
          (await hasCurrentPushSubscription(key, client.registeredPushEndpoint()).catch(
            () => false,
          ));
        if (!commit()) return;
        setPushConfig(key === null ? { status: 'disabled' } : { status: 'ready', key });
        setPushSubscriptionCurrent(subscriptionCurrent);
      } catch (err) {
        if (commit()) setPushConfig({ status: 'error' });
        throw err;
      }
    },
    [client],
  );

  // Availability depends on browser state the app cannot change (permission,
  // whether it was launched from the Home Screen), so it is read on entering the
  // Burrows list rather than tracked as a store — that per-visit probe is the
  // authoritative one.
  //
  // Keyed to the `burrows` phase alone, so the hop onto the wall neither refetches
  // it nor throws it away; the run token (above) is what supersedes an in-flight
  // read instead of a cleanup. (`App` never unmounts between phases, so there is
  // nothing to tear down on the way out.)
  //
  // The VAPID key is fetched here too, so the Enable tap has no network round
  // trip in front of the permission prompt — iOS drops transient activation
  // across one.
  const at = phase.at;
  useEffect(() => {
    if (at !== 'burrows') return;
    const run = ++pushLoadRunRef.current;
    const current = () => pushLoadRunRef.current === run;
    setPushSubscriptionCurrent(false);
    void getPushAvailability().then((state) => {
      if (current()) setPushState(state);
    });
    void loadPushConfig(current).catch(() => {
      // Reported by the card's Retry state; a failed prefetch is not an alert.
    });
    // Which Burrows this device already registered with, asked by presenting this
    // browser's own delivery ids. Without it a reload re-offers Enable for every
    // Burrow, including ones the Relay already holds a row for. Authoritative
    // rather than merged, so a row pruned after a 410 stops claiming push is on.
    // Null means unanswered, which `isPushOn` below reads as not-on rather than
    // settling it at empty.
    setPushSubscribedBurrowIds(null);
    void client
      .listPushSubscribedBurrows()
      .then((burrowIds) => {
        if (current()) setPushSubscribedBurrowIds(new Set(burrowIds));
      })
      .catch(() => {
        // Stay unanswered. A read that failed learned nothing, so the card
        // re-offers its idempotent Enable rather than claiming push is on; the
        // next Burrows entry re-reads.
      });
  }, [at, client, loadPushConfig]);

  /**
   * Whether this device is registered for push notifications with one Burrow.
   *
   * Demands both a Relay row and a browser subscription that still matches it,
   * since either half missing means the repair path has to stay offered — and
   * an unanswered read (in flight, or failed) is not a row.
   */
  const isPushOn = (burrowId: string): boolean =>
    pushSubscriptionCurrent && (pushSubscribedBurrowIds?.has(burrowId) ?? false);

  /** Dispose the adapter and its terminal sessions; the socket and phase are the caller's. */
  const teardownAdapter = useCallback(() => {
    void adapterRef.current?.dispose();
    adapterRef.current = null;
    disposeAllSessions();
  }, []);

  /**
   * End the session outright: **no adapter without a socket, and no socket
   * without an adapter.** Every way out of a live wall lands here — leaving it,
   * an expired session, an adapter that could not stand up — so the three
   * cannot drift into different ideas of what "ended" means. The two paths that
   * deliberately do only half are `setOnBurrowGone` (the session is already
   * gone; the relay socket may still be open, and the next Connect reuses it)
   * and `onCancelPairing` (there is no adapter yet).
   */
  const endSession = useCallback(() => {
    teardownAdapter();
    client.close();
  }, [client, teardownAdapter]);

  const run = useCallback(
    async (label: string, fn: () => Promise<unknown>) => {
      setError(null);
      setBusy(label);
      try {
        await fn();
      } catch (err) {
        // A dead session is not reportable, it is actionable: the token is
        // already discarded, so every view above sign-in would fail the same
        // way, and an installed Pocket has no reload affordance to escape with.
        // Drop to sign-in, where one passkey prompt restores everything —
        // the pinned Burrows and push registration both outlive the session.
        if (err instanceof SessionExpiredError || err instanceof PasskeyUnavailableError) {
          endSession();
          setPhase({ at: 'auth' });
          setError(err.message);
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [endSession],
  );

  /**
   * The Burrows list: the pinned records, with online state stamped on from the
   * Relay, and a record of the signed-in account the Relay's list no longer
   * names marked removed — only ever off a list that was read, since a failed
   * read throws. **Another account's record is never marked removed**, only
   * `otherAccount`: this session's list names only its own account's Burrows,
   * so it can say nothing about that one. **A Burrow with no
   * record is not shown** — the Relay's list is discovery, and a row for a
   * computer this phone holds no key for would offer an action that cannot
   * exist.
   */
  const readBurrows = useCallback(async (): Promise<BurrowView[]> => {
    const account = client.accountId;
    const [records, enrolled] = await Promise.all([client.listKnownBurrows(), client.listBurrows()]);
    const online = new Map(enrolled.map((burrow) => [burrow.burrowId, burrow.online]));
    return records.map((record) => {
      const ours = account !== null && record.accountId === account;
      return toBurrowView(record, online.get(record.burrowId) ?? false, {
        removed: ours && !online.has(record.burrowId),
        otherAccount: !ours,
      });
    });
  }, [client]);

  const loadBurrows = useCallback(async (): Promise<BurrowView[]> => {
    const views = await readBurrows();
    setBurrows(views);
    setPhase({ at: 'burrows' });
    // Owed deletions retry here: this runs after every sign-in and on every
    // return to the list, and a tombstone clears only on the Relay's answer.
    // Never awaited: it is best-effort, never throws, and nothing on the list
    // it just painted depends on it — a backlog is N serial DELETEs.
    void client.retirePendingDeletions();
    return views;
  }, [client, readBurrows]);

  /** `loadBurrows` from another screen, for `run`: a 401 drops to sign-in
   *  through `run`; any other failure still lands on the list, saying why,
   *  where Refresh retries, rather than stranding the screen it started on. */
  const enterBurrows = useCallback(
    () =>
      loadBurrows().catch((err: unknown) => {
        setPhase({ at: 'burrows' });
        throw err;
      }),
    [loadBurrows],
  );

  // A kept session's first read, once the capability gate passes: it finds
  // out whether the Relay still honors the session.
  useEffect(() => {
    if (at !== 'restoring' || !noiseSupported) return;
    void run('refresh', enterBurrows);
  }, [at, enterBurrows, noiseSupported, run]);

  // Socket drop / burrow-gone: dispose the adapter and fall back to Burrows.
  useEffect(() => {
    client.setOnBurrowGone(() => {
      teardownAdapter();
      setError('The connection to the computer ended.');
      setPhase({ at: 'burrows' });
    });
    return () => client.setOnBurrowGone(null);
  }, [client, teardownAdapter]);

  /**
   * Which path carries the live session, and why. Subscribed rather than read on
   * render: the cutover happens seconds into a session, long after the wall is
   * up, and an attempt that quietly stays relayed changes only the detail.
   */
  const [transport, setTransport] = useState<TransportView>(RELAYED_TRANSPORT);
  useEffect(() => {
    client.setOnTransportChanged((path, cause) => setTransport({ path, cause }));
    return () => client.setOnTransportChanged(null);
  }, [client]);

  /** The connect half, shared so a fresh pairing can continue straight into it. */
  const connectTo = useCallback(
    async (burrow: BurrowView) => {
      const which = await requireDeployment();
      const decision: ConnectResult = await client.connect(burrow.burrowId);
      if (!decision.ok) {
        // The record has already been rewritten where the Burrow said
        // `pairing-required`; re-reading is what puts *Pair again* on the row.
        if (decision.pairingRequired) await loadBurrows();
        // Unanswered — the Relay's offline error among the causes — may be a
        // Burrow removed since the list was read: re-read, and say so where
        // the list no longer names it. A read that fails says nothing new.
        if (decision.message === BURROW_UNAVAILABLE_MESSAGE) {
          const views = await loadBurrows().catch(() => null);
          if (views?.find((view) => view.burrowId === burrow.burrowId)?.removed) {
            throw new Error(BURROW_REMOVED_COPY[which]);
          }
        }
        throw new Error(decision.message);
      }
      try {
        // Past `requireDeployment`, so this reads the answer it just got.
        adapterRef.current = await mountRemoteWall(
          client,
          frameDomainFor(deploymentSource.known, location.origin) ? { frames: true } : undefined,
        );
      } catch (err) {
        // The session is already established, and the throw sends the user back
        // to the Burrows list — where nothing can end it. Leaving it up keeps
        // this phone keepaliving a Burrow it is not attached to and holding one
        // of the Burrow's session slots, while the next Connect handshakes over
        // the top of it.
        endSession();
        throw err;
      }

      setPhase({ at: 'wall', burrow, classical: decision.classical });
    },
    [client, deploymentSource, endSession, loadBurrows, requireDeployment],
  );

  const onConnect = (burrow: BurrowView) => run('connect', () => connectTo(burrow));

  const onWallError = useCallback((error: unknown) => {
    endSession();
    setError(error instanceof Error ? error.message : String(error));
    setPhase({ at: 'burrows' });
  }, [endSession]);

  /**
   * A scanned or pasted invitation, from the moment it parses to the moment the
   * ceremony ends. The invitation itself never leaves this call: it is a live
   * credential, and the only place it is allowed to exist is the argument list
   * of the pairing it starts.
   */
  const onScanned = useCallback(
    (invitation: PairingInvitation) =>
      run('pair', async () => {
        await requirePocketKeyStorage();
        // Before anything is spent: a pairing continues into a connect.
        await requireDeployment();
        cancelledPairingRef.current = false;
        const label = deviceLabel();
        // A signed-in phone has no passkey to create, so it spends the code
        // rather than leaving a photographed QR redeemable. A refusal aborts:
        // the code is dead or another account's (`retireScanned`), and pairing
        // with it would fail at the Burrow anyway.
        // A stored session the Relay no longer honors — a self-host Relay
        // restarted — is refused at the session gate before the code is spent,
        // so the scan carries on through sign-in with the same code.
        const fromList = client.sessionToken !== null && (await retireUnlessExpired(client, invitation.setupToken));
        let spent = fromList;
        if (!fromList) {
          // A browser with no usable passkey registers one with the scanned
          // token; anything else signs in with what it already holds.
          let mustRegister = !hasPriorUseNow(client, passkeyAlreadyRegistered);
          // **A passkey this browser holds signs in only if the code's own
          // account has it.** Otherwise — a code from a second Hosted account,
          // or a credential whose `finish` never reached the Relay — signing in
          // could only reach an account the code cannot be spent under, so the
          // scan registers with the code instead. The peek's challenge is
          // reused for that registration. Skipped when the authenticator has
          // already refused a duplicate: then a passkey for this account exists
          // on this device even with nothing stored.
          let begin: SetupBeginResponse | undefined;
          if (!mustRegister && !passkeyAlreadyRegistered) {
            begin = await client.beginSetup(invitation.setupToken);
            mustRegister = !client.holdsAnyCredential(begin.existingCredentialIds);
          }
          if (!mustRegister) {
            // A sign-in can outlast the peek's challenge, so a registration
            // after one begins afresh.
            begin = undefined;
            try {
              await client.signin();
            } catch (err) {
              // **A Relay that says it has never heard of this credential
              // outranks this browser's own record of prior use.** `setup`
              // caches the passkey before `setupFinish`, so a first run whose
              // `finish` never reached the Relay leaves a browser that reads
              // as returning while holding a credential the account never got.
              // Without this, every later scan signs in, fails, and clearing
              // site data is the only way out.
              //
              // **Only the 404.** Every other refusal — a challenge that
              // expired while the user sat at the Face ID prompt, a rejected
              // assertion, a restarting Relay's 502 — refuses *this attempt*
              // and proves nothing; registering on one would spend the
              // single-use setup token and mint a redundant second passkey. A
              // dismissed prompt or a dead radio propagates as before.
              if (!(err instanceof RelayRefusalError) || err.status !== 404) throw err;
              mustRegister = true;
            }
          }
          if (mustRegister) {
            try {
              await client.setup({ setupToken: invitation.setupToken, begin }, label);
            } catch (err) {
              // Registration can never succeed on this device, so the scan is
              // over: sign-in leads, and is now known to work.
              if (err instanceof PasskeyAlreadyRegisteredError) setPasskeyAlreadyRegistered(true);
              throw err;
            }
            // Registering signed in too: the finish carried the session.
            spent = true;
          }
        }
        if (!spent) await retireScanned(client, invitation.setupToken);
        await client.retirePendingDeletions();

        setPhase({ at: 'pairing', code: null });
        // **Nothing may throw out of here while the pairing screen is up.** It
        // shows two digits and a Cancel button and renders no error, so a throw
        // left standing hides the one sentence the path exists to deliver —
        // `BurrowIdentityMismatchError` above all, but equally a dismissed
        // authenticator prompt or a connect the Burrow refused after approving the
        // pair. `pair` and `connect` report denials as results and throw for the
        // rest, so the whole span is covered rather than either call.
        try {
          // The digits land on the screen already showing them, and only while it
          // is still up — a code arriving after Cancel has nowhere to go.
          const result = await client.pair(invitation, label, (code) =>
            setPhase((current) => (current.at === 'pairing' ? { at: 'pairing', code } : current)),
          );
          if (cancelledPairingRef.current) {
            // The user stopped waiting; whatever the ceremony answered afterwards
            // is not a failure to report at them.
            await loadBurrows();
            return;
          }
          // The catch below leaves the screen and re-reads the list; re-reading
          // here too would let a failed read replace the refusal's message.
          if (!result.ok) throw new Error(result.message);
          // Approving on the laptop should land the phone in a terminal, not back
          // on a list. Re-labelling busy keeps the screen showing progress.
          setBusy('connect');
          const view = toBurrowView(result.record, true);
          const firstList = [view];
          setBurrows((prev) => fromList ? withRecord(prev, view) : firstList);
          await connectTo(view);
          // A scan that signed in skipped the account's list. Fill it in
          // without holding up Back or a disconnect. A subsequent Refresh
          // or Remove owns its newer list even if this read answers last.
          if (!fromList) {
            void readBurrows().then((views) => {
              setBurrows((current) => current === firstList ? views : current);
            }).catch(() => {}); // Keep the paired row. Refresh retries.
          }
        } catch (err) {
          // Leave first, then re-read, so a failed re-read cannot strand them
          // either. Both are no-ops once a successful connect has moved on.
          setPhase((current) => (current.at === 'pairing' ? { at: 'burrows' } : current));
          await loadBurrows().catch(() => undefined);
          // Cancellation also covers rejected WebAuthn/storage work. Account
          // failures still reach run(), which restores the sign-in screen.
          if (
            cancelledPairingRef.current &&
            !(err instanceof SessionExpiredError) &&
            !(err instanceof PasskeyUnavailableError)
          ) {
            return;
          }
          throw err;
        }
      }),
    [client, connectTo, loadBurrows, passkeyAlreadyRegistered, readBurrows, requireDeployment, run],
  );

  const onCancelPairing = () => {
    cancelledPairingRef.current = true;
    // Closing the socket is what ends a ceremony there is no other way out of:
    // the Burrow's own invitation is spent by the outcome or by its TTL, and the
    // waiter this drops is the only thing still holding the screen.
    client.close();
    setPhase({ at: 'burrows' });
  };

  const onForget = (burrow: BurrowView) =>
    run('forget', async () => {
      await client.forgetBurrow(burrow.burrowId);
      await loadBurrows();
    });

  // Must stay free of network round trips before the permission prompt — see
  // the prefetch effect above.
  const onEnablePush = () =>
    run(PUSH_OP, async () => {
      if (pushConfig.status !== 'ready') {
        throw new Error('Could not read this Relay’s push settings. Try again.');
      }
      try {
        const subscription = await subscribeToPushInBrowser(pushConfig.key, () => {
          // The scope no longer holds an address the Relay can reach, so no Burrow
          // may keep claiming push notifications through it. The moment it becomes
          // true, which is what re-offers Enable if minting the replacement then
          // throws and there is no response to correct the UI with.
          setPushSubscriptionCurrent(false);
        });
        // Owed deletions first: a replacement registered while a superseded
        // delivery row is still on the Relay would leave that row reachable.
        await client.retirePendingDeletions();
        // Every paired, listed Burrow, not only the unregistered ones, so one
        // tap also repairs a rotated endpoint everywhere. Each response commits
        // as it lands rather than after the loop: a registration that fails on
        // the third Burrow must not throw away the first two.
        // A pairing whose delivery id its computer did not mint is refused for
        // good, not for now; it must not stop the Burrows after it registering.
        const unminted: string[] = [];
        for (const burrow of burrows.filter(isPushTarget)) {
          let burrowIds: string[];
          try {
            ({ burrowIds } = await client.subscribeToPush(burrow.burrowId, subscription));
          } catch (err) {
            if (!isUnmintedRefusal(err)) throw err;
            unminted.push(burrow.label);
            continue;
          }
          // Newer than any load still in flight — it answered the same question
          // about the same device, later — so it takes the token from the load
          // whole, dropping every continuation at once rather than each carrying
          // its own guard. The response is authoritative and complete for this
          // device, so it replaces the set rather than adding to it.
          pushLoadRunRef.current++;
          setPushSubscriptionCurrent(true);
          setPushSubscribedBurrowIds(new Set(burrowIds));
        }
        if (unminted.length > 0) {
          throw new Error(
            `Push could not be turned on for ${unminted.join(', ')}. Update Dormouse on ` +
              `${unminted.length === 1 ? 'that computer' : 'those computers'}, then pair this phone again.`,
          );
        }
      } catch (err) {
        // A denied permission prompt is a failure that changes availability, and
        // availability is only probed on entering Burrows — so without this the
        // card stays up offering an Enable that can only throw again. Re-probed
        // before rethrowing, so the error still gets its one showing.
        void getPushAvailability().then(setPushState);
        throw err;
      }
    });

  // A config retry deliberately stops after caching the key. The next Enable
  // tap is the fresh user gesture the iOS permission prompt requires.
  const onRetryPushConfig = () => run('push-config', () => loadPushConfig(() => true));

  const leaveWall = () => {
    endSession();
    setPhase({ at: 'burrows' });
  };

  // Local only: the pinned Burrows and push registration stay, as on expiry.
  const signOut = () => {
    client.signOut();
    setError(null);
    setPhase({ at: 'auth' });
  };

  // A phone that is leaving: every record goes the way Remove takes it, and
  // the browser's push address with them. A failure part-way leaves this
  // screen up, signed in, to try again; what was already removed stays removed.
  const forgetThisPhone = () =>
    run(FORGET_PHONE_OP, async () => {
      await client.forgetThisPhone();
      await unsubscribeFromPushInBrowser();
      setBurrows([]);
      setPhase({ at: 'auth' });
    });

  // --- Views ---------------------------------------------------------------

  // Gated, not degraded: nothing above has performed a remote operation, and
  // nothing below is reachable until the probe answers.
  if (noiseSupported === false) return <UnsupportedBrowser />;
  if (noiseSupported === null) return <Waiting />;

  const openScanner = () => {
    setError(null);
    setCameraNoticeOnList(false);
    setPhase({ at: 'scan' });
  };

  const frameDomain = frameDomainFor(deployment, location.origin);

  switch (phase.at) {
    case 'scan':
      return (
        <ScanInvitation
          busy={busy}
          error={error}
          appOrigin={location.origin}
          startScan={startScan}
          onScanned={onScanned}
          onCancel={() => {
            // A scan that signed in but failed afterwards has a session and no
            // list: `onScanned` only reads one on a path that reaches pairing.
            // So the way back is the read, not a bare phase change — otherwise
            // the Burrows view claims nothing is paired until Refresh.
            if (client.sessionToken === null) {
              setError(null);
              setPhase({ at: 'auth' });
              return;
            }
            void run('refresh', enterBurrows);
          }}
        />
      );
    case 'pairing':
      return <PairingCodeView code={phase.code} onCancel={onCancelPairing} />;
    case 'restoring':
      return <Waiting />;
    case 'auth':
      return (
        <SetupOrSignin
          busy={busy}
          error={error}
          // Read here, never latched: a scan that registers a passkey has to
          // flip this screen on the next commit, so a later drop back to auth
          // offers sign-in rather than a second registration.
          hasPriorUse={client.hasPriorUse()}
          arrivedByCamera={arrivedByCamera}
          passkeyAlreadyRegistered={passkeyAlreadyRegistered}
          needsInstall={needsInstall}
          onScan={openScanner}
          onSignin={() =>
            run('signin', async () => {
              await client.signin();
              await enterBurrows();
            })
          }
        />
      );
    case 'wall':
      // The adapter is stood up before the phase moves, so the ref is set
      // whenever this branch is reachable.
      return adapterRef.current ? (
        <ConnectedView
          burrow={phase.burrow}
          adapter={adapterRef.current}
          transport={transport}
          classical={phase.classical}
          onLeave={leaveWall}
          onError={onWallError}
          browsers={frameDomain ? {
            session: client,
            burrowId: phase.burrow.burrowId,
            frameDomain,
            salt: frameSalt,
            transport,
            onReconnect: () => {
              leaveWall();
              onConnect(phase.burrow);
            },
          } : undefined}
        />
      ) : (
        <Waiting />
      );
    case 'burrows':
      return (
        <BurrowsView
          burrows={burrows}
          deployment={deployment}
          arrivedByCamera={cameraNoticeOnList}
          busy={busy}
          error={error}
          isPushSubscribed={isPushOn}
          pushState={pushState}
          pushConfigStatus={pushConfig.status}
          onRefresh={() => run('refresh', loadBurrows)}
          onScan={openScanner}
          onConnect={onConnect}
          onForget={onForget}
          onEnablePush={onEnablePush}
          onRetryPushConfig={onRetryPushConfig}
          onSignOut={signOut}
          onForgetThisPhone={forgetThisPhone}
        />
      );
  }
}

/**
 * Spend a scanned code under the session held: false, with nothing spent, when
 * the Relay no longer honors that session. Any other refusal throws.
 */
async function retireUnlessExpired(client: PocketClient, setupToken: string): Promise<boolean> {
  try {
    await retireScanned(client, setupToken);
    return true;
  } catch (err) {
    if (err instanceof SessionExpiredError) return false;
    throw err;
  }
}

/**
 * Spend a scanned code under the session held. A Hosted session spends only
 * its own account's codes, so a refusal of a code that is still live is one
 * minted under another account: {@link SetupCodeOtherAccountError}, rather
 * than the dead code the refusal alone reads as.
 */
async function retireScanned(client: PocketClient, setupToken: string): Promise<void> {
  try {
    await client.retireSetupToken(setupToken);
  } catch (err) {
    if (err instanceof SetupTokenInvalidError && (await mintedElsewhere(client, setupToken))) {
      throw new SetupCodeOtherAccountError();
    }
    throw err;
  }
}

/** Whether a live `setupToken` was minted under an account other than the session's. */
async function mintedElsewhere(client: PocketClient, setupToken: string): Promise<boolean> {
  try {
    const { accountId } = await client.beginSetup(setupToken);
    return client.accountId !== null && accountId !== client.accountId;
  } catch {
    return false;
  }
}

/**
 * The Relay's refusal of a delivery id its Burrow did not mint
 * (`docs/specs/relay.md` -> "Web Push"): a pairing made by a computer from
 * before minting, which only updating it and re-pairing repairs.
 */
function isUnmintedRefusal(err: unknown): boolean {
  return (
    err instanceof RelayRefusalError &&
    err.status === 403 &&
    err.message === UNMINTED_DELIVERY_ID_ERROR
  );
}

/** One pinned record as the list renders it. */
function toBurrowView(
  record: KnownBurrowSummary,
  online: boolean,
  { removed, otherAccount }: Pick<BurrowView, 'removed' | 'otherAccount'> = {},
): BurrowView {
  return {
    burrowId: record.burrowId,
    label: record.label || record.burrowId,
    online,
    needsPairing: record.authorization.state !== 'paired',
    ...(removed ? { removed } : {}),
    ...(otherAccount ? { otherAccount } : {}),
  };
}

/** Splice a freshly paired record into the list without waiting for a re-read. */
function withRecord(burrows: BurrowView[], view: BurrowView): BurrowView[] {
  const index = burrows.findIndex((burrow) => burrow.burrowId === view.burrowId);
  if (index < 0) return [...burrows, view];
  return burrows.map((burrow, at) => (at === index ? view : burrow));
}

/**
 * Whether a sign-in from this browser is a real path. `hasPriorUse` is stored
 * passkey material; the authenticator's own refusal to duplicate a registered
 * credential is the stronger evidence, and outranks it.
 */
function hasPriorUseNow(client: PocketClient, passkeyAlreadyRegistered: boolean): boolean {
  return passkeyAlreadyRegistered || client.hasPriorUse();
}

// --- ConnectedView ---------------------------------------------------------

/**
 * What the list of paired machines is called, on its own header and on the back
 * button that returns to it, so the two cannot drift. "Burrows", not
 * "Computers": one computer runs two Burrows (standalone and the VS Code
 * extension enroll separately), so the machine is the wrong noun.
 */
export const BURROWS_TITLE = 'Burrows';

/**
 * The empty list, which is also where the noun gets introduced — this is the
 * first screen a signed-in phone with nothing paired lands on. Exported so the
 * tests that assert "the list is empty" match the shipped sentence rather than
 * a copy of it.
 */
export const BURROWS_EMPTY =
  `No Burrows paired yet. ${BURROW_IS_AN_APP} On the computer, open ${SETUP_PATH}, `
  + 'then scan the code.';

/** The connected Pocket shell: the remote wall, with the way back to the Burrows on its Sessions screen. */
export function ConnectedView({
  burrow,
  adapter,
  transport = RELAYED_TRANSPORT,
  classical,
  onLeave,
  onError,
  browsers,
}: {
  burrow: BurrowView;
  adapter: RemotePtyAdapter;
  /** Which path carries the session, and why; see {@link ConnectionHeader}. */
  transport?: TransportView;
  /** See {@link ConnectionHeader}. */
  classical: boolean;
  onLeave: () => void;
  onError?: (error: unknown) => void;
  /** Where this phone frames pages. */
  browsers?: PocketBrowsers;
}): React.ReactElement {
  return (
    <PocketWall
      adapter={adapter}
      browsers={browsers}
      onError={onError}
      // A classical session opens on its notice.
      initialView={classical ? 'sessions' : 'terminal'}
      sessionsHeader={(
        <ConnectionHeader
          title={burrow.label || burrow.burrowId}
          transport={transport}
          classical={classical}
          leading={(
            <button type="button" className={pkButton({ tone: 'ghost', size: 'sm' })} onClick={onLeave}>
              ‹ {BURROWS_TITLE}
            </button>
          )}
        />
      )}
    />
  );
}

// --- SetupOrSignin ---------------------------------------------------------

// This screen owns the button the laptop's panel names, so the label lives in
// the leaf both bundles import. Re-exported because the tests press it here.
export { SCAN_LABEL };

/**
 * The auth screen, in two layouts on one question: does this browser hold a
 * passkey it could sign in with?
 *
 * **Scanning is the only way in.** There is no setup password and no typed
 * credential: a first run leads with the scanner, because pointing this phone
 * at the computer is both the account setup and the pairing, and a browser that
 * holds a passkey leads with sign-in and keeps the scan beside it — a signed-in
 * phone still scans to pair a *new* computer.
 *
 * The install guidance goes here rather than after sign-in because this is the
 * screen that mints the partition-bound *passkey* it warns about — the last
 * point at which the advice is still free to take.
 */
export function SetupOrSignin({
  busy,
  error,
  hasPriorUse,
  arrivedByCamera = false,
  passkeyAlreadyRegistered = false,
  needsInstall,
  onScan,
  onSignin,
}: {
  busy: string | null;
  error: string | null;
  /** Stored passkey material — evidence a sign-in from here can work. */
  hasPriorUse: boolean;
  /**
   * This run was opened by the phone's own camera. The fragment is already
   * gone and nothing was kept from it, so the only thing left to do is say
   * where the scan actually has to happen.
   */
  arrivedByCamera?: boolean;
  /**
   * The authenticator holds a passkey the Relay already registered. The only
   * evidence that outranks everything else on this screen: it is proof a
   * sign-in from this device succeeds, where `hasPriorUse` is merely stored
   * material, so sign-in leads even on a browser that stored nothing.
   */
  passkeyAlreadyRegistered?: boolean;
  /** iOS in a browser tab; see {@link InstallFirstNotice}. */
  needsInstall: boolean;
  onScan: () => void;
  onSignin: () => void;
}): React.ReactElement {
  const signinLeads = hasPriorUse || passkeyAlreadyRegistered;
  const signinLabel = busy === 'signin' ? 'Signing in…' : 'Sign in with passkey';
  const scanButton = (tone: 'primary' | 'outline') => (
    <button
      type="button"
      className={pkButton({ tone, block: true })}
      disabled={busy !== null}
      onClick={onScan}
    >
      {busy === 'pair' ? '…' : SCAN_LABEL}
    </button>
  );
  const signinButton = (tone: 'primary' | 'outline') => (
    <button
      type="button"
      className={pkButton({ tone, block: true })}
      disabled={busy !== null}
      onClick={onSignin}
    >
      {signinLabel}
    </button>
  );

  return (
    <div className={PK.app}>
      <header className={PK.header}>
        <h1 className={PK.headerTitle}>Dormouse Pocket</h1>
      </header>
      <div className={clsx(PK.body, PK.bodyCenter)}>
        <div>
          <p className={PK.title}>{signinLeads ? 'Welcome back' : 'Set up this phone'}</p>
          <p className={clsx(PK.lead, 'mt-1')}>
            {signinLeads
              ? 'Sign in with your passkey to reach the Burrows this phone is paired with, or scan a code to pair a new one.'
              : `On the computer: ${SETUP_PATH}. Scan the code it shows.`}
          </p>
        </div>
        {/* Above the actions, never below: the passkey this screen mints
            belongs to whichever partition creates it, so guidance that arrives
            after setup arrives after the trap. **Above the camera notice too**,
            on the one arrival where both render — iOS Safari, reached from the
            phone's own camera — because that notice sends the reader to the
            scan button, and doing that before installing walks into the trap
            this one is here to prevent. */}
        {!signinLeads && needsInstall ? <InstallFirstNotice /> : null}
        {/* The one thing a native-camera arrival is for: saying where the scan
            has to happen. The code it carried is already gone and unspent. */}
        {arrivedByCamera ? (
          <div className={PK.notice}>
            <div className={PK.noticeTitle}>{CAMERA_BOOTSTRAP_MESSAGE}</div>
            <p className={PK.noticeBody}>
              The code your camera opened was not used, so nothing has been set up yet. Scanning
              from inside Pocket is what creates the keys this phone will keep.
            </p>
          </div>
        ) : null}
        {error ? <ErrorRow message={error} /> : null}

        {signinLeads ? (
          <>
            {signinButton('primary')}
            <div className={clsx(PK.setup, PK.divided)}>
              <p className={PK.lead}>Pairing a new computer? Scan the code it is showing.</p>
              {scanButton('outline')}
            </div>
          </>
        ) : (
          <>
            {scanButton('primary')}
            {/* Not a disclosure: a synced passkey makes sign-in a real path out
                of a browser that has never stored anything. */}
            <div className={clsx(PK.setup, PK.divided)}>
              <p className={PK.lead}>Set this phone up before? Passkeys sync — sign in instead.</p>
              {signinButton('outline')}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The one iOS install gesture, written once so the two notices cannot drift on
 * it — everything else in them differs on purpose (identity vs push-notification
 * framing).
 *
 * Both notices close with a line for someone who installed the app already and
 * opened the wrong window. It is not optional: storage partitions share no
 * signal, so a tab cannot detect the install and the copy has to allow for it.
 */
const INSTALL_RITUAL = (
  <>
    Tap Share, then <strong>Add to Home Screen</strong>
  </>
);

/**
 * iOS, in a browser tab, on the screen about to mint this Client's identity.
 * The installed app is a separate storage partition, so a passkey and per-Burrow
 * key created in the tab are not the ones it will hold — setting up here means
 * doing all of it, the laptop's pairing approval included, a second time.
 *
 * Guidance, not a gate: iOS offers no install prompt to fire, and someone who
 * does not want push notifications and never installs is still entitled to a
 * terminal.
 *
 * Push notifications are deliberately not mentioned: whether they work at all
 * depends on the Relay's push config, which {@link InstallNotice} and the Burrows
 * view's push rows gate on. Identity is true regardless, and carries the notice.
 */
function InstallFirstNotice(): React.ReactElement {
  return (
    <div className={PK.notice}>
      <div className={PK.noticeTitle}>Add Dormouse to your Home Screen first</div>
      <p className={PK.noticeBody}>
        {INSTALL_RITUAL}, and set up from there. iOS keeps the installed app&rsquo;s data separate
        from this tab, so a passkey made here has to be made and approved all over again.
      </p>
      <p className={PK.noticeBody}>
        Already added it? Set up from the Home Screen app rather than this tab.
      </p>
    </div>
  );
}

// --- BurrowsView -------------------------------------------------------------

/**
 * The same advice on the surface that offers push notifications, for a tab that
 * set up anyway ({@link InstallFirstNotice} is where it is first given, before
 * there is anything to regret). Web Push is granted only to a Home Screen web app,
 * and there is no API to prompt for that install — it can only be described,
 * which is why the push rows below point up here.
 */
function InstallNotice(): React.ReactElement {
  return (
    <div className={PK.notice}>
      <div className={PK.noticeTitle}>Add Dormouse to your Home Screen</div>
      <p className={PK.noticeBody}>
        Push notifications only reach you from the installed app — iOS does not deliver them to a
        Safari tab. {INSTALL_RITUAL}, and open Dormouse from there.
      </p>
      <p className={PK.noticeBody}>Already added it? Open it from your Home Screen instead of this tab.</p>
    </div>
  );
}

/** The `run` label the registration owns; the card selects its spinner on it. */
const PUSH_OP = 'push';

const FORGET_PHONE_OP = 'forget-phone';

/** Plain Sign out keeps every record; this is the one that does not. */
export const FORGET_PHONE_LABEL = 'Sign out and forget this phone';
export const FORGET_PHONE_TITLE = 'Forget this phone?';
export const FORGET_PHONE_CONFIRM = 'Forget this phone';
/**
 * What forgetting cannot reach. Nothing on the phone reaches a Burrow's ACL:
 * only that Burrow's own Revoke, or its Disconnect, stops it listing this one
 * (`docs/specs/remote-security-model.md` -> "Revocation").
 */
export const FORGET_PHONE_BODY =
  'Removes every Burrow from this phone, stops its push notifications, and signs out. '
  + 'This can’t be undone: each Burrow must be paired again. '
  + 'Each Burrow still lists this phone until you revoke it there, in Settings → Remote control.';

/** Remove sits beside Connect, and undoing it needs someone at the computer. */
export const REMOVE_BURROW_BODY =
  'This can’t be undone from this phone: the computer must show a new code to pair again. '
  + 'It still lists this phone until you revoke it there, in Settings → Remote control.';

const PUSH_ENABLE_LABEL = 'Enable push notifications';

/** The one pitch, on the one card. */
const PUSH_PITCH =
  'Get a push notification when a terminal needs attention. This phone can be reached while Pocket is closed.';

/**
 * Why push cannot be turned on. Every unavailable state is named, so "my phone
 * never buzzes" always has a visible cause. `needs-install` is absent because
 * {@link InstallNotice} says it at length — see {@link pushNoticeState}.
 */
const PUSH_BLOCKED: Record<Exclude<PushAvailability, 'ready' | 'needs-install'>, string> = {
  denied: 'Notifications are blocked for this site in your browser settings.',
  unsupported: 'This browser cannot receive push notifications.',
  'no-worker': 'Push needs the Relay to be reached over https.',
};

/**
 * The fourth blocked reason, and the only one with nothing behind it for the
 * person holding the phone: it is the Relay's config, so say so rather than
 * leave them hunting through iOS settings for a switch that would not help.
 * Not in {@link PUSH_BLOCKED}, which is keyed by browser availability.
 */
export const PUSH_RELAY_DISABLED =
  'This Relay has push notifications turned off. Nothing on this phone can turn them on.';

/** What the one push card says; `on` is the settled state and carries no action. */
export type PushNoticeState =
  | { kind: 'offer' }
  | { kind: 'checking' }
  | { kind: 'retry' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'on' };

/**
 * What the push card says, or `null` for nothing to say.
 *
 * **Push is asked for once per device, never once per Burrow.** The permission
 * prompt and the `PushSubscription` belong to the whole service-worker scope;
 * only the Relay row is per (Burrow, device), and that is bookkeeping the user
 * has no reason to perform once per Burrow. So the paired Burrows are read as a set:
 * one card offering Enable while any of them lacks a row, one quiet line once
 * they all have one.
 *
 * Pure, and exported, because which of these a given browser/server pair lands
 * on is the whole feature; the rendering half only reads it.
 */
export function pushNoticeState({
  pairedBurrowIds,
  isPushSubscribed,
  availability,
  configStatus,
}: {
  pairedBurrowIds: readonly string[];
  isPushSubscribed: (burrowId: string) => boolean;
  /** Null until the browser has been asked; see the effect in `App`. */
  availability: PushAvailability | null;
  configStatus: PushConfigStatus;
}): PushNoticeState | null {
  // Nothing to register against, and pairing is the step that comes first.
  if (pairedBurrowIds.length === 0) return null;
  // An unprobed browser is not a claim about anything, in either direction.
  if (availability === null) return null;
  // Outranks every browser state, a settled `on` included: a Relay that no
  // longer holds VAPID keys cannot deliver through the rows it still stores.
  if (configStatus === 'disabled') return { kind: 'blocked', reason: PUSH_RELAY_DISABLED };
  if (pairedBurrowIds.every(isPushSubscribed)) return { kind: 'on' };
  // `InstallNotice` is the push card for this state, and it is on screen
  // exactly when this branch is reached — a second card saying "see above"
  // would be the whole of its contribution.
  if (availability === 'needs-install') return null;
  if (availability !== 'ready') return { kind: 'blocked', reason: PUSH_BLOCKED[availability] };
  if (configStatus === 'loading') return { kind: 'checking' };
  if (configStatus === 'error') return { kind: 'retry' };
  return { kind: 'offer' };
}

/**
 * The one place Pocket asks for push. Full-width and titled, because turning
 * notifications on is a step of setting the phone up rather than a line on a
 * list.
 *
 * Enable calls the subscribe path directly. Nothing may be fetched in front of
 * it: iOS drops the transient activation across a network round trip, and the
 * permission prompt would then never appear (the VAPID key is prefetched for
 * exactly this reason — see the push effect in `App`). Retry is the exception
 * and stops after caching the key; the next tap is the fresh gesture iOS wants.
 *
 * `secondary`, not `primary`: Connect is the reason the user opened this screen,
 * and the card sits above it.
 */
function PushNotice({
  state,
  busy,
  onEnable,
  onRetryConfig,
}: {
  state: PushNoticeState;
  busy: string | null;
  onEnable: () => void;
  onRetryConfig: () => void;
}): React.ReactElement {
  if (state.kind === 'on') return <div className={PK.deviceLine}>Push notifications on.</div>;

  const action =
    state.kind === 'offer'
      ? { label: busy === PUSH_OP ? '…' : PUSH_ENABLE_LABEL, run: onEnable }
      : state.kind === 'retry'
        ? { label: busy === 'push-config' ? '…' : 'Retry', run: onRetryConfig }
        : null;
  const body =
    state.kind === 'blocked'
      ? state.reason
      : state.kind === 'checking'
        ? 'Checking whether this Relay can send push notifications…'
        : state.kind === 'retry'
          ? 'Could not check whether this Relay can send push notifications.'
          : PUSH_PITCH;
  return (
    <div className={PK.notice}>
      <div className={PK.noticeTitle}>
        {state.kind === 'blocked' ? 'Push notifications are off' : 'Turn on push notifications'}
      </div>
      <p className={PK.noticeBody}>{body}</p>
      {action ? (
        <button
          type="button"
          className={pkButton({ tone: 'secondary', block: true })}
          disabled={busy !== null}
          onClick={() => action.run()}
        >
          {action.label}
        </button>
      ) : null}
    </div>
  );
}

export function BurrowsView({
  burrows,
  deployment = 'self-host',
  arrivedByCamera = false,
  busy,
  error,
  isPushSubscribed,
  pushState,
  pushConfigStatus = 'ready',
  onRefresh,
  onScan,
  onConnect,
  onForget,
  onEnablePush,
  onRetryPushConfig,
  onSignOut,
  onForgetThisPhone,
}: {
  /** The pinned records; a Burrow with no record is not one of these. */
  burrows: BurrowView[];
  /** Who serves this Pocket, which names what a removed row was removed from. */
  deployment?: PocketDeployment;
  /** This run was opened from a `#pair?` link the native camera followed. */
  arrivedByCamera?: boolean;
  busy: string | null;
  error: string | null;
  /** True only where this device holds a Relay push row for that Burrow. */
  isPushSubscribed: (burrowId: string) => boolean;
  /** Null until the browser has been asked; see the effect in `App`. */
  pushState: PushAvailability | null;
  /** Whether the Relay's VAPID public key is already cached for a permission tap. */
  pushConfigStatus?: PushConfigStatus;
  onRefresh: () => void;
  onScan: () => void;
  onConnect: (burrow: BurrowView) => void;
  /** Remove this phone's record for one computer, tombstoning its delivery id. */
  onForget: (burrow: BurrowView) => void;
  /** Registers every paired Burrow at once — see {@link pushNoticeState}. */
  onEnablePush: () => void;
  onRetryPushConfig: () => void;
  onSignOut: () => void;
  /** Runs only from the confirmation this view asks first. */
  onForgetThisPhone: () => void;
}): React.ReactElement {
  const forgetPhone = useConfirmStep();
  /** Asks about one `burrowId`'s Remove. */
  const removeBurrow = useConfirmStep<string>();
  // A row's Remove stays mounted while its question shows, so `askRef` (which
  // focuses an opener as it remounts) cannot hand focus back; Cancel does.
  const removeOpeners = useRef(new Map<string, HTMLButtonElement>());
  const cancelRemove = () => {
    const opener = removeBurrow.asking === null ? undefined : removeOpeners.current.get(removeBurrow.asking);
    removeBurrow.cancel();
    opener?.focus();
  };
  // Outside a dialog no escape layer hears the key, so the question does.
  const escapeCancels = (cancel: () => void) => (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape' || busy !== null) return;
    event.preventDefault();
    cancel();
  };
  const forgetTitleId = useId();
  const removeTitleId = useId();
  const pushNotice = pushNoticeState({
    pairedBurrowIds: burrows.filter(isPushTarget).map((h) => h.burrowId),
    isPushSubscribed,
    availability: pushState,
    configStatus: pushConfigStatus,
  });
  return (
    <div className={PK.app}>
      <header className={PK.header}>
        <h1 className={PK.headerTitle}>{BURROWS_TITLE}</h1>
        <button
          type="button"
          className={pkButton({ tone: 'ghost', size: 'sm' })}
          disabled={busy !== null}
          onClick={onRefresh}
        >
          {busy === 'refresh' ? '…' : 'Refresh'}
        </button>
      </header>
      <div className={PK.body}>
        {error ? <ErrorRow message={error} /> : null}
        {/* Install advice is moot when the Relay cannot push at all — the
            rows below already say push is disabled, and the ritual the notice
            describes would end at that same message. */}
        {pushConfigStatus !== 'disabled' && pushState === 'needs-install' ? (
          <InstallNotice />
        ) : null}
        {pushNotice ? (
          <PushNotice
            state={pushNotice}
            busy={busy}
            onEnable={onEnablePush}
            onRetryConfig={onRetryPushConfig}
          />
        ) : null}
        {burrows.length === 0 ? (
          <div className={PK.empty}>{BURROWS_EMPTY}</div>
        ) : (
          burrows.map((burrow) => {
            // Push is device-wide to turn on but per-Burrow to hold, so the row
            // carries the marker: it is the only thing that says *which* Burrow
            // the card above is still offering to register.
            const status = burrow.removed
              ? BURROW_REMOVED_COPY[deployment]
              : [
                  !burrow.online ? 'Offline' : burrow.needsPairing ? 'Pairing needed' : 'Paired',
                  ...(!burrow.needsPairing && isPushSubscribed(burrow.burrowId) ? ['Push on'] : []),
                ].join(' · ');
            // The one-action invariant, stated once: which verb this row offers
            // and what its button says, on a single split. A removed Burrow
            // offers Forget alone; otherwise the local record picks — the Burrow
            // is never asked, because an authenticated `pairing-required` is the
            // only thing that can move a row to Pair again.
            const action = burrow.removed
              ? { label: busy === 'forget' ? '…' : 'Forget', run: () => onForget(burrow) }
              : burrow.needsPairing
                ? { label: busy === 'pair' ? '…' : 'Pair again', run: () => onScan() }
                : { label: busy === 'connect' ? '…' : 'Connect', run: () => onConnect(burrow) };
            const name = burrow.label || burrow.burrowId;
            return (
              <Fragment key={burrow.burrowId}>
                <div className={clsx(PK.row, !burrow.online && PK.rowOffline)}>
                  <div className={PK.rowMain}>
                    <div className={PK.rowTitle}>{burrow.label || burrow.burrowId}</div>
                    <div className={PK.rowSecondary}>{status}</div>
                  </div>
                  <div className={PK.rowActions}>
                    <button
                      type="button"
                      className={pkButton({ tone: 'primary', size: 'sm' })}
                      // Enabled on an offline row too: `online` is only as fresh
                      // as the last list read, and nothing re-reads it on its own.
                      // The Relay answers a Connect to an offline Burrow at once,
                      // and that answer re-reads the list.
                      disabled={busy !== null}
                      onClick={action.run}
                    >
                      {action.label}
                    </button>
                    {/* Removal is local and always available: it is how a phone
                        forgets a computer it will not see again, and it is what
                        queues the delivery row's deletion. A removed row's
                        Forget is this, so it is not offered twice. It asks
                        first, below the row rather than in Remove's place, so
                        a second tap on the same spot cannot confirm it. */}
                    {burrow.removed ? null : (
                      <button
                        type="button"
                        className={pkButton({ tone: 'outline', size: 'sm' })}
                        disabled={busy !== null}
                        aria-label={`Remove ${name}`}
                        ref={(element) => {
                          if (element) removeOpeners.current.set(burrow.burrowId, element);
                          else removeOpeners.current.delete(burrow.burrowId);
                        }}
                        onClick={() => removeBurrow.ask(burrow.burrowId)}
                      >
                        {busy === 'forget' ? '…' : 'Remove'}
                      </button>
                    )}
                  </div>
                </div>
                {removeBurrow.asking === burrow.burrowId && !burrow.removed ? (
                  <div
                    className={PK.notice}
                    role="group"
                    aria-labelledby={removeTitleId}
                    onKeyDown={escapeCancels(cancelRemove)}
                  >
                    <div id={removeTitleId} className={PK.noticeTitle}>
                      Remove {name} from this phone?
                    </div>
                    <p className={PK.noticeBody}>{REMOVE_BURROW_BODY}</p>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        className={pkButton({ tone: 'outline', size: 'sm' })}
                        disabled={busy !== null}
                        ref={removeBurrow.safeRef}
                        onClick={cancelRemove}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className={pkButton({ size: 'sm' })}
                        disabled={busy !== null}
                        onClick={() => {
                          removeBurrow.done();
                          onForget(burrow);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ) : null}
              </Fragment>
            );
          })
        )}
        {arrivedByCamera ? (
          <div className={PK.notice}>
            <div className={PK.noticeTitle}>{CAMERA_BOOTSTRAP_MESSAGE}</div>
            <p className={PK.noticeBody}>The code your camera opened was not used.</p>
          </div>
        ) : null}
        <button
          type="button"
          className={pkButton({ tone: 'outline', block: true })}
          disabled={busy !== null}
          onClick={onScan}
        >
          {SCAN_LABEL}
        </button>
        {/* Asked inline rather than in a dialog: the screen is a single column
            already, and the question replaces the two exits it asks about. */}
        {forgetPhone.asking ? (
          <div
            className={PK.notice}
            role="group"
            aria-labelledby={forgetTitleId}
            onKeyDown={escapeCancels(forgetPhone.cancel)}
          >
            <div id={forgetTitleId} className={PK.noticeTitle}>
              {FORGET_PHONE_TITLE}
            </div>
            <p className={PK.noticeBody}>{FORGET_PHONE_BODY}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={pkButton({ tone: 'outline', size: 'sm' })}
                disabled={busy !== null}
                ref={forgetPhone.safeRef}
                onClick={forgetPhone.cancel}
              >
                Cancel
              </button>
              <button
                type="button"
                className={pkButton({ size: 'sm' })}
                disabled={busy !== null}
                onClick={onForgetThisPhone}
              >
                {busy === FORGET_PHONE_OP ? '…' : FORGET_PHONE_CONFIRM}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center">
            <button
              type="button"
              className={pkButton({ tone: 'ghost', size: 'sm' })}
              disabled={busy !== null}
              onClick={onSignOut}
            >
              Sign out
            </button>
            <button
              type="button"
              className={pkButton({ tone: 'ghost', size: 'sm' })}
              disabled={busy !== null}
              ref={forgetPhone.askRef}
              onClick={() => forgetPhone.ask(true)}
            >
              {FORGET_PHONE_LABEL}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
