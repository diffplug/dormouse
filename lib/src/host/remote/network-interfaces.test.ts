/**
 * The network policy's address math (`docs/specs/remote-network.md` ->
 * "Policy"): canonical CIDRs, the containment check the Local networks path
 * check runs, and the interfaces the Allowed networks list offers.
 */

import type { NetworkInterfaceInfo as OsAddress } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';

const osProbe = vi.hoisted(() => ({ fail: false }));
vi.mock('node:os', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:os')>();
  return {
    ...real,
    networkInterfaces: () => {
      if (osProbe.fail) throw Object.assign(new Error('uv_interface_addresses'), { code: 'ERR_SYSTEM_ERROR' });
      return real.networkInterfaces();
    },
  };
});

import {
  allowedAddresses,
  allowedAddressTest,
  canonicalCidr,
  classifyNetworkInterfaces,
  isPrivateAddress,
  listNetworkInterfaces,
} from './network-interfaces';

/** One address against one list, as a caller with a single address asks it. */
const addressAllowed = (address: string, cidrs: readonly string[]) => allowedAddressTest(cidrs)(address);

afterEach(() => {
  osProbe.fail = false;
  vi.restoreAllMocks();
});

describe('canonicalCidr', () => {
  it('masks the address to its prefix', () => {
    expect(canonicalCidr('192.168.1.7/24')).toBe('192.168.1.0/24');
    expect(canonicalCidr('10.200.3.4/9')).toBe('10.128.0.0/9');
    expect(canonicalCidr('10.1.2.3/0')).toBe('0.0.0.0/0');
    expect(canonicalCidr('100.101.102.103/32')).toBe('100.101.102.103/32');
    expect(canonicalCidr('fd65:c3d1:3e82:67d9:18f0:7985:d3e0:19c0/64')).toBe('fd65:c3d1:3e82:67d9::/64');
    expect(canonicalCidr('2001:db8:abcd:1234::1/36')).toBe('2001:db8:a000::/36');
    expect(canonicalCidr('::1/0')).toBe('::/0');
  });

  it('spells IPv6 the one way RFC 5952 does', () => {
    expect(canonicalCidr('2001:0DB8:0000:0000:0000:0000:0000:0000/32')).toBe('2001:db8::/32');
    expect(canonicalCidr('::ffff:192.168.1.5/128')).toBe('::ffff:c0a8:105/128');
    // A canonical spelling is its own canonical spelling: what the service checks.
    for (const cidr of ['192.168.1.0/24', '2001:db8::/32', 'fd7a:115c:a1e0::1/128', '0.0.0.0/0']) {
      expect(canonicalCidr(cidr)).toBe(cidr);
    }
  });

  it('refuses anything that is not a CIDR', () => {
    for (const text of [
      '192.168.1.0',
      '192.168.1.0/33',
      '192.168.1.0/',
      '192.168.1.0/-1',
      '192.168.1.0/2x',
      '192.168.01.0/24',
      '192.168.1/24',
      ' 192.168.1.0/24',
      '2001:db8::/129',
      'fe80::1%en0/64',
      'router.local/24',
      '/24',
      '',
    ]) {
      expect(canonicalCidr(text), text).toBeNull();
    }
  });
});

describe('allowedAddressTest', () => {
  const allowed = ['192.168.1.0/24', '2001:db8::/32'];

  it('answers whether an IP literal falls in a range, in either family', () => {
    expect(addressAllowed('192.168.1.5', allowed)).toBe(true);
    expect(addressAllowed('192.168.2.5', allowed)).toBe(false);
    expect(addressAllowed('2001:db8::5', allowed)).toBe(true);
    expect(addressAllowed('2001:db9::5', allowed)).toBe(false);
    expect(addressAllowed('192.168.1.5', ['2001:db8::/32'])).toBe(false);
  });

  it('matches an IPv4-mapped IPv6 address against its IPv4 range', () => {
    expect(addressAllowed('::ffff:192.168.1.5', allowed)).toBe(true);
    expect(addressAllowed('::ffff:c0a8:105', allowed)).toBe(true);
    expect(addressAllowed('::ffff:192.168.2.5', allowed)).toBe(false);
  });

  it('never admits an IPv4 address, mapped or not, through an IPv6 range', () => {
    // Node's `BlockList` matches IPv4 against an IPv6 subnet over `::ffff:0:0/96`.
    for (const range of ['::/0', '::/1', '::/64', '::ffff:0:0/96', '::ffff:808:0/120']) {
      for (const address of ['8.8.8.8', '::ffff:8.8.8.8', '::ffff:808:808', '192.168.1.5']) {
        expect(addressAllowed(address, [range]), `${address} in ${range}`).toBe(false);
      }
    }
    // The IPv6 range still admits the IPv6 it covers, and an IPv4 range beside it still holds.
    expect(addressAllowed('2001:db8::5', ['::/0'])).toBe(true);
    expect(addressAllowed('::ffff:192.168.1.5', ['::/0', ...allowed])).toBe(true);
    expect(addressAllowed('8.8.8.8', ['::/0', ...allowed])).toBe(false);
  });

  it('allows no hostname, mDNS name, zoned address, or empty list', () => {
    for (const address of ['router.local', '4f1d2c3e-aaaa-bbbb-cccc-000000000000.local', 'fe80::1%en0', '', 'localhost']) {
      expect(addressAllowed(address, [...allowed, 'fe80::/10']), address).toBe(false);
    }
    expect(addressAllowed('192.168.1.5', [])).toBe(false);
    // A range that does not parse matches nothing, rather than everything.
    expect(addressAllowed('192.168.1.5', ['192.168.1.0/99', 'nonsense'])).toBe(false);
  });
});

describe('isPrivateAddress', () => {
  it('reads RFC 1918, the shared address space, and unique local IPv6 as private, mapped IPv4 included', () => {
    for (const address of ['10.1.2.3', '172.16.0.1', '172.31.255.254', '192.168.86.177', '100.64.0.1', '100.127.255.254',
      'fd7a:115c:a1e0::1', 'fc00::1', '::ffff:10.0.0.5', '::ffff:192.168.1.5']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
  });

  it('reads every other address as public, the ranges’ neighbours and translators included', () => {
    for (const address of ['8.8.8.8', '172.15.255.255', '172.32.0.1', '192.169.0.1', '100.63.255.255', '100.128.0.1',
      '198.18.0.1', '192.0.2.1', '2001:db8::1', 'fe00::1', '64:ff9b::a00:5', '2002:a00:5::1', 'docs.example']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });
});

/** One `os.networkInterfaces()` address, with the fields the classifier reads. */
function address(cidr: string, internal = false): OsAddress {
  const [ip] = cidr.split('/') as [string];
  return {
    address: ip,
    netmask: '',
    family: ip.includes(':') ? 'IPv6' : 'IPv4',
    mac: '00:00:00:00:00:00',
    internal,
    cidr,
    ...(ip.includes(':') ? { scopeid: 0 } : {}),
  } as OsAddress;
}

describe('classifyNetworkInterfaces', () => {
  it('offers each interface’s own prefixes, both families, leaving out loopback and link-local', () => {
    expect(
      classifyNetworkInterfaces({
        lo0: [address('127.0.0.1/8', true), address('::1/128', true)],
        en0: [
          address('fe80::4fc:4257:75e3:5e56/64'),
          address('192.168.86.160/24'),
          address('192.168.86.161/24'),
          address('fd65:c3d1:3e82:67d9:18f0:7985:d3e0:19c0/64'),
        ],
        // Link-local only: nothing to allow, a self-assigned IPv4 address included.
        awdl0: [address('fe80::14f7:e4ff:fe1e:5ccb/64')],
        en11: [address('fe80::469:e290:270e:74e8/64'), address('169.254.235.129/16')],
        en1: [{ ...address('10.0.0.2/24'), cidr: null }],
      }),
    ).toEqual([
      {
        id: 'en0',
        label: 'Local network',
        kind: 'lan',
        prefixes: ['192.168.86.0/24', 'fd65:c3d1:3e82:67d9::/64'],
      },
    ]);
  });

  it('names VPNs by interface or by Tailscale’s range, and virtual networks by interface', () => {
    const classified = classifyNetworkInterfaces({
      utun4: [address('100.101.102.103/32'), address('fd7a:115c:a1e0::1/128')],
      // Tailscale's IPv6 range marks it whatever the OS calls it; its IPv4
      // range is CGNAT's, a carrier's or another VPN's as well.
      en9: [address('fd7a:115c:a1e0::9/128')],
      en7: [address('100.64.5.6/10')],
      utun7: [address('100.96.0.2/32')],
      wg0: [address('10.8.0.2/24')],
      tun0: [address('10.9.0.2/24')],
      ppp0: [address('10.10.0.2/24')],
      ipsec0: [address('10.11.0.2/24')],
      tap0: [address('10.12.0.2/24')],
      ztabcdef12: [address('10.13.0.2/24')],
      nordlynx: [address('10.5.0.2/16')],
      proton0: [address('10.2.0.2/24')],
      'OpenVPN Wintun': [address('10.14.0.2/24')],
      'OpenVPN TAP-Windows6': [address('10.15.0.2/24')],
      'Local Area Connection (wintun)': [address('10.16.0.2/24')],
      'WireGuard Tunnel': [address('10.17.0.2/24')],
      'ZeroTier One [8056c2e21c000001]': [address('10.18.0.2/24')],
      'Corp VPN': [address('10.19.0.2/24')],
      bridge100: [address('192.168.64.1/24')],
      docker0: [address('172.17.0.1/16')],
      'br-3f2a': [address('172.18.0.1/16')],
      veth1a2b: [address('172.19.0.1/16')],
      'vEthernet (WSL)': [address('172.20.0.1/20')],
      'vEthernet (WSL (Hyper-V firewall))': [address('172.29.176.1/20')],
      'vEthernet (Default Switch)': [address('172.30.0.1/20')],
      vnic0: [address('10.211.55.2/24')],
      podman0: [address('10.88.0.1/16')],
      'cni-podman0': [address('10.89.0.1/16')],
      lxdbr0: [address('10.90.0.1/24')],
      incusbr0: [address('10.91.0.1/24')],
      'VirtualBox Host-Only Network': [address('192.168.57.1/24')],
      'VMware Network Adapter VMnet8': [address('192.168.101.1/24')],
      vmnet8: [address('192.168.100.1/24')],
      vboxnet0: [address('192.168.56.1/24')],
      virbr0: [address('192.168.122.1/24')],
    });
    expect(classified.map(({ id, label, kind }) => [id, label, kind])).toEqual([
      ['utun4', 'Tailscale', 'vpn'],
      ['en9', 'Tailscale', 'vpn'],
      ['en7', 'Local network', 'lan'],
      ['utun7', 'VPN', 'vpn'],
      ['wg0', 'VPN', 'vpn'],
      ['tun0', 'VPN', 'vpn'],
      ['ppp0', 'VPN', 'vpn'],
      ['ipsec0', 'VPN', 'vpn'],
      ['tap0', 'VPN', 'vpn'],
      ['ztabcdef12', 'VPN', 'vpn'],
      ['nordlynx', 'VPN', 'vpn'],
      ['proton0', 'VPN', 'vpn'],
      ['OpenVPN Wintun', 'VPN', 'vpn'],
      ['OpenVPN TAP-Windows6', 'VPN', 'vpn'],
      ['Local Area Connection (wintun)', 'VPN', 'vpn'],
      ['WireGuard Tunnel', 'VPN', 'vpn'],
      ['ZeroTier One [8056c2e21c000001]', 'VPN', 'vpn'],
      ['Corp VPN', 'VPN', 'vpn'],
      ['bridge100', 'Virtual network', 'virtual'],
      ['docker0', 'Virtual network', 'virtual'],
      ['br-3f2a', 'Virtual network', 'virtual'],
      ['veth1a2b', 'Virtual network', 'virtual'],
      ['vEthernet (WSL)', 'Virtual network', 'virtual'],
      ['vEthernet (WSL (Hyper-V firewall))', 'Virtual network', 'virtual'],
      ['vEthernet (Default Switch)', 'Virtual network', 'virtual'],
      ['vnic0', 'Virtual network', 'virtual'],
      ['podman0', 'Virtual network', 'virtual'],
      ['cni-podman0', 'Virtual network', 'virtual'],
      ['lxdbr0', 'Virtual network', 'virtual'],
      ['incusbr0', 'Virtual network', 'virtual'],
      ['VirtualBox Host-Only Network', 'Virtual network', 'virtual'],
      ['VMware Network Adapter VMnet8', 'Virtual network', 'virtual'],
      ['vmnet8', 'Virtual network', 'virtual'],
      ['vboxnet0', 'Virtual network', 'virtual'],
      ['virbr0', 'Virtual network', 'virtual'],
    ]);
    expect(classified.find(({ id }) => id === 'wg0')!.prefixes).toEqual(['10.8.0.0/24']);
  });

  it('offers a Tailscale host route as the tailnet range it is drawn from', () => {
    const classified = classifyNetworkInterfaces({
      // macOS: a /32 and the tailnet's own /48.
      utun4: [address('100.101.102.103/32'), address('fd7a:115c:a1e0::4339:e51a/48')],
      // Linux: host routes in both families.
      tailscale0: [address('100.64.0.9/32'), address('fd7a:115c:a1e0::9/128')],
      // A CGNAT address with a real netmask is a network of its own, kept as it is.
      en7: [address('100.64.5.6/24')],
      // A host route outside Tailscale's ranges admits only this machine, as reported.
      wg0: [address('10.8.0.2/32')],
      // Tailscale by name, as Linux and Windows call it, with no IPv6 address.
      Tailscale: [address('100.100.1.2/32')],
      // A CGNAT host route with no Tailscale IPv6 address beside it — another
      // VPN's, or a carrier's — admits only this machine, as reported.
      utun7: [address('100.96.0.2/32')],
    });
    expect(classified.map(({ id, prefixes }) => [id, prefixes])).toEqual([
      ['utun4', ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']],
      ['tailscale0', ['100.64.0.0/10', 'fd7a:115c:a1e0::/48']],
      ['en7', ['100.64.5.0/24']],
      ['wg0', ['10.8.0.2/32']],
      ['Tailscale', ['100.64.0.0/10']],
      ['utun7', ['100.96.0.2/32']],
    ]);
  });
});

describe('listNetworkInterfaces', () => {
  it('reads this machine’s, and offers none where the platform will not list them', () => {
    expect(Array.isArray(listNetworkInterfaces())).toBe(true);

    osProbe.fail = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(listNetworkInterfaces()).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });
});

describe('allowedAddresses', () => {
  const raw = () => ({
    lo0: [address('127.0.0.1/8', true)],
    en0: [address('fe80::1/64'), address('fd65:c3d1:3e82:67d9::5/64'), address('192.168.86.160/24')],
    utun4: [address('100.101.102.103/32')],
  });

  it('names this machine’s addresses inside the allowed networks, IPv4 first, by their network', () => {
    expect(allowedAddresses(['192.168.86.0/24', 'fd65:c3d1:3e82:67d9::/64', '100.64.0.0/10'], raw)).toEqual([
      { address: '192.168.86.160', label: 'Local network' },
      { address: 'fd65:c3d1:3e82:67d9::5', label: 'Local network' },
      { address: '100.101.102.103', label: 'VPN' },
    ]);
    expect(allowedAddresses(['100.64.0.0/10'], raw)).toEqual([{ address: '100.101.102.103', label: 'VPN' }]);
    // Loopback and link-local are never a phone's, whatever is allowed.
    expect(allowedAddresses(['0.0.0.0/0', '::/0'], raw).map((entry) => entry.address)).not.toContain('127.0.0.1');
    expect(allowedAddresses([], raw)).toEqual([]);
  });

  it('offers none where the platform will not list them', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(allowedAddresses(['0.0.0.0/0'], () => { throw new Error('uv_interface_addresses'); })).toEqual([]);
  });
});
