/**
 * The Burrow's two end-to-end ceremonies, driven by a **real** Noise IK initiator
 * over the fake relay socket: no ceremony step is stubbed, so a test that
 * passes here would pass against a real phone
 * (`docs/specs/remote-security-model.md` → Pairing, Connection, Burrow bounds).
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_PAIRING_TTL_MS,
  DEFAULT_CHALLENGE_TTL_MS,
  MAX_TOKENS_PER_BURROW,
  DELIVERY_ID_BYTE_LENGTH,
  NOISE_IKHFS_PROTOCOL_NAME,
  NOISE_IK_PROTOCOL_NAME,
  PAIRING_DEVICE_LABELS,
  PAIRING_UNKNOWN_DEVICE_LABEL,
  NoiseTransportSession,
  PRESENCE_WINDOW,
  PRESENCE_WINDOW_IDLE_MS,
  PRESENCE_WINDOW_MAX_MS,
  WS_CLOSE_BURROW_NOT_ENTITLED,
  WS_CLOSE_BURROW_REPLACED,
  WS_CLOSE_BURROW_REVOKED,
  createNoiseInitiator,
  deliveryIdMintedBy,
  e2eConnectionPrologue,
  fromBase64Url,
  generateNoiseKeyPair,
  hashPasskeyPublicKey,
  isPairingSecret,
  mintNoiseStaticKeyPair,
  mintPairingSecret,
  openPush,
  pairingSubkeys,
  pairingInvitationPrologue,
  pushDeliveryKey,
  toBase64Url,
  utf8Decode,
  utf8Encode,
  type BurrowAclRecord,
  type NoiseKeyPair,
  type NoiseSuite,
  type PairingInvitation,
  type PresenceBinding,
  type PresenceProofV1,
} from 'remote-lib-common';
import { BurrowRuntime, type BurrowOptions } from './burrow-runtime';
import { deviceIdFor, type AccessLogEntry } from './access-log';
import { filterAclRecords } from './acl';
import type { BurrowEnrollment } from './enrollment';
import type { RemoteApiSessionLike } from './established-session';
import type { PendingPairing } from './pairing-approval';
import { FakeSocket } from '../test-fake-socket';
import {
  createTestAuthenticator,
  e2eFramesFor,
  flushUntil,
  openConnectionSession,
  openPairingSession,
  pairingSecretFor,
  presenceProofFor,
  randomBase64Url,
  readOutcome,
  sendE2eFrame,
  settle,
  settleUntil,
  testRoutingId,
  type TestAuthenticator,
} from '../test-e2e-client';

const ORIGIN = 'https://burrow-machine.example';
const RP_ID = 'burrow.example';
const BURROW_LABEL = 'Ned’s laptop';
/** What Pocket in a browser tab names itself; a pairing shows nothing outside its set. */
const POCKET_LABEL = PAIRING_DEVICE_LABELS[1];
const ACCOUNT = 'owner';
/** A gap between keepalives inside the established-session idle reap. */
const ESTABLISHED_IDLE_STEP_MS = 100_000;

/** One passkey for this Burrow's RP, from the shared driver. */
const newAuthenticator = (): Promise<TestAuthenticator> =>
  createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN });

describe('BurrowRuntime end-to-end ceremonies', () => {
  let enrollment: BurrowEnrollment;
  let socket: FakeSocket;
  let burrow: BurrowRuntime;
  let savedRecords: BurrowAclRecord[] = [];
  let approvals: Omit<PendingPairing, 'kind'>[] = [];
  let dismissed: string[] = [];
  let invitationEvents: Array<{ inviteId: string; state: string; outcome?: string }> = [];
  // `outcome` is omitted rather than `undefined` where there is none, so the
  // cases that are only about a state still compare against a two-field object.
  const recordInvitation: NonNullable<BurrowOptions['onInvitationChanged']> = (
    inviteId,
    state,
    outcome,
  ) => {
    invitationEvents.push(outcome ? { inviteId, state, outcome } : { inviteId, state });
  };
  let sessions: Array<{
    handled: unknown[];
    disposed: boolean;
    send: (payload: unknown) => void;
    label: string;
  }> = [];
  let clock = 1_700_000_000_000;
  let burrows: BurrowRuntime[] = [];
  let accessEntries: AccessLogEntry[] = [];

  beforeAll(async () => {
    const material = await mintNoiseStaticKeyPair();
    enrollment = {
      relayUrl: ORIGIN,
      burrowId: testRoutingId(),
      burrowToken: 'tok',
      origin: ORIGIN,
      rpId: RP_ID,
      label: BURROW_LABEL,
      noiseStaticPrivateKey: material.privateKeyPkcs8,
      noiseStaticPublicKey: material.publicKey,
    };
  });

  beforeEach(() => {
    savedRecords = [];
    approvals = [];
    dismissed = [];
    invitationEvents = [];
    sessions = [];
    clock = 1_700_000_000_000;
    burrows = [];
    accessEntries = [];
  });

  // These cases run the reaper on real timers, so a Burrow left running holds a
  // five-minute `setTimeout` for every invitation the case minted.
  afterEach(() => {
    for (const created of burrows) created.stop();
  });

  function makeBurrow(
    loadAcl: () => BurrowAclRecord[] = () => [],
    options: {
      saveAcl?: BurrowOptions['saveAcl'];
      onPolicyRaised?: BurrowOptions['onPolicyRaised'];
      onPasskeysStale?: BurrowOptions['onPasskeysStale'];
    } = {},
  ): BurrowRuntime {
    const created = new BurrowRuntime({
      enrollment,
      reconnect: false,
      createWebSocket: () => (socket = new FakeSocket()),
      loadAcl,
      saveAcl: options.saveAcl ?? ((_burrowId, records) => {
        savedRecords = [...records];
      }),
      requestApproval: (pending) => approvals.push(pending),
      dismissApproval: (clientId) => dismissed.push(clientId),
      onInvitationChanged: recordInvitation,
      onPolicyRaised: options.onPolicyRaised,
      onPasskeysStale: options.onPasskeysStale,
      onAccess: (entry) => accessEntries.push(entry),
      createSession: ({ send, label }) => {
        const entry = { handled: [] as unknown[], disposed: false, send, label };
        sessions.push(entry);
        return {
          handle: (data) => entry.handled.push(data),
          dispose: () => {
            entry.disposed = true;
          },
        } satisfies RemoteApiSessionLike;
      },
      now: () => clock,
    });
    created.start();
    socket.open();
    burrow = created;
    burrows.push(created);
    return created;
  }

  /** The Burrow's outgoing `e2e` frames for one ceremony, in order. */
  function e2eFrames(kind: string, id: string): Array<Record<string, unknown>> {
    return e2eFramesFor(socket, kind, id);
  }

  /** The Burrow's transport frames on one connection; index 0 is the outcome. */
  function transportFrames(connectionId: string): Array<Record<string, unknown>> {
    return e2eFramesFor(socket, 'connection', connectionId, 'transport');
  }

  function sendE2e(
    clientId: string,
    kind: 'pairing' | 'connection',
    id: string,
    step: 'init' | 'transport',
    ct: string,
  ): void {
    sendE2eFrame(socket, { clientId, burrowId: enrollment.burrowId, kind, id, step, ct });
  }

  // --- Pairing -------------------------------------------------------------

  async function mintInvitation(): Promise<PairingInvitation> {
    return await burrow.mintInvitation(randomBase64Url(32), clock + DEFAULT_PAIRING_TTL_MS);
  }

  /** Run the pairing IK handshake and return the Client's transport session. */
  function openPairing(
    clientId: string,
    invitation: PairingInvitation,
    clientStatic: NoiseKeyPair,
    suite?: NoiseSuite,
  ): Promise<NoiseTransportSession | null> {
    return openPairingSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId,
      invitation,
      clientStatic,
      suite,
    });
  }

  /** The full pairing up to the modal: handshake, request, surfaced approval. */
  async function requestPairing(
    clientId: string,
    authenticator: TestAuthenticator,
    options: {
      code?: string;
      label?: string;
      invitation?: PairingInvitation;
      clientStatic?: NoiseKeyPair;
      accountId?: string;
      suite?: NoiseSuite;
    } = {},
  ) {
    const invitation = options.invitation ?? (await mintInvitation());
    const clientStatic = options.clientStatic ?? (await generateNoiseKeyPair());
    const session = await openPairing(clientId, invitation, clientStatic, options.suite);
    if (!session) throw new Error('the Burrow refused the pairing handshake');
    const code = options.code ?? '42';
    const binding: PresenceBinding = {
      kind: 'pairing',
      burrowId: enrollment.burrowId,
      handshakeHash: toBase64Url(session.handshakeHash),
      passkeyCredentialId: authenticator.credentialId,
    };
    const presence = await presenceProofFor(authenticator, binding, { accountId: options.accountId });
    const approvalsBefore = approvals.length;
    const framesBefore = e2eFrames('pairing', invitation.inviteId).length;
    sendE2e(
      clientId,
      'pairing',
      invitation.inviteId,
      'transport',
      toBase64Url(session.sendControl({ code, label: options.label ?? POCKET_LABEL, presence })),
    );
    // Either a modal opened or the Burrow answered; both mean it is done thinking.
    await settleUntil(
      () =>
        approvals.length > approvalsBefore ||
        e2eFrames('pairing', invitation.inviteId).length > framesBefore,
    );
    return { invitation, clientStatic, session, code, presence, binding };
  }

  /** Decrypt the outcome the Burrow sent last on this ceremony. */
  function outcome(
    session: NoiseTransportSession,
    kind: string,
    id: string,
  ): Promise<Record<string, unknown>> {
    return readOutcome(socket, session, kind, id);
  }

  it('pairs: handshake, presence proof, typed code, one ACL record', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const { invitation, clientStatic, session, code } = await requestPairing('c1', authenticator);

    // Reserved the moment a valid message 1 decrypted, so the QR panel can stop
    // offering a code a phone is already using.
    expect(burrow.invitationState(invitation.inviteId)).toBe('reserved');
    expect(invitationEvents).toContainEqual({ inviteId: invitation.inviteId, state: 'reserved' });

    // The modal gets the label and nothing else: no code, no key, no proof.
    expect(approvals).toHaveLength(1);
    const pending = approvals[0]!;
    expect(pending.label).toBe(POCKET_LABEL);
    expect(Object.keys(pending).sort()).toEqual([
      'approve',
      'clientId',
      'deny',
      'label',
      'pairingId',
      'requestedAt',
    ]);

    pending.approve(code);
    const answer = await outcome(session, 'pairing', invitation.inviteId);
    expect(answer).toMatchObject({
      ok: true,
      burrowStaticPublicKey: enrollment.noiseStaticPublicKey,
      burrowLabel: BURROW_LABEL,
      accountId: ACCOUNT,
      passkeyCredentialId: authenticator.credentialId,
    });
    // Tagged under this Burrow's token, the one id its Relay registers push for.
    expect(
      await deliveryIdMintedBy(
        await pushDeliveryKey(enrollment.burrowToken),
        enrollment.burrowId,
        answer.deliveryId,
      ),
    ).toBe(true);

    // One record, binding the passkey to the Client static IK authenticated —
    // never to anything the payload merely claimed.
    expect(savedRecords).toHaveLength(1);
    expect(savedRecords[0]).toMatchObject({
      burrowId: enrollment.burrowId,
      accountId: ACCOUNT,
      passkeyCredentialId: authenticator.credentialId,
      clientStaticPublicKey: toBase64Url(clientStatic.publicKey),
      deliveryId: answer.deliveryId,
      label: POCKET_LABEL,
      revokedAt: null,
    });
    // The invitation is spent by the outcome, whichever way it went.
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
    expect(dismissed).toEqual(['c1']);
  });

  it('asks about passkeys again once a pairing publishes its record, so one removed while the digits waited is caught', async () => {
    // The active records each ask would read; the first, at the socket's open, precedes the return.
    const asks: number[] = [];
    let created: BurrowRuntime | undefined;
    created = makeBurrow(undefined, { onPasskeysStale: () => asks.push(created?.activeRecords.length ?? 0) });
    expect(asks).toEqual([0]);
    const { invitation, session, code } = await requestPairing('c1', await newAuthenticator());
    await approvals[0]!.approve(code);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });

    expect(asks).toEqual([0, 1]);
  });

  it('publishes an approval only after its durable write succeeds', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi.fn(() => write.promise);
    makeBurrow(undefined, { saveAcl });
    const { invitation, session, code } = await requestPairing('c1', await newAuthenticator());
    const framesBefore = socket.sent.length;
    const pending = approvals[0]!;
    const completed = pending.approve(code);
    await settle();
    expect(saveAcl).toHaveBeenCalledOnce();
    expect(burrow.activeRecords).toEqual([]);
    expect(socket.sent).toHaveLength(framesBefore);
    // Consent is spent while saving too: duplicate approval or denial cannot
    // start a second write or announce an outcome that contradicts this one.
    pending.approve(code);
    pending.deny();
    expect(socket.sent).toHaveLength(framesBefore);
    write.resolve();
    await completed;
    expect(burrow.activeRecords).toHaveLength(1);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });
    expect(saveAcl).toHaveBeenCalledOnce();
  });

  it('denies a failed save without authorizing in memory, then accepts a later approval', async () => {
    const saveAcl = vi.fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValue(undefined);
    makeBurrow(undefined, { saveAcl });
    const authenticator = await newAuthenticator();
    const failed = await requestPairing('c1', authenticator);
    await approvals[0]!.approve(failed.code);
    expect(await outcome(failed.session, 'pairing', failed.invitation.inviteId)).toEqual({
      ok: false, code: 'burrow-error',
    });
    expect(burrow.activeRecords).toEqual([]);
    expect(await attemptConnection('c1', failed.clientStatic, authenticator)).toEqual({
      ok: false, code: 'pairing-required',
    });
    const next = await requestPairing('c2', authenticator);
    await approvals.at(-1)!.approve(next.code);
    expect(await outcome(next.session, 'pairing', next.invitation.inviteId)).toMatchObject({ ok: true });
    expect(burrow.activeRecords).toHaveLength(1);
    expect(saveAcl.mock.calls[1]![1]).toHaveLength(1);
  });

  it('serializes concurrent approval snapshots so neither record is lost', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi.fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockImplementationOnce(() => write.promise)
      .mockResolvedValue(undefined);
    makeBurrow(undefined, { saveAcl });
    const authenticator = await newAuthenticator();
    const first = await requestPairing('c1', authenticator);
    const second = await requestPairing('c2', authenticator);
    const firstDone = approvals[0]!.approve(first.code);
    const secondDone = approvals[1]!.approve(second.code);
    await settle();
    expect(saveAcl).toHaveBeenCalledOnce();
    write.resolve();
    await Promise.all([firstDone, secondDone]);
    expect(saveAcl.mock.calls.map(([, records]) => records.length)).toEqual([1, 2]);
    expect(burrow.activeRecords).toHaveLength(2);
    expect(await outcome(first.session, 'pairing', first.invitation.inviteId)).toMatchObject({ ok: true });
    expect(await outcome(second.session, 'pairing', second.invitation.inviteId)).toMatchObject({ ok: true });
  });

  it('preserves the existing pairing when saving its replacement fails', async () => {
    const saveAcl = vi.fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('disk full'));
    makeBurrow(undefined, { saveAcl });
    const authenticator = await newAuthenticator();
    const first = await requestPairing('c1', authenticator);
    await approvals[0]!.approve(first.code);
    const original = burrow.activeRecords;
    const replacement = await requestPairing('c2', authenticator, { clientStatic: first.clientStatic });
    await approvals[1]!.approve(replacement.code);
    expect(await outcome(replacement.session, 'pairing', replacement.invitation.inviteId)).toEqual({
      ok: false, code: 'burrow-error',
    });
    expect(burrow.activeRecords).toEqual(original);
    expect(await attemptConnection('c1', first.clientStatic, authenticator)).toMatchObject({ ok: true });
  });

  it('does not announce denial if expiry races a write already approved locally', async () => {
    const write = Promise.withResolvers<void>();
    makeBurrow(undefined, { saveAcl: () => write.promise });
    const { invitation, code } = await requestPairing('c1', await newAuthenticator());
    const completed = approvals[0]!.approve(code);
    await settle();
    const framesBefore = e2eFrames('pairing', invitation.inviteId).length;
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    await mintInvitation(); // Runs the deadline reaper while saving.
    expect(burrow.trackedClientCount).toBe(0);
    expect(retirement(invitation)?.outcome).toBeUndefined();
    write.resolve();
    await completed;
    expect(burrow.activeRecords).toHaveLength(1);
    expect(e2eFrames('pairing', invitation.inviteId)).toHaveLength(framesBefore);
  });

  it('lets no pairing frame end a ceremony whose write has started', async () => {
    const write = Promise.withResolvers<void>();
    makeBurrow(undefined, { saveAcl: () => write.promise });
    const { invitation, session, code } = await requestPairing('c1', await newAuthenticator());
    const completed = approvals[0]!.approve(code);
    await settle();
    // A ciphertext that cannot decrypt would otherwise poison the session.
    sendE2e('c1', 'pairing', invitation.inviteId, 'transport', randomBase64Url(64));
    await settle();
    expect(burrow.invitationState(invitation.inviteId)).toBe('reserved');
    write.resolve();
    await completed;
    expect(burrow.activeRecords).toHaveLength(1);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });
    expect(retirement(invitation)?.outcome).toBe('paired');
  });

  it('keeps approved writes after teardown without reviving the retired ceremony', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi.fn(() => write.promise);
    makeBurrow(undefined, { saveAcl });
    const { code } = await requestPairing('c1', await newAuthenticator());
    const completed = approvals[0]!.approve(code);
    await settle();
    burrow.stop();
    const framesBefore = socket.sent.length;
    write.resolve();
    await completed;
    expect(burrow.activeRecords).toHaveLength(1);
    expect(burrow.trackedClientCount).toBe(0);
    expect(socket.sent).toHaveLength(framesBefore);
    expect(invitationEvents.some((event) => event.outcome === 'paired')).toBe(false);
    // The record is live, so the owner's log says so.
    expect(accessEntries.map(({ event }) => event)).toEqual(['paired']);
  });

  it('gives the confirmation exactly one attempt', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const { invitation, session, code } = await requestPairing('c1', authenticator);

    approvals[0]!.approve(code === '00' ? '01' : '00');
    expect(await outcome(session, 'pairing', invitation.inviteId)).toEqual({
      ok: false,
      code: 'confirmation-mismatch',
    });
    expect(savedRecords).toHaveLength(0);

    // The right code afterwards buys nothing: a two-digit secret with retries
    // is not a secret.
    const sentBefore = socket.sent.length;
    approvals[0]!.approve(code);
    await settle();
    expect(socket.sent.length).toBe(sentBefore);
    expect(savedRecords).toHaveLength(0);
  });

  it('denies locally without touching the ACL', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const { invitation, session } = await requestPairing('c1', authenticator);
    approvals[0]!.deny();
    expect(await outcome(session, 'pairing', invitation.inviteId)).toEqual({
      ok: false,
      code: 'user-denied',
    });
    expect(savedRecords).toHaveLength(0);
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
  });

  it('expires a pairing on the pairing TTL, even mid-deliberation', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const { invitation, session, code } = await requestPairing('c1', authenticator);
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    approvals[0]!.approve(code);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toEqual({
      ok: false,
      code: 'invitation-expired',
    });
    expect(savedRecords).toHaveLength(0);
  });

  it('supersedes a pending pairing when the same client starts another', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const first = await requestPairing('c1', authenticator);
    await requestPairing('c1', authenticator);
    expect(await outcome(first.session, 'pairing', first.invitation.inviteId)).toEqual({
      ok: false,
      code: 'superseded',
    });
    // Its invitation goes with it: the replaced ceremony can never resume.
    expect(burrow.invitationState(first.invitation.inviteId)).toBe('consumed');
  });

  /** The last thing said about one invitation, which is the change that retired it. */
  function retirement(invitation: PairingInvitation) {
    return invitationEvents.filter((event) => event.inviteId === invitation.inviteId).at(-1);
  }

  it('reports how each pairing ended, not only that it did', async () => {
    // Every terminal outcome spends the code and dismisses the modal, so
    // `consumed` on its own reads the same whether the pairing succeeded or the
    // digits were mistyped — and the paired count, the only other signal, is
    // absolute, so on a machine that already has a phone it does not move
    // either (`docs/specs/relay.md` → "Remote control, in the Settings dialog").
    makeBurrow();
    const authenticator = await newAuthenticator();
    const ended = async (clientId: string) => {
      const pairing = await requestPairing(clientId, authenticator);
      return { ...pairing, pending: approvals.at(-1)! };
    };

    const approved = await ended('c1');
    approved.pending.approve(approved.code);
    await settle();
    expect(retirement(approved.invitation)?.outcome).toBe('paired');

    const mistyped = await ended('c2');
    mistyped.pending.approve(mistyped.code === '00' ? '01' : '00');
    await settle();
    expect(retirement(mistyped.invitation)?.outcome).toBe('code-mismatch');

    const cancelled = await ended('c3');
    cancelled.pending.deny();
    await settle();
    expect(retirement(cancelled.invitation)?.outcome).toBe('cancelled');

    // A replacement from the same phone, which the modal has already been
    // showing the first request for.
    const replaced = await ended('c4');
    await requestPairing('c4', authenticator);
    expect(retirement(replaced.invitation)?.outcome).toBe('superseded');

    // A first control this Burrow cannot parse never reaches a modal, so all it
    // can report locally is that the ceremony ended and paired nothing.
    const malformed = await requestPairing('c5', authenticator, { code: 'not-two-digits' });
    expect(retirement(malformed.invitation)?.outcome).toBe('burrow-error');

    // Last, because it moves the clock past every other invitation's TTL.
    const timedOut = await ended('c6');
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    timedOut.pending.approve(timedOut.code);
    await settle();
    expect(retirement(timedOut.invitation)?.outcome).toBe('expired');

    // Every one of them spent its code, and only the first paired anything.
    expect(invitationEvents.filter((event) => event.outcome !== undefined)).toHaveLength(6);
    for (const event of invitationEvents.filter((e) => e.outcome)) {
      expect(event.state).toBe('consumed');
    }
    expect(savedRecords).toHaveLength(1);
  });

  it('reports no outcome for a ceremony nobody decided', async () => {
    // A lost relay socket ends the ceremony without anyone answering it, so
    // there is no decision to report — and the panel behind the modal is about
    // to say the machine is reconnecting, which is the fact that matters.
    makeBurrow();
    const { invitation } = await requestPairing('c1', await newAuthenticator());
    invitationEvents.length = 0;
    socket.drop();
    await settle();

    expect(retirement(invitation)).toEqual({ inviteId: invitation.inviteId, state: 'consumed' });
  });

  it('refuses a proof bound to another handshake', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const invitation = await mintInvitation();
    const session = await openPairing('c1', invitation, await generateNoiseKeyPair());
    const binding: PresenceBinding = {
      kind: 'pairing',
      burrowId: enrollment.burrowId,
      // Not this transcript's hash: exactly what a proof lifted from another
      // ceremony, or minted by a Relay that never saw one, looks like.
      handshakeHash: randomBase64Url(32),
      passkeyCredentialId: authenticator.credentialId,
    };
    sendE2e(
      'c1',
      'pairing',
      invitation.inviteId,
      'transport',
      toBase64Url(
        session!.sendControl({
          code: '42',
          label: POCKET_LABEL,
          presence: await presenceProofFor(authenticator, binding),
        }),
      ),
    );
    await settle();
    expect(approvals).toHaveLength(0);
    expect(await outcome(session!, 'pairing', invitation.inviteId)).toEqual({
      ok: false,
      code: 'presence-rejected',
    });
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
  });

  it('treats an unparseable first control as a hard failure', async () => {
    makeBurrow();
    const invitation = await mintInvitation();
    const session = await openPairing('c1', invitation, await generateNoiseKeyPair());
    sendE2e(
      'c1',
      'pairing',
      invitation.inviteId,
      'transport',
      toBase64Url(session!.sendControl({ code: 'not-two-digits' })),
    );
    await settle();
    expect(await outcome(session!, 'pairing', invitation.inviteId)).toEqual({
      ok: false,
      code: 'burrow-error',
    });
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
  });

  it('accepts one handshake per invitation and drops the second undecrypted', async () => {
    makeBurrow();
    const invitation = await mintInvitation();
    expect(await openPairing('c1', invitation, await generateNoiseKeyPair())).not.toBeNull();
    // A second scanner of the same photographed code gets nothing at all: an id
    // that is not `live` is refused before any handshake runs.
    expect(await openPairing('c2', invitation, await generateNoiseKeyPair())).toBeNull();
    expect(burrow.trackedClientCount).toBe(1);
  });

  it('leaves an invitation live when its handshake fails, and allocates nothing', async () => {
    makeBurrow();
    const invitation = await mintInvitation();
    sendE2e('hostile', 'pairing', invitation.inviteId, 'init', toBase64Url(new Uint8Array(96)));
    await settle();
    expect(burrow.invitationState(invitation.inviteId)).toBe('live');
    // No entry under a relay-chosen key for a peer that proved nothing.
    expect(burrow.trackedClientCount).toBe(0);
    expect(await openPairing('c1', invitation, await generateNoiseKeyPair())).not.toBeNull();
  });

  it('caps outstanding invitations at the Relay’s own bound, oldest first', async () => {
    makeBurrow();
    const first = await mintInvitation();
    for (let i = 1; i < MAX_TOKENS_PER_BURROW; i += 1) await mintInvitation();
    expect(burrow.outstandingInvitationCount).toBe(MAX_TOKENS_PER_BURROW);
    await mintInvitation();
    expect(burrow.outstandingInvitationCount).toBe(MAX_TOKENS_PER_BURROW);
    expect(burrow.invitationState(first.inviteId)).toBe('consumed');
    // Evicted un-scanned, so the panel showing it is told to get a new code
    // rather than to finish on a phone that never asked.
    expect(invitationEvents).toContainEqual({ inviteId: first.inviteId, state: 'dropped' });
  });

  it('holds the cap when two mints overlap across the keygen', async () => {
    // The one await in `mintInvitation` is `generateNoiseKeyPair`. Evicting
    // before it lets two mints read the same pre-await size, each evict one,
    // and then both insert — one past the cap the Relay's setup-token bound is
    // shared with.
    makeBurrow();
    for (let i = 0; i < MAX_TOKENS_PER_BURROW; i += 1) await mintInvitation();
    expect(burrow.outstandingInvitationCount).toBe(MAX_TOKENS_PER_BURROW);

    await Promise.all([mintInvitation(), mintInvitation(), mintInvitation()]);

    expect(burrow.outstandingInvitationCount).toBe(MAX_TOKENS_PER_BURROW);
  });

  it('refuses to mint onto a Burrow torn down while the keygen was in flight', async () => {
    // A QR the panel paints `live` over a relay socket that is gone, plus a
    // re-armed reaper on a Burrow that holds nothing — both from the same window.
    // Both teardowns, because invitations go with the *socket*: a close retires
    // them without stopping the Burrow, so a guard that only knew about `stop()`
    // would leave the far more common trigger open.
    for (const teardown of [() => burrow.stop(), () => socket.closeWith(1006)]) {
      makeBurrow();
      const minting = burrow.mintInvitation(randomBase64Url(32), clock + DEFAULT_PAIRING_TTL_MS);
      teardown();

      await expect(minting).rejects.toThrow(/could not mint a setup code/);
      expect(burrow.outstandingInvitationCount).toBe(0);
    }
  });

  it('answers no handshake on an invitation past its TTL, however valid its message 1', async () => {
    // The phone's parser refuses a code this old too, but only advisorily: the
    // Burrow's own clock is the one that decides.
    makeBurrow();
    const invitation = await mintInvitation();
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    expect(await openPairing('c1', invitation, await generateNoiseKeyPair())).toBeNull();
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
  });

  it('reports an invitation expired once its TTL passes', async () => {
    makeBurrow();
    const invitation = await mintInvitation();
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    expect(burrow.invitationState(invitation.inviteId)).toBe('expired');
    // And the entry is reaped — with its key — on the next frame that arrives.
    sendE2e('c1', 'pairing', invitation.inviteId, 'init', toBase64Url(new Uint8Array(96)));
    await settle();
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
    expect(invitationEvents).toContainEqual({ inviteId: invitation.inviteId, state: 'expired' });
  });

  // --- Connection ----------------------------------------------------------

  /** Pair a client, then hand back what a connection needs. */
  async function pairedClient(clientId = 'c1') {
    const authenticator = await newAuthenticator();
    const { invitation, clientStatic, session, code } = await requestPairing(clientId, authenticator);
    approvals[approvals.length - 1]!.approve(code);
    const answer = await outcome(session, 'pairing', invitation.inviteId);
    return { authenticator, clientStatic, record: savedRecords[0]!, deliveryId: answer.deliveryId };
  }

  /**
   * Run the connection handshake; returns the session and the Burrow challenge.
   * Keyed by the pairing secret the saved ACL holds for the static, as its
   * phone holds it, and IK where none does or `pairingSecret` says none.
   */
  function openConnection(
    clientId: string,
    clientStatic: NoiseKeyPair,
    connectionId: string,
    { ik = false, pairingSecret = ik ? undefined : pairingSecretFor([...savedRecords, ...burrow.activeRecords], clientStatic) }: {
      ik?: boolean;
      pairingSecret?: string;
    } = {},
  ) {
    return openConnectionSession({
      socket,
      burrowId: enrollment.burrowId,
      clientId,
      connectionId,
      clientStatic,
      burrowStaticPublicKey: enrollment.noiseStaticPublicKey!,
      pairingSecret,
    });
  }

  /** Prove presence on an opened connection and read the Burrow's outcome. */
  async function proveAndRead(
    opened: Awaited<ReturnType<typeof openConnection>>,
    connectionId: string,
    authenticator: TestAuthenticator,
  ) {
    const binding = connectionBinding(connectionId, opened.burrowChallenge, opened.session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(opened.session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    return await outcome(opened.session, 'connection', connectionId);
  }

  function connectionBinding(
    connectionId: string,
    burrowChallenge: string,
    session: NoiseTransportSession,
    passkeyCredentialId: string,
  ): Extract<PresenceBinding, { kind: 'connection' }> {
    return {
      kind: 'connection',
      burrowId: enrollment.burrowId,
      connectionId,
      burrowChallenge,
      handshakeHash: toBase64Url(session.handshakeHash),
      passkeyCredentialId,
    };
  }

  it('connects: the PSK suite against the pinned static, presence, then protocol-v1 inside', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    expect(await outcome(session, 'connection', connectionId)).toEqual({
      ok: true,
      burrowLabel: BURROW_LABEL,
    });

    // Promotion hands the session's byte stream to protocol-v1, both ways.
    for (const ciphertext of session.sendApp(
      utf8Encode(JSON.stringify({ requestId: 'r1', method: 'hello' })),
    )) {
      sendE2e('c1', 'connection', connectionId, 'transport', toBase64Url(ciphertext));
    }
    await settle();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.handled).toEqual([{ requestId: 'r1', method: 'hello' }]);

    sessions[0]!.send({ requestId: 'r1', ok: true });
    const back = await flushUntil(() => {
      const frames = e2eFrames('connection', connectionId).filter((f) => f.step === 'transport');
      return frames[frames.length - 1];
    });
    const receipt = session.receive(fromBase64Url(back.ct as string));
    expect(receipt.kind).toBe('app');
    if (receipt.kind !== 'app') throw new Error('unreachable');
    expect(JSON.parse(utf8Decode(receipt.messages[0]!))).toEqual({ requestId: 'r1', ok: true });
  });

  it('pairs in the hybrid suite, hands the record its pairing secret, and connects in the PSK suite', async () => {
    makeBurrow();
    const authenticator = await newAuthenticator();
    const { invitation, clientStatic, session, code } = await requestPairing('c1', authenticator);
    // Only an ML-KEM ciphertext makes message 2 this long.
    expect(fromBase64Url(e2eFrames('pairing', invitation.inviteId)[0]!.ct as string).length > 1088).toBe(true);
    approvals[0]!.approve(code);
    const paired = await outcome(session, 'pairing', invitation.inviteId);
    expect(savedRecords).toHaveLength(1);
    expect(isPairingSecret(savedRecords[0]!.pairingSecret)).toBe(true);
    expect(paired).toMatchObject({ ok: true, pairingSecret: savedRecords[0]!.pairingSecret });

    const connectionId = testRoutingId();
    const opened = await openConnection('c1', clientStatic, connectionId);
    expect(await proveAndRead(opened, connectionId, authenticator)).toEqual({ ok: true, burrowLabel: BURROW_LABEL });
  });

  it('answers no pairing sent in IK', async () => {
    makeBurrow();
    const invitation = await mintInvitation();
    const session = await openPairing('c1', invitation, await generateNoiseKeyPair(), NOISE_IK_PROTOCOL_NAME);
    expect(session).toBeNull();
    expect(burrow.invitationState(invitation.inviteId)).toBe('live');
  });

  it('drops a record paired before the pairing secret, so its phone reads pairing-required over IK', async () => {
    const authenticator = await newAuthenticator();
    const clientStatic = await generateNoiseKeyPair();
    const { pairingSecret: _dropped, ...seedless } = {
      burrowId: enrollment.burrowId,
      accountId: ACCOUNT,
      passkeyCredentialId: authenticator.credentialId,
      passkeyPublicKeyHash: await hashPasskeyPublicKey(authenticator.publicKey),
      clientStaticPublicKey: toBase64Url(clientStatic.publicKey),
      deliveryId: randomBase64Url(DELIVERY_ID_BYTE_LENGTH),
      pairingSecret: undefined,
      approvedAt: clock,
      approvedBy: 'burrow-user',
      label: POCKET_LABEL,
      revokedAt: null,
    };
    makeBurrow(() => filterAclRecords(enrollment.burrowId, [seedless]));
    expect(burrow.activeRecords).toEqual([]);
    const connectionId = testRoutingId();
    const opened = await openConnection('c1', clientStatic, connectionId);
    expect(await proveAndRead(opened, connectionId, authenticator)).toEqual({ ok: false, code: 'pairing-required' });
  });

  it('authorizes no IK session for a phone whose record holds a pairing secret', async () => {
    // The static's private key and the passkey, without the secret: what a
    // broken X25519 would hand someone.
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const opened = await openConnection('c1', clientStatic, connectionId, { ik: true });
    expect(await proveAndRead(opened, connectionId, authenticator)).toEqual({ ok: false, code: 'pairing-required' });
    expect(sessions).toHaveLength(0);
  });

  it('offers an IK session no window, so it cannot tell whether a seeded phone has one open', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const ik = await openConnection('c1', clientStatic, testRoutingId(), { ik: true });
    expect(ik.offer).toBe('none');
    // The window pairing opened is still there for the phone itself.
    expect(await rideWindow('c2', clientStatic)).toMatchObject({ offer: PRESENCE_WINDOW, outcome: success });
  });

  it('answers an unknown static in the PSK suite with a message 2 that never authenticates, and allocates nothing', async () => {
    makeBurrow();
    const connectionId = testRoutingId();
    await expect(
      openConnection('c1', await generateNoiseKeyPair(), connectionId, { pairingSecret: mintPairingSecret() }),
    ).rejects.toThrow();
    expect(e2eFrames('connection', connectionId).filter((frame) => frame.step === 'response')).toHaveLength(1);
    expect(burrow.pendingChallengeCount).toBe(0);
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('keys a revoked phone with its own record, so it reads its denial', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    burrow.revoke({ clientStaticPublicKey: toBase64Url(clientStatic.publicKey) }, 'settings');
    const connectionId = testRoutingId();
    const opened = await openConnection('c1', clientStatic, connectionId);
    expect(await proveAndRead(opened, connectionId, authenticator)).toEqual({ ok: false, code: 'pairing-required' });
  });

  it('seals a push its phone opens only under both the push subkey and its static', async () => {
    makeBurrow();
    const { clientStatic, record } = await pairedClient();
    const sealed = await burrow.sealPushForClient(record, utf8Encode('hello'));
    const open = (pushKey?: CryptoKey) =>
      openPush({
        clientStaticPrivateKey: clientStatic.privateKey,
        burrowStaticPublicKey: fromBase64Url(enrollment.noiseStaticPublicKey!),
        pushKey,
        sealed: sealed!,
      });
    const { push } = await pairingSubkeys(record.pairingSecret, record.burrowId, record.clientStaticPublicKey);
    expect(utf8Decode((await open(push as CryptoKey))!)).toBe('hello');
    expect(await open()).toBeNull();
  });

  it('shows and records a pairing label only as a member of the closed set', async () => {
    // The phone chooses the label beside the digits, and a presence proof does
    // not say whose phone: whoever redeems a setup QR registers a passkey on the
    // account (`docs/specs/remote-security-model.md` -> Pairing).
    makeBurrow();
    const { invitation, session, code } = await requestPairing('c1', await newAuthenticator(), {
      label: `${POCKET_LABEL} · code 58`,
    });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]!.label).toBe(PAIRING_UNKNOWN_DEVICE_LABEL);

    approvals[0]!.approve(code);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });
    expect(savedRecords).toHaveLength(1);
    expect(savedRecords[0]!.label).toBe(PAIRING_UNKNOWN_DEVICE_LABEL);
  });

  it('names a session by its record’s label only as a member of the closed set', async () => {
    // A record off disk may predate the set or have been written by hand, and
    // its label names the pane the session holds.
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const records = savedRecords.map((record) => ({ ...record, label: 'iPhone · code 58' }));
    burrow.stop();
    makeBurrow(() => records);
    expect(await attemptConnection('c1', clientStatic, authenticator)).toMatchObject({ ok: true });
    expect(sessions.at(-1)!.label).toBe(PAIRING_UNKNOWN_DEVICE_LABEL);
  });

  /** Ask for a connection and return the decrypted outcome. */
  async function attemptConnection(
    clientId: string,
    clientStatic: NoiseKeyPair,
    authenticator: TestAuthenticator,
    tamper: {
      binding?: (binding: PresenceBinding) => PresenceBinding;
      accountId?: string;
      control?: Record<string, unknown>;
      presence?: PresenceProofV1;
    } = {},
  ): Promise<Record<string, unknown>> {
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection(clientId, clientStatic, connectionId);
    const honest = connectionBinding(
      connectionId,
      burrowChallenge,
      session,
      authenticator.credentialId,
    );
    const binding = tamper.binding ? tamper.binding(honest) : honest;
    const control =
      tamper.control ??
      ({
        presence:
          tamper.presence ??
          (await presenceProofFor(authenticator, binding, { accountId: tamper.accountId })),
      } as Record<string, unknown>);
    sendE2e(
      clientId,
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl(control)),
    );
    await settle();
    return await outcome(session, 'connection', connectionId);
  }

  it('answers pairing-required for every ACL miss, and says no more than that', async () => {
    const { authenticator, clientStatic } = await (async () => {
      makeBurrow();
      return await pairedClient();
    })();
    const paired = savedRecords[0]!;

    // A Client static nobody approved.
    expect(
      await attemptConnection('c2', await generateNoiseKeyPair(), authenticator),
    ).toEqual({ ok: false, code: 'pairing-required' });
    expect(accessEntries.at(-1)).toMatchObject({ reason: 'pairing-required: client-not-paired' });

    // A passkey nobody approved, from the approved browser: one the account
    // gained after pairing, which the Burrow never asks the Relay about.
    const strangerPasskey = await newAuthenticator();
    expect(await attemptConnection('c1', clientStatic, strangerPasskey)).toEqual({
      ok: false,
      code: 'pairing-required',
    });
    expect(accessEntries.at(-1)).toMatchObject({ reason: 'pairing-required: passkey-not-paired' });

    // Both halves foreign: an attacker with a browser and a passkey of their
    // own, whatever a compromised Relay vouched for. Nothing the ACL holds moved.
    expect(await attemptConnection('c4', await generateNoiseKeyPair(), strangerPasskey)).toEqual({
      ok: false,
      code: 'pairing-required',
    });
    expect(accessEntries.at(-1)).toMatchObject({
      reason: 'pairing-required: passkey-not-paired,client-not-paired',
    });
    expect(savedRecords).toEqual([paired]);

    // The paired static and the paired credential id, signed with another key:
    // the proof verifies against the key it presents, so the key-hash compare
    // is the one check between a stolen Client static and a terminal.
    const impostor = await createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN, credentialId: authenticator.credentialId });
    expect(await attemptConnection('c1', clientStatic, impostor)).toEqual({ ok: false, code: 'pairing-required' });
    expect(accessEntries.at(-1)).toMatchObject({
      event: 'connection-denied',
      reason: 'pairing-required: passkey-key-mismatch',
    });

    // Halves that are each paired, but never together: the conjunction is the
    // record, not the two identities.
    const other = await newAuthenticator();
    const otherStatic = await generateNoiseKeyPair();
    const invitation = await mintInvitation();
    const session = await openPairing('c3', invitation, otherStatic);
    const pairBinding: PresenceBinding = {
      kind: 'pairing',
      burrowId: enrollment.burrowId,
      handshakeHash: toBase64Url(session!.handshakeHash),
      passkeyCredentialId: other.credentialId,
    };
    sendE2e(
      'c3',
      'pairing',
      invitation.inviteId,
      'transport',
      toBase64Url(
        session!.sendControl({
          code: '11',
          label: PAIRING_DEVICE_LABELS[0],
          presence: await presenceProofFor(other, pairBinding),
        }),
      ),
    );
    await settle();
    await approvals[approvals.length - 1]!.approve('11');
    expect(savedRecords).toHaveLength(2);
    expect(await attemptConnection('c1', clientStatic, other)).toEqual({
      ok: false,
      code: 'pairing-required',
    });
    // The mismatch changed nothing about the record that does authorize.
    expect(savedRecords[0]).toEqual(paired);
  });

  it('refuses a proof that names the wrong ceremony values', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const denial = { ok: false, code: 'presence-rejected' };

    // Each of the three values the connection binding pins, one at a time.
    expect(
      await attemptConnection('c1', clientStatic, authenticator, {
        binding: (b) => ({ ...b, handshakeHash: randomBase64Url(32) }),
      }),
    ).toEqual(denial);
    expect(
      await attemptConnection('c1', clientStatic, authenticator, {
        binding: (b) => ({ ...b, burrowChallenge: randomBase64Url(32) }),
      }),
    ).toEqual(denial);
    expect(
      await attemptConnection('c1', clientStatic, authenticator, {
        binding: (b) => ({ ...b, connectionId: testRoutingId() }),
      }),
    ).toEqual(denial);
    // A pairing proof over this very handshake: the kinds differ, so a ceremony
    // that costs no Burrow challenge cannot stand in for one that does.
    expect(
      await attemptConnection('c1', clientStatic, authenticator, {
        binding: (b) => ({
          kind: 'pairing',
          burrowId: b.burrowId,
          handshakeHash: b.handshakeHash,
          passkeyCredentialId: b.passkeyCredentialId,
        }),
      }),
    ).toEqual(denial);
  });

  it('refuses a proof whose assertion was signed over a different binding', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    // The Relay substituting a challenge it minted for another ceremony: the
    // binding is this connection's, the signature is not.
    const presence = await presenceProofFor(authenticator, binding, {
      assertionBinding: { ...binding, connectionId: testRoutingId() },
    });
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence })),
    );
    await settle();
    expect(await outcome(session, 'connection', connectionId)).toEqual({
      ok: false,
      code: 'presence-rejected',
    });
  });

  it('refuses a replayed proof, because the Burrow challenge is single-use', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    const presence = await presenceProofFor(authenticator, binding);
    sendE2e('c1', 'connection', connectionId, 'transport', toBase64Url(session.sendControl({ presence })));
    await settle();
    expect(await outcome(session, 'connection', connectionId)).toEqual({ ok: true, burrowLabel: BURROW_LABEL });

    // The same proof against a fresh handshake: the challenge it names was
    // burned by the attempt above, so nothing about it is fresh any more.
    expect(await attemptConnection('c2', clientStatic, authenticator, { presence })).toEqual({
      ok: false,
      code: 'presence-rejected',
    });
  });

  it('refuses an expired Burrow challenge', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    clock += DEFAULT_CHALLENGE_TTL_MS + 1;
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    expect(await outcome(session, 'connection', connectionId)).toEqual({
      ok: false,
      code: 'presence-rejected',
    });
  });

  it('refuses an ACL record approved for another account', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    expect(
      await attemptConnection('c1', clientStatic, authenticator, { accountId: 'someone-else' }),
    ).toEqual({ ok: false, code: 'pairing-required' });
  });

  it('answers protocol-rejected for a control message it cannot read', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    expect(
      await attemptConnection('c1', clientStatic, authenticator, { control: { hello: 'there' } }),
    ).toEqual({ ok: false, code: 'protocol-rejected' });
  });

  it('destroys a session on the first invalid ciphertext', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const framesBefore = e2eFrames('connection', connectionId).length;
    sendE2e('c1', 'connection', connectionId, 'transport', toBase64Url(new Uint8Array(64)));
    await settle();
    // No outcome — there is nothing to say on a poisoned session — and the
    // pending state is gone, so an honest frame after it reaches nothing.
    expect(e2eFrames('connection', connectionId).length).toBe(framesBefore);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    expect(e2eFrames('connection', connectionId).length).toBe(framesBefore);
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('accepts keepalives on an established session and ignores them', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    await outcome(session, 'connection', connectionId);
    const framesBefore = socket.sent.length;
    sendE2e('c1', 'connection', connectionId, 'transport', toBase64Url(session.sendKeepalive()));
    await settle();
    expect(socket.sent.length).toBe(framesBefore);
    expect(sessions[0]!.handled).toEqual([]);
    expect(sessions[0]!.disposed).toBe(false);
  });

  // --- Presence window -----------------------------------------------------

  /** Redeem the window over an opened connection, whatever message 2 offered. */
  async function redeemWindow(clientId: string, connectionId: string, session: NoiseTransportSession) {
    sendE2e(
      clientId,
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: PRESENCE_WINDOW })),
    );
    await settle();
    return await outcome(session, 'connection', connectionId);
  }

  /**
   * Open a connection and redeem the window over it, whatever was offered.
   * `offer` is what message 2 said; `session` stays usable when it succeeded.
   */
  async function rideWindow(clientId: string, clientStatic: NoiseKeyPair, pairingSecret?: string) {
    const connectionId = testRoutingId();
    const { session, offer } = await openConnection(clientId, clientStatic, connectionId, { pairingSecret });
    return { offer, outcome: await redeemWindow(clientId, connectionId, session), session, connectionId };
  }

  /** One keepalive on an established session: Client activity, as the Burrow counts it. */
  async function keepalive(clientId: string, connectionId: string, session: NoiseTransportSession) {
    sendE2e(clientId, 'connection', connectionId, 'transport', toBase64Url(session.sendKeepalive()));
    await settle();
  }

  const success = { ok: true, burrowLabel: BURROW_LABEL };
  const presenceRejected = { ok: false, code: 'presence-rejected' };

  // --- Revocation (`docs/specs/remote-security-model.md` -> "Revocation") ---

  it('revoking a phone ends its live session, closes its window, and logs who asked', async () => {
    makeBurrow();
    const { clientStatic, record } = await pairedClient();
    expect((await rideWindow('c1', clientStatic)).outcome).toEqual(success);
    expect(burrow.establishedSessionCount).toBe(1);

    const revoked = burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');

    expect(revoked).toHaveLength(1);
    expect(burrow.establishedSessionCount).toBe(0);
    expect(sessions[0]!.disposed).toBe(true);
    expect(burrow.activeRecords).toEqual([]);
    await burrow.saveRevocations();
    expect(savedRecords).toEqual([expect.objectContaining({ revokedAt: clock })]);
    // Its window went with it, so the next connect is offered none.
    const again = await rideWindow('c2', clientStatic);
    expect(again.offer).toBe('none');
    expect(again.outcome).toEqual(presenceRejected);
    const deviceId = deviceIdFor(record.clientStaticPublicKey);
    expect(accessEntries.map(({ event }) => event)).toEqual([
      'paired',
      'connected',
      'ended',
      'revoked',
      'connection-denied',
    ]);
    expect(accessEntries[1]).toMatchObject({ deviceId, presence: 'window' });
    expect(accessEntries[2]).toMatchObject({ deviceId, path: 'relayed' });
    expect(accessEntries[3]).toMatchObject({ deviceId, by: 'settings' });
    expect(accessEntries[4]).toMatchObject({ deviceId, reason: 'presence-rejected: no-window-offered' });
  });

  it('a revoked phone that proves presence afresh is refused, with the ACL miss logged and never sent', async () => {
    makeBurrow();
    const { authenticator, clientStatic, record } = await pairedClient();
    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();

    expect(await outcome(session, 'connection', connectionId)).toEqual({ ok: false, code: 'pairing-required' });
    expect(accessEntries.at(-1)).toMatchObject({
      event: 'connection-denied',
      reason: 'pairing-required: passkey-not-paired,client-not-paired',
    });
  });

  it('trusts a revoked phone again only through a new pairing', async () => {
    makeBurrow();
    const { authenticator, clientStatic, record } = await pairedClient();
    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual({ ok: false, code: 'pairing-required' });

    const again = await requestPairing('c2', authenticator, { clientStatic });
    approvals.at(-1)!.approve(again.code);
    expect(await outcome(again.session, 'pairing', again.invitation.inviteId)).toMatchObject({ ok: true });
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual(success);
  });

  it('trusts another static under the same passkey only through its own pairing, each record standing alone', async () => {
    // A synced passkey on a second device, or this browser after losing its
    // data: the paired credential, and a Client static nobody approved.
    makeBurrow();
    const { authenticator, clientStatic, record } = await pairedClient();
    const fresh = await generateNoiseKeyPair();
    expect(await attemptConnection('c2', fresh, authenticator)).toEqual({ ok: false, code: 'pairing-required' });
    expect(accessEntries.at(-1)).toMatchObject({ reason: 'pairing-required: client-not-paired' });

    const second = await requestPairing('c2', authenticator, { clientStatic: fresh });
    approvals.at(-1)!.approve(second.code);
    expect(await outcome(second.session, 'pairing', second.invitation.inviteId)).toMatchObject({ ok: true });
    expect(await attemptConnection('c2', fresh, authenticator)).toEqual(success);
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual(success);
    expect(new Set(burrow.activeRecords.map(({ deliveryId }) => deliveryId)).size).toBe(2);

    // Revoking the stranded static leaves the one that replaced it standing.
    expect(burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings')).toHaveLength(1);
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual({ ok: false, code: 'pairing-required' });
    expect(await attemptConnection('c2', fresh, authenticator)).toEqual(success);
  });

  it('revoking a passkey ends every session it authorized', async () => {
    makeBurrow();
    const { clientStatic, record } = await pairedClient();
    expect((await rideWindow('c1', clientStatic)).outcome).toEqual(success);

    expect(burrow.revoke({ passkeyCredentialId: record.passkeyCredentialId }, 'settings')).toHaveLength(1);

    expect(burrow.establishedSessionCount).toBe(0);
    expect(burrow.activeRecords).toEqual([]);
  });

  it('a revocation whose save fails still refuses the phone, and the save rejects', async () => {
    const saveAcl = vi
      .fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockImplementationOnce((_burrowId, records) => {
        savedRecords = [...records];
      })
      .mockRejectedValueOnce(new Error('disk full'));
    makeBurrow(undefined, { saveAcl });
    const { clientStatic, record } = await pairedClient();
    expect((await rideWindow('c1', clientStatic)).outcome).toEqual(success);

    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');

    await expect(burrow.saveRevocations()).rejects.toThrow('disk full');
    expect(burrow.establishedSessionCount).toBe(0);
    expect(burrow.activeRecords).toEqual([]);
  });

  it('revoking what is not paired changes nothing', async () => {
    makeBurrow();
    const { record } = await pairedClient();

    expect(burrow.revoke({ passkeyCredentialId: 'someone-else' }, 'settings')).toEqual([]);

    expect(burrow.activeRecords).toEqual([record]);
  });

  it('writes no ACL from a runtime that stopped while its save waited behind another write', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi
      .fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockImplementationOnce((_burrowId, records) => {
        savedRecords = [...records];
      })
      .mockImplementationOnce(() => write.promise);
    makeBurrow(undefined, { saveAcl });
    const { record } = await pairedClient();
    const pairing = await requestPairing('c2', await newAuthenticator());
    const approved = approvals.at(-1)!.approve(pairing.code);
    await settle();
    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');
    const saved = burrow.saveRevocations();

    burrow.stop();
    write.resolve();
    await approved;

    await expect(saved).rejects.toThrow(/stopped/);
    expect(saveAcl).toHaveBeenCalledTimes(2);
  });

  it('applies a revocation at once while an earlier ACL write is stuck', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi
      .fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockImplementationOnce((_burrowId, records) => {
        savedRecords = [...records];
      })
      .mockImplementationOnce(() => write.promise)
      .mockImplementation((_burrowId, records) => {
        savedRecords = [...records];
      });
    makeBurrow(undefined, { saveAcl });
    const { clientStatic, record, authenticator } = await pairedClient();
    expect((await rideWindow('c1', clientStatic)).outcome).toEqual(success);
    const pairing = await requestPairing('c2', await newAuthenticator());
    const approved = approvals.at(-1)!.approve(pairing.code);
    await settle();

    expect(burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings')).toHaveLength(1);

    // Nothing above has awaited: the first write has not returned.
    expect(burrow.establishedSessionCount).toBe(0);
    expect(sessions[0]!.disposed).toBe(true);
    expect(burrow.activeRecords).toEqual([]);
    expect(await attemptConnection('c3', clientStatic, authenticator)).toEqual({
      ok: false,
      code: 'pairing-required',
    });

    // The approval's snapshot predates the revocation, and does not bring it back.
    const saved = burrow.saveRevocations();
    write.resolve();
    await Promise.all([approved, saved]);
    expect(burrow.activeRecords.map((active) => active.clientStaticPublicKey)).toEqual([
      toBase64Url(pairing.clientStatic.publicKey),
    ]);
    expect(await outcome(pairing.session, 'pairing', pairing.invitation.inviteId)).toMatchObject({ ok: true });
    // And the write queued after that approval carries both.
    expect(savedRecords.map(({ revokedAt }) => revokedAt !== null)).toEqual([true, false]);
  });

  it('a revocation during an approval write of the same phone leaves it unpaired, and says so', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi
      .fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockImplementationOnce((_burrowId, records) => {
        savedRecords = [...records];
      })
      .mockImplementationOnce(() => write.promise);
    makeBurrow(undefined, { saveAcl });
    const { clientStatic, record, authenticator } = await pairedClient();
    const again = await requestPairing('c2', authenticator, { clientStatic });
    const approved = approvals.at(-1)!.approve(again.code);
    await settle();

    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');
    write.resolve();
    await approved;

    expect(burrow.activeRecords).toEqual([]);
    expect(await outcome(again.session, 'pairing', again.invitation.inviteId)).toEqual({
      ok: false,
      code: 'user-denied',
    });
    // No window opened for a record that never went live, under the secret
    // the Burrow holds for it: the last write's.
    const held = pairingSecretFor(saveAcl.mock.calls.at(-1)![1], clientStatic);
    expect((await rideWindow('c3', clientStatic, held)).offer).toBe('none');
  });

  it('refuses an approval still queued when its phone was revoked, writing nothing for it', async () => {
    const write = Promise.withResolvers<void>();
    const saveAcl = vi
      .fn<NonNullable<BurrowOptions['saveAcl']>>()
      .mockImplementationOnce((_burrowId, records) => {
        savedRecords = [...records];
      })
      .mockImplementationOnce(() => write.promise);
    makeBurrow(undefined, { saveAcl });
    const { clientStatic, record, authenticator } = await pairedClient();
    const other = await requestPairing('c2', await newAuthenticator());
    const again = await requestPairing('c3', authenticator, { clientStatic });
    const stuck = approvals[1]!.approve(other.code);
    const queued = approvals[2]!.approve(again.code);
    await settle();

    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');
    write.resolve();
    await Promise.all([stuck, queued]);

    expect(saveAcl).toHaveBeenCalledTimes(2);
    expect(burrow.activeRecords.map((active) => active.clientStaticPublicKey)).toEqual([
      toBase64Url(other.clientStatic.publicKey),
    ]);
    expect(await outcome(again.session, 'pairing', again.invitation.inviteId)).toEqual({
      ok: false,
      code: 'user-denied',
    });
  });

  // --- Who the log names (`docs/specs/remote-security-model.md` -> "Access log") ---

  /** Run the reaper past a dead deadline; an `init` naming no invitation is refused by its id. */
  async function expirePending(ttl: number): Promise<void> {
    clock += ttl + 1;
    sendE2e('reaper', 'pairing', testRoutingId(), 'init', toBase64Url(new Uint8Array(96)));
    await settle();
  }

  it('names no device for a connection that expires with no Client transport message', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const entriesBefore = accessEntries.length;
    await openConnection('c1', clientStatic, testRoutingId());

    await expirePending(DEFAULT_CHALLENGE_TTL_MS);

    expect(burrow.trackedClientCount).toBe(0);
    expect(accessEntries).toHaveLength(entriesBefore);
  });

  it('names the device once a Client transport message decrypted, even if only a keepalive', async () => {
    makeBurrow();
    const { clientStatic, record } = await pairedClient();
    const connectionId = testRoutingId();
    const { session } = await openConnection('c1', clientStatic, connectionId);
    sendE2e('c1', 'connection', connectionId, 'transport', toBase64Url(session.sendKeepalive()));
    await settle();

    await expirePending(DEFAULT_CHALLENGE_TTL_MS);

    expect(accessEntries.at(-1)).toMatchObject({
      event: 'connection-denied',
      deviceId: deviceIdFor(record.clientStaticPublicKey),
      reason: 'presence-rejected',
    });
  });

  it('names no device for a pending connection a revocation refuses before it spoke', async () => {
    makeBurrow();
    const { clientStatic, record } = await pairedClient();
    await openConnection('c1', clientStatic, testRoutingId());

    burrow.revoke({ clientStaticPublicKey: record.clientStaticPublicKey }, 'settings');

    expect(accessEntries.map(({ event }) => event)).toEqual(['paired', 'revoked']);
  });

  it('names the device of a pairing refused after its request', async () => {
    makeBurrow();
    const { clientStatic, code } = await requestPairing('c1', await newAuthenticator());

    await approvals[0]!.approve(code === '42' ? '13' : '42');

    expect(accessEntries.at(-1)).toMatchObject({
      event: 'pairing-denied',
      deviceId: deviceIdFor(toBase64Url(clientStatic.publicKey)),
      reason: 'confirmation-mismatch',
    });
  });

  it('names no device for a pairing that expires before its request', async () => {
    makeBurrow();
    const session = await openPairing('c1', await mintInvitation(), await generateNoiseKeyPair());
    expect(session).not.toBeNull();

    await expirePending(DEFAULT_PAIRING_TTL_MS);

    expect(burrow.trackedClientCount).toBe(0);
    expect(accessEntries).toEqual([]);
  });

  it('opens a window at pairing, so the first connect verifies no assertion', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const verify = vi.spyOn(globalThis.crypto.subtle, 'verify');
    try {
      expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: PRESENCE_WINDOW, outcome: success });
      expect(verify).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
    }
    expect(sessions).toHaveLength(1);
  });

  it('offers no window it has verified no proof for, and a connection proof opens one', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const records = savedRecords;
    // A restart: the ACL survives, the windows do not.
    burrow.stop();
    makeBurrow(() => records);
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
    expect(burrow.pendingChallengeCount).toBe(0);
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual(success);
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: PRESENCE_WINDOW, outcome: success });
  });

  it('offers nothing to another Client static, and refuses its window request', async () => {
    makeBurrow();
    await pairedClient();
    expect(await rideWindow('c2', await generateNoiseKeyPair())).toMatchObject({
      offer: 'none',
      outcome: presenceRejected,
    });
  });

  it('closes a window left idle, consuming the challenge the refused ride named', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    clock += PRESENCE_WINDOW_IDLE_MS;
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
    expect(burrow.pendingChallengeCount).toBe(0);
  });

  it('refuses a window ride on an expired challenge, though the window is open', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, offer } = await openConnection('c1', clientStatic, connectionId);
    expect(offer).toBe(PRESENCE_WINDOW);
    clock += DEFAULT_CHALLENGE_TTL_MS + 1;
    expect(await redeemWindow('c1', connectionId, session)).toEqual(presenceRejected);
  });

  it('honors the offer it made though the window closed before the redeem', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    clock += PRESENCE_WINDOW_IDLE_MS - 1;
    const connectionId = testRoutingId();
    const { session, offer } = await openConnection('c1', clientStatic, connectionId);
    expect(offer).toBe(PRESENCE_WINDOW);
    // Idle past the window now, but inside the challenge's TTL.
    clock += 1;
    expect(await redeemWindow('c1', connectionId, session)).toEqual(success);
  });

  it('runs the ACL conjunction against the identities the offered window was opened for', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, offer } = await openConnection('c1', clientStatic, connectionId);
    expect(offer).toBe(PRESENCE_WINDOW);
    // Re-paired before the redeem, under another account: the record for this
    // passkey and static no longer names the account the offer was made for.
    const repair = await requestPairing('c2', authenticator, { clientStatic, accountId: 'someone-else' });
    approvals[approvals.length - 1]!.approve(repair.code);
    expect(await outcome(repair.session, 'pairing', repair.invitation.inviteId)).toMatchObject({ ok: true });
    expect(await redeemWindow('c1', connectionId, session)).toEqual({ ok: false, code: 'pairing-required' });
  });

  it('counts a live session’s activity, and folds an ended one’s in', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const ride = await rideWindow('c1', clientStatic);
    // Keepalives inside the idle reap hold the window open past its own idle
    // bound while the session lives.
    for (let i = 0; i < 4; i++) {
      clock += ESTABLISHED_IDLE_STEP_MS;
      await keepalive('c1', ride.connectionId, ride.session);
    }
    expect((await openConnection('c2', clientStatic, testRoutingId())).offer).toBe(PRESENCE_WINDOW);
    // Activity after that offer, then the session ends: its last keepalive is
    // what keeps the window open after it.
    clock += ESTABLISHED_IDLE_STEP_MS;
    await keepalive('c1', ride.connectionId, ride.session);
    const activeAt = clock;
    socket.receive({ t: 'client-gone', clientId: 'c1' });
    await settle();
    expect(sessions[0]!.disposed).toBe(true);
    clock = activeAt + PRESENCE_WINDOW_IDLE_MS - 1;
    expect(await rideWindow('c3', clientStatic)).toMatchObject({ offer: PRESENCE_WINDOW, outcome: success });
  });

  it('closes a window at its cap however active, because a ride never refreshes the proof', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const provedAt = clock;
    const first = await rideWindow('c1', clientStatic);
    // Nothing is reaped between frames here, so one keepalive stands in for
    // twelve hours of them.
    clock = provedAt + PRESENCE_WINDOW_MAX_MS - 1;
    await keepalive('c1', first.connectionId, first.session);
    const last = await rideWindow('c2', clientStatic);
    expect(last).toMatchObject({ offer: PRESENCE_WINDOW, outcome: success });
    clock += 1;
    await keepalive('c2', last.connectionId, last.session);
    expect(await rideWindow('c3', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
  });

  /** A passkey that asserts presence but not user verification. */
  const newUnverifiedAuthenticator = (): Promise<TestAuthenticator> =>
    createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN, userVerified: false });

  /** Pair under a Relay that does not yet demand user verification. */
  async function pairedWithoutUv() {
    const { clientStatic } = await pairedWithoutUvBy();
    return clientStatic;
  }

  async function pairedWithoutUvBy() {
    makeBurrow();
    const authenticator = await newUnverifiedAuthenticator();
    const { invitation, clientStatic, session, code } = await requestPairing('c1', authenticator);
    approvals[0]!.approve(code);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });
    return { authenticator, clientStatic };
  }

  /** Raise the UV demand from inside the Burrow's next signature check, i.e. mid-verification. */
  function raiseDuringVerify() {
    const verify = globalThis.crypto.subtle.verify.bind(globalThis.crypto.subtle);
    let raised = false;
    const spy = vi.spyOn(globalThis.crypto.subtle, 'verify').mockImplementation(((...args: Parameters<typeof verify>) => {
      if (!raised) {
        raised = true;
        socket.receive({ t: 'policy', requireUserVerification: true });
      }
      return verify(...args);
    }) as typeof verify);
    return { raised: () => raised, restore: () => spy.mockRestore() };
  }

  it('rejects a connection proof verified under the demand a raise replaced mid-verification', async () => {
    const { authenticator, clientStatic } = await pairedWithoutUvBy();
    const raise = raiseDuringVerify();
    try {
      expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual(presenceRejected);
      expect(raise.raised()).toBe(true);
    } finally {
      raise.restore();
    }
    // Nor did it open a window to ride.
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
  });

  it('rejects a pairing proof verified under the demand a raise replaced mid-verification', async () => {
    makeBurrow();
    const raise = raiseDuringVerify();
    let pairing;
    try {
      pairing = await requestPairing('c1', await newUnverifiedAuthenticator());
      expect(raise.raised()).toBe(true);
    } finally {
      raise.restore();
    }
    expect(approvals).toHaveLength(0);
    expect(await outcome(pairing.session, 'pairing', pairing.invitation.inviteId)).toEqual(presenceRejected);
  });

  it('rejects a pairing whose proof a raise outdated while it awaited local approval', async () => {
    makeBurrow();
    const { invitation, clientStatic, session, code } = await requestPairing('c1', await newUnverifiedAuthenticator());
    expect(approvals).toHaveLength(1);
    socket.receive({ t: 'policy', requireUserVerification: true });
    await approvals[0]!.approve(code);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toEqual(presenceRejected);
    expect(burrow.activeRecords).toHaveLength(0);
    expect(savedRecords).toHaveLength(0);
    expect((await openConnection('c1', clientStatic, testRoutingId())).offer).toBe('none');
  });

  it('commits a pairing a raise found mid-write, but opens no window on its outdated proof', async () => {
    const write = Promise.withResolvers<void>();
    makeBurrow(undefined, { saveAcl: () => write.promise });
    const { invitation, clientStatic, session, code } = await requestPairing('c1', await newUnverifiedAuthenticator());
    const completed = approvals[0]!.approve(code);
    await settle();
    socket.receive({ t: 'policy', requireUserVerification: true });
    write.resolve();
    await completed;
    // Local consent was final once the write started.
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });
    expect(burrow.activeRecords).toHaveLength(1);
    expect(await rideWindow('c2', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
  });

  it('clears every window when the Relay raises the UV demand', async () => {
    const clientStatic = await pairedWithoutUv();
    socket.receive({ t: 'policy', requireUserVerification: true });
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
  });

  it('voids an offer already made when the Relay raises the UV demand before its redeem', async () => {
    const clientStatic = await pairedWithoutUv();
    const connectionId = testRoutingId();
    const { session, offer } = await openConnection('c1', clientStatic, connectionId);
    expect(offer).toBe(PRESENCE_WINDOW);
    socket.receive({ t: 'policy', requireUserVerification: true });
    expect(await redeemWindow('c1', connectionId, session)).toEqual(presenceRejected);
  });

  it('voids an offer whose message 2 was still being written when the UV demand rose', async () => {
    const clientStatic = await pairedWithoutUv();
    // Count only X25519. A native Client also generates ML-KEM in message 1.
    // The Burrow's X25519 key marks message 2, after deciding the offer and before storing it.
    const generateKey = globalThis.crypto.subtle.generateKey.bind(globalThis.crypto.subtle);
    let x25519Keys = 0;
    const raiseMidHandshake = ((...args: Parameters<typeof generateKey>) => {
      const [algorithm] = args;
      const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
      if (name === 'X25519' && ++x25519Keys === 2) socket.receive({ t: 'policy', requireUserVerification: true });
      return generateKey(...args);
    }) as typeof generateKey;
    const raise = vi.spyOn(globalThis.crypto.subtle, 'generateKey').mockImplementation(raiseMidHandshake);
    const connectionId = testRoutingId();
    try {
      const { session, offer } = await openConnection('c1', clientStatic, connectionId);
      expect(x25519Keys).toBe(2);
      expect(offer).toBe(PRESENCE_WINDOW);
      expect(await redeemWindow('c1', connectionId, session)).toEqual(presenceRejected);
    } finally {
      raise.mockRestore();
    }
  });

  it('keeps its windows across a dropped relay socket, and clears them on stop()', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    socket.drop();
    await settle();
    burrow.start();
    socket.open();
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: PRESENCE_WINDOW, outcome: success });
    burrow.stop();
    burrow.start();
    socket.open();
    expect(await rideWindow('c1', clientStatic)).toMatchObject({ offer: 'none', outcome: presenceRejected });
  });

  // --- Lifecycle -----------------------------------------------------------

  it('disposes a client’s ceremonies and session on client-gone', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection('c1', clientStatic, connectionId);
    const binding = connectionBinding(connectionId, burrowChallenge, session, authenticator.credentialId);
    sendE2e(
      'c1',
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    socket.receive({ t: 'client-gone', clientId: 'c1' });
    await settle();
    expect(sessions[0]!.disposed).toBe(true);
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('drops every ceremony and invitation when the relay socket closes', async () => {
    makeBurrow();
    await requestPairing('c1', await newAuthenticator());
    const spare = await mintInvitation();
    socket.drop();
    await settle();
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.outstandingInvitationCount).toBe(0);
    // The code on a second window's screen dies with the socket it was minted
    // over: its one-use key lived only in the Burrow that just lost the relay.
    expect(burrow.invitationState(spare.inviteId)).toBe('consumed');
    expect(dismissed).toContain('c1');
    // But nobody scanned it, so the panel must not be told it was: `dropped`
    // and `consumed` are different facts, and only the reserved one is spent.
    expect(invitationEvents).toContainEqual({ inviteId: spare.inviteId, state: 'dropped' });
    expect(invitationEvents.filter((e) => e.state === 'dropped')).toHaveLength(1);
  });

  it('ignores late opens from a stopped or superseded socket', () => {
    makeBurrow();
    const retiredSocket = socket;
    burrow.stop();
    retiredSocket.open();
    expect(burrow.status).toBe('stopped');

    burrow.start();
    retiredSocket.open();
    expect(burrow.status).toBe('connecting');
    socket.open();
    expect(burrow.status).toBe('connected');
  });

  it('ignores a retired socket client-gone after restarting', async () => {
    makeBurrow();
    const { authenticator, clientStatic } = await pairedClient();
    const retiredSocket = socket;
    burrow.stop();
    burrow.start();
    socket.open();
    expect(await attemptConnection('c1', clientStatic, authenticator)).toMatchObject({ ok: true });
    expect(sessions).toHaveLength(1);

    retiredSocket.receive({ t: 'client-gone', clientId: 'c1' });
    await settle();
    expect(sessions[0]!.disposed).toBe(false);
    expect(burrow.trackedClientCount).toBe(1);

    socket.receive({ t: 'client-gone', clientId: 'c1' });
    await settleUntil(() => sessions[0]!.disposed);
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('client-gone during a handshake disposes what the handshake then creates', async () => {
    // `client-gone` is queued on the same chain as every `e2e` step. Run inline
    // it would land *between* the responder's awaits, find nothing to dispose,
    // and leave the resumed init holding a reserved invitation and a client
    // entry for a peer the relay has already forgotten — one nothing removes.
    makeBurrow();
    const invitation = await mintInvitation();
    await sendPairingInit('c1', invitation);
    // No await between the two: the init's WebCrypto is still in flight.
    socket.receive({ t: 'client-gone', clientId: 'c1' });
    // Named, not counted: the step this waits on is a dozen WebCrypto awaits,
    // which no fixed number of turns can be trusted to cover.
    await settleUntil(() => burrow.invitationState(invitation.inviteId) === 'consumed');

    expect(burrow.trackedClientCount).toBe(0);
    expect(approvals).toEqual([]);
    // The invitation is spent either way — a phone did complete message 1
    // against it — but it must not be left `reserved` on a client that is gone.
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
    expect(burrow.outstandingInvitationCount).toBe(0);
  });

  it('a mint that retires the invitation mid-handshake allocates nothing', async () => {
    // `mintInvitation` is the panel's, not the relay's: it runs off the frame
    // chain and reaps synchronously, so it can retire the very entry a
    // suspended `#onPairingInit` is holding. Resuming onto that detached object
    // would announce `reserved` for an id already reported gone, and leave a
    // client entry naming an invitation no dispose can retire.
    makeBurrow();
    const invitation = await mintInvitation();
    await sendPairingInit('c1', invitation);
    // No await between the two: the init's WebCrypto is still in flight when
    // the clock moves past the TTL and the next mint reaps it.
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    await mintInvitation();
    await settleUntil(() =>
      invitationEvents.some((e) => e.inviteId === invitation.inviteId && e.state === 'expired'),
    );

    expect(invitationEvents).toContainEqual({
      inviteId: invitation.inviteId,
      state: 'expired',
    });
    // Nothing after the terminal event: the resumed handshake stood down.
    expect(invitationEvents.filter((e) => e.inviteId === invitation.inviteId)).toHaveLength(1);
    expect(burrow.trackedClientCount).toBe(0);
    expect(approvals).toEqual([]);
  });

  /** Send pairing message 1 without awaiting the Burrow's answer. */
  async function sendPairingInit(clientId: string, invitation: PairingInvitation): Promise<void> {
    const handshake = await createNoiseInitiator({
      prologue: pairingInvitationPrologue(invitation),
      staticKeyPair: await generateNoiseKeyPair(),
      remoteStaticPublicKey: invitation.ephPub,
      suite: NOISE_IKHFS_PROTOCOL_NAME,
    });
    sendE2e(clientId, 'pairing', invitation.inviteId, 'init', toBase64Url(await handshake.writeMessage()));
  }

  // Teardown is not a frame: `stop()` and the socket's own `close` run it
  // synchronously, so it lands mid-await where the chain cannot order it. A
  // handshake finishing afterwards must not re-reserve the invitation it just
  // retired, and must not allocate an entry no later close will ever clear.
  it.each([
    ['stop()', () => burrow.stop()],
    ['a dropped socket', () => socket.drop()],
  ])('a handshake finishing after %s allocates nothing', async (_name, teardown) => {
    makeBurrow();
    const invitation = await mintInvitation();
    await sendPairingInit('c1', invitation);
    teardown();
    await settle();

    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.outstandingInvitationCount).toBe(0);
    expect(invitationEvents.at(-1)).not.toMatchObject({ state: 'reserved' });
    expect(burrow.invitationState(invitation.inviteId)).toBe('consumed');
  });

  it('a connection handshake finishing after stop() allocates nothing', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const handshake = await createNoiseInitiator({
      prologue: e2eConnectionPrologue(enrollment.burrowId, connectionId),
      staticKeyPair: clientStatic,
      remoteStaticPublicKey: fromBase64Url(enrollment.noiseStaticPublicKey!),
    });
    sendE2e('c2', 'connection', connectionId, 'init', toBase64Url(await handshake.writeMessage()));
    burrow.stop();
    await settle();

    expect(burrow.trackedClientCount).toBe(0);
  });

  it('ignores a connection init delivered after stop()', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    const connectionId = testRoutingId();
    const handshake = await createNoiseInitiator({
      prologue: e2eConnectionPrologue(enrollment.burrowId, connectionId),
      staticKeyPair: clientStatic,
      remoteStaticPublicKey: fromBase64Url(enrollment.noiseStaticPublicKey!),
    });
    const init = toBase64Url(await handshake.writeMessage());
    burrow.stop();
    sendE2e('c2', 'connection', connectionId, 'init', init);
    await settle();

    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.status).toBe('stopped');
  });

  it('expiring a scanned invitation reports consumed, and says the request timed out', async () => {
    // The pairing shares the invitation's `expiresAt`, so one sweep covers
    // both: the code is `consumed` because a phone did scan it — anything else
    // would flip the panel to "nobody scanned it" about the code in their hand
    // — and the pairing's own deadline is the only thing that knows why. It
    // therefore runs first, and its outcome is what a person still deciding at
    // the modal is left holding.
    makeBurrow();
    const { invitation } = await requestPairing('c1', await newAuthenticator());
    invitationEvents.length = 0;
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    // Any `init` runs the reaper; this one is refused by the id it names.
    sendE2e('c2', 'pairing', invitation.inviteId, 'init', toBase64Url(new Uint8Array(96)));
    await settle();

    expect(invitationEvents).toEqual([
      { inviteId: invitation.inviteId, state: 'consumed', outcome: 'expired' },
    ]);
  });

  it('evicting a scanned invitation at the cap reports consumed, not dropped', async () => {
    // `dropped` means nobody scanned it. The oldest by insertion is whatever it
    // is doing, so an eviction that always said `dropped` would tell the panel
    // to offer a new code for a ceremony a phone is mid-way through.
    makeBurrow();
    const scanned = await requestPairing('c1', await newAuthenticator());
    invitationEvents.length = 0;
    for (let i = 0; i < MAX_TOKENS_PER_BURROW; i += 1) await mintInvitation();

    expect(invitationEvents).toContainEqual({
      inviteId: scanned.invitation.inviteId,
      state: 'consumed',
    });
    expect(
      invitationEvents.filter((e) => e.inviteId === scanned.invitation.inviteId),
    ).toHaveLength(1);
  });

  it('still reports the outcome of a ceremony whose invitation was evicted', async () => {
    // Eviction spends the code but not the ceremony a phone is mid-way
    // through; how that ends is the person's to hear either way.
    makeBurrow();
    const scanned = await requestPairing('c1', await newAuthenticator());
    for (let i = 0; i < MAX_TOKENS_PER_BURROW; i += 1) await mintInvitation();
    invitationEvents.length = 0;
    clock += DEFAULT_PAIRING_TTL_MS + 1;
    sendE2e('c2', 'pairing', scanned.invitation.inviteId, 'init', toBase64Url(new Uint8Array(96)));
    await settle();

    expect(invitationEvents).toContainEqual({
      inviteId: scanned.invitation.inviteId,
      state: 'consumed',
      outcome: 'expired',
    });
  });

  it('stands down for good on a displacement close', async () => {
    makeBurrow();
    socket.closeWith(WS_CLOSE_BURROW_REPLACED);
    await settle();
    expect(burrow.status).toBe('displaced');
  });

  it('latches removed on 4001 and not-entitled on 4002, disposing its sessions, until start()', async () => {
    for (const [code, latch] of [
      [WS_CLOSE_BURROW_REVOKED, 'removed'],
      [WS_CLOSE_BURROW_NOT_ENTITLED, 'not-entitled'],
    ] as const) {
      sessions = [];
      makeBurrow();
      const { authenticator, clientStatic } = await pairedClient();
      expect(await attemptConnection('c1', clientStatic, authenticator)).toMatchObject({ ok: true });
      const latchedSocket = socket;
      latchedSocket.closeWith(code);
      await settle();
      expect(burrow.status).toBe(latch);
      expect(sessions[0]!.disposed).toBe(true);
      expect(socket).toBe(latchedSocket);

      // Only an explicit start comes back.
      burrow.start();
      expect(socket).not.toBe(latchedSocket);
      expect(burrow.status).toBe('connecting');
    }
  });

  it('raises its UV demand on the Relay\'s policy frame, and nothing lowers it again', async () => {
    const raised = vi.fn();
    makeBurrow(() => [], { onPolicyRaised: raised });
    // Enrolled without UV, and a Relay reporting none raises nothing: a
    // presence-only passkey pairs.
    socket.receive({ t: 'policy' });
    socket.receive({ t: 'policy', requireUserVerification: false });
    expect(raised).not.toHaveBeenCalled();
    const authenticator = await createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN, userVerified: false });
    const { invitation, clientStatic, session, code } = await requestPairing('c1', authenticator);
    approvals[0]!.approve(code);
    expect(await outcome(session, 'pairing', invitation.inviteId)).toMatchObject({ ok: true });

    // The operator turned UV on after enrollment; the Relay says so on connect.
    socket.receive({ t: 'policy', requireUserVerification: true });
    expect(raised).toHaveBeenCalledTimes(1);
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual({
      ok: false,
      code: 'presence-rejected',
    });

    // A Relay reporting less (or reporting it again) changes nothing.
    socket.receive({ t: 'policy' });
    socket.receive({ t: 'policy', requireUserVerification: false });
    socket.receive({ t: 'policy', requireUserVerification: true });
    expect(raised).toHaveBeenCalledTimes(1);
    expect(await attemptConnection('c1', clientStatic, authenticator)).toEqual({
      ok: false,
      code: 'presence-rejected',
    });
  });

  it('keeps its enrolled UV demand when the Relay reports none', async () => {
    const enrolled = enrollment;
    enrollment = { ...enrolled, requireUserVerification: true };
    try {
      makeBurrow();
      socket.receive({ t: 'policy', requireUserVerification: false });
      const authenticator = await createTestAuthenticator({ rpId: RP_ID, origin: ORIGIN, userVerified: false });
      await requestPairing('c1', authenticator);
      expect(approvals).toEqual([]);
    } finally {
      enrollment = enrolled;
    }
  });

  it('ignores the pre-cutover frame types', async () => {
    makeBurrow();
    for (const t of ['pair', 'pair-status', 'connect', 'connect2', 'msg']) {
      socket.receive({ t, clientId: 'c1', request: {}, query: {}, data: {} });
    }
    await settle();
    expect(socket.sent).toEqual([]);
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('ignores a client-gone whose clientId is past the wire bound', async () => {
    makeBurrow();
    await requestPairing('c1', await newAuthenticator());
    expect(burrow.trackedClientCount).toBe(1);
    // The relay chooses this value and this is the one frame that reaches the
    // client map without the `e2e` guard, so the Burrow bounds it itself.
    socket.receive({ t: 'client-gone', clientId: 'x'.repeat(257) });
    socket.receive({ t: 'client-gone', clientId: 42 });
    await settle();
    expect(burrow.trackedClientCount).toBe(1);
    socket.receive({ t: 'client-gone', clientId: 'c1' });
    await settle();
    expect(burrow.trackedClientCount).toBe(0);
  });

  it('allocates no challenge for a connection init that never authenticates', async () => {
    makeBurrow();
    const { clientStatic } = await pairedClient();
    expect(burrow.pendingChallengeCount).toBe(0);
    // Nothing but its own TTL reclaims a challenge, so a garbage `init` must
    // not leave one behind: the relay can send those at line rate.
    for (let i = 0; i < 5; i += 1) {
      sendE2e('c2', 'connection', testRoutingId(), 'init', toBase64Url(new Uint8Array(96)));
    }
    await settle();
    expect(burrow.pendingChallengeCount).toBe(0);
    // A real message 1 does allocate one — otherwise the assertion above would
    // pass against a Burrow that never issues at all.
    await openConnection('c1', clientStatic, testRoutingId());
    expect(burrow.pendingChallengeCount).toBe(1);
  });

  it('drops a frame whose routing values are out of shape, before any crypto', async () => {
    makeBurrow();
    const generateKey = vi.spyOn(globalThis.crypto.subtle, 'generateKey');
    const invitation = await mintInvitation();
    generateKey.mockClear();
    for (const frame of [
      { t: 'e2e', clientId: 'c1', burrowId: 'short', kind: 'pairing', id: invitation.inviteId, step: 'init', ct: 'AAAA' },
      { t: 'e2e', clientId: 'c1', burrowId: enrollment.burrowId, kind: 'nope', id: invitation.inviteId, step: 'init', ct: 'AAAA' },
      { t: 'e2e', clientId: 'c1', burrowId: enrollment.burrowId, kind: 'pairing', id: 'short', step: 'init', ct: 'AAAA' },
      { t: 'e2e', clientId: 'c1', burrowId: enrollment.burrowId, kind: 'pairing', id: invitation.inviteId, step: 'init', ct: 'not base64url!' },
      { t: 'e2e', clientId: 42, burrowId: enrollment.burrowId, kind: 'pairing', id: invitation.inviteId, step: 'init', ct: 'AAAA' },
    ]) {
      socket.receive(frame);
    }
    await settle();
    expect(generateKey).not.toHaveBeenCalled();
    expect(burrow.trackedClientCount).toBe(0);
    expect(burrow.invitationState(invitation.inviteId)).toBe('live');
    generateKey.mockRestore();
  });

  // --- The direct path -------------------------------------------------------

  /** Pair, connect, and promote one client; the whole Client side is real. */
  async function establishSession(clientId = 'c1') {
    const { authenticator, clientStatic } = await pairedClient(clientId);
    const connectionId = testRoutingId();
    const { session, burrowChallenge } = await openConnection(clientId, clientStatic, connectionId);
    const binding = connectionBinding(
      connectionId,
      burrowChallenge,
      session,
      authenticator.credentialId,
    );
    sendE2e(
      clientId,
      'connection',
      connectionId,
      'transport',
      toBase64Url(session.sendControl({ presence: await presenceProofFor(authenticator, binding) })),
    );
    await settle();
    expect(await outcome(session, 'connection', connectionId)).toEqual({
      ok: true,
      burrowLabel: BURROW_LABEL,
    });
    return { session, connectionId, clientId };
  }

  /**
   * Decrypt the transport frame at `index`, which must be a control message;
   * index 0 is the connection outcome and the signals follow it.
   */
  function controlAt(
    session: NoiseTransportSession,
    connectionId: string,
    index: number,
  ): Promise<Record<string, unknown>> {
    return readOutcome(socket, session, 'connection', connectionId, index);
  }

  /** One `direct-*` signal from the Client, on the established session. */
  function sendSignal(
    clientId: string,
    connectionId: string,
    session: NoiseTransportSession,
    signal: Record<string, unknown>,
  ): void {
    sendE2e(clientId, 'connection', connectionId, 'transport', toBase64Url(session.sendControl(signal)));
  }

  const OFFER_SDP = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';

  it('declines an offer it has no way to answer, and answers a second one not at all', async () => {
    // No `directPeering`: a runtime whose native addon will not load
    // (`docs/specs/remote-api.md` → Transport → "Direct path").
    makeBurrow();
    const { session, connectionId, clientId } = await establishSession();

    sendSignal(clientId, connectionId, session, { v: 1, t: 'direct-offer', sdp: OFFER_SDP });

    expect(await controlAt(session, connectionId, 1)).toEqual({ v: 1, t: 'direct-decline' });

    // **One attempt per session.** A second offer allocates nothing and is not
    // answered — not even with another decline.
    sendSignal(clientId, connectionId, session, { v: 1, t: 'direct-offer', sdp: OFFER_SDP });
    await settle();
    expect(transportFrames(connectionId)).toHaveLength(2);

    // And the session is untouched: protocol-v1 still crosses it.
    for (const ciphertext of session.sendApp(
      utf8Encode(JSON.stringify({ requestId: 'r1', method: 'hello' })),
    )) {
      sendE2e(clientId, 'connection', connectionId, 'transport', toBase64Url(ciphertext));
    }
    await settle();
    expect(sessions[0]!.handled).toEqual([{ requestId: 'r1', method: 'hello' }]);
    expect(sessions[0]!.disposed).toBe(false);
  });

  it('ignores a control message that is not a signal, rather than failing the session', async () => {
    // The compatibility rule the whole staging rests on: an established session
    // carrying a control shape this peer does not know stays up.
    makeBurrow();
    const { session, connectionId, clientId } = await establishSession();

    sendSignal(clientId, connectionId, session, { v: 2, t: 'direct-offer', sdp: OFFER_SDP });
    sendSignal(clientId, connectionId, session, { t: 'something-else' });
    sendSignal(clientId, connectionId, session, { v: 1, t: 'direct-offer' });
    // A signal only the Burrow sends is ignored coming the other way.
    sendSignal(clientId, connectionId, session, { v: 1, t: 'direct-decline' });
    await settle();

    expect(transportFrames(connectionId)).toHaveLength(1);
    expect(burrow.establishedSessionCount).toBe(1);
    expect(sessions[0]!.disposed).toBe(false);
  });
});
