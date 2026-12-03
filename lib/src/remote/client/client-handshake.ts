/**
 * The one place a Client chooses its Noise suite
 * (`docs/specs/remote-security-model.md` -> "Noise suite"): the hybrid with a
 * Burrow known to answer it, from a scanned `v` or a paired record's flag, and
 * Noise IK with any other. No negotiation, retry, or clock decides it.
 */

import {
  NOISE_IKHFS_PROTOCOL_NAME,
  NOISE_IK_PROTOCOL_NAME,
  createNoiseInitiator,
  type NoiseHandshake,
  type NoiseInitiatorOptions,
} from 'remote-lib-common';

export async function createClientHandshake(
  options: Omit<NoiseInitiatorOptions, 'suite'> & { readonly burrowAcceptsHybrid: boolean },
): Promise<NoiseHandshake> {
  const { burrowAcceptsHybrid, ...initiator } = options;
  return await createNoiseInitiator({
    ...initiator,
    suite: burrowAcceptsHybrid ? NOISE_IKHFS_PROTOCOL_NAME : NOISE_IK_PROTOCOL_NAME,
  });
}
