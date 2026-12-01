/**
 * The URLs a phone can open a page at (`docs/specs/dor-browser.md` -> "Push to
 * phone"): a page served on this machine's loopback is rewritten onto this
 * machine's addresses on the allowed networks, each probed so a server
 * listening on loopback alone is refused before a phone is sent there.
 */

import { connect } from 'node:net';
import { isLoopbackHostname } from '../../lib/ip-literal';
import type { PhoneUrl } from './service-protocol';
import { allowedAddresses, type AllowedAddress } from './network-interfaces';

/** A probe that has not connected by then reads as nothing answering. */
const PROBE_TIMEOUT_MS = 1_000;

export const PHONE_URL_REFUSALS = {
  scheme: 'Only an http or https page can go to a phone',
  noNetwork: 'No allowed network reaches this computer: turn one on in Settings → Network',
  loopbackOnly: (host: string) => `Nothing answers at ${host}: serve on 0.0.0.0 (e.g. vite --host) for a phone to reach it`,
} as const;

export interface PhoneUrlDeps {
  addresses(allowed: readonly string[]): AllowedAddress[];
  /** Whether a TCP connection to `host:port` opens. */
  probe(host: string, port: number): Promise<boolean>;
}

const DEFAULT_DEPS: PhoneUrlDeps = { addresses: (allowed) => allowedAddresses(allowed), probe };

/** Wildcards name every address of this machine, loopback among them. */
const servedHere = (hostname: string) => isLoopbackHostname(hostname) || ['0.0.0.0', '[::]'].includes(hostname);

/**
 * Where a phone can open `url`: unchanged off this machine, else one URL per
 * allowed address, a refused one carrying why. Never empty: with nowhere to
 * send it, the one entry is `url` refused.
 */
export async function phoneUrls(url: string, allowed: readonly string[], deps: PhoneUrlDeps = DEFAULT_DEPS): Promise<PhoneUrl[]> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return [{ url, refusal: PHONE_URL_REFUSALS.scheme }]; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [{ url, refusal: PHONE_URL_REFUSALS.scheme }];
  if (!servedHere(parsed.hostname)) return [{ url }];
  const addresses = deps.addresses(allowed);
  if (addresses.length === 0) return [{ url, refusal: PHONE_URL_REFUSALS.noNetwork }];
  const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
  return Promise.all(addresses.map(async ({ address, label }) => {
    const target = new URL(parsed);
    target.hostname = address.includes(':') ? `[${address}]` : address;
    const answers = await deps.probe(address, port).catch(() => false);
    return { url: target.href, network: label, ...(answers ? {} : { refusal: PHONE_URL_REFUSALS.loopbackOnly(target.host) }) };
  }));
}

function probe(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (answers: boolean) => { socket.destroy(); resolve(answers); };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}
