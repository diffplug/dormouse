/**
 * The sealed push envelope (docs/specs/remote-security-model.md -> Push
 * sealing).
 *
 * A push is the one message with no live Noise session behind it, so what
 * matters here is that the construction is a *separate* one: a fresh key per
 * message from a random salt, the all-zero nonce spent exactly once under it,
 * and no `CipherState` anywhere near it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createDecipheriv, diffieHellman, generateKeyPairSync, hkdfSync } from 'node:crypto';

import {
  MAX_SEALED_PUSH_LENGTH,
  MAX_SEALED_PUSH_PLAINTEXT_LENGTH,
  PUSH_SEAL_DOMAIN,
  PUSH_SEAL_SALT_LENGTH,
  fromBase64Url,
  generateNoiseKeyPair,
  importPairingSubkey,
  isSealedPushV1,
  lengthPrefixedConcat,
  openPush,
  sealPush,
  toBase64Url,
  utf8Decode,
  utf8Encode,
} from '../dist/index.js';

const PLAINTEXT = utf8Encode(JSON.stringify({ title: 'build finished', body: 'zsh', tag: 'pty-1' }));

/** A Burrow and two Clients, the shape every case below needs. */
async function parties() {
  const burrow = await generateNoiseKeyPair();
  const client = await generateNoiseKeyPair();
  const other = await generateNoiseKeyPair();
  return { burrow, client, other };
}

function seal(burrow, client, plaintext = PLAINTEXT) {
  return sealPush({
    burrowStaticPrivateKey: burrow.privateKey,
    clientStaticPublicKey: client.publicKey,
    plaintext,
  });
}

function open(client, burrow, sealed) {
  return openPush({
    clientStaticPrivateKey: client.privateKey,
    burrowStaticPublicKey: burrow.publicKey,
    sealed,
  });
}

test('a sealed push opens with node:crypto, as the documented construction', async () => {
  // Opened here without this package's opener: a round trip through the code
  // under test stays green when both sides change, and the sealer (a desktop
  // Burrow) and the opener (a Pocket worker a Relay served) ship apart.
  const burrow = generateKeyPairSync('x25519');
  const client = generateKeyPairSync('x25519');
  const burrowStaticPrivateKey = await globalThis.crypto.subtle.importKey(
    'pkcs8',
    burrow.privateKey.export({ format: 'der', type: 'pkcs8' }),
    { name: 'X25519' },
    false,
    ['deriveBits'],
  );
  const clientStaticPublicKey = Buffer.from(client.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const sealed = await sealPush({ burrowStaticPrivateKey, clientStaticPublicKey, plaintext: PLAINTEXT });

  const ss = diffieHellman({ privateKey: client.privateKey, publicKey: burrow.publicKey });
  const key = Buffer.from(hkdfSync('sha256', ss, fromBase64Url(sealed.salt), 'dormouse/push/v1', 32));
  const ct = Buffer.from(fromBase64Url(sealed.ct));
  const decipher = createDecipheriv('chacha20-poly1305', key, Buffer.alloc(12), { authTagLength: 16 });
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const opened = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  assert.deepEqual(new Uint8Array(opened), PLAINTEXT);
});

test('under a push subkey, a sealed push opens with node:crypto as the documented construction', async () => {
  const burrow = generateKeyPairSync('x25519');
  const client = generateKeyPairSync('x25519');
  const burrowStaticPrivateKey = await globalThis.crypto.subtle.importKey(
    'pkcs8',
    burrow.privateKey.export({ format: 'der', type: 'pkcs8' }),
    { name: 'X25519' },
    false,
    ['deriveBits'],
  );
  const clientStaticPublicKey = Buffer.from(client.publicKey.export({ format: 'jwk' }).x, 'base64url');
  const subkey = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const pushKey = await importPairingSubkey(subkey);
  const sealed = await sealPush({ burrowStaticPrivateKey, clientStaticPublicKey, pushKey, plaintext: PLAINTEXT });

  // HKDF of the subkey, the static-static secret as salt, and the domain and
  // envelope salt, length-prefixed, as info.
  const ss = diffieHellman({ privateKey: client.privateKey, publicKey: burrow.publicKey });
  const info = lengthPrefixedConcat([utf8Encode('dormouse/push/v2'), fromBase64Url(sealed.salt)]);
  const key = Buffer.from(hkdfSync('sha256', subkey, ss, info, 32));
  const ct = Buffer.from(fromBase64Url(sealed.ct));
  const decipher = createDecipheriv('chacha20-poly1305', key, Buffer.alloc(12), { authTagLength: 16 });
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const opened = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  assert.deepEqual(new Uint8Array(opened), PLAINTEXT);
});

test('a push sealed under a push subkey needs both it and the Client static to open', async () => {
  const { burrow, client, other } = await parties();
  const pushKey = await importPairingSubkey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const otherKey = await importPairingSubkey(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const sealed = await sealPush({
    burrowStaticPrivateKey: burrow.privateKey,
    clientStaticPublicKey: client.publicKey,
    pushKey,
    plaintext: PLAINTEXT,
  });
  const openWith = (clientKeyPair, key) =>
    openPush({ clientStaticPrivateKey: clientKeyPair.privateKey, burrowStaticPublicKey: burrow.publicKey, pushKey: key, sealed });
  assert.deepEqual(utf8Decode(await openWith(client, pushKey)), utf8Decode(PLAINTEXT));
  // The static alone is today's seal, which this is not.
  assert.equal(await openWith(client, undefined), null);
  // The subkey with any other static.
  assert.equal(await openWith(other, pushKey), null);
  // The static with any other subkey.
  assert.equal(await openWith(client, otherKey), null);
  // And a push sealed without one does not open under one.
  const unkeyed = await seal(burrow, client);
  assert.equal(
    await openPush({ clientStaticPrivateKey: client.privateKey, burrowStaticPublicKey: burrow.publicKey, pushKey, sealed: unkeyed }),
    null,
  );
});

test('a sealed push round-trips between the paired statics', async () => {
  const { burrow, client } = await parties();

  const sealed = await seal(burrow, client);
  assert.equal(sealed.v, 1);
  assert.ok(isSealedPushV1(sealed));
  assert.equal(fromBase64Url(sealed.salt).length, PUSH_SEAL_SALT_LENGTH);

  const opened = await open(client, burrow, sealed);
  assert.deepEqual(utf8Decode(opened), utf8Decode(PLAINTEXT));
});

test('missing WebCrypto returns null so the worker can show a generic notice', async () => {
  const { burrow, client } = await parties();
  const sealed = await seal(burrow, client);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    assert.equal(await open(client, burrow, sealed), null);
  } finally {
    Object.defineProperty(globalThis, 'crypto', descriptor);
  }
});

test('every message gets its own salt, and so its own key and ciphertext', async () => {
  const { burrow, client } = await parties();

  const first = await seal(burrow, client);
  const second = await seal(burrow, client);

  // Same plaintext, same statics: only the salt makes these differ, which is
  // what lets one fixed nonce be safe.
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.ct, second.ct);
  assert.deepEqual(utf8Decode(await open(client, burrow, first)), utf8Decode(PLAINTEXT));
  assert.deepEqual(utf8Decode(await open(client, burrow, second)), utf8Decode(PLAINTEXT));
});

// The all-zero nonce is spent once per key *by construction*: a key exists only
// for the salt it was derived from, and there is no counter to advance. Moving
// a ciphertext under a second salt is the observable form of reusing that
// nonce under a different key, and it must not open.
test('a ciphertext is bound to the salt its key came from', async () => {
  const { burrow, client } = await parties();

  const first = await seal(burrow, client);
  const second = await seal(burrow, client);

  assert.equal(await open(client, burrow, { v: 1, salt: second.salt, ct: first.ct }), null);
  assert.equal(await open(client, burrow, { v: 1, salt: first.salt, ct: second.ct }), null);
});

test('any tampered byte opens as null rather than as plaintext', async () => {
  const { burrow, client } = await parties();
  const sealed = await seal(burrow, client);

  for (const field of ['ct', 'salt']) {
    const bytes = fromBase64Url(sealed[field]);
    for (let i = 0; i < bytes.length; i++) {
      const flipped = Uint8Array.from(bytes);
      flipped[i] ^= 0x01;
      const attempt = { ...sealed, [field]: toBase64Url(flipped) };
      assert.equal(await open(client, burrow, attempt), null, `${field}[${i}]`);
    }
  }
});

test('the wrong Client key opens nothing', async () => {
  const { burrow, client, other } = await parties();
  const sealed = await seal(burrow, client);

  assert.equal(await open(other, burrow, sealed), null);
});

test('the wrong Burrow key opens nothing', async () => {
  const { burrow, client, other } = await parties();
  const sealed = await seal(burrow, client);

  // The pin is what authenticates the sender: a Relay that swapped the Burrow
  // static a phone believes in still cannot produce a readable push.
  assert.equal(await open(client, other, sealed), null);
});

test('an all-zero shared secret is a failure, never a key', async () => {
  const { burrow, client } = await parties();
  // A low-order point: X25519 with it agrees to all zeroes, which every other
  // peer can compute too. Node rejects it outright; either way nothing seals.
  const lowOrder = new Uint8Array(32);

  await assert.rejects(
    () =>
      sealPush({
        burrowStaticPrivateKey: burrow.privateKey,
        clientStaticPublicKey: lowOrder,
        plaintext: PLAINTEXT,
      }),
  );
  assert.equal(
    await openPush({
      clientStaticPrivateKey: client.privateKey,
      burrowStaticPublicKey: lowOrder,
      sealed: await seal(burrow, client),
    }),
    null,
  );
});

test('the guard refuses a malformed or unbounded envelope before any crypto runs', async () => {
  const { burrow, client } = await parties();
  const sealed = await seal(burrow, client);

  for (const bad of [
    null,
    'not an object',
    { ...sealed, v: 2 },
    { ...sealed, salt: sealed.salt.slice(0, -1) },
    { ...sealed, salt: `${sealed.salt}A` },
    { ...sealed, ct: '' },
    { ...sealed, ct: 'A'.repeat(MAX_SEALED_PUSH_LENGTH + 1) },
    { ...sealed, ct: 'A'.repeat(4) },
    { ...sealed, ct: `${sealed.ct}=` },
    { v: 1, salt: sealed.salt },
  ]) {
    assert.equal(isSealedPushV1(bad), false, JSON.stringify(bad));
    assert.equal(await open(client, burrow, bad), null);
  }
});

test('a maximal plaintext seals inside the bound, and one byte more does not', async () => {
  const { burrow, client } = await parties();

  const maximal = await seal(burrow, client, new Uint8Array(MAX_SEALED_PUSH_PLAINTEXT_LENGTH));
  assert.ok(isSealedPushV1(maximal));
  assert.ok(maximal.ct.length <= MAX_SEALED_PUSH_LENGTH);
  // The whole envelope, as the Relay forwards it, stays far inside the ~4 KB
  // every push service allows.
  const wire = JSON.stringify({ burrowId: toBase64Url(new Uint8Array(16)), ...maximal });
  assert.ok(wire.length < 4096, `envelope is ${wire.length} bytes`);

  await assert.rejects(
    () => seal(burrow, client, new Uint8Array(MAX_SEALED_PUSH_PLAINTEXT_LENGTH + 1)),
    /too long/,
  );
});

// The construction is domain-separated and standalone. Importing Noise's
// transport would be the one way to reintroduce a shared `CipherState`, so the
// prohibition is checked against the source rather than trusted to review.
test('the seal shares no state with the Noise transport', async () => {
  const source = await readFile(new URL('../src/security/push-seal.ts', import.meta.url), 'utf8');

  assert.equal(source.includes('noise-transport'), false);
  assert.equal(source.includes('NoiseCipherState'), false);
  assert.equal(PUSH_SEAL_DOMAIN, 'dormouse/push/v1');
});
