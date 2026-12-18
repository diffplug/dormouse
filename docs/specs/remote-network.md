# Network policy and remote transport

> - See `docs/specs/glossary.md` for Burrow, Client, Relay, and Session vocabulary.
> - Owns the network policy — the one setting that decides every connection Dormouse initiates on its own — the transport each level allows, and Settings → Network, where it is chosen. The host/runtime boundary belongs to `docs/specs/security.md` -> "What is not defended". Authorization belongs to `docs/specs/remote-security-model.md`, the wire to `docs/specs/remote-api.md`, the one-time runtime to `docs/specs/one-time.md`, and the updater to `docs/specs/auto-update.md`.
> - Read `docs/specs/remote-security-model.md` -> "Direct path" first.

## Policy

**The policy is one record, `{ level, allowed, autoUpdate, offFrom? }`, held host-side** in the Burrow state store: `dormouse.burrow.network-policy` in VS Code's `globalState`, and the sidecar's own `network-policy.json` beside `burrow.json`, protected by the credential-directory boundary (`docs/specs/security-remote.md` -> "Credentials at rest"). **Never keep it in `burrow.json`**, which a build from before the policy rewrites without it, letting the default recompute. **Never take it from a Client, Relay, or Hosted response**; the webview reads it with `networkPolicy` and writes it with `setNetworkPolicy`, and the Burrow service is its only writer.

| Level | Offered in | What Dormouse initiates on its own |
|---|---|---|
| `nothing` (networking off) | every build | nothing |
| `local` (networking on, phones only from allowed networks) | Hosted builds | one-time links, the relay socket once enrolled and push through it, managed voice |
| `anywhere` (networking on) | Hosted builds | one-time links to any network, Cloudflare STUN as a phone connects, the relay socket once enrolled and push through it, managed voice |
| `relay` (networking on, through the Relay) | self-host builds | the relay socket, and push through it |

- **A new install starts at Nothing.** **Must save the default at the service's first read, so it never flips**: `relay` where an enrollment for the baked origin exists — an upgraded self-host install — else `nothing` (rationale). A VS Code window with no service reads the default unsaved.
- **A stored level the build does not offer, or a stored record that is not a policy — an unparseable file included — reads as `nothing`**; the first stays on disk, as an enrollment for another origin does.
- **Until the policy is read, the service reads it as `nothing`**; a read that fails leaves the Burrow down, and `setNetworkPolicy` saves over it.
- **Every level but `nothing` runs the persistent Burrow** on an enrollment for the baked origin (`runsBurrow`); under `nothing` it is held and reported — `enrolled`, `connection: 'stopped'`. Each of its sessions hears the goodbye when a policy change stops or restarts it (below).
- **`setNetworkPolicy` takes a policy only exactly**: its three keys, a level the build offers, at most 32 CIDRs, a boolean `autoUpdate`, and under `nothing` alone an `offFrom` level other than `nothing`. **Must save each CIDR in its canonical form** (`canonicalCidr`), refusing one that does not parse or repeats once canonical, and answer what it saved. **Must save before acting**: a save that fails changes nothing.
- **`allowed` is the one list of networks the user trusts, read under every level but `nothing`, which keeps it unread** (`activeAllowedNetworks`; rationale): under `local` it holds a phone's direct path ("Local networks"), and it bounds which pages off this machine the iframe renderer frames (`docs/specs/dor-browser.md` -> "Iframe External Origins"), and it names the addresses a pushed page served here goes to (`docs/specs/dor-browser.md` -> "Push to phone"); a pane webview ignores it (`docs/specs/webview-pane.md` -> "Page boundary").
- **Must end the live one-time link or session with `user-ended`, and rest an ended one, on a change to the level, or a network removed from `allowed` under `local`, and start, stop, or restart the relay socket to match** (`narrowsPaths`); a narrowed policy never leaves an old path exempt. **A network added, the allowed networks under any other level, and `autoUpdate` end nothing**; a live runtime's hold reads an addition (rationale).
- **Every change is a `network-policy` event** carrying what `networkPolicy` answers: the policy, the build's levels, the path refusal held ("Local networks"), and this machine's interfaces with their canonical prefixes, loopback and link-local left out, each `lan`, `vpn`, or `virtual`. **Expand a Tailscale host route only to its matching tailnet range** (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`). Identify Tailscale by `tailscale*` or an address in that IPv6 range. Keep other host routes unchanged (rationale).

**Must enforce the policy at its choke points** — the Burrow service, the managed-voice host, and the updater ("Updates"); **a new outbound path adds one here before it ships** (rationale). What the user clicks, and what their terminals, browser panes, and agents reach, are their own connections. Under `nothing`:

- **The Burrow service's socket factory, fetch, and direct-peer factory refuse at the call while the level is `nothing` or unread, and once the service is disposed**, so a path that forgets its own check still opens nothing. Everything the service opens, the enrollment exchange included, goes through them; the per-command checks below stay, for the error a person reads.
- **The Burrow service never opens the relay socket**, the enrollment held as above, so push, the device list, and setup codes make no request.
- **It refuses `enroll`, `enrollOffer`, and `beginHostedEnrollment` before any request**, the offer file unread, and a change to `nothing` ends a Hosted enrollment awaiting approval.
- **It offers no one-time link**: the resting state is `unavailable` with reason `network-off`, and `oneTimeOpen` is refused, as under `local` with no network allowed.
- **Managed voice asks the service before every speak and approval request** — a VS Code window without one reads the stored policy — refusing them under `nothing`; an awaiting voice approval ends at its next poll.

Source of truth: `lib/src/remote/network-policy.ts`; `BurrowService` in `lib/src/host/remote/service.ts`; `lib/src/host/remote/network-interfaces.ts`; `createManagedVoiceHost` in `lib/src/host/managed-voice-host.ts`.

## Local networks

Under `local` each runtime — a one-time link, or the persistent Burrow — is held to the networks allowed as the service holds them, read at each use; a removal ends it ("Policy").

- **The attempt's UDP socket binds the one allowed address when exactly one is present**: a single interface holds every address in the allowed networks, loopback and link-local aside, and exactly one in its preferred family, IPv4 over IPv6. **Otherwise it listens on every interface** (`docs/specs/remote-security-model.md` -> "Direct path"), and the level restricts the path, not the listener. Chosen per attempt (rationale).
- **Must strip every candidate outside the allowed networks from the Burrow's answer**, and send a default address outside them as `0.0.0.0`. **An answer left with no candidate refuses the attempt.**
- **Must strip the phone's offer the same way before the Burrow applies it**, a hostname, mDNS name, or unreadable candidate included, so its ICE agent sends no check and makes no lookup toward an address the level does not hold. **An offer left with no candidate is still answered**: the phone's checks reach the answer's candidates, and the pair forms peer-reflexive (rationale).
- **Must hand the ICE agent each candidate either strip keeps rebuilt from the fields it read**, its address in one spelling and its extensions dropped; a candidate line in any other spelling is unreadable (`docs/specs/security-remote.md` -> "Direct path"; rationale).
- **Must check the selected candidate pair on the Burrow before its channel reports open**, and again while it is open and `connected` — on every ICE or connection state change, and every `DIRECT_PATH_RECHECK_MS` (rationale): both ends parse as IP addresses, each inside an allowed CIDR of its own family — IPv4-mapped IPv6 read as its IPv4 address, and never matched by an IPv6 range (rationale). **A hostname, an mDNS name, or a pair the stack cannot read refuses**, open or not, and a frame arriving before the open is checked first. **A reading of no pair refuses before the open; once open it is left to the connection's own state** (rationale).
- **Never trust SDP candidates, Hosted-observed addresses, or Client claims** as path evidence; only the Burrow's own ICE agent answers (rationale).
- **A refusal is a violation**: it ends the session `network-not-allowed` (`docs/specs/one-time.md` -> "Burrow runtime"), switched or not.
- **The check gates terminal traffic, not approval** (rationale): an off-network phone holding a link can reach the two-digit prompt and still receives no terminal byte.
- **A paired phone's session is direct-only**, with the one-time rule (`docs/specs/one-time.md` -> "Burrow runtime"): **`BurrowRuntime` makes a session direct-only exactly where the path policy is held**, and says so in its outcome (`directOnly`); the session ends unread on an application message off the Relay, on a refused path, on a given-up attempt, or not direct both ways by `DIRECT_ONLY_DEADLINE_MS` — each with the goodbye.
- **Pocket sends no protocol-v1 on a direct-only session before both directions are direct.** A connect that never gets there ends the session with fixed copy, the path refusal's where the goodbye names the phone's address (below); **the generic copy never says to join a network**. **A Burrow ending meanwhile is that connect's failure alone**, never burrow loss.
- **Never describe the level as proof of proximity** — a range is an address range, which another network can reuse, and a permitted peer can forward.
- **Never enroll Hosted into a customer's tailnet** or mint per-customer hostnames.

**The path refusal: where the path ends a direct-only session a path policy holds — refused, or given up or past the deadline once the phone offered — `EstablishedE2eSession` records a `PathRefusal`**, paired and one-time alike, its end from the first row that applies:

| Condition | `end` | Address |
|---|---|---|
| The policy refused the pair's local end, or this end had no candidate | `local` | this machine's own (`localAddress`) |
| It refused the pair's remote end, whose address is known | `remote` | `observed` |
| The phone's offer carried a public IP outside the allowed networks | `remote` | `reported` |
| It refused the remote end, no address known | `remote` | none |
| Otherwise | none | none |

- **`end: 'local'` names only this machine's own address; `observed` is the only evidence; `reported`, read before the strip, blames nothing** (rationale).
- **The goodbye carries only the phone's address** (`docs/specs/remote-api.md` -> Transport), on the relay before the switch; the phone shows `networkNotAllowedMessage`, **never told the allowed networks, nor that a `reported` address is off them**; no address, or no goodbye, keeps the generic copy.
- **The service holds the latest in memory**, from both runtimes, on `networkPolicy` until `dismissPathRefusal`, **which clears only the refusal held at its arrival**; a one-time ending carries it. The laptop shows `pathRefusalSentence`, **blaming the phone's network only for an `end: 'remote'` that is not `reported`**.

Source of truth: `lib/src/host/remote/local-networks.ts`; `DirectPeer` in `lib/src/remote/direct/direct-peer.ts`; `EstablishedE2eSession` in `lib/src/remote/burrow/established-session.ts`; `PocketClient.connect` in `lib/src/remote/client/pocket-client.ts`.

## Anywhere

Under `anywhere` a one-time link opens with no network allowed, and its attempt carries no path policy: its socket binds every interface, and no pair is refused.

- **Must gather through Cloudflare STUN on the Burrow under Anywhere alone**, else through no ICE server (rationale).
- **Must choose a runtime's STUN and whether it holds a path policy together, from the level it opens or starts under**, and hold both for its life: a change of level ends it ("Policy").
- **Clients Hosted serves must always gather through Cloudflare STUN; Clients a self-host Relay serves, through none.** No policy crosses the wire, and a Client's extra candidates cannot widen Local networks, whose Burrow checks the path (rationale).
- **One Pocket bundle serves both, choosing its factory by deployment**: Hosted's staging writes `deployment.json` beside it, and any other complete answer there (a shell, a 404) reads as self-host. **Never put the file in a Pocket build**; the staging refuses one.
- **Pocket must never build a peer before it knows its deployment**: Connect and pairing await the read, and one that does not complete (a 5xx included) fails them retryably.
- **A paired phone may fall back to relaying through Hosted**: under Anywhere the persistent Burrow holds no path policy, so its sessions are not direct-only.
- **Never TURN** (direct-only: `docs/specs/one-time.md` -> "Burrow runtime"; rationale).
- **Never proxy STUN over an HTTP or WebSocket endpoint**; only STUN on the WebRTC socket observes its mapping.

Source of truth: `lib/src/remote/direct/ice-servers.ts`; `directPeeringFor` in `lib/src/host/remote/direct-peering.ts`; `lib/src/remote/client/browser-direct-peer.ts`; `lib/src/remote/pocket-app/deployment.ts`. Audited at `docs/specs/security-remote.md` -> "Direct path".

## Updates

- **The Standalone updater must check automatically only when the level is not `nothing` and `autoUpdate` is on**, reading the policy at launch; **a read that fails counts as `nothing`**. **Check now** always checks, being a click.
- **Must remind in the Baseboard once the last successful check is 7 days old, and at most once per 7 days**, automatic checks on or off (rationale). Before any check, the clock starts at the first launch. The reminder reads local timestamps and contacts nothing.
- **Never in a self-host build or VS Code**, which have no updater.

The lifecycle is `docs/specs/auto-update.md` → "How it works". Source of truth: `standalone/src/updater.ts`.

## Settings → Network

The Settings dialog's Network topic (`docs/specs/alert.md` -> "Settings dialog") holds the networking switch, its connection list, the phone restriction, and the allowed networks.

- **Renders nothing without a Burrow service**, which holds the policy.
- **Never keep a draft**: every change sends a whole policy through `setNetworkPolicy`, and the panel renders the store's mirror of the answer; a refusal shows where the change was made. **Must make each change from the service's latest answer, one at a time** (`changeNetworkPolicy`).
- **The switches choose among the service's `levels`**: networking off is `nothing`, recording the level it left as `offFrom`; turning it on chooses `offFrom` where the build still offers it, else `anywhere`, or `relay` in a build without it (`levelWhenOn`). **The phone restriction shows wherever `local` is offered**, switching between `local` and `anywhere`; with networking off it is disabled and reads as turning networking on would leave it. **Must turn networking on only through `levelWhenOn`**, Settings and iframe prompts alike (rationale).
- **Every change of level must keep `allowed`**: Local networks allows no network until its switch is turned on (rationale).
- **The connection list states only what is built** (rationale): `connectionsFor` lists every connection the level, this build, and the Burrow's standing open on their own, and nothing else; under `nothing`, none. **An empty list must say that terminals, browser panes, and agents still reach what they open, those Dormouse restores at launch included.**
- **Allowed networks**, editable with networking off too: a switch per interface. **List each allowed range outside fully enabled interfaces with Remove.** **Turning off an interface removes all its ranges**, including any shared with another interface. **Its sentence and the restriction's must say what the list bounds** — phones under `local` alone, iframe previews always — **and that a page on an allowed network can reach this computer's services** (`ALLOWED_NETWORK_REACH`). Under `local`, a held path refusal shows here, with Dismiss.
- **Updates**, in About: a host with `hostOwnsUpdates` (VS Code) names the Marketplace, and a self-host build shows none. Any other build offers the automatic-check switch, disabled and off with networking off, and **only with the platform's `updates` port** (`docs/specs/auto-update.md` -> "Threading") the last successful check and Check now.

Source of truth: `NetworkSettings` and `connectionsFor` in `lib/src/components/NetworkSettings.tsx`; `lib/src/remote/burrow/network-policy-store.ts`.

## Future

**Scope: remote-network** — build in order:

1. **Anywhere on a phone**: **Must measure iOS Safari's offer size and gathering time, and the Burrow with STUN blocked**, before changing a budget.

### Allowed networks

- **Where several addresses are allowed, a per-attempt UDP forwarder may narrow the listener** (rationale): the peer binds loopback, one socket per allowed address relays to it, dropping sources outside the allowed networks, and the answer names those sockets.
