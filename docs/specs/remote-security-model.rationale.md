# Remote Security Model — rationale

> Informative companion to [remote-security-model.md](remote-security-model.md): the evidence, measurements, and dead-approach history behind its rules, keyed by that spec's headings. Nothing here is normative.

## Passkeys

**Why passkey synchronization changes nothing.** iCloud Keychain and Google Password Manager put the same passkey on every device in the user's account, so a credential that granted Burrow access would grant it to all of them at once, and to whoever compromises the account later. What a Burrow authorizes instead never syncs: the per-Burrow Client static never leaves the browser that generated it.

**Why both verifiers must demand the same user-presence level.** Both evaluate the *same* assertion, so a Relay demanding user verification while the Burrow settles for presence leaves the weaker verifier deciding — inverting "the Burrow is the final authority" through a configuration difference rather than an attack. Mirroring the flag into enrollment stops each side reading its own environment.

**Why a raise voids proofs in flight, not only windows.** A proof verified under the weaker demand is still mid-decision across WebCrypto awaits and the local approval modal; letting it finish would authorize under the demand the raise replaced and seed a window it could ride for up to `PRESENCE_WINDOW_MAX_MS`. A pairing whose write has started is past local consent, which Pairing makes final, so it commits; opening no window leaves its next connection proving under the new demand.

## Client statics

The initial restart harness used an experimental envelope without the production AAD binding. Its restart evidence below is primitive-level evidence; the v3 harness uses the production codec and requires a fresh checkpoint. The operator's v3 Home Screen report at 17:17:44 UTC on September 11, 2026 passed with authenticated context and a retained production-format key from 17:14:19 UTC. It detects a new page instance after the requested phone restart, not process termination itself.

On September 11, 2026, an iPhone 15 Pro running Safari 26.6.1 failed X25519 structured cloning and native IndexedDB persistence in both Safari and a Home Screen app, while X25519 agreement and AES key persistence worked. The isolated encrypted-key checkpoint passed after app closure and the requested phone restart, using the same checkpoint created at 07:15:58 UTC. The report proves a new page instance; process termination is operator evidence, not detectable by that page.

The self-host operator explicitly accepted the fallback tradeoff: same-origin malicious JavaScript can decrypt and export the private bytes, so the previous use-only XSS limitation no longer applies to that format. A nonextractable AES key prevents a plain stored-byte copy from including its wrapping secret; it does not protect against code running in the origin. Fresh paired-passkey presence and Burrow approval remain unchanged. Zeroing application buffers is best effort, not a claim about browser-internal or garbage-collected copies.

**Why possession is proven by the handshake rather than by a signature.** The dead approach was an ECDSA P-256 device key signing a Burrow challenge in a separate, domain-separated construction, checked as one term of a decision that also verified an assertion. Noise IK removes the construction entirely: message 1 (`-> e, es, e1, s, ss` in IKhfs) cannot complete unless the initiator holds the private half of the static it encrypted, leaving no second signature scheme to get the domain separation wrong in.

**Why per-Burrow rather than one key per browser.** A single browser key is a cross-Burrow correlator: two Burrows comparing ACLs could tell they were looking at the same phone. Per-Burrow keys cost one `generateKey` at scan time and remove that link. The Burrow side is unchanged either way — it only ever sees one key.

## Burrow Authorization

**Why the read filter is hygiene rather than authorization.** Every field in a persisted record is attacker-choosable by anything that can write the store at all, so length and `burrowId` checks buy nothing against that attacker; what authorizes a record is the local approval that minted it. The filter doubles as the pre-cutover reader: those records carry neither E2E field, so they are dropped rather than migrated, and the phone pairs again.

**Why a delivery id is possession-only, and why that is not anonymity.** The Client-facing push routes have no session-scoped alternative: a session is authenticated to an *account*, and an account may hold several Clients, so a route keyed on the session would let one phone read or delete another's rows; listing one would turn a capability into a directory. What the id buys is access control and nothing else — the Relay still sees which endpoint each id registers, when, and against which Burrow. The shared-endpoint correlation under [Residual metadata](#residual-metadata) is the concrete shape of that.

**Why a delivery id carries a tag.** The Relay must refuse a new push row from a session that is not a paired phone, and holds no ACL to check one against; the `burrowToken` is the one secret it shares with the Burrow. The 128 random bits keep the id unguessable, and the tag keeps it unforgeable without the token.

## Presence proofs

**Why an unbound `begin`, or a `finish` with no nonce, is refused outright.** Either arm answers a challenge that nothing ties to a ceremony — a signature the caller could replay into a pairing or a connection it never participated in. Refusing at the route leaves no code path that mints presence for an unspecified purpose.

**Why the Burrow-side verifier never throws.** Its input is attacker-supplied plaintext, decrypted inside the process that owns every PTY, so an exception escaping it is a denial-of-service surface at best and an unhandled rejection that takes the Burrow down at worst.

**Why a first run costs two authenticator prompts, and every ceremony after it at most one.** The two are distinct facts, each proved to a different party: `navigator.credentials.create` mints the passkey for the Relay, which issues the session token a relay socket needs off that registration (a sign-in would prove the same fact to the same party), and the presence proof proves it to the *Burrow* over that ceremony's own handshake. Two is the floor. Registration cannot double as the Burrow's proof: synced platform passkeys answer attestation `none`, so `create` returns no credential-key signature over any challenge (packed self-attestation would carry one, but cannot be relied on). Nor can the pairing proof come first: it is bound to a handshake hash, which needs a `/ws/client` socket, which needs a session. Collapsing the remaining pair means one party trusting another's attestation of freshness — the substitution "the Burrow is the final authority" forbids. The rejected alternative, a Relay-attested presence window, removes prompts by handing the Relay the ability to mint presence; the Burrow's own [Presence window](#presence-window) removes the later ones without that. Issuing the session at `setup/finish` grants a setup-token holder nothing new: `checkRegistration` verifies no signature, so that holder could already register a key of their own and sign in with it.

**Why there is no app-session signing key beside the bearer token.** A second key would sign requests already carried over TLS to an origin the passkey is bound to, against an attacker who by assumption cannot read that channel — no threat in scope moves. It would also be a long-lived secret in browser storage that authorizes a Relay request with no fresh assertion behind it, where the Client static authorizes nothing without one.

## Presence window

**Why the Burrow holds the window, not the Relay.** The rejected Relay-attested window let the party trusted with nothing vouch for freshness. This one opens only on a proof the Burrow verified, is keyed by a Client static the Relay never sees (IK encrypts it in message 1), and counts only activity the Burrow decrypted, so a compromised Relay can neither open one nor keep one alive. Riding it still takes the static's private half, which IK proves on every connection.

**Why keyed by the Client static, with the proof's identities beside it.** The static is the one identity IK authenticates on every connection, so a window belongs to the browser that held it when the proof verified; keyed by passkey, every other browser paired with that synced passkey would ride it. Keeping the identities the proof verified lets the redeem run the conjunction as a proof would. Nothing marks which record a window was opened under: inside one runtime the ACL changes only at a pairing approval, which re-seeds that static's window, and at a revocation, which closes the window of every static it touched ([Revocation](./remote-security-model.md#revocation)).

**Why the offer is binding.** A redeem that evaluated the window again could refuse an offer the Burrow had just made — a window at its idle edge closes between message 2 and the redeem — and the Client could only cover that with a retry: a second handshake, at the prompt the window was meant to save. Binding leaves one decision, made at message 2. The challenge's 2-minute TTL, under the 5-minute idle bound, limits how stale it can be; a UV raise voids it with the windows it rests on; and the conjunction still runs at the redeem.

**Why five minutes idle and twelve hours in all.** Five minutes sits above the 120 s established-session idle timeout, so a phone backgrounded long enough for its session to be reaped comes back without a prompt, while one put down for longer prompts again. Twelve hours matches `RELAY_SESSION_TTL_MS`: a Client needs a live relay session to connect at all, and the cap bounds how far continuous use can stretch one proof.

**Why keepalives count as activity.** Pocket sends them only while its page is visible, so they track a phone in use, and watching an agent run is use. Separating typed input from automatic messages would add no security: every Client→Burrow message is authenticated by the same static alone, and whoever holds it can send either kind.

**Why a dropped relay socket keeps every window.** Windows are the Burrow's memory of proofs it verified, not relay state, and nothing the Relay does can affect one. Clearing them would turn each laptop sleep or network change into a prompt with no security gained.

## Pairing

**Why the QR carries no Burrow static, no label, and no signature.** A first-time Client holds nothing to check a signature against. The Burrow static is unnecessary for the same reason the invitation key exists: IK proves the responder holds the private half of the *scanned* key, a stronger statement than matching a long-term key the Client has no prior reason to trust. The label names the machine to anyone who glances at a code a camera, a screenshot, and a photograph can all reach; the encrypted outcome delivers it to the one phone that completed the ceremony.

**Why a mint whose keygen straddles a teardown is refused.** `generateKey` is async, so a relay socket can drop between the call and its resolution. Inserting the result would leave a one-use invitation key alive for a socket that no longer exists — a code on screen that nothing can complete, and material outside the disposal path that tears down everything else the socket owned.

**Why the confirmation runs phone-to-Burrow, and why one attempt.** The person is looking at the Burrow, so the Burrow must be the one *checking*: a code the Burrow showed could be read by anyone who can see the screen or a screenshot of it, while a code only the phone shows proves the person holding the phone is the person at the keyboard. Two digits is what a person will actually retype, and the 1-in-100 guess bound evaporates with retries — a hundred attempts against a two-digit secret is not a secret. Spending the invitation on a wrong answer costs a QR re-render.

**Why the pairing label comes from a closed set.** The direction of the code is the control only while the digits the person types come off the phone's screen. The phone chooses the label as well as the digits, and the modal draws the label right above the code input, so a label such as "iPhone · code 58" reads as an instruction and the laptop user types the sender's own digits. A presence proof does not narrow who that is: redeeming a setup QR registers the redeemer's own passkey on the owner's account and signs it in (`setupFinish` in `relay/src/app.ts` and `hosted/server/relay-api.ts`), so whoever redeems a leaked QR first passes the proof — the case the code exists for, since the owner's phone, finding the invitation reserved, shows no code. Pocket only ever sends one of two names, so mapping everything else to "Unknown device" costs an honest phone nothing. A record off disk holds whatever was written there, by hand or by an older build, so the pane strip and the push device list map it again.

**Why every outcome is reported in fixed local copy.** Rendering text a peer supplied would let a hostile Client paint "paired" on a Burrow that denied it, or a hostile relay paint success on a phone whose code never matched — a mismatch made to read as a success in either direction.

**Why an unparseable first control spends the code.** The rejected alternative is a retry, and a retry turns a single-use invitation into an oracle a peer can probe. A peer that cannot produce the one message shape the step expects is either broken or hostile, and in both cases the person at the Burrow is about to be interrupted by a modal.

**Why a resumed handshake re-checks its invitation.** Minting runs off the frame chain and reaps synchronously, so a code can be retired — by TTL, by the cap, or by a lost relay socket — while message 1 is still mid-flight. Reserving it afterwards would announce a state change for an entry that is already gone, which the QR panel would render as a scan that never happened.

## Connection

**Why the proof binds the whole message-2 payload.** Version skew stays harmless with no negotiation. Pocket has always bound whatever message 2 carried, so a Pocket that predates the offer byte still verifies against a Burrow that sends it; a newer Pocket reading a bare 32-byte payload knows that Burrow offers nothing. Only the Burrow needs to know where its challenge ends.

**Why a failure before `Split` gets only a generic outer error.** There is no session to encrypt a denial on: everything before `Split` is handshake state, and any reply would be plaintext the relay can read and a stranger can provoke. A generic outer error ends the ceremony on the Relay's pipe without naming which of the handshake, the challenge, or the ACL was the reason — and without letting a flood of `init` frames buy a reply each.

## One-time connection

**Why the one-time label comes from a closed set.** For pairing's reason (Pairing, above), with no presence proof at all: a one-time request is authorized by holding the link, so its sender can be any client. The page only ever sends one of four coarse names, so mapping everything else to "Phone browser" costs an honest phone nothing.

## Revocation

**Why a revocation acts before it saves, when an approval saves first.** The two fail in opposite directions. An approval that published before a failed save would grant access nothing durable records; a revocation that waited for its save would leave a phone the person just cut off connected for as long as the disk refuses. Acting first fails closed, and the cost of a failed save is a phone that comes back once the service stops — Dormouse quitting, or in VS Code the broker window closing — which the error says. The service holds the revocation over every runtime it starts meanwhile, since a network-policy change restarts one from the store.

**Why neither queue, when the save still takes one.** A store write has no timeout, and a VS Code keychain write can wait on a locked keychain, so a revocation behind one would leave its target connected until that write ended. Only the save needs ordering: the approval that overtook it re-applies it at publish, and the queued save reads the live ACL at its turn.

**Why a stalled write holds the next try, with no deadline.** A store write cannot be cancelled once it runs, and both stores land writes in call order, so a try queued behind a stalled one could land no sooner; one run beside it could let the older land last. A deadline would only answer sooner, at the cost of an approval reported failed whose write then lands, which a restart before the next write would honour. What can stall instead is kept apart: the retry skips the lifecycle chain, and VS Code queues keychain writes apart from `globalState`.

**Why retry, with no tombstone.** A marker in the same store fails with the same write. Without a retry a transient failure was as lasting as a full disk, because the phone's record has gone from the live ACL and nothing else would write it. So the residual is only a save that keeps failing up to the moment the service stops.

**Why a device id is 64 bits of the static, in hex.** The static is a public key and authorizes nothing, but it is long and stable, so it stays in the service; a prefix is short enough to read in a list. A paired phone chooses its own static and could grind one sharing a shorter prefix with another phone's, so that the person revoking one cuts off the other; 64 bits puts that out of reach. Two of one Client's own keys can still share an id, by a birthday search of about 2^32 keys, so an id matching several statics revokes them all: refusing as ambiguous would leave that Client a row Revoke cannot cut off.

**Why the list revokes by Client static, not passkey.** One passkey syncs across every browser of an account, and one phone holds a static per browser identity (a Safari tab and its Home Screen install are two). "Revoke this phone" from a per-browser row cuts off that browser alone; revoking the passkey, which the entry point also takes for a Relay that names a removed credential, cuts off every browser paired with it.

## Access log

**Why one log per machine, and last seen from it.** A one-time connection reaches the terminals with no enrollment, and an enrollment can be cleared and replaced, so a log keyed by `burrowId` would lose exactly the entries "did anyone connect last night" asks about. Keeping last seen in the log rather than the ACL record keeps the authorization record written only by pairing and revocation.

**Why 500 entries, rewritten whole.** Entries come per pairing, connection, attach, and end — a handful per session — so 500 covers weeks of ordinary use in under 100 KB, and rewriting the file atomically per entry keeps it as private and as consistent as the ACL beside it, with no append-only file format to parse.

**Why refusals keep a share of their own.** Everything else takes an approval or a live session to produce, but a refusal takes only a handshake, so with one shared bound a run of them would replace the record of who really connected. A share, not a cap per device, because each attempt can carry a new Client static. Both kinds keep room: a shared log evicting refusals first would leave a long-used machine showing none.

**Why logging waits for a transport message.** Message 1 authenticates the Client static only once the handshake completes, and whoever recorded one can present it again, with no way to read message 2. Decrypting a transport message is the first evidence that the static's holder is on this ceremony. An unfinished handshake is therefore not logged at all rather than logged unattributed: it says nothing about who reached the machine, and would let a Relay write to the log with no keys.

## Push sealing

**Why a push needs a construction of its own.** The Burrow is awake, the phone is asleep, and the Relay holds the envelope until the push service delivers it. Nothing in the Noise session survives that gap, and reconstructing one would mean waking the phone to run a handshake before it could show a notification.

**Why never a Noise `CipherState` and never Noise's HKDF.** A transport state is a shared counter between two live speakers. A phone may receive one push, none, or three, days apart and out of order, so a counter-based state would either desynchronize permanently or tolerate gaps — the property Noise transport refuses. A fresh salt-derived key per message has no ordering to lose, and deriving it outside Noise's own HKDF keeps the push construction from sharing a chaining key with a session it must never affect.

## Burrow bounds

**Why the frame FIFO needs its own bounds.** The handshake token bucket runs inside asynchronous processing; a slow WebCrypto operation previously let the Relay retain unlimited waiting frames in a Promise chain before admission ran. A frame-count cap bounds bookkeeping, and a separate string-length cap bounds ciphertexts and ignored JSON fields. Four million code units accommodates the base64 expansion of a maximum-size fragmented application message. Disconnecting on overflow preserves fail-closed Noise ordering. Keeping one drain across reconnects prevents repeated connection losses from accumulating stalled crypto.

**Why the eight-invitation cap is shared with the Relay's token cap.** The two credentials ride in one QR and die together: an invitation whose setup token has been evicted is a code that cannot register a passkey, and a token whose invitation is gone is a code that cannot pair. One `MAX_TOKENS_PER_BURROW` keeps live-on-one-side and spent-on-the-other from drifting. A human scans one at a time, so eight is far above any real use; what it bounds is a Burrow re-rendering its QR in a loop, or a hostile relay provoking one.

**Why the per-`clientId` maps are capped at all.** Every ceremony frame allocates under a `clientId` the *relay* chooses, and only a `client-gone` — a frame a hostile relay simply never sends — removes one. Unbounded, 5000 frames retain 5000 entries holding relay-chosen strings in the process that owns every PTY, and the service re-serializes its whole pairing queue to the webview on each one, so the traffic is quadratic rather than linear. Anything that can sign in reaches it: a synced or stolen passkey buys only "the ability to ask", which the caps keep from becoming a denial of service.

**Why a pending pairing gets the pairing TTL and a pending connection the challenge TTL.** A pairing is waiting on a human to read and retype two digits, so its deadline is the one a person can meet; a connection is waiting on nothing but software, so it dies with the Burrow challenge it was issued against and buys no extra window.

**Why an eviction is answered, and a refused handshake is not.** Evicting a pending pairing drops something a person may be looking at, so it sends `superseded` and dismisses the modal. A connection `init` that never decrypted, and a frame the token bucket refused, get nothing at all, for the reason under [Connection](#connection).

**Why one entry per relay `clientId`, even for an established session.** A relay that reuses a `clientId` takes down the session it reuses — availability the relay already holds, since it decides what is delivered at all — and the rejected alternative, refusing the promotion, lets the same relay lock a phone *out* instead. Neither reaches authorization; the Client that lost its session recovers on its own idle deadline.

**Why the session cap is checked at promotion rather than at the handshake.** A cap applied earlier would let unauthenticated traffic decide who gets in: anyone who can reach the relay could fill it and lock out the phones that are actually paired.

**Why the first invalid ciphertext destroys the session.** A stream cipher has no resynchronization point: once a nonce is in doubt there is no later frame that can be trusted to re-anchor it, so "skip the bad one and continue" would mean accepting an attacker's choice of where the stream resumes. Tearing down costs the phone one reconnection.

**Why the raw frame is bounded before `JSON.parse`, and the socket gets the same number.** Every other guard reads a value the parse already produced, so the parse is the first thing an oversized frame reaches and bounding the received string is the only check ahead of it. The same number at the socket's `maxPayload` — `ws`, since Node's global `WebSocket` takes none — refuses an oversized frame before it is buffered rather than after: Node's global `WebSocket` (undici) delivered a 64 MiB text message whole, growing the process by 332 MiB (Node 24.22.2, undici 7.30.1, 2026-11).

**Why the reaper is armed by a timer and not only by traffic.** A Burrow whose relay never delivers another frame — a hostile relay's simplest move — would otherwise hold invitations, pending ceremonies, and idle sessions forever, since every other trigger is an inbound event that relay controls. On the Burrow's own clock, nothing the relay does or withholds changes when state is reclaimed.

**Why so little refreshes the idle deadline.** Each excluded trigger is something a Client that has gone silent still produces — a phone in a pocket, a relay replaying, a socket a proxy is keeping warm. Only a message this Burrow decrypted on the session's own cipher is evidence the paired phone is there.

**Why losing the relay socket disposes invitations too.** The one-use key behind a displayed code belongs to the socket it was minted over: the Client that scans it arrives on a *new* socket, against a Burrow that no longer holds the private half, so no path completes. Keeping the entry leaves the same dead code on screen as the mint-straddle case under [Pairing](#pairing).

**Why the direct-only deadline is the sum of two bounds.** The Burrow arms it when it sends the outcome, but the phone arms its own `DIRECT_SETUP_TIMEOUT_MS` only once that outcome reaches it, and the switch it then sends crosses the relay, which `DIRECT_HANDOFF_TIMEOUT_MS` bounds. A deadline equal to the setup bound alone (as first shipped) could end a session whose phone was still inside both of its own bounds; the one-time runtime and the paired Burrow share the one constant so neither can drift shorter.

## Direct path

*(2026-09; the path shipped on the Pocket side and the standalone Burrow.)*

**Why the path needed no new trust layer, and how that was checked.** The question asked of the design was which of the five layers a WebRTC channel touches. The answer is none: the channel is a byte pipe under an already promoted Noise session, so peer authenticity still comes from IK, presence from the assertion the promotion consumed, authorization from the ACL conjunction, and the final decision from the Burrow. Three things had to hold for that to be true rather than merely plausible, and each is a rule above — the SDP travels as a `control` message inside the session (so nothing about the channel is Relay-supplied), the offer happens strictly after the outcome (so nothing is built for an unauthorized party), and the bytes on the channel are the same transport messages on the same counters (so no second cipher exists to get wrong). A design that trickled candidates, or that negotiated on a side channel, would have broken all three at once.

**Why the holding queue is 4 MiB and 8,192 frames, and why bytes are the bound that matters** *(2026-09)*. A receiver holds channel frames from the instant the peer's channel opens until the peer's `direct-switch` decrypts off the relay, so the window is exactly one relay one-way hop — 100–300 ms with a VPS relay and a phone on cellular. What fills it is the Burrow's terminal stream, and that stream is not coalesced: node-pty's `onData` becomes one `data` message per chunk (`standalone/sidecar/pty-core.js`), one `terminalData` event (`lib/src/remote/burrow/remote-api.ts`), and one `#sendApp` call, at the ~1 KiB chunks a PTY emits. A single streaming pane is therefore of the order of a thousand frames a second, and the original 64-frame cap overflowed in ~65 ms — with overflow fatal, a `yes` running in one pane would have killed the session at the moment it switched. Bytes are what the machine actually holds, so the byte cap is the real one: 4 MiB is half a second of a 5 MB/s stream, well past the worst hop. The frame cap is then placed above where 1 KiB frames can reach it (8,192 × 1 KiB > 4 MiB) so that it constrains only a peer sending thousands of frames too small to fill the byte cap. The worst case is per session, and transient: `MAX_ESTABLISHED_E2E_SESSIONS` × 4 MiB = 64 MiB of held ciphertext if all sixteen authorized phones cut over at once, on a machine that is already running their terminals.

**What the listener actually opens** *(measured 2026-09, standalone Burrow on macOS)*: four host candidates sharing one port, no loopback and no link-local address among them. One socket on the unspecified address, advertised once per routable interface.

**Why the UDP listener is named in the spec at all.** Everything else the product opens to a network is TCP behind loopback or behind the Relay's HTTPS origin, and the audit's listener sweep is written for that shape (`docs/specs/security-local.md` -> "Loopback Listeners" and `scripts/loopback-lint.mjs` both read bind spellings on loopback TCP). An ICE socket matches neither, is bound on every interface, and appears in no source file of ours — the addon and the browser bind it. Left unnamed it would be the one network-facing thing no page of this suite mentions. What is behind it is small but not nothing: an unauthenticated STUN parser gated only by a per-attempt credential, and a DTLS stack. It exists between the offer and the session's disposal, which is minutes, not the process's lifetime.

**Why a lost channel after the switch ends the session instead of falling back.** Falling back would mean resuming a `CipherState` at the counter the peer believes it is on, across a gap of unknown length in an ordered stream — a resynchronization the Noise transport deliberately has no construction for ([Noise suite](#noise-suite): any gap ends the session). Holding the relay path warm as a standby would also mean the sender deciding per message which path a frame took, which is the ordering bug the single `direct-switch` boundary exists to make impossible. The cost of ending instead is one reconnect on the phone, which the app already does for every other burrow loss.

## Noise suite

**Why X25519 is WebCrypto and ChaChaPoly is bundled.** Measured 2026-06 across the runtimes this ships to:

- **X25519** is `SubtleCrypto`-native in Safari 17+, Chrome 133+, Firefox 132+, and Node 18+. More than convenience: only WebCrypto can hold a private key as a nonextractable `CryptoKey`, the whole reason a Burrow static survives a restart without ever existing as bytes in the process again.
- **ChaCha20-Poly1305** is in no shipping WebCrypto. `AES-GCM` is, but the Noise protocol name is part of the transcript, so substituting the cipher is a different protocol rather than a configuration choice. A pinned, audited JavaScript implementation was the smaller risk.

**Why a failed decrypt must not advance the counter.** The counter is shared state between two speakers that never renegotiate it. If a rejected frame advanced it, one injected ciphertext would put the receiver a nonce ahead of the real sender, and every subsequent genuine frame would fail — an unauthenticated peer locking out an authenticated one for the cost of a single packet.

**Why the key agreement is hybrid.** The NSA advisory announced 2026-12-02 tells national-security-system owners to move to post-quantum cryptography immediately, after AI labs disclosed cryptanalytic results; its inventory list names elliptic curves other than P-384 and P-521, and EdDSA. That this covers X25519 is Filippo Valsorda's reading (https://words.filippo.io/nsa-advisory/): 256-bit curves may fall to a classical attack, and that hybrid ML-KEM key exchange comes first because recorded traffic can be decrypted later. Every ceremony and the whole terminal stream ride the Noise handshake, and a Relay, or anyone recording one, holds the ciphertext. The HFS modifier mixes the KEM secret into the same chaining key as the DH outputs, so breaking the session needs both X25519 and ML-KEM-768 broken.

**Why two suites until 2027-01-01.** Hosted serves the Client — Pocket and the one-time page — to every desktop from the floor in `hosted/desktop-compat.json` (v2.0.0) onward, and every release through 2.1.0 answers only IK. A Client that sent only the hybrid suite would strand every such desktop's remote control, and the compatibility gate refuses that deploy. So a Client sends the hybrid suite only to a Burrow that said it answers it, and IK stops once the floor can rise past every IK-only Burrow; 2027-01-01 is the maintainer's date for that, set 2026-12-03.

**Why the Client learns from `v` and the connection outcome.** Each is the smallest authenticated statement already on its path. The `v` rides a code the person carries from the computer's screen, which no Relay sees, and the prologue binds it. A paired phone has no code to read again, so the Burrow says it inside the connection outcome, after Noise has authenticated its pinned static; `isConnectionOutcomeV1` at v2.0.0 and v2.1.0 ignores a key it does not know, as the current one does, so a stale Pocket reads past it. Redoing a handshake the moment the flag is learned would repeat the presence proof, so the next connection is the hybrid one, and no notice shows for a session that only learned the flag. A pairing follows its code's `v` even over a stored flag, so a computer taken back to 2.1.0 can still be re-paired: the prologue binds `v`, so a `v` `1` pairing only that computer could complete is its own word that it answers only IK. A connection never clears the flag: one that completes in the hybrid suite already proves it, and against a computer taken back the hybrid handshake never completes, so the way back is that re-pair. The notice sits on the Sessions screen, the one place a connection's own header shows, and a classical session opens there so the notice is seen on every such connection: the mobile composition has no transient notice for the terminal view, and inventing one would cost more than the tap back to the terminal. A Pocket from before this change refuses a `v` `2` code as unreadable.

**Why the responder chooses by length.** It needs no negotiation message, no capability field, and no trial decryption, and it decides before mixing anything. Every initiator sends an empty message 1 payload — Pocket's pairing and connection and the one-time page, in this tree and at v2.0.0 and v2.1.0 — so each suite's message 1 has exactly one length, and the two cannot be confused. A message cut or padded to the other length is read in that suite and fails its first tag, since the protocol name is the transcript's first input.

**Why accepting IK does not weaken a hybrid Client.** The suite is the initiator's choice and the transcript's first input. A Relay can neither make a hybrid Client send IK nor turn its hybrid message 1 into a valid IK one: the responder reads a resized message in the other suite, and its first tag fails. Nor can it strip `acceptsHybrid`, which travels inside the session, or change a `v` it never sees. So the classical suite stays reachable only for a Client that has not heard the Burrow answers the hybrid one, and that session is the one the notice marks.

**Why only the ephemeral exchange.** Harvest-now-decrypt-later attacks confidentiality, which the ephemeral KEM restores. Authentication is attacked live, so a broken curve there threatens only sessions started after the break; moving statics, ACL identifiers, the link and QR keys, persisted keys, passkeys, and push sealing is a separate change.

**Why ML-KEM-768 comes from the one bundled `mlkem` import.** WebCrypto's ML-KEM is not used. Measured 2026-12-03: `crypto.subtle` ML-KEM-768 exists in the sidecar's bundled Node 24.22.3 (behind an `ExperimentalWarning`; the repository pins 24.23.0), VS Code 1.142 (Electron 43), and Chrome 158, but not in WebKit on macOS 27.0.1, so the phone cannot use it, and one code path is smaller than two. Nonextractability buys nothing for a key that lives for one handshake and is never stored.

**Why `mlkem`.** It has no runtime dependencies. `@noble/post-quantum` was ruled out because it depends on `@noble/curves`, the JavaScript curve [S185](./security-remote.md#trust-boundary) forbids. No independent audit of it has been published (checked 2026-12-03), a gap `docs/specs/security.md` -> "Known gaps" states.

**Why ML-KEM-768.** It is the parameter set paired with X25519 everywhere else (TLS `X25519MLKEM768`, X-Wing); 1024 would add 384 bytes to message 1 and 480 to message 2.

**Why the handshake vector is a regression pin, and what checks it.** No third party publishes a vector for the hybrid suite, so the evidence is a chain through the test-only `node:crypto` reference, on OpenSSL's primitives ML-KEM included. Cacophony's published IK vector checks the machinery IK and IKhfs share (MixKey, MixHash, the cipher's nonces, Split), both in this module's IK path and in the reference's IK mode, which outlives the module's at the sunset. The reference then checks production on the full hybrid handshake: it writes the pinned message 1, reads the pinned message 2, and completes the handshake live with production in both roles. The `e1` and `ekem1` tokens rest on this repository's reading of HFS revision 1, which snow's `apply_hfs_modifier` matches (independent review, 2026-12-03).

**Why the `@noble/ciphers` pin is exact, and why the note lives in the module.** The pin's audit status is a property of one release, not of the package, so the delta between the audited release and the pinned one is what a reader actually needs — at the import, where a version bump is written. Keeping the delta here as well would give a bump two places to update and one to forget.

## Burrow identity

**Why the mint runs before the enrollment request.** A successful `POST /api/burrow/enroll` appends a `burrows.json` row on the Relay and spends the installer's single-use token, and the Burrow can undo neither. Minting afterwards means a runtime that turns out to lack X25519 has already consumed the operator's one-shot credential and left a row nothing can use.

**Why the probe answers `false` instead of throwing.** Its callers are boot-path and pre-ceremony gates — the Burrow's start and Pocket's sign-in, setup, pairing and connection screens — where an exception is an unhandled rejection in a context with no error boundary. A missing WebCrypto (an insecure context, an old runtime) reads as "unsupported, show the upgrade requirement", the same answer as a curve the runtime rejects.

## Client static loss

**Where a Client static survives.** Dated platform behavior, last surveyed 2026-08:

- **iOS, browser tab.** WebKit's seven-day cap on script-writable storage applies to a Safari tab with no user engagement, and IndexedDB goes with it. A phone that pairs and is not opened for a week can come back with no static.
- **iOS, Home Screen web app.** Installed contexts are exempt from that cap and are also a separate storage partition — which is why a phone set up in a tab and then installed has to pair again, and why the install advice precedes the passkey rather than following it.
- **Android, Chrome.** Storage is evicted only under real pressure, and `navigator.storage.persist()` is granted on engagement rather than by prompt.

Loss stays recoverable by re-pairing, so this changes the advice, not the model.

## Residual metadata

**Why keystroke timing is accepted rather than closed.** Closing it needs batching or cover traffic on the Client→Burrow direction: either holding keystrokes for a fixed quantum — latency a terminal user feels immediately, on the one interaction the product exists for — or sending padding frames forever, which a phone pays for in battery and a relay in bandwidth. The party that observes the timing is the one the user chose to run. A deployment that considers timing part of its threat model needs a different transport, not a different padding policy.

**Why a shared push endpoint correlates across Burrows.** One service-worker scope holds exactly one `PushSubscription`, and the Relay stores one row per `(burrowId, deliveryId)` against the endpoint that phone presented, so every `deliveryId` a Pocket profile registers lands on the same endpoint string and the Relay can read off the set of Burrows one phone is paired with — information the ACL deliberately keeps on each Burrow. Per-Burrow endpoints are not available: the browser mints subscriptions per scope, and a scope per Burrow would mean a service worker per Burrow.

## Relay-named revocation

**Why no Relay-held directory.** It is the one place a list could live for a Burrow that is offline, but it would need a per-record handle the Relay can list to a session: a `deliveryId` is a push bearer capability the Relay never lists ([Burrow Authorization](./remote-security-model.md#burrow-authorization)), and the Client static is what IK keeps from the Relay. Its labels would say little, `PAIRING_DEVICE_LABELS` having two members. The offline case needs a lever rather than a list, and the passkey is already account-wide on the Relay.

**Why Pocket lists nothing.** This revocation covers the lost phone. A per-browser list and revoke in Pocket was built and dropped (#1528, 2026-11): the case left is cutting off one browser while keeping its passkey, which Settings does on that computer.

**Why the Burrow asks about its own ids.** The Relay names removed ids out of the ones the Burrow sends, rather than handing over the account's live set, so a Relay answering nothing revokes nothing, and a self-host `account.json` hand-edit needs no tombstone.

**Why the key's hash rides with the id.** A presence proof is verified against the key the phone presents, and the credential id beside it is the phone's word, so a record can name one of the account's passkeys while having been paired with a key the account never held. Asked by id alone, such a record outlived every removal. The hash is a digest of a public key the Relay already holds. An id that comes back removed retires every record naming it, any paired with the account's real key included: a pairing that named it under another key is reason enough to pair again.

**Why a revocation needs no signature.** Revocation fails safe, unlike approving a connection, which fails dangerously (Ned's decision, 2026-10): a forged revocation denies access and never grants it. A Relay can already refuse every session; making a refusal durable adds only the cost of re-pairing. A signed request would need an assertion for the passkeys' RP ID, the relay origin's hostname, which the account page on `hosted.` cannot make, so the lost-phone case would still need Pocket on another device. Passkey granularity has its own cost: a synchronized passkey lives on the user's other devices too, so removing it cuts them as well, and each pairs every Burrow again under a new passkey; Settings is the finer lever, on a computer you can reach.

**Why the question is HTTP and only the nudge a frame.** The route both Relays already gate on a `burrowToken` reads the passkey rows where they live. Hosted's `RelayRoom` opens no database connection and reads no Burrow frame but the routing envelope (`docs/specs/security-hosted.md` -> "Relay boundary"), so a question over the socket would have to be answered somewhere that may not hold the answer.

**Why a nudge has a backstop, and each Relay its own.** The nudge's whole job is to reach a Burrow that will not reconnect soon, so losing one silently could leave a removed phone paired for days. Hosted's RPC can fail after the commit, and the account's removal answers 204 regardless, so the object's sweep nudges every Burrow it finds live, costing one small request per Burrow an hour. The self-host Relay has no removal route, a hand edit being the removal, so its minute sweep compares `account.json` with what it last read. Its first read nudges too, since an edit can land between a Burrow's first ask and it.

**Why a missing `account.json` answers nothing on the self-host Relay.** Hand-editing is the mechanism, and `burrows.json` already reads an absent file as no answer (`docs/specs/relay.md` -> "Guardrails"), because reading it as an empty list would turn a moved-aside file into a Relay that de-pairs every phone on every Burrow.
