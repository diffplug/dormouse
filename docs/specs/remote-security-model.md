# Remote Security Model

> - See `docs/specs/glossary.md` for Client, Burrow, Relay, and Session vocabulary.
> - Owns ceremony trust and authorization. `docs/specs/relay.md` owns message orchestration; `docs/specs/security-remote.md` owns the audited checks and open gaps.

**Must share cryptographic primitives through `remote-lib-common/src/security/`.**

## Goals

Primary: no native mobile application; strong protection against account compromise, newly-added credentials, and Relay compromise, including confidentiality of everything the two endpoints say to each other; explicit burrow-controlled authorization; long-lived trusted client devices; passkeys.

Non-goals: a compromised browser runtime or operating system; a user intentionally clearing browser data; permanent device identity across browser resets; **availability** — a self-host Relay shares its deployment machine's availability; the Relay is an online dependency for each new paired session, and a one-time session needs Hosted's rendezvous until the direct switch ([relay.md](./relay.md); [One-time connection](#one-time-connection)); **traffic analysis** ([Residual metadata](#residual-metadata)).

## Trust Model

| Layer         | Responsibility                        |
| ------------- | ------------------------------------- |
| Noise channel | Confidentiality and peer authenticity |
| Passkey       | Fresh user presence                   |
| Client static | Long-lived client identity            |
| Burrow ACL      | Authorization                         |
| Burrow          | Final access decision                 |

**No single layer is sufficient** — a connection requires all of them to agree.

**Exactly two endpoints are trusted: the distributed Burrow binaries and the exact served Pocket artifact** — an operator serving modified Pocket code is outside the model, as is XSS in the Pocket origin. A one-time session trusts a third, the page Hosted serves ([One-time connection](#one-time-connection)). **The Relay is trusted with nothing**: it may drop, delay, reorder, or refuse traffic, and must gain no plaintext and no authorization by doing so.

## Passkeys

Every pairing carries one WebAuthn assertion, verified by the Burrow inside the encrypted channel, and so does every connection outside a [presence window](#presence-window).

> **Passkeys are user credentials, not device identities** — synchronization puts one passkey on many physical devices and changes nothing here (rationale).

**Presence, or verification.** The default demand is the authenticator's user-*presence* flag; `DORMOUSE_REQUIRE_USER_VERIFICATION=true` raises it to user *verification*, mirrored by the Relay into every Burrow's enrollment response and again on every connect, and copied by the Burrow into its policy. **A Burrow must never lower it** on a Relay's word; lowering takes a re-enrollment. A raise outlives a Burrow restart in the same process even when it could not be saved (`docs/specs/security-remote.md` -> "Trust boundary"). A raise voids every proof verified before it: one still undecided is `presence-rejected`, unless its pairing's ACL write has started (`docs/specs/security-remote.md` -> "Trust boundary"; rationale). **Both verifiers must demand the same thing** (rationale). Pocket asks `userVerification: 'preferred'` either way, so platform authenticators prompt for biometrics in practice — convention, not a guarantee.

**The Burrow stores only a hash of each paired passkey's public key**, checked against the full key presented inside the channel, so a compromised Relay cannot substitute a passkey. **The Relay likewise verifies against its own *stored* key**, never one a request carries. **Only ES256 (ECDSA P-256 / SHA-256) is accepted**, the mandatory-to-implement WebAuthn algorithm.

Source of truth: `verifyPasskeyAssertion` / `hashPasskeyPublicKey` in `remote-lib-common/src/security/passkey.ts`; `BurrowEnrollment.requireUserVerification` in `lib/src/remote/burrow/enrollment.ts`.

## Client statics

A Client static is long-lived Client identity — the capability the Burrow actually authorizes.

**Must generate one X25519 keypair per Burrow at scan time and persist it only after approval, never shared between Burrows.** (rationale) The raw 32-byte public half, base64url, is the Client identifier on the ACL; **Noise IK proves possession of the private half** (rationale).

**Must prefer a directly persisted nonextractable private key.** Only a failed native storage probe may select AES-256-GCM-encrypted PKCS#8 with a per-key nonextractable AES key, after that format passes reopen and key agreement. **Must import recovered X25519 keys nonextractably, never persist plaintext private bytes, and leave existing native records unchanged.** (rationale)

Active XSS can use either format and can extract the X25519 private bytes in the encrypted format. Nonextractability is therefore not a universal at-rest guarantee; browser/OS compromise defeats both formats. A stolen static still needs its paired passkey's fresh presence proof, or an open [presence window](#presence-window) for that static plus a Relay session for its account. Clearing browser data destroys either format ([Client static loss](#client-static-loss)).

Source of truth: `generatePocketKeyPair` in `lib/src/remote/client/pocket-private-key.ts`; what Pocket stores is [pocket-app.md](./pocket-app.md).

## Burrow Authorization

**The ACL is authoritative**; the Relay cannot unilaterally grant access.

`BurrowAclRecord` binds the Burrow and account — a label the Relay asserted at sign-in, which can deny a match but never makes one — to one passkey credential and public key hash, one Client static public key, a fresh 256-bit `deliveryId`, approval metadata, and a nullable revocation time. Persisted through `BurrowStateStore` (`docs/specs/security-remote.md` -> "Credentials at rest"), **never on the Relay** ([relay.md](./relay.md)).

**Authorization is the conjunction, on one record.** `BurrowAcl.authorize` reports a miss (`passkey-not-paired`, `client-not-paired`, `pairing-mismatch`) unless the passkey credential and the Client static match the *same* active record. Halves on different records are not authorization, and a passkey added to the account after pairing grants nothing until a new local approval.

**The two E2E fields are checked for exact length on read, and that is the whole of the Burrow-ACL version**: `isBurrowAclRecord` + `filterAclRecords` drop anything malformed, pre-cutover, or belonging to another `burrowId` before it reaches the conjunction, and **there is no migration reader** — such a Burrow reads an empty ACL and every phone pairs again. Hygiene, not authorization (rationale).

**Delivery IDs are opaque bearer capabilities**, minted by the Burrow at approval and held only by the record and the Client's own pinned copy. **Each is 16 random bytes then the first 16 bytes of HMAC-SHA256, keyed by SHA-256 of the `burrowToken`, over `lengthPrefixedConcat` of `dormouse/push-delivery/v1`, the `burrowId`, and those random bytes**, so both Relays can tell an id the Burrow minted, Hosted from the token digest it stores (rationale). **Possession is the whole authorization** for registering, querying, and deleting a push subscription, so the Relay never lists one to a session ([relay.md](./relay.md) -> Web Push). They are not an anonymity mechanism (rationale).

Source of truth: `remote-lib-common/src/security/acl.ts` (the schema and `BurrowAcl.authorize`), `lib/src/remote/burrow/acl.ts` (the read filter), `mintPushDeliveryId` in `remote-lib-common/src/security/push.ts`.

## Presence proofs

**Use one verifier for pairing and connection.**

- **The WebAuthn challenge is derived, not random.** `presenceChallenge(binding, relayNonce)` is base64url `SHA-256(lengthPrefixedConcat(domain, kind, binding fields in declared order, relayNonce))` under `dormouse/presence/v1`. **Must hash the fixed-width values as the bytes they encode and identifiers as UTF-8 text** — decoded are `connectionId`, `burrowChallenge`, `handshakeHash`, and the nonce; text are the domain, the kind, and the base64url `burrowId` and `passkeyCredentialId`. Relay mints; Pocket and the Burrow each recompute, one builder, Pocket before its authenticator prompt (`docs/specs/security-remote.md` -> "Trust boundary"). `isPresenceBinding` takes **exactly one kind's fields, each bounded** — anything the challenge does not cover must not reach the Burrow inside a verified binding.
- **`POST /api/reauth/begin` takes a required, kind-tagged binding** and answers the derived challenge over a one-use Relay nonce ([relay.md](./relay.md) owns both routes). **No binding, or no nonce to `finish`, is a 400** (rationale). `finish` consumes the nonce, recomputes the challenge, verifies the assertion against the **stored** key for that exact credential, and **extends nothing** — not the session's life, not the relay socket.
- **`PresenceProofV1` travels only inside the first Client→Burrow transport payload**, carrying the binding, the Relay nonce, `accountId` (as the Relay answered sign-in), the passkey credential id, its canonical SPKI public key, and the assertion. The Burrow recomputes the challenge with the same builder, requires **every binding field to equal what it built from its own state**, verifies RP ID, origin, presence/verification policy, and signature against the *presented* key, and hashes that key for the ACL. **A Relay success flag is never evidence**, and **the verifier never throws**, including missing WebCrypto or rejected digest operations — a rejection is an ordinary denial (rationale).
- **Every proof is fresh and single-use**: any restart — dropped transport, consumed challenge, failed handshake, later attempt — needs a new handshake, Burrow challenge, Relay nonce, and authenticator operation; one prompt per pairing, one per connection outside a [presence window](#presence-window), two on a self-hosted first run (rationale). A window ride replays no proof; it carries none.
- **A sign-in assertion is never a presence assertion.** Pocket signs `signinChallenge(challenge)`, base64url `SHA-256(lengthPrefixedConcat(domain, challenge's bytes))` under `dormouse/signin/v1`, never `POST /api/signin/begin`'s challenge as given, and `finish` names that challenge beside the assertion; both Relays verify against the derivation (`docs/specs/security-remote.md` -> "Trust boundary").
- **The Relay session is authentication-plane only.** Its bearer token ([relay.md](./relay.md)) is never reusable proof of presence for a Burrow, and **has no app-session signing key beside it** (rationale).

Source of truth: `presenceChallenge` / `signinChallenge` / `isPresenceBinding` in `remote-lib-common/src/security/presence.ts`, `verifyPresenceProof` in `remote-lib-common/src/security/e2e-ceremony.ts`, `#provePresence` in `lib/src/remote/client/pocket-client.ts`, `relay/src/app.ts`.

## Presence window

**A connection may skip the assertion only on a proof this Burrow verified itself.** A presence window is Burrow memory keyed by the IK-authenticated Client static (rationale), naming the identities — account, passkey credential, key hash — that proof was verified for.

- **Only a Burrow-verified proof for an active record opens or refreshes one**: a pairing proof once its record is committed, replacing any window for that static; a connection proof once the conjunction holds. **A connection that rode a window never refreshes its proof time.** Pairing always requires a proof.
- **Open means under `PRESENCE_WINDOW_IDLE_MS` since the static's last activity and under `PRESENCE_WINDOW_MAX_MS` since the proof** ([Burrow bounds](#burrow-bounds); rationale). Activity is the proof itself or any decrypted Client→Burrow message, keepalives included, on an established session of that static (rationale).
- **The offer is binding.** Message 2 carries it ([Connection](#connection)); a redeem consumes the challenge, is `presence-rejected` when the challenge is spent or no window was offered, and otherwise rides the offered window without evaluating it again, running the conjunction against that window's identities (a miss: `pairing-required`; rationale).
- **The Relay can neither mint nor extend a window**: one opens only on a proof the Burrow verified, keyed by a static the Relay never sees, and only messages the Burrow decrypts count as activity.
- **Cleared by `stop()`**, and by a raised UV demand ([Passkeys](#passkeys)), and absent from every new runtime (a Burrow restart, a narrowing network-policy change); **never cleared by a dropped relay socket** (rationale). Evaluated at the offer, never reaped, and held in memory only.

Source of truth: `PresenceWindows` in `remote-lib-common/src/security/presence-window.ts`; `BurrowRuntime.#openWindow` in `lib/src/remote/burrow/burrow-runtime.ts`.

## Pairing

**Local confirmation on the Burrow is the only path that mints an ACL record.** A newly-added passkey is not automatically trusted; its Client must still pair.

- **The invitation is Burrow memory.** `setupQr` mints the Relay's setup token and, locally, a 16-byte invitation id plus a one-use X25519 invitation keypair, bounded by the eight-invitation cap. The QR carries `burrowId`, invitation id, expiry, setup token, and invitation public key ([relay.md](./relay.md) owns the grammar); **it carries no Burrow static, no label, and no signature** (rationale).

- **IK against the invitation key**: Client initiator, fresh per-Burrow static as `s`, invitation public key as `rs`. **Both handshake payloads are empty**; `Split` yields the pairing channel, and no ACL, delivery ID, or resumable state exists yet.
- **Reverse two-digit confirmation.** Pocket samples a uniform code `00`–`99` (rejection sampling) and sends it with its `PresenceProofV1` and device label in the first transport payload. After the proof verifies, the Burrow opens a modal with the label, an empty two-digit input, and **copy telling the person to cancel if the phone shows an error or no code** — a request with no code on the phone is what an injected one looks like. **The Burrow holds the expected code and never displays, mirrors, or retransmits it**, and compares the typed digits without early exit ([relay.md](./relay.md) owns the webview echo). **Exactly one attempt** (rationale).
- **The pairing modal and the ACL record never carry display text the phone chose.** The Burrow keeps a label only as a member of `PAIRING_DEVICE_LABELS`, any other as `Unknown device`, and maps a record's label again wherever it is shown (rationale).
- **Every terminal outcome consumes the invitation, erases handshake material, and is reported at both ends in fixed local copy, never text off the wire** ([relay.md](./relay.md) -> "Remote control, in the Settings dialog"): mismatch, denial, pairing-TTL timeout, replacement by a newer pairing from the same Client, malformed input, or a failed proof.
- **Confirmation writes one record, then answers.** On a match the Burrow durably writes one active `BurrowAclRecord` binding `burrowId`, `accountId`, `passkeyCredentialId`, `passkeyPublicKeyHash`, **the Client static IK authenticated** — never one the payload merely claimed — and a fresh `deliveryId`, then sends `PairingOutcomeV1`: success carries the Burrow static public key, the local label, the paired passkey identifiers and hash, and the `deliveryId`; denial carries only `user-denied`, `confirmation-mismatch`, `presence-rejected`, `invitation-expired`, `superseded`, or `burrow-error`. **Both use the same fixed padded control message**, so approval and denial are one size on the wire ([relay.md](./relay.md) -> E2E framing).
- **Must serialize approval snapshots and publish the ACL only after saving.** Service lifecycle changes await approval writes. A failed save denies `burrow-error` without changing the live ACL. Once the write starts, local consent is final: teardown can discard its transport but cannot cancel the write or announce denial; **pairing frames arriving during the write are not read**, so none, an undecryptable one included, ends the ceremony; completion never revives a retired ceremony.
- **An unparseable first control is terminal**, not a retry: it spends the code (rationale).
- **A resumed handshake re-checks that its invitation is still the live one** (rationale).

**Invitation lifecycle, Burrow-owned** (`InvitationState`):

```mermaid
stateDiagram-v2
  [*] --> live: setupQr mints
  live --> live: failed handshake, Relay redemption
  live --> reserved: message 1 read, message 2 written
  live --> expired: pairing TTL
  live --> dropped: relay socket lost, evicted at the cap
  reserved --> consumed: every ending, TTL and eviction included
```

**Must accept one completed handshake per invitation**, and **a failed handshake or a Relay redemption never reads as a scan**. **A mint whose keygen straddles a teardown is refused rather than inserted** (rationale).

Before storing the record, Pocket verifies the passkey fields and its session's account match, and compares the Burrow static to any existing pin for that `burrowId`: **a mismatch is a terminal security error that keeps the old pin**.

Source of truth: `BurrowRuntime` in `lib/src/remote/burrow/burrow-runtime.ts`, `PairingRequestV1` / `PairingOutcomeV1` / `knownPairingDeviceLabel` in `remote-lib-common/src/security/e2e-ceremony.ts`, `lib/src/remote/burrow/RemotePairingModal.tsx`, `PocketClient.pair` in `lib/src/remote/client/pocket-client.ts`.

## Connection

- **IK against the pinned Burrow static.** Fresh 16-byte connection ID; Client initiator with its paired per-Burrow static, `rs` the pin; message 2's payload is a fresh 32-byte Burrow challenge (`ChallengeIssuer`, 2-minute TTL) then one offer byte — `0x01` when the Client static has an open [presence window](#presence-window), else `0x00` — always 33 bytes. **A proof's `burrowChallenge` is the whole payload**; a Client reads a bare 32-byte payload or an unknown offer byte as no offer (rationale). Completing Noise proves both statics and **authorizes nothing**.
- **Authorization = (proof ∨ window) ∧ conjunction.** `ConnectionRequestV1.presence` is a `PresenceProofV1` or `'window'`, padded alike. The Burrow consumes the challenge *before verifying presence*, verifies a proof against the binding it built from its own `burrowId`, connection ID, message-2 payload and handshake hash, or redeems the window message 2 offered, then requires one active `BurrowAclRecord` holding all four of `accountId`, `passkeyCredentialId`, `passkeyPublicKeyHash`, and the IK-authenticated Client static.
- **Then `ConnectionOutcomeV1`**: success carries the Burrow label, `acceptsHybrid` ([Noise suite](#noise-suite)), and `directOnly` under Local networks; denial carries only `pairing-required`, `presence-rejected`, `protocol-rejected`, or `burrow-busy`. **Every ACL miss is `pairing-required`** — individual ACL and presence failures are logged owner-locally and never returned. Success promotes the two `CipherState`s into the established session; every terminal decision sends exactly one outcome and clears pending state; **failures before `Split` yield only a generic outer error** (rationale).
- **Protocol-v1 rides inside**, as application messages on the session's byte stream ([remote-api.md](./remote-api.md) -> Transport).

**Pocket accepts an outcome only after decrypting it on the cipher state for the expected handshake hash**; a timer expiring without one reports unavailable, not denial. **The proof asserts with the record's own paired credential** — the sole `allowCredentials` entry for that Burrow, never whichever passkey signed this session in ([pocket-app.md](./pocket-app.md) owns what the outcome then does to the record).

Source of truth: `BurrowRuntime` in `lib/src/remote/burrow/burrow-runtime.ts`, `ChallengeIssuer` in `remote-lib-common/src/security/challenge.ts`, `encodeConnectionMessage2` / `decodeConnectionMessage2` in `remote-lib-common/src/security/e2e-ceremony.ts`.

## One-time connection

**A third ceremony on the same Noise handshake, authorizing one session and writing nothing.** `docs/specs/one-time.md` owns the link, the rendezvous wire, and the runtime that carries these rules out ("Burrow runtime").

- **IK against the link's one-use key.** The phone is the initiator with a fresh nonextractable static it **never persists**, minted for the one handshake, the link's `ephPub` as `rs`; both handshake payloads are empty. The link carries no Burrow static, so the phone is left holding nothing to pin.
- **The prologue binds every link field under its own kind** (field order: `docs/specs/one-time.md` -> "Link"), so a one-time transcript equals no pairing or connection transcript, and is useless in any other room.
- **Must reserve the link only after a valid message 1, responder message 2, and `Split` complete the handshake.** The one-use key is erased with it; a later `init` is dropped before WebCrypto, and a failed handshake reserves nothing.
- **The one carve-out from [Presence proofs](#presence-proofs): a fresh local confirmation authorizes exactly one session and writes nothing.** `OneTimeRequestV1` carries the phone's code and label and nothing else; the Burrow opens the approval modal on it, holds the expected code as [Pairing](#pairing) does, and gets **exactly one attempt** — spent before the expiry check and the constant-time comparison. No ACL record, `deliveryId`, or Burrow static results, and the Burrow persists nothing.
- **The one-time modal never renders text the phone chose**, as at [Pairing](#pairing): it shows only a member of `ONE_TIME_DEVICE_LABELS`, any other as `Phone browser` (rationale).
- **One padded outcome.** `OneTimeOutcomeV1` success carries only the Burrow label — no Burrow static, no `deliveryId` — and a denial only one of `ONE_TIME_DENIAL_CODES` (`docs/specs/one-time.md` -> "Wire contract"), in the same fixed control message as [Pairing](#pairing)'s.
- **Direct required: application data never crosses the rendezvous.** The outcome promotes the same session; the phone refuses protocol-v1 until both directions are direct, and an application message the Burrow decrypts off the rendezvous ends the session unread. A session with no direct path by `DIRECT_ONLY_DEADLINE_MS` ends at both ends; no relayed fallback.
- **After the switch the direct channel, not the rendezvous, is the lifecycle authority** — for this ceremony alone, the carve-out from the relayed lifecycle rule (`docs/specs/security-remote.md` -> "Direct path"), since no Relay carries it. Both ends close the rendezvous at the switch and ignore its loss; channel loss or the idle deadline ends the session, and nothing resumes.
- **The page Hosted serves at `try.dormouse.sh` is a third trusted endpoint for every session confirmed through it**: the channel ends inside that page, so whoever controls Hosted's deploy pipeline or Cloudflare account can serve one that reads or drives the session, which Noise cannot prevent. **The rendezvous is trusted with nothing**, as the Relay is ([Residual metadata](#residual-metadata)).

Source of truth: `OneTimeRuntime` in `lib/src/remote/burrow/one-time-runtime.ts`, `OneTimeClient` in `lib/src/remote/client/one-time-client.ts`, `oneTimeLinkPrologue` in `remote-lib-common/src/security/one-time-link.ts`, `e2eOneTimePrologue` in `remote-lib-common/src/security/noise-transport.ts`, `OneTimeRequestV1` / `OneTimeOutcomeV1` / `knownOneTimeDeviceLabel` in `remote-lib-common/src/security/e2e-ceremony.ts`.

## Revocation

**Only the Burrow revokes, and revoking only narrows.** `BurrowService.revoke` is the one entry point: it takes a target — one browser's Client static, retiring every active record it holds, or one passkey credential, retiring every record paired with it — and who asked (`RevocationRequester`): Settings → Remote control's paired-phone list ([relay.md](./relay.md) -> "Remote control, in the Settings dialog"), or the Relay ([Relay-named revocation](#relay-named-revocation)), and a message never names it. **No command or webview message adds or restores a record**, which stays [Pairing](#pairing)'s, **or claims the Relay asked**.

- **A running Burrow's revocation takes effect at once, on neither the service's lifecycle chain nor the approval queue**: the live ACL drops the records, every established session no active record still authorizes ends with the goodbye, every pending connection whose Client static it left unpaired is refused `pairing-required`, and those statics' [presence windows](#presence-window) close. **Only its save queues, with approvals**, so neither overwrites the other's snapshot.
- **An approval the revocation overtook never brings a record back.** At publish it re-applies every revocation since its snapshot. One whose identities a revocation since the digits were typed names is refused `user-denied`: before its write if still queued, after it if mid-write, opening no window either way.
- **A stopped Burrow's revocation reads the store on the service's lifecycle chain**, then is held and saved the same way.
- **The service holds a revocation from the moment it applies until a saved ACL carries it**, applying it to every ACL it reads for that Burrow, so a network-policy change that restarts the runtime keeps it. A write whose snapshot predates it ends no hold; a record approved after it is a new pairing it never touches.
- **Must retry the save until one lands**: every `REVOCATION_SAVE_RETRY_MS`, on every revoke attempt, one naming nothing included, and at service dispose and host shutdown, never waiting on the service's lifecycle chain while a Burrow runs. A write the store has not answered holds the next try until it answers, and none runs beside it (rationale). **A revoke that names nothing never waits on or reports another phone's save.**
- **A revoke answers within `REVOCATION_ANSWER_MS`**: a save that failed or is still running rejects with the phone already refused, and the revocation is then reported in `pairedDevices`' optional `unsavedRevocations`, by each browser's id and mapped label. **Revoking that id saves again**, and answers as the revocation did.
- **A hold is memory only**: the service stopping before a save lands undoes it — Dormouse quitting, or in VS Code the broker window closing (`docs/specs/vscode.md` -> "Which window: bind-as-lease"), since the next broker loads the stored ACL (`docs/specs/security.md` -> "Known gaps"; rationale).
- **A paired browser is named by `deviceIdFor`**: the first 64 bits of its Client static in hex, a name that authorizes nothing and the only identifier of a record that reaches a webview (rationale). **An id that matches more than one Client static revokes every one** (rationale).

Source of truth: `BurrowService.revoke` in `lib/src/host/remote/service.ts`, `BurrowRuntime.revoke` in `lib/src/remote/burrow/burrow-runtime.ts`, `revokeTarget` in `lib/src/remote/burrow/acl.ts`.

### Relay-named revocation

A passkey removed from a Relay's account (`docs/specs/hosted.md` -> "Burrow enrollment"; `docs/specs/relay.md` -> "State files") leaves the ACL of every Burrow of that account:

1. **On its `burrowToken`, the Burrow sends each credential id its active records hold, with the `passkeyPublicKeyHash` it was paired under** (`POST /api/burrow/passkeys/removed`, `docs/specs/relay.md` -> "HTTP API"): at each relay socket's open, on each `passkeys-changed` frame the Relay sends after a removal, and once a pairing publishes a record.
2. **The Relay answers which of those ids its account no longer holds with that key**, and keeps nothing of the question. **An id asked with a key the account never held for it reads as removed** (rationale).
3. **The Burrow revokes each by its passkey target**, requester `relay`.

- **A Relay-named revocation may only revoke** — never create, restore, or edit a record — so a lying Relay costs re-pairing, which is availability ([Goals](#goals); rationale).
- **It needs no passkey assertion**: the Burrow acts on the Relay's answer alone (rationale).
- **An id the Burrow did not ask about is ignored**, and **an ask that fails or is refused revokes nothing**. That covers a Relay older than the route, which answers 404, and is why a Relay answering nothing revokes nothing (rationale); a Burrow older than the frame ignores it ([relay.md](./relay.md) -> "Routing") and never asks.
- **The Relay holds no device directory**: only those credential ids and their keys' hashes reach it, never a record's label, `deliveryId`, approval time, or `deviceIdFor` id, and they are the Relay's own account's ids ([Residual metadata](#residual-metadata); rationale). The traffic is Burrow to Relay under `burrowToken`, never a Noise session or protocol-v1.
- **A Burrow offline at the removal acts at its next connection.** **Must send the nudge after the removal commits**, so a socket held then is told, and one opened later reads the commit.
- **Must run one ask at a time, `PASSKEY_QUERY_SPACING_MS` apart at the least**: a nudge meanwhile asks once more after it, and a hostile Relay's nudges cost no more than that rate. **Must ask only while the relay socket is up**, so a latched Burrow asks nothing ([relay.md](./relay.md) -> "Burrow side"). An ask with no usable answer is retried `PASSKEY_QUERY_RETRIES` times, a 4xx not at all.
- **Removing a passkey cuts every browser paired with it, on every Burrow**, a synchronized passkey's other devices included; each pairs again (rationale).

Source of truth: `createPasskeySync` in `lib/src/remote/burrow/passkey-sync.ts`, wired in `BurrowService.#startBurrow`; `passkeyQuery` and `removedPasskeyIds` in `remote-lib-common/src/remote/relay-common.ts`.

## Access log

**The Burrow records who reached it.** One bounded, append-only log per machine, not per enrollment, since a one-time connection needs none. **A refusal evicts only an older refusal**: `pairing-denied`, `connection-denied`, and `one-time-denied` share `ACCESS_LOG_MAX_REFUSALS` of the `ACCESS_LOG_MAX_ENTRIES`, every other event the rest, and past its share a kind's oldest entry goes. **Never by device id**, which a sender makes fresh at will (rationale).

| Event | Recorded |
| --- | --- |
| `paired`, `pairing-denied` | a pairing's ending, with its outcome code |
| `connected` | a promotion, with how presence was shown: a proof or the window |
| `connection-denied` | a refusal, with the specific ACL miss or presence failure the outcome never carries ([Connection](#connection)) |
| `attached`, `closed` | an attach that succeeded, or a Tool or page closed, with its surface id |
| `ended` | a session's end, with its path (relayed or direct) and duration |
| `revoked` | each browser a [revocation](#revocation) cut off, with who asked, the Relay included |
| `one-time-connected`, `one-time-denied`, `one-time-ended` | a [one-time connection](#one-time-connection)'s direct switch, refusal, and end |

- **Never terminal content**: an entry holds a time, an event, the device's mapped label and id, and at most a path, presence kind, duration, refusal reason, surface id, and requester.
- **A ceremony on which no Client transport message decrypted logs nothing**, so it names no device and moves no Last seen: message 1 alone can be a replay (rationale).
- **It stays on this machine**: persisted beside the ACL (`docs/specs/security-remote.md` -> "Credentials at rest"), read only by this machine's webviews, through `accessLog` and the `access` event that says it changed. Last seen, on the paired-phone list, is its newest entry for that device.
- **It informs and authorizes nothing**: a log that cannot be read starts over, and a failed save costs entries, never an access decision.

Source of truth: `lib/src/remote/burrow/access-log.ts`, `BurrowService.#logAccess` in `lib/src/host/remote/service.ts`.

## Push sealing

**A push gets its own construction** — no live session exists between the two endpoints when one is sent (rationale).

- **Push is opt-in.** A Burrow that never enrolls to a Relay sends none, and none of the push limitations apply; an enrolled Burrow pushes only to a phone that turned push on ([pocket-app.md](./pocket-app.md) -> Installable web app owns the card).
- **A fresh key per message, from the two pinned statics.** `ss = X25519(burrowStatic, clientStatic)`, a random 32-byte salt, `key = HKDF-SHA-256(ikm = ss, salt, info = "dormouse/push/v1", 32)`, and ChaCha20-Poly1305 under the all-zero 96-bit nonce. **That nonce is spent exactly once per key**, by construction: the key exists only for its own salt and no counter advances.
- **Never a Noise `CipherState`, and never Noise's HKDF** (rationale). The ChaChaPoly binding is the pinned `@noble/ciphers` the suite already uses ([Noise suite](#noise-suite)).
- **Confidentiality, not freshness**: nothing binds a push to a moment and the sink keeps no replay memory, an accepted residual ([Residual metadata](#residual-metadata)).
- **The Burrow seals once per recipient**, to that ACL record's own Client static, handing the delivery path a seal capability over its nonextractable `CryptoKey` rather than the key. There is no group key.
- **The Relay forwards exactly `{ burrowId, v, salt, ct }`**, `burrowId` taken from the sending Burrow's token, validating only shape and bounds — the ciphertext bound is what keeps the envelope inside Web Push's ~4 KB ceiling ([relay.md](./relay.md) -> Web Push). **Copied field by field, never spread**, so no Burrow can override the token's `burrowId`.
- **The worker decrypts at the sink**, against the pinned record for that `burrowId`, and re-bounds what it recovers. **Any failure, including missing WebCrypto, shows the generic content-free notification**, because `userVisibleOnly` makes showing nothing a browser-substituted notice ([pocket-app.md](./pocket-app.md) -> Installable web app owns the branch list).

Source of truth: `sealPush` / `openPush` / `isSealedPushV1` in `remote-lib-common/src/security/push-seal.ts`, pinned by `remote-lib-common/test/push-seal.test.mjs`; `BurrowRuntime.sealPushForClient` in `lib/src/remote/burrow/burrow-runtime.ts`, `sendPush` in `lib/src/remote/burrow/push-delivery.ts`; `lib/src/remote/pocket-app/sw.ts`.

## Burrow bounds

**Every bound is Burrow-enforced and independent of the relay** — Relay-side gates are defense in depth only, and Burrow correctness must survive a relay that omits `client-gone`, invents client IDs, or reorders frames. The one-time runtime holds the same line against the rendezvous (`docs/specs/one-time.md` -> "Burrow runtime").

| Bound | Value | Declared in |
| --- | --- | --- |
| `MAX_PENDING_PAIRINGS` | 8 | `remote-lib-common/src/security/pairing.ts` |
| `MAX_TOKENS_PER_BURROW` | 8 | `remote-lib-common/src/remote/wire.ts`, shared with the Relay's setup-token cap (rationale) |
| `MAX_CLIENT_ID_LENGTH` | 256 | `remote-lib-common/src/remote/wire.ts` |
| `MAX_RELAY_TO_BURROW_FRAME_LENGTH` | one maximal `ct` + `MAX_CLIENT_ID_LENGTH` + 512 | same |
| `MAX_PENDING_CONNECTION_HANDSHAKES` | 8 | `lib/src/remote/burrow/burrow-runtime.ts` |
| `MAX_QUEUED_RELAY_FRAMES` / `MAX_QUEUED_RELAY_FRAME_CHARS` | 128 frames / 4,194,304 UTF-16 code units | same |
| `MAX_ESTABLISHED_E2E_SESSIONS` | 16 | `remote-lib-common/src/security/e2e-bounds.ts` |
| `ESTABLISHED_E2E_IDLE_TIMEOUT_MS` | 120 000 | same |
| `E2E_INIT_BURST` / `E2E_INIT_REFILL_INTERVAL_MS` | 8 / 1 000 | same |
| `PRESENCE_WINDOW_IDLE_MS` / `PRESENCE_WINDOW_MAX_MS` | 300 000 / 43 200 000 (12 h) | same |
| `DIRECT_SETUP_TIMEOUT_MS` / `DIRECT_ANSWER_TIMEOUT_MS` / `DIRECT_GATHER_TIMEOUT_MS` / `DIRECT_SRFLX_GRACE_MS` | 15 000 / 10 000 / 3 000 / 500 | `remote-lib-common/src/security/direct-path.ts` |
| `DIRECT_HANDOFF_TIMEOUT_MS` / `DIRECT_DISCONNECTED_GRACE_MS` | `= DIRECT_SETUP_TIMEOUT_MS` (15 000) / 5 000 | same |
| `DIRECT_ONLY_DEADLINE_MS` | `= DIRECT_SETUP_TIMEOUT_MS + DIRECT_HANDOFF_TIMEOUT_MS` (30 000; rationale) | same |
| `MAX_DIRECT_SDP_LENGTH` | 2 000 characters | same |
| `MAX_DIRECT_PENDING_FRAMES` / `MAX_DIRECT_PENDING_BYTES` | 8 192 frames / 4 MiB, bytes binding first; one pair for a receiver's hold and a sender's queue alike (rationale) | same |
| `DIRECT_BUFFER_HIGH` / `DIRECT_BUFFER_LOW` | 256 KiB / 64 KiB | same |
| `MAX_ONE_TIME_FRAME_LENGTH` | one maximal `ct` + 512 | `remote-lib-common/src/remote/one-time-wire.ts` |
| `MAX_ONE_TIME_FORWARDED` | 32 messages, both directions together | same |
| `ONE_TIME_LINK_TTL_MS` / `ONE_TIME_EXPIRY_GRACE_MS` | `= DEFAULT_PAIRING_TTL_MS` (300 000) / 45 000 (> `DIRECT_ONLY_DEADLINE_MS`) | same |
| `ONE_TIME_OPEN_TIMEOUT_MS` | 8 000 | `lib/src/remote/burrow/one-time-runtime.ts` |
| `MAX_FRAMES_PER_SESSION` / `MAX_HTTP_EXCHANGES_PER_SESSION` / `MAX_WEBSOCKETS_PER_SESSION` | 4 / 32 / 8, open at once | `remote-lib-common/src/remote/frame-wire.ts` |
| `FRAME_FLOW_WINDOW_BYTES` / `FRAME_CHUNK_BYTES` | 1 MiB / 192 KiB, before base64url | same |
| `MAX_HTTP_HEADERS` / `MAX_HTTP_HEADER_CHARS` / `MAX_HTTP_PATH_LENGTH` | 128 fields / 32 768 / 8 192 characters | same |
| `MAX_WS_MESSAGE_BYTES` / `MAX_WS_PROTOCOLS` | 16 MiB reassembled, either direction / 16 | same |

- **Must bound waiting relay frames before enqueueing**, by count and cumulative received-string length; both `e2e` and `client-gone` share one FIFO and one in-flight operation across reconnects. Overflow synchronously closes the relay connection and clears its queue and transient state; never skip a transport frame and continue its Noise session (rationale).
- **At most one pairing, one connection, and one established session per relay client**; a replacement disposes its predecessor, whatever identity it belonged to (rationale). Pending pairings expire on the pairing TTL, pending connections on the challenge TTL.
- **The session cap is checked at promotion and nowhere else**, after presence — a proof or a window — and the ACL conjunction have both succeeded (rationale). A Client static already holding a session **replaces its own** atomically; any other identity at the cap gets the fixed-size `burrow-busy` and **evicts no other entry**. Pending caps and the token bucket stay active at the cap.
- **A Burrow-global token bucket gates the WebCrypto an accepted `init` buys**, on the Burrow's own clock, and **must answer a refused init with nothing**, as for shape or size refusals. **Must enforce pending caps after a valid handshake by evicting the oldest pending entry**, with the outcome in the expiry table below (rationale).
- **A message is processed only for its exact pending ID and expected step**: unknown IDs are dropped without decryption, established frames decrypt only at their session's next nonce, and **the first invalid ciphertext destroys its session** (rationale).
- **Must reject malformed or over-size routing frames before WebCrypto or entry allocation.** **`MAX_RELAY_TO_BURROW_FRAME_LENGTH` is measured on the received string before `JSON.parse`** (a non-string payload is dropped) and **is the `maxPayload` of the `ws` socket both hosts open** (rationale); the wire guard then bounds every routing value, `clientId` first, before the ciphertext scan — handshake messages at 65,535 bytes, application payloads at 1 MiB, each measured before base64 decoding.
- **One reaper owns every deadline**, over absolute timestamps: invitation expiry, pairing TTL, challenge TTL, idle timeout. A timer armed for the soonest deadline runs it, so no deadline waits for a frame (rationale). **An expiry emits an outcome only where a transport cipher exists and someone is owed one:**

  | Expired | Answer |
  | --- | --- |
  | Pending pairing | `invitation-expired` |
  | Pending connection (its challenge is now dead) | `presence-rejected` |
  | Idle established session | the goodbye, `SessionEndV1` ([remote-api.md](./remote-api.md) → Transport) |
  | Pending pairing evicted at its cap | `superseded` (rationale) |
  | Pending connection evicted at its cap | nothing (rationale) |

- **The idle deadline moves only on a successfully decrypted Client→Burrow transport message**, keepalive or application data; **never** on Burrow output, a failed decrypt, a relay envelope, a socket ping, or any unauthenticated frame (rationale). The Client keepalives on `E2E_KEEPALIVE_INTERVAL_MS` and runs the same deadline against its own last send, so a session the Burrow reaped ends on both sides ([pocket-app.md](./pocket-app.md)).
- **Every expiry or outcome disposes remote-control attachments without killing terminal sessions**, erases Noise state and keys, and removes the entry before accepting replacement work. `client-gone` disposes that client's state; **losing the Burrow's own relay socket disposes everything but [presence windows](#presence-window), invitations included** (rationale).

Source of truth: `lib/src/remote/burrow/burrow-runtime.ts`, `EstablishedE2eSession` in `lib/src/remote/burrow/established-session.ts` (an established session's decrypt and idle clock), and `TokenBucket` in `remote-lib-common/src/security/token-bucket.ts` — the same primitive the Relay admits Burrow enrollment with ([relay.md](./relay.md#http-api)). Pinned by `lib/src/remote/burrow/burrow-bounds.test.ts`, `relay/test/malicious-relay.test.mjs` and `remote-lib-common/test/token-bucket.test.mjs`.

## Direct path

**The direct path adds no layer to this model.** A WebRTC data channel replaces the Relay as the carrier of an already-authorized session; every rule above holds unchanged, because nothing about *what* is carried changes. [remote-api.md](./remote-api.md) -> "Direct path" owns the design — the session promoted at [Connection](#connection) and its `CipherState`s, the signals that ride inside it, and the bound on either end's queue; [remote-network.md](./remote-network.md) -> "Anywhere" owns its ICE server. What this model adds is what is *underneath* them.

- **DTLS beneath is transport hygiene this model does not rely on.** It protects nothing the Noise session does not already protect, and **the fingerprints in an SDP are authentic for exactly one reason — that SDP arrived inside the session**. A DTLS peer is never an authenticated one.

**The listener is UDP on every interface a candidate names, for the life of an attempt.** A desktop Burrow's addon, in either host, binds one socket on the unspecified address and advertises each routable interface at that port; a browser binds per interface. Either way the host answers UDP from anyone who can route to it on any of those networks. (rationale) Local networks may bind one address instead ([remote-network.md](./remote-network.md) -> "Local networks"); under Anywhere the NAT mapping STUN opens may admit senders beyond them. **Two parsers sit behind it and both are attack surface**: before DTLS, ICE's own STUN parser, which answers a binding request only under this attempt's ufrag and password (RFC 8445 requires 24 and 128 bits of randomness), both freshly generated and reaching the peer only inside the session; after DTLS, the peer implementation's TLS stack — the browser's on the phone, the addon's on a desktop Burrow (`docs/specs/security-supply-chain.md`). A memory-safety bug in either is reachable by any stranger on those networks, and nothing above it mitigates that.

**A channel lost after a session has switched is burrow loss, and that is accepted**: both ends end the session rather than resume on the Relay. (rationale) The Relay still sees that the session exists and whether each end is online; it no longer sees the traffic ([Residual metadata](#residual-metadata)).

Source of truth: `remote-lib-common/src/security/direct-path.ts` (the signals, their guard, and `DirectCutover`), `lib/src/remote/direct/direct-peer.ts` (`DirectPeer`), `DirectEndpoint` in `lib/src/remote/direct/direct-endpoint.ts` (the attempt, the peer, and the switch). The audited rows are `docs/specs/security-remote.md` -> "Direct path".

## Noise suite

- **Two suites until the IK sunset, both Noise revision 34 `IK`** (pre-message `<- s`): `Noise_IK_25519_ChaChaPoly_SHA256` (`-> e, es, s, ss`, `<- e, ee, se`), and `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`, with the `hfs` modifier of "KEM-based Hybrid Forward Secrecy for Noise" revision 1 (`-> e, es, e1, s, ss`, `<- e, ee, ekem1, se`) (rationale). No generic pattern API, cipher negotiation, protocol-name override, or third suite.
- **A Client sends the hybrid suite to every Burrow it knows answers it, and IK to any other**, choosing at one site, `createClientHandshake` in `lib/src/remote/client/client-handshake.ts`. **A pairing or one-time handshake takes the suite its code's `v` names** (`2` answers it; [relay.md](./relay.md) -> "Setup tokens and the pairing QR"), since the prologue binds `v` and only the Burrow that minted the code can complete it; **a connection takes the paired record's `acceptsHybrid`** ([pocket-app.md](./pocket-app.md) -> "What Pocket stores"). **Never a negotiation message, a retry in the other suite, or a clock check** (rationale). Reserved: a `v` `2` pairing's success outcome will also carry a pairing secret, so no release ships a Burrow that mints `v` `2` without one (**Scope: pairing-secret**).
- **A Burrow says it answers the hybrid suite inside the session**: `acceptsHybrid` on its connection outcome.
- **Every responder accepts either suite, chosen by message 1's length alone before anything is mixed**: exactly 96 bytes is IK, exactly 1,296 the hybrid, and any other length a terminal handshake failure; so **every initiator's message 1 payload must be empty** (rationale).
- **A session is post-quantum only when hybrid**, and **Pocket's and the one-time page's Sessions screen carries a notice for as long as an IK session runs whose Burrow is not known to answer the hybrid suite** — never for one that said so in its own outcome — and **such a session opens on that screen**, where every other opens on its terminal (rationale).
- **No plaintext path, feature flag, negotiated downgrade, legacy frame discriminant, or reader for a third suite** — `scripts/e2e-lint.mjs` (`pnpm lint:e2e`) refuses each textually, and `scripts/e2e-lint-selftest.mjs` proves them load-bearing.
- **Prologues are canonical and length-prefixed** (`lengthPrefixedConcat`), each binding its own ceremony's identifiers so a transcript is useless against another Burrow, id, or ceremony ([relay.md](./relay.md) -> E2E framing owns the field order; `docs/specs/one-time.md` -> "Link" a one-time link's). **Application authentication binds to Noise's final handshake hash** — no parallel transcript, exporter, KDF, or nonce scheme. Sessions use the two `CipherState`s from `Split`, each from nonce zero, with empty associated data; routing metadata is never authenticated application content. **No rekey**: sessions expire on inactivity.
- **X25519 stays WebCrypto-only** (`generateKey` / `deriveBits` / `importKey`), **never a JavaScript curve** (rationale). **An X25519 rejection and an all-zero shared secret are one terminal handshake failure**, and the handshake refuses every later call rather than resuming on half-mixed state. SHA-256 and HMAC are WebCrypto; **HKDF is Noise's own HMAC construction** (section 4.3), never WebCrypto HKDF.
- **The hybrid suite's KEM is ephemeral ML-KEM-768 only**: a fresh keypair per handshake; every static, ACL identifier, and scanned or persisted key stays X25519 (rationale). **A FIPS 203 input-check failure and a ciphertext that does not decapsulate are the same terminal handshake failure** as an X25519 rejection.
- **ML-KEM-768 comes from the one bundled `mlkem` import** (`docs/specs/security-remote.md` -> "Trust boundary"; rationale).
- **ChaChaPoly is bundled** from an exactly pinned `@noble/ciphers` release (rationale). **The module header records the pin, the published audit, and what changed in the chacha path between the audited and the pinned release**; a version bump rewrites that note in the same commit.
- **Every message — handshake and transport — is capped at 65,535 bytes** on write and read, the tag counted. The 96-bit nonce is `00000000 || little_endian_u64(n)` with `2^64-1` reserved, so **counter exhaustion is a hard error, never a wrap**, and **a failed decrypt does not advance the counter** (rationale).
- **Any failure ends the session**: authentication or decryption failure, replay, gap, reordering, version mismatch, or counter exhaustion. Relay errors stay generic availability errors and never trigger a fallback.
- The vectors: `docs/specs/security-remote.md` -> "Trust boundary" (rationale).
- **Only `createClientHandshake` passes the `suite` option, and builds the one production initiator**, which `scripts/e2e-lint.mjs` holds. On a responder the option is a test hook fixing the one suite accepted; **ephemeral injection** (`e` and the KEM randomness) is the other, which production never passes.

Source of truth: `remote-lib-common/src/security/noise.ts`, `remote-lib-common/src/security/ml-kem.ts`, `remote-lib-common/src/security/noise-transport.ts`, pinned by `remote-lib-common/test/noise.test.mjs` and `remote-lib-common/test/ml-kem.test.mjs` against the attributed vectors in `remote-lib-common/test/vectors/`.

## Burrow identity

**Each Burrow mints one permanent Noise static at enrollment**, before the request and never in it: `noiseStaticPrivateKey` (PKCS#8, base64url) and `noiseStaticPublicKey` (raw 32 bytes, base64url) ride in the enrollment record, landing exactly where `burrowToken` does (`docs/specs/security-remote.md` -> "Credentials at rest"). The Burrow's local label rides there too, reaching a Client only inside an encrypted outcome.

- **A runtime that cannot mint one does not enroll, and the mint runs *before* the exchange**, since a successful `POST /api/burrow/enroll` is not undoable by the Burrow (rationale).
- **Both halves, always.** `isEnrollment` rejects a missing half, a malformed encoding, or a wrong decoded length.
- **Whatever consumes the static checks that the halves correspond** (`deriveNoiseStaticPublicKey`), failing loudly; what a mismatch does is `docs/specs/security-remote.md` -> "Trust boundary". An enrollment carrying no usable static reads as un-enrolled — the entire Burrow-state version.
- `BurrowRuntime` imports the private half **nonextractably**, never re-exports it, and the PKCS#8 in the state file is the only copy that leaves WebCrypto.

**X25519 is probed, not assumed.** `probeNoiseSupport` runs one `generateKey` and one `deriveBits`, and **every rejection — a missing WebCrypto included — is `false`, never a throw** (rationale). **Runtimes are gated, not degraded**: Pocket runs the same probe before sign-in, setup, pairing, or connection and shows a fixed upgrade requirement on `false`, performing no remote operation ([pocket-app.md](./pocket-app.md)).

Source of truth: `remote-lib-common/src/security/noise.ts`, `isEnrollment` / `performEnrollment` in `lib/src/remote/burrow/enrollment.ts`, `BurrowService.#hasUsableNoiseStatic` in `lib/src/host/remote/service.ts`.

## Client static loss

**Never treat browser storage as permanent.** An iOS browser tab is the weakest, an Android tab is generally durable, and an installed PWA is the preferred mode on both (rationale).

**Loss is expected, and recovery is a re-run of the normal flow**: scan a fresh setup code, generate a new per-Burrow static, pair again, optionally [revoke](#revocation) the old one. **Nothing is compromised** — the lost key authorized nothing without its paired passkey.

## Residual metadata

**No traffic-analysis resistance, per-Burrow unlinkability, or metadata anonymity is claimed.** The Relay still observes account and passkey authentication data, IPs, Burrow IDs and online state, routing relationships, every session's reauth exchange, push endpoints, timing, ciphertext sizes, and volume — **the last three only while the Relay is carrying the session**, since a session that has switched to the [direct path](#direct-path) leaves it the fact of the session and each end's liveness and nothing else. Two leaks follow and are accepted rather than closed (rationale): Client→Burrow timing exposes inter-keystroke timing on a relayed session while keystroke *values* stay encrypted, ending at the switch — which in exchange shows each paired peer the other's addresses, until then known only to the Relay — and one `PushSubscription` per worker scope lets a shared endpoint correlate every `deliveryId` one Pocket profile registers across Burrows. A push carries no counter, so a Relay that kept an envelope can re-deliver it ([Push sealing](#push-sealing)). A connection that rode a [presence window](#presence-window) makes no reauth exchange and answers sooner, so the Relay can tell it from one that proved. A [Relay-named revocation](#relay-named-revocation)'s question shows it which of the account's passkeys a Burrow has paired.

**Hosted's Relay observes what the self-host Relay does**, each account's in its own `RelayRoom` ([hosted.md](./hosted.md) -> "Relay sockets"), **and keeps the label each computer enrolled under** for the account page ([hosted.md](./hosted.md) -> "Burrow enrollment"); a Client never reads it from a Relay.

**Hosted's one-time rendezvous observes each room's timing, both ends' IP addresses, the room id, and the size and count of the handshake frames it forwards** — never plaintext, and nothing once the session is direct ([One-time connection](#one-time-connection)).

## Future

**Scope: pairing-secret** — [Pairing secret](#pairing-secret): a connection needs a secret minted at pairing beside the Client static, push is sealed under it, and every phone paired before it pairs again.

**Scope: noise-ik-sunset** — on or after 2027-01-01, after **Scope: pairing-secret**, in order:

1. The Client stops sending IK: `createClientHandshake` always chooses a hybrid suite; a `v` `1` pairing code or one-time link is refused as from a computer whose Dormouse is too old to connect, and a record holding no pairing secret reads as `pairing-required` without a handshake. The IK-session notice and `docs/specs/security.md`'s matching known gap go with it.
2. Raise the floor in `hosted/desktop-compat.json` to the first release that carries the dual-accept responder, by a reviewed edit (`docs/specs/hosted.md` -> "Desktop compatibility").
3. Deploy Hosted before the next desktop release (`docs/specs/deploy.md` -> "Release checklist").
4. Delete the IK suite with the connection responder's IK denial (its length dispatch: it reads message 1 as at least its overhead again, so a payload is allowed again), `NOISE_INITIATOR_SUITE`, the `suite` option (the suite then follows from whether a pairing secret is given; fold `suite` back into the lint's selector ban), the link `v` `1`, the static-static push seal and the worker's use of it, `scripts/e2e-lint.mjs`'s IK allowances, and the tests and rationale entries that exist for the transition; make `NoiseEphemerals.kemSeed` required again.

**Scope: remote-trust-followups** — [Device verification](#device-verification).

### Pairing secret

It closes two of the three things [Noise suite](#noise-suite) leaves classical in a hybrid session, X25519-only authentication of a paired connection and the static-static push seal, and defuses the third, the phone's static under X25519 alone in message 1 (rationale). Passkeys, one-time connection, and the pairing ceremony's own authentication are unchanged.

- **Connections run `Noise_IKhfs+psk2_25519+MLKEM768_ChaChaPoly_SHA256`**: the hybrid suite with revision 34's `psk2` modifier, `<- e, ee, ekem1, se, psk`, its modifiers in alphabetical order (§8.1), since their order changes no token. As §9.2 requires of a PSK handshake, every `e` is followed by `MixKey(e.public_key)`; `e1` and `ekem1` are processed exactly as without a PSK (rationale). Pairing and one-time stay on the hybrid suite with no PSK.
- **Each `BurrowAclRecord` holds one 32-byte seed**, CSPRNG output minted in `#approvePairing` with the record and saved with it, **sent nowhere but its own pairing outcome** — never to the Relay, a webview, or the access log. **Both ends use only two subkeys derived from it**: HKDF-SHA-256 over the seed, empty salt, `info` the `lengthPrefixedConcat` of `dormouse/pairing-secret/v1`, `handshake` or `push`, the `burrowId`, and the base64url Client static, 32 bytes each.
- **A `v` `2` pairing's success outcome carries the seed**, base64url, in the same padded control message, and a `v` `1` one carries none; Pocket refuses either the other way round as `burrow-error`. **Pocket keeps the two subkeys as nonextractable HKDF `CryptoKey`s** in the record's private part, stored as its Client static is ([Client statics](#client-statics)), **never the seed** and never in a metadata summary.
- **The handshake subkey is the `psk`, mixed by WebCrypto HKDF** (`salt` the chaining key, empty `info`, 768 bits), the one WebCrypto HKDF in `noise.ts`: it equals Noise's `HKDF(ck, psk, 3)`, so the key never leaves WebCrypto (rationale).
- **The Burrow fixes a ceremony's suites from its `E2eKind` before reading message 1**: a pairing accepts the hybrid suite alone, as does the one-time runtime; a connection accepts the PSK suite (1,296 bytes), or IK (96 bytes) only to deny it. **A Client sends the PSK suite for a record holding the secret and IK for one without**, which only a computer at 2.1.0 or older completes.
- **Must take the `psk` from the newest record holding the static message 1 authenticated, revoked or not, and run the conjunction on that record alone**, so a revoked phone completes the handshake and reads `pairing-required`. A static no record holds gets message 2 under a random secret and allocates nothing; its phone reports unavailable at once (rationale).
- **An IK connection is never authorized**: its message 2 offers the window, so the phone asks no passkey, and its first transport message gets `pairing-required` whatever it carries, with no challenge issued, proof verified, or window opened (rationale).
- **A record without a seed is dropped at read**, as a pre-cutover one is ([Burrow Authorization](#burrow-authorization)): every phone paired before this pairs again, and the Burrow never seals static-static.
- **The push key is `HKDF-SHA-256(ikm = push subkey, salt, info = "dormouse/push/v2", 32)`**, otherwise as [Push sealing](#push-sealing). **The envelope keeps `v` `1`**, so neither Relay changes, and **the worker picks the key by its own record, never by the envelope**: the push subkey where the record holds one, else the static-static seal of a computer at 2.1.0 or older (rationale).
- **`acceptsHybrid` goes**, from `ConnectionOutcomeV1` and `KnownBurrowV1`, with `#learnAcceptsHybrid`: the secret says which suite a record takes, and the IK-session notice marks every IK session.
- Promotion also rewrites `docs/specs/security-remote.md` (the channel line, S177, S184, S187, S199, S229, and the Burrow ACL row of "Credentials at rest"), `docs/specs/security.md` (the X25519-break and record-now-decrypt-later entries), `docs/specs/relay.md` (the `v` field and the self-host update rule), and `docs/specs/pocket-app.md` -> "What Pocket stores", and gives `scripts/e2e-lint.mjs` the PSK suite's name and an optional-secret ban.

### Device verification

`getUserMedia` inside a Home Screen web app is observable only on a real iOS device, and without it the install has only the paste field. The Client-static storage format surviving an app and phone restart is no longer open: the v3 Home Screen report is in [Client statics](#client-statics)'s rationale and in [pocket-app.rationale.md](./pocket-app.rationale.md).
