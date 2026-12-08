/**
 * The Client half of the two end-to-end ceremonies, as a test drives it.
 *
 * Test-only, and shared on purpose — the same reasoning as
 * `lib/src/remote/test-fake-socket.ts`. Both suites that exercise a real Burrow
 * (`remote/burrow/burrow-runtime.test.ts`, `host/remote/service.test.ts`) need the
 * same three things: a faithful WebAuthn authenticator, a presence proof built
 * over the shared challenge builder, and a real Noise IK initiator speaking the
 * `e2e` envelope. Two copies would be two opinions about what a valid ceremony
 * is, and the Burrow would be tested against whichever one was written last.
 *
 * Nothing here is stubbed: the assertion is a real ES256 signature and the
 * handshake is the shipped suite, so a case that passes here would pass against
 * a real phone.
 */

import {
  NoiseTransportSession,
  PAIRING_DEVICE_LABELS,
  concatBytes,
  createNoiseInitiator,
  type NoiseSuite,
  type BurrowAclRecord,
  type CryptoKeyLike,
  NOISE_IKHFS_PROTOCOL_NAME,
  NOISE_IKHFS_PSK2_PROTOCOL_NAME,
  NOISE_IK_PROTOCOL_NAME,
  pairingSubkeys,
  createNoiseResponder,
  decodeConnectionMessage2,
  e2eConnectionPrologue,
  ecdsaRawToDer,
  fromBase64Url,
  generateNoiseKeyPair,
  pairingInvitationPrologue,
  presenceChallenge,
  randomBase64Url,
  toBase64Url,
  utf8Decode,
  utf8Encode,
  type ConnectionOffer,
  type NoiseKeyPair,
  type NoiseSession,
  type PairingInvitation,
  type PasskeyAssertion,
  type PresenceBinding,
  type PresenceProofV1,
} from 'remote-lib-common';
import type { FakeSocket } from './test-fake-socket';
import { DirectPeer } from './direct/direct-peer';
import type { FakeDirectNetwork } from './direct/test-fake-peer';
import type { RemoteTimer } from './ws';

const subtle = globalThis.crypto.subtle;

export { randomBase64Url };

/** A routing id as the relay mints one: base64url of 16 bytes. */
export function testRoutingId(): string {
  return randomBase64Url(16);
}

/**
 * A detached copy of `bytes` as an `ArrayBuffer`. WebCrypto's DOM typings want
 * one whose backing buffer cannot be shared, which a `Uint8Array` view does not
 * promise; copying is also what keeps a caller's reused read buffer from
 * changing under an in-flight `sign`.
 */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest('SHA-256', bufferOf(bytes)));
}

export interface TestAuthenticator {
  /** Base64url SPKI, as `getPublicKey()` hands it over. */
  readonly publicKey: string;
  readonly credentialId: string;
  assert(challenge: string, origin?: string): Promise<PasskeyAssertion>;
}

/**
 * One passkey. WebAuthn is simulated faithfully enough to exercise the real
 * verifier: `clientDataJSON`, `authenticatorData` (rpIdHash / flags /
 * signCount), and a DER-encoded ES256 signature over
 * `authData || sha256(clientDataJSON)`.
 */
export async function createTestAuthenticator(options: {
  rpId: string;
  origin: string;
  /** False for an authenticator that proves presence only. */
  userVerified?: boolean;
  /** Another passkey's id, signed for with this one's own key; random by default. */
  credentialId?: string;
}): Promise<TestAuthenticator> {
  const keyPair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const spki = new Uint8Array(await subtle.exportKey('spki', keyPair.publicKey));
  const credentialId = options.credentialId ?? randomBase64Url(16);
  let signCount = 0;

  return {
    publicKey: toBase64Url(spki),
    credentialId,
    async assert(challenge, origin = options.origin) {
      const clientDataJSON = utf8Encode(
        JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }),
      );
      const rpIdHash = await sha256(utf8Encode(options.rpId));
      signCount += 1;
      const flags = 0x01 | (options.userVerified === false ? 0 : 0x04); // user present (+ user verified)
      const authenticatorData = concatBytes(
        rpIdHash,
        Uint8Array.of(
          flags,
          (signCount >>> 24) & 0xff,
          (signCount >>> 16) & 0xff,
          (signCount >>> 8) & 0xff,
          signCount & 0xff,
        ),
      );
      const rawSignature = new Uint8Array(
        await subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          keyPair.privateKey,
          bufferOf(concatBytes(authenticatorData, await sha256(clientDataJSON))),
        ),
      );
      return {
        credentialId,
        clientDataJSON: toBase64Url(clientDataJSON),
        authenticatorData: toBase64Url(authenticatorData),
        signature: toBase64Url(ecdsaRawToDer(rawSignature)),
      };
    },
  };
}

/**
 * The proof a Client puts in its first transport payload.
 *
 * The Relay's nonce is unguessable to the Burrow, which recomputes the challenge
 * rather than trusting one, so a test supplies its own. `assertionBinding`
 * signs over a *different* binding than the one sent — which is how a
 * substituted or replayed proof is spelled.
 */
export async function presenceProofFor(
  authenticator: TestAuthenticator,
  binding: PresenceBinding,
  over: { accountId?: string; assertionBinding?: PresenceBinding; origin?: string } = {},
): Promise<PresenceProofV1> {
  const relayNonce = randomBase64Url(32);
  const challenge = await presenceChallenge(over.assertionBinding ?? binding, relayNonce);
  return {
    binding,
    relayNonce,
    accountId: over.accountId ?? 'owner',
    passkeyCredentialId: authenticator.credentialId,
    passkeyPublicKey: authenticator.publicKey,
    assertion: await authenticator.assert(challenge, over.origin),
  };
}

/** Poll until `get` answers, so a Burrow that awaits WebCrypto can catch up. */
export async function flushUntil<T>(get: () => T | undefined, timeoutMs = 2000): Promise<T> {
  const value = await pollFor(get, timeoutMs);
  if (value === undefined) throw new Error('timed out waiting for a frame');
  return value;
}

/** Poll for at most `timeoutMs`, answering `undefined` if it never arrives. */
export async function pollFor<T>(get: () => T | undefined, timeoutMs: number): Promise<T | undefined> {
  const start = Date.now();
  for (;;) {
    const value = get();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * Let everything already queued run, so a dropped frame stays dropped.
 *
 * **Several event-loop turns, not one.** A ceremony step is a dozen awaited
 * WebCrypto calls, and each resolves off the threadpool — under a full suite's
 * parallel load they do not all land inside a single timer, which made an
 * assertion about what the Burrow did *not* do pass vacuously and one about what
 * it did do fail. A caller with an observable should still name it through
 * {@link settleUntil}; this is the floor for the ones asserting absence.
 */
export async function settle(): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    for (let i = 0; i < 16; i += 1) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/**
 * Wait for the Burrow to have *reacted* to a frame, then settle.
 *
 * A fixed settle is not enough: every ceremony step awaits several WebCrypto
 * calls, so on a loaded machine the reaction lands after any constant number of
 * turns. `until` names the observable the caller is actually waiting on — an
 * outcome frame, a queue event — and a caller with no such observable (a frame
 * that must be *dropped*) passes none and gets the plain settle.
 */
export async function settleUntil(until?: () => boolean): Promise<void> {
  if (until) await pollFor(() => (until() ? true : undefined), 2000);
  await settle();
}

/**
 * Settle until a counter stops moving, then answer where it stopped.
 *
 * For the caller whose observable is the work itself: a refused frame answers
 * nothing on the wire, so {@link settleUntil} has no predicate to name and the
 * only evidence a flood has finished is that its count stopped rising. A fixed
 * settle cannot supply that — the Burrow runs every frame on one chain, so N
 * refused inits are a serial run of several times N awaited WebCrypto calls,
 * and a loaded runner lands them across more turns than any constant covers
 * (CI counted a burst of eight mid-handshake, 29 operations of 32). Waiting on
 * quiescence rather than on the expected number keeps the measurement honest:
 * it never settles early because the count already looks right.
 *
 * Throws rather than answering a mid-burst count, which would fail the caller's
 * assertion with the same truncated-read message this waiter exists to
 * eliminate — and would leak the still-running work into the next flood's
 * count.
 */
export async function settleUntilQuiet(read: () => number, stableRounds = 3): Promise<number> {
  let last = read();
  let stable = 0;
  for (let round = 0; round < 40; round += 1) {
    await settle();
    const value = read();
    stable = value === last ? stable + 1 : 0;
    last = value;
    if (stable >= stableRounds) return last;
  }
  throw new Error(`settleUntilQuiet: reading never went quiet after 40 settles (last ${last})`);
}

/**
 * The Burrow's outgoing `e2e` frames for one ceremony, in order, narrowed to one
 * `step` where a caller wants only the transport half.
 */
export function e2eFramesFor(
  socket: FakeSocket,
  kind: string,
  id: string,
  step?: string,
): Array<Record<string, unknown>> {
  return socket
    .frames('e2e')
    .filter(
      (frame) => frame.kind === kind && frame.id === id && (step === undefined || frame.step === step),
    );
}

/** Deliver one relay-stamped `e2e` frame to the Burrow. */
export function sendE2eFrame(
  socket: FakeSocket,
  frame: {
    clientId: string;
    burrowId: string;
    kind: 'pairing' | 'connection';
    id: string;
    step: 'init' | 'transport';
    ct: string;
  },
): void {
  socket.receive({ t: 'e2e', ...frame });
}

/**
 * Decrypt one of the Burrow's control messages on a ceremony, waiting for it to
 * arrive: the most recent by default, or the one at `index` where a case is
 * reading a session's signals in order.
 *
 * The wait is the point: every step of a ceremony awaits several WebCrypto
 * calls, so a test that read the frame log after a fixed number of turns would
 * pass on an idle machine and fail on a loaded one. A ceremony emits exactly
 * one outcome, so "at least one transport frame" is an unambiguous condition.
 */
export async function readOutcome(
  socket: FakeSocket,
  session: NoiseTransportSession,
  kind: string,
  id: string,
  index?: number,
): Promise<Record<string, unknown>> {
  const frame = await pollFor(() => {
    const frames = e2eFramesFor(socket, kind, id, 'transport');
    return index === undefined ? frames[frames.length - 1] : frames[index];
  }, 2000);
  if (!frame) throw new Error('the Burrow sent no outcome');
  const receipt = session.receive(fromBase64Url(frame.ct as string));
  if (receipt.kind !== 'control') {
    throw new Error(`expected a control message, got ${receipt.kind}`);
  }
  return receipt.value;
}

/**
 * Run the pairing IK handshake against an invitation. Answers `null` when the
 * Burrow refused to respond at all, which is what an unknown, reserved, or
 * expired invitation looks like from here.
 */
export async function openPairingSession(options: {
  socket: FakeSocket;
  burrowId: string;
  clientId: string;
  invitation: PairingInvitation;
  clientStatic: NoiseKeyPair;
  /** The suite to send in place of every Client's own. */
  suite?: NoiseSuite;
}): Promise<NoiseTransportSession | null> {
  const { socket, burrowId, clientId, invitation, clientStatic, suite } = options;
  const handshake = await createNoiseInitiator({
    prologue: pairingInvitationPrologue(invitation),
    staticKeyPair: clientStatic,
    remoteStaticPublicKey: invitation.ephPub,
    suite: suite ?? NOISE_IKHFS_PROTOCOL_NAME,
  });
  const before = e2eFramesFor(socket, 'pairing', invitation.inviteId).length;
  sendE2eFrame(socket, {
    clientId,
    burrowId,
    kind: 'pairing',
    id: invitation.inviteId,
    step: 'init',
    ct: toBase64Url(await handshake.writeMessage()),
  });
  // Polled rather than settled: the Burrow's responder awaits several WebCrypto
  // calls, and a cold first run can outlast a couple of microtask turns. A
  // refusal is a real answer here, so the wait is short and its absence is the
  // result rather than a failure.
  const response = await pollFor(
    () => e2eFramesFor(socket, 'pairing', invitation.inviteId)[before],
    500,
  );
  if (!response) return null;
  await handshake.readMessage(fromBase64Url(response.ct as string));
  return new NoiseTransportSession(handshake.session);
}

/**
 * The whole Client side of a pairing up to the modal: handshake, presence
 * proof, and the two digits the Burrow will ask a person to type.
 */
export async function pairThroughSocket(options: {
  socket: FakeSocket;
  burrowId: string;
  clientId: string;
  invitation: PairingInvitation;
  authenticator: TestAuthenticator;
  code?: string;
  label?: string;
  clientStatic?: NoiseKeyPair;
  /** What to wait for once the request is on the wire; see {@link settleUntil}. */
  until?: () => boolean;
}): Promise<{ session: NoiseTransportSession; clientStatic: NoiseKeyPair; code: string }> {
  const clientStatic = options.clientStatic ?? (await generateNoiseKeyPair());
  const session = await openPairingSession({ ...options, clientStatic });
  if (!session) throw new Error('the Burrow refused the pairing handshake');
  const code = options.code ?? '42';
  const presence = await presenceProofFor(options.authenticator, {
    kind: 'pairing',
    burrowId: options.burrowId,
    handshakeHash: toBase64Url(session.handshakeHash),
    passkeyCredentialId: options.authenticator.credentialId,
  });
  sendE2eFrame(options.socket, {
    clientId: options.clientId,
    burrowId: options.burrowId,
    kind: 'pairing',
    id: options.invitation.inviteId,
    step: 'transport',
    ct: toBase64Url(
      session.sendControl({ code, label: options.label ?? PAIRING_DEVICE_LABELS[1], presence }),
    ),
  });
  await settleUntil(options.until);
  return { session, clientStatic, code };
}

/**
 * The pairing secret the Burrow's ACL holds for `clientStatic`: the last
 * record's, as the Burrow keys the handshake with.
 */
export function pairingSecretFor(
  records: readonly BurrowAclRecord[],
  clientStatic: NoiseKeyPair,
): string | undefined {
  const holder = toBase64Url(clientStatic.publicKey);
  const holding = records.filter((record) => record.clientStaticPublicKey === holder);
  return holding[holding.length - 1]?.pairingSecret;
}

/**
 * Run the connection handshake against a pinned Burrow static: the PSK suite
 * under `pairingSecret`'s handshake subkey, as a paired phone runs it, or IK
 * without one.
 */
export async function openConnectionSession(options: {
  socket: FakeSocket;
  burrowId: string;
  clientId: string;
  connectionId: string;
  clientStatic: NoiseKeyPair;
  burrowStaticPublicKey: string;
  pairingSecret?: string;
  /** The handshake subkey itself, as a phone holds it, in place of `pairingSecret`. */
  psk?: CryptoKeyLike;
}): Promise<{ session: NoiseTransportSession; burrowChallenge: string; offer: ConnectionOffer | null }> {
  const psk =
    options.psk ??
    (options.pairingSecret === undefined
      ? undefined
      : (await pairingSubkeys(options.pairingSecret, options.burrowId, toBase64Url(options.clientStatic.publicKey)))
          .handshake);
  const handshake = await createNoiseInitiator({
    prologue: e2eConnectionPrologue(options.burrowId, options.connectionId),
    staticKeyPair: options.clientStatic,
    remoteStaticPublicKey: fromBase64Url(options.burrowStaticPublicKey),
    ...(psk === undefined ? {} : { suite: NOISE_IKHFS_PSK2_PROTOCOL_NAME, psk }),
  });
  sendE2eFrame(options.socket, {
    clientId: options.clientId,
    burrowId: options.burrowId,
    kind: 'connection',
    id: options.connectionId,
    step: 'init',
    ct: toBase64Url(await handshake.writeMessage()),
  });
  const response = await flushUntil(() =>
    e2eFramesFor(options.socket, 'connection', options.connectionId).find(
      (frame) => frame.step === 'response',
    ),
  );
  // Message 2's payload is the Burrow's fresh single-use challenge and its
  // window offer; the presence binding names the whole of it.
  const payload = await handshake.readMessage(fromBase64Url(response.ct as string));
  return {
    session: new NoiseTransportSession(handshake.session),
    burrowChallenge: toBase64Url(payload),
    offer: decodeConnectionMessage2(payload),
  };
}

/**
 * The Client half of the direct path, as a test drives it against a real
 * Burrow: offer, read the answer, accept it, and — once the channel opens —
 * announce this end's own switch (`docs/specs/remote-api.md` → Transport →
 * "Direct path").
 *
 * It decrypts every Burrow→Client transport frame it consumes, so a caller must
 * not also read the session's relay frames while it is running.
 */
export interface TestDirectPath {
  /** The Client-side wrapper; `send` puts one transport ciphertext on the channel. */
  readonly peer: DirectPeer;
  /** Ciphertexts the Burrow put on the channel, in arrival order. */
  readonly inbound: Uint8Array[];
  /** The signals decrypted off the relay while opening it, in order. */
  readonly signals: Array<Record<string, unknown>>;
}

export async function openDirectPath(options: {
  socket: FakeSocket;
  burrowId: string;
  clientId: string;
  connectionId: string;
  session: NoiseTransportSession;
  network: FakeDirectNetwork;
  /** This end's own `direct-switch`, once the channel is open (default true). */
  switchOutbound?: boolean;
  /** The wrapper's deadlines; a Burrow suite shares its own clock's. */
  setTimer?: RemoteTimer;
}): Promise<TestDirectPath> {
  const { socket, burrowId, clientId, connectionId, session, network } = options;
  const inbound: Uint8Array[] = [];
  const signals: Array<Record<string, unknown>> = [];
  const peer = new DirectPeer({
    peer: network.createOfferer(),
    ...(options.setTimer ? { setTimer: options.setTimer } : {}),
    handlers: {
      onOpen: () => {},
      onFrame: (frame) => inbound.push(frame),
      onClosed: () => {},
      onViolation: () => {},
    },
  });
  let cursor = e2eFramesFor(socket, 'connection', connectionId, 'transport').length;
  const nextSignal = async (): Promise<Record<string, unknown>> => {
    const value = await readOutcome(socket, session, 'connection', connectionId, cursor);
    cursor += 1;
    signals.push(value);
    return value;
  };
  const sendControl = (value: Record<string, unknown>): void => {
    sendE2eFrame(socket, {
      clientId,
      burrowId,
      kind: 'connection',
      id: connectionId,
      step: 'transport',
      ct: toBase64Url(session.sendControl(value)),
    });
  };

  const offer = await peer.offer();
  if (offer === null) throw new Error('the test peer could not describe an offer');
  sendControl({ v: 1, t: 'direct-offer', sdp: offer });
  const answer = await nextSignal();
  // A decline is an answer too: the caller reads it off `signals`.
  if (answer.t !== 'direct-answer') return { peer, inbound, signals };
  await peer.acceptAnswer(answer.sdp as string);
  // The Burrow's own switch is its last message on the relay.
  await nextSignal();
  if (options.switchOutbound !== false) sendControl({ v: 1, t: 'direct-switch' });
  await settle();
  return { peer, inbound, signals };
}

// --- One established session, with no socket around it ----------------------

/**
 * A completed connection IK handshake over the shipped suite: the Client's
 * transport, and the Burrow's — for a case that drives one established session
 * on its own, with neither a Relay nor a runtime in the way.
 */
export async function noiseSessionPair(): Promise<{
  client: NoiseTransportSession;
  /**
   * The raw `Split` state `client` wraps, so a case can put a frame on the wire
   * the wrapper would never write. The counters stay shared.
   */
  clientNoise: NoiseSession;
  burrow: NoiseTransportSession;
}> {
  const prologue = e2eConnectionPrologue('burrow', 'connection');
  const burrowStatic = await generateNoiseKeyPair();
  const initiator = await createNoiseInitiator({
    prologue,
    staticKeyPair: await generateNoiseKeyPair(),
    remoteStaticPublicKey: burrowStatic.publicKey,
  });
  const responder = await createNoiseResponder({ prologue, staticKeyPair: burrowStatic, suites: [NOISE_IK_PROTOCOL_NAME] });
  await responder.readMessage(await initiator.writeMessage());
  await initiator.readMessage(await responder.writeMessage());
  return {
    client: new NoiseTransportSession(initiator.session),
    clientNoise: initiator.session,
    burrow: new NoiseTransportSession(responder.session),
  };
}

/**
 * What one ciphertext opens to on the receiving `session`: a control message's
 * value, an application receipt's messages as JSON, or else the receipt's kind.
 */
export function openReceipt(session: NoiseTransportSession, ciphertext: Uint8Array): unknown {
  const receipt = session.receive(ciphertext);
  if (receipt.kind === 'control') return receipt.value;
  if (receipt.kind === 'app') return receipt.messages.map((m) => JSON.parse(utf8Decode(m)));
  return receipt.kind;
}

/** Bytes that decode as a `ct` and authenticate as nothing. */
export const FORGED_CT = toBase64Url(new Uint8Array(64));
