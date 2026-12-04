/** The one place a Client chooses its Noise suite (`docs/specs/remote-security-model.md` -> "Noise suite"). */

import {
  NOISE_IKHFS_PROTOCOL_NAME,
  NOISE_IKHFS_PSK2_PROTOCOL_NAME,
  NOISE_IK_PROTOCOL_NAME,
  createNoiseInitiator,
  linkAcceptsHybrid,
  type CryptoKeyLike,
  type LinkVersion,
  type NoiseHandshake,
  type NoiseInitiatorOptions,
} from 'remote-lib-common';

/**
 * A pairing or one-time handshake takes the suite its code's `v` names; a
 * connection runs the PSK suite under its record's handshake subkey, and IK for
 * a record that holds none.
 */
export type ClientSuiteSource =
  | { readonly linkVersion: LinkVersion }
  | { readonly psk: CryptoKeyLike | undefined };

export async function createClientHandshake(
  options: Omit<NoiseInitiatorOptions, 'suite' | 'psk'> & ClientSuiteSource,
): Promise<NoiseHandshake> {
  const { linkVersion, psk, ...initiator } = { linkVersion: undefined, psk: undefined, ...options };
  const hybrid = linkVersion === undefined ? psk !== undefined : linkAcceptsHybrid(linkVersion);
  return await createNoiseInitiator({
    ...initiator,
    psk,
    suite: !hybrid ? NOISE_IK_PROTOCOL_NAME : psk === undefined ? NOISE_IKHFS_PROTOCOL_NAME : NOISE_IKHFS_PSK2_PROTOCOL_NAME,
  });
}
