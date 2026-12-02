# Relay (selfhost) and Burrow service — Rationale

> Informative companion to [relay.md](relay.md): the evidence, measurements, and dead-approach history behind its rules, keyed by that spec's headings (AGENTS.md → "What, not why"). Nothing here is normative — every rule it explains is stated in the spec.

## Guardrails

**Why the pruning matters.** Transient state is cheap to mint: `POST /api/signin/begin` needs no auth, and a `connect` frame needs only a session — not a pairing — yet issues a challenge in the Burrow process on the user's laptop. Unpruned, single-use/TTL stores grow from traffic nobody had to earn authority to send, on laptop as on the Relay.

**Why the presence-nonce cap is per session.** A presence nonce is minted *before* its WebAuthn prompt, so it waits out human latency; under a global cap, any other session's flood evicted it mid-prompt and failed every pairing and connection ceremony for as long as the flood ran.

## Configuration

**Loopback-lint scope.** The lint covers browser-reachable proxies whose loopback literal appears in source; the Relay binds from `DORMOUSE_BIND_HOST`, never a literal, so the spec's containment argument covers what text matching cannot.

**Why `burrows.json` existence closes bootstrap.** Its first atomic write commits the first enrollment. Row count would reopen bootstrap after documented revocation removes the last row; a separate marker would duplicate the transition.

**Why a relative path is a `ConfigError`.** `DORMOUSE_RUNTIME_FILE` and `DORMOUSE_ENROLL_TOKEN_FILE` come from the installer's `run-relay` wrapper, which a service manager launches with a working directory that is not the installer's — a relative value lands where neither side can predict. The same drift is why `DORMOUSE_POCKET_DIR` resolves from the compiled Relay's own location: a service manager could otherwise change what is served.

**Why the installer files stay outside the state dir.** The runtime file is runtime truth about one process — pid, port, release — and the enrollment offer a 24-hour credential unlinked on redemption: neither is durable state a backup should capture and a restore replay. Refusing them there at config time keeps `relay/src/` free of any write to the state directory outside `writeAtomic`, whatever an operator sets.

**Why a blank `PORT` is not zero.** `Number('')` is 0, which asks the OS for an ephemeral port and moves the Relay out from under whatever proxy is pointed at it — the same reason an explicit `PORT=0` is refused.

**Why only the exact string `true` turns user verification on.** Enabling it without UV-capable authenticators locks the account out of its own Relay: the cost of reading a misspelling as on.

**Why the origin is normalized rather than compared as typed.** A trailing slash reads as correct in an `.env` file and then fails every compare it reaches, unless every compare site re-parses it first.

## State files

**What an unguarded row costs.** A `burrows.json` row with a null `burrowToken` makes `findByToken`'s digest compare throw, and that lookup runs on every relay upgrade and every push route — so one typo during the *documented* hand-edit revocation becomes a 500 on `/ws/burrow` and on every push endpoint until the file is repaired; dropping the row degrades exactly one burrow's access instead.

**Where `0600` earns its place, and where it does not.** It matters on a multi-user unix host: home-directory permissions vary by distro, so without an explicit mode whether a second local account can read `burrows.json` depends on which distro the selfhoster picked. It buys nothing where file modes are not the mechanism — Windows, a container, a database-backed deployment.

**Why `burrowId` has one pinned shape.** Every `e2e` envelope routes on it and the QR fragment carries it at a fixed width: another shape is a Burrow the relay admits, no Client can address, and whose codes no phone can parse — un-enrolled is what the person hand-editing the file was reaching for.

**Why a fresh `deliveryId` cannot close the endpoint gap.** Linking a new delivery id to its scope's previous address would take cross-Burrow device identity on the Relay, which the model does not have; until the push service 404/410s them, the stale rows are the price.

**Why the subscription store gets per-field bounds and row caps.** Every push route re-parses the whole file, so unchecked growth is paid on every request, and only the Burrow's minting, not its ACL, stands behind a new row: a phone revoked on the Burrow keeps an id that still verifies. An evicted Client reads as un-registered and repairs by pressing Enable, the recovery a dropped row already has.

## WebAuthn without a WebAuthn library

**Two facts made the dependency unnecessary.** The browser hands the new credential's public key back as SPKI DER, and `remote-lib-common` already carried a full assertion verifier — written for the Burrow — that works against an SPKI key. Nothing was left for a library to do.

**Why the challenge issuers are capped as well as swept.** The mint is unauthenticated (Guardrails), so expiry alone lets the map plateau at request-rate × TTL rather than at a bound the process chose. A burst evicts mostly abandoned challenges of its own making and the ceremony that loses one retries; a sustained flood evicts a real one before its passkey prompt is answered. Single use is untouched either way.

## HTTP API

**Why the body bound runs before the credential gate.** Those routes must read the body to find its credential, so an unbounded reader would let a public caller make the process buffer arbitrary input before proving anything.

**What three route answers are protecting.** `POST /api/setup/retire` exists so a QR a phone scanned but will not register with cannot stay redeemable in a photograph. `/api/burrow/enroll` checks its `MAX_ENROLLED_BURROWS` cap after the credential so a caller that proved nothing cannot learn the Relay is full. `/api/push/subscribe` 404s an unknown `burrowId` so no subscription row strands where no Burrow can read or prune it.

**Why the enroll origin check runs ahead of the credential, unlike the cap.** Its answer is the Relay's own origin, which every page it serves already names, where the cap would tell a caller that proved nothing how full the Relay is. Checked first, it also refuses before the first password enrollment takes the installer's offer with it, and a Burrow built for another Relay learns what to fix even through a mistyped password (review, 2026-09).

**Why only Burrow enrollment pays the failure delay.** A delay retains a request. The setup password route is protected by the process-global admission bucket, so its retained work is bounded. Setup, Burrow, and session tokens are random bearer capabilities with no plausible online search; delaying their rejection buys public traffic held connections without protecting a human secret.

## Setup tokens and the pairing QR

**Why the enroll credential is counted by presence, not tried in turn.** Trying the password and then the enroll token — or the reverse — would let a spent token fall through to the other credential, turning a one-shot offer into a second guess at the password.

**Why the localhost exception is a list, not a rule.** Each of `localhost`, `127.0.0.1` and `[::1]` is a secure context by the platform's own rule, but that rule is broader than these three; admitting exactly them parses the documented `http://localhost:3000` dev loop with nothing wider along for the ride.

## Web Push

**Why the log carries the service's reason body.** A status alone does not separate a bad subject from a bad key from a bad payload, and the service's own explanation is visible nowhere else — the route answers 200 either way and the Burrow sees only a `failed` count.

**Why only a minted id registers.** A session proves an account, not a phone, so ids a caller chose for itself would let any signed-in session fill a Burrow's cap and evict its paired phones' rows. The tag is the one proof of pairing the Relay can check without the ACL, which stays on the Burrow.

**Why delivery owns the request instead of `web-push`.** A sender that re-parses the endpoint string can disagree with the check about its host: `web-push` 3.x used Node's legacy `url.parse`, which ends a host at characters WHATWG keeps in it, so a check on one parse and a connection on the other could name different hosts, and an IP literal skips the agent's DNS guard (`web-push` 4.0 parses with WHATWG `new URL`, checked 2026-11). Building only the body and headers with `web-push` and connecting to the URL the check returned makes the two agree by construction; refusing every non-canonical endpoint keeps any other reader of the stored string agreeing too.

**The outer deadline protects delivery waiting, not the socket.** The sender takes no `AbortSignal`: a request that loses the race keeps running under its own inactivity timeout. The route-level deadline stops a wedged push service from holding the handler open while successive alarms stack sends behind it, and catches what socket inactivity cannot — trickled bytes or a stall mid-handshake reset that timer forever. Every send in a fan-out starts at once, so one wall-clock bound covers delivery waiting at any device count; state reads and pruning writes remain outside it.

**Why a stale-VAPID row is hidden rather than reported.** Such an endpoint cannot receive a send signed by the current key, so listing it would let the Burrow name and retry an unreachable device; omitting it surfaces Pocket's re-registration action instead.

**A loopback VAPID subject: measured, not guessed.** Apple answers `403 {"reason":"BadJwtToken"}` — verified against `web.push.apple.com` (2026-08) for `mailto:admin@localhost` and `https://localhost:3000`, while `mailto:admin@example.com` and an ordinary https origin were accepted; the rule is loopback specifically, not reachability of the contact. `web-push` warns only about the https form, at send time, and nothing at all about `mailto:` at `localhost`. The previous default, `mailto:admin@localhost`, let a Relay boot clean, answer 200 on send, and deliver to no iPhone — the one platform the feature targets.

## Routing

**Why a bound on what a socket holds unsent.** `ws` never refuses a send: a peer that stops reading — a phone whose page iOS suspended mid-burst, a laptop asleep on a half-open socket — leaves everything sent to it in the Relay's memory until the heartbeat closes it 90 to 120 s later. Measured on the self-host Relay with a Client that stopped reading its TCP socket (`ws` 8.22, Node 24.22, 2026-11): at 1 MB/s it held 18.0 MiB after 20 s, and at 18.6 MB/s 186 MiB after 10 s with RSS up 306 MiB, linear until the heartbeat; with the bound, 4.0 MiB at either rate. The direct path's sender bound is reused because both hold the same terminal stream for a peer not draining it. Closing costs the phone a reconnect, which it pays on any dropped socket. A Workers WebSocket has no `bufferedAmount` (workerd 1.20261104.1 lists none, and a Durable Object's send into a peer that reads nothing returns at once, 25 MiB in 3 ms, with no error), so Hosted's room cannot apply it without counting what it sends, which tells it nothing about what the peer read.

**Why the Burrow cannot lean on the Relay's shape guard.** Trusting the relay's own `isE2eClientFrame` would take a relay-supplied object on faith where that is least acceptable: the routing values it uses as map keys, and the ciphertext it is about to spend WebCrypto on. The relay's copy keeps a bad frame off the wire; the Burrow's exists because the model does not trust the relay.

## Relay origin

**Why one origin rather than an allowlist.** The retired `DORMOUSE_REMOTE_CONNECT_SRC` default, `https://*.dormouse.sh wss://*.dormouse.sh`, was a wildcard only to leave room for BYOT's per-tenant hosts, which nothing shipped used; any DNS name added under `dormouse.sh` widened what every stock binary would talk to. The Hosted origin was a second baked value (`DORMOUSE_HOSTED_ORIGIN`) that had to agree with the list, or one-time links went dark. One exact origin is both narrower and one fact: a build is Hosted or points at exactly one self-host Relay, and nothing else it reaches in the background is left to configure.

**Why a self-host build reaches nothing of Dormouse's in the background.** A self-hoster runs their own Relay to keep their traffic off infrastructure they do not control. An update check, a rendezvous room, or a voice request would each tell `dormouse.sh` that the machine exists and when it runs, and the updater would do worse: the manifest names the stock binaries, so installing one over a source build replaces its baked origin with Hosted's and silently drops its Relay.

**Why a release build refuses the Hosted flag and a loopback origin.** The flag turns on Hosted behavior — the voice token, the rendezvous — for an origin Dormouse may not operate; that is useful against a local `pnpm dev:hosted` or a PR preview and wrong in anything installed. A loopback `http:` origin in an installed binary points it at whatever listens on that port of the user's own machine.

**Why managed voice speaks at a fixed origin rather than a baked one.** A second baked value would be the drift `DORMOUSE_HOSTED_ORIGIN` was (above): a variable that must agree with the relay origin, or a feature goes dark. Voice has no self-host counterpart, so nothing needs to point it elsewhere; a dev Hosted build on loopback speaks to the real service. It is its own origin, not the relay's, so the Worker holding `ELEVENLABS_API_KEY` serves nothing else.

**Why an enrollment for another origin is kept rather than deleted.** The `burrowToken` in it cannot be re-minted without the setup password, so a user moving between a stock build and a self-host build — or between two dogfood builds — would lose every pairing on each switch. Reading it as none is enough: nothing connects to an origin the build was not baked with.

**The build-time guards.** A lost esbuild `define` compiles fine, surfacing only as a Burrow quietly using the shipped default — Hosted — instead of the self-hoster's Relay: a build that looks correct and has no Relay at all, so `assertRelayOriginBaked` greps the emitted bundle for the value. An origin outside the accepted rule would never match what the runtime composes, and a retired variable left over from older instructions would build a stock Hosted binary without a word, so `resolveRelayOrigin` fails the build on both.

## Burrow side (`lib` + the two Node hosts)

**Why two rapid ACL writes are serialized.** Two pairing approvals in quick succession each write a whole ACL snapshot, the second larger; out of order, the older lands last and erases the device the newer one had just added.

**Why `WS_CLOSE_BURROW_REPLACED` is terminal rather than retried.** Reconnecting on it would evict the newer Burrow, which would reconnect and evict this one, forever; an explicit `reconnect()` breaks the loop.

**Why `removed` and `not-entitled` latch too.** Tested on the Hosted preview (2026-10): a computer removed on the account page had its socket closed 4001, then reconnected with backoff forever, each upgrade refused 401, which the global `WebSocket` reports only as an error event — so Settings still showed it enrolled and reconnecting while every phone's Connect failed as "did not answer". Retrying a token the Relay refuses changes nothing. 4002 is its own code because the fix differs: a plan, not a re-enrollment. Unlike a removal, a plan reverses on its own: a renewal's gap, a fixed card, or a dispute closed in the member's favor would otherwise leave every computer latched until someone at it clicked reconnect, so a `not-entitled` Burrow probes its standing again, after a minute (a renewal gap heals within a minute or two) and then doubling to 30 minutes (a lapsed member's computer costs its Relay two requests an hour). The probe is the only request it makes meanwhile, so a Relay that keeps refusing can cause nothing more.

**Why the probe, and its route.** A machine that starts after its removal never sees the 4001, and a refused upgrade carries no status a `WebSocket` exposes, so only an HTTP request can learn why. `GET /api/push/devices` is the one Burrow-gated read both Relays serve and answer with the gate's refusal; a plain `GET /ws/burrow` would not do, since Hosted answers 426 before it looks the token up. A probe that got no answer spends nothing because a laptop waking before its network would otherwise spend the streak's probe on a timeout and never learn; a 5xx or other status not about the token — a Relay restarting, a proxy's 502 — spends nothing for the same reason; the reconnect backoff already bounds how often it asks.

**Where a bad enrollment record would surface.** A record minted with an `undefined` in its `ConnectionPolicy` fails at no point during enrollment; it fails at the *next* read, where the store rejects it, so the machine silently un-enrolls at the next launch — an app-restart away from the response that caused it. Failing the exchange on the spot names the missing fields instead.

**Why the enrollment request's 10 s timeout is the shorter one.** It runs on the service's lifecycle chain, where every later start/stop command queues behind it, so an enrollment hanging past the webview's own 15 s command budget would replace the real error with a timeout and stall every command queued after it.

**What losing the `burrowToken` costs.** The alternative ordering — stop the running Burrow, then save — strands the machine with no Burrow, a status that says otherwise, and a credential that cannot be re-minted from the same password exchange; the only recovery is a fresh enrollment against the Relay.

## Remote control, in the Settings dialog

**Why the QR panel names the decision that ended a code.** Every outcome — approval, denial, mismatch — spends the invitation and dismisses the modal, so with one attempt and no retry a mismatch would look exactly like a success, the paired-device count being absolute rather than a delta.
