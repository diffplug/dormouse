/**
 * The host's half of the network policy's address math
 * (`docs/specs/remote-network.md` -> "Policy"): canonical CIDRs, whether an
 * address falls inside some of them, and this machine's interfaces as the
 * Allowed networks list offers them. Node-only; the shapes are
 * `lib/src/remote/network-policy.ts`'s.
 */

import { BlockList, isIP } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo as OsAddress } from 'node:os';
import { ipv6Groups, serializeIpv6 } from '../../lib/ip-literal';
import type { NetworkInterfaceInfo } from '../../remote/network-policy';

interface Cidr {
  family: 'ipv4' | 'ipv6';
  /** The network address, masked to `prefix` and spelled canonically. */
  network: string;
  prefix: number;
}

/**
 * An IP literal's one spelling — IPv4 as a dotted quad, IPv6 as
 * {@link serializeIpv6} writes it — or `null` for a name or a zoned address.
 */
export function canonicalAddress(address: string): string | null {
  if (address.includes('%')) return null;
  const family = isIP(address);
  return family === 4 ? address : family === 6 ? serializeIpv6(address) : null;
}

/** Zero every bit past `prefix` in big-endian `units` of `width` bits each. */
function mask(units: number[], width: number, prefix: number): number[] {
  return units.map((unit, index) => {
    const kept = Math.min(width, Math.max(0, prefix - index * width));
    return kept === 0 ? 0 : unit & ~((1 << (width - kept)) - 1);
  });
}

function parseCidr(text: string): Cidr | null {
  const slash = text.indexOf('/');
  const address = text.slice(0, slash);
  const prefixText = text.slice(slash + 1);
  if (slash < 0 || !/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = Number(prefixText);
  // `isIP` accepts a zone (`fe80::1%en0`), which names an interface, not a range.
  if (address.includes('%')) return null;
  const family = isIP(address);
  if (family === 4 && prefix <= 32) {
    const octets = mask(address.split('.').map(Number), 8, prefix);
    return { family: 'ipv4', network: octets.join('.'), prefix };
  }
  const serialized = family === 6 && prefix <= 128 ? serializeIpv6(address) : null;
  if (serialized === null) return null;
  const groups = mask(ipv6Groups(serialized), 16, prefix);
  const network = serializeIpv6(groups.map((group) => group.toString(16)).join(':'));
  return network === null ? null : { family: 'ipv6', network, prefix };
}

/**
 * The canonical spelling of a CIDR — its network address masked to the prefix,
 * IPv6 as RFC 5952 writes it — or `null` for anything that is not one. The
 * policy stores only canonical CIDRs, so a CIDR is canonical when this returns
 * it unchanged.
 */
export function canonicalCidr(text: string): string | null {
  const cidr = parseCidr(text);
  return cidr && `${cidr.network}/${cidr.prefix}`;
}

/**
 * One `BlockList` per family. Node's `BlockList` matches an IPv4 address
 * against an IPv6 subnet covering `::ffff:0:0/96`, even when asked to check
 * it as `'ipv4'`, so one list holding both families would let `::/0` (or any
 * IPv6 range over the mapped block) admit every IPv4 address.
 */
function blockListsOf(cidrs: readonly string[]): { ipv4: BlockList; ipv6: BlockList } {
  const lists = { ipv4: new BlockList(), ipv6: new BlockList() };
  for (const text of cidrs) {
    const cidr = parseCidr(text);
    if (cidr) lists[cidr.family].addSubnet(cidr.network, cidr.prefix, cidr.family);
  }
  return lists;
}

/** The dotted quad an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) carries, or `null`. */
function mappedIpv4(address: string): string | null {
  const serialized = serializeIpv6(address);
  if (serialized === null) return null;
  const groups = ipv6Groups(serialized);
  if (groups.slice(0, 5).some((group) => group !== 0) || groups[5] !== 0xffff) return null;
  return [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff].join('.');
}

/**
 * Whether an address is an IP literal inside one of `cidrs`, which are parsed
 * once for every address tested. A hostname, an mDNS name, or a zoned address
 * is in none; a CIDR that does not parse matches nothing. Each family is
 * checked only against its own ranges, and an IPv4-mapped IPv6 address is
 * checked as the IPv4 address it carries, so an IPv6 range never admits IPv4.
 */
export function allowedAddressTest(cidrs: readonly string[]): (address: string) => boolean {
  const lists = blockListsOf(cidrs);
  return (address) => {
    const family = isIP(address);
    if (family === 0 || address.includes('%')) return false;
    if (family === 4) return lists.ipv4.check(address, 'ipv4');
    const ipv4 = mappedIpv4(address);
    return ipv4 === null ? lists.ipv6.check(address, 'ipv6') : lists.ipv4.check(ipv4, 'ipv4');
  };
}

/**
 * VPN and overlay interfaces: by their device names on macOS and Linux (L2TP's
 * `ppp`, IKEv2's `ipsec`, TAP, ZeroTier's `zt`, NordVPN's `nordlynx`, Proton's
 * `proton`), and anywhere in a Windows connection name, which the client or
 * the tunnel chooses (OpenVPN's Wintun and TAP adapters, a WireGuard tunnel,
 * ZeroTier One). A client Windows names like any Ethernet adapter still reads
 * as a local network: only the label depends on this, never what is allowed.
 */
const VPN_NAME = /^(utun|tun|wg|tailscale|ppp|ipsec|tap|zt|nordlynx|proton)|wireguard|openvpn|wintun|zerotier|vpn/i;
/**
 * Bridge, container, and VM interfaces: macOS's vmnet bridges (UTM, Parallels,
 * Apple's Virtualization), Parallels' older `vnic`, Linux's Docker, Podman,
 * LXD, Incus and libvirt bridges and veth pairs, and Windows' adapters by their
 * connection names — `veth` also covers Hyper-V's and WSL's `vEthernet (…)`.
 */
const VIRTUAL_NAME =
  /^(bridge|docker|vmnet|vboxnet|veth|br-|virbr|vnic|podman|cni-podman|lxdbr|incusbr|VirtualBox Host-Only|VMware Network Adapter)/i;
/** Tailscale's two ranges, the ones its host routes widen to. */
const TAILNET_RANGES = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'].map((range) => ({
  range,
  contains: allowedAddressTest([range]),
}));
const tailnetRangeOf = (address: string) => TAILNET_RANGES.find(({ contains }) => contains(address));
/**
 * Tailscale's own IPv6 range, which marks its interface whatever the OS named
 * it. Its IPv4 range is CGNAT's, which a carrier or another VPN draws from too.
 */
const isTailnetV6 = TAILNET_RANGES[1]!.contains;
const TAILSCALE_NAME = /^tailscale/i;
/**
 * The ranges a network a person runs draws from: RFC 1918, the shared address
 * space carriers and Tailscale draw from (RFC 6598), and IPv6 unique local
 * addresses (RFC 4193). Anything else that is not this machine is public, or
 * refused as link-local or metadata before anyone asks.
 */
export const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', 'fc00::/7'];
/** Whether an IP literal is in {@link PRIVATE_RANGES}, an IPv4-mapped one read as its IPv4 address. */
export const isPrivateAddress = allowedAddressTest(PRIVATE_RANGES);

/**
 * Link-local in either family: IPv6's on every interface, and IPv4's
 * self-assigned address where no network answered — neither a network a phone
 * joins.
 */
const isLinkLocal = allowedAddressTest(['fe80::/10', '169.254.0.0/16']);

/**
 * Whether one `os.networkInterfaces()` address is one this machine offers a
 * phone: neither loopback nor otherwise internal, nor link-local.
 */
export function isOfferedAddress(entry: OsAddress): boolean {
  return !entry.internal && !isLinkLocal(entry.address);
}

/**
 * The network one address offers: its own prefix, or — for an address of a
 * Tailscale interface reported as a host route, which admits no other device —
 * the tailnet range it is drawn from (`docs/specs/remote-network.md` -> "Policy").
 */
function offeredPrefix(entry: OsAddress, tailnet: boolean): string | null {
  const canonical = entry.cidr === null ? null : canonicalCidr(entry.cidr);
  // By the address, never `family`, which Node 18.0–18.3 reported as a number.
  const hostRoute = canonical?.endsWith(isIP(entry.address) === 4 ? '/32' : '/128');
  return (tailnet && hostRoute && tailnetRangeOf(entry.address)?.range) || canonical;
}

const LABELS: Record<NetworkInterfaceInfo['kind'], string> = {
  lan: 'Local network',
  vpn: 'VPN',
  virtual: 'Virtual network',
};

/**
 * `os.networkInterfaces()` as the Allowed networks list offers it: loopback and
 * other internal interfaces left out, each address's own netmask as a canonical
 * prefix ({@link offeredPrefix}), link-local left out, and an interface with
 * no prefix left dropped.
 */
export function classifyNetworkInterfaces(
  raw: NodeJS.Dict<OsAddress[]>,
): NetworkInterfaceInfo[] {
  const interfaces: NetworkInterfaceInfo[] = [];
  for (const { id, offered, tailscale, kind, label } of offeredInterfaces(raw)) {
    const prefixes = new Set<string>();
    for (const entry of offered) {
      const prefix = offeredPrefix(entry, tailscale);
      if (prefix) prefixes.add(prefix);
    }
    if (prefixes.size === 0) continue;
    interfaces.push({ id, label, kind, prefixes: [...prefixes] });
  }
  return interfaces;
}

/** Each interface's offered addresses, and what kind of network it is. */
function offeredInterfaces(raw: NodeJS.Dict<OsAddress[]>) {
  return Object.entries(raw).map(([id, addresses]) => {
    const offered = (addresses ?? []).filter(isOfferedAddress);
    const tailscale = TAILSCALE_NAME.test(id) || offered.some((entry) => isTailnetV6(entry.address));
    const kind: NetworkInterfaceInfo['kind'] = tailscale || VPN_NAME.test(id) ? 'vpn' : VIRTUAL_NAME.test(id) ? 'virtual' : 'lan';
    return { id, offered, tailscale, kind, label: tailscale ? 'Tailscale' : LABELS[kind] };
  });
}

/** An address of this machine a phone on one of the allowed networks can reach, and its network's name. */
export interface AllowedAddress {
  address: string;
  label: string;
}

/**
 * This machine's offered addresses inside `allowed`, in interface order, IPv4
 * before IPv6 within each. **Never throws**, like {@link listNetworkInterfaces}.
 */
export function allowedAddresses(
  allowed: readonly string[],
  raw: () => NodeJS.Dict<OsAddress[]> = networkInterfaces,
): AllowedAddress[] {
  const test = allowedAddressTest(allowed);
  try {
    return offeredInterfaces(raw()).flatMap(({ offered, label }) => offered
      .filter((entry) => test(entry.address))
      .sort((a, b) => isIP(a.address) - isIP(b.address))
      .map((entry) => ({ address: entry.address, label })));
  } catch (error) {
    console.warn('[burrow] could not list network interfaces', error);
    return [];
  }
}

/**
 * This machine's interfaces, now. **Never throws**: a platform that will not
 * list them offers none, and `networkPolicy` still answers.
 */
export function listNetworkInterfaces(): NetworkInterfaceInfo[] {
  try {
    return classifyNetworkInterfaces(networkInterfaces());
  } catch (error) {
    console.warn('[burrow] could not list network interfaces', error);
    return [];
  }
}
