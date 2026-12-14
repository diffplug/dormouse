/**
 * ML-KEM-768 (FIPS 203), the KEM half of the hybrid Noise suite
 * (`docs/specs/remote-security-model.md` -> Noise suite). Only `noise.ts`
 * calls it, for the one ephemeral KEM exchange each handshake makes.
 *
 * The implementation is `mlkem` (github.com/dajiaji/webpqc, formerly
 * crystals-kyber-js; MIT), bundled because WebKit has no WebCrypto ML-KEM, and
 * pinned to exactly **3.2.0**. This module is its only import site, and
 * `scripts/e2e-lint.mjs` pins the count at one.
 *
 * What 3.2.0 is, read from the published tarball and its diffs against 3.0.0
 * and 3.1.0 (2026-12-14), which upstream's `packages/mlkem/CHANGES.md`,
 * linked from each GitHub release, agrees with:
 *   - No runtime dependencies. Its SHA-3 and SHAKE are vendored from
 *     noble-hashes (MIT) at commit 4e358a4; its lattice code derives from
 *     antontutoveanu/crystals-kyber-javascript (MIT).
 *   - 3.1.0 adds an encapsulator/decapsulator API that by default delegates
 *     to the runtime's WebCrypto ML-KEM where one exists. `createMlKem768`,
 *     which this module calls, is the 3.0 API kept beside it and
 *     never delegates, so every handshake runs the bundled code on every
 *     host. 3.2.0 extends delegation to key generation, again only in the
 *     new API.
 *   - 3.2.0 makes `createMlKem768` copy each seed, key, and ciphertext before
 *     use, re-check the copy's length, and wipe the secret copies; a seed the
 *     caller passes is never mutated.
 *   - FIPS 203 input checks: an encapsulation key of the wrong length or with
 *     a coefficient at or above q throws; a ciphertext of the wrong length
 *     throws; a ciphertext of the right length that fails re-encryption gets
 *     the implicit-rejection secret. 3.0.0 added the section 7.3
 *     decapsulation-key hash check (#654), which does not reach this use: the
 *     decapsulation key never comes from a peer.
 *   - Upstream fixed KyberSlash before 2.x; 2.7.1 removed the remaining
 *     divisions on secret-derived data, selects the implicit-rejection secret
 *     without a branch, and zeroizes transient secrets.
 *   - `createMlKem768` is deprecated and marked for removal in 4.0.0, so a
 *     major bump rewrites the calls below.
 *
 * Audit: **no independent audit** of this package has been published; none is
 * named in its README, `SECURITY.md`, release notes, or `CHANGES.md` (checked
 * 2026-12-14).
 * Upstream reports passing the C2SP CCTV, post-quantum-cryptography KAT, and
 * pq-crystals reference vectors; `remote-lib-common/test/ml-kem.test.mjs` runs
 * NIST's ACVP vectors and Node's OpenSSL ML-KEM against it.
 *
 * Randomness: without a caller's seed the library draws `d || z` and `m` from
 * `globalThis.crypto.getRandomValues` and wipes them after use; a seed is
 * passed only by tests (`NoiseEphemerals`), and the library checks its length.
 */

import { createMlKem768 } from 'mlkem';

/** FIPS 203 sizes for ML-KEM-768, the only parameter set the suite names. */
export const ML_KEM_768_ENCAPSULATION_KEY_LENGTH = 1184;
export const ML_KEM_768_CIPHERTEXT_LENGTH = 1088;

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

/** `ML-KEM.KeyGen`, or `KeyGen_internal(d, z)` from a 64-byte `d || z` seed. */
export async function mlKemKeyPair(seed?: Uint8Array): Promise<MlKemKeyPair> {
  const kem = await mlKem768();
  const [encapsulationKey, decapsulationKey] =
    seed === undefined ? kem.generateKeyPair() : kem.deriveKeyPair(seed);
  return { encapsulationKey, decapsulationKey };
}

/**
 * `ML-KEM.Encaps`, or `Encaps_internal(ek, m)` from a 32-byte `m`. Throws on an
 * encapsulation key that fails FIPS 203's input check.
 */
export async function mlKemEncapsulate(
  encapsulationKey: Uint8Array,
  m?: Uint8Array,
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
