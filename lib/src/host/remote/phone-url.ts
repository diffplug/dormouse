/**
 * The URLs a phone can open a page at (`docs/specs/dor-browser.md` -> "Push to
 * phone"): a page served on this machine's loopback is rewritten onto this
 * machine's addresses on the allowed networks, each probed so a server
 * listening on loopback alone is refused before a phone is sent there.
 */

import { PUSH_URL_REFUSAL, pushUrl } from 'remote-lib-common';
import { isLoopbackHostname } from 'dor-lib-common/ip-literal';
import { tcpAccepts } from '../tcp-accepts';
import type { PhoneUrl } from './service-protocol';
import type { AllowedAddress } from './network-interfaces';

/** A probe that has not connected by then reads as nothing answering. */
const PROBE_TIMEOUT_MS = 1_000;

export const PHONE_URL_REFUSALS = {
  noNetwork: 'No allowed network reaches this computer: turn one on in Settings → Network',
  loopbackOnly: (host: string) => `Nothing answers at ${host}: serve on 0.0.0.0 (e.g. vite --host) for a phone to reach it`,
} as const;

export type PhoneUrlProbe = (host: string, port: number) => Promise<boolean>;

const probeTcp: PhoneUrlProbe = (host, port) => tcpAccepts(host, port, PROBE_TIMEOUT_MS);

/**
 * Where a phone can open `url`: unchanged off this machine, else one URL per
 * interface of `addresses`, on its first address that answers, or its first
 * address refused with why. Never empty: with nowhere to send it, the one
 * entry is `url` refused.
 */
export async function phoneUrls(url: string, addresses: readonly AllowedAddress[], probe = probeTcp): Promise<PhoneUrl[]> {
  const href = pushUrl(url);
  if (!href) return [{ url, refusal: PUSH_URL_REFUSAL }];
  const parsed = new URL(href);
  // A wildcard names every address of this machine, loopback among them.
  if (!isLoopbackHostname(parsed.hostname) && parsed.hostname !== '0.0.0.0' && parsed.hostname !== '[::]') return [{ url: href }];
  if (addresses.length === 0) return [{ url: href, refusal: PHONE_URL_REFUSALS.noNetwork }];
  const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
  const probed = await Promise.all(addresses.map(async ({ id, address, label }) => {
    const target = new URL(parsed);
    target.hostname = address.includes(':') ? `[${address}]` : address;
    const answers = await probe(address, port);
    return { id, answers, url: { url: target.href, network: label, ...(answers ? {} : { refusal: PHONE_URL_REFUSALS.loopbackOnly(target.host) }) } };
  }));
  const ids = [...new Set(probed.map(({ id }) => id))];
  return ids.map((id) => {
    const own = probed.filter((entry) => entry.id === id);
    return (own.find(({ answers }) => answers) ?? own[0]!).url;
  });
}
