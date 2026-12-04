/**
 * The pairing secret (`docs/specs/remote-security-model.md` -> "Pairing
 * secret"): 32 random bytes a Burrow mints with an ACL record and hands that
 * record's Client in the pairing outcome alone. Both ends use only the two
 * subkeys derived here, one per purpose: the handshake subkey is the
 * connection suite's `psk`, the push subkey half of the push key.
 */

import {
  base64UrlLength,
  fromBase64Url,
  isExactBase64Url,
  lengthPrefixedConcat,
  toBase64Url,
  utf8Encode,
} from './bytes.js';
import { type CryptoKeyLike, type WebCryptoLike, getWebCrypto } from './webcrypto.js';

export const PAIRING_SECRET_LENGTH = 32;

const PAIRING_SECRET_DOMAIN = 'dormouse/pairing-secret/v1';
const HKDF_ALGORITHM = { name: 'HKDF' } as const;

export type PairingSubkeyPurpose = 'handshake' | 'push';

/** Whether a value is a pairing secret: base64url of exactly 32 bytes. */
export function isPairingSecret(value: unknown): value is string {
  return isExactBase64Url(value, base64UrlLength(PAIRING_SECRET_LENGTH));
}

/** A fresh pairing secret, base64url. */
export function mintPairingSecret(crypto: WebCryptoLike = getWebCrypto()): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(PAIRING_SECRET_LENGTH)));
}

/** One subkey's bytes: see {@link derivePairingSubkeys}. */
async function derivePairingSubkey(
  secret: string,
  burrowId: string,
  clientStaticPublicKey: string,
  purpose: PairingSubkeyPurpose,
  crypto: WebCryptoLike,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!isPairingSecret(secret)) throw new Error('not a pairing secret');
  const seed = await crypto.subtle.importKey('raw', fromBase64Url(secret), HKDF_ALGORITHM, false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        ...HKDF_ALGORITHM,
        hash: 'SHA-256',
        salt: new Uint8Array(0),
        info: lengthPrefixedConcat(
          [PAIRING_SECRET_DOMAIN, purpose, burrowId, clientStaticPublicKey].map(utf8Encode),
        ),
      },
      seed,
      PAIRING_SECRET_LENGTH * 8,
    ),
  );
}

/**
 * Both subkeys' bytes: HKDF-SHA-256 over the secret, empty salt, `info` the
 * length-prefixed domain, purpose, `burrowId`, and the base64url Client static,
 * 32 bytes each. Bytes, because Pocket's encrypted key format stores them; the
 * caller imports each with {@link importPairingSubkey} and drops the bytes.
 */
export async function derivePairingSubkeys(
  secret: string,
  burrowId: string,
  clientStaticPublicKey: string,
  crypto: WebCryptoLike = getWebCrypto(),
): Promise<Record<PairingSubkeyPurpose, Uint8Array<ArrayBuffer>>> {
  return {
    handshake: await derivePairingSubkey(secret, burrowId, clientStaticPublicKey, 'handshake', crypto),
    push: await derivePairingSubkey(secret, burrowId, clientStaticPublicKey, 'push', crypto),
  };
}

/** One subkey as a nonextractable `deriveBits` HKDF key, the only form either end uses it in. */
export async function importPairingSubkey(
  bytes: Uint8Array,
  crypto: WebCryptoLike = getWebCrypto(),
): Promise<CryptoKeyLike> {
  return await crypto.subtle.importKey('raw', bytes, HKDF_ALGORITHM, false, ['deriveBits']);
}

/** The two subkeys of a record's secret, imported; the Burrow's form. */
export async function pairingSubkeys(
  secret: string,
  burrowId: string,
  clientStaticPublicKey: string,
  crypto: WebCryptoLike = getWebCrypto(),
): Promise<Record<PairingSubkeyPurpose, CryptoKeyLike>> {
  const bytes = await derivePairingSubkeys(secret, burrowId, clientStaticPublicKey, crypto);
  try {
    return {
      handshake: await importPairingSubkey(bytes.handshake, crypto),
      push: await importPairingSubkey(bytes.push, crypto),
    };
  } finally {
    bytes.handshake.fill(0);
    bytes.push.fill(0);
  }
}

/** What {@link connectionPsk} reads of an ACL record. */
export interface PairingSecretHolder {
  readonly burrowId: string;
  readonly clientStaticPublicKey: string;
  readonly pairingSecret: string;
}

/**
 * The `psk` a connection responder mixes for the Client static message 1
 * authenticated: the handshake subkey of `record`, the last in stored order
 * holding that static, revoked or not; or, where none does, a random key no
 * phone holds, so the answer is a message 2 that never authenticates.
 */
export async function connectionPsk(
  record: PairingSecretHolder | null,
  crypto: WebCryptoLike = getWebCrypto(),
): Promise<CryptoKeyLike> {
  const bytes = record === null
    ? crypto.getRandomValues(new Uint8Array(PAIRING_SECRET_LENGTH))
    : await derivePairingSubkey(record.pairingSecret, record.burrowId, record.clientStaticPublicKey, 'handshake', crypto);
  try {
    return await importPairingSubkey(bytes, crypto);
  } finally {
    bytes.fill(0);
  }
}
