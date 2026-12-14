/**
 * The bundled ML-KEM-768 (`src/security/ml-kem.ts`), against NIST's ACVP
 * FIPS 203 vectors and against Node's own OpenSSL ML-KEM in both directions.
 * Every expected value comes from outside the bundled library.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  createPrivateKey,
  createPublicKey,
  decapsulate,
  encapsulate,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';

import {
  ML_KEM_768_CIPHERTEXT_LENGTH,
  ML_KEM_768_ENCAPSULATION_KEY_LENGTH,
  createMlKem768Decapsulator,
  expandMlKem768PrivateKey,
  mlKemEncapsulate,
  mlKemKeyPair,
} from '../dist/security/ml-kem.js';

const ACVP = JSON.parse(readFileSync(new URL('./vectors/ml-kem-768-acvp.json', import.meta.url), 'utf8'));

const unhex = (text) => Uint8Array.from(Buffer.from(text, 'hex'));
const hex = (bytes) => Buffer.from(bytes).toString('hex').toUpperCase();
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

test('ACVP keyGen: d || z gives the published ek and dk', async () => {
  for (const { tcId, d, z, ek, dk } of ACVP.keyGen) {
    const seed = unhex(d + z);
    const [publicKey, recipient] = await mlKemKeyPair(seed);
    recipient.destroy();
    assert.equal(hex(publicKey), ek, `tcId ${tcId}`);
    assert.equal(hex(await expandMlKem768PrivateKey(seed)), dk, `tcId ${tcId}`);
  }
});

test('ACVP encapsulation: ek and m give the published c and K', async () => {
  for (const { tcId, ek, m, c, k } of ACVP.encapsulation) {
    const { ciphertext, sharedSecret } = await mlKemEncapsulate(unhex(ek), unhex(m));
    assert.equal(hex(ciphertext), c, `tcId ${tcId}`);
    assert.equal(hex(sharedSecret), k, `tcId ${tcId}`);
  }
});

test('ACVP decapsulation, the implicit-rejection case included', async () => {
  const reasons = ACVP.decapsulation.map((t) => t.reason);
  assert.ok(reasons.includes('modified ciphertext'), 'the subset keeps an implicit-rejection case');
  for (const { tcId, dk, c, k } of ACVP.decapsulation) {
    const recipient = await createMlKem768Decapsulator(unhex(dk));
    try {
      assert.equal(hex(await recipient.decap(unhex(c))), k, `tcId ${tcId}`);
    } finally {
      recipient.destroy();
    }
  }
});

test('ACVP encapsulationKeyCheck: an ek with an out-of-range coefficient is refused', async () => {
  assert.ok(ACVP.encapsulationKeyCheck.some((t) => !t.testPassed));
  for (const { tcId, testPassed, ek } of ACVP.encapsulationKeyCheck) {
    const encapsulated = mlKemEncapsulate(unhex(ek), new Uint8Array(32));
    if (testPassed) await encapsulated;
    else await assert.rejects(encapsulated, `tcId ${tcId}`);
  }
});

test('an ek or ciphertext of the wrong length is refused, not truncated', async (t) => {
  const [encapsulationKey, recipient] = await mlKemKeyPair(new Uint8Array(64));
  t.after(() => recipient.destroy());
  assert.equal(encapsulationKey.length, ML_KEM_768_ENCAPSULATION_KEY_LENGTH);
  for (const length of [ML_KEM_768_ENCAPSULATION_KEY_LENGTH - 1, ML_KEM_768_ENCAPSULATION_KEY_LENGTH + 1]) {
    await assert.rejects(mlKemEncapsulate(new Uint8Array(length), new Uint8Array(32)), `ek ${length}`);
  }
  for (const length of [ML_KEM_768_CIPHERTEXT_LENGTH - 1, ML_KEM_768_CIPHERTEXT_LENGTH + 1]) {
    await assert.rejects(recipient.decap(new Uint8Array(length)), `c ${length}`);
  }
});

test('interop: OpenSSL encapsulates to a bundled key, and the bundled one decapsulates', async (t) => {
  const seed = randomBytes(64);
  const [encapsulationKey, recipient] = await mlKemKeyPair(seed);
  t.after(() => recipient.destroy());
  const publicKey = createPublicKey({
    key: { kty: 'AKP', alg: 'ML-KEM-768', pub: b64url(encapsulationKey) },
    format: 'jwk',
  });
  const { ciphertext, sharedKey } = encapsulate(publicKey);
  assert.equal(hex(await recipient.decap(ciphertext)), hex(sharedKey));

  // The same seed is the same keypair to OpenSSL too.
  const privateKey = createPrivateKey({
    key: { kty: 'AKP', alg: 'ML-KEM-768', pub: b64url(encapsulationKey), priv: b64url(seed) },
    format: 'jwk',
  });
  assert.equal(hex(decapsulate(privateKey, ciphertext)), hex(sharedKey));
});

test('interop: the bundled library encapsulates to an OpenSSL key, and OpenSSL decapsulates', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ml-kem-768');
  const encapsulationKey = Buffer.from(publicKey.export({ format: 'jwk' }).pub, 'base64url');
  const { ciphertext, sharedSecret } = await mlKemEncapsulate(encapsulationKey, randomBytes(32));
  assert.equal(hex(decapsulate(privateKey, ciphertext)), hex(sharedSecret));
});
