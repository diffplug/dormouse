/**
 * The network policy (`docs/specs/remote-network.md` -> "Policy"): the one
 * setting that decides every connection Dormouse opens on its own. Shared by
 * the host that holds and enforces it and the webview that shows it, so it
 * imports nothing DOM or Node — the types, the shape guards both untrusted
 * edges need, and which levels a build offers. Canonical CIDR math is the
 * host's (`lib/src/host/remote/network-interfaces.ts`).
 */

import type { RelayMode } from '../host/relay-origin';
import { isRecord, isStringArray } from '../lib/is-record';
import { isPathRefusal, type PathRefusal } from './direct/path-refusal';

/** Every level a policy may name, whichever build offers it. */
export const NETWORK_LEVELS = ['nothing', 'local', 'anywhere', 'relay'] as const;

/**
 * `relay` is the UI's "Anywhere, through ‹host›". `anywhere` lets a one-time link reach
 * any network, through Cloudflare STUN (`docs/specs/remote-network.md` ->
 * "Anywhere").
 */
export type NetworkLevel = (typeof NETWORK_LEVELS)[number];

const isLevel = (value: unknown): value is NetworkLevel =>
  (NETWORK_LEVELS as readonly unknown[]).includes(value);

export interface NetworkPolicy {
  level: NetworkLevel;
  /** Canonical CIDRs a phone's direct path must fall within, where {@link holdsToAllowedNetworks}. */
  allowed: string[];
  /** Whether Standalone checks for updates at launch, where the level is not `nothing`. */
  autoUpdate: boolean;
  /**
   * Under `nothing` alone, the level networking was turned off from, so
   * turning it on again — from any window, or an iframe pane's prompt — keeps a
   * phone restriction rather than widening it ({@link networkingTurnedOn}).
   */
  offFrom?: NetworkLevel;
}

const INTERFACE_KINDS = ['lan', 'vpn', 'virtual'] as const;

/** One of this machine's interfaces, as the Allowed networks list offers it. */
export interface NetworkInterfaceInfo {
  /** The OS name, e.g. `en0`, `utun4`. */
  id: string;
  /** What a person calls it, e.g. `Tailscale`. */
  label: string;
  /** `virtual` covers bridge, container, and VM interfaces. */
  kind: (typeof INTERFACE_KINDS)[number];
  /** Canonical CIDRs from the interface's own netmask, both families, link-local left out. */
  prefixes: string[];
}

/** What `networkPolicy` answers and the `network-policy` event carries. */
export interface NetworkPolicyResult {
  policy: NetworkPolicy;
  /** The levels this build offers, in the order the picker lists them. */
  levels: NetworkLevel[];
  interfaces: NetworkInterfaceInfo[];
  /**
   * The last direct-only session the path ended, this service run, until
   * dismissed (`docs/specs/remote-network.md` -> "Local networks"); absent with
   * none.
   */
  refusal?: PathRefusal;
}

/**
 * What allowing a network means for iframe panes, said wherever one is
 * allowed: a page on it is framed on this computer's loopback, beside its own
 * services (`docs/specs/dor-browser.md` -> "Iframe External Origins").
 */
export const ALLOWED_NETWORK_REACH =
  'Pages on an allowed network can reach this computer’s services, so allow only networks you control.';

/** The most CIDRs a policy may allow. */
export const MAX_ALLOWED_NETWORKS = 32;

/**
 * `policy` with `cidrs` added to its allowed networks, each once, the level
 * left alone; `null` when none is new. Throws what the panel shows past
 * {@link MAX_ALLOWED_NETWORKS}.
 */
export function withAllowedNetworks(policy: NetworkPolicy, cidrs: readonly string[]): NetworkPolicy | null {
  const missing = [...new Set(cidrs)].filter((cidr) => !policy.allowed.includes(cidr));
  if (missing.length === 0) return null;
  if (policy.allowed.length + missing.length > MAX_ALLOWED_NETWORKS) {
    throw new Error(`At most ${MAX_ALLOWED_NETWORKS} networks can be allowed. Remove one first.`);
  }
  return { ...policy, allowed: [...policy.allowed, ...missing] };
}

/** The policy that opens nothing: a new install's, and what an unreadable record reads as. */
export function nothingPolicy(): NetworkPolicy {
  return { level: 'nothing', allowed: [], autoUpdate: false };
}

/**
 * The levels a build offers: a Hosted build's `local` and `anywhere`, or a
 * self-host build's `relay`. The service refuses any other.
 */
export function levelsFor(mode: RelayMode): NetworkLevel[] {
  return mode === 'self-host' ? ['nothing', 'relay'] : ['nothing', 'local', 'anywhere'];
}

/**
 * The level turning networking on chooses from the build's `levels`: Anywhere
 * in a Hosted build, phones on any network until the user restricts them, and
 * a self-host build's one level. Settings shows the levels as one networking
 * switch and, where Local networks is offered, a phone restriction.
 */
export function networkingOnLevel(levels: readonly NetworkLevel[]): NetworkLevel {
  return levels.includes('anywhere') ? 'anywhere' : 'relay';
}

/** The level turning networking on goes to: the one it was turned off from, where still offered. */
export function levelWhenOn(policy: NetworkPolicy, levels: readonly NetworkLevel[]): NetworkLevel {
  const { offFrom } = policy;
  return offFrom && offFrom !== 'nothing' && levels.includes(offFrom) ? offFrom : networkingOnLevel(levels);
}

/** `policy` with networking off, remembering the level it was on at. */
export function networkingTurnedOff(policy: NetworkPolicy): NetworkPolicy {
  if (policy.level === 'nothing') return policy;
  return { level: 'nothing', allowed: policy.allowed, autoUpdate: policy.autoUpdate, offFrom: policy.level };
}

/** `policy` with networking on, at {@link levelWhenOn}. */
export function networkingTurnedOn(policy: NetworkPolicy, levels: readonly NetworkLevel[]): NetworkPolicy {
  if (policy.level !== 'nothing') return policy;
  return { level: levelWhenOn(policy, levels), allowed: policy.allowed, autoUpdate: policy.autoUpdate };
}

/**
 * The allowed networks as iframe previews and pushed pages read them: none
 * while networking is off, the list itself kept for when it is turned on
 * (`docs/specs/remote-network.md` -> "Policy").
 */
export function activeAllowedNetworks(policy: NetworkPolicy): readonly string[] {
  return policy.level === 'nothing' ? [] : policy.allowed;
}

/**
 * Whether `level` runs the persistent Burrow — the relay socket and everything
 * that needs it: every level but `nothing`. **`nothing` holds an enrollment
 * without running it** (`docs/specs/remote-network.md` → "Policy"); each other
 * level has its path rule for a paired phone's session — `relay` and
 * `anywhere` may relay it, Local networks holds it to the direct path.
 */
export function runsBurrow(level: NetworkLevel): boolean {
  return level !== 'nothing';
}

/**
 * Whether `policy` lets a one-time link open: Anywhere, or Local networks with
 * at least one network allowed, since a phone's direct path must fall within
 * one there (`docs/specs/remote-network.md` → "Local networks").
 */
export function opensOneTimeLinks(policy: NetworkPolicy): boolean {
  if (holdsToAllowedNetworks(policy.level)) return policy.allowed.length > 0;
  return policy.level === 'anywhere';
}

/**
 * Whether a phone's direct path under `level` must fall within the policy's
 * `allowed` networks: Local networks alone (`docs/specs/remote-network.md` →
 * "Local networks"). Every other level keeps `allowed` and holds no path to it.
 */
export function holdsToAllowedNetworks(level: NetworkLevel): boolean {
  return level === 'local';
}

/**
 * Whether a phone on a one-time link under `policy` may be on any network: a
 * link opens and no path is held to the allowed networks — Anywhere alone.
 */
export function phoneOnAnyNetwork(policy: NetworkPolicy): boolean {
  return opensOneTimeLinks(policy) && !holdsToAllowedNetworks(policy.level);
}

/**
 * Whether the Burrow's direct peers gather through Cloudflare STUN under
 * `level`, which shows Cloudflare this computer's public address: Anywhere
 * alone (`docs/specs/remote-network.md` → "Anywhere").
 */
export function burrowUsesStun(level: NetworkLevel): boolean {
  return level === 'anywhere';
}

/** Whether Standalone checks for updates at launch under `policy` (`docs/specs/remote-network.md` → "Updates"). */
export function checksForUpdates(policy: NetworkPolicy): boolean {
  return policy.level !== 'nothing' && policy.autoUpdate;
}

/** What `networkPolicy` answers, for a build of `mode`. */
export function networkPolicyResult(
  policy: NetworkPolicy,
  mode: RelayMode,
  interfaces: NetworkInterfaceInfo[],
  refusal: PathRefusal | null = null,
): NetworkPolicyResult {
  return { policy, levels: levelsFor(mode), interfaces, ...(refusal ? { refusal } : {}) };
}

/**
 * `value` as a fresh policy if it is one exactly — its three keys, plus
 * `offFrom` (a level other than `nothing`) under `nothing` alone, and no
 * others; a known level; at most {@link MAX_ALLOWED_NETWORKS} strings — else
 * `null`. Whether each string is a canonical CIDR, and whether this build
 * offers the level, are the service's checks.
 */
export function parseNetworkPolicy(value: unknown): NetworkPolicy | null {
  if (!isRecord(value)) return null;
  const { level, allowed, autoUpdate, offFrom } = value;
  const keys = Object.keys(value).length;
  if (!isLevel(level) || !isStringArray(allowed) || allowed.length > MAX_ALLOWED_NETWORKS) return null;
  if (typeof autoUpdate !== 'boolean') return null;
  const policy = { level, allowed: [...allowed], autoUpdate };
  if (!('offFrom' in value)) return keys === 3 ? policy : null;
  return keys === 4 && level === 'nothing' && isLevel(offFrom) && offFrom !== 'nothing' ? { ...policy, offFrom } : null;
}

/**
 * A stored record as a store answers it: `null` when there is none, and
 * **Nothing when there is one that is not a policy**, `null` included — a
 * damaged record must never open a connection the user may have turned off.
 */
export function storedNetworkPolicy(value: unknown): NetworkPolicy | null {
  if (value === undefined) return null;
  return parseNetworkPolicy(value) ?? nothingPolicy();
}

function isNetworkInterfaceInfo(value: unknown): value is NetworkInterfaceInfo {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    (INTERFACE_KINDS as readonly unknown[]).includes(value.kind) &&
    isStringArray(value.prefixes)
  );
}

/** Whether `value` is a {@link NetworkPolicyResult} a Settings panel can render. */
export function isNetworkPolicyResult(value: unknown): value is NetworkPolicyResult {
  return (
    isRecord(value) &&
    parseNetworkPolicy(value.policy) !== null &&
    Array.isArray(value.levels) &&
    value.levels.every(isLevel) &&
    Array.isArray(value.interfaces) &&
    value.interfaces.every(isNetworkInterfaceInfo) &&
    (value.refusal === undefined || isPathRefusal(value.refusal))
  );
}
