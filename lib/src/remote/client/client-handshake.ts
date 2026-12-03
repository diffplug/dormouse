/** The one place a Client chooses its Noise suite (`docs/specs/remote-security-model.md` -> "Noise suite"). */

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
