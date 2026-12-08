/**
 * The pairing secret's subkeys (docs/specs/remote-security-model.md ->
 * "Pairing secret"), checked against `node:crypto`'s HKDF rather than this
 * package's own, since the Burrow and the phone ship apart.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hkdfSync } from 'node:crypto';

import {
  derivePairingSubkeys,
  fromBase64Url,
  isPairingSecret,
  lengthPrefixedConcat,
  mintPairingSecret,
  pairingSubkeys,
  utf8Encode,
} from '../dist/index.js';

const BURROW = 'burrow-1';
const CLIENT = 'B'.repeat(43);

test('a minted secret is 32 random bytes, base64url', () => {
  const secret = mintPairingSecret();
  assert.ok(isPairingSecret(secret));
  assert.equal(fromBase64Url(secret).length, 32);
  assert.notEqual(mintPairingSecret(), secret);
});

test('each subkey is HKDF-SHA-256 of the secret under its purpose, Burrow, and Client static', async () => {
  const secret = mintPairingSecret();
  const subkeys = await derivePairingSubkeys(secret, BURROW, CLIENT);
  for (const purpose of ['handshake', 'push']) {
    const info = lengthPrefixedConcat(['dormouse/pairing-secret/v1', purpose, BURROW, CLIENT].map(utf8Encode));
    const expected = new Uint8Array(hkdfSync('sha256', fromBase64Url(secret), new Uint8Array(0), info, 32));
    assert.deepEqual(subkeys[purpose], expected, purpose);
  }
  assert.notDeepEqual(subkeys.handshake, subkeys.push);
  // Another Client static under the same secret is another key.
  const other = await derivePairingSubkeys(secret, BURROW, 'C'.repeat(43));
  assert.notDeepEqual(other.handshake, subkeys.handshake);
});

test('the imported subkeys are nonextractable HKDF keys', async () => {
  const keys = await pairingSubkeys(mintPairingSecret(), BURROW, CLIENT);
  for (const key of [keys.handshake, keys.push]) {
    assert.equal(key.extractable, false);
    assert.equal(key.algorithm.name, 'HKDF');
    assert.deepEqual(key.usages, ['deriveBits']);
  }
});

test('a value that is not a pairing secret derives nothing', async () => {
  await assert.rejects(derivePairingSubkeys('A'.repeat(42), BURROW, CLIENT));
});
