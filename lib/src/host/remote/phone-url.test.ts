import { describe, expect, it } from 'vitest';
import type { AllowedAddress } from './network-interfaces';
import { PHONE_URL_REFUSALS, phoneUrls, type PhoneUrlDeps } from './phone-url';

const WIFI = { address: '192.168.1.5', label: 'Local network' };
const TAILNET = { address: 'fd7a:115c:a1e0::5', label: 'Tailscale' };

function deps(addresses: AllowedAddress[], answering: string[] = addresses.map(a => a.address)) {
  const probes: string[] = [];
  const allowedSeen: (readonly string[])[] = [];
  return {
    probes, allowedSeen,
    deps: {
      addresses: (allowed: readonly string[]) => { allowedSeen.push(allowed); return addresses; },
      probe: async (host: string, port: number) => { probes.push(`${host}:${port}`); return answering.includes(host); },
    } satisfies PhoneUrlDeps,
  };
}

describe('phoneUrls', () => {
  it('sends a page off this machine unchanged, asking no network', async () => {
    const d = deps([WIFI]);
    expect(await phoneUrls('https://example.com/a?b', ['192.168.1.0/24'], d.deps)).toEqual([{ url: 'https://example.com/a?b' }]);
    expect(d.probes).toEqual([]);
  });

  it('refuses anything but http(s)', async () => {
    expect(await phoneUrls('file:///etc/hosts', [], deps([]).deps)).toEqual([{ url: 'file:///etc/hosts', refusal: PHONE_URL_REFUSALS.scheme }]);
  });

  it('refuses a page served here when no allowed network holds this machine', async () => {
    expect(await phoneUrls('http://localhost:5173/', [], deps([]).deps)).toEqual([{ url: 'http://localhost:5173/', refusal: PHONE_URL_REFUSALS.noNetwork }]);
  });

  it('rewrites a loopback page onto each allowed address, probing its port', async () => {
    const d = deps([WIFI, TAILNET]);
    const urls = await phoneUrls('http://127.0.0.1:5173/app?x#y', ['192.168.1.0/24', 'fd7a:115c:a1e0::/48'], d.deps);
    expect(urls).toEqual([
      { url: 'http://192.168.1.5:5173/app?x#y', network: 'Local network' },
      { url: 'http://[fd7a:115c:a1e0::5]:5173/app?x#y', network: 'Tailscale' },
    ]);
    expect(d.allowedSeen).toEqual([['192.168.1.0/24', 'fd7a:115c:a1e0::/48']]);
    expect(d.probes).toEqual(['192.168.1.5:5173', 'fd7a:115c:a1e0::5:5173']);
  });

  it('refuses an address nothing answers on, as a server on loopback alone', async () => {
    const urls = await phoneUrls('http://localhost:3000/', ['192.168.1.0/24'], deps([WIFI], []).deps);
    expect(urls).toEqual([{ url: 'http://192.168.1.5:3000/', network: 'Local network', refusal: PHONE_URL_REFUSALS.loopbackOnly('192.168.1.5:3000') }]);
  });

  it('reads a wildcard host as this machine, and probes a scheme\'s default port', async () => {
    const d = deps([WIFI]);
    expect(await phoneUrls('https://0.0.0.0/', ['192.168.1.0/24'], d.deps)).toEqual([{ url: 'https://192.168.1.5/', network: 'Local network' }]);
    expect(d.probes).toEqual(['192.168.1.5:443']);
  });
});
