/**
 * `Noise_IK_25519_ChaChaPoly_SHA256`,
 * `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`, and
 * `Noise_IKhfs+psk2_25519+MLKEM768_ChaChaPoly_SHA256`, and the responder told
 * which it accepts (docs/specs/remote-security-model.md -> Noise suite).
 *
 * The primitives meet published vectors: RFC 7748 and RFC 8439 here, NIST's
 * ACVP in `ml-kem.test.mjs`. Cacophony's published IK vector checks this
 * module's IK path directly. No third party publishes a vector for either
 * hybrid suite, so they run through `harness/ikhfs-reference.mjs`, a
 * `node:crypto` reference on OpenSSL's primitives that Cacophony's IK and
 * IKpsk2 vectors also check (the latter its `psk2` mechanics): the reference
 * checks this module through two regression pins
 * (`vectors/noise-ikhfs*-25519-mlkem768-chachapoly-sha256.json`) and live in
 * both roles.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

import { createHmac } from 'node:crypto';

import {
  IKPSK2_PROTOCOL_NAME,
  IK_PROTOCOL_NAME,
  PKCS8_X25519_HEADER,
  referenceInitiator,
  referenceResponder,
  referenceTransport,
} from './harness/ikhfs-reference.mjs';
import {
  NOISE_IKHFS_PROTOCOL_NAME,
  NOISE_IKHFS_PSK2_PROTOCOL_NAME,
  NOISE_IK_PROTOCOL_NAME,
  NOISE_INITIATOR_SUITE,
  NOISE_MAX_MESSAGE_LENGTH,
  NoiseCipherState,
  NoiseError,
  concatBytes,
  createNoiseInitiator,
  createNoiseResponder,
  deriveNoiseStaticPublicKey,
  fromBase64Url,
  generateNoiseKeyPair,
  importNoiseStaticPrivateKey,
  isNoiseStaticMaterial,
  mintNoiseStaticKeyPair,
  noiseNonceBytes,
  x25519Agree,
} from '../dist/index.js';

const TAG_LENGTH = 16;

const VECTOR = JSON.parse(
  readFileSync(
    new URL('./vectors/noise-ikhfs-25519-mlkem768-chachapoly-sha256.json', import.meta.url),
    'utf8',
  ),
);
const CACOPHONY_IK = JSON.parse(
  readFileSync(new URL('./vectors/noise-ik-25519-chachapoly-sha256.json', import.meta.url), 'utf8'),
);
const CACOPHONY_IKPSK2 = JSON.parse(
  readFileSync(new URL('./vectors/noise-ikpsk2-25519-chachapoly-sha256.json', import.meta.url), 'utf8'),
);
const PSK_VECTOR = JSON.parse(
  readFileSync(
    new URL('./vectors/noise-ikhfs+psk2-25519-mlkem768-chachapoly-sha256.json', import.meta.url),
    'utf8',
  ),
);
const ACVP = JSON.parse(readFileSync(new URL('./vectors/ml-kem-768-acvp.json', import.meta.url), 'utf8'));

/** IK: `e` + sealed `s` + the payload tag; `e` + the payload tag. */
const IK_MESSAGE_1_OVERHEAD = 32 + (32 + 16) + 16;
const IK_MESSAGE_2_OVERHEAD = 32 + 16;
/** IKhfs adds sealed `e1` to message 1 and sealed `ekem1` to message 2. */
const IKHFS_MESSAGE_1_OVERHEAD = IK_MESSAGE_1_OVERHEAD + (1184 + 16);
const IKHFS_MESSAGE_2_OVERHEAD = IK_MESSAGE_2_OVERHEAD + (1088 + 16);

const EMPTY = new Uint8Array(0);

function unhex(text) {
  const out = new Uint8Array(text.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Vector private keys are raw 32-byte X25519 scalars; WebCrypto only imports
// PKCS#8, so they are wrapped in the fixed DER header for `id-X25519`.
async function importScalar(scalarHex) {
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    concatBytes(PKCS8_X25519_HEADER, unhex(scalarHex)),
    { name: 'X25519' },
    true,
    ['deriveBits'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', privateKey);
  return { privateKey, publicKey: fromBase64Url(jwk.x) };
}

/** The vector's four keypairs, imported once. */
const keys = {
  initStatic: await importScalar(VECTOR.init_static),
  initEphemeral: await importScalar(VECTOR.init_ephemeral),
  respStatic: await importScalar(VECTOR.resp_static),
  respEphemeral: await importScalar(VECTOR.resp_ephemeral),
};

/** A vector's pre-shared key as production holds one: a nonextractable HKDF key, or none. */
async function pskOf(vector, side) {
  const psks = vector[`${side}_psks`];
  if (psks === undefined) return undefined;
  return await crypto.subtle.importKey('raw', unhex(psks[0]), 'HKDF', false, ['deriveBits']);
}

/** One side's injected ephemerals for `vector`: `e`, and the KEM seed where its suite has one. */
function ephemeralsOf(vector, keyPair, kemSeed) {
  return kemSeed === undefined ? { keyPair } : { keyPair, kemSeed: unhex(kemSeed) };
}

/** Production's initiator on `vector`'s inputs, in its suite; the pinned hybrid one by default. */
async function newInitiator(overrides = {}, vector = VECTOR) {
  return await createNoiseInitiator({
    prologue: unhex(vector.init_prologue),
    staticKeyPair: keys.initStatic,
    remoteStaticPublicKey: unhex(vector.init_remote_static),
    ephemerals: ephemeralsOf(vector, keys.initEphemeral, vector.init_kem_seed),
    suite: vector.protocol_name,
    psk: await pskOf(vector, 'init'),
    ...overrides,
  });
}

function newResponder(overrides = {}, vector = VECTOR) {
  return createNoiseResponder({
    prologue: unhex(vector.resp_prologue),
    staticKeyPair: keys.respStatic,
    ephemerals: ephemeralsOf(vector, keys.respEphemeral, vector.resp_kem_seed),
    suites: [vector.protocol_name],
    ...overrides,
  });
}

/** Replay `vector`'s handshake and hand back both completed sides. */
async function completeHandshake(initiatorOverrides = {}, responderOverrides = {}, vector = VECTOR) {
  const initiator = await newInitiator(initiatorOverrides, vector);
  const responder = await newResponder(responderOverrides, vector);
  await responder.readMessage(await initiator.writeMessage(unhex(vector.messages[0].payload)));
  await initiator.readMessage(
    await responder.writeMessage(unhex(vector.messages[1].payload), await pskOf(vector, 'resp')),
  );
  return { initiator, responder };
}

test('the vectors are the suites this module implements', () => {
  assert.equal(CACOPHONY_IK.protocol_name, NOISE_IK_PROTOCOL_NAME);
  assert.equal(VECTOR.protocol_name, NOISE_IKHFS_PROTOCOL_NAME);
  assert.equal(PSK_VECTOR.protocol_name, NOISE_IKHFS_PSK2_PROTOCOL_NAME);
  assert.equal(CACOPHONY_IKPSK2.protocol_name, IKPSK2_PROTOCOL_NAME);
  // The pins reuse Cacophony's keys, so `keys` serves every vector, and the
  // PSK pin reuses the hybrid pin's KEM seeds and Cacophony IKpsk2's key.
  for (const field of ['init_static', 'init_ephemeral', 'resp_static', 'resp_ephemeral', 'init_remote_static']) {
    for (const vector of [VECTOR, PSK_VECTOR, CACOPHONY_IKPSK2]) assert.equal(vector[field], CACOPHONY_IK[field], field);
  }
  for (const field of ['init_kem_seed', 'resp_kem_seed']) assert.equal(PSK_VECTOR[field], VECTOR[field], field);
  assert.deepEqual(PSK_VECTOR.init_psks, CACOPHONY_IKPSK2.init_psks);
  assert.deepEqual(PSK_VECTOR.resp_psks, CACOPHONY_IKPSK2.resp_psks);
  for (const vector of [VECTOR, PSK_VECTOR]) {
    assert.equal(vector.messages.length, 6);
    assert.equal(unhex(vector.messages[0].ciphertext).length, IKHFS_MESSAGE_1_OVERHEAD + unhex(vector.messages[0].payload).length);
    assert.equal(unhex(vector.messages[1].ciphertext).length, IKHFS_MESSAGE_2_OVERHEAD + unhex(vector.messages[1].payload).length);
  }
});

/** The reference initiator on a vector's inputs. */
function vectorInitiator(vector, overrides = {}) {
  return referenceInitiator({
    protocolName: vector.protocol_name,
    prologue: unhex(vector.init_prologue),
    s: unhex(vector.init_static),
    e: unhex(vector.init_ephemeral),
    rs: unhex(vector.init_remote_static),
    kemSeed: vector.init_kem_seed === undefined ? undefined : unhex(vector.init_kem_seed),
    psk: vector.init_psks === undefined ? undefined : unhex(vector.init_psks[0]),
    payload: unhex(vector.messages[0].payload),
    ...overrides,
  });
}

/** The reference responder on a vector's inputs. */
function vectorResponder(vector, overrides) {
  return referenceResponder({
    protocolName: vector.protocol_name,
    prologue: unhex(vector.resp_prologue),
    s: unhex(vector.resp_static),
    e: unhex(vector.resp_ephemeral),
    psk: vector.resp_psks === undefined ? undefined : unhex(vector.resp_psks[0]),
    payload: unhex(vector.messages[1].payload),
    ...overrides,
  });
}

/** A vector's transport messages under a pair of `Split` keys. */
function assertTransport(vector, keys) {
  for (let i = 2; i < vector.messages.length; i++) {
    const key = i % 2 === 0 ? keys.initiatorToResponder : keys.responderToInitiator;
    const { payload, ciphertext } = vector.messages[i];
    assert.equal(hex(referenceTransport(key, BigInt((i - 2) >> 1), unhex(payload))), ciphertext, `message ${i}`);
  }
}

test('an initiator told no suite sends the classical one', async () => {
  assert.equal(NOISE_INITIATOR_SUITE, NOISE_IK_PROTOCOL_NAME);
  const initiator = await createNoiseInitiator({
    prologue: EMPTY,
    staticKeyPair: keys.initStatic,
    remoteStaticPublicKey: keys.respStatic.publicKey,
  });
  assert.equal((await initiator.writeMessage()).length, IK_MESSAGE_1_OVERHEAD);
});

/** The connection responder's two suites, as the Burrow accepts them. */
const CONNECTION_SUITES = [NOISE_IKHFS_PSK2_PROTOCOL_NAME, NOISE_IK_PROTOCOL_NAME];
const PSK = await pskOf(PSK_VECTOR, 'init');
const pskFor = (suite) => (suite === NOISE_IKHFS_PSK2_PROTOCOL_NAME ? PSK : undefined);

/** The connection responder, and an initiator sending `suite`. */
async function dualAcceptPair(suite, suites = CONNECTION_SUITES) {
  const prologue = Uint8Array.of(7, 7);
  const initiator = await createNoiseInitiator({
    prologue,
    staticKeyPair: keys.initStatic,
    remoteStaticPublicKey: keys.respStatic.publicKey,
    suite,
    psk: pskFor(suite),
  });
  const responder = await createNoiseResponder({ prologue, staticKeyPair: keys.respStatic, suites });
  return { initiator, responder };
}

// Model a browser with WebCrypto X25519 but no ML-KEM. Hide just the KEM
// capability while one peer runs, leaving the other on Node's native path.
async function withoutNativeKem(run) {
  const subtle = crypto.subtle;
  Object.defineProperties(subtle, {
    encapsulateBits: { configurable: true, value: undefined },
    decapsulateBits: { configurable: true, value: undefined },
  });
  try {
    return await run();
  } finally {
    delete subtle.encapsulateBits;
    delete subtle.decapsulateBits;
  }
}

for (const nativeClient of [true, false]) {
  test(`hybrid handshake with native ML-KEM only on the ${nativeClient ? 'Client' : 'Burrow'}`, async (t) => {
    const subtle = Object.getPrototypeOf(crypto.subtle);
    const generate = t.mock.method(subtle, 'generateKey');
    const encap = t.mock.method(subtle, 'encapsulateBits');
    const decap = t.mock.method(subtle, 'decapsulateBits');
    const { initiator, responder } = await dualAcceptPair(NOISE_IKHFS_PSK2_PROTOCOL_NAME);
    const send = () => initiator.writeMessage();
    const reply = () => responder.writeMessage(EMPTY, PSK);
    await responder.readMessage(await (nativeClient ? send() : withoutNativeKem(send)));
    const message2 = await (nativeClient ? withoutNativeKem(reply) : reply());
    await initiator.readMessage(message2);
    assert.deepEqual(initiator.session.handshakeHash, responder.session.handshakeHash);
    assert.equal(encap.mock.callCount(), nativeClient ? 0 : 1);
    assert.equal(decap.mock.callCount(), nativeClient ? 1 : 0);
    const keys = generate.mock.calls.filter((call) => call.arguments[0].name === 'ML-KEM-768');
    assert.equal(keys.length, nativeClient ? 1 : 0);
    if (nativeClient) {
      const { privateKey } = await keys[0].result;
      assert.equal(privateKey.extractable, false);
      assert.equal(decap.mock.calls[0].arguments[1], privateKey);
    }
  });
}

test('failure with a native ML-KEM private key ends the handshake', async (t) => {
  const { initiator, responder } = await dualAcceptPair(NOISE_IKHFS_PSK2_PROTOCOL_NAME);
  await responder.readMessage(await initiator.writeMessage());
  const reply = await responder.writeMessage(EMPTY, PSK);
  const decap = t.mock.method(crypto.subtle, 'decapsulateBits', async () => {
    throw new Error('native failure');
  });
  await assert.rejects(initiator.readMessage(reply), NoiseError);
  await assert.rejects(initiator.readMessage(reply), /already failed/);
  assert.equal(decap.mock.callCount(), 1);
  assert.throws(() => initiator.session, NoiseError);
});

for (const [suite, length] of [
  [NOISE_IK_PROTOCOL_NAME, IK_MESSAGE_1_OVERHEAD],
  [NOISE_IKHFS_PSK2_PROTOCOL_NAME, IKHFS_MESSAGE_1_OVERHEAD],
]) {
  test(`a responder accepting two suites completes ${suite}, chosen by message 1's length`, async () => {
    const { initiator, responder } = await dualAcceptPair(suite);
    const message1 = await initiator.writeMessage();
    assert.equal(message1.length, length);
    assert.equal((await responder.readMessage(message1)).length, 0);
    assert.equal(responder.suite, suite);
    await initiator.readMessage(await responder.writeMessage(EMPTY, pskFor(suite)));
    assert.equal(hex(initiator.session.handshakeHash), hex(responder.session.handshakeHash));
    const wire = initiator.session.send.encryptWithAd(EMPTY, Uint8Array.of(1, 2));
    assert.equal(hex(responder.session.receive.decryptWithAd(EMPTY, wire)), '0102');
  });
}

test('a message 1 of any other length is one terminal failure, refused before any WebCrypto', async () => {
  const { initiator } = await dualAcceptPair(NOISE_IK_PROTOCOL_NAME);
  const valid = await initiator.writeMessage();
  for (const length of [0, 32, IK_MESSAGE_1_OVERHEAD - 1, IK_MESSAGE_1_OVERHEAD + 1, IKHFS_MESSAGE_1_OVERHEAD - 1, IKHFS_MESSAGE_1_OVERHEAD + 1]) {
    let calls = 0;
    const subtle = new Proxy(globalThis.crypto.subtle, {
      get: (target, key) =>
        typeof target[key] === 'function' ? (...args) => (calls++, target[key](...args)) : target[key],
    });
    const responder = await createNoiseResponder({
      prologue: Uint8Array.of(7, 7),
      staticKeyPair: keys.respStatic,
      suites: CONNECTION_SUITES,
      crypto: { subtle, getRandomValues: (array) => globalThis.crypto.getRandomValues(array) },
    });
    const message = new Uint8Array(length);
    message.set(valid.subarray(0, length));
    await assert.rejects(responder.readMessage(message), NoiseError, `length ${length}`);
    assert.equal(calls, 0, `length ${length} reached WebCrypto`);
    await assert.rejects(responder.readMessage(valid), NoiseError, `length ${length}, then the real one`);
  }
});

test('a Relay cannot move a message 1 into another suite', async () => {
  // The suite is the transcript's first input, so a message cut or padded to
  // the other suite's length is read in that suite and fails its first tag.
  const hybrid = await (await dualAcceptPair(NOISE_IKHFS_PSK2_PROTOCOL_NAME)).initiator.writeMessage();
  const truncated = (await dualAcceptPair(NOISE_IKHFS_PSK2_PROTOCOL_NAME)).responder;
  await assert.rejects(truncated.readMessage(hybrid.subarray(0, IK_MESSAGE_1_OVERHEAD)), NoiseError);
  assert.equal(truncated.isComplete, false);

  const classical = await (await dualAcceptPair(NOISE_IK_PROTOCOL_NAME)).initiator.writeMessage();
  const padded = new Uint8Array(IKHFS_MESSAGE_1_OVERHEAD);
  padded.set(classical);
  const lengthened = (await dualAcceptPair(NOISE_IK_PROTOCOL_NAME)).responder;
  await assert.rejects(lengthened.readMessage(padded), NoiseError);
  assert.equal(lengthened.isComplete, false);

  // The hybrid suite without a PSK has the PSK suite's length, and the
  // connection responder reads it in the PSK suite.
  const unkeyed = await (await dualAcceptPair(NOISE_IKHFS_PROTOCOL_NAME, [NOISE_IKHFS_PROTOCOL_NAME])).initiator.writeMessage();
  assert.equal(unkeyed.length, IKHFS_MESSAGE_1_OVERHEAD);
  const connection = (await dualAcceptPair(NOISE_IK_PROTOCOL_NAME)).responder;
  await assert.rejects(connection.readMessage(unkeyed), NoiseError);
  assert.equal(connection.isComplete, false);
});

test('a responder accepts only suites of distinct message 1 lengths, and at least one', async () => {
  for (const suites of [[], [NOISE_IKHFS_PROTOCOL_NAME, NOISE_IKHFS_PSK2_PROTOCOL_NAME], ['Noise_XX_25519_ChaChaPoly_SHA256']]) {
    await assert.rejects(
      createNoiseResponder({ prologue: EMPTY, staticKeyPair: keys.respStatic, suites }),
      NoiseError,
      String(suites),
    );
  }
});

test('the pre-shared key is given exactly in the pre-shared-key suite, on both roles', async () => {
  const initiator = (suite, psk) =>
    createNoiseInitiator({ prologue: EMPTY, staticKeyPair: keys.initStatic, remoteStaticPublicKey: keys.respStatic.publicKey, suite, psk });
  await assert.rejects(initiator(NOISE_IKHFS_PSK2_PROTOCOL_NAME, undefined), NoiseError);
  await assert.rejects(initiator(NOISE_IKHFS_PROTOCOL_NAME, PSK), NoiseError);
  for (const [suite, psk] of [[NOISE_IKHFS_PSK2_PROTOCOL_NAME, undefined], [NOISE_IK_PROTOCOL_NAME, PSK]]) {
    const pair = await dualAcceptPair(suite);
    await pair.responder.readMessage(await pair.initiator.writeMessage());
    await assert.rejects(pair.responder.writeMessage(EMPTY, psk), NoiseError, suite);
    assert.equal(pair.responder.isComplete, false);
  }
});

test('a session whose two sides hold different secrets fails, whichever side holds the wrong one', async () => {
  // Both static private keys are right: only the PSK differs. The initiator
  // reads message 2's payload tag under its own key, so it never completes,
  // and the responder never gets a transport message to authenticate.
  const other = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(3), 'HKDF', false, ['deriveBits']);
  for (const [initiatorPsk, responderPsk] of [[other, PSK], [PSK, other]]) {
    const initiator = await createNoiseInitiator({
      prologue: EMPTY,
      staticKeyPair: keys.initStatic,
      remoteStaticPublicKey: keys.respStatic.publicKey,
      suite: NOISE_IKHFS_PSK2_PROTOCOL_NAME,
      psk: initiatorPsk,
    });
    const responder = await createNoiseResponder({ prologue: EMPTY, staticKeyPair: keys.respStatic, suites: CONNECTION_SUITES });
    await responder.readMessage(await initiator.writeMessage());
    const message2 = await responder.writeMessage(EMPTY, responderPsk);
    await assert.rejects(initiator.readMessage(message2), NoiseError);
    assert.equal(initiator.isComplete, false);
  }
});

test("WebCrypto HKDF of a nonextractable key is Noise's MixKeyAndHash", async () => {
  // HKDF(ck, psk, 3) by Noise's section 4.3, on OpenSSL's HMAC.
  const hmac = (key, ...parts) => createHmac('sha256', key).update(Buffer.concat(parts)).digest();
  const ck = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  const psk = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  const temp = hmac(ck, psk);
  const out1 = hmac(temp, Buffer.of(1));
  const out2 = hmac(temp, out1, Buffer.of(2));
  const out3 = hmac(temp, out2, Buffer.of(3));
  const key = await crypto.subtle.importKey('raw', psk, 'HKDF', false, ['deriveBits']);
  assert.equal(key.extractable, false);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: ck, info: EMPTY }, key, 768);
  assert.equal(hex(new Uint8Array(bits)), hex(Buffer.concat([out1, out2, out3])));
});

for (const cacophony of [CACOPHONY_IK, CACOPHONY_IKPSK2]) {
  test(`the reference meets Cacophony's published ${cacophony.protocol_name} vector`, () => {
    const initiator = vectorInitiator(cacophony);
    assert.equal(hex(initiator.message1), cacophony.messages[0].ciphertext);
    const responder = vectorResponder(cacophony, { message1: initiator.message1 });
    assert.equal(hex(responder.payload1), cacophony.messages[0].payload);
    assert.equal(hex(responder.message2), cacophony.messages[1].ciphertext);
    const read = initiator.readMessage2(responder.message2);
    assert.equal(hex(read.payload), cacophony.messages[1].payload);
    assert.equal(hex(read.handshakeHash), cacophony.handshake_hash);
    assert.equal(hex(responder.handshakeHash), cacophony.handshake_hash);
    assertTransport(cacophony, read.keys);
  });
}

for (const vector of [VECTOR, PSK_VECTOR]) {
  test(`the reference writes the pinned ${vector.protocol_name} message 1 and reads its message 2`, () => {
    const initiator = vectorInitiator(vector);
    assert.equal(hex(initiator.message1), vector.messages[0].ciphertext);
    const read = initiator.readMessage2(unhex(vector.messages[1].ciphertext));
    assert.equal(hex(read.payload), vector.messages[1].payload);
    assert.equal(hex(read.handshakeHash), vector.handshake_hash);
    assertTransport(vector, read.keys);
  });

  test(`this module and the reference complete ${vector.protocol_name} with each other, in both roles`, async () => {
    const initiator = await newInitiator({}, vector);
    const referenceSide = vectorResponder(vector, {
      message1: Buffer.from(await initiator.writeMessage(unhex(vector.messages[0].payload))),
    });
    assert.equal(hex(referenceSide.payload1), vector.messages[0].payload);
    assert.equal(hex(await initiator.readMessage(referenceSide.message2)), vector.messages[1].payload);
    assert.equal(hex(initiator.session.handshakeHash), hex(referenceSide.handshakeHash));

    const responder = await newResponder({}, vector);
    const referenceInit = vectorInitiator(vector);
    assert.equal(hex(await responder.readMessage(referenceInit.message1)), vector.messages[0].payload);
    const read = referenceInit.readMessage2(
      Buffer.from(await responder.writeMessage(unhex(vector.messages[1].payload), await pskOf(vector, 'resp'))),
    );
    assert.equal(hex(responder.session.handshakeHash), hex(read.handshakeHash));
  });
}

// Cacophony's published IK vector checks the IK path directly; the hybrid
// suites have only their regression pins, which the reference checks above.
for (const vector of [CACOPHONY_IK, VECTOR, PSK_VECTOR]) {
  test(`both handshake messages match the ${vector.protocol_name} vector byte for byte`, async () => {
    const initiator = await newInitiator({}, vector);
    const responder = await newResponder({}, vector);

    const message1 = await initiator.writeMessage(unhex(vector.messages[0].payload));
    assert.equal(hex(message1), vector.messages[0].ciphertext);

    const read1 = await responder.readMessage(unhex(vector.messages[0].ciphertext));
    assert.equal(hex(read1), vector.messages[0].payload);
    // IK authenticates the initiator's static key inside message 1.
    assert.equal(hex(responder.remoteStaticPublicKey), hex(keys.initStatic.publicKey));

    const message2 = await responder.writeMessage(unhex(vector.messages[1].payload), await pskOf(vector, 'resp'));
    assert.equal(hex(message2), vector.messages[1].ciphertext);

    const read2 = await initiator.readMessage(unhex(vector.messages[1].ciphertext));
    assert.equal(hex(read2), vector.messages[1].payload);

    assert.equal(hex(initiator.session.handshakeHash), vector.handshake_hash);
    assert.equal(hex(responder.session.handshakeHash), vector.handshake_hash);
    assert.ok(initiator.isComplete && responder.isComplete);
  });

  test(`every ${vector.protocol_name} transport message matches in both directions`, async () => {
    const { initiator, responder } = await completeHandshake({}, {}, vector);
    for (let i = 2; i < vector.messages.length; i++) {
      const fromInitiator = i % 2 === 0;
      const sender = fromInitiator ? initiator.session.send : responder.session.send;
      const receiver = fromInitiator ? responder.session.receive : initiator.session.receive;
      const { payload, ciphertext } = vector.messages[i];

      assert.equal(hex(sender.encryptWithAd(EMPTY, unhex(payload))), ciphertext, `message ${i}`);
      assert.equal(hex(receiver.decryptWithAd(EMPTY, unhex(ciphertext))), payload, `message ${i}`);
    }
    const sent = BigInt((vector.messages.length - 2) / 2);
    assert.equal(initiator.session.send.nonce, sent);
    assert.equal(responder.session.send.nonce, sent);
  });
}

test('the KEM secret reaches the transport keys, not just the transcript', async () => {
  // Same statics, same X25519 ephemerals, same `e1`; only the responder's
  // encapsulation randomness differs. The ciphertext is hashed either way, so
  // the handshake hash would differ even if the secret were never mixed; the
  // transport keys come from the chaining key alone, so only `MixKey` of the
  // KEM secret can move them.
  const pinned = await completeHandshake();
  const other = await completeHandshake({}, {
    ephemerals: { keyPair: keys.respEphemeral, kemSeed: new Uint8Array(32).fill(0x5a) },
  });
  assert.notEqual(hex(other.initiator.session.handshakeHash), VECTOR.handshake_hash);
  assert.equal(hex(other.initiator.session.handshakeHash), hex(other.responder.session.handshakeHash));
  const plaintext = unhex(VECTOR.messages[2].payload);
  assert.notEqual(
    hex(other.initiator.session.send.encryptWithAd(EMPTY, plaintext)),
    hex(pinned.initiator.session.send.encryptWithAd(EMPTY, plaintext)),
  );
  assert.notEqual(
    hex(other.responder.session.send.encryptWithAd(EMPTY, plaintext)),
    hex(pinned.responder.session.send.encryptWithAd(EMPTY, plaintext)),
  );
});

test('an encapsulation key that fails the FIPS 203 check is one terminal handshake failure', async () => {
  // Sealed correctly, so it reaches the KEM; ACVP's own out-of-range key.
  const bad = ACVP.encapsulationKeyCheck.find((t) => !t.testPassed);
  const { message1 } = vectorInitiator(VECTOR, { encapsulationKey: unhex(bad.ek), payload: EMPTY });
  const responder = await newResponder();
  await responder.readMessage(message1);
  await assert.rejects(responder.writeMessage(EMPTY), NoiseError);
  assert.equal(responder.isComplete, false);
});

test('a ciphertext that does not decapsulate to the sent secret is one terminal handshake failure', async () => {
  // Implicit rejection hands the initiator a secret nobody else holds, so the
  // failure surfaces at the payload tag and is the same failure as any other.
  const initiator = await newInitiator();
  const { message2 } = vectorResponder(VECTOR, {
    message1: Buffer.from(await initiator.writeMessage(EMPTY)),
    payload: EMPTY,
    ciphertext: new Uint8Array(1088).fill(7),
  });
  await assert.rejects(initiator.readMessage(message2), NoiseError);
  assert.equal(initiator.isComplete, false);
});

test('the vector responder static really is the initiator remote static', async () => {
  // Guards the import path itself: a wrong PKCS#8 wrapping would silently
  // produce a different keypair and every later assertion would be circular.
  assert.equal(hex(keys.respStatic.publicKey), VECTOR.init_remote_static);
});

test('RFC 7748 section 6.1 X25519', async () => {
  const alice = await importScalar('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
  const bob = await importScalar('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
  assert.equal(hex(alice.publicKey), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  assert.equal(hex(bob.publicKey), 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f');

  const shared = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';
  for (const [self, peer] of [
    [alice, bob],
    [bob, alice],
  ]) {
    const peerKey = await crypto.subtle.importKey('raw', peer.publicKey, { name: 'X25519' }, true, []);
    const bits = await crypto.subtle.deriveBits(
      { name: 'X25519', public: peerKey },
      self.privateKey,
      256,
    );
    assert.equal(hex(new Uint8Array(bits)), shared);
  }
});

test('RFC 8439 section 2.8.2 ChaCha20-Poly1305 through the bundled binding', () => {
  const key = unhex('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f');
  const nonce = unhex('070000004041424344454647');
  const aad = unhex('50515253c0c1c2c3c4c5c6c7');
  const plaintext = unhex(
    '4c616469657320616e642047656e746c656d656e206f662074686520636c6173' +
      '73206f66202739393a204966204920636f756c64206f6666657220796f75206f' +
      '6e6c79206f6e652074697020666f7220746865206675747572652c2073756e73' +
      '637265656e20776f756c642062652069742e',
  );
  const expected =
    'd31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d6' +
    '3dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b36' +
    '92ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc' +
    '3ff4def08e4b7a9de576d26586cec64b6116' +
    '1ae10b594f09e26a7e902ecbd0600691';

  assert.equal(hex(chacha20poly1305(key, nonce, aad).encrypt(plaintext)), expected);
  assert.equal(hex(chacha20poly1305(key, nonce, aad).decrypt(unhex(expected))), hex(plaintext));
});

test('the nonce is four zero bytes then the counter little-endian', () => {
  assert.equal(hex(noiseNonceBytes(0n)), '000000000000000000000000');
  assert.equal(hex(noiseNonceBytes(1n)), '000000000100000000000000');
  assert.equal(hex(noiseNonceBytes(0x0102030405060708n)), '000000000807060504030201');
});

test('counter exhaustion is a hard error at the reserved 2^64-1', () => {
  // Pinned on the nonce function, not a `NoiseCipherState`: reaching 2^64-2
  // through a cipher would need a nonce-setting hook, and ephemeral injection
  // is the only hook this module has.
  assert.equal(hex(noiseNonceBytes(2n ** 64n - 2n)), '00000000feffffffffffffff');
  assert.throws(() => noiseNonceBytes(2n ** 64n - 1n), NoiseError);
  assert.throws(() => noiseNonceBytes(2n ** 64n), NoiseError);
  assert.throws(() => noiseNonceBytes(-1n), NoiseError);
});

test('a failed transport decrypt does not advance the counter', async () => {
  const { initiator, responder } = await completeHandshake();
  const first = initiator.session.send.encryptWithAd(EMPTY, unhex(VECTOR.messages[2].payload));
  const second = initiator.session.send.encryptWithAd(EMPTY, unhex(VECTOR.messages[4].payload));

  const receive = responder.session.receive;
  const forged = Uint8Array.from(first);
  forged[forged.length - 1] ^= 0x01;
  assert.throws(() => receive.decryptWithAd(EMPTY, forged), NoiseError);
  assert.equal(receive.nonce, 0n);

  // The real sender is not locked out by the injected frame.
  assert.equal(hex(receive.decryptWithAd(EMPTY, first)), VECTOR.messages[2].payload);
  assert.equal(hex(receive.decryptWithAd(EMPTY, second)), VECTOR.messages[4].payload);
  assert.equal(receive.nonce, 2n);
});

test('a transport message replayed at the wrong counter is rejected', async () => {
  const { initiator, responder } = await completeHandshake();
  const first = initiator.session.send.encryptWithAd(EMPTY, unhex(VECTOR.messages[2].payload));
  assert.equal(hex(responder.session.receive.decryptWithAd(EMPTY, first)), VECTOR.messages[2].payload);
  assert.throws(() => responder.session.receive.decryptWithAd(EMPTY, first), NoiseError);
});

test('mutating any byte of handshake message 1 is rejected', async () => {
  const valid = unhex(VECTOR.messages[0].ciphertext);
  for (let i = 0; i < valid.length; i++) {
    const mutated = Uint8Array.from(valid);
    mutated[i] ^= 0x01;
    const responder = await newResponder();
    await assert.rejects(responder.readMessage(mutated), NoiseError, `byte ${i}`);
  }
});

test('mutating any byte of handshake message 2 is rejected', async () => {
  const valid = unhex(VECTOR.messages[1].ciphertext);
  for (let i = 0; i < valid.length; i++) {
    const mutated = Uint8Array.from(valid);
    mutated[i] ^= 0x01;
    const initiator = await newInitiator();
    await initiator.writeMessage(unhex(VECTOR.messages[0].payload));
    await assert.rejects(initiator.readMessage(mutated), NoiseError, `byte ${i}`);
  }
});

test('a mismatched prologue fails the handshake', async () => {
  const initiator = await newInitiator();
  const responder = await newResponder({ prologue: unhex(`${VECTOR.resp_prologue}00`) });
  const message1 = await initiator.writeMessage(EMPTY);
  await assert.rejects(responder.readMessage(message1), NoiseError);
});

test('an initiator pointed at the wrong static key fails the handshake', async () => {
  // IK's whole point: the initiator commits to `rs` before speaking, so a
  // substituted Burrow static never decrypts.
  const wrong = await generateNoiseKeyPair();
  const initiator = await newInitiator({ remoteStaticPublicKey: wrong.publicKey });
  const responder = await newResponder();
  await assert.rejects(responder.readMessage(await initiator.writeMessage(EMPTY)), NoiseError);
});

test('an all-zero remote static is one terminal handshake failure', async () => {
  const initiator = await newInitiator({ remoteStaticPublicKey: new Uint8Array(32) });
  await assert.rejects(initiator.writeMessage(EMPTY), NoiseError);
  await assert.rejects(initiator.writeMessage(EMPTY), NoiseError);
  assert.equal(initiator.isComplete, false);
  assert.throws(() => initiator.session, NoiseError);
});

test('an agreement that answers all zeros is refused, on a runtime that does not throw for it', async () => {
  // Node throws inside deriveBits for a low-order point, so the module's own
  // all-zero check runs only where a runtime answers zeros instead.
  const zeros = {
    subtle: {
      importKey: async () => ({ type: 'public', extractable: false, algorithm: {}, usages: [] }),
      deriveBits: async () => new ArrayBuffer(32),
    },
  };
  await assert.rejects(x25519Agree(zeros, keys.initStatic.privateKey, new Uint8Array(32).fill(1)), NoiseError);
});

test('a handshake that failed refuses even the message that would have been right', async () => {
  // Terminal, not retryable: a later step must not resume on half-mixed state.
  // The first failure here (too short) mixes nothing, so only the latch
  // refuses the valid message after it.
  const message1 = await (await newInitiator()).writeMessage(EMPTY);
  const responder = await newResponder();
  await assert.rejects(responder.readMessage(message1.subarray(0, 8)), NoiseError);
  await assert.rejects(responder.readMessage(message1), NoiseError);
});

test('a remote static of the wrong length is rejected before any crypto', async () => {
  // Both directions: an over-long key must not be accepted as its first 32
  // bytes, which is what validating the truncating copy would do.
  for (const length of [31, 33]) {
    await assert.rejects(
      createNoiseInitiator({
        prologue: EMPTY,
        staticKeyPair: keys.initStatic,
        remoteStaticPublicKey: new Uint8Array(length),
      }),
      NoiseError,
      `length ${length}`,
    );
  }
});

test('handshake messages are capped at 65,535 bytes on write and read', async () => {
  const maxPayload = NOISE_MAX_MESSAGE_LENGTH - IKHFS_MESSAGE_1_OVERHEAD;
  const initiator = await newInitiator();
  const responder = await newResponder();
  const message1 = await initiator.writeMessage(new Uint8Array(maxPayload));
  assert.equal(message1.length, NOISE_MAX_MESSAGE_LENGTH);
  assert.equal((await responder.readMessage(message1)).length, maxPayload);

  const tooBig = await newInitiator();
  await assert.rejects(tooBig.writeMessage(new Uint8Array(maxPayload + 1)), NoiseError);

  const reader = await newResponder();
  await assert.rejects(
    reader.readMessage(new Uint8Array(NOISE_MAX_MESSAGE_LENGTH + 1)),
    NoiseError,
  );
});

test('handshake steps only run in their pattern order', async () => {
  const initiator = await newInitiator();
  await assert.rejects(initiator.readMessage(new Uint8Array(IKHFS_MESSAGE_2_OVERHEAD)), NoiseError);

  const responder = await newResponder();
  await assert.rejects(responder.writeMessage(EMPTY), NoiseError);

  const { initiator: done } = await completeHandshake();
  await assert.rejects(done.writeMessage(EMPTY), NoiseError);
});

test('a second step while one is in flight fails the handshake', async () => {
  // A step is a dozen awaited WebCrypto calls mutating the symmetric state in
  // order; two interleaved would mix the same key twice or read `h` between two
  // of its writes. The pattern-order guards above cannot catch it — they read a
  // flag the step sets at its end — so the guard is its own, and terminal.
  const initiator = await newInitiator();
  const first = initiator.writeMessage(EMPTY);
  await assert.rejects(initiator.writeMessage(EMPTY), NoiseError);
  await first;
  // Terminal: the handshake is poisoned for the legitimate next step too.
  await assert.rejects(initiator.readMessage(new Uint8Array(IKHFS_MESSAGE_2_OVERHEAD)), NoiseError);
});

test('a keyless CipherState is a passthrough, and a keyed one needs 32 bytes', () => {
  const empty = new NoiseCipherState();
  assert.equal(empty.hasKey, false);
  const data = Uint8Array.of(1, 2, 3);
  assert.equal(hex(empty.encryptWithAd(EMPTY, data)), '010203');
  assert.equal(hex(empty.decryptWithAd(EMPTY, data)), '010203');
  assert.equal(empty.nonce, 0n);
  assert.throws(() => new NoiseCipherState(new Uint8Array(31)), NoiseError);
});

test('a generated keypair round-trips through a real handshake', async () => {
  const burrow = await generateNoiseKeyPair();
  const client = await generateNoiseKeyPair();
  assert.equal(burrow.publicKey.length, 32);
  assert.equal(burrow.privateKey.extractable, false);

  const prologue = Uint8Array.of(0xde, 0xad, 0xbe, 0xef);
  const initiator = await createNoiseInitiator({
    prologue,
    staticKeyPair: client,
    remoteStaticPublicKey: burrow.publicKey,
  });
  const responder = await createNoiseResponder({ prologue, staticKeyPair: burrow, suites: [NOISE_IK_PROTOCOL_NAME] });

  const hello = Uint8Array.of(0x01, 0x02);
  assert.equal(hex(await responder.readMessage(await initiator.writeMessage())), '');
  assert.equal(hex(responder.remoteStaticPublicKey), hex(client.publicKey));
  assert.equal(hex(await initiator.readMessage(await responder.writeMessage(EMPTY))), '');

  assert.equal(
    hex(initiator.session.handshakeHash),
    hex(responder.session.handshakeHash),
  );
  const wire = initiator.session.send.encryptWithAd(EMPTY, hello);
  assert.equal(hex(responder.session.receive.decryptWithAd(EMPTY, wire)), '0102');
});

// --- Regressions pinned by the stage-1 code review ---

test('a Buffer message is copied, not aliased, before the handshake needs it again', async () => {
  // Node aliases `Buffer.prototype.slice` to `subarray`, so a burrow reading a
  // WebSocket frame into a reused buffer would otherwise have its `re` change
  // underneath the `ee` DH and the encapsulation that message 2 still owes.
  const initiator = await newInitiator();
  const responder = await newResponder();
  const wire = Buffer.from(await initiator.writeMessage(unhex(VECTOR.messages[0].payload)));
  await responder.readMessage(wire);

  const remoteStatic = responder.remoteStaticPublicKey;
  wire.fill(0); // the burrow recycles its read buffer
  assert.equal(hex(remoteStatic), hex(keys.initStatic.publicKey));

  // Message 2 still matches the vector: `re` was copied out of the recycled buffer.
  const message2 = await responder.writeMessage(unhex(VECTOR.messages[1].payload));
  assert.equal(hex(message2), VECTOR.messages[1].ciphertext);
});

test('a Buffer remote static is copied when the initiator is created', async () => {
  const rs = Buffer.from(unhex(VECTOR.init_remote_static));
  const initiator = await newInitiator({ remoteStaticPublicKey: rs });
  rs.fill(0);
  assert.equal(hex(await initiator.writeMessage(unhex(VECTOR.messages[0].payload))),
    VECTOR.messages[0].ciphertext);
});

test('mutating the returned remote static does not change the handshake', async () => {
  const initiator = await newInitiator();
  const responder = await newResponder();
  await responder.readMessage(await initiator.writeMessage(unhex(VECTOR.messages[0].payload)));

  responder.remoteStaticPublicKey.fill(0);
  assert.equal(hex(responder.remoteStaticPublicKey), hex(keys.initStatic.publicKey));
  assert.equal(
    hex(await responder.writeMessage(unhex(VECTOR.messages[1].payload))),
    VECTOR.messages[1].ciphertext,
  );
});

test('transport messages are capped at 65,535 bytes on write and read', async () => {
  // Noise's cap is on every message, not just the handshake, and the tag counts.
  const { initiator, responder } = await completeHandshake();
  const send = initiator.session.send;

  const biggest = send.encryptWithAd(EMPTY, new Uint8Array(NOISE_MAX_MESSAGE_LENGTH - TAG_LENGTH));
  assert.equal(biggest.length, NOISE_MAX_MESSAGE_LENGTH);
  assert.equal(responder.session.receive.decryptWithAd(EMPTY, biggest).length,
    NOISE_MAX_MESSAGE_LENGTH - TAG_LENGTH);

  assert.throws(
    () => send.encryptWithAd(EMPTY, new Uint8Array(NOISE_MAX_MESSAGE_LENGTH - TAG_LENGTH + 1)),
    NoiseError,
  );
  assert.throws(
    () => responder.session.receive.decryptWithAd(EMPTY, new Uint8Array(NOISE_MAX_MESSAGE_LENGTH + 1)),
    NoiseError,
  );
  // The rejected write did not burn a counter value.
  assert.equal(send.nonce, 1n);
});

test('an over-length write through a keyless CipherState is rejected too', () => {
  const empty = new NoiseCipherState();
  assert.equal(hex(empty.encryptWithAd(EMPTY, Uint8Array.of(7))), '07');
  assert.throws(
    () => empty.encryptWithAd(EMPTY, new Uint8Array(NOISE_MAX_MESSAGE_LENGTH + 1)),
    NoiseError,
  );
});

test('a runtime without X25519 fails as a NoiseError, not a DOMException', async () => {
  const broken = {
    subtle: {
      generateKey: async () => {
        throw new DOMException('X25519 unsupported', 'NotSupportedError');
      },
    },
  };
  await assert.rejects(generateNoiseKeyPair(broken), NoiseError);
});

test('the role follows the remote static, so it can never be mismatched', async () => {
  // `NoiseHandshake.start` is reachable from the barrel; passing `rs` must
  // yield an initiator and omitting it a responder, so no caller can build an
  // initiator with no `rs` for `#writeMessage1` to dereference.
  const { NoiseHandshake } = await import('../dist/index.js');
  const asResponder = await NoiseHandshake.start(
    { prologue: EMPTY, staticKeyPair: keys.respStatic },
    undefined,
    [NOISE_IK_PROTOCOL_NAME],
  );
  await assert.rejects(asResponder.writeMessage(EMPTY), NoiseError);

  const asInitiator = await NoiseHandshake.start(
    { prologue: EMPTY, staticKeyPair: keys.initStatic },
    keys.respStatic.publicKey,
    [NOISE_IK_PROTOCOL_NAME],
  );
  assert.ok((await asInitiator.writeMessage(EMPTY)).length > 0);
});

test('a static’s public half derives from its private half, which is never made extractable or exported', async () => {
  const material = await mintNoiseStaticKeyPair();
  const subtle = globalThis.crypto.subtle;
  const guarded = {
    subtle: {
      importKey: (format, data, algorithm, extractable, usages) => {
        assert.equal(format === 'pkcs8' && extractable, false, 'a private half imported extractable');
        return subtle.importKey(format, data, algorithm, extractable, usages);
      },
      deriveBits: (...args) => subtle.deriveBits(...args),
      exportKey: async () => {
        throw new Error('exported');
      },
    },
  };
  assert.equal(await deriveNoiseStaticPublicKey(material.privateKeyPkcs8, guarded), material.publicKey);
  const other = await mintNoiseStaticKeyPair();
  assert.notEqual(await deriveNoiseStaticPublicKey(other.privateKeyPkcs8, guarded), material.publicKey);
});

test('a minted static round-trips through its persisted form', async () => {
  // What the Burrow state file holds: PKCS#8 for the private half, raw for the
  // public one, both base64url.
  const material = await mintNoiseStaticKeyPair();
  assert.match(material.publicKey, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(fromBase64Url(material.publicKey).length, 32);
  // What a persisted-state guard accepts has to accept what the minter emits.
  assert.equal(isNoiseStaticMaterial(material.publicKey, material.privateKeyPkcs8), true);

  // The imported key is the same party: a handshake against the minted
  // public key completes.
  const staticKeyPair = {
    privateKey: await importNoiseStaticPrivateKey(material.privateKeyPkcs8),
    publicKey: fromBase64Url(material.publicKey),
  };
  const initiator = await createNoiseInitiator({
    prologue: EMPTY,
    staticKeyPair: keys.initStatic,
    remoteStaticPublicKey: staticKeyPair.publicKey,
  });
  const responder = await createNoiseResponder({ prologue: EMPTY, staticKeyPair, suites: [NOISE_IK_PROTOCOL_NAME] });
  await responder.readMessage(await initiator.writeMessage(EMPTY));
  await initiator.readMessage(await responder.writeMessage(EMPTY));
  assert.deepEqual(initiator.session.handshakeHash, responder.session.handshakeHash);
});

test('a restored static is nonextractable', async () => {
  // The exported form exists so a restart can recover the identity; once it is
  // a CryptoKey again nothing may export it a second time.
  const material = await mintNoiseStaticKeyPair();
  const key = await importNoiseStaticPrivateKey(material.privateKeyPkcs8);
  assert.equal(key.extractable, false);
  assert.deepEqual([...key.usages], ['deriveBits']);
  await assert.rejects(globalThis.crypto.subtle.exportKey('pkcs8', key));
});

test('a private key that is not one fails as a NoiseError', async () => {
  // The state file is attacker-writable by anything that can write it at all,
  // so a malformed value has to be a typed failure rather than a DOMException
  // escaping the Burrow's start path.
  await assert.rejects(importNoiseStaticPrivateKey('not base64url!'), NoiseError);
  await assert.rejects(importNoiseStaticPrivateKey(''), NoiseError);
  await assert.rejects(importNoiseStaticPrivateKey('AAAA'), NoiseError);
});
