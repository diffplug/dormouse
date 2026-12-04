import { derivePairingSubkeys, importPairingSubkey, toBase64Url, type PairingSubkeyPurpose } from 'remote-lib-common';

const encoder = new TextEncoder();

export type PocketKeyStorageMode = 'native' | 'encrypted';
/**
 * Persisted in IndexedDB and read by the worker too: every later build must
 * decode each envelope already stored, so a change to this shape or to the
 * `contextFor` string needs a new `format` tag, never an edit to this one.
 */
interface EncryptedPrivateKey {
  readonly format: 'aes-gcm-x25519-v1' | 'aes-gcm-hkdf-v1';
  readonly wrappingKey: CryptoKey;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly ciphertext: ArrayBuffer;
  readonly context: string;
}
export type StoredPocketPrivateKey = CryptoKey | EncryptedPrivateKey;

/** A pairing secret's two subkeys as Pocket holds them: nonextractable HKDF keys. */
export type PocketPairingKeys = Readonly<Record<PairingSubkeyPurpose, CryptoKey>>;

// Keep the encrypted representation with its runtime key, including after a
// worker read. Authorization-only rewrites must not serialize X25519 again.
const envelopes = new WeakMap<CryptoKey, EncryptedPrivateKey>();
const contextFor = (burrowId: string, publicKeyRaw: string) =>
  JSON.stringify(['dormouse/pocket-private-key/v1', burrowId, publicKeyRaw]);
const pairingContextFor = (burrowId: string, publicKeyRaw: string, purpose: PairingSubkeyPurpose) =>
  JSON.stringify(['dormouse/pocket-pairing-key/v1', burrowId, publicKeyRaw, purpose]);

const newWrappingKey = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

/** Seal `clear` under `wrappingKey`, a fresh nonextractable AES-GCM key, bound to `context`. */
async function seal(
  format: EncryptedPrivateKey['format'], context: string, wrappingKey: CryptoKey, clear: Uint8Array<ArrayBuffer>,
): Promise<EncryptedPrivateKey> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: encoder.encode(context),
  }, wrappingKey, clear);
  return { format, wrappingKey, iv, ciphertext, context };
}

/** Open an envelope, after checking it is `format`'s, bound to `context`, under a nonextractable key. */
async function unseal(stored: EncryptedPrivateKey, format: EncryptedPrivateKey['format'], context: string): Promise<Uint8Array<ArrayBuffer>> {
  if (stored.format !== format ||
    stored.context !== context ||
    stored.wrappingKey?.type !== 'secret' || stored.wrappingKey.extractable !== false ||
    stored.wrappingKey.algorithm.name !== 'AES-GCM' ||
    (stored.wrappingKey.algorithm as AesKeyAlgorithm).length !== 256 ||
    !(stored.iv instanceof Uint8Array) || stored.iv.byteLength !== 12) {
    throw new Error('Invalid encrypted Pocket key');
  }
  return new Uint8Array(await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: stored.iv, additionalData: encoder.encode(stored.context),
  }, stored.wrappingKey, stored.ciphertext));
}

export async function generatePocketKeyPair(mode: PocketKeyStorageMode, burrowId: string): Promise<CryptoKeyPair> {
  const pair = await crypto.subtle.generateKey('X25519', mode === 'encrypted', ['deriveBits']);
  if (mode === 'native') return pair;
  // Finish fallible setup before exporting private bytes. Promise.all rejection
  // must never strand a successful private export outside its cleanup scope.
  const [publicRaw, wrappingKey] = await Promise.all([
    crypto.subtle.exportKey('raw', pair.publicKey),
    newWrappingKey(),
  ]);
  const publicKeyRaw = toBase64Url(new Uint8Array(publicRaw));
  const clear = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  try {
    const envelope = await seal('aes-gcm-x25519-v1', contextFor(burrowId, publicKeyRaw), wrappingKey, clear);
    const privateKey = await crypto.subtle.importKey('pkcs8', clear, 'X25519', false, ['deriveBits']);
    envelopes.set(privateKey, envelope);
    return { privateKey, publicKey: pair.publicKey };
  } finally {
    // Best effort only: JavaScript/WebCrypto may retain internal copies.
    clear.fill(0);
  }
}

export function storePocketPrivateKey(key: CryptoKey): StoredPocketPrivateKey {
  validatePrivateKey(key);
  return envelopes.get(key) ?? key;
}

function validatePrivateKey(key: CryptoKey): void {
  if (key?.type !== 'private' || key.extractable !== false ||
    key.algorithm?.name !== 'X25519' || !key.usages.includes('deriveBits')) {
    throw new Error('Invalid Pocket private key');
  }
}

export async function loadPocketPrivateKey(
  stored: StoredPocketPrivateKey, burrowId: string, publicKeyRaw: string,
): Promise<CryptoKey> {
  if (!stored || !('format' in stored)) {
    validatePrivateKey(stored as CryptoKey);
    return stored as CryptoKey;
  }
  const clear = await unseal(stored, 'aes-gcm-x25519-v1', contextFor(burrowId, publicKeyRaw));
  try {
    const key = await crypto.subtle.importKey('pkcs8', clear, 'X25519', false, ['deriveBits']);
    envelopes.set(key, stored);
    return key;
  } finally { clear.fill(0); }
}

/**
 * A pairing secret's two subkeys, imported nonextractably and, in the
 * encrypted mode, each kept beside its envelope for {@link storePocketPairingKey}.
 * The secret and the subkeys' bytes go no further than this call.
 */
export async function importPocketPairingKeys(
  mode: PocketKeyStorageMode, burrowId: string, publicKeyRaw: string, secret: string,
): Promise<PocketPairingKeys> {
  // As for the private key: the wrapping keys exist before the bytes do.
  const wrapping = mode === 'encrypted' ? { handshake: await newWrappingKey(), push: await newWrappingKey() } : null;
  const bytes = await derivePairingSubkeys(secret, burrowId, publicKeyRaw);
  try {
    const one = async (purpose: PairingSubkeyPurpose) => {
      const key = (await importPairingSubkey(bytes[purpose])) as CryptoKey;
      if (wrapping) {
        const context = pairingContextFor(burrowId, publicKeyRaw, purpose);
        envelopes.set(key, await seal('aes-gcm-hkdf-v1', context, wrapping[purpose], bytes[purpose]));
      }
      return key;
    };
    return { handshake: await one('handshake'), push: await one('push') };
  } finally {
    bytes.handshake.fill(0);
    bytes.push.fill(0);
  }
}

/** `key`, if it is a nonextractable HKDF `deriveBits` key; else a throw. */
function requirePairingKey(key: CryptoKey): CryptoKey {
  if (key?.type !== 'secret' || key.extractable !== false ||
    key.algorithm?.name !== 'HKDF' || !key.usages.includes('deriveBits')) {
    throw new Error('Invalid Pocket pairing key');
  }
  return key;
}

export function storePocketPairingKey(key: CryptoKey): StoredPocketPrivateKey {
  return envelopes.get(requirePairingKey(key)) ?? key;
}

export async function loadPocketPairingKey(
  stored: StoredPocketPrivateKey, burrowId: string, publicKeyRaw: string, purpose: PairingSubkeyPurpose,
): Promise<CryptoKey> {
  if (!stored || !('format' in stored)) return requirePairingKey(stored as CryptoKey);
  const clear = await unseal(stored, 'aes-gcm-hkdf-v1', pairingContextFor(burrowId, publicKeyRaw, purpose));
  try {
    const key = (await importPairingSubkey(clear)) as CryptoKey;
    envelopes.set(key, stored);
    return key;
  } finally { clear.fill(0); }
}
