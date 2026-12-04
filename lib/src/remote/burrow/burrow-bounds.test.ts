/**
 * The Burrow bounds, instrumented: what a rejected frame actually *costs*
 * (`docs/specs/remote-security-model.md` → Burrow bounds).
 *
 * The ceremonies themselves are `burrow-runtime.test.ts`. What this file adds is
 * measurement — a counting wrapper over the injected `WebCryptoLike` and a spy
 * on `NoiseTransportSession.receive` — because "performs no WebCrypto
 * operation and allocates nothing" is not a property the wire can show. Every
 * deadline runs on an injected clock and an injected timer, so expiry is
 * deterministic rather than a five-minute wait.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CEREMONY_FIELD_LIMIT,
  DEFAULT_CHALLENGE_TTL_MS,
  DEFAULT_PAIRING_TTL_MS,
  E2E_INIT_BURST,
  ESTABLISHED_E2E_IDLE_TIMEOUT_MS,
  E2E_KEEPALIVE_INTERVAL_MS,
  MAX_DIRECT_PENDING_FRAMES,
  MAX_ESTABLISHED_E2E_SESSIONS,
  MAX_E2E_CIPHERTEXT_LENGTH,
  MAX_CLIENT_ID_LENGTH,
  MAX_PENDING_PAIRINGS,
  MAX_RELAY_TO_BURROW_FRAME_LENGTH,
  PAIRING_DEVICE_LABELS,
  PRESENCE_WINDOW,
  RELAY_PING,
  RELAY_PING_INTERVAL_MS,
  RELAY_PONG,
  NoiseTransportSession,
  fromBase64Url,
  utf8Encode,
  generateNoiseKeyPair,
  isPairingOutcomeV1,
  mintNoiseStaticKeyPair,
  toBase64Url,
  type BurrowAclRecord,
  type ConnectionOffer,
  type NoiseKeyPair,
  type PresenceBinding,
} from 'remote-lib-common';
import {
  BurrowRuntime,
  MAX_PENDING_CONNECTION_HANDSHAKES,
  MAX_QUEUED_RELAY_FRAMES,
  MAX_QUEUED_RELAY_FRAME_CHARS,
} from './burrow-runtime';
import type { RemoteApiSessionLike } from './established-session';
import type { BurrowEnrollment } from './enrollment';
import type { PendingPairing } from './pairing-approval';
import { FakeSocket } from '../test-fake-socket';
import { createTestClock } from '../test-timers';
import { FakeDirectNetwork } from '../direct/test-fake-peer';
import type { DirectPeerFactory } from '../direct/direct-peer';
import {
  createTestAuthenticator,
  e2eFramesFor,
  flushUntil,
  openConnectionSession,
  pairingSecretFor,
  openDirectPath,
  openPairingSession,
  pairThroughSocket,
  presenceProofFor,
  randomBase64Url,
  readOutcome,
  sendE2eFrame,
  settle,
  settleUntil,
  settleUntilQuiet,
  testRoutingId,
  type TestAuthenticator,
} from '../test-e2e-client';

const ORIGIN = 'https://burrow-machine.example';
const RP_ID = 'burrow.example';
const START = 1_700_000_000_000;

/**
 * Counting wrappers over the WebCrypto the security primitives reach for, plus
 * the transport's own decrypt. `getWebCrypto()` answers `globalThis.crypto`, so
 * this is the seam every `deriveBits`, `digest`, `sign`, and `verify` in the
 * Burrow's ceremonies goes through; `NoiseTransportSession.receive` is where
 * ChaChaPoly is spent.
 */
function countCrypto() {
  const subtle = globalThis.crypto.subtle;
  const spies = {
    deriveBits: vi.spyOn(subtle, 'deriveBits'),
    digest: vi.spyOn(subtle, 'digest'),
    sign: vi.spyOn(subtle, 'sign'),
    verify: vi.spyOn(subtle, 'verify'),
    generateKey: vi.spyOn(subtle, 'generateKey'),
    decrypt: vi.spyOn(NoiseTransportSession.prototype, 'receive'),
  };
  return {
    /** Calls since the last {@link reset}, by operation. */
    counts(): Record<keyof typeof spies, number> {
      return Object.fromEntries(
        Object.entries(spies).map(([name, spy]) => [name, spy.mock.calls.length]),
      ) as Record<keyof typeof spies, number>;
    },
    /** Every counter, summed — what "zero crypto" is asserted against. */
    total(): number {
      return Object.values(spies).reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    },
    reset(): void {
      for (const spy of Object.values(spies)) spy.mockClear();
    },
    restore(): void {
      for (const spy of Object.values(spies)) spy.mockRestore();
    },
  };
}

/**
 * A message 1 of the full length a pairing's (empty-payload) one has —
 * `e`, sealed `e1`, sealed `s`, the payload tag — so it clears the length
 * check and spends the DH before its first decrypt fails. Random, so `e` is
 * a usable point rather than a rejected low-order one.
 */
function undecryptableMessage1(): string {
  return toBase64Url(globalThis.crypto.getRandomValues(new Uint8Array(32 + (1184 + 16) + (32 + 16) + 16)));
}

/** The one timer an open relay socket always holds: its heartbeat. */
const HEARTBEAT = 1;

describe('BurrowRuntime bounds', () => {
  let enrollment: BurrowEnrollment;
  let socket: FakeSocket;
  let burrow: BurrowRuntime;
  let clock: ReturnType<typeof createTestClock>;
  let crypto: ReturnType<typeof countCrypto>;
  let approvals: Omit<PendingPairing, 'kind'>[] = [];
  let sessions: Array<{
    handled: unknown[];
    disposed: boolean;
    send: (payload: unknown) => void;
    label: string;
    end: () => void;
  }> = [];
  let authenticator: TestAuthenticator;
  /** What the injected remote-api does with a message; the real one may reply. */
  let onHandle: ((data: unknown, send: (payload: unknown) => void) => void) | null = null;

  beforeAll(async () => {
    const material = await mintNoiseStaticKeyPair();
    enrollment = {
      relayUrl: ORIGIN,
      burrowId: testRoutingId(),
      burrowToken: 'tok',
      origin: ORIGIN,
      rpId: RP_ID,
      label: 'Ned’s laptop',
      noiseStaticPrivateKey: material.privateKeyPkcs8,
      noiseStaticPublicKey: material.publicKey,
    };
    authenticator = await createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN });
  });

  beforeEach(() => {
    approvals = [];
    sessions = [];
    onHandle = null;
    clock = createTestClock(START);
    crypto = countCrypto();
    burrow = makeBurrow();
  });

  afterEach(() => {
    burrow.stop();
    crypto.restore();
  });

  function makeBurrow(
    enrollmentOverrides?: Partial<BurrowEnrollment>,
    options: { createDirectPeer?: DirectPeerFactory } = {},
  ): BurrowRuntime {
    const created = new BurrowRuntime({
      enrollment: { ...enrollment, ...enrollmentOverrides },
      reconnect: false,
      ...(options.createDirectPeer ? { directPeering: { createPeer: options.createDirectPeer } } : {}),
      createWebSocket: () => (socket = new FakeSocket()),
      loadAcl: () => [] as BurrowAclRecord[],
      saveAcl: () => {},
      requestApproval: (pending) => approvals.push(pending),
      dismissApproval: () => {},
      createSession: ({ send, label, end }) => {
        const entry = { handled: [] as unknown[], disposed: false, send, label, end };
        sessions.push(entry);
        return {
          handle: (data) => {
            entry.handled.push(data);
            onHandle?.(data, send);
          },
          dispose: () => {
            entry.disposed = true;
          },
        } satisfies RemoteApiSessionLike;
      },
      now: clock.now,
      setTimer: clock.setTimer,
    });
    created.start();
    socket.open();
    return created;
  }

  /** Connect with a fresh proof, or — with `window` — by riding the presence window. */
  async function connectClient(
    clientId: string,
    clientStatic: NoiseKeyPair,
    { window = false }: { window?: boolean } = {},
  ): Promise<{
    session: NoiseTransportSession;
    connectionId: string;
    offer: ConnectionOffer | null;
    outcome: Record<string, unknown>;
  }> {
    // One token per `init`, and the bucket sustains one per second.
    clock.advance(1_000);
    const connectionId = testRoutingId();
    const { session, burrowChallenge, offer } = await openConnectionSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId,
      connectionId,
      clientStatic,
      pairingSecret: pairingSecretFor(burrow.activeRecords, clientStatic),
      burrowStaticPublicKey: enrollment.noiseStaticPublicKey!,
    });
    const binding: PresenceBinding = {
      kind: 'connection',
      burrowId: enrollment.burrowId,
      connectionId,
      burrowChallenge,
      handshakeHash: toBase64Url(session.handshakeHash),
      passkeyCredentialId: authenticator.credentialId,
    };
    const presence = window ? PRESENCE_WINDOW : await presenceProofFor(authenticator, binding);
    sendE2eFrame(socket, {
      clientId,
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: connectionId,
      step: 'transport',
      ct: toBase64Url(session.sendControl({ presence })),
    });
    const outcome = await readOutcome(socket, session, 'connection', connectionId);
    return { session, connectionId, offer, outcome };
  }

  /** One authorized session, from a fresh Client static through both ceremonies. */
  async function establish(
    clientId: string,
    clientStatic?: NoiseKeyPair,
  ): Promise<{ session: NoiseTransportSession; clientStatic: NoiseKeyPair; connectionId: string }> {
    const paired = clientStatic ?? (await pairClient(clientId));
    const { session, connectionId, outcome } = await connectClient(clientId, paired);
    expect(outcome).toEqual({ ok: true, burrowLabel: 'Ned’s laptop' });
    return { session, clientStatic: paired, connectionId };
  }

  /** Pair one fresh Client static against this Burrow's one passkey. */
  async function pairClient(clientId: string): Promise<NoiseKeyPair> {
    return (await pairAndReadOutcome(clientId)).clientStatic;
  }

  /** The pairing ceremony, approved locally, through to the outcome it answers. */
  async function pairAndReadOutcome(
    clientId: string,
  ): Promise<{ clientStatic: NoiseKeyPair; outcome: Record<string, unknown> }> {
    clock.advance(1_000);
    const invitation = await burrow.mintInvitation(
      randomBase64Url(32),
      clock.now() + DEFAULT_PAIRING_TTL_MS,
    );
    const before = approvals.length;
    const { session, clientStatic } = await pairThroughSocket({
      socket,
      burrowId: enrollment.burrowId,
      clientId,
      invitation,
      authenticator,
      until: () => approvals.length > before,
    });
    approvals[approvals.length - 1]!.approve('42');
    const outcome = await readOutcome(socket, session, 'pairing', invitation.inviteId);
    return { clientStatic, outcome };
  }

  /** Deliver a raw frame straight to the Burrow socket — no relay, no guards. */
  function deliver(frame: Record<string, unknown>): void {
    socket.receive(frame);
  }

  // --- What a rejected frame costs -----------------------------------------

  it('spends no crypto and allocates nothing on a frame the wire guard refuses', async () => {
    // Delivered straight onto the Burrow's socket, so the relay's own `ct`/`id`
    // guards are simply absent: the Burrow runs its own or it has none.
    const base = {
      t: 'e2e',
      clientId: 'c1',
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: testRoutingId(),
      step: 'init',
      ct: 'AAAA',
    };
    crypto.reset();
    for (const frame of [
      // Over the ciphertext bound: a Noise message can never exceed 65,535
      // bytes, so this is measured before any base64 decode.
      { ...base, ct: 'a'.repeat(MAX_E2E_CIPHERTEXT_LENGTH + 1) },
      { ...base, ct: '' },
      { ...base, ct: 'not base64url!' },
      { ...base, id: `${testRoutingId()}x` },
      { ...base, id: 'short' },
      { ...base, clientId: 'x'.repeat(MAX_CLIENT_ID_LENGTH + 1) },
      { ...base, clientId: 42 },
      { ...base, burrowId: 'not-a-burrow-id' },
      { ...base, kind: 'terminal' },
      { ...base, step: 'response' },
      { t: 'client-gone', clientId: 'y'.repeat(MAX_CLIENT_ID_LENGTH + 1) },
      { t: 'nonsense' },
    ]) {
      deliver(frame);
    }
    await settle();

    expect(crypto.total()).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.pendingChallengeCount).toBe(0);
    expect(socket.sent).toEqual([]);
  });

  it('drops an oversized raw frame without parsing it', () => {
    // Every guard above reads a value `JSON.parse` already produced, so the
    // parse itself is what a hostile relay would spend — in the process that
    // owns every PTY. The bound is measured on the raw string, so the spy on
    // JSON.parse is the assertion: a 100 MiB frame is never handed to it.
    // A maximal *legal* frame — one full ciphertext plus its routing fields —
    // has to stay under the cap, or the bound would break the protocol.
    const maximalLegal = JSON.stringify({
      t: 'e2e',
      clientId: 'x'.repeat(MAX_CLIENT_ID_LENGTH),
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: testRoutingId(),
      step: 'init',
      ct: 'A'.repeat(MAX_E2E_CIPHERTEXT_LENGTH),
    });
    expect(maximalLegal.length).toBeLessThanOrEqual(MAX_RELAY_TO_BURROW_FRAME_LENGTH);

    const parse = vi.spyOn(JSON, 'parse');
    try {
      const pad = (length: number) => `{"t":"nonsense","pad":"${'a'.repeat(length)}"}`;
      socket.receiveRaw(pad(MAX_RELAY_TO_BURROW_FRAME_LENGTH));
      socket.receiveRaw(new ArrayBuffer(8));
      expect(parse).not.toHaveBeenCalled();

      // At the cap it still parses: this bounds hostility, not use.
      const atCap = pad(MAX_RELAY_TO_BURROW_FRAME_LENGTH - '{"t":"nonsense","pad":""}'.length);
      expect(atCap.length).toBe(MAX_RELAY_TO_BURROW_FRAME_LENGTH);
      socket.receiveRaw(atCap);
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });

  it('spends no crypto on an unknown id or a pre-authorization transport frame', async () => {
    crypto.reset();
    // A connection id nothing is pending under, and a transport frame from a
    // client that has never completed a handshake: both are dropped before any
    // decrypt, because there is no session to decrypt them on.
    for (let i = 0; i < 20; i += 1) {
      deliver({
        t: 'e2e',
        clientId: `stranger-${i}`,
        burrowId: enrollment.burrowId,
        kind: 'connection',
        id: testRoutingId(),
        step: 'transport',
        ct: toBase64Url(new Uint8Array(64)),
      });
      deliver({
        t: 'e2e',
        clientId: `stranger-${i}`,
        burrowId: enrollment.burrowId,
        kind: 'pairing',
        id: testRoutingId(),
        step: 'init',
        ct: undecryptableMessage1(),
      });
    }
    await settle();

    expect(crypto.total()).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('answers eight handshakes back to back and buys the ninth nothing', async () => {
    // One invitation, flooded: a message 1 that fails to decrypt leaves it
    // live, so nothing but the bucket separates these frames from each other.
    const invitation = await burrow.mintInvitation(
      randomBase64Url(32),
      clock.now() + DEFAULT_PAIRING_TTL_MS,
    );
    let sent = 0;
    const flood = async (count: number, inviteId = invitation.inviteId): Promise<number> => {
      crypto.reset();
      for (let i = 0; i < count; i += 1) {
        deliver({
          t: 'e2e',
          clientId: `flood-${sent++}`,
          burrowId: enrollment.burrowId,
          kind: 'pairing',
          id: inviteId,
          step: 'init',
          ct: undecryptableMessage1(),
        });
      }
      // Quiescence, not a fixed settle: the Burrow answers a refused init with
      // nothing, so the count itself is the only signal the burst is done.
      return await settleUntilQuiet(() => crypto.total());
    };

    // What one refused init costs is the unit everything else is measured in.
    const unit = await flood(1);
    expect(crypto.counts().deriveBits).toBeGreaterThan(0);
    expect(await flood(E2E_INIT_BURST - 1)).toBe(unit * (E2E_INIT_BURST - 1));

    // The burst is spent: the rest cost a map lookup each and nothing more.
    expect(await flood(4)).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.invitationState(invitation.inviteId)).toBe('live');

    // And it refills at one per second, not faster.
    clock.advance(3_000);
    expect(await flood(8)).toBe(unit * 3);

    // An hour of quiet does not mint an hour of tokens: the burst is the cap.
    // (A fresh invitation, because the reaper took the last one with it.)
    clock.advance(60 * 60 * 1_000);
    const later = await burrow.mintInvitation(
      randomBase64Url(32),
      clock.now() + DEFAULT_PAIRING_TTL_MS,
    );
    expect(await flood(E2E_INIT_BURST + 12, later.inviteId)).toBe(unit * E2E_INIT_BURST);

    // And a clock that goes backwards costs refill, never correctness: it must
    // not hand out a token it never earned.
    clock.rewind(10 * 60 * 1_000);
    expect(await flood(4, later.inviteId)).toBe(0);
  });

  it.each(['count', 'size'] as const)(
    'closes synchronously when queued frames exceed the %s bound behind stalled crypto',
    async (bound) => {
      const live = await establish('c1');
      const invitation = await burrow.mintInvitation(
        randomBase64Url(32),
        clock.now() + DEFAULT_PAIRING_TTL_MS,
      );
      const subtle = globalThis.crypto.subtle;
      const digest = subtle.digest.bind(subtle);
      let entered = false;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      vi.spyOn(subtle, 'digest').mockImplementationOnce(async (...args) => {
        entered = true;
        await gate;
        return digest(...args);
      });
      try {
        clock.advance(1_000);
        deliver({
          t: 'e2e', clientId: 'stalled', burrowId: enrollment.burrowId,
          kind: 'pairing', id: invitation.inviteId, step: 'init',
          ct: undecryptableMessage1(),
        });
        await settleUntil(() => entered);
        const frame = bound === 'count'
          ? { t: 'client-gone', clientId: 'absent' }
          : {
              t: 'e2e', clientId: 'absent', burrowId: enrollment.burrowId,
              kind: 'connection', id: testRoutingId(), step: 'transport',
              ct: 'A'.repeat(MAX_E2E_CIPHERTEXT_LENGTH),
            };
        const raw = JSON.stringify(frame);
        const capacity = bound === 'count'
          ? MAX_QUEUED_RELAY_FRAMES
          : Math.floor(MAX_QUEUED_RELAY_FRAME_CHARS / raw.length);
        for (let i = 0; i < capacity; i += 1) socket.receiveRaw(raw);
        expect(socket.readyState).toBe(1);
        // Real WebSockets close asynchronously. Teardown cannot wait for that
        // event: old frames and established handlers must die immediately.
        socket.closeEmits = false;
        socket.receiveRaw(raw);
        expect(socket.readyState).toBe(3);
        expect(sessions[0]!.disposed).toBe(true);
        expect(burrow.trackedClientCount).toBe(0);
        expect(burrow.outstandingInvitationCount).toBe(0);

        // Frames already buffered on the closing socket cannot refill the FIFO.
        const retiredSocket = socket;
        burrow.start();
        socket.open();
        for (let i = 0; i < capacity + 1; i += 1) retiredSocket.receiveRaw(raw);
        expect(socket.readyState).toBe(1);
        const before = crypto.total();
        deliver({
          t: 'e2e', clientId: 'new-socket', burrowId: enrollment.burrowId,
          kind: 'connection', id: testRoutingId(), step: 'init',
          ct: undecryptableMessage1(),
        });
        await settle();
        expect(crypto.total()).toBe(before);
        // Losing another socket still cannot start a second crypto operation.
        socket.drop();
        burrow.start();
        socket.open();
        release();
        await settleUntilQuiet(() => crypto.total());
        expect(burrow.trackedClientCount).toBe(0);
        expect(socket.sent).toEqual([]);

        // The replacement drains normally once the sole old crypto step ends.
        const connected = await connectClient('c1-again', live.clientStatic);
        expect(connected.outcome).toMatchObject({ ok: true });
      } finally {
        release();
        await settleUntilQuiet(() => crypto.total());
      }
    },
  );

  it('drains a maximum-size fragmented application message in arrival order', async () => {
    const live = await establish('c1');
    const payload = { data: 'x'.repeat(1024 * 1024 - 64) };
    const frames = [
      ...live.session.sendApp(utf8Encode(JSON.stringify(payload))),
      ...live.session.sendApp(utf8Encode('{"next":true}')),
    ];
    for (const ciphertext of frames) {
      sendE2eFrame(socket, {
        clientId: 'c1', burrowId: enrollment.burrowId, kind: 'connection',
        id: live.connectionId, step: 'transport', ct: toBase64Url(ciphertext),
      });
    }
    await settleUntil(() => sessions[0]!.handled.length === 2);
    expect(sessions[0]!.handled).toEqual([payload, { next: true }]);
    expect(socket.readyState).toBe(1);
  });

  // --- The established-session cap -----------------------------------------

  it('holds sixteen sessions, answers burrow-busy past that, and evicts nobody', async () => {
    const held = [];
    for (let i = 0; i < MAX_ESTABLISHED_E2E_SESSIONS; i += 1) {
      held.push(await establish(`c${i}`));
    }
    expect(burrow.establishedSessionCount).toBe(MAX_ESTABLISHED_E2E_SESSIONS);

    // A seventeenth identity: authorized, and still refused — a session an
    // authenticated Client holds must not be displaceable by the next one.
    const stranger = await pairClient('c-late');
    const { outcome } = await connectClient('c-late', stranger);
    expect(outcome).toEqual({ ok: false, code: 'burrow-busy' });
    // Riding the presence window its pairing opened buys no more than a proof.
    expect(await connectClient('c-late', stranger, { window: true })).toMatchObject({
      offer: PRESENCE_WINDOW,
      outcome: { ok: false, code: 'burrow-busy' },
    });
    expect(burrow.establishedSessionCount).toBe(MAX_ESTABLISHED_E2E_SESSIONS);
    expect(sessions.filter((s) => s.disposed)).toHaveLength(0);
  });

  it('replaces a Client static’s own session, and only after fresh presence', async () => {
    const first = await establish('c1');
    await establish('c2');
    expect(burrow.establishedSessionCount).toBe(2);

    // The same static under a new relay-chosen clientId: a phone whose socket
    // dropped and came back. Its own zombie goes; the unrelated one does not.
    const replacement = await establish('c1-again', first.clientStatic);
    expect(burrow.establishedSessionCount).toBe(2);
    expect(sessions[0]!.disposed).toBe(true);
    expect(sessions[1]!.disposed).toBe(false);
    expect(replacement.session.isPoisoned).toBe(false);

    // A handshake that never proves presence replaces nothing: the incumbent
    // is only dropped at promotion.
    clock.advance(1_000);
    const connectionId = testRoutingId();
    await openConnectionSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'c1-third',
      connectionId,
      clientStatic: first.clientStatic,
      pairingSecret: pairingSecretFor(burrow.activeRecords, first.clientStatic),
      burrowStaticPublicKey: enrollment.noiseStaticPublicKey!,
    });
    await settle();
    expect(burrow.establishedSessionCount).toBe(2);
    expect(sessions[2]!.disposed).toBe(false);
  });

  it('tells a replaced session’s Client it is over', async () => {
    // Another tab of the same Pocket is still listening on its own socket, and
    // would otherwise wait on requests nothing answers.
    const first = await establish('c1');
    await establish('c1-again', first.clientStatic);
    expect(sessions[0]!.disposed).toBe(true);
    expect(await readOutcome(socket, first.session, 'connection', first.connectionId, 1)).toEqual({
      v: 1,
      t: 'session-end',
    });
  });

  it('ends a session on purpose through its context: the goodbye, then the dispose', async () => {
    const first = await establish('c1');
    await establish('c2');
    // The ACL record's label, as the pane that session holds names it.
    expect(sessions[0]!.label).toBe(PAIRING_DEVICE_LABELS[1]);

    sessions[0]!.end();
    expect(sessions[0]!.disposed).toBe(true);
    expect(sessions[1]!.disposed).toBe(false);
    expect(burrow.establishedSessionCount).toBe(1);
    expect(await readOutcome(socket, first.session, 'connection', first.connectionId, 1)).toEqual({
      v: 1,
      t: 'session-end',
    });

    // A stale end names a session that is gone, and ends nothing that replaced it.
    const again = await establish('c1', first.clientStatic);
    sessions[0]!.end();
    expect(sessions[2]!.disposed).toBe(false);
    expect(e2eFramesFor(socket, 'connection', again.connectionId, 'transport')).toHaveLength(1);
  });

  it('holds one session per relay clientId, and the cap displaces nobody', async () => {
    // Two authorized phones. A relay that stamps one phone's frames with the
    // other's `clientId` takes down the session it reused — the entry holds
    // one session and a promotion replaces it, whatever identity it belonged
    // to. That is availability the relay already has; what must never happen
    // is the *cap* displacing an authorized phone, which is a different rule.
    await establish('c1');
    await establish('c2');
    const third = await pairClient('c3');
    expect(burrow.establishedSessionCount).toBe(2);

    // A third authorized identity arriving under c2's relay-chosen key.
    const { outcome } = await connectClient('c2', third);
    expect(outcome).toEqual({ ok: true, burrowLabel: 'Ned’s laptop' });
    expect(sessions[1]!.disposed, 'c2 held one session, and now holds this one').toBe(true);
    expect(sessions[0]!.disposed, 'nobody else was touched').toBe(false);
    expect(burrow.establishedSessionCount).toBe(2);
    expect(burrow.trackedClientCount).toBe(2);
  });

  // --- Teardown ------------------------------------------------------------

  it('spends nothing on a transport frame naming no session, and destroys none', async () => {
    await establish('c1');
    await establish('c2');
    crypto.reset();

    sendE2eFrame(socket, {
      clientId: 'c1',
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: testRoutingId(),
      step: 'transport',
      ct: toBase64Url(new Uint8Array(64)),
    });
    await settle();
    // The id names no session at all, so not even a decrypt is spent.
    expect(crypto.total()).toBe(0);
    expect(burrow.establishedSessionCount).toBe(2);
  });

  it('destroys a session on its first invalid ciphertext, at the cost of one decrypt', async () => {
    const first = await establish('c1');
    await establish('c2');
    crypto.reset();

    sendE2eFrame(socket, {
      clientId: 'c1',
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: first.connectionId,
      step: 'transport',
      ct: toBase64Url(new Uint8Array(64)),
    });
    await settleUntil(() => sessions[0]!.disposed);
    expect(crypto.counts().decrypt).toBe(1);
    expect(sessions[0]!.disposed).toBe(true);
    expect(sessions[1]!.disposed).toBe(false);
    expect(burrow.establishedSessionCount).toBe(1);

    // And a second frame on the dead id costs nothing at all.
    crypto.reset();
    sendE2eFrame(socket, {
      clientId: 'c1',
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: first.connectionId,
      step: 'transport',
      ct: toBase64Url(new Uint8Array(64)),
    });
    await settle();
    expect(crypto.total()).toBe(0);
  });

  it('client-gone removes exactly one session; losing the relay removes them all', async () => {
    await establish('c1');
    await establish('c2');
    await establish('c3');

    deliver({ t: 'client-gone', clientId: 'c2' });
    await settleUntil(() => sessions[1]!.disposed);
    expect(burrow.establishedSessionCount).toBe(2);
    expect(sessions.map((s) => s.disposed)).toEqual([false, true, false]);

    socket.drop();
    await settle();
    expect(burrow.establishedSessionCount).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
    expect(sessions.every((s) => s.disposed)).toBe(true);
  });

  // --- The reaper ----------------------------------------------------------

  it('holds its pending-pairing cap: one more supersedes the oldest, and says so', async () => {
    const opened: Array<{ inviteId: string; session: NoiseTransportSession }> = [];
    for (let i = 0; i <= MAX_PENDING_PAIRINGS; i += 1) {
      // One token per `init`, and the bucket sustains one per second.
      clock.advance(1_000);
      const invitation = await burrow.mintInvitation(
        randomBase64Url(32),
        clock.now() + DEFAULT_PAIRING_TTL_MS,
      );
      const session = await openPairingSession({
        socket,
        burrowId: enrollment.burrowId,
        clientId: `p${i}`,
        invitation,
        clientStatic: await generateNoiseKeyPair(),
      });
      opened.push({ inviteId: invitation.inviteId, session: session! });
    }
    expect(burrow.trackedClientCount).toBe(MAX_PENDING_PAIRINGS);
    // Answered: a person may be looking at the modal it removes.
    expect(await readOutcome(socket, opened[0]!.session, 'pairing', opened[0]!.inviteId)).toEqual({
      ok: false,
      code: 'superseded',
    });
  });

  it('holds its pending-connection cap: one more evicts the oldest, unanswered', async () => {
    const connectionIds: string[] = [];
    for (let i = 0; i <= MAX_PENDING_CONNECTION_HANDSHAKES; i += 1) {
      clock.advance(1_000);
      const connectionId = testRoutingId();
      await openConnectionSession({
        socket,
        burrowId: enrollment.burrowId,
        clientId: `k${i}`,
        connectionId,
        clientStatic: await generateNoiseKeyPair(),
        burrowStaticPublicKey: enrollment.noiseStaticPublicKey!,
      });
      connectionIds.push(connectionId);
    }
    expect(burrow.trackedClientCount).toBe(MAX_PENDING_CONNECTION_HANDSHAKES);
    // Its challenge went with it.
    expect(burrow.pendingChallengeCount).toBe(MAX_PENDING_CONNECTION_HANDSHAKES);
    // The evicted peer never authenticated, so it buys no reply.
    expect(e2eFramesFor(socket, 'connection', connectionIds[0]!, 'transport')).toEqual([]);
  });

  it('expires pending pairings and connections on the clock, with no frame to prompt it', async () => {
    const invitation = await burrow.mintInvitation(
      randomBase64Url(32),
      clock.now() + DEFAULT_PAIRING_TTL_MS,
    );
    const pairing = await openPairingSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'p1',
      invitation,
      clientStatic: await generateNoiseKeyPair(),
    });
    const clientStatic = await generateNoiseKeyPair();
    clock.advance(1_000);
    const connectionId = testRoutingId();
    const connection = await openConnectionSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'k1',
      connectionId,
      clientStatic,
      pairingSecret: pairingSecretFor(burrow.activeRecords, clientStatic),
      burrowStaticPublicKey: enrollment.noiseStaticPublicKey!,
    });
    expect(burrow.trackedClientCount).toBe(2);

    // The challenge TTL passes first: the pending connection is answered with
    // the same refusal a late request would have earned.
    clock.advance(DEFAULT_CHALLENGE_TTL_MS + 1);
    expect(await readOutcome(socket, connection.session, 'connection', connectionId)).toEqual({
      ok: false,
      code: 'presence-rejected',
    });

    // Then the pairing TTL: a person was waiting on that one, so it is told why.
    clock.advance(DEFAULT_PAIRING_TTL_MS);
    expect(await readOutcome(socket, pairing!, 'pairing', invitation.inviteId)).toEqual({
      ok: false,
      code: 'invitation-expired',
    });
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.outstandingInvitationCount).toBe(0);
    // Every deadline it held is gone: what is left to wake the process is
    // the relay socket's heartbeat alone.
    expect(clock.armed).toBe(HEARTBEAT);
    // The abandoned challenge went with the record that named it, rather than
    // waiting on the issuer's own sweep.
    expect(burrow.pendingChallengeCount).toBe(0);
  });

  it('reaps every deadline a single clock jump passes, in one timer chain', async () => {
    // One timer covers deadlines of three different kinds and three different
    // instants: the first firing has to arm the next, or a laptop waking from
    // sleep reclaims only whatever happened to be soonest.
    await burrow.mintInvitation(randomBase64Url(32), clock.now() + DEFAULT_PAIRING_TTL_MS);
    await establish('c1');
    clock.advance(1_000);
    await openConnectionSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'k1',
      connectionId: testRoutingId(),
      clientStatic: await generateNoiseKeyPair(),
      burrowStaticPublicKey: enrollment.noiseStaticPublicKey!,
    });
    expect(burrow.outstandingInvitationCount).toBe(1);
    expect(burrow.trackedClientCount).toBe(2);

    // Past all three at once — the challenge TTL, the idle timeout, and the
    // pairing TTL are 2, 2, and 5 minutes apart.
    clock.advance(DEFAULT_PAIRING_TTL_MS + ESTABLISHED_E2E_IDLE_TIMEOUT_MS);
    expect(burrow.outstandingInvitationCount).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.pendingChallengeCount).toBe(0);
    expect(sessions.every((s) => s.disposed)).toBe(true);
    expect(clock.armed).toBe(HEARTBEAT);
  });

  it('expires a deadline that falls exactly on now', async () => {
    await burrow.mintInvitation(randomBase64Url(32), clock.now() + DEFAULT_PAIRING_TTL_MS);
    clock.advance(DEFAULT_PAIRING_TTL_MS - 1);
    expect(burrow.outstandingInvitationCount).toBe(1);

    // Not a millisecond past it: `<= now` has to mean expired everywhere, or a
    // reaper that arms for an instant it will not reap spins on that instant.
    clock.advance(1);
    expect(burrow.outstandingInvitationCount).toBe(0);
    expect(clock.armed).toBe(HEARTBEAT);
  });

  it('reaps sixteen silent sessions on the idle timeout, without a restart', async () => {
    const established = [];
    for (let i = 0; i < MAX_ESTABLISHED_E2E_SESSIONS; i += 1) established.push(await establish(`z${i}`));
    expect(burrow.establishedSessionCount).toBe(MAX_ESTABLISHED_E2E_SESSIONS);

    // No frame arrives, and no socket event: only the reaper's own timer runs.
    clock.advance(ESTABLISHED_E2E_IDLE_TIMEOUT_MS + 1);
    expect(burrow.establishedSessionCount).toBe(0);
    // Each is told, in case it was only quiet.
    for (const { session, connectionId } of established) {
      expect(await readOutcome(socket, session, 'connection', connectionId, 1)).toEqual({
        v: 1,
        t: 'session-end',
      });
    }
    expect(burrow.trackedClientCount).toBe(0);
    expect(sessions.every((s) => s.disposed)).toBe(true);
    // And the Burrow is still the same one: nothing restarted it.
    expect(burrow.status).toBe('connected');
  });

  it('only a decrypted Client message extends the idle deadline', async () => {
    await establish('c1');
    // Burrow output for three intervals: the Burrow talking to itself is not
    // evidence the phone is still there.
    for (let i = 0; i < 3; i += 1) {
      clock.advance(E2E_KEEPALIVE_INTERVAL_MS);
      sessions[0]!.send({ event: 'terminal.data', bytes: 'AA' });
    }
    expect(sessions[0]!.disposed).toBe(false);
    clock.advance(ESTABLISHED_E2E_IDLE_TIMEOUT_MS);
    expect(sessions[0]!.disposed).toBe(true);

    // A keepalive, on the other hand, is exactly the evidence the reaper wants.
    const second = await establish('c2');
    for (let i = 0; i < 6; i += 1) {
      clock.advance(E2E_KEEPALIVE_INTERVAL_MS);
      sendE2eFrame(socket, {
        clientId: 'c2',
        burrowId: enrollment.burrowId,
        kind: 'connection',
        id: second.connectionId,
        step: 'transport',
        ct: toBase64Url(second.session.sendKeepalive()),
      });
      await settle();
    }
    expect(sessions[1]!.disposed).toBe(false);
    expect(burrow.establishedSessionCount).toBe(1);
  });

  it('nothing the relay can send by itself extends the idle deadline', async () => {
    const live = await establish('c1');
    // Everything a Client that has gone silent still produces, arriving right
    // up to the deadline: a malformed envelope on the live session's own id, a
    // well-formed one from a client that never authenticated, and a socket
    // event. None of them is a decrypt on this session.
    for (let i = 0; i < 3; i += 1) {
      clock.advance(E2E_KEEPALIVE_INTERVAL_MS);
      deliver({
        t: 'e2e',
        clientId: 'c1',
        burrowId: enrollment.burrowId,
        kind: 'connection',
        id: live.connectionId,
        step: 'transport',
        ct: 'not base64url!',
      });
      deliver({
        t: 'e2e',
        clientId: 'stranger',
        burrowId: enrollment.burrowId,
        kind: 'connection',
        id: testRoutingId(),
        step: 'transport',
        ct: toBase64Url(new Uint8Array(64)),
      });
      deliver({ t: 'client-gone', clientId: 'stranger' });
      await settle();
    }
    expect(sessions[0]!.disposed).toBe(false);

    clock.advance(ESTABLISHED_E2E_IDLE_TIMEOUT_MS);
    expect(sessions[0]!.disposed).toBe(true);
    expect(burrow.establishedSessionCount).toBe(0);
  });

  // --- What the Burrow puts on the wire --------------------------------------

  it('bounds its own label, so an outcome the phone would discard is never sent', async () => {
    // The Client's outcome guards refuse any field over `CEREMONY_FIELD_LIMIT`.
    // An unbounded machine name would pair on the laptop and be thrown away by
    // the phone, leaving the two permanently disagreeing about being paired.
    burrow.stop();
    burrow = makeBurrow({ label: 'L'.repeat(CEREMONY_FIELD_LIMIT + 100) });

    const { outcome } = await pairAndReadOutcome('c1');

    expect(isPairingOutcomeV1(outcome)).toBe(true);
    expect((outcome.burrowLabel as string).length).toBeLessThanOrEqual(CEREMONY_FIELD_LIMIT);
  });

  it('treats an over-size application message as the caller’s error, not burrow loss', async () => {
    const first = await establish('c1');

    // Refused before the first `encryptWithAd`, so only a poisoned session is
    // burrow loss (`EstablishedE2eSession.#sendApp`).
    sessions[0]!.send({ oversize: 'x'.repeat(2 * 1024 * 1024) });
    await settle();
    expect(sessions[0]!.disposed).toBe(false);
    expect(burrow.establishedSessionCount).toBe(1);

    // And the stream is exactly as synchronized as it was.
    sessions[0]!.send({ ok: true });
    const frame = await flushUntil(() =>
      e2eFramesFor(socket, 'connection', first.connectionId)
        .filter((f) => f.step === 'transport')
        .at(-1),
    );
    const receipt = first.session.receive(fromBase64Url(frame.ct as string));
    expect(receipt.kind).toBe('app');
  });

  it('stops dispatching a receipt whose session died in the middle of it', async () => {
    const live = await establish('c1');
    onHandle = (_data, send) => send({ reply: true });

    // Two application messages in one stream body — which the shipped Client
    // never packs, and an authenticated peer is free to — where answering the
    // first finds a cipher that has died. The second must not reach an api the
    // Burrow has already disposed.
    vi.spyOn(NoiseTransportSession.prototype, 'receive').mockImplementationOnce(() => ({
      kind: 'app',
      messages: [utf8Encode('{"n":1}'), utf8Encode('{"n":2}')],
    }));
    vi.spyOn(NoiseTransportSession.prototype, 'sendApp').mockImplementationOnce(function (
      this: NoiseTransportSession,
    ): Uint8Array[] {
      Object.defineProperty(this, 'isPoisoned', { value: true, configurable: true });
      throw new Error('session is destroyed');
    });

    sendE2eFrame(socket, {
      clientId: 'c1',
      burrowId: enrollment.burrowId,
      kind: 'connection',
      id: live.connectionId,
      step: 'transport',
      ct: toBase64Url(new Uint8Array(64)),
    });
    await settleUntil(() => sessions[0]!.disposed);

    expect(sessions[0]!.handled).toEqual([{ n: 1 }]);
    expect(burrow.establishedSessionCount).toBe(0);
  });

  it('pings its relay socket every interval, and ends it when the first goes unanswered', () => {
    socket.answersPings = false;
    clock.advance(RELAY_PING_INTERVAL_MS);
    expect(socket.texts).toEqual([RELAY_PING]);
    clock.advance(RELAY_PING_INTERVAL_MS);
    expect(socket.readyState).toBe(3);
    expect(burrow.status).toBe('stopped');
  });

  it('a ping unanswered by the next one ends the socket', () => {
    socket.answersPings = false;
    clock.advance(RELAY_PING_INTERVAL_MS);
    socket.receiveRaw(RELAY_PONG);
    // Answered on time, twice: still connected, and the pong reached no frame handler.
    clock.advance(RELAY_PING_INTERVAL_MS);
    socket.receiveRaw(RELAY_PONG);
    clock.advance(RELAY_PING_INTERVAL_MS);
    expect(burrow.status).toBe('connected');
    // Not answered before the next one is due: closed, through the ordinary
    // close policy (this Burrow does not reconnect).
    clock.advance(RELAY_PING_INTERVAL_MS);
    expect(socket.readyState).toBe(3);
    expect(burrow.status).toBe('stopped');
    expect(socket.texts).toHaveLength(3);
  });

  it('leaves no timer armed once the Burrow stops', async () => {
    await burrow.mintInvitation(randomBase64Url(32), clock.now() + DEFAULT_PAIRING_TTL_MS);
    await establish('c1');
    expect(clock.armed).toBeGreaterThan(0);

    burrow.stop();
    expect(clock.armed).toBe(0);
  });

  // --- The direct path, which changes none of the bounds ---------------------

  /** A Burrow that can answer an offer, and the network holding both ends. */
  function directBurrow(): FakeDirectNetwork {
    burrow.stop();
    const network = new FakeDirectNetwork();
    burrow = makeBurrow(undefined, { createDirectPeer: () => network.createAnswerer() });
    return network;
  }

  it('reads a socket factory that throws as a close, and retries on its backoff', () => {
    // The service's transport guard throws under Nothing
    // (`lib/src/host/remote/service.ts`); from the reconnect timer, a throw
    // that escaped would take the host process down.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let refusing = true;
    let opened = 0;
    const refused = new BurrowRuntime({
      enrollment,
      createWebSocket: () => {
        if (refusing) throw new Error('set to Nowhere');
        opened += 1;
        return new FakeSocket();
      },
      createSession: () => ({ handle: () => {}, dispose: () => {} }),
      loadAcl: () => [],
      saveAcl: () => {},
      requestApproval: () => {},
      dismissApproval: () => {},
      now: clock.now,
      setTimer: clock.setTimer,
    });

    refused.start();
    expect(refused.status).toBe('disconnected');
    clock.advance(1_000);
    expect(refused.status).toBe('disconnected');

    refusing = false;
    clock.advance(2_000);
    expect(opened).toBe(1);
    expect(refused.status).toBe('connecting');
    refused.stop();
    warn.mockRestore();
  });

  it('extends the idle deadline on a keepalive that arrived off the channel', async () => {
    // Every bound is path-agnostic: what refreshes the deadline is a decrypted
    // Client message, not the transport that carried it
    // (`docs/specs/remote-api.md` → Transport → "Direct path").
    const network = directBurrow();
    const live = await establish('c1');
    const path = await openDirectPath({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'c1',
      connectionId: live.connectionId,
      session: live.session,
      network,
      setTimer: clock.setTimer,
    });

    for (let i = 0; i < 6; i += 1) {
      clock.advance(E2E_KEEPALIVE_INTERVAL_MS);
      path.peer.send(live.session.sendKeepalive());
      await settle();
    }
    expect(sessions[0]!.disposed).toBe(false);
    expect(burrow.establishedSessionCount).toBe(1);

    // And silence on the channel reaps it exactly as silence on the relay does.
    clock.advance(ESTABLISHED_E2E_IDLE_TIMEOUT_MS);
    expect(sessions[0]!.disposed).toBe(true);
  });

  /**
   * The Burrow's half of the same rule the Client keeps: a refused chunk
   * disposes the session synchronously, from inside the loop still chunking the
   * message, and the rest of it must not fall back onto the relay.
   */
  it('stops a multi-chunk reply when the channel refuses its first chunk', async () => {
    const network = directBurrow();
    const live = await establish('c1');
    await openDirectPath({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'c1',
      connectionId: live.connectionId,
      session: live.session,
      network,
      setTimer: clock.setTimer,
    });
    const before = e2eFramesFor(socket, 'connection', live.connectionId).length;
    // Closed under the session, which a radio gap does between two sends.
    network.answererChannel!.close();

    // Over one Noise message, so the transport chunks it into two ciphertexts.
    sessions[0]!.send({ requestId: 'r1', ok: true, result: 'x'.repeat(70_000) });
    await settle();

    expect(sessions[0]!.disposed).toBe(true);
    expect(burrow.establishedSessionCount).toBe(0);
    expect(e2eFramesFor(socket, 'connection', live.connectionId)).toHaveLength(before);
  });

  it('disposes a session whose held channel frames outrun the queue', async () => {
    const network = directBurrow();
    const live = await establish('c1');
    // The Client never announces its switch, so every channel frame is held —
    // which is what makes the cap the only thing bounding this.
    const path = await openDirectPath({
      socket,
      burrowId: enrollment.burrowId,
      clientId: 'c1',
      connectionId: live.connectionId,
      session: live.session,
      network,
      switchOutbound: false,
      setTimer: clock.setTimer,
    });

    for (let i = 0; i <= MAX_DIRECT_PENDING_FRAMES; i += 1) {
      path.peer.send(live.session.sendKeepalive());
    }
    await settle();

    expect(sessions[0]!.disposed).toBe(true);
    expect(burrow.establishedSessionCount).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
  });
});
