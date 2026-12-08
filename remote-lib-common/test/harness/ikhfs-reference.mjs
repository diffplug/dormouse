/**
 * A straight-line Noise reference over `node:crypto`, written from Noise
 * revision 34 and "KEM-based Hybrid Forward Secrecy for Noise" revision 1.
 * Every primitive is OpenSSL's — SHA-256, HMAC, X25519, ChaCha20-Poly1305,
 * and ML-KEM-768 — where `src/security/noise.ts` uses WebCrypto,
 * `@noble/ciphers`, and the bundled `mlkem`.
 *
 * It runs four suites, chosen by protocol name:
 *   - `Noise_IK_25519_ChaChaPoly_SHA256` and `Noise_IKpsk2_25519_ChaChaPoly_SHA256`,
 *     so Cacophony's published vectors check the machinery every suite shares
 *     (MixKey, MixHash, the cipher's nonces, Split) and the `psk2` modifier's
 *     (MixKey of each `e`, MixKeyAndHash) through this file. Production has no
 *     IKpsk2, and no IK after the sunset.
 *   - `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256` and
 *     `Noise_IKhfs+psk2_25519+MLKEM768_ChaChaPoly_SHA256`, so the same
 *     machinery, plus `e1` and `ekem1`, checks production's handshakes. Those
 *     two tokens, and `e1` taking no MixKey under a PSK, rest on this
 *     repository's reading of the HFS draft.
 *
 * OpenSSL takes no caller randomness for encapsulation, so this responder's
 * `ekem1` is random: the pinned vector's message 2 is checked by this
 * initiator reading it, never by reproducing it.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  decapsulate,
  diffieHellman,
  encapsulate,
  generateKeyPairSync,
} from 'node:crypto';

export const IK_PROTOCOL_NAME = 'Noise_IK_25519_ChaChaPoly_SHA256';
export const IKHFS_PROTOCOL_NAME = 'Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256';
export const IKPSK2_PROTOCOL_NAME = 'Noise_IKpsk2_25519_ChaChaPoly_SHA256';
export const IKHFS_PSK2_PROTOCOL_NAME = 'Noise_IKhfs+psk2_25519+MLKEM768_ChaChaPoly_SHA256';

/** The fixed PKCS#8 DER prefix of an `id-X25519` private key, before the raw scalar. */
export const PKCS8_X25519_HEADER = Buffer.from('302e020100300506032b656e04220420', 'hex');

/** The PKCS#8 DER prefix of an ML-KEM-768 private key in seed form, before `d || z`. */
const PKCS8_ML_KEM_768_SEED_HEADER = (() => {
  const der = generateKeyPairSync('ml-kem-768').privateKey.export({ format: 'der', type: 'pkcs8' });
  return der.subarray(0, der.length - 64);
})();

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

/** OpenSSL's ML-KEM-768 private key from a 64-byte `d || z`. */
function kemPrivateKey(seed) {
  return createPrivateKey({
    key: Buffer.concat([PKCS8_ML_KEM_768_SEED_HEADER, seed]),
    format: 'der',
    type: 'pkcs8',
  });
}

/** The encapsulation key OpenSSL derives from a 64-byte `d || z`. */
export function referenceKemKey(seed) {
  return Buffer.from(createPublicKey(kemPrivateKey(seed)).export({ format: 'jwk' }).pub, 'base64url');
}

/** Which modifiers a suite carries. */
function modifiersOf(protocolName) {
  const known = [IK_PROTOCOL_NAME, IKHFS_PROTOCOL_NAME, IKPSK2_PROTOCOL_NAME, IKHFS_PSK2_PROTOCOL_NAME];
  if (!known.includes(protocolName)) throw new Error(`the reference runs no ${protocolName}`);
  return { hfs: protocolName.includes('hfs'), psk: protocolName.includes('psk2') };
}

/** Noise's `SymmetricState` and its one `CipherState`. */
class Symmetric {
  constructor(protocolName, prologue, responderStatic) {
    const name = Buffer.from(protocolName);
    this.h = name.length <= 32 ? Buffer.concat([name, Buffer.alloc(32 - name.length)]) : sha256(name);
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

  /** `MixKeyAndHash`: `HKDF(ck, psk, 3)`, the middle output hashed. */
  mixKeyAndHash(psk) {
    const temp = hmac(this.ck, psk);
    this.ck = hmac(temp, Buffer.of(1));
    const tempH = hmac(temp, this.ck, Buffer.of(2));
    this.k = hmac(temp, tempH, Buffer.of(3));
    this.n = 0n;
    this.mixHash(tempH);
  }

  /** `e`: hashed, and under a PSK mixed into the key too (section 9.2). */
  mixEphemeral(publicKey, psk) {
    this.mixHash(publicKey);
    if (psk) this.mixKey(publicKey);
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

/** Cut `message` into fields of the given lengths, the last taking the rest. */
function fields(message, ...lengths) {
  const out = [];
  let offset = 0;
  for (const length of lengths) {
    out.push(message.subarray(offset, offset + length));
    offset += length;
  }
  out.push(message.subarray(offset));
  return out;
}

/**
 * The initiator: writes `-> e, es, [e1,] s, ss` at once, and reads
 * `<- e, ee, [ekem1,] se` through `readMessage2`. `s` and `e` are raw scalars,
 * `kemSeed` the 64-byte `d || z`; `encapsulationKey`, if given, is sent in
 * place of the seed's, so a test can send one that fails FIPS 203's check.
 * `psk` is the 32-byte pre-shared key of a `psk2` suite.
 */
export function referenceInitiator({
  protocolName = IKHFS_PROTOCOL_NAME,
  prologue,
  s,
  e,
  rs,
  kemSeed,
  encapsulationKey,
  psk,
  payload,
}) {
  const { hfs, psk: pskMode } = modifiersOf(protocolName);
  const state = new Symmetric(protocolName, prologue, rs);
  const ephemeral = referenceKeyPair(e);
  const local = referenceKeyPair(s);
  const parts = [ephemeral.publicKey];
  state.mixEphemeral(ephemeral.publicKey, pskMode);
  state.mixKey(dh(ephemeral, rs));
  if (hfs) parts.push(state.encryptAndHash(encapsulationKey ?? referenceKemKey(kemSeed)));
  parts.push(state.encryptAndHash(local.publicKey));
  state.mixKey(dh(local, rs));
  parts.push(state.encryptAndHash(payload));

  return {
    message1: Buffer.concat(parts),
    readMessage2(message2) {
      const [re, ...sealed] = fields(message2, 32, ...(hfs ? [1088 + 16] : []));
      state.mixEphemeral(re, pskMode);
      state.mixKey(dh(ephemeral, re));
      if (hfs) {
        const ciphertext = state.decryptAndHash(sealed.shift());
        state.mixKey(decapsulate(kemPrivateKey(kemSeed), ciphertext));
      }
      state.mixKey(dh(local, re));
      if (pskMode) state.mixKeyAndHash(psk);
      const payload2 = state.decryptAndHash(sealed[0]);
      return { payload: payload2, handshakeHash: state.h, keys: state.split() };
    },
  };
}

/**
 * The responder: reads message 1, then writes `<- e, ee, [ekem1,] se`.
 * `ciphertext`, if given, is sent in place of the real encapsulation while
 * the real secret is mixed, which is what a ciphertext the initiator cannot
 * decapsulate to that secret looks like from its side.
 */
export function referenceResponder({
  protocolName = IKHFS_PROTOCOL_NAME,
  prologue,
  s,
  e,
  message1,
  psk,
  payload,
  ciphertext,
}) {
  const { hfs, psk: pskMode } = modifiersOf(protocolName);
  const local = referenceKeyPair(s);
  const ephemeral = referenceKeyPair(e);
  const state = new Symmetric(protocolName, prologue, local.publicKey);
  const [re, ...sealed] = fields(message1, 32, ...(hfs ? [1184 + 16] : []), 32 + 16);
  state.mixEphemeral(re, pskMode);
  state.mixKey(dh(local, re));
  const encapsulationKey = hfs ? state.decryptAndHash(sealed.shift()) : undefined;
  const rs = state.decryptAndHash(sealed[0]);
  state.mixKey(dh(local, rs));
  const payload1 = state.decryptAndHash(sealed[1]);

  const parts = [ephemeral.publicKey];
  state.mixEphemeral(ephemeral.publicKey, pskMode);
  state.mixKey(dh(ephemeral, re));
  if (hfs) {
    const kem = encapsulate(
      createPublicKey({
        key: { kty: 'AKP', alg: 'ML-KEM-768', pub: encapsulationKey.toString('base64url') },
        format: 'jwk',
      }),
    );
    parts.push(state.encryptAndHash(ciphertext ?? kem.ciphertext));
    state.mixKey(kem.sharedKey);
  }
  state.mixKey(dh(ephemeral, rs));
  if (pskMode) state.mixKeyAndHash(psk);
  parts.push(state.encryptAndHash(payload));
  return { payload1, message2: Buffer.concat(parts), handshakeHash: state.h, keys: state.split() };
}

/** One transport message under a `Split` key at counter `n`, empty associated data. */
export function referenceTransport(key, n, plaintext) {
  const cipher = createCipheriv('chacha20-poly1305', key, nonce(n), { authTagLength: 16 });
  cipher.setAAD(Buffer.alloc(0));
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}
