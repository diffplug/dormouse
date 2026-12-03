/**
 * A straight-line `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`, written from
 * the Noise and HFS specs over `node:crypto` — SHA-256, HMAC, X25519 and
 * ChaCha20-Poly1305 are OpenSSL's here, where `src/security/noise.ts` uses
 * WebCrypto and `@noble/ciphers`. ML-KEM is the bundled library, which
 * `test/ml-kem.test.mjs` holds to NIST's vectors.
 *
 * It exists for two things the module under test cannot do for itself: to
 * cross-check the pinned handshake vector on a second primitive stack, and to
 * write a well-encrypted message carrying a KEM value the module would never
 * produce. It is the same author's reading of the specs, not an independent
 * implementation of this suite.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
} from 'node:crypto';
import { createMlKem768 } from 'mlkem';

const PROTOCOL_NAME = 'Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256';
/** The fixed PKCS#8 DER prefix of an `id-X25519` private key, before the raw scalar. */
export const PKCS8_X25519_HEADER = Buffer.from('302e020100300506032b656e04220420', 'hex');
const kem = await createMlKem768();

const sha256 = (...parts) => createHash('sha256').update(Buffer.concat(parts)).digest();
const hmac = (key, ...parts) => createHmac('sha256', key).update(Buffer.concat(parts)).digest();

/** An X25519 keypair from a raw 32-byte scalar. */
export function referenceKeyPair(scalar) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_X25519_HEADER, scalar]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicKey = Buffer.from(createPublicKey(privateKey).export({ format: 'jwk' }).x, 'base64url');
  return { privateKey, publicKey };
}

function dh(keyPair, publicKey) {
  return diffieHellman({
    privateKey: keyPair.privateKey,
    publicKey: createPublicKey({
      key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(publicKey).toString('base64url') },
      format: 'jwk',
    }),
  });
}

/** Noise's `SymmetricState` and its one `CipherState`. */
class Symmetric {
  constructor(prologue, responderStatic) {
    // The name is longer than HASHLEN, so it is hashed rather than padded.
    this.h = sha256(Buffer.from(PROTOCOL_NAME));
    this.ck = this.h;
    this.k = null;
    this.n = 0n;
    this.mixHash(prologue);
    this.mixHash(responderStatic);
  }

  mixHash(data) {
    this.h = sha256(this.h, data);
  }

  mixKey(inputKeyMaterial) {
    const temp = hmac(this.ck, inputKeyMaterial);
    this.ck = hmac(temp, Buffer.of(1));
    this.k = hmac(temp, this.ck, Buffer.of(2));
    this.n = 0n;
  }

  encryptAndHash(plaintext) {
    const cipher = createCipheriv('chacha20-poly1305', this.k, nonce(this.n++), { authTagLength: 16 });
    cipher.setAAD(this.h);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    this.mixHash(ciphertext);
    return ciphertext;
  }

  decryptAndHash(ciphertext) {
    const decipher = createDecipheriv('chacha20-poly1305', this.k, nonce(this.n++), { authTagLength: 16 });
    decipher.setAAD(this.h);
    decipher.setAuthTag(ciphertext.subarray(-16));
    const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
    this.mixHash(ciphertext);
    return plaintext;
  }

  /** `Split`: the initiator's sending key first. */
  split() {
    const temp = hmac(this.ck, Buffer.alloc(0));
    const k1 = hmac(temp, Buffer.of(1));
    return { initiatorToResponder: k1, responderToInitiator: hmac(temp, k1, Buffer.of(2)) };
  }
}

function nonce(n) {
  const bytes = Buffer.alloc(12);
  bytes.writeBigUInt64LE(n, 4);
  return bytes;
}

/**
 * `-> e, es, e1, s, ss` with the encapsulation key given outright, so a test
 * can send one that fails FIPS 203's input check. `s` and `e` are raw scalars.
 */
export function referenceMessage1({ prologue, s, e, rs, encapsulationKey, payload }) {
  const state = new Symmetric(prologue, rs);
  const ephemeral = referenceKeyPair(e);
  const local = referenceKeyPair(s);
  state.mixHash(ephemeral.publicKey);
  state.mixKey(dh(ephemeral, rs));
  const sealedKemKey = state.encryptAndHash(encapsulationKey);
  const sealedStatic = state.encryptAndHash(local.publicKey);
  state.mixKey(dh(local, rs));
  return Buffer.concat([ephemeral.publicKey, sealedKemKey, sealedStatic, state.encryptAndHash(payload)]);
}

/**
 * The responder: read message 1, then `<- e, ee, ekem1, se`. `ciphertext`, if
 * given, is sent in place of the real encapsulation while the real secret is
 * mixed, which is what a ciphertext the initiator cannot decapsulate to that
 * secret looks like from its side.
 */
export function referenceResponder({ prologue, s, e, m, message1, payload, ciphertext }) {
  const local = referenceKeyPair(s);
  const ephemeral = referenceKeyPair(e);
  const state = new Symmetric(prologue, local.publicKey);
  const re = message1.subarray(0, 32);
  state.mixHash(re);
  state.mixKey(dh(local, re));
  const encapsulationKey = state.decryptAndHash(message1.subarray(32, 32 + 1184 + 16));
  const rs = state.decryptAndHash(message1.subarray(32 + 1200, 32 + 1200 + 48));
  state.mixKey(dh(local, rs));
  const payload1 = state.decryptAndHash(message1.subarray(32 + 1200 + 48));

  state.mixHash(ephemeral.publicKey);
  state.mixKey(dh(ephemeral, re));
  const [realCiphertext, sharedSecret] = kem.encap(encapsulationKey, m);
  const sealedCiphertext = state.encryptAndHash(ciphertext ?? realCiphertext);
  state.mixKey(sharedSecret);
  state.mixKey(dh(ephemeral, rs));
  const message2 = Buffer.concat([ephemeral.publicKey, sealedCiphertext, state.encryptAndHash(payload)]);
  return { payload1, message2, handshakeHash: state.h, keys: state.split() };
}

/** One transport message under a `Split` key at counter `n`, empty associated data. */
export function referenceTransport(key, n, plaintext) {
  const cipher = createCipheriv('chacha20-poly1305', key, nonce(n), { authTagLength: 16 });
  cipher.setAAD(Buffer.alloc(0));
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

/** The encapsulation key a 64-byte `d || z` generates, through the bundled library. */
export function referenceKemKey(seed) {
  return Buffer.from(kem.deriveKeyPair(seed)[0]);
}
