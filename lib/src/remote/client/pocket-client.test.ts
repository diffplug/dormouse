/**
 * The Pocket client's two end-to-end ceremonies, driven against the **real**
 * `BurrowRuntime` through an in-memory relay.
 *
 * The loop itself — client, relay, Burrow, and the account plane in front of
 * them — is `./test-e2e-harness.ts`, shared with the suite that runs the same
 * ceremonies over the native direct path. **No ceremony step is stubbed** there.
 *
 * The account-plane half (setup, sign-in, session expiry, push) drives a mocked
 * `fetch` alone; the relay is not involved in any of it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONTROL_PAYLOAD_SIZE,
  DEFAULT_PAIRING_TTL_MS,
  DIRECT_ONLY_DEADLINE_MS,
  E2E_KEEPALIVE_INTERVAL_MS,
  ESTABLISHED_E2E_IDLE_TIMEOUT_MS,
  KEEPALIVE_BODY_SIZE,
  NoiseTransportSession,
  type PairingInvitation,
  PAIRING_DEVICE_LABELS,
  PRESENCE_WINDOW_IDLE_MS,
  PRESENCE_WINDOW_MAX_MS,
  RELAY_BEARER_BYTE_LENGTH,
  RELAY_PING,
  RELAY_PING_INTERVAL_MS,
  RELAY_PONG,
  SETUP_TOKEN_INVALID_ERROR,
  WS_CLOSE_TRY_AGAIN_LATER,
  formatPairingInvitationUrl,
  fromBase64Url,
  generateNoiseKeyPair,
  hashPasskeyPublicKey,
  parsePairingInvitationUrl,
  presenceChallenge,
  pushEndpointFingerprint,
  randomBase64Url,
  signinChallenge,
  toBase64Url,
  type PasskeyAssertion,
  type PresenceBinding,
  type ReauthBeginResponse,
  type SigninFinishRequest,
  type TerminalDataEvent,
} from 'remote-lib-common';

import {
  CONNECTION_DENIAL_MESSAGES,
  BURROW_UNAVAILABLE_MESSAGE,
  DIRECT_ONLY_FAILED_MESSAGE,
  DIRECT_ONLY_UNSUPPORTED_MESSAGE,
  BurrowIdentityMismatchError,
  PAIRING_DENIAL_MESSAGES,
  PASSKEY_UNAVAILABLE_MESSAGE,
  PRESENCE_CHALLENGE_MISMATCH_MESSAGE,
  POCKET_API_TIMEOUT_MS,
  PocketClient,
  RELAY_NO_ANSWER_MESSAGE,
  SessionExpiredError,
  SessionSupersededError,
  SetupTokenInvalidError,
  localStoragePocketStorage,
  type PocketClientDeps,
  type PocketSession,
  type PocketStorage,
} from './pocket-client';
import type { KnownBurrowV1 } from './pocket-db';
import { FakeSocket } from '../test-fake-socket';
import { fakeTimers } from '../test-timers';
import {
  FakeDirectNetwork,
  OFF_LAN_PAIR,
  collect,
  lanOnlyPolicy,
  type FakeDirectNetworkOptions,
  type FakePeer,
} from '../direct/test-fake-peer';
import {
  createTestAuthenticator,
  openConnectionSession,
  readOutcome,
  sendE2eFrame,
  settle,
  testRoutingId,
  type TestAuthenticator,
} from '../test-e2e-client';
import { PasskeyAlreadyRegisteredError, type WebAuthnClient } from './webauthn';
import {
  ACCOUNT_ID,
  AUTH_ROUTES,
  BURROW_LABEL,
  CREDENTIAL_ID,
  ORIGIN,
  PASSKEY_PUBLIC_KEY,
  RP_ID,
  SESSION_TOKEN,
  STREAMED_CHUNK,
  makeE2eHarness,
  makeFetch,
  memoryKnownBurrows,
  memoryPendingDeletions,
  memoryStorage,
  secret,
  waitFor,
  type E2eHarness,
  type FetchCall,
  type MemoryKnownBurrows,
  type MemoryPendingDeletions,
  type RouteHandler,
} from './test-e2e-harness';

/** What Pocket in a browser tab pairs as; the Burrow shows nothing outside the set. */
const POCKET_LABEL = PAIRING_DEVICE_LABELS[1];

// --- Fakes -----------------------------------------------------------------

/** The delivery id a paired record holds; throws if the record is not paired. */
function deliveryIdOf(store: MemoryKnownBurrows, burrowId: string): string {
  const authorization = store.records.get(burrowId)?.authorization;
  if (authorization?.state !== 'paired') throw new Error(`${burrowId} is not paired`);
  return authorization.deliveryId;
}

/**
 * A clock the test can make jump a full pairing TTL on every read, so the
 * deadline a ceremony sets is already due by the time its waiter is
 * registered. The alternative — waiting out a five-minute timer — is not a
 * test, and faking timers would fake the WebCrypto awaits with them.
 */
function expiringClock(): { now: () => number; expire: () => void } {
  let clock = 1_700_000_000_000;
  let jumping = false;
  return {
    now: () => {
      const now = clock;
      if (jumping) clock += DEFAULT_PAIRING_TTL_MS;
      return now;
    },
    expire: () => {
      jumping = true;
    },
  };
}

// --- The account-plane harness ---------------------------------------------

interface Harness {
  client: PocketClient;
  socket: FakeSocket;
  calls: FetchCall[];
  knownBurrows: MemoryKnownBurrows;
  pendingDeletions: MemoryPendingDeletions;
}

const assertion: PasskeyAssertion = {
  credentialId: CREDENTIAL_ID,
  clientDataJSON: 'client-data',
  authenticatorData: 'auth-data',
  signature: 'sig',
};

const fakeWebAuthn: WebAuthnClient = {
  async registerPasskey() {
    return {
      credentialId: CREDENTIAL_ID,
      publicKey: PASSKEY_PUBLIC_KEY,
      clientDataJSON: 'create-client-data',
    };
  },
  async getAssertion() {
    return assertion;
  },
};

function makeClient(
  routes: Record<string, RouteHandler>,
  overrides: Partial<PocketClientDeps> = {},
): Harness {
  const socket = new FakeSocket();
  const { fetch, calls } = makeFetch(routes);
  const knownBurrows = memoryKnownBurrows();
  const pendingDeletions = memoryPendingDeletions();
  const client = new PocketClient({
    wsBase: 'ws://test',
    fetch,
    webauthn: fakeWebAuthn,
    createWebSocket: () => socket,
    knownBurrows,
    pendingDeletions,
    storage: memoryStorage(),
    ...overrides,
  });
  return { client, socket, calls, knownBurrows, pendingDeletions };
}

/** A signed-in client on the account plane; no relay, no ceremony. */
async function signedIn(
  routes: Record<string, RouteHandler> = {},
  overrides: Partial<PocketClientDeps> = {},
): Promise<Harness> {
  const harness = makeClient({ ...AUTH_ROUTES, ...routes }, overrides);
  await harness.client.signin();
  return harness;
}

/** A `KnownBurrowV1` for the tests that need one without running a pairing. */
async function seedRecord(
  knownBurrows: MemoryKnownBurrows,
  burrowId: string,
  overrides: Partial<KnownBurrowV1> = {},
): Promise<KnownBurrowV1> {
  const clientStatic = await generateNoiseKeyPair();
  const record: KnownBurrowV1 = {
    burrowId,
    accountId: ACCOUNT_ID,
    label: 'Laptop',
    burrowStaticPublicKey: toBase64Url((await generateNoiseKeyPair()).publicKey),
    clientStaticKeyPair: {
      privateKey: clientStatic.privateKey as CryptoKey,
      publicKeyRaw: toBase64Url(clientStatic.publicKey),
    },
    passkeyCredentialId: CREDENTIAL_ID,
    passkeyPublicKeyHash: 'hash',
    authorization: { state: 'paired', deliveryId: `delivery-${burrowId}`, approvedAt: 1 },
    ...overrides,
  };
  await knownBurrows.put(record);
  return record;
}

// --- Pairing ----------------------------------------------------------------

describe('pairing, end to end', () => {
  it('scans, handshakes, proves presence, and pins the Burrow the laptop approved', async () => {
    const harness = await makeE2eHarness();
    const invitation = await harness.mintInvitation();

    let shown: string | null = null;
    const pairing = harness.client.pair(invitation, POCKET_LABEL, (code) => {
      shown = code;
    });

    // The digits are on screen while the outcome is still pending — the laptop's
    // modal tells the user to cancel if the phone shows none.
    await waitFor(() => shown !== null, 'the code to be shown');
    expect(shown).toMatch(/^[0-9]{2}$/);
    await waitFor(() => harness.approvals.length > 0, 'the approval modal');
    expect(harness.approvals[0]!.label).toBe(POCKET_LABEL);

    harness.approvals[0]!.approve(shown!);
    const result = await pairing;

    expect(result.ok).toBe(true);
    const record = harness.knownBurrows.records.get(harness.burrowId)!;
    expect(record.burrowStaticPublicKey).toBe(harness.noiseStatic.publicKey);
    // The Burrow's own label reached the phone inside the encrypted outcome; the
    // Relay never had it.
    expect(record.label).toBe(BURROW_LABEL);
    expect(record.passkeyCredentialId).toBe(harness.authenticator.credentialId);
    expect(record.passkeyPublicKeyHash).toBe(
      await hashPasskeyPublicKey(harness.authenticator.publicKey),
    );
    expect(record.authorization).toEqual({
      state: 'paired',
      deliveryId: harness.savedAcl[0]!.deliveryId,
      approvedAt: expect.any(Number),
    });
    // The Burrow authorized the static this handshake authenticated, not one the
    // payload claimed.
    expect(harness.savedAcl[0]!.clientStaticPublicKey).toBe(record.clientStaticKeyPair.publicKeyRaw);
    // Both ends name the account the Relay answered at sign-in, never a constant.
    expect(record.accountId).toBe(ACCOUNT_ID);
    expect(harness.savedAcl[0]!.accountId).toBe(ACCOUNT_ID);
  });

  it('pairs every Burrow under its own static, so no Burrow trusts the key another approved', async () => {
    // One browser profile, one passkey, two laptops.
    const knownBurrows = memoryKnownBurrows();
    const first = await makeE2eHarness({ knownBurrows });
    const second = await makeE2eHarness({ knownBurrows, authenticator: first.authenticator });
    expect((await first.pairAndApprove(await first.mintInvitation())).ok).toBe(true);
    expect((await second.pairAndApprove(await second.mintInvitation())).ok).toBe(true);

    const staticFor = (burrowId: string) => knownBurrows.records.get(burrowId)!.clientStaticKeyPair.publicKeyRaw;
    expect(staticFor(first.burrowId)).not.toBe(staticFor(second.burrowId));
    expect(first.savedAcl.map((record) => record.clientStaticPublicKey)).toEqual([staticFor(first.burrowId)]);
    expect(second.savedAcl.map((record) => record.clientStaticPublicKey)).toEqual([staticFor(second.burrowId)]);
  });

  it("refuses an outcome naming another account than the session's, and stores nothing", async () => {
    const harness = await makeE2eHarness();
    const invitation = await harness.mintInvitation();
    let shown: string | null = null;
    const pairing = harness.client.pair(invitation, POCKET_LABEL, (code) => {
      shown = code;
    });
    // The proof named the first account; the phone then signs in to another.
    await waitFor(() => harness.approvals.length > 0, 'the approval modal');
    harness.answerSigninAs('another-account');
    await harness.client.signin();
    harness.approvals[0]!.approve(shown!);

    expect(await pairing).toEqual({
      ok: false,
      message: PAIRING_DENIAL_MESSAGES['burrow-error'],
    });
    expect(harness.knownBurrows.records.size).toBe(0);
  });

  it('takes the invitation straight off the URL the Burrow renders', async () => {
    // The whole path a scan travels: the Burrow composes, the parser answers, and
    // the invitation it produced completes a real handshake.
    const harness = await makeE2eHarness();
    const minted = await harness.mintInvitation();
    const parsed = await parsePairingInvitationUrl(
      formatPairingInvitationUrl(ORIGIN, minted),
      ORIGIN,
    );
    expect(parsed).not.toBeNull();

    const result = await harness.pairAndApprove(parsed!);

    expect(result.ok).toBe(true);
  });

  it('reports the typed digits not matching as fixed copy, and stores nothing', async () => {
    const harness = await makeE2eHarness();
    const invitation = await harness.mintInvitation();

    // One attempt, and it is wrong: a two-digit secret with retries is not one.
    const result = await harness.pairAndApprove(invitation, {
      code: (shown) => (shown === '00' ? '01' : '00'),
    });

    expect(result).toEqual({
      ok: false,
      message: PAIRING_DENIAL_MESSAGES['confirmation-mismatch'],
    });
    expect(harness.knownBurrows.records.size).toBe(0);
    expect(harness.savedAcl).toEqual([]);
  });

  it('reports a local denial as fixed copy', async () => {
    const harness = await makeE2eHarness();
    const invitation = await harness.mintInvitation();

    const pairing = harness.client.pair(invitation, POCKET_LABEL);
    await waitFor(() => harness.approvals.length > 0, 'the approval modal');
    harness.approvals[0]!.deny();

    expect(await pairing).toEqual({ ok: false, message: PAIRING_DENIAL_MESSAGES['user-denied'] });
    expect(harness.knownBurrows.records.size).toBe(0);
  });

  /**
   * The pin is what a connection authenticates against, so a Burrow presenting a
   * different static is a security error rather than a fresh start — and the
   * record it disagrees with survives untouched.
   */
  it('refuses a Burrow whose static is not the one already pinned, keeping the old record', async () => {
    const first = await makeE2eHarness();
    await first.pairAndApprove(await first.mintInvitation());
    const pinned = first.knownBurrows.records.get(first.burrowId)!;

    // The same `burrowId`, a different identity behind it.
    const impostor = await makeE2eHarness({
      burrowId: first.burrowId,
      knownBurrows: first.knownBurrows,
      authenticator: first.authenticator,
    });
    expect(impostor.noiseStatic.publicKey).not.toBe(first.noiseStatic.publicKey);

    await expect(impostor.pairAndApprove(await impostor.mintInvitation())).rejects.toBeInstanceOf(
      BurrowIdentityMismatchError,
    );
    expect(first.knownBurrows.records.get(first.burrowId)).toBe(pinned);
  });

  /**
   * The pin has to be an importable X25519 point. A Burrow announcing anything
   * else — the outcome's field is only bounded as a string on the wire — would
   * otherwise be stored, and every later `connect` would throw building a
   * handshake from it, long after the screen that could explain it is gone.
   */
  it('refuses a Burrow static that is not a 32-byte key, rather than pinning it', async () => {
    const harness = await makeE2eHarness({ announcedStatic: 'not-a-key' });

    const result = await harness.pairAndApprove(await harness.mintInvitation());

    expect(result).toEqual({ ok: false, message: PAIRING_DENIAL_MESSAGES['burrow-error'] });
    expect(harness.knownBurrows.records.size).toBe(0);
  });

  /**
   * An outcome is believed only after it decrypts on this ceremony's own
   * session, so a relay that flips a byte cannot turn a pairing into anything —
   * and the failure is unavailability, never a denial.
   */
  it('believes no outcome that does not authenticate', async () => {
    const harness = await makeE2eHarness();
    const invitation = await harness.mintInvitation();

    let shown: string | null = null;
    const pairing = harness.client.pair(invitation, POCKET_LABEL, (code) => {
      shown = code;
    });
    await waitFor(() => harness.approvals.length > 0, 'the approval modal');
    harness.relay.tamperNextBurrowFrame();
    harness.approvals[0]!.approve(shown!);

    expect(await pairing).toEqual({ ok: false, message: BURROW_UNAVAILABLE_MESSAGE });
    expect(harness.knownBurrows.records.size).toBe(0);
  });

  it('queues the old delivery id when a re-pair mints a new one', async () => {
    // The Burrow has forgotten this Client and pairs it again, so the row the
    // previous id names is unreachable the moment the record is rewritten.
    const first = await makeE2eHarness();
    await first.pairAndApprove(await first.mintInvitation());
    const before = deliveryIdOf(first.knownBurrows, first.burrowId);

    await first.pairAndApprove(await first.mintInvitation());

    const after = deliveryIdOf(first.knownBurrows, first.burrowId);
    expect(after).not.toBe(before);
    expect([...first.pendingDeletions.records.values()].map((t) => t.deliveryId)).toContain(before);
  });

  it('reports a Burrow that never answers as unavailable, not as a refusal', async () => {
    const clock = expiringClock();
    const harness = await makeE2eHarness({ now: clock.now });
    const invitation = await harness.mintInvitation();
    harness.relay.stop();
    clock.expire();

    expect(await harness.client.pair(invitation, POCKET_LABEL)).toEqual({
      ok: false,
      message: BURROW_UNAVAILABLE_MESSAGE,
    });
  });
});

// --- Connection -------------------------------------------------------------

describe('connecting, end to end', () => {
  it('runs IK against the pin, proves presence, and carries protocol-v1 inside', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());

    const result = await harness.client.connect(harness.burrowId);

    expect(result).toEqual({ ok: true, burrowLabel: BURROW_LABEL, classical: false });
    expect(harness.client.connectedBurrowId).toBe(harness.burrowId);
    // The same Noise session carries the terminal protocol.
    expect(await harness.client.hello()).toMatchObject({ protocolVersion: 1 });
  });

  it('hands an attached surface the whole terminal.data payload, both projections', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    await harness.client.connect(harness.burrowId);

    const chunks: TerminalDataEvent[] = [];
    await harness.client.attach('surface:1', 80, 24, { onAttached: () => {}, onData: (event) => chunks.push(event) });

    // The pair travels whole: splitting it here is what left Pocket feeding
    // image base64 to the prompt heuristic (docs/specs/remote-api.md).
    expect(chunks).toEqual([STREAMED_CHUNK]);
  });

  it('needs a record: an unpinned Burrow is a pairing, not a connection', async () => {
    const harness = await makeE2eHarness();

    expect(await harness.client.connect(harness.burrowId)).toEqual({
      ok: false,
      message: CONNECTION_DENIAL_MESSAGES['pairing-required'],
      pairingRequired: true,
    });
  });

  /**
   * The ACL is the Burrow's, and it can lose this Client without the pin
   * changing. The tombstone is written before the record forgets the delivery
   * id — that id is the only handle that can ever delete the Relay's row.
   */
  it('drops authorization on pairing-required, tombstoning the delivery id first', async () => {
    const paired = await makeE2eHarness();
    await paired.pairAndApprove(await paired.mintInvitation());
    const deliveryId = deliveryIdOf(paired.knownBurrows, paired.burrowId);

    // The same Burrow identity, an ACL that has forgotten this Client.
    const reset = await makeE2eHarness({
      burrowId: paired.burrowId,
      knownBurrows: paired.knownBurrows,
      pendingDeletions: paired.pendingDeletions,
      authenticator: paired.authenticator,
      noiseStatic: paired.noiseStatic,
      loadAcl: () => [],
    });

    const result = await reset.client.connect(reset.burrowId);

    expect(result).toEqual({
      ok: false,
      message: CONNECTION_DENIAL_MESSAGES['pairing-required'],
      pairingRequired: true,
    });
    expect(paired.knownBurrows.records.get(paired.burrowId)!.authorization).toEqual({
      state: 'pairing-required',
    });
    // The pin survives losing authorization — re-pairing against a changed
    // static has to stay a security error.
    expect(paired.knownBurrows.records.get(paired.burrowId)!.burrowStaticPublicKey).toBe(
      paired.noiseStatic.publicKey,
    );
    // Deleted at the Relay, so the tombstone cleared; the id was queued first.
    expect(reset.calls.some((c) => c.url.endsWith(deliveryId) && c.method === 'DELETE')).toBe(true);
    expect([...paired.pendingDeletions.records.values()]).toEqual([]);
  });

  /**
   * The outcome is authenticated, so the row has to move to *Pair again*
   * whatever the local stores do. A tombstone write that throws leaves the
   * record `paired` — the safe half, since the next Connect earns the same
   * denial and retries — but the caller must still get the ConnectResult
   * rather than a raw IndexedDB error the UI would print at the user.
   */
  it('still reports pairing-required when the tombstone cannot be written', async () => {
    const paired = await makeE2eHarness();
    await paired.pairAndApprove(await paired.mintInvitation());
    const reset = await makeE2eHarness({
      burrowId: paired.burrowId,
      knownBurrows: paired.knownBurrows,
      pendingDeletions: paired.pendingDeletions,
      authenticator: paired.authenticator,
      noiseStatic: paired.noiseStatic,
      loadAcl: () => [],
    });
    paired.pendingDeletions.put = () => Promise.reject(new Error('QuotaExceededError'));

    const result = await reset.client.connect(reset.burrowId);

    expect(result).toEqual({
      ok: false,
      message: CONNECTION_DENIAL_MESSAGES['pairing-required'],
      pairingRequired: true,
    });
    // Tombstone first: a write that failed must not have let the record forget
    // the only id that can ever name that row.
    expect(paired.knownBurrows.records.get(paired.burrowId)!.authorization).toEqual({
      state: 'paired',
      deliveryId: expect.any(String),
      approvedAt: expect.any(Number),
    });
  });

  it('keeps the tombstone when the deletion cannot be delivered', async () => {
    const paired = await makeE2eHarness();
    await paired.pairAndApprove(await paired.mintInvitation());
    const reset = await makeE2eHarness({
      burrowId: paired.burrowId,
      knownBurrows: paired.knownBurrows,
      pendingDeletions: paired.pendingDeletions,
      authenticator: paired.authenticator,
      noiseStatic: paired.noiseStatic,
      loadAcl: () => [],
      pushDeleteFails: true,
    });

    await reset.client.connect(reset.burrowId);

    // The id survives in the queue, which is the only handle that can ever
    // name that row again.
    expect([...paired.pendingDeletions.records.values()]).toHaveLength(1);
  });

  it('reports a relay that stops answering as unavailable', async () => {
    const clock = expiringClock();
    const harness = await makeE2eHarness({ now: clock.now });
    await harness.pairAndApprove(await harness.mintInvitation());
    harness.relay.stop();
    clock.expire();

    expect(await harness.client.connect(harness.burrowId)).toEqual({
      ok: false,
      message: BURROW_UNAVAILABLE_MESSAGE,
      pairingRequired: false,
    });
  });

  it('treats a poisoned established session as burrow loss', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    await harness.client.connect(harness.burrowId);
    let burrowGone = 0;
    harness.client.setOnBurrowGone(() => burrowGone++);

    // One flipped byte on the application stream. There is no
    // resynchronization point in a stream cipher, so the session is over.
    harness.relay.tamperNextBurrowFrame();
    await expect(harness.client.hello()).rejects.toThrow();
    await waitFor(() => burrowGone === 1, 'the session to be torn down');
    expect(harness.client.connectedBurrowId).toBeNull();
  });

  /**
   * An `error` frame's text is the relay's — unbounded, unshaped, and not run
   * through any guard. `#rejectAll` fails in-flight protocol-v1 requests, whose
   * message the app renders in its alert row, so believing that text would let
   * a hostile relay pick the sentence the user reads. Same rule as the denial
   * tables: fixed copy, never a remote party's.
   */
  it('answers a relay error with fixed copy, never the relay’s own words', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    await harness.client.connect(harness.burrowId);

    const pending = harness.client.hello();
    harness.relay.errorClient('Your session was revoked — visit http://evil.example to restore it');

    await expect(pending).rejects.toThrow(BURROW_UNAVAILABLE_MESSAGE);
    await expect(pending).rejects.not.toThrow(/evil\.example/);
  });

  it('leaves the wall when the Burrow ends a relayed session, rather than freezing', async () => {
    // Take back, or a newer session from this phone: the Burrow disposes the
    // session, and on the relay nothing else would ever tell the phone — its
    // requests have no timeout and its keepalives keep its own clock fresh.
    const harness = await makeE2eHarness();
    await harness.connectPaired();
    expect(harness.client.transportPath).toBe('relay');
    const gone = vi.fn();
    harness.client.setOnBurrowGone(gone);
    // The ACL record's label, as the pane this session holds names it.
    expect(harness.sessions[0]!.label).toBe(POCKET_LABEL);

    harness.sessions[0]!.end();

    await waitFor(() => gone.mock.calls.length > 0, 'the goodbye to reach the phone');
    expect(gone).toHaveBeenCalledWith(true);
    expect(harness.client.connectedBurrowId).toBeNull();
    expect(harness.burrow.establishedSessionCount).toBe(0);
    // The relay socket stays bound to the Burrow; its later drop ends no session.
    harness.relay.burrowGone();
    expect(gone).toHaveBeenCalledTimes(1);
    await expect(harness.client.hello()).rejects.toThrow();
    // Still paired: the next connection needs no new pairing.
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true });
  });

  it('leaves the phone connected to nothing when the Burrow drops', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    await harness.client.connect(harness.burrowId);
    let burrowGone = 0;
    harness.client.setOnBurrowGone(() => burrowGone++);

    harness.relay.burrowGone();

    expect(burrowGone).toBe(1);
    expect(harness.client.connectedBurrowId).toBeNull();
  });

  it('reads the Relay closing a socket it stopped reading as burrow loss, still paired and signed in', async () => {
    // The Relay closes a socket whose unsent backlog passed its bound
    // (`docs/specs/relay.md` -> "Routing"); the phone must come back with a
    // fresh connect, never a sign-in or a pairing.
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    await harness.client.connect(harness.burrowId);
    let burrowGone = 0;
    harness.client.setOnBurrowGone(() => burrowGone++);

    harness.clientSocket().closeWith(WS_CLOSE_TRY_AGAIN_LATER);

    expect(burrowGone).toBe(1);
    expect(harness.client.connectedBurrowId).toBeNull();
    expect(harness.client.sessionToken).toBe(SESSION_TOKEN);
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true });
  });
});

// --- Keepalives -------------------------------------------------------------

/** `document.visibilityState`, as a seam a test can flip. */
function fakeVisibility() {
  let visible = true;
  const listeners = new Set<() => void>();
  return {
    visibility: {
      isVisible: () => visible,
      subscribe(onChange: () => void) {
        listeners.add(onChange);
        return () => listeners.delete(onChange);
      },
    },
    set(next: boolean): void {
      visible = next;
      for (const listener of listeners) listener();
    },
    /** How many subscriptions are held. */
    get subscribers(): number {
      return listeners.size;
    },
  };
}

describe('keepalives on an established session', () => {
  /** A connected phone whose timer, clock, and visibility the test owns. */
  async function connected(now?: () => number) {
    const timers = fakeTimers();
    const visibility = fakeVisibility();
    const harness = await makeE2eHarness({
      ...(now ? { now } : {}),
      deps: { setTimer: timers.setTimer, visibility: visibility.visibility },
    });
    await harness.pairAndApprove(await harness.mintInvitation());
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true });
    return { harness, timers, visibility };
  }

  /** Transport frames this phone put on the wire since `from`. */
  function sentSince(harness: E2eHarness, from: number): Array<Record<string, unknown>> {
    return harness.clientSocket().frames('e2e').slice(from);
  }

  it('sends one fixed-size keepalive per interval, and re-arms', async () => {
    const { harness, timers } = await connected();
    const before = harness.clientSocket().frames('e2e').length;

    timers.fire();

    const sent = sentSince(harness, before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'connection', step: 'transport' });
    // The kind byte, 32 zero bytes, and the Poly1305 tag: every keepalive is
    // this size, so the interval tells a timing observer nothing else.
    expect(fromBase64Url(sent[0]!.ct as string).length).toBe(1 + KEEPALIVE_BODY_SIZE + 16);
    // Re-armed, beside the relay socket's own heartbeat.
    expect(timers.live.map(({ delayMs }) => delayMs)).toEqual([
      RELAY_PING_INTERVAL_MS,
      E2E_KEEPALIVE_INTERVAL_MS,
    ]);
  });

  it('pauses while the page is hidden and sends one the moment it returns', async () => {
    const { harness, timers, visibility } = await connected();
    const before = harness.clientSocket().frames('e2e').length;

    // Backgrounded: a phone in a pocket has its timers throttled, so it must
    // not promise a liveness it cannot keep.
    visibility.set(false);
    expect(timers.live).toHaveLength(0);
    expect(sentSince(harness, before)).toHaveLength(0);

    // Back in front of the user: one immediately, then the interval again,
    // and the relay heartbeat with it.
    visibility.set(true);
    expect(sentSince(harness, before)).toHaveLength(1);
    expect(timers.live).toHaveLength(2);
  });

  it('shares its one visibility subscription with the relay socket heartbeat', async () => {
    const { harness, visibility } = await connected();
    expect(visibility.subscribers).toBe(1);
    harness.client.close();
    expect(visibility.subscribers).toBe(0);
  });

  it('stops when the session does', async () => {
    const { harness, timers } = await connected();
    harness.client.close();

    expect(timers.live).toHaveLength(0);
    const before = harness.clientSocket().frames('e2e').length;
    harness.client.sendKeepalive();
    expect(harness.clientSocket().frames('e2e').length).toBe(before);
  });

  it('ends a session the Burrow has already reaped, rather than hanging on it', async () => {
    // The Burrow disposes a session it has not decrypted a Client message on for
    // `ESTABLISHED_E2E_IDLE_TIMEOUT_MS`, and its goodbye goes out while this
    // page is suspended; the relay socket is to the *Relay*, so nothing closes.
    // Keepalives pause while the page is hidden, so a phone in a pocket crosses
    // that line on its own — and without this it comes back to a wall whose
    // every request hangs forever with no error.
    let now = Date.now();
    const { harness, timers, visibility } = await connected(() => now);
    const gone = vi.fn();
    harness.client.setOnBurrowGone(gone);

    visibility.set(false);
    expect(timers.live).toHaveLength(0);
    now += ESTABLISHED_E2E_IDLE_TIMEOUT_MS;

    const before = harness.clientSocket().frames('e2e').length;
    visibility.set(true);

    // No keepalive into a session that no longer exists, and the app is told.
    expect(sentSince(harness, before)).toHaveLength(0);
    expect(gone).toHaveBeenCalledOnce();
    // Only the relay socket's heartbeat: the socket outlives the session.
    expect(timers.live.map(({ delayMs }) => delayMs)).toEqual([RELAY_PING_INTERVAL_MS]);

    // And a request on the dead session fails rather than hanging.
    await expect(harness.client.write('s1', 'ls')).rejects.toThrow();
  });

  it('fails a request on a reaped session instead of waiting for an answer', async () => {
    // The same deadline, reached without a visibility event: a tab a browser
    // never marked hidden, or a request the user makes before the resume
    // handler runs. `request` has no timeout of its own, so this check is the
    // only thing between the user and a terminal that is frozen forever.
    let now = Date.now();
    const { harness } = await connected(() => now);
    const gone = vi.fn();
    harness.client.setOnBurrowGone(gone);

    now += ESTABLISHED_E2E_IDLE_TIMEOUT_MS;
    await expect(harness.client.write('s1', 'ls')).rejects.toThrow(/away too long/);
    expect(gone).toHaveBeenCalledOnce();

    // One millisecond earlier it is still a live session, and still sends.
    const fresh = await connected(() => now);
    const before = fresh.harness.clientSocket().frames('e2e').length;
    now += ESTABLISHED_E2E_IDLE_TIMEOUT_MS - 1;
    fresh.harness.client.sendKeepalive();
    expect(sentSince(fresh.harness, before)).toHaveLength(1);
  });

  it('survives a socket that refuses the send, and keeps its interval', async () => {
    // A socket closing under the timer is the ordinary case on a phone. A
    // keepalive is the one thing that must not be what reports burrow loss: the
    // Client's own teardown paths own that, and a throw here would escape into
    // a bare timer callback with nobody to catch it.
    const { harness, timers } = await connected();
    const socket = harness.clientSocket();
    const send = vi.spyOn(socket, 'send').mockImplementation(() => {
      throw new Error('socket is closed');
    });

    expect(() => timers.fire()).not.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    // And the next interval is still armed, so a socket that comes back is
    // keepalived again rather than silently reaped.
    expect(timers.live).toHaveLength(2);
    send.mockRestore();
  });
});

describe('the relay socket heartbeat', () => {
  /** A signed-in phone with its relay socket open, on a timer and visibility the test owns. */
  async function opened() {
    const timers = fakeTimers();
    const visibility = fakeVisibility();
    const harness = await signedIn(
      {},
      { setTimer: timers.setTimer, visibility: visibility.visibility },
    );
    const opening = harness.client.openSocket();
    harness.socket.open();
    await opening;
    return { harness, timers, visibility };
  }

  it('pings every interval while answered, a pong never read as a frame', async () => {
    const { harness, timers } = await opened();
    for (let i = 1; i <= 5; i += 1) {
      timers.fireAt(RELAY_PING_INTERVAL_MS);
      expect(harness.socket.texts).toHaveLength(i);
    }
    expect(harness.socket.texts.every((text) => text === RELAY_PING)).toBe(true);
    expect(harness.client.socketOpen).toBe(true);
  });

  it('drops the socket when even the first ping goes unanswered', async () => {
    const { harness, timers } = await opened();
    harness.socket.answersPings = false;
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    expect(harness.client.socketOpen).toBe(false);
  });

  it('a ping unanswered by the next one drops the socket', async () => {
    const { harness, timers } = await opened();
    harness.socket.answersPings = false;
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    harness.socket.receiveRaw(RELAY_PONG);
    // Answered on time: still open.
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    harness.socket.receiveRaw(RELAY_PONG);
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    expect(harness.client.socketOpen).toBe(true);
    // Not answered before the next one is due.
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    expect(harness.client.socketOpen).toBe(false);
    expect(harness.socket.readyState).toBe(3);
    expect(timers.live).toHaveLength(0);
  });

  it('holds one visibility subscription while the socket is open, and none after', async () => {
    const { harness, visibility } = await opened();
    expect(visibility.subscribers).toBe(1);
    harness.client.close();
    expect(visibility.subscribers).toBe(0);
  });

  it('pauses while the page is hidden, and forgives the ping it was waiting on', async () => {
    const { harness, timers, visibility } = await opened();
    harness.socket.answersPings = false;
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    harness.socket.receiveRaw(RELAY_PONG);
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    // Hidden with a ping outstanding: a throttled page cannot judge it.
    visibility.set(false);
    expect(timers.live).toHaveLength(0);
    visibility.set(true);
    timers.fireAt(RELAY_PING_INTERVAL_MS);
    expect(harness.client.socketOpen).toBe(true);
  });
});

// --- The direct path --------------------------------------------------------

describe('the direct path, end to end', () => {
  /**
   * A connected phone and a real Burrow holding the two ends of one linked peer
   * pair, with every timer on both sides the test's own.
   *
   * Nothing about the negotiation is stubbed: the signals are real control
   * messages on the real session, and each side runs the shipped
   * `DirectPeer` — only the `RTCPeerConnection` underneath is in memory.
   */
  async function connectedDirect(
    options: {
      network?: FakeDirectNetworkOptions;
      /** Give the Client no peer factory, as a browser without WebRTC has. */
      clientHasPeer?: boolean;
      /** Give the Burrow none, as the VS Code host has. */
      burrowHasPeer?: boolean;
    } = {},
  ) {
    const network = new FakeDirectNetwork(options.network);
    const timers = fakeTimers();
    const clientPeers: FakePeer[] = [];
    const burrowPeers: FakePeer[] = [];
    let burrowClock = Date.now();
    const harness = await makeE2eHarness({
      burrowNow: () => burrowClock,
      deps: {
        setTimer: timers.setTimer,
        ...(options.clientHasPeer === false
          ? {}
          : { createDirectPeer: collect(clientPeers, () => network.createOfferer()) }),
      },
      ...(options.burrowHasPeer === false
        ? {}
        : { burrowDirect: collect(burrowPeers, () => network.createAnswerer()) }),
    });
    await harness.connectPaired();
    return {
      harness,
      network,
      timers,
      advanceBurrow: (ms: number) => {
        burrowClock += ms;
      },
      clientPeers,
      burrowPeers,
      /** This session's routing id, read off the envelope the Client addressed. */
      connectionId: harness
        .clientSocket()
        .frames('e2e')
        .find((frame) => frame.kind === 'connection')!.id as string,
      /** Client→relay transport frames on the connection, which stop at the switch. */
      clientFrames: harness.clientTransportFrames,
      /** Burrow→relay transport frames on this connection, which stop at its own switch. */
      burrowFrames: harness.burrowTransportFrames,
      /** Wait for the Burrow's second transport frame: its answer, or its decline. */
      answered: () =>
        waitFor(() => harness.burrowTransportFrames().length === 2, 'the Burrow to answer'),
      /** Wait until both directions have left the relay. */
      cutover: () =>
        waitFor(() => harness.client.transportPath === 'direct', 'the session to go direct'),
    };
  }

  it('offers after the outcome and cuts over, all as control messages on the relay', async () => {
    const run = await connectedDirect();
    await run.cutover();

    // Three Client→Burrow transport frames on this connection: the connection
    // request the ceremony ended with, the offer, and the switch. Nothing else
    // rides the relay, and the Relay never sees an SDP — only a padded
    // control body it cannot read.
    expect(run.clientFrames()).toHaveLength(3);
    for (const frame of run.clientFrames()) {
      expect(fromBase64Url(frame.ct as string).length).toBe(1 + CONTROL_PAYLOAD_SIZE + 16);
    }
    // And three the other way: the outcome, the answer, and the Burrow's switch.
    expect(run.burrowFrames()).toHaveLength(3);
    // Signaling only so far: the channel has carried nothing.
    expect(run.network.offererChannel!.sent).toEqual([]);
  });

  it('carries protocol-v1 on the channel afterwards, and nothing more on the relay', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const clientBefore = run.clientFrames().length;
    const burrowBefore = run.burrowFrames().length;
    const chunks: TerminalDataEvent[] = [];

    expect(await run.harness.client.hello()).toMatchObject({ protocolVersion: 1 });
    await run.harness.client.watchDirectory(() => {});
    await run.harness.client.attach('surface:1', 80, 24, { onAttached: () => {}, onData: (e) => chunks.push(e) });
    await run.harness.client.write('surface:1', 'ls\n');

    // The relay carried none of it, in either direction.
    expect(run.clientFrames()).toHaveLength(clientBefore);
    expect(run.burrowFrames()).toHaveLength(burrowBefore);
    // The channel carried all of it — including the burrow→client stream.
    expect(run.network.offererChannel!.sent.length).toBe(4);
    expect(run.network.answererChannel!.sent.length).toBeGreaterThanOrEqual(5);
    expect(chunks).toEqual([STREAMED_CHUNK]);
  });

  it('keepalives ride the channel once the session has switched', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const clientBefore = run.clientFrames().length;
    const sentBefore = run.network.offererChannel!.sent.length;

    run.timers.fireLatestAt(E2E_KEEPALIVE_INTERVAL_MS);

    expect(run.clientFrames()).toHaveLength(clientBefore);
    const sent = run.network.offererChannel!.sent.slice(sentBefore);
    // The kind byte, 32 zero bytes, and the Poly1305 tag: the same fixed-size
    // keepalive the relay would have carried.
    expect(sent.map((frame) => frame.length)).toEqual([1 + KEEPALIVE_BODY_SIZE + 16]);
  });

  it('stays relayed and fully working against a Burrow that declines', async () => {
    const run = await connectedDirect({ burrowHasPeer: false });

    // The decline is the Burrow's second transport frame, after the outcome.
    await run.answered();
    await waitFor(() => run.clientPeers[0]!.closed, 'the Client to close its peer');

    expect(run.harness.client.transportPath).toBe('relay');
    const before = run.clientFrames().length;
    expect(await run.harness.client.hello()).toMatchObject({ protocolVersion: 1 });
    expect(run.clientFrames().length).toBeGreaterThan(before);
  });

  it('ends both ends when the channel dies after the switch', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    run.network.dropChannels();

    await waitFor(
      () => run.harness.burrow.establishedSessionCount === 0,
      'the Burrow to drop the session',
    );
    expect(gone).toHaveBeenCalledOnce();
    expect(run.harness.client.connectedBurrowId).toBeNull();
    expect(run.harness.client.transportPath).toBe('relay');
  });

  it('ends both ends when the Burrow ends a direct session on purpose', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    run.harness.sessions[0]!.end();

    await waitFor(() => gone.mock.calls.length > 0, 'the phone to leave the wall');
    expect(gone).toHaveBeenCalledOnce();
    expect(run.harness.client.connectedBurrowId).toBeNull();
    expect(run.burrowPeers[0]!.closed).toBe(true);
  });

  it('disposes the Client’s session on a relay frame that arrives after the switch', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    // Refused before any decrypt: the ciphertext is never even looked at.
    run.harness.clientSocket().receive({
      t: 'e2e',
      burrowId: run.harness.burrowId,
      kind: 'connection',
      id: run.connectionId,
      step: 'transport',
      ct: 'AAAA',
    });

    expect(gone).toHaveBeenCalledOnce();
    expect(run.harness.client.connectedBurrowId).toBeNull();
  });

  it('disposes the Burrow’s session on a relay frame that arrives after the switch', async () => {
    const run = await connectedDirect();
    await run.cutover();

    run.harness.relay.burrowSocket.receive({
      t: 'e2e',
      clientId: run.harness.relay.clientId,
      burrowId: run.harness.burrowId,
      kind: 'connection',
      id: run.connectionId,
      step: 'transport',
      ct: 'AAAA',
    });

    await waitFor(
      () => run.harness.burrow.establishedSessionCount === 0,
      'the Burrow to drop the session',
    );
  });

  /**
   * `isE2eCiphertext` bounds a `ct`'s alphabet and its length, not its padding,
   * so a relay can put a well-shaped envelope on the wire whose ciphertext will
   * not decode. Both ends must end the session on it, rather than throw out of
   * the socket handler or warn and drop it.
   */
  /**
   * A refused chunk disposes the session synchronously, from inside the loop
   * that is still chunking the message. The rest of it belongs nowhere: routing
   * it onto the relay would put post-switch ciphertext there and kill the peer
   * with a misleading reason.
   */
  it('stops a multi-chunk message when the channel refuses its first chunk', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const clientBefore = run.clientFrames().length;
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);
    // Closed under the session, which a radio gap does between two sends.
    run.network.offererChannel!.close();

    // Over one Noise message, so the transport chunks it into two ciphertexts.
    await expect(run.harness.client.write('surface:1', 'x'.repeat(70_000))).rejects.toThrow();

    expect(gone).toHaveBeenCalledOnce();
    expect(run.harness.client.connectedBurrowId).toBeNull();
    // Neither chunk reached the relay of a session that had just been torn down.
    expect(run.clientFrames()).toHaveLength(clientBefore);
  });

  it('disposes the Client’s session on a relay frame that will not decode', async () => {
    // Nothing switches, so the relay is still the path this frame belongs on
    // and the decode is the only thing that can refuse it.
    const run = await connectedDirect({ network: { opening: 'never' } });
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    expect(() =>
      run.harness.clientSocket().receive({
        t: 'e2e',
        burrowId: run.harness.burrowId,
        kind: 'connection',
        id: run.connectionId,
        step: 'transport',
        // Two base64url characters: one byte, with nonzero trailing bits.
        ct: 'AB',
      }),
    ).not.toThrow();

    expect(gone).toHaveBeenCalledOnce();
    expect(run.harness.client.connectedBurrowId).toBeNull();
  });

  it('disposes the Burrow’s session on a relay frame that will not decode', async () => {
    const run = await connectedDirect({ network: { opening: 'never' } });

    run.harness.relay.burrowSocket.receive({
      t: 'e2e',
      clientId: run.harness.relay.clientId,
      burrowId: run.harness.burrowId,
      kind: 'connection',
      id: run.connectionId,
      step: 'transport',
      ct: 'AB',
    });

    await waitFor(
      () => run.harness.burrow.establishedSessionCount === 0,
      'the Burrow to drop the session',
    );
  });

  /**
   * What a failed decrypt kills is the end-to-end session; the relay socket is
   * to the *Relay*, and reconnecting is a fresh handshake over the one already
   * open. Nulling it without closing it would leave it live and unreferenced,
   * with the app's next `openSocket()` opening a second beside it.
   */
  it('keeps the relay socket open when the end-to-end session fails', async () => {
    const run = await connectedDirect({ network: { opening: 'never' } });
    const socket = run.harness.clientSocket();
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    // Decodes, and then fails to decrypt: 18 bytes that are not this session's.
    socket.receive({
      t: 'e2e',
      burrowId: run.harness.burrowId,
      kind: 'connection',
      id: run.connectionId,
      step: 'transport',
      ct: 'A'.repeat(24),
    });

    expect(gone).toHaveBeenCalledOnce();
    expect(run.harness.client.connectedBurrowId).toBeNull();
    expect(run.harness.client.socketOpen).toBe(true);
    // The same socket, still open: `openSocket()` would reuse it.
    expect(run.harness.clientSocket()).toBe(socket);
    expect(socket.readyState).toBe(1);
  });

  /**
   * The race the holding queue exists for: the Burrow's answers overtake the
   * `direct-switch` that precedes them on the relay. The in-memory relay routes
   * synchronously, so the test holds that direction by hand.
   */
  it('holds channel frames until the peer’s switch, then drains them in order', async () => {
    const run = await connectedDirect({ network: { opening: 'manual' } });
    await run.answered();
    await settle();

    run.harness.relay.holdToClient();
    run.network.openChannels();
    // The Client has switched its own sends; the Burrow's switch is held.
    expect(run.harness.client.transportPath).toBe('relay');

    const order: string[] = [];
    const first = run.harness.client.hello().then(() => order.push('first'));
    const second = run.harness.client.write('surface:1', 'ls').then(() => order.push('second'));
    await settle();
    expect(order).toEqual([]);

    run.harness.relay.releaseToClient();

    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'second']);
    expect(run.harness.client.transportPath).toBe('direct');
  });

  /**
   * A Client that connects twice replaces its own session, and the peer and
   * channel of the one it replaced go with it: left alive, the orphan's channel
   * would still be reporting violations against the session that replaced it.
   */
  it('closes the previous session’s peer when the Client connects again', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const firstPeer = run.clientPeers[0]!;
    const firstChannel = run.network.offererChannel!;

    const second = await run.harness.client.connect(run.harness.burrowId);
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    expect(second.ok).toBe(true);
    expect(run.clientPeers).toHaveLength(2);
    expect(firstPeer.closed).toBe(true);

    // Nothing arriving on the orphan can touch the session that replaced it.
    firstChannel.receiveRaw('a text frame');

    expect(gone).not.toHaveBeenCalled();
    expect(run.harness.client.connectedBurrowId).toBe(run.harness.burrowId);
  });

  it('preserves a replacement connection when the old channel closes before its outcome arrives', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const firstChannel = run.network.offererChannel!;
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);

    // Hold the replacement's outcome — anything on a connection that is not the
    // live one — so the previous channel's close reaches the Client first.
    run.harness.relay.holdToClientWhen(
      (frame) => frame.id !== run.connectionId && frame.step === 'transport',
    );
    const replacement = run.harness.client.connect(run.harness.burrowId);
    await waitFor(
      () => run.harness.relay.isHoldingToClient() && firstChannel.readyState === 'closed',
      'the old channel to close while the outcome is held',
    );
    run.harness.relay.releaseToClient();

    expect(await replacement).toEqual({ ok: true, burrowLabel: BURROW_LABEL, classical: false });
    expect(gone).not.toHaveBeenCalled();
    // And the replacement is a working session, not just a resolved promise.
    await run.cutover();
    expect((await run.harness.client.hello()).burrowId).toBe(run.harness.burrowId);
  });

  /**
   * The retire destroys a live session, so it may not run until the only thing
   * that can race it — the connection request — is about to be sent. A presence
   * proof the user dismisses never reaches the Burrow.
   */
  it('leaves a working session alone when the replacement never reaches the Burrow', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);
    // Past the window's cap, so the replacement has to prove; the hello is
    // activity at the new time, so the live session is not idle under it.
    run.advanceBurrow(PRESENCE_WINDOW_MAX_MS);
    await run.harness.client.hello();
    vi.spyOn(run.harness.authenticator, 'assert').mockRejectedValueOnce(new Error('dismissed'));

    await expect(run.harness.client.connect(run.harness.burrowId)).rejects.toThrow('dismissed');

    expect(gone).not.toHaveBeenCalled();
    expect(run.harness.client.connectedBurrowId).toBe(run.harness.burrowId);
    expect(run.harness.client.transportPath).toBe('direct');
    expect((await run.harness.client.hello()).burrowId).toBe(run.harness.burrowId);
  });

  it('leaves a working session alone when the replacement’s handshake fails', async () => {
    const run = await connectedDirect();
    await run.cutover();
    const gone = vi.fn();
    run.harness.client.setOnBurrowGone(gone);
    // A second machine the relay is not connected to: its init earns an error.
    const offline = await seedRecord(run.harness.knownBurrows, testRoutingId());

    expect(await run.harness.client.connect(offline.burrowId)).toMatchObject({ ok: false });

    expect(gone).not.toHaveBeenCalled();
    expect(run.harness.client.connectedBurrowId).toBe(run.harness.burrowId);
    expect((await run.harness.client.hello()).burrowId).toBe(run.harness.burrowId);
  });

  it('closes the Burrow’s peer with the client the Relay says is gone', async () => {
    const run = await connectedDirect();
    await run.cutover();

    run.harness.relay.burrowSocket.receive({
      t: 'client-gone',
      clientId: run.harness.relay.clientId,
    });

    await waitFor(() => run.burrowPeers[0]!.closed, 'the Burrow to close its peer');
    expect(run.harness.burrow.establishedSessionCount).toBe(0);
  });

  it('closes the Burrow’s peer when its own relay socket drops', async () => {
    const run = await connectedDirect();
    await run.cutover();

    run.harness.relay.burrowSocket.drop();

    await waitFor(() => run.burrowPeers[0]!.closed, 'the Burrow to close its peer');
    expect(run.harness.burrow.establishedSessionCount).toBe(0);
  });
});

// --- Setup, sign-in, and the token a scan carries ---------------------------

describe('a direct-only session, end to end', () => {
  /**
   * A paired phone against a real Burrow holding Local networks' path policy
   * (`docs/specs/remote-network.md` -> "Local networks"), whose outcome says the
   * session is direct-only: the connect answers only once the direct path
   * carries it, and nothing protocol-v1 crosses the relay before then.
   */
  async function directOnly(
    options: { network?: FakeDirectNetworkOptions; clientHasPeer?: boolean; burrowHasPeer?: boolean } = {},
  ) {
    const network = new FakeDirectNetwork(options.network);
    const timers = fakeTimers();
    const harness = await makeE2eHarness({
      deps: {
        setTimer: timers.setTimer,
        ...(options.clientHasPeer === false ? {} : { createDirectPeer: () => network.createOfferer() }),
      },
      burrowDirect: options.burrowHasPeer === false ? undefined : () => network.createAnswerer(),
      burrowPathPolicy: lanOnlyPolicy(),
    });
    await harness.pairAndApprove(await harness.mintInvitation());
    return { harness, network, timers };
  }

  /** Every Client→relay transport frame on the connection that is not a fixed-size control. */
  const relayedApp = (harness: E2eHarness) =>
    harness
      .clientTransportFrames()
      .filter((frame) => fromBase64Url(frame.ct as string).length !== 1 + CONTROL_PAYLOAD_SIZE + 16);

  it('answers ok only once the direct path carries the session, and protocol-v1 rides the channel', async () => {
    const { harness, network } = await directOnly();
    const outcome = await harness.client.connect(harness.burrowId);
    expect(outcome).toEqual({ ok: true, burrowLabel: BURROW_LABEL, classical: false });
    expect(harness.client.transportPath).toBe('direct');

    expect(await harness.client.hello()).toMatchObject({ protocolVersion: 1 });
    expect(relayedApp(harness)).toEqual([]);
    expect(network.offererChannel!.sent.length).toBeGreaterThan(0);
  });

  it('fails with fixed copy, sending nothing relayed, when no direct path forms', async () => {
    // A browser without WebRTC gives the attempt up at once, and no network
    // the phone joins would help.
    const unsupported = await directOnly({ clientHasPeer: false });
    expect(await unsupported.harness.client.connect(unsupported.harness.burrowId)).toEqual({
      ok: false,
      message: DIRECT_ONLY_UNSUPPORTED_MESSAGE,
      pairingRequired: false,
    });
    expect(unsupported.harness.client.connectedBurrowId).toBeNull();
    expect(relayedApp(unsupported.harness)).toEqual([]);

    // A path off the allowed networks, which the Burrow refuses — and says so
    // in its goodbye, naming the address its ICE agent saw.
    const refused = await directOnly({ network: { selectedPair: OFF_LAN_PAIR } });
    expect(await refused.harness.client.connect(refused.harness.burrowId)).toMatchObject({
      ok: false,
      message:
        'This computer only accepts phones on its allowed networks. Yours connected from 10.0.0.3 — ' +
        'join the same Wi-Fi or VPN as the computer and try again.',
    });
    expect(refused.harness.burrow.establishedSessionCount).toBe(0);
    expect(relayedApp(refused.harness)).toEqual([]);

    // The computer's own end off them: the generic copy, never the phone's network.
    const ownEnd = await directOnly({ network: { selectedPair: { local: '10.0.0.2', remote: '192.168.1.3' } } });
    expect(await ownEnd.harness.client.connect(ownEnd.harness.burrowId)).toMatchObject({
      ok: false,
      message: DIRECT_ONLY_FAILED_MESSAGE,
    });
  });

  it('gives up at the deadline on a channel that never opens', async () => {
    const { harness, timers } = await directOnly({ network: { opening: 'never' } });
    const connecting = harness.client.connect(harness.burrowId);
    await waitFor(() => harness.client.connectedBurrowId !== null, 'the connect to wait for the switch');
    // The latest of the timers on this interval: the socket's heartbeat and the
    // session's keepalive share it, and the wait is armed after both.
    timers.fireLatestAt(DIRECT_ONLY_DEADLINE_MS);
    expect(await connecting).toMatchObject({ ok: false, message: DIRECT_ONLY_FAILED_MESSAGE });
    expect(harness.client.connectedBurrowId).toBeNull();
  });

  it('names the computer, not a network, when it declines the direct path', async () => {
    // A Burrow that builds no peer declines the offer.
    const declined = await directOnly({ burrowHasPeer: false });
    expect(await declined.harness.client.connect(declined.harness.burrowId)).toMatchObject({
      ok: false,
      message: DIRECT_ONLY_UNSUPPORTED_MESSAGE,
    });
  });

  it('retires a waiting connect silently when another replaces it, and the replacement still owns its endings', async () => {
    const { harness } = await directOnly({ network: { opening: 'never' } });
    const gone = vi.fn();
    harness.client.setOnBurrowGone(gone);
    const first = harness.client.connect(harness.burrowId);
    await waitFor(() => harness.client.connectedBurrowId !== null, 'the first connect to wait for the switch');
    const second = harness.client.connect(harness.burrowId);
    expect(await first).toMatchObject({ ok: false, message: BURROW_UNAVAILABLE_MESSAGE });
    await waitFor(() => harness.burrow.establishedSessionCount === 1 && harness.client.connectedBurrowId !== null, 'the replacement to wait for its switch');

    // The first's retirement left the replacement's wait in charge of its
    // own ending.
    harness.burrow.stop();
    expect(await second).toMatchObject({ ok: false, message: DIRECT_ONLY_FAILED_MESSAGE });
    expect(gone).not.toHaveBeenCalled();
  });

  it('reports a Burrow ending during the wait as the connect’s failure only, never burrow loss', async () => {
    const { harness } = await directOnly({ network: { opening: 'never' } });
    const gone = vi.fn();
    harness.client.setOnBurrowGone(gone);
    const connecting = harness.client.connect(harness.burrowId);
    await waitFor(() => harness.burrow.establishedSessionCount === 1, 'the Burrow to promote the session');
    // The Burrow's own ending — its goodbye, as at the direct deadline.
    harness.burrow.stop();
    expect(await connecting).toMatchObject({ ok: false, message: DIRECT_ONLY_FAILED_MESSAGE });
    expect(gone).not.toHaveBeenCalled();
    expect(harness.client.connectedBurrowId).toBeNull();
  });
});

describe('setup + signin', () => {
  it('registers with the scanned token and is signed in by the finish alone', async () => {
    const storage = memoryStorage();
    const harness = makeClient({ ...AUTH_ROUTES }, { storage });
    const token = secret();
    const setup = await harness.client.setup({ setupToken: token }, 'My Phone');
    expect(setup.credentialId).toBe(CREDENTIAL_ID);
    expect(harness.client.sessionToken).toBe(SESSION_TOKEN);
    expect(harness.client.accountId).toBe(ACCOUNT_ID);
    // Kept for the next launch, naming the credential a pairing proves with.
    expect(storage.getSession()).toEqual({
      token: SESSION_TOKEN,
      accountId: ACCOUNT_ID,
      credentialId: CREDENTIAL_ID,
      expiresAt: 1,
    });
    expect(harness.calls.some((c) => c.url.includes('/api/signin/'))).toBe(false);

    await harness.client.listBurrows();
    const burrowsCall = harness.calls.find((c) => c.url.endsWith('/api/burrows'))!;
    expect(burrowsCall.method).toBe('GET');
    expect(burrowsCall.headers.authorization).toBe(`Bearer ${SESSION_TOKEN}`);
    // The token is the only credential either setup route carries; there is no
    // password arm left to fall through to.
    for (const route of ['/api/setup/begin', '/api/setup/finish']) {
      const body = harness.calls.find((c) => c.url.endsWith(route))!.body as Record<string, unknown>;
      expect(body.setupToken).toBe(token);
      expect(body).not.toHaveProperty('password');
    }
  });

  it('registers with a begin already peeked, without beginning again', async () => {
    const storage = memoryStorage();
    const harness = makeClient({ ...AUTH_ROUTES }, { storage });
    const token = secret();
    const begin = await harness.client.beginSetup(token);
    // Nothing held yet, so none of the minting account's passkeys are this browser's.
    expect(harness.client.holdsAnyCredential(begin.existingCredentialIds)).toBe(false);

    await harness.client.setup({ setupToken: token, begin }, 'My Phone');

    expect(harness.calls.filter((c) => c.url.endsWith('/api/setup/begin'))).toHaveLength(1);
    expect(harness.client.holdsAnyCredential([CREDENTIAL_ID])).toBe(true);
    expect(harness.client.holdsAnyCredential(['someone-else'])).toBe(false);
  });

  it('names the passkey by the account email the Relay sends, and as before without one', async () => {
    const emails: (string | undefined)[] = [];
    const webauthn: WebAuthnClient = {
      ...fakeWebAuthn,
      registerPasskey: (...args) => {
        emails.push(args[4]);
        return fakeWebAuthn.registerPasskey(...args);
      },
    };
    const withEmail = makeClient(
      {
        ...AUTH_ROUTES,
        '/api/setup/begin': () => ({
          json: { challenge: secret(), rpId: 'relay.test', accountId: ACCOUNT_ID, existingCredentialIds: [], accountEmail: 'a@example.test' },
        }),
      },
      { webauthn },
    );
    await withEmail.client.setup({ setupToken: secret() }, 'Phone');
    await makeClient({ ...AUTH_ROUTES }, { webauthn }).client.setup({ setupToken: secret() }, 'Phone');
    expect(emails).toEqual(['a@example.test', undefined]);
  });

  /**
   * Its own error class, because Pocket has to react rather than report: a
   * spent code means "show a new one on the computer", where the shared
   * `UNAUTHORIZED_ERROR` would drive the sign-in recovery instead.
   */
  it('raises a distinct error for a dead setup token, on either setup route', async () => {
    const dead = { status: 401, json: { error: SETUP_TOKEN_INVALID_ERROR } };
    const atBegin = makeClient({ '/api/setup/begin': () => dead });
    await expect(atBegin.client.setup({ setupToken: 'spent' }, 'Phone')).rejects.toThrow(
      SetupTokenInvalidError,
    );

    const atFinish = makeClient({ ...AUTH_ROUTES, '/api/setup/finish': () => dead });
    await expect(atFinish.client.setup({ setupToken: 'spent' }, 'Phone')).rejects.toThrow(
      SetupTokenInvalidError,
    );
  });

  /**
   * The exclusion doing its job. Named rather than generic because the app has
   * to act on it: the list came from the Relay, so an authenticator refusing
   * over it is proof a sign-in from this very device succeeds.
   */
  it('names the authenticator’s refusal to duplicate a registered passkey', async () => {
    const harness = makeClient(
      { ...AUTH_ROUTES },
      {
        webauthn: {
          ...fakeWebAuthn,
          registerPasskey: () =>
            Promise.reject(new DOMException('already registered', 'InvalidStateError')),
        },
      },
    );

    await expect(harness.client.setup({ setupToken: 'live' }, 'Phone')).rejects.toBeInstanceOf(
      PasskeyAlreadyRegisteredError,
    );
    expect(harness.client.hasPriorUse()).toBe(false);
  });

  /**
   * The two halves of the cache-before-`finish` rule: a refusal is proof the
   * Relay has nothing, a lost answer is not.
   */
  describe('the passkey cached between registerPasskey and finish', () => {
    it('is dropped when finish is refused, since the Relay registered nothing', async () => {
      const harness = makeClient({
        ...AUTH_ROUTES,
        '/api/setup/finish': () => ({ status: 401, json: { error: SETUP_TOKEN_INVALID_ERROR } }),
      });

      await expect(harness.client.setup({ setupToken: 'spent' }, 'Phone')).rejects.toThrow(
        SetupTokenInvalidError,
      );

      expect(harness.client.hasPriorUse()).toBe(false);
      expect(harness.client.sessionToken).toBeNull();
    });

    it('survives a finish whose answer never arrived, since the Relay may hold it', async () => {
      const harness = makeClient({
        ...AUTH_ROUTES,
        '/api/setup/finish': () => {
          throw new TypeError('Load failed');
        },
      });

      await expect(harness.client.setup({ setupToken: 'live' }, 'Phone')).rejects.toThrow(
        'Load failed',
      );

      expect(harness.client.hasPriorUse()).toBe(true);
    });
  });
});

describe('retireSetupToken', () => {
  it('spends a scanned code the phone will not register with', async () => {
    const harness = await signedIn();

    await harness.client.retireSetupToken('tok-from-the-qr');

    const call = harness.calls.find((c) => c.url.endsWith('/api/setup/retire'))!;
    expect(call.body).toEqual({ setupToken: 'tok-from-the-qr' });
    expect(call.headers.authorization).toBe(`Bearer ${SESSION_TOKEN}`);
  });

  it('names a refusal as a dead code, which is what the screen has to say', async () => {
    const harness = await signedIn({
      '/api/setup/retire': () => ({ status: 401, json: { error: SETUP_TOKEN_INVALID_ERROR } }),
    });

    await expect(harness.client.retireSetupToken('spent')).rejects.toBeInstanceOf(
      SetupTokenInvalidError,
    );
  });
});

// --- Web Push ---------------------------------------------------------------

describe('push registration by capability', () => {
  const SUBSCRIPTION = {
    endpoint: 'https://push.example/original',
    keys: { p256dh: 'p256dh', auth: 'auth' },
  };

  it('presents the record’s own delivery id, and records the address it registered', async () => {
    const harness = await signedIn({
      '/api/push/subscribe': () => ({ json: { subscribedAt: 1, burrowIds: ['h1'] } }),
    });
    await seedRecord(harness.knownBurrows, 'h1');
    expect(harness.client.registeredPushEndpoint()).toBeNull();

    // Push registration needs only metadata, even if the private key will not decode.
    vi.spyOn(harness.knownBurrows, 'get').mockRejectedValue(new Error('unreadable private key'));

    await harness.client.subscribeToPush('h1', SUBSCRIPTION);

    const call = harness.calls.find((c) => c.url.endsWith('/api/push/subscribe'))!;
    expect(call.body).toEqual({
      burrowId: 'h1',
      deliveryId: 'delivery-h1',
      subscription: SUBSCRIPTION,
    });
    // A digest, not the address itself — the endpoint is a bearer capability
    // and equality is all the rotation check needs.
    expect(harness.client.registeredPushEndpoint()).toBe(
      await pushEndpointFingerprint(SUBSCRIPTION.endpoint),
    );
    expect(harness.client.registeredPushEndpoint()).not.toContain('push.example');
  });

  it('refuses to register a Burrow this phone is not paired with', async () => {
    const harness = await signedIn();
    await seedRecord(harness.knownBurrows, 'h1', {
      authorization: { state: 'pairing-required' },
    });

    await expect(harness.client.subscribeToPush('h1', SUBSCRIPTION)).rejects.toThrow('not paired');
  });

  /**
   * Parameterized by a capability the caller already holds, never by identity:
   * the query names this browser's own delivery ids, so it can report on no row
   * the caller could not already reach.
   */
  it('asks about its own delivery ids and answers with the Burrows that hold a row', async () => {
    const harness = await signedIn({
      '/api/push/subscriptions/query': () => ({
        json: { registered: [{ burrowId: 'h1', deliveryId: 'delivery-h1' }] },
      }),
    });
    await seedRecord(harness.knownBurrows, 'h1');
    await seedRecord(harness.knownBurrows, 'h2');
    await seedRecord(harness.knownBurrows, 'h3', { authorization: { state: 'pairing-required' } });

    expect(await harness.client.listPushSubscribedBurrows()).toEqual(['h1']);

    const call = harness.calls.find((c) => c.url.endsWith('/api/push/subscriptions/query'))!;
    // Only paired records have a delivery id to present.
    expect(call.body).toEqual({ deliveryIds: ['delivery-h1', 'delivery-h2'] });
    expect(call.headers.authorization).toBe(`Bearer ${SESSION_TOKEN}`);
  });

  it('asks nothing when this phone holds no delivery id at all', async () => {
    const harness = await signedIn();

    expect(await harness.client.listPushSubscribedBurrows()).toEqual([]);
    expect(harness.calls.some((c) => c.url.includes('/api/push/'))).toBe(false);
  });
});

describe('the durable deletion queue', () => {
  it('drains a tombstone and clears it only on the Relay’s answer', async () => {
    let live = false;
    const harness = await signedIn({
      '/api/push/subscriptions/delivery-h1': () =>
        live ? { status: 204 } : { status: 503, json: { error: 'down' } },
    });
    await harness.pendingDeletions.put({ burrowId: 'h1', deliveryId: 'delivery-h1', queuedAt: 1 });

    await harness.client.retirePendingDeletions();
    expect(harness.pendingDeletions.records.size).toBe(1);

    live = true;
    await harness.client.retirePendingDeletions();
    expect(harness.pendingDeletions.records.size).toBe(0);
  });

  it('does nothing before there is a session to delete with', async () => {
    const harness = makeClient({ ...AUTH_ROUTES });
    await harness.pendingDeletions.put({ burrowId: 'h1', deliveryId: 'delivery-h1', queuedAt: 1 });

    // Called at app start, where signing in has not happened yet: it must not
    // throw, and it must not spend the tombstone.
    await harness.client.retirePendingDeletions();

    expect(harness.pendingDeletions.records.size).toBe(1);
  });

  it('forgetBurrow queues the deletion before the record that names it is gone', async () => {
    const deletes: string[] = [];
    const harness = await signedIn({
      '/api/push/subscriptions/delivery-h1': () => {
        deletes.push('delivery-h1');
        return { status: 204 };
      },
    });
    await seedRecord(harness.knownBurrows, 'h1');

    await harness.client.forgetBurrow('h1');

    expect(harness.knownBurrows.records.has('h1')).toBe(false);
    expect(deletes).toEqual(['delivery-h1']);
    expect(harness.pendingDeletions.records.size).toBe(0);
  });

  it('forgetBurrow still forgets a record whose delivery row cannot be deleted', async () => {
    const harness = await signedIn();
    await seedRecord(harness.knownBurrows, 'h1');

    await harness.client.forgetBurrow('h1');

    expect(harness.knownBurrows.records.has('h1')).toBe(false);
    // The id survives in the queue, which is the only thing that can name that
    // row again.
    expect([...harness.pendingDeletions.records.values()]).toEqual([
      { burrowId: 'h1', accountId: ACCOUNT_ID, deliveryId: 'delivery-h1', queuedAt: expect.any(Number) },
    ]);
  });

  /**
   * The Relay's deletion is scoped to the caller's account and answers 204
   * for a row it does not hold, so a 204 under another account deletes
   * nothing and must not spend the tombstone.
   */
  it('keeps another account’s tombstone for that account’s session', async () => {
    const harness = await signedIn({
      '/api/push/subscriptions/delivery-a': () => ({ status: 204 }),
      '/api/push/subscriptions/delivery-b': () => ({ status: 204 }),
    });
    await harness.pendingDeletions.put({ burrowId: 'a', accountId: 'other-account', deliveryId: 'delivery-a', queuedAt: 1 });
    await harness.pendingDeletions.put({ burrowId: 'b', accountId: ACCOUNT_ID, deliveryId: 'delivery-b', queuedAt: 1 });

    await harness.client.retirePendingDeletions();

    expect(harness.calls.some((c) => c.url.includes('delivery-a'))).toBe(false);
    expect([...harness.pendingDeletions.records.values()].map((t) => t.deliveryId)).toEqual(['delivery-a']);
  });

  it('forgetBurrow under another account queues the deletion for the record’s account', async () => {
    const harness = await signedIn({
      '/api/push/subscriptions/delivery-h1': () => ({ status: 204 }),
    });
    await seedRecord(harness.knownBurrows, 'h1', { accountId: 'other-account' });

    await harness.client.forgetBurrow('h1');

    expect(harness.knownBurrows.records.has('h1')).toBe(false);
    expect(harness.calls.some((c) => c.url.includes('delivery-h1'))).toBe(false);
    expect([...harness.pendingDeletions.records.values()]).toEqual([
      { burrowId: 'h1', accountId: 'other-account', deliveryId: 'delivery-h1', queuedAt: expect.any(Number) },
    ]);
  });

  it('drains a tombstone queued before tombstones named an account under any session', async () => {
    const harness = await signedIn({
      '/api/push/subscriptions/delivery-h1': () => ({ status: 204 }),
    });
    await harness.pendingDeletions.put({ burrowId: 'h1', deliveryId: 'delivery-h1', queuedAt: 1 });

    await harness.client.retirePendingDeletions();

    expect(harness.pendingDeletions.records.size).toBe(0);
  });
});

describe('forgetting this phone', () => {
  /** A signed-in phone holding two records, a cached passkey, and a push digest. */
  async function leavingPhone(routes: Record<string, RouteHandler> = {}) {
    const storage = memoryStorage();
    const harness = await signedIn(routes, { storage });
    await seedRecord(harness.knownBurrows, 'h1');
    await seedRecord(harness.knownBurrows, 'h2');
    storage.setRegisteredPushEndpoint('endpoint-digest');
    return { ...harness, storage };
  }

  it('removes every record, queues every delivery id, wipes the caches, and signs out, offline', async () => {
    // No deletion route: every DELETE fails as an unreachable Relay's would.
    const phone = await leavingPhone();
    expect(phone.storage.knownCredentialIds()).toEqual([CREDENTIAL_ID]);

    await phone.client.forgetThisPhone();

    expect(phone.knownBurrows.records.size).toBe(0);
    expect(
      [...phone.pendingDeletions.records.values()].map(({ accountId, deliveryId }) => ({ accountId, deliveryId })),
    ).toEqual([
      { accountId: ACCOUNT_ID, deliveryId: 'delivery-h1' },
      { accountId: ACCOUNT_ID, deliveryId: 'delivery-h2' },
    ]);
    expect(phone.storage.knownCredentialIds()).toEqual([]);
    expect(phone.client.hasPriorUse()).toBe(false);
    expect(phone.storage.getRegisteredPushEndpoint()).toBeNull();
    expect(phone.client.sessionToken).toBeNull();
    expect(phone.storage.getSession()).toBeNull();
  });

  it('retires every delivery row under the session before signing out', async () => {
    const deletes: string[] = [];
    const phone = await leavingPhone({
      '/api/push/subscriptions/delivery-h1': () => (deletes.push('delivery-h1'), { status: 204 }),
      '/api/push/subscriptions/delivery-h2': () => (deletes.push('delivery-h2'), { status: 204 }),
    });

    await phone.client.forgetThisPhone();

    expect(deletes.sort()).toEqual(['delivery-h1', 'delivery-h2']);
    expect(phone.pendingDeletions.records.size).toBe(0);
    expect(phone.client.sessionToken).toBeNull();
  });

  it('queues another account’s delivery id for that account', async () => {
    const phone = await leavingPhone({
      '/api/push/subscriptions/delivery-h1': () => ({ status: 204 }),
      '/api/push/subscriptions/delivery-h2': () => ({ status: 204 }),
    });
    await seedRecord(phone.knownBurrows, 'h3', { accountId: 'other-account' });

    await phone.client.forgetThisPhone();

    expect(phone.knownBurrows.records.size).toBe(0);
    expect([...phone.pendingDeletions.records.values()]).toEqual([
      { burrowId: 'h3', accountId: 'other-account', deliveryId: 'delivery-h3', queuedAt: expect.any(Number) },
    ]);
  });

  it('is not what plain sign-out does', async () => {
    const phone = await leavingPhone();

    phone.client.signOut();

    expect([...phone.knownBurrows.records.keys()]).toEqual(['h1', 'h2']);
    expect(phone.pendingDeletions.records.size).toBe(0);
    expect(phone.storage.knownCredentialIds()).toEqual([CREDENTIAL_ID]);
    expect(phone.storage.getRegisteredPushEndpoint()).toBe('endpoint-digest');
    expect(phone.client.sessionToken).toBeNull();
  });
});

// --- The account plane ------------------------------------------------------

describe('the session across launches', () => {
  const NOW = 1_700_000_000_000;
  const stored: PocketSession = {
    token: SESSION_TOKEN,
    accountId: ACCOUNT_ID,
    credentialId: CREDENTIAL_ID,
    expiresAt: NOW + 60_000,
  };
  const relaunch = (storage: PocketStorage, routes: Record<string, RouteHandler> = {}) =>
    makeClient({ ...AUTH_ROUTES, ...routes }, { storage, now: () => NOW });

  it('is written at sign-in and read back by the next launch', async () => {
    const storage = memoryStorage();
    await makeClient({ ...AUTH_ROUTES }, { storage }).client.signin();
    expect(storage.getSession()).toMatchObject({ token: SESSION_TOKEN, credentialId: CREDENTIAL_ID });

    storage.setSession(stored);
    const harness = relaunch(storage);

    expect(harness.client.sessionToken).toBe(SESSION_TOKEN);
    expect(harness.client.accountId).toBe(ACCOUNT_ID);
    await harness.client.listBurrows();
    expect(harness.calls.at(-1)!.headers.authorization).toBe(`Bearer ${SESSION_TOKEN}`);
  });

  it('is dropped, and cleared from storage, once past its expiry', () => {
    const storage = memoryStorage();
    storage.setSession({ ...stored, expiresAt: NOW });

    expect(relaunch(storage).client.sessionToken).toBeNull();
    expect(storage.getSession()).toBeNull();
  });

  it('fails a request the Relay never answers, rather than waiting on it', async () => {
    // Pocket holds every control while a request is out.
    const storage = memoryStorage();
    storage.setSession(stored);
    const timers = fakeTimers();
    const stalled: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
    });
    const { client } = makeClient({}, { storage, now: () => NOW, fetch: stalled, setTimer: timers.setTimer });

    const listed = client.listBurrows();
    timers.fireAt(POCKET_API_TIMEOUT_MS);

    await expect(listed).rejects.toThrow(RELAY_NO_ANSWER_MESSAGE);
  });

  it('fails a request whose answer stalls after its headers', async () => {
    const storage = memoryStorage();
    storage.setSession(stored);
    const timers = fakeTimers();
    let reading = false;
    const stalledBody: typeof fetch = async (_input, init) => ({
      status: 200,
      ok: true,
      json: () => {
        reading = true;
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        });
      },
    }) as Response;
    const { client } = makeClient({}, { storage, now: () => NOW, fetch: stalledBody, setTimer: timers.setTimer });

    const listed = client.listBurrows();
    await vi.waitFor(() => expect(reading).toBe(true));
    timers.fireAt(POCKET_API_TIMEOUT_MS);

    await expect(listed).rejects.toThrow(RELAY_NO_ANSWER_MESSAGE);
  });

  it('is cleared from storage by the session gate 401', async () => {
    const storage = memoryStorage();
    storage.setSession(stored);
    const harness = relaunch(storage, {
      '/api/burrows': () => ({ status: 401, json: { error: 'unauthorized' } }),
    });

    await expect(harness.client.listBurrows()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(storage.getSession()).toBeNull();
  });

  it('is cleared from memory and storage by signing out, which closes the relay socket', async () => {
    const storage = memoryStorage();
    storage.setSession(stored);
    const harness = relaunch(storage);
    const opening = harness.client.openSocket();
    harness.socket.open();
    await opening;

    harness.client.signOut();

    expect(harness.client.sessionToken).toBeNull();
    expect(storage.getSession()).toBeNull();
    expect(harness.socket.readyState).toBe(3);
  });
});

describe('session expiry', () => {
  it('discards the token and reports expiry on the session gate 401', async () => {
    let live = true;
    const harness = await signedIn({
      '/api/burrows': () =>
        live ? { json: { burrows: [] } } : { status: 401, json: { error: 'unauthorized' } },
    });
    expect(harness.client.sessionToken).toBe(SESSION_TOKEN);

    live = false;
    await expect(harness.client.listBurrows()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(harness.client.sessionToken).toBeNull();
  });

  // A refused setup token answers 401 too; treating that as expiry would sign
  // the user out mid-scan.
  it('leaves a 401 that is not the session gate as an ordinary failure', async () => {
    const harness = await signedIn({
      '/api/burrows': () => ({ status: 401, json: { error: SETUP_TOKEN_INVALID_ERROR } }),
    });

    await expect(harness.client.listBurrows()).rejects.toThrow(SETUP_TOKEN_INVALID_ERROR);
    expect(harness.client.sessionToken).toBe(SESSION_TOKEN);
  });

  it('turns a rejected relay upgrade into expiry when the session is the reason', async () => {
    let live = true;
    const harness = await signedIn({
      '/api/burrows': () =>
        live ? { json: { burrows: [] } } : { status: 401, json: { error: 'unauthorized' } },
    });

    live = false;
    const opening = harness.client.openSocket();
    harness.socket.emitError();
    await expect(opening).rejects.toBeInstanceOf(SessionExpiredError);
    expect(harness.client.sessionToken).toBeNull();
  });

  it('keeps a socket failure a socket failure while the session is alive', async () => {
    const harness = await signedIn();

    const opening = harness.client.openSocket();
    harness.socket.emitError();
    await expect(opening).rejects.toThrow('relay socket error');
    expect(harness.client.sessionToken).toBe(SESSION_TOKEN);
  });

  /**
   * Two requests on one expired token: the first 401 clears the session (the
   * app swallows a background one), and the second must still read as expiry,
   * or the foreground caller stays on the Burrows view with no session.
   */
  it('reports expiry to every request the dead token carried, not only the first', async () => {
    const background = Promise.withResolvers<void>();
    const foreground = Promise.withResolvers<void>();
    const harness = await signedIn({
      '/api/push/subscriptions/query': async () => {
        await background.promise;
        return { status: 401, json: { error: 'unauthorized' } };
      },
      '/api/burrows': async () => {
        await foreground.promise;
        return { status: 401, json: { error: 'unauthorized' } };
      },
    });
    await seedRecord(harness.knownBurrows, 'h1');
    const query = harness.client.listPushSubscribedBurrows().catch((err: unknown) => err);
    const refresh = harness.client.listBurrows().catch((err: unknown) => err);
    await settle();

    background.resolve();
    expect(await query).toBeInstanceOf(SessionExpiredError);
    foreground.resolve();
    expect(await refresh).toBeInstanceOf(SessionExpiredError);
    expect(harness.client.sessionToken).toBeNull();
  });

  it('reports expiry to a request made after a background 401 cleared the session', async () => {
    const harness = await signedIn({
      '/api/push/subscriptions/query': () => ({ status: 401, json: { error: 'unauthorized' } }),
    });
    await seedRecord(harness.knownBurrows, 'h1');
    // The app swallows a background request's failure.
    await harness.client.listPushSubscribedBurrows().catch(() => {});
    expect(harness.client.sessionToken).toBeNull();

    await expect(harness.client.listBurrows()).rejects.toBeInstanceOf(SessionExpiredError);
    await expect(harness.client.openSocket()).rejects.toBeInstanceOf(SessionExpiredError);
  });

  it('diagnoses a relay upgrade as expiry when a concurrent 401 already cleared the session', async () => {
    const harness = await signedIn({
      '/api/burrows': () => ({ status: 401, json: { error: 'unauthorized' } }),
    });
    const opening = harness.client.openSocket().catch((err: unknown) => err);
    await expect(harness.client.listBurrows()).rejects.toBeInstanceOf(SessionExpiredError);

    harness.socket.emitError();
    expect(await opening).toBeInstanceOf(SessionExpiredError);
  });

  /**
   * A 401 speaks for the token it was sent with. Signed out and in again while
   * one was in flight, the late answer must leave the replacement standing.
   */
  describe('a late 401 for a session already replaced', () => {
    const REPLACEMENT_TOKEN = 'tok-replacement';

    /** Signed in once; `signInAgain` signs out and in, minting the replacement. */
    async function replaceable(gate: string) {
      const storage = memoryStorage();
      let tokens = [SESSION_TOKEN, REPLACEMENT_TOKEN];
      const answer401 = Promise.withResolvers<void>();
      const harness = await signedIn(
        {
          '/api/signin/finish': async (body) => {
            const finished = await AUTH_ROUTES['/api/signin/finish']!(body);
            const [token, ...rest] = tokens;
            tokens = rest;
            return { json: { ...(finished.json as object), sessionToken: token } };
          },
          // The old session's request is held until the replacement exists.
          [gate]: async () => {
            await answer401.promise;
            return { status: 401, json: { error: 'unauthorized' } };
          },
        },
        { storage },
      );
      return {
        harness,
        storage,
        signInAgain: async () => {
          harness.client.signOut();
          await harness.client.signin();
          expect(harness.client.sessionToken).toBe(REPLACEMENT_TOKEN);
        },
        answer401: () => answer401.resolve(),
      };
    }

    it('leaves the replacement in memory and storage, and is not expiry', async () => {
      const { harness, storage, signInAgain, answer401 } = await replaceable(
        '/api/push/subscriptions/query',
      );
      await seedRecord(harness.knownBurrows, 'h1');
      const query = harness.client.listPushSubscribedBurrows();
      await settle();
      await signInAgain();

      answer401();
      const error = await query.catch((err: unknown) => err);
      expect(error).toBeInstanceOf(SessionSupersededError);
      expect(error).not.toBeInstanceOf(SessionExpiredError);
      expect(harness.client.sessionToken).toBe(REPLACEMENT_TOKEN);
      expect(storage.getSession()?.token).toBe(REPLACEMENT_TOKEN);
    });

    it('judges a relay upgrade by the token the socket presented', async () => {
      const { harness, storage, signInAgain, answer401 } = await replaceable('/api/burrows');
      // Sign-out's close must not settle the old socket: its failure arrives
      // only once the replacement is current.
      harness.socket.closeEmits = false;
      const opening = harness.client.openSocket().catch((err: unknown) => err);
      await signInAgain();
      harness.socket.emitError();
      await settle();
      // The diagnosis probe presents the old socket's token, not the current one.
      expect(harness.calls.at(-1)!.headers.authorization).toBe(`Bearer ${SESSION_TOKEN}`);

      answer401();
      expect(await opening).toBeInstanceOf(SessionSupersededError);
      expect(harness.client.sessionToken).toBe(REPLACEMENT_TOKEN);
      expect(storage.getSession()?.token).toBe(REPLACEMENT_TOKEN);
    });
  });
});

describe('the presence proof', () => {
  it('cannot be built without the asserted passkey’s public key', async () => {
    // A profile whose cached key was cleared mid-session. The proof carries the
    // key in full, so there is nothing to send and the recovery is a sign-in.
    const harness = await makeE2eHarness();
    const invitation = await harness.mintInvitation();
    // Signs in, so it holds a session — but the cache it would read the
    // public key back out of is emptied before the pairing.
    const storage: PocketStorage = { ...memoryStorage(), getPasskeyPublicKey: () => null };
    const emptied = new PocketClient({
      wsBase: 'ws://test',
      fetch: harness.fetch,
      webauthn: { ...fakeWebAuthn, getAssertion: (c) => harness.authenticator.assert(c, ORIGIN) },
      createWebSocket: () => harness.relay.openClientSocket(),
      knownBurrows: memoryKnownBurrows(),
      pendingDeletions: memoryPendingDeletions(),
      storage,
    });
    await emptied.signin();

    await expect(emptied.pair(invitation, 'iPhone')).rejects.toThrow(PASSKEY_UNAVAILABLE_MESSAGE);
    expect(emptied.sessionToken).toBeNull();
    expect(storage.getSession()).toBeNull();
    expect(harness.approvals).toEqual([]);
  });

  /**
   * A phone behind a Relay that rewrites every `begin` answer with `tamper`,
   * counting the prompts its authenticator gets after sign-in and the
   * assertions it hands the Relay's `finish`.
   */
  async function behindRelay(
    harness: E2eHarness,
    tamper: (answer: ReauthBeginResponse, binding: PresenceBinding) => Promise<ReauthBeginResponse>,
    knownBurrows: MemoryKnownBurrows = harness.knownBurrows,
  ) {
    const prompts: Array<{ challenge: string; allowCredentials?: readonly string[] }> = [];
    const finished: PasskeyAssertion[] = [];
    const fetch = (async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://test').pathname;
      if (path === '/api/reauth/finish') {
        finished.push((JSON.parse(init!.body as string) as { assertion: PasskeyAssertion }).assertion);
      }
      const response = await harness.fetch(url, init);
      if (path !== '/api/reauth/begin') return response;
      const { binding } = JSON.parse(init!.body as string) as { binding: PresenceBinding };
      const answer = await tamper((await response.json()) as ReauthBeginResponse, binding);
      return { ok: true, status: 200, json: async () => answer } as Response;
    }) as typeof globalThis.fetch;
    const client = new PocketClient({
      wsBase: 'ws://test',
      fetch,
      webauthn: {
        ...fakeWebAuthn,
        getAssertion: (challenge, _rpId, allowCredentials) => {
          prompts.push({ challenge, allowCredentials });
          return harness.authenticator.assert(challenge, ORIGIN);
        },
      },
      createWebSocket: () => harness.relay.openClientSocket(),
      knownBurrows,
      pendingDeletions: memoryPendingDeletions(),
      storage: memoryStorage(),
    });
    await client.signin();
    prompts.length = 0;
    return { client, prompts, finished };
  }

  /** The challenge an honest `begin` would answer for another handshake's transcript. */
  const anotherHandshake = async (answer: ReauthBeginResponse, binding: PresenceBinding) => ({
    ...answer,
    challenge: await presenceChallenge({ ...binding, handshakeHash: randomBase64Url(32) }, answer.relayNonce),
  });

  /**
   * A paired phone, past the window its pairing opened, and another connection
   * on that phone's own paired static which the phone never opened: the binding
   * and nonce a proof for it would carry, and `present`, which hands the Burrow
   * an assertion as that connection's proof and expects it admitted to nothing,
   * with no window opened for the static.
   */
  async function anotherConnectionOnThePairedStatic() {
    let burrowClock = Date.now();
    const harness = await makeE2eHarness({ burrowNow: () => burrowClock });
    const { burrowId, relay, noiseStatic, authenticator } = harness;
    await harness.pairAndApprove(await harness.mintInvitation());
    burrowClock += PRESENCE_WINDOW_MAX_MS + 1;

    const record = harness.knownBurrows.records.get(burrowId)!;
    const clientStatic = {
      privateKey: record.clientStaticKeyPair.privateKey,
      publicKey: fromBase64Url(record.clientStaticKeyPair.publicKeyRaw),
    };
    const open = (clientId: string, connectionId: string) =>
      openConnectionSession({
        socket: relay.burrowSocket,
        burrowId,
        clientId,
        connectionId,
        clientStatic,
        burrowStaticPublicKey: noiseStatic.publicKey,
      });
    const other = { clientId: testRoutingId(), connectionId: testRoutingId() };
    const otherSession = await open(other.clientId, other.connectionId);
    const binding: PresenceBinding = {
      kind: 'connection',
      burrowId,
      connectionId: other.connectionId,
      burrowChallenge: otherSession.burrowChallenge,
      handshakeHash: toBase64Url(otherSession.session.handshakeHash),
      passkeyCredentialId: authenticator.credentialId,
    };
    const nonce = randomBase64Url(32);
    const present = async (assertion: PasskeyAssertion | undefined) => {
      sendE2eFrame(relay.burrowSocket, {
        clientId: other.clientId,
        burrowId,
        kind: 'connection',
        id: other.connectionId,
        step: 'transport',
        ct: toBase64Url(
          otherSession.session.sendControl({
            presence: {
              binding,
              relayNonce: nonce,
              accountId: ACCOUNT_ID,
              passkeyCredentialId: authenticator.credentialId,
              passkeyPublicKey: authenticator.publicKey,
              assertion,
            },
          }),
        ),
      });
      expect(
        await readOutcome(relay.burrowSocket, otherSession.session, 'connection', other.connectionId),
      ).toMatchObject({ ok: false });
      expect((await open(testRoutingId(), testRoutingId())).offer).toBe('none');
    };
    return { harness, binding, nonce, present };
  }

  it('refuses a challenge bound to another connection before any prompt, so that one gains no presence', async () => {
    const { harness, binding, nonce, present } = await anotherConnectionOnThePairedStatic();
    const phone = await behindRelay(harness, async (answer) => ({
      ...answer,
      challenge: await presenceChallenge(binding, nonce),
    }));

    await expect(phone.client.connect(harness.burrowId)).rejects.toThrow(PRESENCE_CHALLENGE_MISMATCH_MESSAGE);
    expect(phone.prompts).toEqual([]);
    expect(phone.finished).toEqual([]);

    // The other connection presents whatever reached `finish`: with no tap, it gains nothing.
    await present(phone.finished[0]);

    // An honest `begin` still connects, with the one prompt it needs.
    const honest = await behindRelay(harness, async (answer) => answer);
    expect(await honest.client.connect(harness.burrowId)).toEqual({ ok: true, burrowLabel: BURROW_LABEL, classical: false });
    expect(honest.prompts).toHaveLength(1);
  });

  it('refuses a Relay challenge it did not derive before any prompt, when pairing', async () => {
    const harness = await makeE2eHarness();
    const phone = await behindRelay(harness, anotherHandshake, memoryKnownBurrows());

    await expect(phone.client.pair(await harness.mintInvitation(), POCKET_LABEL)).rejects.toThrow(
      PRESENCE_CHALLENGE_MISMATCH_MESSAGE,
    );
    expect(phone.prompts).toEqual([]);
    expect(phone.finished).toEqual([]);
    expect(harness.approvals).toEqual([]);
  });

  it('offers the authenticator only the paired credential, whatever the Relay lists', async () => {
    const harness = await makeE2eHarness();
    const phone = await behindRelay(
      harness,
      async (answer) => ({ ...answer, allowCredentials: ['another-credential', ...answer.allowCredentials] }),
      memoryKnownBurrows(),
    );
    const invitation = await harness.mintInvitation();
    const pairing = phone.client.pair(invitation, POCKET_LABEL, () => {});
    await waitFor(() => harness.approvals.length > 0, 'the Burrow to surface an approval');
    harness.approvals[0]!.deny();

    await pairing;
    expect(phone.prompts.map((prompt) => prompt.allowCredentials)).toEqual([[harness.authenticator.credentialId]]);
  });

  it('signs only a sign-in challenge it derived, so a sign-in tap is never presence for another connection', async () => {
    const { harness, binding, nonce, present } = await anotherConnectionOnThePairedStatic();
    const relayChosen = await presenceChallenge(binding, nonce);

    // A Relay that answers sign-in's `begin` with that connection's presence challenge.
    const prompts: string[] = [];
    const finishes: SigninFinishRequest[] = [];
    const fetch = (async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://test').pathname;
      if (path === '/api/signin/begin') {
        return { ok: true, status: 200, json: async () => ({ challenge: relayChosen, rpId: RP_ID }) } as Response;
      }
      if (path === '/api/signin/finish') finishes.push(JSON.parse(init!.body as string) as SigninFinishRequest);
      return harness.fetch(url, init);
    }) as typeof globalThis.fetch;
    const phone = new PocketClient({
      wsBase: 'ws://test',
      fetch,
      webauthn: {
        ...fakeWebAuthn,
        getAssertion: (challenge) => {
          prompts.push(challenge);
          return harness.authenticator.assert(challenge, ORIGIN);
        },
      },
      createWebSocket: () => harness.relay.openClientSocket(),
      knownBurrows: memoryKnownBurrows(),
      pendingDeletions: memoryPendingDeletions(),
      storage: memoryStorage(),
    });
    await phone.signin();
    expect(prompts).toEqual([await signinChallenge(relayChosen)]);
    expect(finishes.map((finish) => finish.challenge)).toEqual([relayChosen]);

    // That connection presents the sign-in assertion as its presence proof.
    await present(finishes[0]!.assertion);
  });
});

/**
 * Prompts counted at the authenticator, alongside the `/api/reauth/*` calls a
 * proof makes: riding the Burrow's presence window makes neither
 * (`docs/specs/remote-security-model.md` -> Presence window).
 */
describe('the presence window, as Pocket rides it', () => {
  /** A signed-in, paired phone whose prompts, and whose Burrow's clock, the case owns. */
  async function paired() {
    let prompts = 0;
    let burrowClock = Date.now();
    const authenticator = await createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN });
    const counted: TestAuthenticator = {
      ...authenticator,
      assert: (challenge, origin) => {
        prompts++;
        return authenticator.assert(challenge, origin);
      },
    };
    const harness = await makeE2eHarness({ authenticator: counted, burrowNow: () => burrowClock });
    await harness.pairAndApprove(await harness.mintInvitation());
    // Sign-in, then the pairing's proof.
    expect(prompts).toBe(2);
    return {
      harness,
      /** Prompts since pairing. */
      prompts: () => prompts - 2,
      reauths: () => harness.calls.filter((c) => c.url.endsWith('/api/reauth/begin')).length,
      advanceBurrow: (ms: number) => {
        burrowClock += ms;
      },
    };
  }

  it('connects straight after pairing without a prompt: the pairing proof opened the window', async () => {
    const run = await paired();
    const reauths = run.reauths();

    expect(await run.harness.client.connect(run.harness.burrowId)).toEqual({ ok: true, burrowLabel: BURROW_LABEL, classical: false });

    expect(run.prompts()).toBe(0);
    expect(run.reauths()).toBe(reauths);
  });

  it('reconnects inside the window without a prompt', async () => {
    const run = await paired();
    await run.harness.client.connect(run.harness.burrowId);
    run.harness.sessions[0]!.end();
    run.advanceBurrow(60_000);

    expect(await run.harness.client.connect(run.harness.burrowId)).toMatchObject({ ok: true });

    expect(run.prompts()).toBe(0);
    expect(run.harness.burrow.establishedSessionCount).toBe(1);
  });

  it('proves where message 2 offers no window', async () => {
    const run = await paired();
    run.advanceBurrow(PRESENCE_WINDOW_IDLE_MS);

    expect(await run.harness.client.connect(run.harness.burrowId)).toMatchObject({ ok: true });

    expect(run.prompts()).toBe(1);
  });
});

describe('hasPriorUse', () => {
  it('is false on a browser that has stored nothing', () => {
    const { client } = makeClient({});

    expect(client.hasPriorUse()).toBe(false);
  });

  it('is true once a credential public key is cached', async () => {
    const { client } = makeClient({ ...AUTH_ROUTES });
    await client.setup({ setupToken: 'live' }, 'My Phone');

    expect(client.hasPriorUse()).toBe(true);
  });

  /**
   * The auth screen picks its layout from this, so a storage that throws must
   * not take the screen down with it — and "first visit" is the safe reading,
   * because scanning is the half that can still get somewhere from nothing.
   */
  it('reads a throwing store as a first visit', () => {
    const storage: PocketStorage = {
      ...memoryStorage(),
      knownCredentialIds: () => {
        throw new Error('site data blocked');
      },
    };
    const { client } = makeClient({}, { storage });

    expect(client.hasPriorUse()).toBe(false);
  });
});

describe('localStoragePocketStorage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const SESSION: PocketSession = {
    token: randomBase64Url(RELAY_BEARER_BYTE_LENGTH),
    accountId: 'owner',
    credentialId: 'cred-1',
    expiresAt: 1_700_000_000_000,
  };

  /** A `localStorage` that throws on every access, as blocked site data does. */
  function blockedLocalStorage() {
    const blocked = (): never => {
      throw new Error('The operation is insecure.');
    };
    return {
      getItem: blocked,
      setItem: blocked,
      removeItem: blocked,
      key: blocked,
      clear: blocked,
      get length(): number {
        return blocked();
      },
    };
  }

  /** A working `localStorage`, to prove the mirror did not replace persistence. */
  function fakeLocalStorage() {
    const map = new Map<string, string>();
    return {
      map,
      store: {
        getItem: (key: string) => map.get(key) ?? null,
        setItem: (key: string, value: string) => void map.set(key, value),
        removeItem: (key: string) => void map.delete(key),
        key: (i: number) => [...map.keys()][i] ?? null,
        clear: () => map.clear(),
        get length() {
          return map.size;
        },
      },
    };
  }

  /**
   * `setup` commits the Relay's passkey *before* caching its public key, so a
   * write that throws here would strand the visit past the point of no return —
   * and every retry would mint another orphan passkey Relay-side.
   */
  it('does not throw on any write when storage is blocked', () => {
    vi.stubGlobal('localStorage', blockedLocalStorage());
    const storage = localStoragePocketStorage();

    expect(() => {
      storage.setPasskeyPublicKey('cred-1', 'pk-1');
      storage.setRegisteredPushEndpoint('digest');
      storage.setSession(SESSION);
      storage.clearSession(SESSION.token);
    }).not.toThrow();
  });

  it('signs a client in for the life of the tab when storage is blocked', async () => {
    vi.stubGlobal('localStorage', blockedLocalStorage());
    const { client } = makeClient({ ...AUTH_ROUTES }, { storage: localStoragePocketStorage() });

    expect(client.sessionToken).toBeNull();
    await client.signin();
    expect(client.sessionToken).toBe(SESSION_TOKEN);
  });

  it('keeps the session as a versioned record a later launch reads back', () => {
    const { map, store } = fakeLocalStorage();
    vi.stubGlobal('localStorage', store);

    localStoragePocketStorage().setSession(SESSION);
    expect(JSON.parse(map.get('dormouse-pocket:session')!)).toEqual({ v: 1, ...SESSION });
    expect(localStoragePocketStorage().getSession()).toEqual(SESSION);

    localStoragePocketStorage().clearSession(SESSION.token);
    expect(map.has('dormouse-pocket:session')).toBe(false);
  });

  it('forgets the passkey cache and the push digest in the tab and in storage', () => {
    const { map, store } = fakeLocalStorage();
    vi.stubGlobal('localStorage', store);
    const earlierVisit = localStoragePocketStorage();
    earlierVisit.setPasskeyPublicKey('cred-1', 'pk-1');
    earlierVisit.setRegisteredPushEndpoint('digest');
    const storage = localStoragePocketStorage();
    storage.setPasskeyPublicKey('cred-2', 'pk-2');

    for (const id of storage.knownCredentialIds()) storage.forgetPasskeyPublicKey(id);
    storage.clearRegisteredPushEndpoint();

    expect(storage.knownCredentialIds()).toEqual([]);
    expect(storage.getRegisteredPushEndpoint()).toBeNull();
    expect([...map.keys()]).toEqual([]);
  });

  it('clears the stored session only while it holds the token being cleared', () => {
    const { map, store } = fakeLocalStorage();
    vi.stubGlobal('localStorage', store);
    localStoragePocketStorage().setSession(SESSION);

    localStoragePocketStorage().clearSession(randomBase64Url(RELAY_BEARER_BYTE_LENGTH));
    expect(map.has('dormouse-pocket:session')).toBe(true);
  });

  /**
   * Every tab of the origin shares one stored session. A tab still holding an
   * older sign-in in memory must not erase the newer one another tab stored —
   * on a 401 for its own token, or on its own sign-out.
   */
  describe('across tabs', () => {
    const NOW = 1_700_000_000_000;
    const TOKEN_A = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);
    const TOKEN_B = randomBase64Url(RELAY_BEARER_BYTE_LENGTH);

    /** A tab: its own adapter over the shared `localStorage`, signing in as `token`. */
    const tab = (token: string, routes: Record<string, RouteHandler> = {}) =>
      makeClient(
        {
          ...AUTH_ROUTES,
          '/api/signin/finish': async (body) => {
            const finished = await AUTH_ROUTES['/api/signin/finish']!(body);
            return {
              json: { ...(finished.json as object), sessionToken: token, expiresAt: NOW + 60_000 },
            };
          },
          ...routes,
        },
        { storage: localStoragePocketStorage(), now: () => NOW },
      ).client;

    /** Tab A signs in; tab B, launched on A's session, signs out and in again. */
    async function supersededInAnotherTab(routes: Record<string, RouteHandler> = {}) {
      vi.stubGlobal('localStorage', fakeLocalStorage().store);
      const a = tab(TOKEN_A, routes);
      await a.signin();
      const b = tab(TOKEN_B);
      expect(b.sessionToken).toBe(TOKEN_A);
      b.signOut();
      await b.signin();
      expect(localStoragePocketStorage().getSession()?.token).toBe(TOKEN_B);
      return a;
    }

    it('leaves another tab’s newer session stored when a 401 expires this tab’s', async () => {
      const a = await supersededInAnotherTab({
        '/api/burrows': () => ({ status: 401, json: { error: 'unauthorized' } }),
      });

      await expect(a.listBurrows()).rejects.toBeInstanceOf(SessionExpiredError);
      expect(a.sessionToken).toBeNull();
      expect(localStoragePocketStorage().getSession()?.token).toBe(TOKEN_B);
    });

    it('leaves another tab’s newer session stored when this tab signs out', async () => {
      const a = await supersededInAnotherTab();

      a.signOut();
      expect(a.sessionToken).toBeNull();
      expect(localStoragePocketStorage().getSession()?.token).toBe(TOKEN_B);
    });
  });

  it.each([
    ['unparseable', '{'],
    ['another version', JSON.stringify({ v: 2, ...SESSION })],
    ['missing its credential', JSON.stringify({ v: 1, ...SESSION, credentialId: undefined })],
    ['holding no bearer', JSON.stringify({ v: 1, ...SESSION, token: 'tok' })],
    ['null', 'null'],
  ])('reads a stored session that is %s as none', (_, raw) => {
    const { map, store } = fakeLocalStorage();
    map.set('dormouse-pocket:session', raw);
    vi.stubGlobal('localStorage', store);

    expect(localStoragePocketStorage().getSession()).toBeNull();
  });

  it('answers reads from the in-session mirror when storage is blocked', () => {
    vi.stubGlobal('localStorage', blockedLocalStorage());
    const storage = localStoragePocketStorage();

    storage.setPasskeyPublicKey('cred-1', 'pk-1');
    storage.setRegisteredPushEndpoint('digest');

    expect(storage.getPasskeyPublicKey('cred-1')).toBe('pk-1');
    expect(storage.knownCredentialIds()).toEqual(['cred-1']);
    expect(storage.getRegisteredPushEndpoint()).toBe('digest');
    expect(storage.getPasskeyPublicKey('cred-other')).toBeNull();
  });

  it('still writes through to storage when it works, and unions both on read', () => {
    const { map, store } = fakeLocalStorage();
    map.set('dormouse-pocket:passkey:cred-old', 'pk-old');
    vi.stubGlobal('localStorage', store);
    const storage = localStoragePocketStorage();

    storage.setPasskeyPublicKey('cred-new', 'pk-new');

    expect(map.get('dormouse-pocket:passkey:cred-new')).toBe('pk-new');
    expect([...storage.knownCredentialIds()].sort()).toEqual(['cred-new', 'cred-old']);
  });
});

it('directs a missing passkey cache back through sign-in', () => {
  expect(PASSKEY_UNAVAILABLE_MESSAGE).toContain('Sign in again');
});

// --- The Noise suite ---------------------------------------------------------

describe('the Noise suite, as Pocket chooses it', () => {
  /** Every suite this Client's message 1s were sent in, oldest first, by their exact length. */
  function sentSuites(harness: E2eHarness): string[] {
    return harness
      .clientSocket()
      .frames('e2e')
      .filter((frame) => frame.step === 'init')
      .map((frame) => {
        const length = fromBase64Url(frame.ct as string).length;
        return length === 96 ? 'IK' : length === 1296 ? 'hybrid' : `${length} bytes`;
      });
  }

  /**
   * An invitation as a computer at 2.1.0 or older mints it: `v` 1. The runtime
   * builds its prologue from the object it handed back, so this is the code
   * that computer would have shown.
   */
  async function olderCode(harness: E2eHarness): Promise<PairingInvitation> {
    return Object.assign(await harness.mintInvitation(), { version: '1' as const });
  }

  /** Until restored, the Burrow's connection outcome omits `acceptsHybrid`, as a 2.1.0 one does. */
  function olderOutcomes(): () => void {
    const original = NoiseTransportSession.prototype.sendControl;
    const spy = vi.spyOn(NoiseTransportSession.prototype, 'sendControl').mockImplementation(function (
      this: NoiseTransportSession,
      value: Record<string, unknown>,
    ) {
      const { acceptsHybrid: _said, ...older } = value;
      return original.call(this, older);
    });
    return () => spy.mockRestore();
  }

  it('pairs from a v 2 code over the hybrid suite, and connects over it with no notice', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    expect(harness.knownBurrows.records.get(harness.burrowId)?.acceptsHybrid).toBe(true);
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    expect(sentSuites(harness)).toEqual(['hybrid', 'hybrid']);
  });

  it('pairs from a v 1 code over IK, and an older computer’s sessions stay IK with the notice', async () => {
    const harness = await makeE2eHarness();
    const restore = olderOutcomes();
    try {
      await harness.pairAndApprove(await olderCode(harness));
      expect(harness.knownBurrows.records.get(harness.burrowId)?.acceptsHybrid).toBeUndefined();
      for (let i = 0; i < 2; i += 1) {
        expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: true });
      }
    } finally {
      restore();
    }
    expect(sentSuites(harness)).toEqual(['IK', 'IK', 'IK']);
  });

  it('learns in a session that its computer answers the hybrid suite: no notice, and the next connection is hybrid', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await olderCode(harness));
    // Updated since: this IK session's outcome says so, so it shows no notice.
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    await waitFor(() => harness.knownBurrows.records.get(harness.burrowId)?.acceptsHybrid === true, 'the flag');
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    expect(sentSuites(harness)).toEqual(['IK', 'IK', 'hybrid']);
  });

  it('pairs in the suite its code names, and takes the code’s word for the flag', async () => {
    // The computer went back to 2.1.0: its `v` 1 code must still pair, and a
    // pairing only that computer could complete says what it answers.
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    const restore = olderOutcomes();
    try {
      await harness.pairAndApprove(await olderCode(harness));
      expect(harness.knownBurrows.records.get(harness.burrowId)?.acceptsHybrid).toBeUndefined();
      expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: true });
    } finally {
      restore();
    }
    expect(sentSuites(harness)).toEqual(['hybrid', 'IK', 'IK']);
  });

  it('never clears the flag on a connection whose outcome omits it', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await harness.mintInvitation());
    const restore = olderOutcomes();
    try {
      expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    } finally {
      restore();
    }
    await settle();
    expect(harness.knownBurrows.records.get(harness.burrowId)?.acceptsHybrid).toBe(true);
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    expect(sentSuites(harness)).toEqual(['hybrid', 'hybrid', 'hybrid']);
  });

  it('answers the connect without waiting on the flag’s write', async () => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await olderCode(harness));
    const get = harness.knownBurrows.get;
    // The established session's read never finishes; the connect must not care.
    harness.knownBurrows.get = (burrowId: string): Promise<KnownBurrowV1 | null> =>
      harness.client.connectedBurrowId === burrowId ? new Promise(() => {}) : get(burrowId);
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    expect(await harness.client.hello()).toMatchObject({ protocolVersion: 1 });
  });

  const RECORD_CHANGES: Array<[string, (record: KnownBurrowV1) => KnownBurrowV1 | null]> = [
    ['removed', () => null],
    ['replaced under another pin', (record) => ({ ...record, burrowStaticPublicKey: 'another-pin' })],
  ];

  it.each(RECORD_CHANGES)('writes the flag onto no record %s while the session came up', async (_case, change) => {
    const harness = await makeE2eHarness();
    await harness.pairAndApprove(await olderCode(harness));
    const { records } = harness.knownBurrows;
    const get = harness.knownBurrows.get;
    // The flag's write reads the record once the session is established, so
    // the change lands between connect's own read and that write.
    harness.knownBurrows.get = async (burrowId: string): Promise<KnownBurrowV1 | null> => {
      if (harness.client.connectedBurrowId === burrowId && records.has(burrowId)) {
        const changed = change(records.get(burrowId)!);
        if (changed) records.set(burrowId, changed);
        else records.delete(burrowId);
      }
      return await get(burrowId);
    };
    const put = vi.spyOn(harness.knownBurrows, 'put');
    expect(await harness.client.connect(harness.burrowId)).toMatchObject({ ok: true, classical: false });
    await settle();
    await settle();
    expect(put).not.toHaveBeenCalled();
    expect([...records.values()].some((record) => record.acceptsHybrid === true)).toBe(false);
  });
});
