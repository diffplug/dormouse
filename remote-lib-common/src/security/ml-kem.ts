/**
 * ML-KEM-768 (FIPS 203), the KEM half of the hybrid Noise suite
 * (`docs/specs/remote-security-model.md` -> Noise suite). Only `noise.ts`
 * calls it, for the one ephemeral KEM exchange each handshake makes.
 *
 * The implementation is `mlkem` (github.com/dajiaji/webpqc, formerly
 * crystals-kyber-js; MIT), bundled because WebKit has no WebCrypto ML-KEM, and
 * pinned to exactly **3.0.0**. This module is its only import site, and
 * `scripts/e2e-lint.mjs` pins the count at one.
 *
 * What 3.0.0 is, read from the published tarball and the upstream release
 * notes (2026-12-03):
 *   - No runtime dependencies. Its SHA-3 and SHAKE are vendored from
 *     noble-hashes (MIT) at commit 4e358a4; its lattice code derives from
 *     antontutoveanu/crystals-kyber-javascript (MIT).
 *   - FIPS 203 input checks: an encapsulation key of the wrong length or with
 *     a coefficient at or above q throws; a ciphertext of the wrong length
 *     throws; a ciphertext of the right length that fails re-encryption gets
 *     the implicit-rejection secret. 3.0.0 added the section 7.3
 *     decapsulation-key hash check (#654), which does not reach this use: the
 *     decapsulation key never comes from a peer.
 *   - Upstream fixed KyberSlash before 2.x; 2.7.1 removed the remaining
 *     divisions on secret-derived data, selects the implicit-rejection secret
 *     without a branch, and zeroizes transient secrets.
 *   - `createMlKem768` is marked for removal in an unreleased 4.0.0, so a
 *     major bump rewrites the calls below.
 *
 * Audit: **no independent audit** of this package has been published; none is
 * named in its README, `SECURITY.md`, or release notes (checked 2026-12-03).
 * Upstream reports passing the C2SP CCTV, post-quantum-cryptography KAT, and
 * pq-crystals reference vectors; `remote-lib-common/test/ml-kem.test.mjs` runs
 * NIST's ACVP vectors and Node's OpenSSL ML-KEM against it.
 *
 * Randomness: left to itself the library reads `globalThis.crypto`. It never
 * does here — every call below takes its seed from the caller, which draws it
 * from the same WebCrypto CSPRNG the rest of the handshake uses.
 */

import { createMlKem768 } from 'mlkem';

/** FIPS 203 sizes for ML-KEM-768, the only parameter set the suite names. */
export const ML_KEM_768_ENCAPSULATION_KEY_LENGTH = 1184;
export const ML_KEM_768_CIPHERTEXT_LENGTH = 1088;
/** `d || z`, the randomness `ML-KEM.KeyGen` consumes. */
export const ML_KEM_KEYGEN_SEED_LENGTH = 64;
/** `m`, the randomness `ML-KEM.Encaps` consumes. */
export const ML_KEM_ENCAPS_SEED_LENGTH = 32;

type MlKem768 = Awaited<ReturnType<typeof createMlKem768>>;

/**
 * One instance for the process. It holds scratch buffers, which is safe to
 * share only because every operation on it is synchronous: two handshakes
 * cannot interleave inside one call.
 */
let instance: Promise<MlKem768> | undefined;

function mlKem768(): Promise<MlKem768> {
  return (instance ??= createMlKem768());
}

/** An ML-KEM-768 keypair: `ek` goes on the wire, `dk` never leaves the caller. */
export interface MlKemKeyPair {
  readonly encapsulationKey: Uint8Array;
  readonly decapsulationKey: Uint8Array;
}

/** `ML-KEM.KeyGen_internal(d, z)` from the 64-byte `d || z`. */
export async function mlKemKeyPair(seed: Uint8Array): Promise<MlKemKeyPair> {
  const [encapsulationKey, decapsulationKey] = (await mlKem768()).deriveKeyPair(seed);
  return { encapsulationKey, decapsulationKey };
}

/**
 * `ML-KEM.Encaps_internal(ek, m)`. Throws on an encapsulation key that fails
 * FIPS 203's input check.
 */
export async function mlKemEncapsulate(
  encapsulationKey: Uint8Array,
  m: Uint8Array,
): Promise<{ ciphertext: Uint8Array; sharedSecret: Uint8Array }> {
  const [ciphertext, sharedSecret] = (await mlKem768()).encap(encapsulationKey, m);
  return { ciphertext, sharedSecret };
}

/**
 * `ML-KEM.Decaps(dk, c)`. A ciphertext of the right length always yields a
 * secret: a forged one yields the implicit-rejection secret, which no peer
 * holds.
 */
export async function mlKemDecapsulate(
  ciphertext: Uint8Array,
  decapsulationKey: Uint8Array,
): Promise<Uint8Array> {
  return (await mlKem768()).decap(ciphertext, decapsulationKey);
}
