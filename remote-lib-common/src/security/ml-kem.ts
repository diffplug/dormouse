/**
 * ML-KEM-768 (FIPS 203), the KEM half of the hybrid Noise suite
 * (`docs/specs/remote-security-model.md` -> Noise suite). Only `noise.ts`
 * calls it, for the one ephemeral KEM exchange each handshake makes.
 *
 * The implementation is `mlkem` (github.com/dajiaji/webpqc, formerly
 * crystals-kyber-js; MIT), bundled for runtimes without WebCrypto ML-KEM and
 * pinned to exactly **3.2.0**. This module is its only import site, and
 * `scripts/e2e-lint.mjs` pins the count at one.
 *
 * What 3.2.0 is, read from the published tarball and its diffs against 3.0.0
 * and 3.1.0 (2026-12-14), which upstream's `packages/mlkem/CHANGES.md`,
 * linked from each GitHub release, agrees with:
 *   - No runtime dependencies. Its SHA-3 and SHAKE are vendored from
 *     noble-hashes (MIT) at commit 4e358a4; its lattice code derives from
 *     antontutoveanu/crystals-kyber-javascript (MIT).
 *   - 3.1.0 added asynchronous encapsulators and decapsulators. 3.2.0
 *     delegates key generation too. With the default automatic selection,
 *     generateMlKem768Decapsulator keeps a native private key nonextractable.
 *     Its decap rejects on native failure: there is no copy to fall back to.
 *     Without native support the package implements the same operations.
 *   - 3.2.0 ignores inherited seed and useWebCrypto options and checks the
 *     lengths of copied seeds and ciphertexts, including on shared buffers.
 *   - FIPS 203 input checks: an encapsulation key of the wrong length or with
 *     a coefficient at or above q throws; a ciphertext of the wrong length
 *     throws; a ciphertext of the right length that fails re-encryption gets
 *     the implicit-rejection secret. 3.0.0 added the section 7.3
 *     decapsulation-key hash check (#654), which does not reach this use: the
 *     decapsulation key never comes from a peer.
 *   - Upstream fixed KyberSlash before 2.x; 2.7.1 removed the remaining
 *     divisions on secret-derived data, selects the implicit-rejection secret
 *     without a branch, and zeroizes transient secrets.
 *
 * Audit: **no independent audit** of this package has been published; none is
 * named in its README, `SECURITY.md`, release notes, or `CHANGES.md` (checked
 * 2026-12-14).
 * Upstream reports passing the C2SP CCTV, post-quantum-cryptography KAT, and
 * pq-crystals reference vectors; `remote-lib-common/test/ml-kem.test.mjs` runs
 * NIST's ACVP vectors and Node's OpenSSL ML-KEM against it.
 *
 * Randomness comes from WebCrypto, either inside the native operation or
 * via getRandomValues in the bundled implementation. Only tests supply seeds.
 */

import {
  createMlKem768Decapsulator,
  createMlKem768Encapsulator,
  deriveMlKem768KeyPair,
  expandMlKem768PrivateKey,
  generateMlKem768Decapsulator,
  type MlKemDecapsulatorInterface,
} from 'mlkem';

/** FIPS 203 sizes for ML-KEM-768, the only parameter set the suite names. */
export const ML_KEM_768_ENCAPSULATION_KEY_LENGTH = 1184;
export const ML_KEM_768_CIPHERTEXT_LENGTH = 1088;

export type MlKemDecapsulator = MlKemDecapsulatorInterface;

// ACVP vectors supply or compare expanded private keys. These helpers stay
// internal to this module's tests; Noise only handles a decapsulator.
export { createMlKem768Decapsulator, expandMlKem768PrivateKey };

/** The initiator sends the public key and owns the decapsulator for one exchange. */
export async function mlKemKeyPair(seed?: Uint8Array): Promise<[Uint8Array, MlKemDecapsulator]> {
  if (seed === undefined) return generateMlKem768Decapsulator();

  // Pinned Noise vectors inject d || z. Derivation returns a copy of that seed.
  const [publicKey, privateSeed] = await deriveMlKem768KeyPair(seed);
  try {
    return [publicKey, await createMlKem768Decapsulator(privateSeed, { useWebCrypto: false })];
  } finally {
    privateSeed.fill(0);
  }
}

/** The responder encapsulates to the initiator's public key. Only vectors supply m. */
export async function mlKemEncapsulate(
  encapsulationKey: Uint8Array,
  m?: Uint8Array,
): Promise<{ ciphertext: Uint8Array; sharedSecret: Uint8Array }> {
  const sender = await createMlKem768Encapsulator(encapsulationKey);
  const [ciphertext, sharedSecret] = await sender.encap({ seed: m });
  return { ciphertext, sharedSecret };
}
