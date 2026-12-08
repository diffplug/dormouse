# Vendored test vectors

## Noise

`noise-ik-25519-chachapoly-sha256.json` is the single `Noise_IK_25519_ChaChaPoly_SHA256` entry lifted verbatim from the `vectors` array of `vectors/cacophony.txt` in [haskell-cryptography/cacophony](https://github.com/haskell-cryptography/cacophony), an independent Haskell implementation of the Noise Protocol Framework, released under **The Unlicense** (public domain dedication; see `LICENSE` in that repository). It checks `src/security/noise.ts`'s IK path byte for byte, and `../harness/ikhfs-reference.mjs` in its IK mode: the machinery IK and IKhfs share (MixKey, MixHash, the cipher's nonces, Split), which the reference carries past the IK sunset. Nothing here may be regenerated from our own code.

`noise-ikpsk2-25519-chachapoly-sha256.json` is the single `Noise_IKpsk2_25519_ChaChaPoly_SHA256` entry lifted the same way from the same file (at commit `8ee9d41e34a1a596cfa3ab12aa4069ff87dc1247`, the vector unchanged, re-indented). Production has no IKpsk2: it checks `../harness/ikhfs-reference.mjs`'s `psk2` mechanics (MixKey of each `e`, MixKeyAndHash of the `psk`), which the reference then carries to the hybrid PSK suite.

`noise-ikhfs-25519-mlkem768-chachapoly-sha256.json` is a **regression pin, not a conformance vector**: no third party publishes one for `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`. It was computed by `src/security/noise.ts` with injected ephemerals, and the reference writes its message 1 and reads its message 2 on OpenSSL's primitives. Its `e1` and `ekem1` tokens rest on this repository's reading of the HFS draft, so a change to it says the wire changed and never which reading is right. Regenerate it only for a deliberate wire change. Its inputs reuse the statics, ephemerals, prologue, and payloads of the Cacophony vector.

`noise-ikhfs+psk2-25519-mlkem768-chachapoly-sha256.json` is the same kind of pin for `Noise_IKhfs+psk2_25519+MLKEM768_ChaChaPoly_SHA256`, computed and checked the same way, on the hybrid pin's inputs plus Cacophony IKpsk2's `psks`. Its one reading beyond the HFS draft's is that `e1` takes no `MixKey` under a PSK.

Field meanings, following Cacophony's format: every value is hex. `*_static` and `*_ephemeral` are raw 32-byte X25519 private scalars, and `init_remote_static` is the responder's public key. `init_psks` and `resp_psks` hold each side's pre-shared keys. In the pins, `init_kem_seed` is the initiator's 64-byte ML-KEM `d || z` for `e1`, and `resp_kem_seed` the responder's 32-byte `m` for `ekem1`. `messages` holds the two handshake messages followed by transport messages alternating initiator → responder → initiator → responder. `handshake_hash` is the value `Split` reports.

The RFC 7748 section 6.1 X25519 vector and the RFC 8439 section 2.8.2 ChaCha20-Poly1305 vector are inline fixtures in `../noise.test.mjs`.

## ML-KEM-768

`ml-kem-768-acvp.json` is a subset of NIST's ACVP FIPS 203 vectors, taken from `gen-val/json-files/ML-KEM-keyGen-FIPS203/internalProjection.json` and `gen-val/json-files/ML-KEM-encapDecap-FIPS203/internalProjection.json` in [usnistgov/ACVP-Server](https://github.com/usnistgov/ACVP-Server) at commit `c719d09ba78c58c8a2083f0967c23fafb2e088bc`. Modified 2026-12-03: only ML-KEM-768 cases are kept (keyGen `tcId` 26, encapsulation 26, decapsulation 86 and 87, encapsulationKeyCheck 136 and 139), grouped by function, each with only the fields its check reads; every value is copied unchanged as uppercase hex. Decapsulation 87 is the implicit-rejection case (`reason` "modified ciphertext"): its `k` is the rejection secret. Source: the National Institute of Standards and Technology. NIST-developed software is not subject to copyright protection within the United States; the repository's notice permits copying and modification with this acknowledgement.

## RFC 8291 Web Push vector

`rfc8291-appendix-a.json` holds the example of RFC 8291 section 5 and the intermediate values of its Appendix A, copied from the RFC text with the line wrapping removed; every field is base64url, as the RFC prints it. `body` is the section 5 message, which is `header` followed by `ciphertext`. It is what proves `src/remote/web-push.ts` byte-for-byte conformant, so nothing here may be regenerated from our own sender. RFCs are published under the IETF Trust's Legal Provisions, which permit reproducing code components such as these.
