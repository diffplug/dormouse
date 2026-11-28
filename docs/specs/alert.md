# Alert Spec

> - See `docs/specs/glossary.md` for Session / Pane / Door vocabulary.
> - Owns the Session Activity layer — the ring and its three sources, program status (`OSC 7501`), engagement, TODO, notification text and its sanitization, the two alarm sinks, and the Workspace union projection — and which alert state shows when; how each looks lives at its component. `docs/specs/layout.md` defers here for all alert/TODO behavior.
> - Defers placement and any size another module relies on to `docs/specs/layout.md`, the renderer ↔ host wire (`alert:command` and the `alert:*` events) to `docs/specs/transport.md`, and push sealing to `docs/specs/remote-security-model.md`; the await's own messages are stated here.

**Must preserve Activity across minimize/reattach** (glossary I3). **Never give a browser Surface an Activity machine**: it never rings, and carries only a user-set TODO flag, destroyed with that Surface.

Dormouse can owe the user attention in three ways. Each is a source of the Session's one ring, a latch held until cleared (Clearing And TODO):

| Source | Rings when | Detail |
|---|---|---|
| `status` (Program status) | a program reported a record blocked, done, or error | the most urgent attention record, as `OSC 7501` |
| `report` (Terminal reports) | the PTY emitted `BEL`, `OSC 9`, `OSC 99`, or `OSC 777` while not reporting | the sanitized report |
| `exit` (Command-exit Track) | a seen command exited | `COMMAND_EXIT` |

## Non-goals

- **Never raise native OS notifications on the machine Dormouse runs on**, nor a progress-bar widget. The one local audible channel is the opt-in spoken alarm below, which says a Pane name and nothing else; Dormouse plays no sound effects. Push is the exception and goes only to a remote paired phone.
- **Never introspect the process tree** for command-exit alerts; normalized terminal semantic events are the reliable input.

## Public State

Public `status` is a projection — first match wins:

1. `ALERT_RINGING` if the ring is active.
2. `COMMAND_EXIT_ARMED` if command-exit alerting is armed.
3. Otherwise `IDLE`.

Beside it, `phase`, `progress`, and `records` (Program status).

**Must identify each unresolved summons with an `episode` id and start time**: one per Ringing stretch of the Ring (Completion events → State machines).

**Must send realms only changes to ringing, `episode`, `todo`, `notification`, `awaited`, `phase`, `progress`, or `records`** (rationale).

**Persist only** `todo` and the sanitized `notification` (plus `status` for diagnostics):

- **Must persist an unacknowledged ring as a TODO** with its detail, unless that detail is blocked, even when a host re-saves the snapshot.
- **Never persist a blocked ring's detail**, nor a `notification` without a TODO.
- Every spawn starts the id's alert state over; a cold restore carries those two on the pane's spawn (`SpawnPtyOptions.alert`), seeded before the PTY spawns, and a live resume keeps the host's. **Never recreate a ring, a progress cycle, a record, or a command-exit arm on restore.**
- **Must read a notification this build cannot validate as none, keeping the pane** (rationale).

**Must retain host Activity before xterm initialization and clear it on Session disposal.**

**A retired id must stay retired**: a host removes the alert entry in the same turn as its kill, and **never lets anything the killed generation emits, or a control racing the kill, revive it**; only a respawn under the id does (rationale).

Source of truth: `AlertState` / `SessionStatus` in `lib/src/lib/alert-manager.ts`; `toPersistedAlertState` / `normalizePersistedAlert` in `lib/src/lib/session-types.ts`; `respawn` in `lib/src/host/alert-host.ts`.

## Engagement

Three separate signals, never one lease (rationale):

| Signal | Of | Holds while |
|---|---|---|
| Presence | a viewer — one renderer realm: a VS Code webview, a standalone window, the fake adapter | its window is focused and visible, with typing, pointer (down or move), wheel, or IME composition anywhere in it within `inactivityTimeoutMs` |
| Focus | a viewer | the terminal Session its visible Wall points at: the passthrough pane, or the source of an open terminal context — never a command-mode selection, a Door, a browser Surface, or a hidden Workspace |
| Acknowledge | a Session | a human gesture on it, below |

A Session is engaged while some present viewer focuses it.

- **Must compute presence in the renderer and report transitions only**: an input event only stamps a time, and the host keeps no presence timer.
- **Must treat a blur as a leave only when it is real** (`docs/specs/layout.md` → Corner cases #2).
- **An iframe Surface or pane webview holding focus must keep presence from lapsing `idle`**, its input never reaching the window; a blur behind it is a `leave` at the next deadline (rationale).
- **Must keep engagement per viewer**, deduped at the renderer, so one viewer's leave never disengages a Session another viewer engages. An absent viewer reports no focus change.

| Gesture | Acknowledges |
|---|---|
| typing into the pane (CSI/SS3 key encodings included), a reported wheel tick, a paste, the mobile input bar or a gesture key, a remote Client's write | with input |
| a Pane body or header click, zoom or unzoom, the dev-server chip, a Workspace tab's TODO pill on the member it enters, entering passthrough by keyboard, a Door click or `Enter`, a mobile tap | without input |
| a terminal reply, a hover or button report, `d` reattach, a spawn, split, or promotion, a `dor` reveal, an embed focusing itself, DOM focus alone | nothing (rationale) |

- **Must write all human-originated PTY input through `writeUserInput`**, the mobile input bar's included: it carries `userInput`, and the host acknowledges it with input before the bytes reach the PTY, in the one message (rationale).
- **A remote Client's write must acknowledge the same way unless it holds only hover or button reports**, the Burrow having dropped a mirror's terminal replies (rationale).
- **Never create an Activity entry to acknowledge**, the host's one check, so a browser Surface keeps its own TODO.
- **User input must open the echo window** (`cfg.alert.echoWindow`) even when acknowledging clears nothing, an aux terminal's included. Output inside it is ignored entirely, and a `report` or `exit` completion inside it neither rings nor is held, though an await may still claim it (Dispatch; rationale); **a `status` completion must ignore it** (rationale).

Source of truth: `setViewer` / `acknowledge` in `lib/src/lib/alert-manager.ts`; `createPresenceTracker` in `lib/src/lib/presence.ts`; `retainEngagementReporter` in `lib/src/lib/engagement.ts`; `writeUserInput` in `lib/src/lib/terminal-lifecycle.ts`; `alertedPty` in `lib/src/host/owner-pty.ts`. Pinned by `lib/src/lib/alert-engagement.test.ts`.

## Completion events

**Must dispatch every completion as a `CompletionEvent` before any suppression runs** — a `status` or `stopped` completion, a command finish, and a direct notification (rationale). **A claimed event must never ring, set TODO, or store an `ActivityNotification`.** A ring shows as soon as it opens, whatever the output (rationale).

### State machines

**Must keep these diagrams the whole alert model**: every transition the code makes is an edge, so a change to one changes its diagram. They are one system: a machine's edges fire on what another emits; the overview below draws the main wires only. An edge reads trigger, then — what it emits.

```mermaid
flowchart TD
  P["Viewer presence"] -- "Present, focus" --> EN["Engagement"]
  ECHO["Echo window"] -- "gates output" --> TRK["Output tracker"]
  REC["Records"] -- "a record, or none left" --> LAT["Reporting latch"]
  REC -- "blocked, working" --> PH["Phase"]
  PR["Progress cycle"] -- "Active" --> PH
  TRK -- "Busy" --> PH
  REC -- "status" --> DIS{{"Dispatch"}}
  PH -- "stopped" --> DIS
  CMD["Foreground command"] -- "command finish, seen or unseen" --> DIS
  REP["text reports and BEL"] -- "report, unless reporting" --> DIS
  DIS -- "claimed" --> AW["Await"]
  DIS -- "ring, hold" --> L
  REC -- "detail, withdraw" --> L
  AW -- "withdraw" --> L
  EN -- "idle, leave, focus moves on" --> L
  P -. "any viewer Present" .-> L
  EN -- "Engaged: Seen" --> CMD
  L -- "idle, or no viewer Present after a leave: held sources" --> DIS
  VB["gestures and verbs"] --> L
  VB -- "gesture with input" --> ECHO
  subgraph L["Latches"]
    RING["Ring"]
    HOLD["Hold"]
    TODO["TODO"]
  end
  L -- "episode" --> DEL["Delivery and speech"]
```

Terms:

- **gesture** — an acknowledging gesture (Engagement), *with input* or *without*.
- **verb** — a gesture, dismiss (`a`), the TODO pill, or `t` (Clearing And TODO).
- **output** — a painting chunk outside an Open echo window (Output tracker). Any other chunk changes nothing.
- **gated** — the output tracker's gate (Output tracker).
- **idle**, **working**, **blocked**, **done**, **error** (Record machine) — an `OSC 7501` report of that `state` for the record's `id`; **dropped**, a `state=clear` naming it, an ancestor, or no `id`, the record cap evicting it, or a boundary or `RIS` dropping it (Program status).
- **working source** — anything that makes `phase` `working` (Program status).
- **blocked detail** — a ring's or hold's detail that is a `blocked` record.
- **withdraw** — an await consumes that source, or no attention record remains while `status` is one; never an acknowledgement.
- **command boundary** — a command start or finish, a prompt, or PTY exit.
- **episode** — one Ringing stretch of the Ring.

Destroying, restarting, or restoring a Session starts each of its machines over, a restored TODO excepted.

Dispatch — each completion takes the first exit that applies:

```mermaid
flowchart TD
  C["status, stopped, command finish (seen or unseen), or report"] --> H{"an aux terminal Session?"}
  HS["a held source"] --> H
  H -- yes --> X["dropped"]
  H -- "no, held" --> G
  H -- no --> A{"an await in Grace or Parked accepts it?"}
  A -- yes --> W["claimed"]
  A -- no --> E{"echo window Open, and not status?"}
  E -- yes --> X
  E -- no --> R{"a status, a command finish from Seen, or a report?"}
  R -- no --> X
  R -- yes --> G{"Engaged?"}
  G -- yes --> HD["hold"]
  G -- no --> RG["ring"]
```

Each viewer:

```mermaid
stateDiagram-v2
  state "Viewer presence" as Viewer {
    [*] --> Absent
    Absent --> Present: activity, or focus or visibility returns, in an active window
    Present --> Present: activity, or its focus moves
    Present --> Absent: idle — no activity for the inactivity timeout, no iframe or pane webview holding focus
    Present --> Absent: leave — a real blur, hide, or the realm ends
  }
```

Each Session runs all of these at once:

```mermaid
stateDiagram-v2
  state "Engagement" as Engagement {
    [*] --> NotEngaged
    NotEngaged --> Engaged: a Present viewer focuses it
    Engaged --> NotEngaged: idle — its last focusing viewer goes idle
    Engaged --> NotEngaged: leave — its last focusing viewer leaves
    Engaged --> NotEngaged: focus moves on — its last focusing viewer, still Present, focuses elsewhere
  }
```

```mermaid
stateDiagram-v2
  state "Echo window" as Echo {
    state "Shut" as EchoShut
    state "Open" as EchoOpen
    [*] --> EchoShut
    EchoShut --> EchoOpen: a gesture with input
    EchoOpen --> EchoOpen: a gesture with input, restarting it
    EchoOpen --> EchoShut: echo window elapses
  }
```

```mermaid
stateDiagram-v2
  state "Output tracker" as Tracker {
    [*] --> Quiet
    Quiet --> Busy: output while gated, kept up without a pause past the busy delay
    Busy --> Busy: output
    Busy --> Quiet: silence
    Busy --> Quiet: a command boundary, a host interrupt, or reporting starts
  }
```

```mermaid
stateDiagram-v2
  state "Progress cycle (OSC 9;4)" as Progress {
    [*] --> NoCycle
    NoCycle --> Active: normal below 100, warning, or indeterminate, while not reporting
    Active --> Active: another of those
    Active --> NoCycle: normal 100, clear, or error
    Active --> NoCycle: a command boundary, a host interrupt, or reporting starts
  }
```

Each record, by `id`:

```mermaid
stateDiagram-v2
  state "Record" as Record {
    [*] --> Absent
    Absent --> Idle: idle
    Absent --> Working: working
    Absent --> Blocked: blocked — status
    Absent --> Done: done — status
    Absent --> Error: error — status
    Idle --> Working: working
    Working --> Idle: idle
    Idle --> Blocked: blocked — status
    Idle --> Done: done — status
    Idle --> Error: error — status
    Working --> Blocked: blocked — status
    Working --> Done: done — status
    Working --> Error: error — status
    Blocked --> Idle: idle
    Blocked --> Working: working
    Blocked --> Blocked: blocked, another kind or msg — status
    Blocked --> Done: done — status
    Blocked --> Error: error — status
    Done --> Idle: idle
    Done --> Working: working
    Done --> Done: done, another msg — status
    Done --> Blocked: blocked — status
    Done --> Error: error — status
    Error --> Idle: idle
    Error --> Working: working
    Error --> Error: error, another msg — status
    Error --> Blocked: blocked — status
    Error --> Done: done — status
    Idle --> Absent: dropped
    Working --> Absent: dropped
    Blocked --> Absent: dropped
    Done --> Absent: dropped
    Error --> Absent: dropped
  }
```

```mermaid
stateDiagram-v2
  state "Reporting latch" as Latch {
    [*] --> NotReporting
    NotReporting --> Reporting: a report leaving any record standing
    Reporting --> NotReporting: a command boundary, RIS, or a report leaving no record
  }
```

```mermaid
stateDiagram-v2
  state "Phase" as Phase {
    [*] --> None
    None --> Working: a working source starts
    None --> Blocked: a record goes blocked
    Working --> Blocked: a record goes blocked
    Blocked --> Working: no record blocked, a working source standing
    Blocked --> None: no record blocked, no working source
    Working --> None: no working source left — stopped, unless an attention record stands, reporting starts over inferred work, or the PTY exits
  }
```

```mermaid
stateDiagram-v2
  state "Foreground command" as Command {
    [*] --> NoCommand
    NoCommand --> Seen: start while Engaged
    NoCommand --> Unseen: start while NotEngaged
    Unseen --> Seen: Engaged, or a gesture
    Unseen --> NoCommand: finish, prompt, or PTY exit — an unseen command finish
    Seen --> NoCommand: finish, prompt, or PTY exit — a command finish
    Unseen --> NoCommand: host interrupt, or another start before its own start edge
    Seen --> NoCommand: host interrupt, or another start before its own start edge
  }
```

```mermaid
stateDiagram-v2
  state "Ring" as Ring {
    [*] --> NoRing
    NoRing --> Ringing: ring — an episode opens
    Ringing --> Ringing: ring, detail only if richer, a record change, or withdraw leaving other sources
    Ringing --> NoRing: a verb — the episode ends
    Ringing --> NoRing: withdraw of its last source — the episode ends
  }
```

```mermaid
stateDiagram-v2
  state "Hold" as Hold {
    [*] --> NoHold
    NoHold --> Held: hold
    Held --> Held: hold, detail only if richer, a record change, or withdraw leaving other sources
    Held --> NoHold: Engagement idle — each source back to Dispatch
    Held --> NoHold: Engagement focus moves on, or a verb
    Held --> NoHold: withdraw of its last source
    Held --> Leaving: Engagement leave
    Leaving --> Held: Engaged again
    Leaving --> Leaving: a record change, or withdraw leaving other sources
    Leaving --> NoHold: the leave grace elapses with no viewer Present — each source back to Dispatch
    Leaving --> NoHold: the leave grace elapses with a viewer Present, a verb, or withdraw of its last source
  }
```

```mermaid
stateDiagram-v2
  state "TODO" as Todo {
    [*] --> Off
    [*] --> On: restored
    Off --> On: t, or a hold or a gesture without input or dismiss while Ringing, neither on a blocked detail
    On --> On: hold, detail only if richer, or a gesture without input or dismiss while Ringing, taking the ring's detail — neither on a blocked detail
    On --> Off: a gesture with input, the pill, or t
  }
```

Each episode, each sink:

```mermaid
stateDiagram-v2
  state "Delivery" as Delivery {
    [*] --> Pending: the episode opens, the sink on
    [*] --> Spent: the episode opens, the sink off
    Pending --> Delivered: due, not blocked
    Pending --> Spent: due while blocked, the sink turned off, a demotion to aux terminal, or the episode ends
    Delivered --> [*]
    Spent --> [*]
  }
```

```mermaid
stateDiagram-v2
  state "Speech, once delivered" as Speech {
    [*] --> Queued
    Queued --> Dropped: the episode ends, or speech turned off, before the engine admits it
    Queued --> Silent: the engine never starts
    Queued --> Speaking: engine start — speaking
    Speaking --> Spoken: end, or error after start — spoken
    Speaking --> CutOff: the episode ends, or speech turned off
    Spoken --> [*]: the episode ends
  }
```

Each await:

```mermaid
stateDiagram-v2
  state "Await" as Await {
    state arrive <<choice>>
    state "Failed, absorbing nothing" as Failed
    [*] --> arrive
    arrive --> Failed: an invalid request or an aux terminal Session — cancelled
    arrive --> Failed: the Session already removed — died
    arrive --> Resolved: Ringing, else a hold, with a source it accepts — withdraw it
    arrive --> Resolved: under rest, an attention record standing — its state
    arrive --> Parked: Seen or Unseen, or phase Working under rest
    arrive --> Grace: otherwise
    Grace --> Parked: a command start, or phase becoming Working under rest
    Grace --> Resolved: grace elapses — idle
    Grace --> Resolved: claimed
    Parked --> Resolved: claimed
    Grace --> Failed: the ceiling — timeout, PTY exit or removal — died, a cancel, its realm ending, or disposal — cancelled
    Parked --> Failed: the ceiling — timeout, PTY exit or removal — died, a cancel, its realm ending, or disposal — cancelled
  }
```

- **A hold must set TODO at once**, unless its detail is blocked (Program status), and as soon as it stops showing a blocked record; a forgotten hold keeps its TODO (rationale).

Source of truth: `dispatchCompletion` in `lib/src/lib/alert-manager.ts`. Pinned by `lib/src/lib/alert-engagement.test.ts`.

## Await

An await parks on one Session until it finishes what it is doing, then reports why the wait ended.

`until` (`dor await`'s required `--until`) names how much evidence of completion the caller accepts — a permissiveness ladder.

| `until` | Resolves on | `cause` |
|---|---|---|
| `rest` | A record went blocked, done, or error; work stopped; the foreground command exited; or the Session emitted a notification | `blocked` / `done` / `error` / `idle` / `exit` / `bell` |
| `exit` | The foreground command exited. Nothing else | `exit` |

- **Never narrow `rest` to stopped work, nor widen `exit` past the exit** (rationale).

An await that finds nothing running or working, and sees neither start within its grace window, resolves `idle`: a resolution, not a failure (the Await machine; rationale). Absent shell integration "is a command running" is unanswerable, so an `exit` await there falls back to the grace window and resolves `idle` rather than erroring.

**Must resolve an arrival under `rest` on a standing attention record at once**, its `cause` the most urgent one's state, withdrawing nothing (rationale).

**Resolution must consume only the source it resolved on**, its `cause` from that source: `report` → `bell`, `exit` → `exit`; a claimed `status` gives its record's state, a claimed `stopped` `idle`.

- **Must skip the `exit` source while a foreground command is running** (rationale).
- **Never skip a report** — an `OSC 9` stays true until it is answered.

Absorption:

- **A consumed completion must never latch a ring** — no alarm treatment, no spoken alarm, no push; nothing quieter is substituted (rationale).
- **An await must never leave a TODO, nor clear a pre-existing one**, whether it parked before the report or after (rationale).
- **Claiming must be delivery**: once handed to an await the wait is settled and a later `cancel()` is a no-op — no release-after-claim, so the claim-to-read window is unacknowledged (rationale).

An await's grace window derives from `cfg.alert`; its ceiling is `dor await`'s `--timeout`, as `timeoutMs`.

- **Must enforce both host-side**, so no hop reaps a parked await early and no caller parks forever by lying about its deadline.
- The ceiling's bound, `MAX_AWAIT_TIMEOUT_MS`: `docs/specs/dor-cli.md` -> "Deadlines And Cancellation".
- **Must reject a non-finite, non-positive, or over-ceiling request rather than clamping it** — it settles `cancelled`, absorbing nothing; the webview handler rejects the same values with a visible error.

**Several awaits may park on one Session**: a completion goes to every await whose condition it satisfies, each resolving on the first qualifying signal after it registered.

An await crosses from the renderer to the host process that holds the manager, and the wait itself never leaves the host:

```mermaid
sequenceDiagram
  participant D as dor await
  participant R as renderer realm
  participant H as host AlertManager
  D->>R: control request await
  R->>H: await {realm-minted awaitId, id, until, timeoutMs}
  opt dor hangs up or server reaper fires
    R->>H: awaitCancel {awaitId}
  end
  H-->>R: alert:awaitResult {awaitId, outcome}
  R-->>D: resolved / timeout / died, or error if cancelled
```

- **The host must answer exactly one `alert:awaitResult` per await, to the realm that parked it**, a cancel included. **Must ignore an `awaitId` already parked in that realm**; a malformed `id` or `until` is answered `cancelled`.
- **A realm that ends — a disposed or recreated webview, a reloaded or closed window — must have everything it parked cancelled and answered by the host, synchronously** (rationale); a disposing adapter settles its own.
- The fake adapter runs the same host in process. The Pocket phone adapter has no `dor` and protocol-v1 carries no await, so it settles every request `cancelled` at once.

**A PTY exit or Session removal must resolve every waiter still parked as `died`**, after command-finish dispatch gets first chance to resolve normally. Manager disposal resolves every waiter as `cancelled`.

Source of truth: `awaitCompletion` in `lib/src/lib/alert-manager.ts`; `AlertCommand` / `AlertAwaitResult` in `lib/src/host/alert-protocol.ts`; `createAlertHost` in `lib/src/host/alert-host.ts`. Pinned by `lib/src/host/alert-host.test.ts`.

## Program status

A program reports its own state over `OSC 7501` (syntax and limits: `docs/specs/terminal-escapes.md` → Supported OSCs), as the Record, Reporting latch, and Phase machines draw.

- **Must keep a Session's reports as records keyed by `id` path**, the root `''` (no `id`) first, then in report order. Each report replaces its record whole; `state=clear` removes its subtree, every record with no `id`; an unknown `state` is ignored.
- **Must hold at most 64 records**, evicting the least recently reported.
- **A report identical to its standing record must change nothing** (rationale).
- **Must check the sequence length limit first**, the probe included.
- **Must refuse a report whole when its decoded text holds a control character, its base64 is bad, or it is over a limit**, in any occurrence of a repeated key; a malformed pair alone is skipped.
- **Must remove direction controls (`\p{Bidi_Control}`) from a `title` or `msg` and cut it to 256 code points** before comparing the report with its record.
- **Must drop records at every command boundary and `RIS`** (a terminal reset), `done` and `error` surviving all but a command start and `RIS`.
- **Must answer the probe** (`OSC 7501 ; ?`), an aux terminal included.
- Known limit: in a shell without command boundaries, a killed program's `working` record stands until PTY exit or `reset`.

**While reporting** (the Reporting latch), **`BEL`, `OSC 9`, `OSC 99`, and `OSC 777` must raise nothing** — no ring, hold, TODO, notification, or await claim — and `OSC 9;4` is ignored (rationale); Pane labels still read `OSC 9`.

`phase` is `blocked` while any record is, else `working` while any record is, a progress cycle is Active, or the output tracker is Busy, else null. While `working`, `progress` is the percentage of the first `working` record giving one, else the cycle's, else null.

A record `blocked`, `done`, or `error` is an *attention record*; urgency runs blocked, error, done.

- **A report that lands a record in an attention state with a `(state, kind, msg)` it did not have must dispatch a `status` completion.** Its detail is an `OSC 7501` notification: `body` the `msg`, `title` null, and `status` the state and kind, from which UI picks a fixed phrase.
- **While `status` is a source of the ring or the hold, its detail must be the most urgent attention record**, re-derived on every record change.
- **A blocked detail must never set TODO**, neither a hold's at once nor a look at the ring, and leaves a standing TODO as it is (rationale).
- **`stopped` must reach only an await**, unclaimed dropped; the Phase machine emits it.

### Output tracker

- **Must feed only `phase`**, and through `stopped` an await: never a ring, hold, TODO, or notification (rationale).
- **Must turn Busy only on painting output kept up without a pause, never on one chunk** (rationale). Known limit: once Busy, a slow steady repaint holds it.
- **Must count output only while gated**: the foreground command's key names a `CODING_AGENTS` command and the Session is not reporting (rationale).
- **Must derive the key only from the shell-reported command line through `commandWatchKey`**, never the display title or keystroke fallback (`docs/specs/terminal-state.md` → Shell-integration injection; rationale); a shell that reports none never runs the tracker. **Never route the keystroke fallback into the `AlertManager`** (rationale).
- **Must count only output that changes the screen**: a chunk of only queries, mode and color changes, or cursor motion is not output (rationale), nor are theme changes, remounts, DOM reparenting, or selection.

Source of truth: `ProgramRecord` / `createProgramRecords` in `lib/src/lib/program-status.ts`; `OutputActivity` in `lib/src/lib/output-activity.ts`; the `OSC 7501` grammar in `lib/src/lib/terminal-protocol.ts`; `commandWatchKey` in `lib/src/lib/terminal-state.ts`; `CODING_AGENTS` in `lib/src/lib/coding-agents.ts`; `outputPaints` in `lib/src/lib/terminal-controls.ts`.

## Terminal reports

**Must apply a parse batch's reports, terminal resets, and command boundaries in stream order, timestamping its semantic events once** for both the `AlertManager` and the terminal-state store, at the host's parse site in both hosts, judging `phase` and publishing once per batch.

Sequence syntax lives in `docs/specs/terminal-escapes.md`; what each means here, outside reporting (Program status):

- Standalone `BEL` — stripped from visible output and creates `TERMINAL_BELL_NOTIFICATION`. **Must drop the generic bells only beside a text-bearing notification in the same parse batch, never for a progress event** (rationale). Multiple bells in one batch collapse to one notification, the last.
- `OSC 9` — the message becomes the body, title null. Empty sanitized messages are ignored. A number, alone or before `;`, is a ConEmu subcommand (`9;12`, a bare `9;9`) yielding neither notification nor title — except `9;4` below and `9;9;<cwd>` (`docs/specs/terminal-state.md`).
- `OSC 777` — only the `notify` subcommand is supported; unsupported subcommands and empty sanitized notifications are ignored.
- `OSC 99` (kitty) — chunked notifications keyed by `i`; completion rings once if the sanitized title or body is nonempty. Management payloads (`p=?`, `p=close`, `p=alive`) contribute no content.
- `OSC 9;4` progress — progress only: no title, body, urgency, id, app name, or action fields. **A cycle must never ring, hold, report, or change the ring, and the ring never changes it** (rationale).

  | Input | Behavior |
  |---|---|
  | active normal / warning / indeterminate | starts or updates the cycle |
  | `state=1, progress=100`, `state=2`, or clear | ends the cycle |
  | invalid state, missing percent for `1`/`4`, out-of-range percent | ignored |

Source of truth: grammars, parsing, sanitization limits, and `applyTerminalEvents` in `lib/src/lib/terminal-protocol.ts`; `createOwnerPtyStream` in `lib/src/host/owner-pty.ts`; `updateProtocolProgress` in `lib/src/lib/alert-manager.ts`.

## Command-exit Track

Command-exit alerting consumes normalized semantic command events from `docs/specs/terminal-state.md` (`OSC 133`, `OSC 633`, or equivalent) and **must not parse raw OSC itself**.

- A command start creates `commandExitWatch`; its seen lifecycle is the Foreground command machine (Completion events → State machines).
- **Must derive armed, never store it**: a seen command running while the Session is not engaged — public `COMMAND_EXIT_ARMED`.
- A prompt boundary with no finish event counts as the finish, with no exit code. **Never gate the ring on how long the command ran** (rationale).
- The `exit` source carries the `COMMAND_EXIT` notification: the summarized command and its exit code.
- A different command start, Session destruction, or the host's own interrupt (a reap, restart, preview retarget: `docs/specs/dor-tool.md` → Run end; or the shutdown capture) clears the watch without ringing. A command merely ending never withdraws `exit` or `report`.

Source of truth: `dispatchCompletion` in `lib/src/lib/alert-manager.ts`; `resolveCommandStart` in `lib/src/lib/terminal-state.ts`.

## Clearing And TODO

`todo` is a boolean reminder. **A ring must never set it**: a look at a ring without typing turns it into a TODO carrying the ring's detail, a completion the user was already looking at is one at once (Completion events), and dealing with it — typing, the pill — clears it (rationale). `notification` is the unresolved ring's detail, unless blocked over a TODO, else the TODO's.

Detail follows one richness order: `OSC 7501` > a text report (`OSC 9`, `OSC 99`, `OSC 777`) > `COMMAND_EXIT` > `BEL`. A new ring shows its own detail; a source joining an active ring or a hold replaces the detail only at an equal or higher rank (rationale), `status` deriving its own (Program status).

| Verb | Effect |
|---|---|
| acknowledge without input (Engagement), or dismiss (`a`, Pane Header) | clears the ring, leaving `todo` on with its detail, unless that detail is blocked (Program status); with nothing ringing or held, no change |
| acknowledge with input — any keystroke, wheel tick, paste, or drop — or clear TODO (a Pane header's pill click) | clears the ring; `todo` off, notification dropped, even if already off (rationale) |
| toggle TODO (`t`) | clears the ring; `todo` flips, on keeping the ring's detail, off dropping the notification |
| an await consumes a source (Await) | withdraws that source |
| no attention record remains (Program status) | withdraws `status` |

- **The user verbs acknowledge; a withdrawal must never acknowledge.** Each verb clears the ring and drops a hold; a withdrawal leaves `todo` and its notification as they stood.

Source of truth: `raiseRing` / `withdrawRingSource` / `clearRingForUser` / `ringToTodo` in `lib/src/lib/alert-manager.ts`.

## Live Workspace transfer

**A Session's alert state must never move**: the host's one manager and its delivery scheduler hold it (`docs/specs/standalone.md` → Alerts), and a transfer moves only where its `alert:state` and `alert:speak` are routed — the source until the mark, then the target, whose collection is answered with every listed Session's state.

- **Never spawn or kill over a departure, a refused arrival, or a hand-back**: a spawn starts the host's entry over and a kill or reap removes it, and releasing a Session is neither.
- **Never feed a replay to the manager**, whose host parse already did.
- Awaits survive a transfer; a seen command stays seen, so it arrives armed; the destination's viewers establish their own engagement.
- **Must discard this window's Activity copy on any target failure**, mount or no mount: the source goes on showing the Session.

Source of truth: `teardownSession` in `lib/src/lib/terminal-lifecycle.ts`; `planArrival` / `discardArrival` in `standalone/src/workspace-move.ts`. Pinned by `standalone/src/workspace-move.test.ts`.

## Alarm settings

Application alarm defaults are edited in Settings (Settings dialog). **Never fold another store reached from Settings into `AlertSettings`**, which is relayed wholesale to the host.

- **Must validate and clamp every field on read and on write, the host included** (`normalizeAlertSettings`), so a hand-edited `localStorage` blob or a hostile message can never install a `NaN` or absurd timer. Unknown keys are dropped and missing keys defaulted, so the blob evolves additively with no version field.
- **The host must hold the authoritative copy** (rationale): a realm seeds it, an edit relays the whole blob, and the host broadcasts the result, so every webview resolves workspace overrides against the same defaults. Wire contract and host revalidation: `docs/specs/transport.md`.
- **Must keep the inactivity timeout application-wide**: only delivery has Workspace overrides.

**Must resolve delivery policy from application defaults, then sparse Workspace overrides.** Speech/push enable and delay can override independently; `speakVoice` selects a Web Speech voice URI, missing inherits the system-voice default, and explicit null selects the system voice. Missing or unavailable voices fall back to the engine default without erasing the saved choice. Unknown/invalid overrides are dropped; finite delays share the application clamp.

**Must persist overrides in the Workspace's `PersistedSession.alertDelivery` in both hosts**, preserving them through rename, reorder, save, and live move. Reset removes overrides, restoring inheritance. A pane resolves its current parent Workspace; a pane without membership uses application defaults.

**The host must decide when to deliver, in `createAlertHost` beside the manager** (rationale):

- **Must deliver at most once per sink per episode**, due at the episode's start plus the Session's delay, never retried; a source joining delivers nothing; a sink turned off, a ring cleared, or a demotion to aux terminal first consumes it. Due but blocked also consumes it: speech while the Session is engaged (Engagement); push while any viewer is present (VS Code's window as a viewer: `docs/specs/vscode.md` -> "Workspaces"; rationale).
- **Enabling or promotion must never replay an episode**, one that began disabled included (rationale). Delay edits never move a deadline; speech reads the current voice at engine admission.
- **Each realm must publish every Session it shows** — Pane label and Workspace overrides — as one `sessions` op, label changes throttled (rationale).
- **A publication must overwrite each Session it names, whichever realm published it last, and never drop one the manager holds state for**; one its realm omits with none is forgotten (rationale). The host keeps each Session's entry until the Session is removed, through its realm's end and a respawn under its id; an unpublished Session uses the defaults.

**Never carry the ringing `ActivityNotification` in either sink.**

| Contract | Speech | Push |
|---|---|---|
| Performed by | The realm showing the Session, sent `alert:speak`; with none it is not spoken, and a missing backend is a silent no-op. | The host's own Burrow (Push notifications), only while enrolled, whether or not a realm still shows the Session. |
| Payload | Pane label via `toSpokenText`. | The label the realm last published, via `toPushText`, plus a fixed body. |
| Delivery identity | The episode the host named, rechecked at engine admission, plus native attempt identity; renderer-local `speaking` / `spoken`. | HTTP push tagged by Session id, so a newer ring replaces the prior notification. |
| After delivery | Clearing the ring cuts off speech. | Never recalled — another push would only replace one stale notice with another. |

Source of truth: `normalizeAlertSettings` in `lib/src/lib/alert-settings-model.ts`, its renderer mirror persisted at `dormouse:alert-settings` (`lib/src/lib/alert-settings.ts`); `resolveAlertDeliveryPolicy` in `lib/src/lib/alert-delivery-model.ts`; `createAlertDeliveryScheduler` in `lib/src/lib/alert-delivery-scheduler.ts`; `startAlertDelivery` in `lib/src/lib/alert-delivery.ts`. Pinned by `lib/src/lib/alert-delivery-scheduler.test.ts` and `lib/src/host/alert-host.test.ts`.

### Spoken alarms

- **Must replace high-entropy ASCII tokens with `REDACTED` locally before punctuation cleanup and truncation**, preserving `=` separators (rationale) — a heuristic, never a guarantee. Pinned by `lib/src/lib/redact-high-entropy.test.ts`.
- **Must sanitize the label before it reaches the engine** (`toSpokenText`; security, not tidiness — rationale): all Unicode punctuation, symbols, and `Other` characters (including controls, bidi controls, and zero-width formats) become spaces, except apostrophes, which are elided so contractions survive; letters, numbers, and their combining marks from every script remain. Whitespace collapses, the result is capped in code points, and an empty result falls back to `terminal`.
- **Delivery state must follow actual engine callbacks, not queue admission**: `start` publishes `speaking`; `end`, or `error` after a real start, publishes `spoken`; an utterance that never starts publishes neither.
- **Clearing the ring mid-sentence must cut the utterance off** — silence the engine, not merely un-render the overlay. "Mid-sentence" is the sink's own record that an utterance started, never the rendered `speaking` state.
- **Must remove a resolved or disabled pending job before engine admission**, never cutting another pane's current utterance; one utterance plays at a time per renderer (`SpeechQueue`).
- `speaking` / `spoken` remains only while the originating episode is unresolved: any action that resolves the ring (Clearing And TODO) clears it, killing the Session included, while visibility, hover, and command-mode selection do not. **Never persist it or send it to the host**, so restore/reconnect cannot recreate it.

Source of truth: `toSpokenText` / `startAlertSpeech` in `lib/src/lib/alert-speech.ts`; `SpeechQueue` in `lib/src/lib/speech-queue.ts`; `redactHighEntropyTokens` in `lib/src/lib/redact-high-entropy.ts`.

#### Managed voice

Every rule above holds for both engines.

- **Must try managed voice first while the adapter's `managedVoice` status says a token is saved** (`docs/specs/transport.md` → "Managed voice"); otherwise the utterance goes straight to Web Speech.
- **A host may speak only at its build's voice origin; a self-host build's has none** and makes no request (`docs/specs/relay.md` → "Relay origin"), nor does any host under the network policy's `nothing` (`docs/specs/remote-network.md` → "Policy").
- **Must fall back to Web Speech for the same utterance, inside the same attempt, on any failure before managed audio starts** — `unconfigured`, offline, non-2xx, host timeout, undecodable or refused playback. **Never play both**: audio that started and then failed ends the attempt instead (rationale). Nothing is retried.
- `speaking` / `spoken` follow the audio element's `playing` / `ended`. **Cut-off and teardown must stop the audio**; a request still in flight runs out in the host and its answer is ignored.
- **Must send exactly the `toSpokenText` label and the member's voice id**, never terminal content, a notification body, or a Session id.
- **Never let the voice token reach a renderer**; the host adds it to the request (rationale), and only managed-voice approval writes it (`docs/specs/hosted.md` -> "Managed voice"). Where it may go: `docs/specs/security-local.md` → "Persisted state".
- **Must bound the host request** at `MANAGED_VOICE_REQUEST_TIMEOUT_MS` (inside `SPEECH_ENGINE_TIMEOUT_MS`, so a fallback still fits) and `MAX_AUDIO_BYTES`, accepting only `audio/mpeg`, and store only a token of the `dmv_…` shape and a voice of the curated set (`MANAGED_VOICES`), a retired one read as its replacement (`docs/specs/hosted.md` -> "Managed voice").
- **Must ask the voice origin at every speak, never keeping a clip**, so an account that turned Natural Voice off or whose plan lapsed hears the system voice from its next alarm, a repeated label included (rationale). **A 403 latches `notEntitled`** until a speak succeeds; **a 401 forgets the token it refused, never one saved since**. An answer to an older token changes nothing.
- **Must disable managed voice in memory immediately on Disconnect, including in-flight results, even if clearing its persisted token fails.** A failure stays visible and retryable; it must never report a successful disconnect while the token remains on disk. **Disconnect must also delete the token at the voice origin, best effort and never awaited**, its retry included, **as must the host for every approved token it discards unsaved** (approval canceled or overtaken, save failed); under `nothing` it asks nothing, and the token lapses unused (`docs/specs/hosted.md` -> "Managed voice").

Source of truth: `withFallback` in `lib/src/lib/speech-engine.ts`; `createManagedVoiceEngine` in `lib/src/lib/managed-voice-engine.ts`; `createManagedVoiceHost` in `lib/src/host/managed-voice-host.ts`; `MANAGED_VOICES` in `remote-lib-common/src/remote/managed-voice.ts`.

### Push notifications

**A due push must be one `BurrowService.push` call in the host's process** (VS Code: `docs/specs/vscode.md` → Workspaces). `sendPush` touches no DOM or store. **Never send a push or pick its recipients from a webview.** Without a Burrow nothing is sent; a failure is warned, never thrown.

- **Must sanitize the label with `toPushText` at send time, in the Burrow, never by `toSpokenText`'s rule** (rationale). It keeps angle brackets and instead strips control characters and every Unicode format and default-ignorable code point; the cap counts code points, so a cut never ships half a surrogate pair. `toPushText` is only this sink's limit and fallback over `boundedPushText` in `remote-lib-common/src/security/push.ts`.
- **The Burrow must bound, then seal; the worker re-bounds at the render sink.** Title, body, and tag are sealed to each recipient's own Client static and the Relay forwards ciphertext, so the second pass runs in `lib/src/remote/pocket-app/sw.ts`, which imports the same `boundedPushText` rather than mirroring it (`docs/specs/remote-security-model.md` -> Push sealing).
- **The Burrow must name its targets; the Relay rejects a send that does not.** Targets are the Burrow's newest active ACL records in approval order, read at send time so a revocation during the delay takes effect, and the Relay intersects them with its own subscriptions (rationale).
- One sealed envelope per recipient — a Client static is not a group key — so a send names each `deliveryId` beside the ciphertext only that phone can open, **clamped to `MAX_PUSH_QUERY_DELIVERY_IDS`** because the route refuses the whole POST past it.
- **Must preview the same bounded target set a send selects**, joined with the Relay's subscriptions and the Burrow's ACL labels.

Source of truth: `push` in `lib/src/host/remote/service.ts`; `sendPush` / `pushTargets` / `toPushText` in `lib/src/remote/burrow/push-delivery.ts`; `lib/src/lib/push-devices.ts`.

### Settings dialog

The Settings dialog's Notifications topic is this spec's; Network's content is `docs/specs/remote-network.md` -> "Settings → Network", and About's is `docs/specs/deploy.md` -> "Build stamp".

- **Must show only application-wide settings**, excluding Workspace overrides.
- A baseboard alarm button toggles only its own setting, as an override for that Workspace; components without a Workspace scope edit application defaults. **Must open a separate Workspace alert dialog from either button's right-click or focused `Shift+F10`/`ContextMenu`**, only with a Workspace scope, preserving per-field inheritance and reset-all.
- **The push group's device line must name every device a push would reach**, and otherwise say why there is none; a refusing Relay's reason comes from the Burrow's status (`relayRefuses`), with the plans where the account has none.
- **Never name Hosted in a build without Hosted mode** (`docs/specs/relay.md` -> "Relay origin").
- **The Managed voice group is shown wherever the adapter has `managedVoice`**, which only a build with Hosted mode has. **Must state what is sent to Hosted, and that ElevenLabs' copy has no guaranteed deletion time, before the enrollment that enables it.** Managed voice has its own approval and Disconnect, independent of remote control; under Nowhere it explains and links Network instead, changing no policy. Enabled, it offers the curated voices and Disconnect, or, where speak says the plan lapsed, the plans. **No control takes a token, and no copy names one.**
- **Turning a baseboard alarm button on may add one live line to its preview, at most once in a rolling day per machine across both buttons**, the day spent only when a line shows; never on turning off, before the network policy answers, or for a sink already served. It points at what the sink lacks (managed voice, a Relay, or a plan, linked with the offer's `ref`), and under Nothing at the policy instead.
- Each sink carries a test control, usable while the sink is off: the test sound goes through the shared speech queue and selected voice, reporting admission or an unavailable backend, never Session delivery state; the test push takes the real Burrow→ACL→Relay path and distinguishes no targets, zero, partial, and full delivery, hidden without a Burrow service.

Source of truth: `SettingsDialog` in `lib/src/components/SettingsDialog.tsx`; `ManagedVoiceSection` in `lib/src/components/ManagedVoiceSection.tsx`; `WorkspaceAlarmSettingsDialog` in `lib/src/components/WorkspaceAlarmSettings.tsx`; `Baseboard` in `lib/src/components/Baseboard.tsx`; `takeAlarmUpsell` in `lib/src/lib/alarm-upsell.ts`.

## Workspace union

**Must derive these fields from member Surface Activity:**

| Field | Meaning |
|---|---|
| `ringing` | Any member Session is `ALERT_RINGING`. |
| `todo` | Any member Surface has `todo === true`. |
| `phase` | `blocked` if any member's `phase` is, else `working` if any member's is, else `null`. |
| `count` | Number of members ringing, TODO, or blocked; each Surface counts once. |
| `ringingSince` | The earliest ringing member's episode start, else `null`. |

**Must key the hidden tab's arrival burst on `ringingSince`**, held only for that ringing interval and only while the tab is hidden, so no later member, acknowledged member, or Workspace switch replays it (rationale).

**The tab's TODO pill must enter a blocked member first** (`docs/specs/layout.md` → Workspace tabs).

**Must keep the projection display-only:** it never enters the Activity machine or fires its own ring. A Surface with no activity entry contributes nothing. **Callers must include minimized (`Doored`) Surfaces.**

**Must project every Workspace, active or not.** The Activity store spans the whole Window, so what scopes it to one Workspace is the membership each mounted Wall publishes — panes ∪ doors, on every layout commit.

**Must retain TODO and attention by Surface id across a Workspace move and republish membership on both sides**, without replaying notifications on remount. GUI focus acknowledges without input; CLI movement alone does not acknowledge.

Source of truth: `computeWorkspaceUnion` in `lib/src/lib/workspace-union.ts`; `setWorkspaceSurfaces` in `lib/src/lib/workspace-surfaces.ts`.

Where it surfaces is host-specific:

- VS Code reflects the terminal portion onto native chrome — `docs/specs/vscode.md`, which also owns why browser-surface TODO stays webview-local.
- Standalone: **Only a hidden Workspace's tab may wear the alarm inset while ringing**, the visible one's panes already ringing.

## UI Contract

### Pane Header

- **`a` on the selected Pane in command mode must dismiss a ringing Session and open the terminal context, whatever the status.**
- The mobile composition dismisses by acknowledgement alone — a tap, leaving a TODO, or a keystroke, clearing it (`docs/specs/mobile-terminal-ui.md`). In Pocket only the keystroke reaches the host, as a Client's write (Engagement); a Client cannot dismiss yet (`docs/specs/remote-api.md` → Future).

**Must show `phase` in the status slot** (`docs/specs/layout.md` → Pane header) of the pane header, the Door, and the Workspace tab (the union's) — the working or blocked indicator, nothing while null; done and failed show only as the ring, then the TODO pill. The fail glyph (`docs/specs/terminal-state.md` → Header Derivation) also shows while any record is `error`, and while `blocked` the first blocked record's `msg` replaces the secondary label.

**A notification carrying `status` must lead with its fixed phrase wherever its detail shows** (terminal context, TODO preview), its `body` following as plain text.

**Must keep context alert controls scoped to the source**, with TODO, notification detail, and a Status list of every record, shown only while there is one: its `title`, else its own or nearest ancestor's `app`, else the command's title; the working or blocked indicator; its `msg`; and its blocked kind or percentage. **Must suppress aux terminal alerting until promotion, including after exit**: no completion dispatch (await, ring, TODO, speech, push), protocol report, acknowledgement, or TODO control, and only the default state published. An aux terminal still tracks its command, records, progress cycle, and output tracker, so promotion publishes their state; it never replays a suppressed event (rationale).

**Must wear the alarm treatment on every ringing terminal Pane**, labelled only once the speech sink acts. Its look and motion — one arrival burst per episode, never replayed by a remount — live at `AlertRingIndicator` and `useAlertRingBurst`; its layering: `docs/specs/layout.md` → Alarm overlay.

Source of truth: `ProgramStatusSlot` in `lib/src/components/ProgramStatusSlot.tsx`; `TerminalContext` in `lib/src/components/wall/TerminalContext.tsx`; `setAux` in `lib/src/lib/alert-manager.ts`; `lib/src/components/TodoPillBody.tsx`; `AlertRingIndicator` in `lib/src/components/wall/AlertRingIndicator.tsx`; `useAlertRingBurst` in `lib/src/components/alert-ring.tsx`.

### Door

A Door is display-only for alert state. It shows `phase` (Pane Header), the TODO pill while `todo`, the alarm inset while ringing, and the speech state while one is set — `SPEAKING` displacing the TODO pill for its utterance, `SPOKEN` sitting beside it until the ring clears. Its look: `Door` in `lib/src/components/Door.tsx`.

## Text And Security

Notification text is untrusted terminal output.

- **Must treat all text as plain text**: never interpret ANSI, OSC, HTML, Markdown, URLs, paths, or emoji shortcodes as markup.
- **Must sanitize at protocol-parse time** (`sanitizeText` in `lib/src/lib/terminal-protocol.ts`), bounded and control-stripped like every retained value (`docs/specs/terminal-state.md` → "Supported OSC Inputs"); every notification stored from a live PTY has been through that pass, `OSC 7501` text refused instead (Program status). `normalizeActivityNotification` in `lib/src/lib/alert-manager.ts` is only a shape check on top, so the cold-restore path (`seed`) re-accepts a persisted blob without re-applying the cap or the control strip (rationale).
- Keep only one `ActivityNotification` rather than unbounded history, and cap/expire incomplete OSC 99 parser state.
- **Never** execute commands, open URLs, copy to clipboard, read files, focus outside Dormouse, or render protocol-supplied icons/buttons/actions.
- Wherever notification text appears in visible UI or accessible labels, it is plain text, and layout must tolerate long text, CJK, RTL, combining marks, and emoji without pushing fixed controls out of bounds. Sanitized terminal-supplied `OSC 0` / `OSC 2` / `OSC 9` text also participates in normal Pane-label derivation, and that label may reach the opt-in speech and push channels — each after its own second pass, since the two fail in different ways (`toSpokenText` under Spoken alarms, `toPushText` under Push notifications).
- **Never make an `OSC 7501` `title` a Pane-title candidate**; record text shows only as status (UI Contract).

Ringing must not rely on color alone.

## Future

**Scope: program-status-remote**

- **Status over the remote wire.** protocol-v1 carries no `phase` or `records`, so Pocket's Sessions list shows no status.
- **Per-state push bodies**, in place of the fixed one.

**Scope: wider-presence**

- **Presence across VS Code windows.** A window's presence holds back only its own extension host's pushes; the peer link could share it.
- **OS-level idle time.** A user working in another application counts as away; the machine's input idle time could hold a push until they leave the computer.
