# One-time connection — rationale

Evidence for `docs/specs/one-time.md`, keyed by its headings.

## Link

**Why the phone never refuses a link on its own clock (2026-11).** The expiry is written on the laptop's clock and was checked on the phone's, so a laptop five minutes slow — a WSL2 VM after the Windows host slept, a resumed VM, time sync blocked — had every fresh link refused the moment it was shown, with copy that sent the person to make another link that would fail the same way. The Burrow checks its own copy at the request and the approval, and the room refuses a join past its `expiresAt` with 4010, each on the clock that wrote the deadline, so the phone's check protected nothing. The phone's own bound is a duration from the tap, which no room outlives, so a dead link still fails promptly on the room's refusal. A tolerance like pairing's `INVITATION_CLOCK_SKEW_MS` was rejected for this path.

## Hosted rendezvous

**Why the room reads nothing.** A room that parsed a frame would have started to act on what a handshake says, and a room that logged or stored one would keep handshake ciphertext past the handshake.

**Why the count includes dropped frames.** A Burrow's frames before any phone joins go nowhere, but each one still wakes the object. Counting them bounds the room's wake-ups, not just its forwarding, and a real Burrow sends nothing before the phone's first message anyway.

**The Origin rules are abuse control, not authorization.** Every browser sends `Origin` on a WebSocket handshake, and Node's `WebSocket` sends none unless given one (measured on Node 24.18, 2026-09-28), so refusing any `Origin` on the Burrow route keeps a web page from minting rooms from its visitors' addresses. The client route's exact `APP_ORIGIN` keeps other sites from joining. A non-browser client can forge either header; what authorizes a session is the Noise handshake against the link's one-use key and the laptop's confirmation.

**Why IPv6 is limited by its /64.** A single subscriber commonly holds a whole /64, so a per-address key would give one client 2^64 fresh limits. An IPv4-mapped address names one IPv4 client, and its /64 is all zeros: keyed by that, every such client in the world would share one limit. Only the mapped prefix is unwrapped, since keying any address with a dotted tail by its last 32 bits would give a /64's holder 2^32 fresh limits.

**Why a refusal is accepted outside hibernation.** Measured in workerd 1.20260908.1 under Miniflare, 2026-09-28: when an object closes a hibernatable socket from any event but that socket's own, the close frame arrives at once but the TCP connection is dropped only when the object goes idle, about ten seconds later, and a WHATWG or `ws` client fires `close` only then. A refused socket accepted with `accept()` and closed in the same request drops promptly. It also never reaches `webSocketClose`, which would otherwise end the room it was refused from. The same lag applies to the end an ending closes from the other end's event (4013, 4014, 4015); production behavior is unverified. The suite reads close frames over a bare socket for this reason.

**Cost** (Cloudflare Durable Object pricing, checked 2026-09-28). Waiting for a phone costs nothing: the Burrow socket is hibernated and pings are answered without waking. A connection's handshake is about 10–20 incoming messages, billed 20:1 so under one request, and a few seconds awake, about 1–4 GB-s at 128 MB. The free plan's 13,000 GB-s and 100,000 requests a day cover thousands of connections a day; Workers Paid's 400,000 GB-s and one million requests a month cover about 100,000 a month. One room's worst case is bounded by the message cap and the deadline (about 40 GB-s, about $0.0005), and the number of rooms by the per-address mint limit.

## Phone page

**Why the page has an origin of its own.** Pocket's origin holds a paired phone's records and keys, and the page renders bytes from whoever made the link, so sharing an origin put a future XSS in shared rendering one stranger's link from those keys, with no pairing. No path to it existed when the page moved (`oneTimePagePolicy`, no HTML sink in the shared rendering); the move removes the shared origin as a condition. The page needs no Pocket storage or WebAuthn, so it gives up nothing.

**Why the sandbox keeps `allow-same-origin`.** Without it the page runs in an opaque origin, so its WebSocket handshake carries `Origin: null`, which the client route refuses. Chrome logs "An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape its sandboxing" for the pair even on a top-level document (measured in agent-browser's Chrome, 2026-09-28); a top-level document has no parent to escape through. The sandbox grants forms, modals, and downloads so the frames under it may have them, and popups for the page's own link modal, and still withholds top navigation; `form-action 'none'` is what stops a form submission. It was the one console entry on the ready, expired, and invalid screens; no directive reported a violation, and a tap's socket to the client route and a WebAssembly compile both ran.

**Why the page reloads on `hashchange`.** Opening a link in the tab already showing `/connect/` changes only the fragment, which a browser treats as a same-document jump: measured in agent-browser's Chrome, 2026-09-28, the page stayed on its "invalid" screen with the new link left in the address bar.

**Why the page names the device rather than borrowing Pocket's label.** Pocket names its install mode, "Dormouse Pocket (browser)" or "(Home Screen)", because one phone can hold two Client identities. The one-time page holds none, and the end-to-end run (standalone harness, 2026-09) showed the laptop's approval modal calling a one-time phone "Dormouse Pocket (browser)", an app it never opened. A device the page cannot name falls to "Phone browser", which is also what the Burrow shows for any label outside the set.

## Links from older builds

**Why a redirect rather than the old page for a grace period.** A browser applies the request's fragment to a `Location` that has none (RFC 9110 §10.2.2), and `parseOneTimeLinkUrl` reads only the URL the page arrived at, so an older build's link needs nothing from the relay's origin but the redirect: no window remains in which the old page has to render. Measured in Chrome, driving a real 308 from a local relay Worker to a local try Worker, 2026-11-02.

**Why 308 with `no-store`.** A browser that cached the move could not be sent back if a release were rolled back past it.

## Service and hosts

**Why a service announces its one-time state as it starts.** A UI can outlive the service instance it heard from: a VS Code window that takes the broker over from one with a phone connected, or a restarted sidecar. Its panel kept showing that phone with End, on a connection gone with its window, until someone pressed End (review, 2026-09).

## Laptop UI

**Why nothing re-opens on a timer.** The Relay's "Set up a phone" panel re-mints shortly before its code expires, because a setup code is replaced without anyone noticing. A one-time link cannot be: each open mints a room and a one-use key, and a link someone already sent to their phone would die under them. An expired link waits for New link instead, and the runtime ends it `expired` on its own clock.

**Why `ended {user-ended}` renders as idle.** Only this machine produces that reason — End, Cancel, or the service shutting down; a replaced runtime ends unannounced — so there is nothing to tell the person who did it. Reporting it would make Cancel two clicks, Cancel then Done, and sending that second `oneTimeEnd` on the user's behalf could, in VS Code, end a link another window opened between the two commands.

**Why the indicator starts at `connecting`.** The modal has been answered by then, so the phone is authorized, and with Settings closed the Baseboard is the only place to stop it during the direct deadline.
