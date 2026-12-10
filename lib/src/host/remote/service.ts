/**
 * Environment-free Burrow service shared by both Node burrows; see
 * `docs/specs/relay.md` → "Burrow side", `docs/specs/one-time.md` → "Service
 * and hosts" for the one-time connection it also holds, and
 * `docs/specs/remote-network.md` → "Policy" for the network policy it holds
 * and enforces. Surface ownership is injected through
 * {@link BurrowSurfaceProvider}.
 */

import { hostname } from 'node:os';
import WebSocket from 'ws';
import { enrollVerificationUrl, SELF_HOST_DEVICE_CODE_REFUSAL } from './hosted-enrollment-url';
import {
  API_ROUTES,
  BurrowAcl,
  MAX_PENDING_PAIRINGS,
  MAX_RELAY_TO_BURROW_FRAME_LENGTH,
  knownPairingDeviceLabel,
  deriveNoiseStaticPublicKey,
  formatPairingInvitationUrl,
  isSetupTokenResponse,
  randomBase64Url,
  type BurrowAclRecord,
  type EnrollmentOffer,
} from 'remote-lib-common';
import {
  firstPerClientStatic,
  revocationNames,
  revokeTarget,
  type RevocationRequester,
  type RevocationTarget,
} from '../../remote/burrow/acl';
import { messageOf } from '../../lib/errors';
import {
  appendAccessLog,
  deviceIdFor,
  parseAccessLogEntry,
  type AccessLogEntry,
} from '../../remote/burrow/access-log';
import { HostedApproval, type HostedApprovalFlow } from './hosted-approval';
import {
  beginHostedEnrollment,
  originMismatchMessage,
  performEnrollment,
  pollHostedEnrollment,
  type BurrowEnrollCredential,
  type BurrowEnrollment,
  type EnrollmentStatic,
} from '../../remote/burrow/enrollment';
import type { BurrowFrameHost } from '../../remote/burrow/burrow-frame-host';
import type { BurrowSurfaceProvider } from '../../remote/burrow/burrow-surface-provider';
import { burrowFetch, describingFetchFailures, probeBurrowStanding } from '../../remote/burrow/burrow-fetch';
import { createPasskeySync, type PasskeySync } from '../../remote/burrow/passkey-sync';
import type { PendingPairing } from '../../remote/burrow/pairing-approval';
import {
  loadPushDevices,
  sendPush,
  sendUrlPush,
  PUSH_TEST_TAG,
  PUSH_TEST_TITLE,
  type AlertPushDeps,
} from '../../remote/burrow/push-delivery';
import type { RemoteApiSessionContext } from '../../remote/burrow/established-session';
import type { PathRefusal } from '../../remote/direct/path-refusal';
import { RemoteApiSession } from '../../remote/burrow/remote-api';
import {
  BurrowRuntime,
  type InvitationState,
  type PairingOutcome,
  type WebSocketLike,
} from '../../remote/burrow/burrow-runtime';
import {
  OneTimeRuntime,
  type OneTimeApprovalRequest,
  type OneTimeState,
} from '../../remote/burrow/one-time-runtime';
import {
  MAX_ALLOWED_NETWORKS,
  activeAllowedNetworks,
  levelsFor,
  networkPolicyResult,
  nothingPolicy,
  opensOneTimeLinks,
  parseNetworkPolicy,
  runsBurrow,
  type NetworkInterfaceInfo,
  type NetworkLevel,
  type NetworkPolicy,
  type NetworkPolicyResult,
} from '../../remote/network-policy';
import {
  ACCOUNT_PAGE_PATH,
  HOSTED_ACCOUNT_ORIGIN,
  hostedAccountOrigin,
  hostedOrigin,
  oneTimeLinkOrigin,
  isDevHostedBuild,
  isRelayOrigin,
  type RelayBuild,
} from '../relay-origin';
import { readEnrollmentOffer } from './enroll-offer';
import type { BurrowStateStore } from './burrow-state-store';
import { directPeeringFor, narrowsPaths } from './direct-peering';
import type { BurrowDirectPeerFactory } from './native-direct-peer';
import type { DirectPeering } from '../../remote/direct/direct-peer';
import { allowedAddresses, canonicalCidr, listNetworkInterfaces, readNetworkInterfaces } from './network-interfaces';
import { phoneUrls } from './phone-url';
import { createSerialQueue } from './serial-queue';
import {
  BURROW_EVENT_EVENT,
  BURROW_RESULT_EVENT,
  approvalKind,
  idleOneTimeState,
  isBurrowCommand,
  relayRefuses,
  type ApproveParams,
  type BurrowUiEvent,
  type DenyParams,
  type EnrollOfferParams,
  type EnrollParams,
  type EnrollResult,
  type HostedEnrollParams,
  type HostedEnrollmentState,
  type BurrowStatusEvent,
  type InvitationEvent,
  type OneTimeEvent,
  type PairingQueueEvent,
  type PairingQueueItem,
  type PhoneUrl,
  type PhoneUrlsParams,
  type PushDevicesResult,
  type PushSendSummary,
  type PushUrlParams,
  type BurrowConsoleStatus,
  type SetNetworkPolicyParams,
  type SetupQrResult,
  type TakeBackParams,
  type TakeBackResult,
  type AccessLogResult,
  type PairedDevice,
  type PairedDevicesResult,
  type RevokeDeviceParams,
  type RevokeDeviceResult,
  type UnsavedRevocation,
} from './service-protocol';

export interface BurrowServiceOptions {
  store: BurrowStateStore;
  provider: BurrowSurfaceProvider;
  /**
   * Where a session's frames reach their pages (`docs/specs/remote-api.md` →
   * "Frames"); absent, no session serves the frame tunnel.
   */
  frames?: BurrowFrameHost;
  /**
   * Which app this Burrow is. A closed set rather than a display string, so
   * nothing can pass a name that names neither.
   */
  kind: BurrowKind;
  /** Emit one of the `burrow:*` events to the webview. */
  sendToUi: (event: string, data: unknown) => void;
  /**
   * This build's `bakedRelay()` (`docs/specs/relay.md` → "Relay origin"): the
   * only Relay this Burrow enrolls with or connects to, and in a Hosted build
   * the one-time rendezvous too. **Never webview input**: no command carries
   * an origin.
   */
  relay: RelayBuild;
  /**
   * Opens the relay socket and the one-time rendezvous alike; defaults to
   * {@link createRelaySocket}, which both hosts use. **Must send no `Origin`
   * header** — the rendezvous refuses one, so that no browser page can mint a
   * room. Reached only through the service's transport guard, as is
   * {@link BurrowServiceOptions.fetch}.
   */
  createWebSocket?: (url: string, bearer?: string) => WebSocketLike;
  /**
   * How this host builds a peer connection for the direct path
   * (`docs/specs/remote-api.md` → Transport → "Direct path"). Threaded rather
   * than defaulted: the runtimes that have one differ per host, and a Burrow
   * without it declines every offer and stays relayed. Each runtime takes it
   * through {@link directPeeringFor}.
   */
  createDirectPeer?: BurrowDirectPeerFactory;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  /**
   * The installer's enrollment offer on this machine, if any. Defaults to the
   * real well-known path (`enroll-offer.ts`); injected by the tests, which must
   * not depend on whether the machine running them has a Relay installed.
   *
   * **Must never reject** — a failed read is `null`, like a file that is not
   * there. That contract is what lets the status path await it bare, so the
   * spent-offer error in `#enrollOffer` stays the one thing a caller can see go
   * wrong here.
   */
  readOffer?: () => Promise<EnrollmentOffer | null>;
  /** This machine's interfaces, for `networkPolicy`; injected by the tests. */
  listInterfaces?: () => NetworkInterfaceInfo[];

}

/**
 * The relay socket and the one-time rendezvous, in both hosts: `ws`, never
 * Node's global `WebSocket`, because only `ws` takes a `maxPayload`. Without
 * one a hostile Relay could make this process — the one holding every PTY —
 * buffer a frame of any size before `BurrowRuntime` measures it; capped at the
 * largest legal frame, an oversized one closes the socket unbuffered. `ws`
 * sends no `Origin` header. Its optional native accelerators (`bufferutil`,
 * `utf-8-validate`) are left unbundled; it falls back to its JS paths.
 */
function createRelaySocket(url: string, bearer?: string): WebSocketLike {
  return new WebSocket(url, {
    maxPayload: MAX_RELAY_TO_BURROW_FRAME_LENGTH,
    ...(bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : {}),
  }) as unknown as WebSocketLike;
}

/**
 * The hostname, or `''` where the platform will not name itself. `os.hostname`
 * throws on a machine whose name cannot be resolved, and a status read is the
 * last place that may fail — it is what the webview's enrolled gate seeds from.
 */
function safeHostname(): string {
  try {
    return hostname();
  } catch {
    return '';
  }
}

/** What every command the `nothing` level refuses answers, before any request. */
const NETWORK_OFF_REFUSAL =
  'Networking is off in Settings → Network, so this computer opens no connections on its own.';

/** What `oneTimeOpen` answers under `local` with no network allowed. */
const NO_NETWORK_ALLOWED_REFUSAL =
  'Phones may connect only from allowed networks, and none is allowed. Allow one in Settings → Network.';

/**
 * The policy this build reads (`docs/specs/remote-network.md` → "Policy"): the
 * stored one, or — where none was ever saved, `stored: false` — the default:
 * `relay` for an enrollment this build may reach and a build that offers it,
 * else `nothing`. **A stored level this build does not offer reads as
 * `nothing`** and stays on disk, as an enrollment for another origin does.
 * Writes nothing: the service saves the default, VS Code's idle answers never do.
 */
export async function peekNetworkPolicyFor(
  store: Pick<BurrowStateStore, 'loadEnrollment' | 'loadNetworkPolicy'>,
  relay: RelayBuild,
): Promise<{ policy: NetworkPolicy; stored: boolean }> {
  const levels = levelsFor(relay.mode);
  const stored = await store.loadNetworkPolicy();
  if (stored) {
    return { policy: levels.includes(stored.level) ? stored : { ...stored, level: 'nothing' }, stored: true };
  }
  const enrolled = (await loadEnrollmentFor(store, relay.origin)) !== null;
  const level = enrolled && levels.includes('relay') ? 'relay' : 'nothing';
  return { policy: { ...nothingPolicy(), level }, stored: false };
}

/**
 * The policy a `setNetworkPolicy` names, taken only exactly: a level this build
 * offers, and every allowed network a CIDR, saved in its canonical form and
 * listed once in that form. Throws what the webview shows.
 */
function requestedNetworkPolicy(value: unknown, relay: RelayBuild): NetworkPolicy {
  const policy = parseNetworkPolicy(value);
  if (!policy) {
    throw new Error(
      `A network policy is { level, allowed (at most ${MAX_ALLOWED_NETWORKS} CIDRs), autoUpdate, and offFrom under nothing alone }, and nothing else.`,
    );
  }
  if (!levelsFor(relay.mode).includes(policy.level)) {
    throw new Error(`This build does not offer the ${policy.level} level.`);
  }
  const allowed: string[] = [];
  for (const cidr of policy.allowed) {
    const canonical = canonicalCidr(cidr);
    if (canonical === null) {
      throw new Error(`${cidr} is not an address range, such as 192.168.1.0/24.`);
    }
    if (allowed.includes(canonical)) {
      throw new Error(`${canonical} is already allowed.`);
    }
    allowed.push(canonical);
  }
  return { ...policy, allowed };
}

/** What `enroll` and `enrollOffer` answer in a Hosted build, naming where its codes are approved. */
function hostedEnrollmentRefusal(accountOrigin: string): string {
  return (
    `This Dormouse enrolls with Dormouse Hosted by approving a code at ${new URL(accountOrigin).host}, not with ` +
    'a setup password. A Relay you run takes a Dormouse built with its origin (DORMOUSE_RELAY_ORIGIN).'
  );
}

/**
 * The account origin `status` names: `HOSTED_ACCOUNT_ORIGIN` in a release
 * Hosted build; in a dev one, `resolved` — the origin the last begin took from
 * the Relay — or `null` before any; `null` in a self-host build.
 */
export function accountOriginFor(relay: RelayBuild, resolved: string | null = null): string | null {
  return isDevHostedBuild(relay) ? resolved : hostedAccountOrigin(relay);
}

/**
 * The installer's offer this build could spend: read only in a self-host
 * build, and `null` unless it names the baked origin. One reader for the
 * service and the VS Code glue, which both answer `status`.
 */
export async function readUsableOffer(
  relay: RelayBuild,
  read: () => Promise<EnrollmentOffer | null>,
): Promise<EnrollmentOffer | null> {
  if (relay.mode !== 'self-host') return null;
  const offer = await read();
  return offer && isRelayOrigin(offer.origin, relay.origin) ? offer : null;
}

/**
 * The stored enrollment, or `null` — including for one whose Relay URL or
 * phone-facing `origin` names another origin, which **reads as none** and stays
 * on disk (`docs/specs/relay.md` → "Relay origin"). Both are checked because an
 * enrollment from before the one baked origin could carry an `origin` apart from
 * its Relay URL. One reader for the service's start and VS Code's contention.
 */
export async function loadEnrollmentFor(
  store: Pick<BurrowStateStore, 'loadEnrollment'>,
  origin: string,
): Promise<BurrowEnrollment | null> {
  const enrollment = await store.loadEnrollment();
  if (
    !enrollment ||
    (isRelayOrigin(enrollment.relayUrl, origin) && isRelayOrigin(enrollment.origin, origin))
  ) {
    return enrollment;
  }
  console.warn(
    `[burrow] enrolled Relay ${enrollment.relayUrl} (origin ${enrollment.origin}) is not this ` +
      `build's relay origin (${origin}); reading it as un-enrolled`,
  );
  return null;
}

/**
 * What a Burrow with no enrollment reports, given what {@link readUsableOffer}
 * found. One builder, because two processes answer this: the service's own
 * `status`, and the VS Code glue for a window that has no service at all
 * (`vscode-ext/src/burrow.ts` → `idleStatus`). The offer crosses as a boolean
 * — its one-time token is a bearer credential and never enters a webview
 * (`service-protocol.ts` → `BurrowConsoleStatus.offer`) — so the two must not
 * drift.
 */
export function unenrolledStatus(
  offer: EnrollmentOffer | null,
  kind: BurrowKind,
  relay: RelayBuild,
  serving = false,
  hostedEnrollment: HostedEnrollmentState | null = null,
  accountOrigin: string | null = accountOriginFor(relay),
): BurrowConsoleStatus {
  return {
    enrolled: false,
    serving,
    relayOrigin: relay.origin,
    relayMode: relay.mode,
    burrowId: null,
    connection: 'stopped',
    pairedClients: 0,
    suggestedLabel: suggestedBurrowLabel(kind),
    offer: offer !== null,
    hostedEnrollment,
    accountOrigin,
  };
}

/** The one-time states that hold a socket or a session, which make a Burrow `serving`. */
const ONE_TIME_SERVING: ReadonlySet<OneTimeState['status']> = new Set<OneTimeState['status']>([
  'opening',
  'waiting',
  'confirming',
  'connecting',
  'connected',
]);

/**
 * Whether a one-time connection in `state` can reach this machine's terminals,
 * or is about to: what `serving` adds to `enrolled`
 * (`service-protocol.ts` → `BurrowStatusEvent.serving`).
 */
export function oneTimeServing(state: OneTimeState): boolean {
  return ONE_TIME_SERVING.has(state.status);
}


/** Bytes of the random ticket a one-time request is answered by, as `pairingId`. */
const ONE_TIME_TICKET_BYTES = 16;

/** Bytes of the random id a remote session holds a pane's size under. */
const HOLDER_ID_BYTES = 16;

/** Bytes of the random id that names one service instance to the webviews. */
const SERVICE_ID_BYTES = 16;

/** How long a revocation goes unsaved before the next try. */
export const REVOCATION_SAVE_RETRY_MS = 30_000;

/**
 * How long a person waits on a revocation's write that has not failed: under
 * the webview's own command budget (`BURROW_COMMAND_TIMEOUT_MS`), which would
 * otherwise answer "timed out" for a phone already refused.
 */
export const REVOCATION_ANSWER_MS = 10_000;

/** One entry of `BurrowService.#unsavedRevocations`. */
interface HeldRevocation {
  readonly target: RevocationTarget;
  /** When it applied: a record approved after this is a new pairing, which it never touches. */
  readonly at: number;
  /** The browsers it cut off, as the paired-phone list names them. */
  readonly devices: readonly UnsavedRevocation[];
  /** The person who revoked was told it did not save: Settings shows it. */
  overdue: boolean;
}

function heldRevocationNames(held: HeldRevocation, record: BurrowAclRecord): boolean {
  return record.approvedAt <= held.at && revocationNames(held.target, record);
}

/** Which app a Burrow is. Standalone and VS Code enroll separately. */
export type BurrowKind = 'standalone' | 'vscode';

/** The one place a {@link BurrowKind} becomes words a person reads. */
const KIND_NAMES: Record<BurrowKind, string> = {
  standalone: 'Dormouse',
  vscode: 'VS Code',
};

/**
 * The label the enrollment form starts with: the bare hostname for standalone,
 * and the hostname plus "(VS Code)" for VS Code, because the two on one laptop
 * are two Burrows and Pocket lists them as two rows.
 *
 * It is only a *suggestion*: the field is editable, so this makes the two rows
 * distinguishable by default rather than guaranteeing they stay that way.
 */
export function suggestedBurrowLabel(kind: BurrowKind): string {
  const machine = safeHostname();
  if (!machine) return KIND_NAMES[kind];
  return kind === 'standalone' ? machine : `${machine} (${KIND_NAMES[kind]})`;
}

/**
 * The service's mirror of the pending pairings, keyed by clientId. Bounded,
 * like the runtime's own map: this one is mirrored to the webview in full on
 * every change, so an unbounded queue costs quadratic bridge traffic on top of
 * the memory. `BurrowRuntime` evicts on its side too; both are capped because
 * either can be fed independently, and a cap that only one of them honors is
 * not a cap.
 */
export function enqueuePending(pairings: Map<string, PendingPairing>, pending: PendingPairing): void {
  // Coalesce by clientId before counting: a re-sent pair replaces its own
  // entry, at the back, and evicts no one else's.
  pairings.delete(pending.clientId);
  while (pairings.size >= MAX_PENDING_PAIRINGS) {
    const oldest = pairings.keys().next();
    if (oldest.done) break;
    pairings.delete(oldest.value);
  }
  pairings.set(pending.clientId, pending);
}

/** What a remote-control approval holds in this process until a poll redeems it. */
interface HostedEnrollmentHeld {
  readonly noiseStatic: EnrollmentStatic;
  readonly label: string;
}

export class BurrowService {
  readonly #store: BurrowStateStore;
  readonly #provider: BurrowSurfaceProvider;
  readonly #frames: BurrowFrameHost | undefined;
  readonly #sendToUi: (event: string, data: unknown) => void;
  readonly #relay: RelayBuild;
  /** `hostedOrigin(#relay)`: where one-time links are made, or `null` for none. */
  readonly #hostedOrigin: string | null;
  readonly #kind: BurrowKind;
  /** The injected socket factory behind the transport guard (constructor). */
  readonly #createWebSocket: (url: string, bearer?: string) => WebSocketLike;
  /** The injected peer factory behind the transport guard, bound per runtime by {@link directPeeringFor}. */
  readonly #createDirectPeer?: BurrowDirectPeerFactory;
  /** The injected fetch, or the global one, behind the transport guard. */
  readonly #fetch: typeof globalThis.fetch;
  readonly #now: () => number;
  readonly #readOffer: () => Promise<EnrollmentOffer | null>;
  readonly #listInterfaces: () => NetworkInterfaceInfo[];

  #burrow: BurrowRuntime | null = null;
  /** {@link #burrow}'s asking after removed passkeys, gone with it. */
  #passkeySync: PasskeySync | null = null;
  /**
   * The enrollment this service reports: the running Burrow's, or — under a
   * level that runs none — the one it holds without running (`#startBurrow`).
   */
  #enrollment: BurrowEnrollment | null = null;
  /**
   * Set while the last `#start` has not finished: a store that refused a read
   * leaves this machine's enrollment unknown, not absent, so `status` and every
   * enroll path retry the start first (`#retryFailedStart`) rather than answer
   * "not enrolled" and let a new enrollment overwrite the unread one.
   */
  #startFailed = false;
  /**
   * The network policy as last read or set; this service is its only writer.
   * **`null` until read, and read as `nothing` until then** (`#level`).
   */
  #policy: NetworkPolicy | null = null;
  /** The first read in flight, which every reader joins. */
  #policyRead: Promise<NetworkPolicy> | null = null;
  /**
   * The last session either runtime ended for its path, until dismissed or
   * replaced (`docs/specs/remote-network.md` -> "Local networks"). Memory
   * only: a restart forgets it.
   */
  #pathRefusal: PathRefusal | null = null;
  /**
   * Lifecycle changes and pairing approvals run one at a time on this chain.
   *
   * Each of those reads `#burrow`, awaits a store round trip, and then acts on
   * what it read — so overlapping them (an activation `start` and a reconnect
   * during an enroll) lets two of them both see no Burrow and both build one.
   * The second `BurrowRuntime` would hold a relay socket nothing has a
   * reference to and could not be stopped, and the two would displace each
   * other on the Relay forever.
   * Approval holds the same lease through persistence, so a replacement cannot
   * load an ACL snapshot before the previous runtime's approved write finishes.
   */
  readonly #serialize = createSerialQueue();
  /** Disposal is terminal: no in-flight store read may resurrect the Burrow. */
  #disposed = false;
  /**
   * Pairings awaiting local approval, service-side. The webview mirrors a
   * serializable projection of this and answers with its immutable pairing id;
   * the approve/deny closures the `BurrowRuntime` handed us never leave this
   * process.
   */
  readonly #pairings = new Map<string, PendingPairing>();

  /** The Hosted enrollment: its code, polls, and redemption ({@link #hostedEnrollmentFlow}). */
  readonly #hostedEnrollment: HostedApproval<string, HostedEnrollmentHeld, BurrowEnrollment>;
  /** The account origin the last begin resolved: what a dev Hosted build's `status` names. */
  #accountOrigin: string | null = null;

  /**
   * The one-time connection, as `oneTimeStatus` answers it and the `one-time`
   * event carries it. Independent of the enrollment: it needs none, and
   * enrolling, clearing, and reconnecting leave it alone.
   */
  #oneTimeState: OneTimeState;
  /** The runtime behind that state while it is live; `null` once it ended. */
  #oneTime: OneTimeRuntime | null = null;
  /** The open in flight, which a second `oneTimeOpen` joins rather than replaces. */
  #oneTimeOpening: Promise<OneTimeState> | null = null;
  /** End also cancels opens that have not finished reading the policy. */
  #oneTimeEndSequence = 0;
  /**
   * The one-time request awaiting the modal, in a slot of its own — never in
   * `#pairings`, so it is neither capped nor coalesced with a pairing, and its
   * answer never waits behind an enrollment. Tagged with the runtime that
   * asked, so only that runtime's dismissal clears it.
   */
  #oneTimeApproval: { runtime: OneTimeRuntime; pending: PendingPairing } | null = null;
  /**
   * Every live remote-api session of either runtime, by the holder id its
   * attachments hold panes under, to the `end` that runtime handed it — what
   * Take back runs. Entered at creation, left at disposal.
   */
  readonly #holders = new Map<string, () => void>();
  /**
   * This instance, as every `status` event names it and every hold its
   * sessions take carries it: a webview drops a hold another instance took, which no
   * release will ever reach (`docs/specs/remote-api.md` → "Size authority").
   */
  readonly #serviceId = randomBase64Url(SERVICE_ID_BYTES);
  /**
   * The access log as last read or appended, oldest first; `null` until
   * read. This service is its only writer, and every read and append runs
   * on {@link #accessLogQueue}, never on {@link #serialize}: recording an
   * access must not wait behind a lifecycle change, nor hold one up.
   */
  #accessLog: AccessLogEntry[] | null = null;
  readonly #accessLogQueue = createSerialQueue();
  /**
   * The one-time connection the access log last heard of: which runtime, the
   * label it confirmed, and since when it was connected.
   */
  #oneTimeSeen: { runtime: OneTimeRuntime; label?: string; since?: number } | null = null;
  /**
   * Revocations applied that no ACL save has carried yet, by `burrowId`, entered
   * the moment they apply. Every ACL this service reads from the store has them
   * applied ({@link #loadAcl}) — a network-policy change restarts the runtime
   * from the store, and must not re-admit a phone the person just cut off —
   * until a save carries them ({@link #saveAcl}). {@link #saveHeldRevocations}
   * retries on {@link REVOCATION_SAVE_RETRY_MS}, on every revoke attempt, and at
   * dispose. Memory only: this service stopping before a save lands undoes them
   * — quitting Dormouse, or in VS Code closing the broker window, whose successor
   * loads the stored ACL.
   */
  readonly #unsavedRevocations = new Map<string, HeldRevocation[]>();
  #revocationRetry: ReturnType<typeof setTimeout> | null = null;
  /** Tries at {@link #unsavedRevocations}, one at a time, and off {@link #serialize} while a Burrow runs. */
  readonly #revocationSaves = createSerialQueue();

  constructor(options: BurrowServiceOptions) {
    this.#store = options.store;
    this.#provider = options.provider;
    this.#frames = options.frames;
    this.#sendToUi = options.sendToUi;
    this.#relay = options.relay;
    this.#hostedOrigin = hostedOrigin(options.relay);
    this.#oneTimeState = idleOneTimeState(this.#hostedOrigin, this.#level());
    this.#kind = options.kind;
    // The transport guard (`docs/specs/remote-network.md` → "Policy"): every
    // socket, request, and direct peer this service opens goes through these
    // three, which refuse at the call while the level is `nothing` — unread and
    // disposed included (`#level`) — so a path that forgets its own check still
    // opens nothing. Each feature keeps its own check, for the error a person
    // reads.
    const createWebSocket = options.createWebSocket ?? createRelaySocket;
    this.#createWebSocket = (url, bearer) => {
      this.#refuseNothing();
      return createWebSocket(url, bearer);
    };
    // The global is looked up at the call, so a test can stub it; a request that
    // gets no answer says which host and why, never undici's bare `fetch failed`.
    const injectedFetch = describingFetchFailures((input, init) =>
      (options.fetch ?? globalThis.fetch)(input, init),
    );
    this.#fetch = async (input, init) => {
      this.#refuseNothing();
      return injectedFetch(input, init);
    };
    // A factory's `null` is a direct path declined, the session kept relayed.
    const createDirectPeer = options.createDirectPeer;
    this.#createDirectPeer =
      createDirectPeer &&
      ((pathPolicy, stun) => (this.#level() === 'nothing' ? null : createDirectPeer(pathPolicy, stun)));
    this.#now = options.now ?? (() => Date.now());
    this.#hostedEnrollment = new HostedApproval(this.#hostedEnrollmentFlow(), {
      onChange: () => this.#emitStatus(),
      now: this.#now,
      log: (message) => console.warn(`[burrow] ${message}`),
    });
    this.#readOffer = options.readOffer ?? (() => readEnrollmentOffer());
    this.#listInterfaces = options.listInterfaces ?? listNetworkInterfaces;
  }

  /**
   * Start from a persisted enrollment, if there is one this build may reach
   * and the network policy lets it run — and announce this instance either
   * way, since a webview that outlived the one before it holds panes under
   * sessions that are gone, and shows that one's one-time connection: a VS Code
   * window that takes the broker over from one with a phone connected, or a
   * restarted sidecar.
   */
  start(): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    // Once the policy is read, whose level decides the resting state, and not
    // behind the enrollment read below: the panel stops offering End on a
    // connection that is gone. A read that moved the state has said so already.
    const announced = this.#oneTimeState;
    void this.#settledLevel().then(() => {
      if (this.#oneTimeState === announced) this.#emitOneTime();
    });
    return this.#serialize(async () => {
      try {
        await this.#start();
      } finally {
        // A started Burrow has already said so, this instance included.
        if (!this.#burrow) this.#emitStatus();
      }
    });
  }

  async #start(): Promise<void> {
    this.#startFailed = true;
    // The policy before anything: a read that fails leaves the Burrow down.
    await this.#networkPolicy();
    const enrollment = await loadEnrollmentFor(this.#store, this.#relay.origin);
    if (enrollment) await this.#startBurrow(enrollment);
    this.#startFailed = false;
  }

  /** Run a start that failed again, throwing if it fails again. **Runs on `#serialize`.** */
  async #retryFailedStart(): Promise<void> {
    if (this.#startFailed && !this.#disposed) await this.#start();
  }

  /** Stop the Burrow, end any one-time connection, and forget the connection-scoped state. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#hostedEnrollment.dispose();
    this.#stopBurrow();
    const oneTime = this.#oneTime;
    this.#oneTime = null;
    oneTime?.end('user-ended');
    if (this.#revocationRetry !== null) clearTimeout(this.#revocationRetry);
    void this.saveRevocations();
  }

  /**
   * The last chance before this process exits, which a host awaits within its
   * shutdown budget: one more try at every unsaved revocation, or nothing. Never
   * rejects.
   */
  async saveRevocations(): Promise<void> {
    try {
      await this.#saveHeldRevocations();
    } catch (error) {
      console.warn('[burrow] could not save a revocation', error);
    }
  }

  async handleCommand(raw: unknown): Promise<void> {
    if (this.#disposed || !isBurrowCommand(raw)) return;
    const command = raw;
    try {
      const result = await this.#run(command.cmd, command.params);
      if (this.#disposed) return;
      this.#sendToUi(BURROW_RESULT_EVENT, { burrowRequestId: command.burrowRequestId, result });
    } catch (error) {
      if (this.#disposed) return;
      this.#sendToUi(BURROW_RESULT_EVENT, {
        burrowRequestId: command.burrowRequestId,
        error: messageOf(error),
      });
    }
  }

  async #run(cmd: string, params: unknown): Promise<unknown> {
    switch (cmd) {
      // Lifecycle changes and approval writes share the chain with `start()`.
      // `reconnect` takes
      // the lease itself, for just the restart half (see `#reconnect`).
      case 'enroll':
        return this.#serialize(() => this.#enroll(params as EnrollParams));
      case 'enrollOffer':
        return this.#serialize(() => this.#enrollOffer(params as EnrollOfferParams));
      // Off the chain: the begin is one request and writes nothing; the poll's
      // enrolled answer takes the lease for its persist-then-start.
      case 'beginHostedEnrollment':
        return this.#beginHostedEnrollment(params as HostedEnrollParams | undefined);
      case 'cancelHostedEnrollment':
        this.#hostedEnrollment.cancel();
        return {};
      case 'status':
        return this.#status();
      case 'reconnect':
        return this.#reconnect();
      case 'clearEnrollment':
        return this.#serialize(() => this.#clearEnrollment());
      case 'setupQr':
        return this.#setupQr();
      // A one-time answer goes straight to its runtime, never behind the chain:
      // it writes nothing an enrollment's store work could race, and its one
      // attempt must not wait out an enroll's round trip past the link's expiry.
      case 'approve':
        return approvalKind(params as ApproveParams | null) === 'one-time'
          ? this.#approve(params as ApproveParams)
          : this.#serialize(() => this.#approve(params as ApproveParams));
      case 'deny':
        return this.#deny(params as DenyParams);
      case 'oneTimeOpen':
        return this.#openOneTime();
      case 'oneTimeEnd':
        return this.#endOneTime();
      case 'oneTimeStatus':
        // After the policy's first read, so a panel seeding from it is not told
        // `network-off` only to be told otherwise.
        await this.#settledLevel();
        return this.#oneTimeState;
      case 'networkPolicy':
        return this.#networkPolicyResult(await this.#networkPolicy());
      case 'dismissPathRefusal':
        return this.#dismissPathRefusal();
      case 'setNetworkPolicy':
        return this.#serialize(() => this.#setNetworkPolicy(params as SetNetworkPolicyParams | undefined));
      case 'pushTest':
        return this.#pushTest();
      case 'pushDevices':
        return this.#pushDevices();
      case 'phoneUrls':
        return this.#phoneUrls(params as PhoneUrlsParams | undefined);
      case 'pushUrl':
        return this.#pushUrl(params as PushUrlParams | undefined);
      case 'pairingQueue':
        return this.#queueSnapshot();
      case 'takeBack':
        return this.#takeBack(params as TakeBackParams | undefined);
      case 'pairedDevices':
        return this.#pairedDevices();
      case 'revokeDevice':
        return this.#revokeDevice(params as RevokeDeviceParams | undefined);
      case 'accessLog':
        return this.#readAccessLog();
      default:
        throw new Error(`unknown burrow command: ${cmd}`);
    }
  }

  // --- Commands ---

  async #enroll(params: EnrollParams): Promise<EnrollResult> {
    if (this.#relay.mode !== 'self-host') throw new Error(this.#hostedEnrollmentRefusal());
    await this.#retryFailedStart();
    await this.#networkPolicy();
    this.#refuseNothing();
    return this.#enrollWith({ password: params.password }, this.#labelFrom(params));
  }

  /**
   * The name to keep for this machine: the one typed, trimmed, or the suggested
   * one when none was. Resolved before any exchange, since the console hook
   * passes whatever it was given and an enrollment is never stored without one.
   */
  #labelFrom(params: { label?: unknown } | undefined): string {
    const named = typeof params?.label === 'string' ? params.label.trim() : '';
    return named || suggestedBurrowLabel(this.#kind);
  }

  /**
   * The policy as it stands, refused while the level is `nothing` — unread and
   * disposed included (`#level`) — before any request: by the transport guard
   * at the call, and by a command **after awaiting `#networkPolicy()` and
   * before the next await**, so a `setNetworkPolicy` or a `dispose()` that
   * landed during that await is the one it reads.
   */
  #refuseNothing(): NetworkPolicy {
    const policy = this.#policy;
    if (!policy || this.#level() === 'nothing') throw new Error(NETWORK_OFF_REFUSAL);
    return policy;
  }

  /**
   * One-click enrollment from the offer an installer left on this machine
   * (`docs/specs/relay.md` → "Remote control, in the Settings dialog").
   */
  async #enrollOffer(params: EnrollOfferParams): Promise<EnrollResult> {
    if (this.#relay.mode !== 'self-host') throw new Error(this.#hostedEnrollmentRefusal());
    await this.#retryFailedStart();
    await this.#networkPolicy();
    this.#refuseNothing();
    // Re-read at the click, and refused before the token leaves the machine
    // unless it names the one Relay this build enrolls with.
    const offer = await readUsableOffer(this.#relay, this.#readOffer);
    if (!offer) {
      throw new Error(
        `There is no enrollment offer for ${this.#relay.origin} on this machine — it may have been ` +
          'redeemed already. Re-run the installer to mint a new one, or enroll with the setup password.',
      );
    }
    return await this.#enrollWith({ enrollToken: offer.token }, this.#labelFrom(params));
  }

  /**
   * The one enrollment flow, whichever credential proves the right to it: the
   * exchange with the baked origin — the only Relay this build reaches — then
   * the Relay's own origin checked against it, then store-first persistence and
   * the status edge the webview gate needs.
   */
  async #enrollWith(credential: BurrowEnrollCredential, label: string): Promise<EnrollResult> {
    const enrollment = await performEnrollment(this.#relay.origin, credential, label, this.#fetch);
    await this.#adoptEnrollment(
      enrollment,
      `The Relay has already recorded Burrow ${enrollment.burrowId}; remove it from burrows.json.`,
    );
    return { burrowId: enrollment.burrowId };
  }

  /**
   * Hold an enrollment either exchange just minted: the Relay's own origin
   * checked against the baked one, then store-first persistence and the
   * status edge the webview gate needs. **Runs on `#serialize`.** `leftBehind`
   * names, for the operator, the Burrow the Relay recorded for an origin this
   * build refuses; `onSaved` lets the Hosted caller distinguish a lost
   * credential from a startup failure after persistence.
   */
  async #adoptEnrollment(
    enrollment: BurrowEnrollment,
    leftBehind?: string,
    onSaved?: () => void,
  ): Promise<void> {
    if (!isRelayOrigin(enrollment.origin, this.#relay.origin)) {
      // A Relay answering for another origin than the one the request named:
      // nothing is persisted here, and the row it appended is named for the
      // operator (docs/specs/relay.md → "Relay origin").
      const mismatch = originMismatchMessage(enrollment.origin, this.#relay.origin);
      throw new Error(leftBehind ? `${mismatch} ${leftBehind}` : mismatch);
    }
    // Persist before touching the running Burrow. The credential we just minted
    // exists nowhere else and cannot be minted again from the same exchange — a
    // spent offer's token least of all — so a save that fails after the old Burrow
    // had been stopped would strand the machine with no Burrow, a status that says
    // otherwise, and a brand-new `burrowToken` lost to the failure. Failing here
    // instead leaves the old Burrow running and everything it reports still true.
    await this.#store.saveEnrollment(enrollment);
    onSaved?.();
    if (this.#burrow) {
      // Swapping one running Burrow for another. The gate the webviews arm their
      // outbound work on is edge-triggered (`enrolled-gate.ts`), and everything
      // it holds — the mirrored pairing queue, the push device list — belongs
      // to the Relay we are leaving. Without a `false` between the two Burrows
      // the gate never cycles: the Settings dialog keeps naming the old
      // Relay's devices, and a device fetch already on the wire can land after
      // the swap and put them back.
      this.#stopBurrow();
      this.#enrollment = null;
      this.#emitStatus();
    }
    await this.#startBurrow(enrollment);
    // A Burrow the level holds without running announced nothing; `start()`
    // says the same for the same reason.
    if (!this.#burrow) this.#emitStatus();
  }

  // --- Hosted enrollment (`docs/specs/hosted.md` -> "Burrow enrollment") ---

  /**
   * Begin a device-code enrollment, which {@link #hostedEnrollment} polls,
   * answering the `waiting` state the panel draws. Refused in a self-host
   * build, on an enrolled machine, and under `nothing` before any request.
   */
  async #beginHostedEnrollment(params: HostedEnrollParams | undefined): Promise<HostedEnrollmentState> {
    if (this.#relay.mode === 'self-host') throw new Error(SELF_HOST_DEVICE_CODE_REFUSAL);
    const label = this.#labelFrom(params);
    if (this.#startFailed) await this.#serialize(() => this.#retryFailedStart());
    this.#refuseEnrolled();
    return this.#hostedEnrollment.begin(label);
  }

  /** What a remote-control approval begins, polls, and keeps: a Burrow. */
  #hostedEnrollmentFlow(): HostedApprovalFlow<string, HostedEnrollmentHeld, BurrowEnrollment> {
    return {
      // The approval tracks Cancel before the policy read can yield.
      prepare: async () => {
        await this.#networkPolicy();
        this.#refuseNothing();
        this.#refuseEnrolled();
      },
      begin: async (label) => {
        const { begin, noiseStatic } = await beginHostedEnrollment(this.#relay.origin, this.#fetch);
        return { begin, held: { noiseStatic, label } };
      },
      // Enrolled, by another code's redemption, while this one was asked for.
      admit: () => this.#refuseEnrolled(),
      verificationUrl: (begin) => {
        const url = enrollVerificationUrl(this.#relay, begin);
        this.#accountOrigin = new URL(url).origin;
        return url;
      },
      poll: (deviceCode, { label, noiseStatic }) =>
        pollHostedEnrollment(this.#relay.origin, deviceCode, label, noiseStatic, this.#fetch),
      redeem: async (enrollment) => {
        await this.#holdHostedEnrollment(enrollment);
        return true;
      },
    };
  }

  /** What `enroll` and `enrollOffer` answer in a Hosted build: the account this build approves codes at. */
  #hostedEnrollmentRefusal(): string {
    return hostedEnrollmentRefusal(accountOriginFor(this.#relay, this.#accountOrigin) ?? HOSTED_ACCOUNT_ORIGIN);
  }

  /** What a begin on an enrolled machine answers: a second enrollment would replace the first. */
  #refuseEnrolled(): void {
    if (this.#enrollment) {
      throw new Error(
        `This computer is already enrolled as Burrow ${this.#enrollment.burrowId}. Disconnect it to enroll again.`,
      );
    }
  }

  /**
   * Hold an enrollment a poll redeemed, whether or not its code is still the
   * one waiting: the Relay has spent and recorded it. Only an enrolled machine
   * or a disposed service cannot hold it, and a failure to — either of those,
   * the origin check, or the save — throws a sentence naming the Burrow the
   * account must remove.
   */
  async #holdHostedEnrollment(enrollment: BurrowEnrollment): Promise<void> {
    const stranded =
      `Your account holds Burrow ${enrollment.burrowId}, which this computer could not keep; ` +
      `remove it at ${accountOriginFor(this.#relay, this.#accountOrigin) ?? HOSTED_ACCOUNT_ORIGIN}${ACCOUNT_PAGE_PATH}.`;
    let saved = false;
    try {
      await this.#serialize(async () => {
        if (this.#disposed) throw new Error('Dormouse closed before it could save the enrollment.');
        if (this.#enrollment) {
          throw new Error(
            `This computer was already enrolled as Burrow ${this.#enrollment.burrowId} when another code was approved.`,
          );
        }
        await this.#adoptEnrollment(enrollment, undefined, () => {
          saved = true;
          // Retain the persisted identity even if startup's ACL read fails.
          this.#enrollment = enrollment;
        });
      });
    } catch (error) {
      const detail = messageOf(error);
      throw new Error(
        saved
          ? `${detail} This computer saved its enrollment; restart Dormouse to try connecting again.`
          : `${detail} ${stranded}`,
      );
    }
  }

  /**
   * **Every await comes first; the snapshot is built after the last suspension
   * point.** A seed `status` that started while un-enrolled can be sitting in
   * the offer-file read when an enroll completes, and the webview's gate is
   * last-writer-wins over the `{ enrolled: true }` event — so a snapshot
   * assembled from an `#enrollment` sampled *before* the read would disarm that
   * gate for a poll interval (`lib/src/remote/burrow/enrolled-gate.ts`). Reading
   * `#enrollment` only below the read makes the answer name whichever
   * enrollment exists when the answer is made.
   *
   * The read itself is still skipped while enrolled — an enrolled Burrow has
   * nothing to offer, so the 2 s poll must not stat a file every tick.
   */
  async #status(): Promise<BurrowConsoleStatus> {
    if (this.#startFailed) await this.#serialize(() => this.#retryFailedStart());
    const offer = this.#enrollment ? null : await readUsableOffer(this.#relay, this.#readOffer);
    const enrollment = this.#enrollment;
    const hostedEnrollment = this.#hostedEnrollment.state();
    const accountOrigin = accountOriginFor(this.#relay, this.#accountOrigin);
    if (!enrollment) {
      return unenrolledStatus(offer, this.#kind, this.#relay, this.#serving(), hostedEnrollment, accountOrigin);
    }
    return {
      enrolled: true,
      serving: this.#serving(),
      relayOrigin: this.#relay.origin,
      relayMode: this.#relay.mode,
      burrowId: enrollment.burrowId,
      connection: this.#burrow?.status ?? 'stopped',
      pairedClients: this.#burrow?.activeRecords.length ?? 0,
      suggestedLabel: suggestedBurrowLabel(this.#kind),
      label: enrollment.label,
      offer: false,
      hostedEnrollment,
      accountOrigin,
    };
  }

  /**
   * Re-open the relay socket now. The only way back from a latched state
   * (`BurrowLatch`): a latched Burrow stands down for good — rather than
   * fighting the Burrow that replaced it, or retrying a token its Relay
   * refuses — so returning has to be asked for.
   *
   * Only the restart takes the lifecycle lease. The status snapshot after it is
   * a plain read — one that may touch the disk for the offer file — and holding
   * the lease across it would queue every enroll/clear behind that read.
   */
  async #reconnect(): Promise<BurrowConsoleStatus> {
    await this.#serialize(async () => {
      // A displaced Burrow is rebuilt from the store, never resumed: another
      // instance ran this burrowId meanwhile, and what it revoked or paired is
      // on disk, not in this runtime's ACL.
      if (this.#burrow && this.#burrow.status !== 'displaced') this.#burrow.start();
      else await this.#start();
    });
    return this.#status();
  }

  async #clearEnrollment(): Promise<Record<string, never>> {
    // The delete first, and nothing else unless it succeeded. Stopping and
    // forgetting the Burrow ahead of it would report un-enrolled while the
    // credential was still on disk, and the next launch would read it back and
    // let every paired device in again — an un-enrollment the user believes
    // happened is the one thing this command must not get wrong.
    //
    // ACL records stay keyed by their burrowId. They are unreachable without an
    // enrollment naming that burrow, and keeping them means a re-enrollment onto
    // the same burrowId does not silently de-pair every device.
    await this.#store.clearEnrollment();
    this.#stopBurrow();
    this.#enrollment = null;
    this.#emitStatus();
    return {};
  }

  /**
   * Compose this machine's pairing QR: the Relay's single-use setup token,
   * minted over the Burrow's own authenticated channel because this service is
   * the half that holds the bearer, plus an invitation the `BurrowRuntime` mints
   * locally — an id and a one-use X25519 responder key the Relay never sees.
   *
   * The URL is composed here, from the origin this Burrow enrolled against, for
   * the reason `SetupTokenResponse` carries the token alone: a URL minted
   * server-side would be one more place the deployment's own address is decided.
   */
  async #setupQr(): Promise<SetupQrResult> {
    const enrollment = this.#enrollment;
    const burrow = this.#burrow;
    // Nor a displaced one: its token still mints, but the Relay routes the
    // phone's handshake to the instance that took the slot, which holds no
    // such invitation, so the code could never pair.
    if (!enrollment || !burrow || relayRefuses(burrow.status) || burrow.status === 'displaced') {
      throw await this.#notConnected();
    }
    const response = await burrowFetch(
      { enrollment, fetch: this.#fetch, errorPrefix: 'could not mint a setup code' },
      API_ROUTES.burrowSetupToken,
      // The empty POST body: this endpoint's only input is the bearer, which is
      // what says which Burrow is asking.
      {},
    );
    const body: unknown = await response.json().catch(() => null);
    // Guarded like every other 200 off this wire: an `undefined` token would go
    // into the QR, and an unbounded one throws inside the encoder.
    if (!isSetupTokenResponse(body)) {
      throw new Error('could not mint a setup code: the Relay’s answer was not a setup token.');
    }
    // The Burrow captured above, not whatever `#burrow` holds now: a swap during the
    // round trip means this code belongs to the Relay we just left, so it is
    // dropped rather than minted onto the replacement — which could not verify
    // it anyway, and whose panel must not paint a code for the old Relay.
    if (this.#burrow !== burrow) {
      throw new Error(
        'could not mint a setup code: this machine reconnected to a different Relay.',
      );
    }
    // The invitation, and the half that makes the ceremony unforgeable by the
    // Relay: its private key exists only in this Burrow's memory, and a phone
    // completing IK against the public half has proved it is talking to the
    // machine whose screen it photographed.
    const invitation = await burrow.mintInvitation(body.token, body.expiresAt);
    // `enrollment.origin` is the phone-facing WebAuthn origin — where Pocket is
    // served and where the passkey will be registered — which enrollment checked
    // equals this build's relay origin. The formatter refuses a URL too long to
    // scan before any encoder sees it.
    return {
      url: formatPairingInvitationUrl(enrollment.origin, invitation),
      inviteId: invitation.inviteId,
      // The invitation's own expiry, which is never later than the token's.
      expiresAt: invitation.expiry * 1000,
    };
  }

  async #approve(params: ApproveParams): Promise<Record<string, never>> {
    // The code the person typed, straight through. The service never held the
    // expected one — the Burrow compares, once (`service-protocol.ts` →
    // `PairingQueueItem`); a one-time runtime spends its one attempt before it
    // looks at the digits.
    await this.#pendingRequest(params).approve(typeof params.code === 'string' ? params.code : '');
    return {};
  }

  #deny(params: DenyParams): Record<string, never> {
    this.#pendingRequest(params).deny();
    return {};
  }

  /**
   * Resolve an action only against the exact request its modal displayed — a
   * one-time request by its ticket alone, so a ticket from a link this service
   * has since replaced names nothing.
   */
  #pendingRequest(params: DenyParams): PendingPairing {
    const pending =
      approvalKind(params) === 'one-time'
        ? this.#oneTimeApproval?.pending
        : this.#pairings.get(params.clientId);
    if (!pending || pending.pairingId !== params.pairingId) {
      throw new Error('pairing request is no longer pending');
    }
    return pending;
  }

  // --- Paired devices and the access log ---

  /**
   * The active ACL records of this machine's enrollment: the running Burrow's,
   * else the store's for an enrollment the level holds without running, else
   * none.
   */
  async #activeRecords(): Promise<BurrowAclRecord[]> {
    if (this.#burrow) return this.#burrow.activeRecords;
    const enrollment = this.#enrollment;
    if (!enrollment) return [];
    return (await this.#loadAcl(enrollment.burrowId)).filter((record) => record.revokedAt === null);
  }

  /**
   * The stored ACL with every {@link #unsavedRevocations} entry applied: each
   * active record it names, so a pairing approved since is never touched.
   */
  async #loadAcl(burrowId: string): Promise<BurrowAclRecord[]> {
    const records = await this.#store.loadAcl(burrowId);
    const unsaved = this.#unsavedRevocations.get(burrowId);
    if (!unsaved) return records;
    return records.map((record) => {
      if (record.revokedAt !== null) return record;
      const held = unsaved.find((entry) => heldRevocationNames(entry, record));
      return held ? { ...record, revokedAt: held.at } : record;
    });
  }

  /**
   * Save an ACL this service read or a runtime built, and let go of the
   * revocations it carries — not all of them: an approval's write can have taken
   * its snapshot before one applied.
   */
  async #saveAcl(burrowId: string, records: readonly BurrowAclRecord[]): Promise<void> {
    await this.#store.saveAcl(burrowId, records);
    const held = this.#unsavedRevocations.get(burrowId);
    if (!held) return;
    const left = held.filter((entry) =>
      records.some((record) => record.revokedAt === null && heldRevocationNames(entry, record)),
    );
    if (left.length > 0) this.#unsavedRevocations.set(burrowId, left);
    else this.#unsavedRevocations.delete(burrowId);
    if (held.some((entry) => entry.overdue && !left.includes(entry))) this.#emit({ name: 'access' });
  }

  /** Every paired browser, newest pairing first, with when the access log last saw it. */
  async #pairedDevices(): Promise<PairedDevicesResult> {
    const records = await this.#activeRecords();
    const { entries } = await this.#readAccessLog();
    const connected = this.#burrow?.connectedClientStatics() ?? new Set<string>();
    const byStatic = new Map<string, BurrowAclRecord>();
    for (const record of records) {
      const held = byStatic.get(record.clientStaticPublicKey);
      if (!held || held.approvedAt <= record.approvedAt) byStatic.set(record.clientStaticPublicKey, record);
    }
    const lastSeen = new Map<string, number>();
    for (const entry of entries) {
      if (entry.deviceId !== undefined && entry.event !== 'revoked') lastSeen.set(entry.deviceId, entry.at);
    }
    const devices: PairedDevice[] = [...byStatic.entries()].map(([clientStatic, record]) => {
      const id = deviceIdFor(clientStatic);
      return {
        id,
        label: knownPairingDeviceLabel(record.label),
        pairedAt: record.approvedAt,
        lastSeenAt: lastSeen.get(id) ?? null,
        connected: connected.has(clientStatic),
      };
    });
    const result: PairedDevicesResult = { devices: devices.sort((a, b) => b.pairedAt - a.pairedAt) };
    const unsaved = this.#heldDevices({ overdueOnly: true });
    if (unsaved.length > 0) result.unsavedRevocations = unsaved;
    return result;
  }

  /** The browsers an unsaved revocation of this enrollment cut off, one per id. */
  #heldDevices({ overdueOnly }: { overdueOnly: boolean }): UnsavedRevocation[] {
    const byId = new Map<string, UnsavedRevocation>();
    const burrowId = this.#enrollment?.burrowId;
    for (const held of (burrowId && this.#unsavedRevocations.get(burrowId)) || []) {
      if (overdueOnly && !held.overdue) continue;
      for (const device of held.devices) byId.set(device.id, device);
    }
    return [...byId.values()];
  }

  /**
   * `revokeDevice`: resolve `params.id` to every paired browser it names, then
   * revoke each as {@link revoke} does. A browser already cut off whose
   * revocation is unsaved has no active record left, and is the one this attempt
   * saves again. An id that names no paired phone revokes nothing, and answers
   * for itself: another phone's unsaved revocation is tried again behind it,
   * never waited on or reported here.
   */
  async #revokeDevice(params: RevokeDeviceParams | undefined): Promise<RevokeDeviceResult> {
    const id = typeof params?.id === 'string' ? params.id.trim().toLowerCase() : '';
    if (!id) throw new Error('Name the paired phone to revoke by its id.');
    const records = this.#burrow?.activeRecords ?? (await this.#serialize(() => this.#enrolledActiveRecords()));
    const statics = new Set(
      records.map((record) => record.clientStaticPublicKey).filter((clientStatic) => deviceIdFor(clientStatic) === id),
    );
    if (statics.size > 0) {
      // Each applies before any awaits its save, so a failed save leaves none of them connected.
      const results = await Promise.all(
        [...statics].map((clientStaticPublicKey) => this.revoke({ clientStaticPublicKey }, 'settings')),
      );
      return {
        revoked: results.reduce((sum, result) => sum + result.revoked, 0),
        labels: results.flatMap((result) => result.labels),
      };
    }
    const held = this.#heldDevices({ overdueOnly: false }).find((device) => device.id === id);
    if (!held) {
      void this.saveRevocations();
      throw new Error(`No paired phone has the id ${id}.`);
    }
    await this.#retryRevocationSave();
    return { revoked: 1, labels: [held.label] };
  }

  /** On `#serialize`, so a Burrow starting meanwhile answers from itself. */
  async #enrolledActiveRecords(): Promise<BurrowAclRecord[]> {
    if (!this.#enrollment) throw new Error('This computer has no paired phones: it is not enrolled.');
    return this.#activeRecords();
  }

  /**
   * **The Burrow's one revocation entry point** (`docs/specs/remote-security-model.md`
   * -> "Revocation"): every active record `target` names — one browser's
   * Client static, or a passkey credential — whether or not the Burrow is
   * running, logged with who asked. A running Burrow applies it on the spot, off
   * the lifecycle chain, so an earlier write that is stuck holds up nothing but
   * this one's save; a stopped one reads the store on the chain. Either way it is
   * held from that moment ({@link #unsavedRevocations}), which is what refuses
   * the phone across later runtimes, and only the save waits its turn.
   */
  async revoke(target: RevocationTarget, by: RevocationRequester): Promise<RevokeDeviceResult> {
    const apply = async () => (this.#burrow ? this.#revokeRunning(target, by) : this.#revokeStored(target, by));
    const revoked = await (this.#burrow ? apply() : this.#serialize(apply));
    if (revoked.length === 0) {
      void this.saveRevocations();
      return { revoked: 0, labels: [] };
    }
    this.#emit({ name: 'access' });
    await this.#retryRevocationSave();
    return {
      revoked: revoked.length,
      labels: firstPerClientStatic(revoked).map((record) => knownPairingDeviceLabel(record.label)),
    };
  }

  #revokeRunning(target: RevocationTarget, by: RevocationRequester): BurrowAclRecord[] {
    const revoked = this.#burrow!.revoke(target, by);
    this.#holdRevocation(this.#enrollment!.burrowId, target, revoked);
    return revoked;
  }

  /** On `#serialize`: no runtime holds this ACL, so a Burrow starting meanwhile waits for the hold. */
  async #revokeStored(target: RevocationTarget, by: RevocationRequester): Promise<BurrowAclRecord[]> {
    const enrollment = this.#enrollment;
    if (!enrollment) throw new Error('This computer has no paired phones: it is not enrolled.');
    const acl = BurrowAcl.fromRecords(enrollment.burrowId, await this.#loadAcl(enrollment.burrowId), {
      now: this.#now,
    });
    const revoked = revokeTarget(acl, target);
    this.#holdRevocation(enrollment.burrowId, target, revoked);
    const at = this.#now();
    for (const record of firstPerClientStatic(revoked)) {
      this.#logAccess({
        at,
        event: 'revoked',
        device: knownPairingDeviceLabel(record.label),
        deviceId: deviceIdFor(record.clientStaticPublicKey),
        by,
      });
    }
    return revoked;
  }

  #holdRevocation(burrowId: string, target: RevocationTarget, revoked: readonly BurrowAclRecord[]): void {
    if (revoked.length === 0) return;
    const devices = firstPerClientStatic(revoked).map((record) => ({
      id: deviceIdFor(record.clientStaticPublicKey),
      label: knownPairingDeviceLabel(record.label),
    }));
    const held = this.#unsavedRevocations.get(burrowId) ?? [];
    this.#unsavedRevocations.set(burrowId, [...held, { target, at: this.#now(), devices, overdue: false }]);
    this.#armRevocationRetry();
  }

  /**
   * {@link #saveHeldRevocations} for a person waiting on the answer: bounded,
   * since a store write has no deadline, and any failure in the words they read.
   * From then on Settings shows what is still held. A write that outlasts the
   * bound keeps its place, where nothing can overlap it.
   */
  async #retryRevocationSave(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.#saveHeldRevocations(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('the write has not finished')), REVOCATION_ANSWER_MS);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      for (const held of [...this.#unsavedRevocations.values()].flat()) held.overdue = true;
      this.#emit({ name: 'access' });
      const until = this.#kind === 'vscode' ? 'the window running remote control closes' : 'Dormouse quits';
      throw new Error(
        `The phone is disconnected and refused, but the revocation could not be saved: ${messageOf(error)}. Dormouse will try again; if ${until} before a save lands, the phone can connect again.`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * One try at every unsaved revocation: through the running Burrow whose ACL it
   * is, so the write queues with its approvals and **never on `#serialize`**,
   * where an enrollment save waiting on a locked keychain would hold it; else
   * from the store, on `#serialize`, so no Burrow starts between the read and
   * the write.
   */
  #saveHeldRevocations(): Promise<void> {
    if (this.#unsavedRevocations.size === 0) return Promise.resolve();
    return this.#revocationSaves(async () => {
      try {
        for (const burrowId of [...this.#unsavedRevocations.keys()]) {
          const running = () => (this.#enrollment?.burrowId === burrowId ? this.#burrow : null);
          const burrow = running();
          if (burrow) {
            await burrow.saveRevocations();
            continue;
          }
          await this.#serialize(async () => {
            const started = running();
            if (started) await started.saveRevocations();
            else await this.#saveAcl(burrowId, await this.#loadAcl(burrowId));
          });
        }
      } finally {
        this.#armRevocationRetry();
      }
    });
  }

  /** One timer at most, and none past disposal, whose last try is its own. */
  #armRevocationRetry(): void {
    if (this.#disposed || this.#revocationRetry !== null || this.#unsavedRevocations.size === 0) return;
    this.#revocationRetry = setTimeout(() => {
      this.#revocationRetry = null;
      void this.saveRevocations();
    }, REVOCATION_SAVE_RETRY_MS);
    this.#revocationRetry.unref?.();
  }

  /** The whole log, after every append already queued. */
  #readAccessLog(): Promise<AccessLogResult> {
    return this.#accessLogQueue(async () => ({ entries: [...((await this.#loadAccessLog()) ?? [])] }));
  }

  /** On {@link #accessLogQueue} only. */
  /** The log, or `null` while the store cannot read it: a failed read is retried next time, never kept. */
  async #loadAccessLog(): Promise<AccessLogEntry[] | null> {
    try {
      this.#accessLog ??= await this.#store.loadAccessLog();
    } catch (error) {
      console.warn('[burrow] could not read the access log', error);
      return null;
    }
    return this.#accessLog;
  }

  /**
   * Append one entry, rebuilt field by field, then say so and save. **Never
   * rejects, and never sent anywhere but the store and this machine's
   * webviews**: the log is the owner's record, not the Relay's or a phone's.
   */
  #logAccess(raw: AccessLogEntry): void {
    const entry = parseAccessLogEntry(raw);
    if (!entry) return;
    void this.#accessLogQueue(async () => {
      // An entry over a log that could not be read is dropped: saving it
      // would replace the whole log with one entry.
      const log = await this.#loadAccessLog();
      if (!log) return;
      this.#accessLog = appendAccessLog(log, entry);
      this.#emit({ name: 'access' });
      await this.#store.saveAccessLog(this.#accessLog);
    }).catch((error: unknown) => {
      console.warn('[burrow] could not save the access log', error);
    });
  }

  /** What a one-time connection's moves add to the access log: its confirmation, its end, a refusal. */
  #logOneTime(runtime: OneTimeRuntime, state: OneTimeState): void {
    const seen = this.#oneTimeSeen?.runtime === runtime ? this.#oneTimeSeen : { runtime };
    this.#oneTimeSeen = seen;
    const at = this.#now();
    if (state.status === 'confirming') seen.label = state.label;
    if (state.status === 'connected') {
      seen.label = state.label;
      seen.since = state.since;
      this.#logAccess({ at, event: 'one-time-connected', device: state.label, path: 'direct' });
    }
    if (state.status !== 'ended') return;
    this.#oneTimeSeen = null;
    const device = seen.label;
    if (device === undefined) return;
    if (seen.since !== undefined) {
      this.#logAccess({
        at,
        event: 'one-time-ended',
        device,
        path: 'direct',
        durationMs: Math.max(0, at - seen.since),
        reason: state.reason,
      });
    } else {
      this.#logAccess({ at, event: 'one-time-denied', device, reason: state.reason });
    }
  }

  // --- One-time connection ---

  /**
   * Open a one-time connection, answering the state the open settled at —
   * `waiting` with the link, or `ended`. **No parameters**: the origin is this
   * build's, never the webview's.
   *
   * An open in flight is joined, not replaced; a waiting, confirming, or ended
   * connection is replaced, and its link dies with it. **A connecting or
   * connected one is refused**: a phone holds it, and only End lets it go.
   */
  async #openOneTime(): Promise<OneTimeState> {
    const hosted = this.#hostedOrigin;
    const linkOrigin = oneTimeLinkOrigin(this.#relay);
    if (hosted === null || linkOrigin === null) {
      throw new Error(
        'One-time connections are unavailable in a self-host build: their links are made at ' +
          `Dormouse Hosted, and this build reaches only its own Relay (${this.#relay.origin}).`,
      );
    }
    const endSequence = this.#oneTimeEndSequence;
    await this.#networkPolicy();
    if (endSequence !== this.#oneTimeEndSequence) {
      return { status: 'ended', reason: 'user-ended' };
    }
    // Synchronous from here to the runtime's open: a `setNetworkPolicy` that
    // landed during the await is read here, since it ends only a live runtime,
    // and a second click that awaited the same read joins this one rather than
    // minting a second room.
    const policy = this.#refuseNothing();
    if (!opensOneTimeLinks(policy)) throw new Error(NO_NETWORK_ALLOWED_REFUSAL);
    const state = this.#oneTimeState;
    if (this.#oneTimeOpening) return this.#oneTimeOpening;
    if (state.status === 'connecting' || state.status === 'connected') {
      throw new Error(
        'A phone is already connected through a one-time link. End it before opening another.',
      );
    }
    const runtime: OneTimeRuntime = new OneTimeRuntime({
      origin: hosted,
      linkOrigin,
      createWebSocket: this.#createWebSocket,
      createSession: (opts) => this.#createApiSession(opts),
      directPeering: this.#directPeering(policy.level),
      // The name the phone shows: the one this machine enrolled under, else the
      // one the enrollment form would have suggested.
      burrowLabel: this.#enrollment?.label ?? suggestedBurrowLabel(this.#kind),
      requestApproval: (request) => this.#requestOneTimeApproval(runtime, request),
      dismissApproval: () => this.#dismissOneTimeApproval(runtime),
      onChange: (next) => this.#onOneTimeChanged(runtime, next),
      onPathRefused: (refusal) => this.#recordPathRefusal(refusal),
      now: this.#now,
    });
    // Swapped in before either runtime moves: the one being replaced ends
    // unannounced, and this one's first state is the next the webviews hear.
    const replaced = this.#oneTime;
    this.#oneTime = runtime;
    replaced?.end('user-ended');
    const opening = runtime.open();
    this.#oneTimeOpening = opening;
    try {
      return await opening;
    } finally {
      if (this.#oneTimeOpening === opening) this.#oneTimeOpening = null;
    }
  }

  /**
   * End the live one-time connection (`ended`, `user-ended`) — the panel's End
   * and Cancel — or put an ended one back to `idle`, its Done. Never reached
   * under `nothing`, whose change rests an ended one at once (`#restOneTime`).
   */
  #endOneTime(): Record<string, never> {
    this.#oneTimeEndSequence++;
    if (this.#oneTime) this.#oneTime.end('user-ended');
    else if (this.#oneTimeState.status === 'ended') this.#setOneTimeState({ status: 'idle' });
    return {};
  }

  /**
   * Put a one-time connection that is not live at rest under the policy as it
   * stands, announcing only a change. A live one is its runtime's to move.
   */
  #restOneTime(): void {
    if (this.#oneTime) return;
    const resting = idleOneTimeState(this.#hostedOrigin, this.#level());
    const state = this.#oneTimeState;
    const reason = (value: OneTimeState) => ('reason' in value ? value.reason : null);
    if (state.status === resting.status && reason(state) === reason(resting)) return;
    this.#setOneTimeState(resting);
  }

  // --- Network policy ---

  /**
   * The policy, read once and then kept: this service is its only writer
   * (`#setNetworkPolicy`). **A read that fails rejects**, every caller fails
   * closed on it, and the next call reads again.
   */
  #networkPolicy(): Promise<NetworkPolicy> {
    if (this.#policy) return Promise.resolve(this.#policy);
    // Held before any reader resumes; a `setNetworkPolicy` joins this read
    // for its `previous`, so none can land first.
    this.#policyRead ??= peekNetworkPolicyFor(this.#store, this.#relay)
      .then(async ({ policy, stored }) => {
        // The default is saved at once, so it never flips later.
        if (!stored) await this.#store.saveNetworkPolicy(policy);
        this.#policy = policy;
        this.#restOneTime();
        return policy;
      })
      .finally(() => {
        this.#policyRead = null;
      });
    return this.#policyRead;
  }

  /** The level as it stands: `nothing` until the policy has been read, and for good once disposed. */
  #level(): NetworkLevel {
    return this.#disposed ? 'nothing' : (this.#policy?.level ?? 'nothing');
  }

  /** The level once the policy has been read — `nothing` for a read that fails. */
  async #settledLevel(): Promise<NetworkLevel> {
    await this.#networkPolicy().catch(() => {});
    return this.#level();
  }

  /**
   * Whether the policy lets this process reach Hosted on its own — managed
   * voice's check (`sidecar-entry.ts`): anything but `nothing`.
   */
  async networkAllowed(): Promise<boolean> {
    return (await this.#settledLevel()) !== 'nothing';
  }

  /**
   * The policy's allowed networks while networking is on — the iframe proxy's
   * check on a pane's upstream off this machine (`sidecar-entry.ts`). None
   * under `nothing`, for a read that fails, and once disposed.
   */
  async allowedNetworks(): Promise<readonly string[]> {
    const policy = await this.#networkPolicy().catch(() => null);
    return this.#disposed || !policy ? [] : activeAllowedNetworks(policy);
  }

  /**
   * Hold `params.policy` from now on (`docs/specs/remote-network.md` →
   * "Policy"). **Persisted first**: a save that fails changes nothing. A change
   * to the level, or a network removed under Local networks, ends the live
   * one-time connection, `user-ended`, so a narrowed policy never leaves an old
   * path exempt; a network added, the allowed networks under any other level,
   * and `autoUpdate` touch no connection, a live hold reading an addition at
   * its next use. Then the relay socket follows the level: stopped under one
   * that runs no Burrow, the enrollment kept; started under one that does
   * ({@link runsBurrow}), and restarted on any change {@link narrowsPaths}
   * sees, since a runtime holds its level for its life.
   */
  async #setNetworkPolicy(params: SetNetworkPolicyParams | undefined): Promise<NetworkPolicyResult> {
    const next = requestedNetworkPolicy(params?.policy, this.#relay);
    // One that cannot be read is `nothing` here as everywhere, so the user's
    // choice can still be saved over it.
    const previous = await this.#networkPolicy().catch(() => nothingPolicy());
    await this.#store.saveNetworkPolicy(next);
    this.#policy = next;
    // Nothing polls nothing: an enrollment awaiting approval ends with the level.
    if (next.level === 'nothing') this.#hostedEnrollment.cancel();
    if (narrowsPaths(previous, next)) {
      this.#oneTime?.end('user-ended');
      this.#restOneTime();
    }
    const result = this.#networkPolicyResult(next);
    try {
      // A running Burrow holds the level it started under for its life
      // (`directPeeringFor`), so a narrowing restarts it; its sessions hear
      // the goodbye as it stops.
      if (this.#burrow && (!runsBurrow(next.level) || narrowsPaths(previous, next))) {
        this.#stopBurrow();
        this.#emitStatus();
      }
      if (runsBurrow(next.level) && !this.#burrow) await this.#start();
    } finally {
      // Saved either way, so said either way: a start that failed is its own error.
      this.#emit({ name: 'network-policy', ...result });
    }
    return result;
  }

  /** A runtime's direct path under `level`, its hold reading the allowed networks this service holds now. */
  #directPeering(level: NetworkLevel): DirectPeering {
    return directPeeringFor(level, () => this.#policy?.allowed ?? [], this.#createDirectPeer);
  }

  /** What `networkPolicy` answers for `policy`: this build's levels, the interfaces now, and the refusal held. */
  #networkPolicyResult(policy: NetworkPolicy): NetworkPolicyResult {
    return networkPolicyResult(policy, this.#relay.mode, this.#listInterfaces(), this.#pathRefusal);
  }

  /** Hold `refusal` as the latest, and say so to every window. */
  #recordPathRefusal(refusal: PathRefusal): void {
    if (this.#disposed) return;
    this.#pathRefusal = refusal;
    if (this.#policy) this.#emit({ name: 'network-policy', ...this.#networkPolicyResult(this.#policy) });
  }

  /**
   * Forget the refusal held when Dismiss arrived — the panel's Dismiss — and
   * say so to every window. Captured before the policy read: one recorded
   * meanwhile is news the panel has not shown, and stays.
   */
  async #dismissPathRefusal(): Promise<NetworkPolicyResult> {
    const dismissing = this.#pathRefusal;
    const policy = await this.#networkPolicy();
    const cleared = dismissing !== null && this.#pathRefusal === dismissing;
    if (cleared) this.#pathRefusal = null;
    const result = this.#networkPolicyResult(policy);
    if (cleared) this.#emit({ name: 'network-policy', ...result });
    return result;
  }

  #onOneTimeChanged(runtime: OneTimeRuntime, state: OneTimeState): void {
    // A replaced or disposed runtime's end is still logged; only the current
    // one's state reaches the webviews.
    this.#logOneTime(runtime, state);
    if (this.#oneTime !== runtime) return;
    // An ended runtime holds nothing more; its last state stays for the panel.
    if (state.status === 'ended') this.#oneTime = null;
    this.#setOneTimeState(state);
  }

  #setOneTimeState(state: OneTimeState): void {
    const wasServing = this.#serving();
    this.#oneTimeState = state;
    this.#emitOneTime();
    if (this.#serving() !== wasServing) this.#emitStatus();
  }

  #requestOneTimeApproval(runtime: OneTimeRuntime, request: OneTimeApprovalRequest): void {
    if (this.#oneTime !== runtime) return;
    this.#oneTimeApproval = {
      runtime,
      pending: {
        kind: 'one-time',
        clientId: '',
        // A fresh ticket per request, for the reason a pairing carries one: a
        // modal left open over a replaced link must answer nothing.
        pairingId: randomBase64Url(ONE_TIME_TICKET_BYTES),
        label: request.label,
        requestedAt: request.requestedAt,
        approve: (code) => request.approve(code),
        deny: () => request.deny(),
      },
    };
    this.#emitQueue();
  }

  #dismissOneTimeApproval(runtime: OneTimeRuntime): void {
    if (this.#oneTimeApproval?.runtime !== runtime) return;
    this.#oneTimeApproval = null;
    this.#emitQueue();
  }

  /**
   * One due alarm push, from the alert host in this same process — the
   * sidecar's, or VS Code's through `pushAlert` in `vscode-ext/src/burrow.ts`
   * (`docs/specs/alert.md` -> Push notifications). No Burrow means no ACL and
   * no Relay to post to, so nothing is sent. Never rejects: a push that fails is
   * logged, since a dead push must never break the alert path.
   */
  async push(sessionId: string, title: string): Promise<void> {
    const deps = this.#pushDeps();
    if (!deps) return;
    await sendPush(deps, sessionId, title).catch((error: unknown) => {
      console.warn('[burrow] push notification failed', error);
    });
  }

  /**
   * The Settings dialog's "Send test push".
   *
   * The inverse of {@link push} in the one way that matters: nothing is
   * swallowed. A test whose whole purpose is to report an outcome must let the
   * failure through, so an unenrolled machine, an unreachable Relay, and a
   * fan-out that reached nobody all read differently at the button.
   */
  async #pushTest(): Promise<PushSendSummary> {
    const deps = this.#pushDeps();
    if (!deps) throw await this.#notConnected();
    // A fixed tag, so pressing the button repeatedly replaces the notification
    // on the phone rather than stacking copies — the same per-Session collapse
    // rule the ring path uses, with the test as its own "Session".
    return await sendPush(deps, PUSH_TEST_TAG, PUSH_TEST_TITLE);
  }

  /** Why there is no Burrow to ask: the policy, or no enrollment. */
  async #notConnected(): Promise<Error> {
    return new Error(
      (await this.#settledLevel()) === 'nothing'
        ? NETWORK_OFF_REFUSAL
        : 'This machine is not connected to a Dormouse Relay.',
    );
  }

  /**
   * Where a phone can open a page, on the allowed networks as stored; none
   * where no push could go, so nothing is probed for an action that can only fail.
   */
  async #phoneUrls(params: PhoneUrlsParams | undefined): Promise<PhoneUrl[]> {
    if (typeof params?.url !== 'string') throw new Error('phoneUrls needs a url');
    if (!this.#pushDeps()?.activeRecords().length) return [];
    return phoneUrls(params.url, allowedAddresses(await this.allowedNetworks(), readNetworkInterfaces()));
  }

  /** Push to phone (`docs/specs/dor-browser.md` -> "Push to phone"): like the test push, nothing swallowed. */
  async #pushUrl(params: PushUrlParams | undefined): Promise<PushSendSummary> {
    const deps = this.#pushDeps();
    if (!deps) throw await this.#notConnected();
    return sendUrlPush(deps, params?.url, params?.title);
  }

  async #pushDevices(): Promise<PushDevicesResult> {
    const deps = this.#pushDeps();
    if (!deps) return null;
    return { devices: await loadPushDevices(deps) };
  }

  // --- Burrow lifecycle ---

  /**
   * The Noise static gate. **A Burrow whose halves do not correspond does not
   * start**, and so reads as un-enrolled with the Settings dialog offering
   * enrollment again — that is the entire Burrow-state version
   * (`docs/specs/remote-security-model.md` → Burrow identity). Such a state
   * file is corrupt or hand-edited: starting anyway would present a Burrow
   * identity every paired Client reads as *changed*, which looks like a
   * different machine rather than the local damage it is — so it stays down,
   * loudly, naming the store.
   */
  async #hasUsableNoiseStatic(enrollment: BurrowEnrollment): Promise<boolean> {
    const { noiseStaticPrivateKey, noiseStaticPublicKey } = enrollment;
    try {
      if ((await deriveNoiseStaticPublicKey(noiseStaticPrivateKey)) === noiseStaticPublicKey) return true;
    } catch {
      // Falls through to the same refusal: a private half that will not import
      // is as unusable as one that names a different public point.
    }
    console.warn(
      `[burrow] the stored Noise static for ${enrollment.burrowId} does not match its public half; ` +
        'this machine\'s remote-control state is corrupt. Enroll again to replace it.',
    );
    return false;
  }

  async #startBurrow(stored: BurrowEnrollment): Promise<void> {
    if (this.#disposed) return;
    if (!(await this.#hasUsableNoiseStatic(stored)) || this.#disposed) return;
    // Never two. Callers are serialized (see `#serialize`), but a Burrow left in
    // `#burrow` here would be dropped without its socket being closed, so the
    // replacement is explicit rather than implied by the assignment below.
    // Stopped before the held raise is read: a runtime still running could
    // raise after that read, and the assignments below would lower it.
    this.#stopBurrow();
    const enrollment = await this.#withRaisedPolicy(stored);
    if (this.#disposed) return;
    // The one gate on the relay socket, and on everything that needs a running
    // Burrow — push, the device list, setup codes: under a level that runs
    // none, or before the policy is read, the enrollment is held and reported,
    // `stopped`, and nothing is opened. Disposal was checked just above.
    const policy = this.#policy;
    if (policy === null || !runsBurrow(policy.level)) {
      this.#enrollment = enrollment;
      return;
    }
    // Seed the synchronous ACL lookup before constructing. Approval awaits the
    // async store before publishing that record or telling the Client it paired.
    const records = await this.#loadAcl(enrollment.burrowId);
    // Deactivation can land during that store round trip. Disposal is terminal:
    // constructing here would leave a relay socket alive after its owner had
    // dropped the service and could no longer stop it.
    if (this.#disposed) return;
    this.#enrollment = enrollment;
    this.#burrow = new BurrowRuntime({
      enrollment,
      createWebSocket: this.#createWebSocket,
      directPeering: this.#directPeering(policy.level),
      createSession: (opts) => this.#createApiSession(opts),
      loadAcl: () => records,
      saveAcl: (burrowId, next) => this.#saveAcl(burrowId, next),
      requestApproval: (pending) => this.#enqueuePairing({ ...pending, kind: 'pairing' }),
      dismissApproval: (clientId) => this.#resolvePairing(clientId),
      onInvitationChanged: (inviteId, state, outcome) =>
        this.#emitInvitation(inviteId, state, outcome),
      onPathRefused: (refusal) => this.#recordPathRefusal(refusal),
      onPolicyRaised: () => this.#persistRaisedPolicy(enrollment),
      onPasskeysStale: () => this.#passkeySync?.request(),
      probeStanding: () => probeBurrowStanding({ enrollment, fetch: this.#fetch }),
      onAccess: (entry) => this.#logAccess(entry),
      now: this.#now,
    });
    const burrow = this.#burrow;
    this.#passkeySync = createPasskeySync({
      enrollment,
      fetch: this.#fetch,
      connected: () => burrow.status === 'connected',
      activeRecords: () => burrow.activeRecords,
      revoke: (passkeyCredentialId) => this.revoke({ passkeyCredentialId }, 'relay'),
    });
    this.#burrow.start();
    this.#emitStatus();
  }

  /**
   * Keep the Relay's raise to user verification across restarts, onto the
   * enrollment whose Burrow heard it — and only while that is still this
   * machine's enrollment, so a raise behind a clear or a re-enroll writes
   * nothing. The running Burrow already enforces it. The raise lands on
   * `#enrollment` at once, not on `#serialize`: a restart already running there
   * builds its runtime from `#enrollment` (`#withRaisedPolicy`), and must find
   * the raise, never be lowered by a Relay that stays silent. It stays there if
   * the save, which does wait its turn, fails.
   */
  #persistRaisedPolicy(raisedBy: BurrowEnrollment): void {
    const current = this.#enrollment;
    if (this.#disposed || current?.burrowToken !== raisedBy.burrowToken) return;
    this.#enrollment = { ...current, requireUserVerification: true };
    void this.#serialize(async () => {
      const held = this.#enrollment;
      if (this.#disposed || held?.burrowToken !== raisedBy.burrowToken) return;
      await this.#saveRaisedPolicy(held);
    });
  }

  /**
   * `stored` raised to user verification when this process already holds a
   * raise for the same enrollment that the store lacks — a save that failed —
   * retrying the save. A store that keeps failing is raised again only by the
   * Relay's next `policy` frame after a relaunch.
   */
  async #withRaisedPolicy(stored: BurrowEnrollment): Promise<BurrowEnrollment> {
    const held = this.#enrollment;
    if (
      stored.requireUserVerification ||
      !held?.requireUserVerification ||
      held.burrowToken !== stored.burrowToken
    ) {
      return stored;
    }
    const raised = { ...stored, requireUserVerification: true };
    await this.#saveRaisedPolicy(raised);
    return raised;
  }

  async #saveRaisedPolicy(raised: BurrowEnrollment): Promise<void> {
    try {
      await this.#store.saveEnrollment(raised);
    } catch (error) {
      console.warn('[burrow] could not persist the Relay\'s user-verification demand', error);
    }
  }

  /**
   * The remote-api handler both runtimes serve an authorized session through,
   * under a fresh holder id: what a pane it sizes names it by, and what Take
   * back ends it by.
   */
  #createApiSession(context: RemoteApiSessionContext): RemoteApiSession {
    const holder = randomBase64Url(HOLDER_ID_BYTES);
    this.#holders.set(holder, context.end);
    return new RemoteApiSession({
      burrowId: context.burrowId,
      send: context.send,
      provider: this.#provider,
      ...(this.#frames ? { frames: { host: this.#frames, isDirect: context.isDirect } } : {}),
      holder: { id: holder, label: context.label, serviceId: this.#serviceId },
      onDispose: () => this.#holders.delete(holder),
      onAttach: (surfaceId) =>
        this.#logAccess({
          at: this.#now(),
          event: 'attached',
          device: context.label,
          deviceId: context.deviceId,
          surface: surfaceId,
        }),
      onClose: (surfaceId) =>
        this.#logAccess({
          at: this.#now(),
          event: 'closed',
          device: context.label,
          deviceId: context.deviceId,
          surface: surfaceId,
        }),
    });
  }

  /**
   * A pane strip's Take back: end the session holding that pane's size, as its
   * runtime ends one — the goodbye, then the dispose, whose release re-fits the
   * pane (`docs/specs/remote-api.md` → "Size authority"). A one-time session's
   * end is End itself. Answers whether one was ended: a holder this service
   * does not know — ended already, or held under a broker that is gone — ends
   * nothing, and the pane clears its own strip.
   */
  #takeBack(params: TakeBackParams | undefined): TakeBackResult {
    const end = typeof params?.holder === 'string' ? this.#holders.get(params.holder) : undefined;
    end?.();
    return { ended: end !== undefined };
  }

  /** A running Burrow, or a one-time connection holding a socket or a session. */
  #serving(): boolean {
    return !!this.#burrow || oneTimeServing(this.#oneTimeState);
  }

  /**
   * Tell the webviews whether there is a Burrow at all, and whether anything can
   * reach this machine's terminals. Everything they do *for* one — announcing
   * that the directory may have changed on every pane-state, activity, and focus
   * change — costs a crossing per event on a machine that may never enroll, so
   * they arm on this and idle without it
   * (`lib/src/remote/burrow/enrolled-gate.ts`). Sent when either field may
   * have changed, and once as this instance starts, for its `serviceId`.
   *
   * Both fields mean the same thing as the `status` command's fields of those
   * names, which is how a webview seeds before any event arrives.
   */
  #emitStatus(): void {
    this.#emit(this.statusEvent());
  }

  /**
   * The status event as it stands, for a UI that arrived after the last change
   * and so has no event coming (`vscode-ext/src/burrow.ts` greets a window
   * that joins the broker with it).
   */
  statusEvent(): BurrowStatusEvent {
    return {
      name: 'status',
      enrolled: !!this.#enrollment,
      serving: this.#serving(),
      serviceId: this.#serviceId,
    };
  }

  /** The one-time event as it stands, for the same late arrival as {@link statusEvent}. */
  oneTimeEvent(): OneTimeEvent {
    return { name: 'one-time', state: this.#oneTimeState };
  }

  #emitOneTime(): void {
    this.#emit(this.oneTimeEvent());
  }

  /** Every `burrow:event`; nothing is said once disposed. */
  #emit(event: BurrowUiEvent): void {
    if (this.#disposed) return;
    this.#sendToUi(BURROW_EVENT_EVENT, event);
  }

  #stopBurrow(): void {
    this.#passkeySync?.stop();
    this.#passkeySync = null;
    this.#burrow?.stop();
    // Invitations go with it: their one-use keys live on the `BurrowRuntime`
    // precisely so a code the old Relay's QR carried cannot complete a
    // handshake against the new one.
    this.#burrow = null;
    // `stop()` dismisses every in-flight pairing, which empties the queue and
    // pushes the empty snapshot; clear defensively in case there was no Burrow.
    if (this.#pairings.size > 0) {
      this.#pairings.clear();
      this.#emitQueue();
    }
  }

  // --- Pairing queue ---

  #enqueuePairing(pending: PendingPairing): void {
    enqueuePending(this.#pairings, pending);
    this.#emitQueue();
  }

  #resolvePairing(clientId: string): void {
    if (!this.#pairings.delete(clientId)) return;
    this.#emitQueue();
  }

  #queueSnapshot(): PairingQueueItem[] {
    const pending = [...this.#pairings.values()];
    // The one-time request last: the modal shows the head, and pairings that
    // were already waiting keep their order.
    if (this.#oneTimeApproval) pending.push(this.#oneTimeApproval.pending);
    // Field by field, never a spread: the pending pairing the Burrow handed us
    // carries the approve/deny closures, and a spread would try to serialize
    // them across the bridge. Naming the five is what keeps this projection the
    // whole of what a webview learns.
    return pending.map(({ kind, clientId, pairingId, label, requestedAt }) => ({
      kind,
      clientId,
      pairingId,
      label,
      requestedAt,
    }));
  }

  /**
   * Announce that an invitation a Settings panel may be displaying changed
   * state, naming it so a panel showing a *different* code stays live.
   */
  #emitInvitation(inviteId: string, state: InvitationState, outcome?: PairingOutcome): void {
    this.#emit({
      name: 'invitation',
      inviteId,
      state,
      // Spread rather than always set: this crosses a JSON bridge, and an
      // explicit `outcome: undefined` is a key the VS Code side would drop and
      // the Tauri side would keep, leaving the two hosts sending different
      // events for the same retirement.
      ...(outcome ? { outcome } : {}),
    } satisfies InvitationEvent);
  }

  #emitQueue(): void {
    this.#emit({
      name: 'pairing-queue',
      queue: this.#queueSnapshot(),
    } satisfies PairingQueueEvent);
  }

  /**
   * Push delivery needs a live Burrow its Relay still takes: the ACL it reads
   * is the running one's.
   * **Its fetch asks again at the request**: sealing awaits, and a Burrow
   * stopped meanwhile — Nothing, a clear, a swap — sends nothing.
   */
  #pushDeps(): AlertPushDeps | null {
    const burrow = this.#burrow;
    const enrollment = this.#enrollment;
    if (!burrow || !enrollment || relayRefuses(burrow.status)) return null;
    return {
      enrollment,
      activeRecords: () => burrow.activeRecords,
      seal: (record, plaintext) => burrow.sealPushForClient(record, plaintext),
      fetch: (input, init) =>
        this.#burrow === burrow
          ? this.#fetch(input, init)
          : Promise.reject(new Error('the Burrow stopped before the request was sent')),
    };
  }
}
