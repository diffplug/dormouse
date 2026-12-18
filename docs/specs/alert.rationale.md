# Alert — Rationale

> Informative companion to [alert.md](alert.md): the evidence, worked failure cases, and dead-approach history behind its rules, keyed by that spec's headings (AGENTS.md → "What, not why"). Nothing here is normative.

## Public State

**Why one ring instead of three tracks.** Each track stored its ring differently and doubled as other state: the protocol ring shared `protocolStatus` with progress, the command-exit ring shared `commandExitStatus` with the arm, and WATCHING kept a command key. Every clearing verb, await, and restart then treated them differently — the TODO asymmetries under Clearing And TODO, progress un-ringing a report, a bell overwriting an exit code (audit, 2026-09-23). One latch with a list of sources gives every rule one place to act.

**Why the reader drops what it cannot validate.** A strict reader validating every persisted pane's notification against its own source list rejects the whole session over one unknown source, not just the detail. Two builds of one format can read one store — after a downgrade, say — so a source the newer one adds would empty the older one's restore. Dropping only the detail costs a TODO its text and nothing else.

**Why realms are sent only what they read.** Publishing a change no realm reads still costs an IPC message, a store invalidation, and a re-render of every pane header: the old output detector's states cost four per busy/quiet cycle of a watched agent with nothing to show (2026-11-10). `phase`, `progress`, and `records` are read by the status slot and the terminal context.

**Why the alert state is retired before the PTY is killed.** A data chunk is enough to create a Session's entry, so killing first leaves output already in flight to rebuild an entry, and timers nothing will ever dispose. A dying program also restores the terminal on `SIGHUP` — a title reset, an `OSC 9;4` clear, sometimes a bell — so a reported event once revived the id, leaving an entry nothing removed and a dead id able to ring and push. Every spawn calls `respawn` first, so a replacement pane never needs a report to reclaim its id.

## Engagement

**Why three signals instead of one attention lease.** `attend()` used to acknowledge the Session, stand in for presence, and name the focus all at once, as a 15-second keystroke lease read once at completion time. Each merge failed on its own (audit, 2026-09-23): a user who pressed `Enter` and sat back watching a build had the pane they were staring at ring 15 seconds later; a Claude Code permission prompt arriving 8 seconds after the user submitted a prompt was dropped outright because the lease was still running, and nothing re-raised it after they walked away; a click that attended one pane armed another; and a browser Surface click created a manager entry that masked its local TODO. Presence belongs to a window, focus to a Wall, acknowledgement to a Session, so each is reported where it is known.

**Why pointer movement and the wheel count as presence.** Reading output is the common way to watch a pane, and it involves scrolling and moving the mouse but no typing; only keystrokes counted before, so reading a scrolling build for 15 seconds counted as walking away.

**Why a command-mode selection is not focus.** Command mode is navigation: the selection passes over panes while the user looks for one, and none of them receives the keyboard. Treating it as focus would hold completions on whatever pane the cursor was left on.

**Why a focused iframe holds presence.** Input typed into an iframe browser Surface goes to the frame's own document, so a user typing in a browser pane lapsed `idle` after the inactivity timeout and was pushed while at the keyboard (review, 2026-09-23). The accepted cost: walking away with a browser pane focused keeps the viewer present, so a push waits until the window blurs or hides. Speech is unaffected, since a browser Surface is never focus. An application switch with the frame focused blurs only the frame, which is why the next deadline checks the window itself.

**Why the renderer computes presence.** It is the only side that sees input events, and a presence timer in the host would need an IPC message per event to refresh it; one message per transition carries the same information.

**Why each VS Code webview is its own viewer.** The webviews share one manager. With one attention slot, a webview's window blur sent an id-less clear that wiped the attention another webview had just set, arming its running build (audit, 2026-09-23).

**Why the reply classifier is the narrow one.** The prompt recorder filters every CSI/SS3 sequence because it cannot interpret them as command text. Reusing that filter here ignored real encoded keys, while its omission of DCS let device-query replies acknowledge background panes; regression tests reproduced both failures in September 2026. The narrower reply classifier already used for replay and untouched-session tracking separates keys from replies without changing live PTY forwarding. Mouse reports need a separate guard: the narrower classifier does not include mouse encodings, and inside programs can request hover reports without a click. Those reports otherwise dismiss a ring and cancel its pending alarms. Actual clicks already acknowledge through the Pane's DOM handler. A Client's write carries no mark — protocol-v1's `terminal.write` is bytes alone — so a Pocket tap in tmux or `vim` cleared the ring and TODO until the host classified the bytes itself (review, 2026-09-24).

**Why a wheel tick is input.** Scrolling a program that asked for wheel reports, such as Claude Code's transcript, repaints it for as long as the scroll lasts; counted as nothing, a scroll through a finished turn never answered its ring (report, 2026-10-21). As input it acknowledges as typing does, clearing the TODO, as it already did on an alternate screen without mouse reporting, where xterm sends the wheel as arrow keys. Nor does it end a selection, which a scroll moved past before. A hover or button report stays nothing, a click acknowledging through the Pane instead.

**Why human input rides its write.** The echo of a keystroke comes back from the PTY within milliseconds, so the acknowledgement that opens the echo window has to be in effect before the bytes are written. As a separate command it would race the write across the host boundary, and an echo that won would count as the program working.

**Why the echo window.** Output inference cannot tell a program's output from the echo of the user's own keys: typing a draft into a watched `claude` pane at seven keys a second read as busy from echo alone, so leaving the pane mid-draft rang it, and a parked await resolved on the half-typed draft (audit probes, 2026-09-23). A recorded Claude Code 2.1 session echoed each key within 10 ms. The window is 750 ms rather than the first 250 ms: a command that answers its `Enter` at once — a typo, a fast failure, a quick `git status` — finished while the user was looking at it, and slower remote echo is covered too (dogfooding, 2026-09-24). Echo suppression and fast-completion suppression intentionally share this input grace period (reaffirmed 2026-09-24); separating them is not a pending cleanup. A program's real response to `Enter` counts from 750 ms on.

**Why a completion inside the echo window neither rings nor holds.** It answers the keystroke: a bell on a failed Tab completion, the exit `Ctrl-C` just caused, a `q` quitting a pager. Held, it would ring the pane the user is looking at the moment they sat back for the inactivity timeout.

**Why `status` ignores the echo window.** A program's report names its own state, not a reaction to the key: approving a permission gives `working`, and the next tool's `blocked` can follow at once (recorded agents, 2026-11). The record stands either way, so dropping its completion would show a warning triangle nobody was summoned for and leave an await parked behind it.

## Completion events

**Why hold instead of drop.** A completion on an engaged Session used to be discarded, so a report the user never acted on was lost once they walked away — the permission prompt under Engagement is the recorded case. Holding keeps the summons owed without ringing a pane the user is looking at: acting on it answers it, and walking away rings it.

**Why a hold is a TODO at once, and focus moving on keeps it.** A hold used to be invisible and dropped on any explicit disengage, on the reasoning that the user had just seen it (decision, 2026-09-23). Engagement is keyboard focus plus any input in the window, not where the user is looking: reading another pane with the mouse while the keyboard stayed on a `claude` pane held its turn end, and clicking the pane being read dropped it with no ring and no TODO (probes, 2026-10-08). A TODO is "shown to the user, not yet acted on", which is what a completion in front of them is, so it shows at once and survives the disengage. Focus moving on drops a hold, the user still here having seen it; idling rings it. A leave rings it only once no viewer is present, the user having left the host: switching to another application mid-turn otherwise left the turn's end as a TODO the user, now elsewhere, never heard about (decision, 2026-10-29). Ringing on every leave was rejected in review: in VS Code a click from the panel into the editor blurs the webview, as does a move between two Dormouse windows, so it rang turns the user had just watched; the VS Code window, focused and active, stays a present viewer through both. The webview's blur and the window's focus change arrive in no fixed order, hence the grace. Idle does not wait for the window viewer, whose inactivity delay VS Code leaves undocumented (`WindowState.active`, 1.89).

**Why a ring never waits for quiet.** A ring used to stay hidden while the detector saw confirmed work, on the reasoning that agents send their notification while their spinner still redraws (2026-09). Probes of Claude Code 2.1.308 and Codex (2026-10-22) found the opposite: Codex sends its `OSC 9` as its spinner stops, and Claude Code ends its `OSC 9;4` cycle with at most one trailing line, so the wait only added the 5 s settle to every long turn. Waiting on a permission prompt, Claude Code repaints a blinking `⏺` every 1.2 s, so its `Claude needs your permission` report never rang.

**Why nothing is decided at the point of detection.** Dispatching before suppression lets an observer see the three-second `npm test` that finished attended and would never have rung anyone. A seam firing only the events a human would have been shown could not serve `dor await` at all.

## Await

**Why `rest` includes exit and the bell.** No caller wants "wake me when it is done" and also wants to keep blocking after the thing died: without exit, a crashed peer hangs its caller until the timeout. The bell is in for the opposite reason — an explicit `OSC 9` / `BEL` from a program that reports nothing else is *stronger* evidence than work stopping, so ignoring "I need input" while waiting would be perverse.

**Why `exit` excludes the bell.** Plenty of build tools ring on a warning, and being the strict one is `exit`'s whole job.

**Why an arrival parks on work, and on a standing record resolves at once.** The `dor send` / `dor await` idiom parks before the peer's first report: the grace window waits for work to start rather than resolving on the quiet already there, and a running foreground command skips the window outright, so a silent build resolves on its exit rather than being guessed at. A record already `blocked`, `done`, or `error` is the peer's own answer and stays true until it reports again, so the await takes it as a level and withdraws nothing; the ring it may show is the human's.

**Why `idle` is a `cause`, not a failure.** A caller that asked to be told when the Session is at rest, and found it at rest, got what it asked for. A distinct cause rather than a distinct failure lets a simple caller treat success as success, while a careful one can still tell "it settled" from "there was never anything there".

**Why a command-exit ring is gated on nothing running.** The ring latches past the run that raised it, so once another command has started it can only describe the previous one — exactly the misreport a `dor send` followed by `dor await --until exit` would act on.

**Why an await never leaves a TODO.** TODO means a human owes this pane attention; after an await nobody does — a program asked to be told, was told, and acted. A stranded TODO also leaks: the last await of an orchestration would mark a fully handled event, and because TODO feeds the Workspace union, an orchestration awaiting across several panes would light the whole Workspace up. The answer once depended on a race: a report claimed by an await parked first left nothing, while the same report landing a moment before the await stranded its TODO (audit, 2026-09-23). A ring now sets no TODO, only a look does, so both orders agree. A hold is that look: the user was watching when the report landed, so an await arriving later consumes the held source and leaves the TODO a human saw, rather than parking until its timeout behind a summons only the human could answer (decision, 2026-11-10). A TODO from an *unrelated* earlier event is a different debt and stays owed.

**Why nothing quieter is substituted for the absorbed ring.** A receipt the human must clear by hand is the same noise in a smaller font, and forensics after a failure come from the pane's own scrollback anyway.

**Why the claim window is left unacknowledged.** Closing the gap between a claim and the caller actually reading the outcome would need a two-phase claim on *every* completion, to cover a process that dies in the microseconds after its answer was computed.

**Why an ended realm's awaits are cancelled, and answered synchronously.** A caller that can no longer be answered would otherwise go on absorbing completions the human would have been shown. Synchronously, because in VS Code the cancelled outcome would arrive a microtask after the router stopped posting and be dropped, leaving `dor` blocked on a reply that never comes. A standalone reload keeps its window label, so the window says `hello` rather than the host inferring a new realm from a label list that never changed.

## Program status

**Why legacy reports are silenced for the whole reporting stretch.** With `OSC 7501` active, Claude Code still sends `OSC 9;4` beside every report, an `OSC 99` "needs your permission" 6 s after `blocked`, and an `OSC 99` "waiting for your input" 60 s after `done`; Codex and Muse send `OSC 9` when unfocused (recorded 2026-11). Each would ring a second episode for a state the record already shows, the last a minute after the user may have dealt with the first. Any window shorter than the stretch misses the 60 s one, so the latch lasts until the program can no longer be the one reporting: a command boundary, a reset, or its own last `clear`. A program killed with `kill -9`, or one that quits leaving `idle` (Antigravity), releases the latch at the next prompt, so the shell's next program rings again.

**Why an identical report changes nothing.** Codex re-sends identical `working` reports in bursts (recorded 2026-11). Applied, each would republish every record to every realm for nothing.

**Why a blocked record takes no TODO.** A block ends itself when the user answers it — approving gives `working`, `Esc` gives `idle` (recorded 2026-11) — so a TODO set by the look or the hold would outlive the thing it reminds of, and clearing it would be a second chore after the real one. The blocked indicator already shows it for as long as it stands. `done` and `error` stay until a human looks, which is what a TODO records.

**Why the output tracker never rings, and runs only for known agents.** Every inference from output rang wrongly at some point: the repaint a click's focus report caused (`claude went quiet`, 2026-10-19), the inert frames under the paint rule below (2026-10-18), a 6.1 s pause while a subagent ran (2026-10-22). Programs that report their own state replace it; what is left for one that does not is a spinner, and a wrong spinner costs nothing a wrong ring did. Elsewhere output says nothing about whether a turn is under way — a dev server or `tail -f` paints for hours — so the tracker runs only for a `CODING_AGENTS` command, and stops the moment the program reports for itself.

**Why the key is the last command of a list, past its wrappers.** argv[0] of the first simple command names the set-up rather than the work: `cd web && pnpm dev` keyed on `cd`, `clear; claude` on `clear`, and `sudo make`, `time make`, `caffeinate -i claude` and `npx claude` on the wrapper (audit, 2026-09-23). The last command of a list is the one still running when the line settles; a pipeline's first stage is the producer whose output the pane shows. An unknown wrapper flag keys the wrapper because guessing whether it swallowed the next word would key an argument as a program.

**Why the keystroke fallback is not routed into the manager.** The fallback in `docs/specs/terminal-state.md` is renderer-side and lower confidence than a shell-reported command boundary. Wiring it in would buy integration-less shells a worse tracker at the price of a second command-tracking path to keep in sync.

**Why only output that paints counts.** Two diagnostic reports (2026-10-18) showed a finished Claude Code holding the old detector busy for over ten minutes: idle, it sends `CSI ? 6 n` every 200 ms for as long as the terminal answers (Claude Code 2.1.303; unanswered, it asks once). A third showed Codex answering a click with frames that only reset colors and move the cursor. Discounting only known-inert sequences keeps every misread on the side of the old count.

## Terminal reports

**Why `phase` is judged per batch but the latches per event.** A program that clears its record and reports again in one write (`clear` then `working`) has not stopped, so an await parked on it must not wake `idle`; judging `phase` once per read keeps such a blip from reaching an await, and publishing once keeps every realm from re-rendering each intermediate record. Withdrawal used to wait for the batch end too, so a program that went from `blocked` to `working` to `done` in one read kept the blocked ring's episode and its `done` was never spoken or pushed (audit, 2026-12). Ending the episode at the event that left no attention record keeps one episode per Ringing stretch whatever the read boundaries.

**Why progress is independent of the ring.** Progress and the report ring shared one field: an active `9;4` update while a report rang silently un-rang it, ending the episode and restarting speech and push, and a ring nulled the cycle, so the cycle's own end never rang. A cycle the program abandoned — a build killed with `Ctrl-C` — left the Session busy forever, and the next program's defensive `9;4;0` then rang a phantom `Progress complete 40%` (audit, 2026-09-23). A command boundary is the one point where a cycle certainly belongs to a dead run.

**Why a cycle's end no longer rings.** Every agent recorded reports `done` over `OSC 7501`, and Claude Code, the one that ends cycles, still sends `OSC 9;4` beside every report (2026-11), so a cycle's end could only repeat a `status` ring. It also misfired on its own: with four background agents running, Claude Code 2.1.318 cleared its cycle and reopened it within a millisecond, ringing `claude finished` mid-work (2026-11-04), and the 3 s end grace that covered that delayed every answer by as much. A cycle now feeds only `phase`.

**Why a progress event no longer drops a bell.** A mid-cycle update or a clear that ends no cycle summons nobody, so dropping the batch's lone `BEL` beside one lost the only ring (audit, 2026-09-23). Richness now decides detail for the batches that do both ring.

## Command-exit Track

**Why there is no minimum runtime.** The exit ring required 15 s of runtime, a stand-in for "the user probably watched anything quicker" from before engagement existed. Engagement answers that directly: a finish while engaged is held, and a finish after the user moved away was not watched. The stand-in only lost alarms — `sleep 15` and then selecting another pane rang, `sleep 10` and the same did not (product decision, 2026-09-24). The seen gate stays, so a command an agent or `dor send` runs in a pane the user never looked at stays silent.

## Clearing And TODO

**Why any keystroke clears TODO.** The rule was `Enter` only, and missed `Enter` sent as a win32-input-mode or kitty `CSI 13 u` sequence and a one-key answer such as `y`; it also read the renderer's copy of TODO before the attend it had just sent had come back, so a TODO that attend created survived the key (audit, 2026-09-23). Typing into the pane is dealing with it.

**Why TODO waits for acknowledgement.** Every ring set TODO as it opened (audit, 2026-09-23), so the pill sat beside an alarm nobody had seen yet, and ringing and TODO said the same thing twice. The model is two steps (product decision, 2026-09-24): the ring summons; a look without typing turns it into a TODO, "seen, still owed"; dealing with it clears that. Before the audit, WATCHING rings made TODO only when attended while report and exit rings made it at once, so every verb diverged by source; one rule for every source keeps them identical. A restart writes an unacknowledged ring as a TODO, so an unseen alarm is not lost. With no TODO of its own to take back, a withdrawal needs no record of what the ring found.

**Why detail goes by richness.** The last writer used to win, with one special case keeping a report's text over an exit: an `OSC 9` reading `Build finished: 3 warnings` followed by a bell in the next PTY read showed `Terminal bell`, and `make; printf '\a'` showed `Terminal bell` over `make exited 2` (audit, 2026-09-23). One order covers every pair; equal ranks take whichever joins last. A program's own record outranks all of them, being the one detail that says what it is waiting for.

## Alarm settings

**Why the host holds the authoritative settings.** Each VS Code webview has its own origin and therefore its own `localStorage`, while the `AlertManager` is shared; without a host-authoritative copy, two webviews would each believe their own blob. An edit relays the whole blob because alarm settings are not independent keys: a delay means nothing without its sink's switch.

**Why the host schedules delivery.** Each renderer used to run its own watcher over its activity mirror, and every realm boundary cost an alarm (audit, 2026-09-23). A recreated VS Code webview saw a latched ring go quiet-then-ringing and fired it at once, while one still inside its delay was first-observed in the new realm, seeded consumed, and never delivered; a disposed view whose PTYs lived on delivered nothing; standalone's WKWebView throttles or suspends timers when hidden; and a Workspace transfer had to carry, pause and resume receipts, and drop a refused arrival's Activity copy before releasing that pause. The host sees every episode from its start and outlives every renderer, so first-observation seeding and receipt transfer went away.

**Why a push goes from the host, and only speech from a realm.** A push is the walked-away channel, yet performing it in the renderer made it depend on the realm the user had walked away from — suspended when hidden, or disposed, when a VS Code view fell back to titling the push by its command line (2026-09-23). Only `window.speechSynthesis` needs a renderer; a push needs only the Pane label, which the realm publishes ahead of time.

**Why a publication never drops a Session with state.** Dropping an entry rechecked it against the defaults, consuming a sink only its override enabled, and enabling never replays an episode, so the realm's next, whole publication could not re-arm it. A reload, or a window mounting its Walls one at a time, publishes a partial set first (review, 2026-09-23). A Session with no state has no episode to consume; forgetting it keeps the host's copy bounded by what realms show, browser Surfaces included, which the manager never removes.

**Why a demotion spends an episode and a promotion never delivers it again.** The scheduler followed the published state, which an aux terminal holds at the default, so a demotion read as the episode ending, and the promotion that showed the same ring again armed it as new, its deadlines past: it spoke and pushed at once, a second time if it had already been delivered (model test, 2026-11-11). An alarm is delivered at most once per ring episode (decision, 2026-11-11), and an aux terminal alerts no one, so a demotion silences what was pending and the episode stays spent.

**Why labels wait on a throttle and overrides do not.** Claude Code animates its terminal title about ten times a second (2026-09), and each frame changes the label: publishing every one would cross into the host ten times a second per Session for a value read only when a push comes due. An override change goes at once because disabling a sink must consume its pending push before it fires.

**Why presence gates delivery.** The watcher rechecked only the episode and the setting, so a push went out while the user typed in the next pane, and speech named the pane they were reading (audit, 2026-09-23). Speech is heard in the room, so it only has to spare the pane being looked at; a push reaches a phone, so it waits until the user has left every viewer.

## Spoken alarms

**Why an entropy heuristic, and what it costs.** A bare token can reach a terminal-supplied title without credential-related wording. Finite samples often fall below their alphabet's maximum entropy, so the cutoffs sit below those maxima and still miss some random tokens. Conversely, `/`, `-`, and `_` are token characters: 135 of this repo's 1102 tracked paths redact (12.3%, measured 2026-09), and `vim lib/src/lib/redact-high-entropy.ts` speaks as `vim REDACTED.ts`. Speech accepts this loss of detail to reduce accidental disclosure. Redacting before punctuation cleanup and truncation prevents those transforms from hiding a token's recognizable shape while leaving its contents speakable.

**Why only hex grouping is normalized.** Grouped hex otherwise falls into the base64 tier and almost always misses its higher cutoff. In review samples of 20,000 random UUIDs, removing hex separators reduced misses from 100% to 0.01%, with no additional matches among the 1102 tracked paths (measured 2026-09). Applying separator removal to other alphabets would also redact `PostgreSQL_Connection_Manager` and `implementation_details_v2`; limiting normalization to hex keeps those identifiers unchanged.

**Why padding must end the candidate.** Absorbing an `=` separator turns `CargoBuildFinished=ok` into `REDACTEDok`. Leaving it for punctuation cleanup yields `REDACTED ok`, preserving the word boundary. Trailing padding belongs to the token and carries no useful speech content.

**Why base32 does not require a digit.** Letter-only values are valid base32, including short high-entropy strings that fall below the base64 tier's minimum length. A digit requirement would reduce false positives but intentionally miss those values. The accepted cost extends beyond paths: review measured 663 of 2048 distinct ASCII-letter identifiers of at least 16 characters in `lib/src/` redacting (32.4%, measured 2026-09), including `PostgreSQLConnectionManager` and `CargoBuildFinished`. The cutoff test for `ABCDEFGHJKLMABCD` records that choice.

**Why the label is sanitized before it reaches the engine.** WebKit silently drops an utterance containing angle brackets **and leaves the synthesizer wedged**, so every later utterance is dropped until the page reloads. Pane labels carry chrome like `<idle>`, and terminal-supplied titles reach speech, so any program could permanently disable spoken alarms for the session by putting a `<` in its title. Substituting spaces rather than deleting also keeps adjacent words separate and prevents formatting markers such as `*` from being announced.

## Managed voice

**Why every speak asks the voice origin.** The host once cached clips by voice and text, a hit making no request. Turning Natural Voice off on the account page deletes the account's tokens, and a lapsed plan answers 403, but a desktop learns either only from a request, so a repeated alarm label kept speaking in Natural Voice until an uncached one happened along. Removed 2026-10: the daily cap bounds the cost, and an alarm already waits out its delay, so the request's latency goes unheard.

Disconnect failure (2026-10): the atomic writer can fail while the old token remains on disk. Disabling in memory first prevents further label uploads; the retryable error tells the user that a restart could still reload that token.

**Why the token stays in the host.** A renderer runs terminal-supplied text beside framed pages; a bearer credential there is one script injection away from leaving the machine. The sidecar keeps it with the Burrow's credential (`docs/specs/security-local.rationale.md` → "Persisted state") and makes the request without the webview's CSP granting any remote `connect-src`. The cost is one IPC round trip per managed utterance, its audio returning as base64.

**Why fallback stops once audio starts.** Falling back after managed audio began would repeat a half-heard label in a second voice, and the Session would publish `speaking` twice for one delivery. A failure before `playing` has produced no sound, so speaking the same text through Web Speech still delivers the alarm once. Audio refused by the webview's autoplay policy lands on the fallback path; Web Speech may refuse the same gesture-less call (Chrome's synchronous `not-allowed`, commented at `webSpeechEngine` in `lib/src/lib/speech-engine.ts`), in which case the attempt ends unstarted.

## Push notifications

**Why `toPushText` is not `toSpokenText`.** The angle-bracket rule exists only because WebKit's synthesizer wedges on them (Spoken alarms); an OS notification has no such failure, and instead has bidi and zero-width formatting that can visually reorder or hide text.

**Why the Burrow, not the Relay, chooses recipients.** A revoked Client keeps its subscription row on the Relay, nothing propagating a revocation today (`docs/specs/remote-security-model.md` → Future), so a Relay picking recipients from its own rows would keep pushing Pane labels to a de-authorized phone.

## Pane Header

**Why an aux terminal tracks its command before promotion.** An aux terminal dropped every semantic event, so one promoted while running `claude` had no command watch until its next command and no command-exit arm (audit, 2026-09-23). Command state, records, and the tracker alert no one by themselves; only dispatch and publishing have to wait for promotion.

**Why a hold coming due on an aux terminal is dropped.** A failed placement's restore, or a detached aux terminal put back, makes an aux terminal of a Session that may hold a completion from while it was promoted. Its leave grace then escalated the hold straight to Engaged?, past the aux terminal gate, and rang an aux terminal; the ring showed once it was promoted again (model test, 2026-11-11). An aux terminal never rings, however the ring would arise (decision, 2026-11-11), so a held source re-enters Dispatch at the aux terminal gate and is dropped as a fresh one is, leaving the TODO the hold set.

## Text And Security

**Why the cold-restore path is not re-sanitized.** Reaching it requires a corrupted or hand-edited session store, and the text is rendered as plain text everywhere, so the residual exposure is layout — a very long or control-bearing string in a preview — rather than markup.

## Workspace union

A Workspace-level counter was tried first and dropped: the maximum child counter hides a new alert from a child with a smaller counter, and summing counters turns adding or removing a member into a notification. The earliest ringing member's episode replaces it because a hidden tab shows one alarm however many members are behind it, and because switching Workspaces re-derives the union from scratch — an `episode.startedAt` survives that, while a locally tracked generation had to be retained alongside it (2026-09).

"Only that interval" is load-bearing because the tab's memory of a ring is a cache. The retired `WorkspaceRingCues` observed the active Workspace too, so a ring that started and ended while its tab was visible could not leave anything behind; the union cache that replaced it at first skipped the visible Workspace, and its stale `ringingSince` was carried forward into the next ring, whose `animationDelay` was then already past the burst's end — the tab wore a static edge for a summons that should have flashed (2026-09). The visible tab now projects its union for the TODO pill, but "only while hidden" keeps it carrying no `ringingSince`: it shows no summons, so a ring attended in view must not anchor the burst it shows once left (2026-09).
