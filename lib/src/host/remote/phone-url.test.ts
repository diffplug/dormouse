import { describe, expect, it } from 'vitest';
import { PUSH_URL_REFUSAL } from 'remote-lib-common';
import { PHONE_URL_REFUSALS, phoneUrls } from './phone-url';

const WIFI = { id: 'en0', address: '192.168.1.5', label: 'Local network' };
const TAILNET = { id: 'utun4', address: 'fd7a:115c:a1e0::5', label: 'Tailscale' };

/** A probe that answers on `answering`, recording each `host:port` it was asked. */
function prober(answering: string[] = [WIFI.address, TAILNET.address]) {
  const probes: string[] = [];
  return { probes, probe: async (host: string, port: number) => { probes.push(`${host}:${port}`); return answering.includes(host); } };
}

describe('phoneUrls', () => {
  it('sends a page off this machine unchanged, probing nothing', async () => {
    const { probes, probe } = prober();
    expect(await phoneUrls('https://example.com/a?b', [WIFI], probe)).toEqual([{ url: 'https://example.com/a?b' }]);
    expect(probes).toEqual([]);
  });

  it('refuses anything but http(s)', async () => {
    expect(await phoneUrls('file:///etc/hosts', [], prober().probe)).toEqual([{ url: 'file:///etc/hosts', refusal: PUSH_URL_REFUSAL }]);
  });

  it('refuses a page served here when no allowed network holds this machine', async () => {
    expect(await phoneUrls('http://localhost:5173/', [], prober().probe)).toEqual([{ url: 'http://localhost:5173/', refusal: PHONE_URL_REFUSALS.noNetwork }]);
  });

  it('rewrites a loopback page onto each allowed address, probing its port', async () => {
    const { probes, probe } = prober();
    expect(await phoneUrls('http://127.0.0.1:5173/app?x#y', [WIFI, TAILNET], probe)).toEqual([
      { url: 'http://192.168.1.5:5173/app?x#y', network: 'Local network' },
      { url: 'http://[fd7a:115c:a1e0::5]:5173/app?x#y', network: 'Tailscale' },
    ]);
    expect(probes).toEqual(['192.168.1.5:5173', 'fd7a:115c:a1e0::5:5173']);
  });

  it('offers one URL per network, on its first address that answers', async () => {
    const v4 = { id: 'utun4', address: '100.101.102.103', label: 'Tailscale' };
    const v6 = { ...TAILNET, id: 'utun4' };
    expect(await phoneUrls('http://[::1]:5173/', [v4, v6], prober([v6.address]).probe)).toEqual([
      { url: 'http://[fd7a:115c:a1e0::5]:5173/', network: 'Tailscale' },
    ]);
    expect(await phoneUrls('http://[::1]:5173/', [v4, v6], prober([]).probe)).toEqual([
      { url: 'http://100.101.102.103:5173/', network: 'Tailscale', refusal: PHONE_URL_REFUSALS.loopbackOnly('100.101.102.103:5173') },
    ]);
  });

  it('refuses an address nothing answers on, as a server on loopback alone', async () => {
    expect(await phoneUrls('http://localhost:3000/', [WIFI], prober([]).probe)).toEqual([
      { url: 'http://192.168.1.5:3000/', network: 'Local network', refusal: PHONE_URL_REFUSALS.loopbackOnly('192.168.1.5:3000') },
    ]);
  });

  it('reads a wildcard host as this machine, and probes a scheme\'s default port', async () => {
    const { probes, probe } = prober();
    expect(await phoneUrls('https://0.0.0.0/', [WIFI], probe)).toEqual([{ url: 'https://192.168.1.5/', network: 'Local network' }]);
    expect(probes).toEqual(['192.168.1.5:443']);
  });
});
