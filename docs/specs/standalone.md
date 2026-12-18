# Dormouse Standalone (Tauri) Integration Spec

> - See `docs/specs/glossary.md` for Session / Surface / Pane / Door vocabulary.
> - Owns the standalone-specific layer: the Tauri windows, the Rust ↔ sidecar bridge, the AppBar, persistence at the adapter boundary, shutdown ordering, logging, and the build/dev workflow.
> - Defers the protocol it speaks — PTY lifecycle, message contracts, persisted-session types, adapter-agnostic invariants, and every rule it shares with VS Code — to `docs/specs/transport.md`.

## Architecture

```mermaid
flowchart LR
  W[Webview per window: TauriAdapter] -- invoke --> R[Rust]
  R -- "emit_to (§Routing)" --> W
  R -- JSON lines on stdin --> P[Node sidecar]
  P -- JSON lines on stdout --> R
  P -. stderr .-> R
  R --> L[(dormouse.log)]
  D[dor in a pane] -- control socket --> P
  P -- /ws/burrow --> X[(Relay)]
```

**Shared host logic runs in the sidecar**, on the same `lib/src/host/` modules the VS Code host runs, so the two hosts cannot drift. Rust keeps the bridge, OS-integration edges (window events, menu, dock icon, logging), the session file store, multi-window state (§Windows), pane webviews, and the quit flow.

## Boot sequence

**Must display fatal bootstrap errors with a reload action**, for both Tauri and the browser harness, instead of leaving a blank window.

**On Windows and Linux a second launch must raise `main` and exit before `setup`**; on macOS LaunchServices raises the app, and only `open -n` or the bare binary starts another (rationale).

Source of truth: `bootstrap` in `standalone/src/main.tsx`, whose comments carry the step order and why.

## Rust ↔ sidecar bridge

Source of truth: `standalone/src-tauri/src/lib.rs` (`SidecarState`, the `#[tauri::command]` set) and `standalone/sidecar/main.js` (the dispatch table); `TauriAdapter` in `standalone/src/tauri-adapter.ts`.

**Must reserve stdout for protocol and stderr for diagnostics.** Rust state and native clipboard invokes bypass the sidecar (`docs/specs/mouse-and-clipboard.md` §8.6). **Must reject a `result` invoke on a sidecar `error`** (`request_from_sidecar_result`).

**Managed-voice audio is the one byte payload that rides the pipe**, as base64 in its `voice:result` line (rationale; `docs/specs/transport.md` → "Managed voice").

**A blocking command must be async** — `#[tauri::command(async)]` or a plain `#[tauri::command]` over an `async fn`. Tauri runs a sync command on the main thread, where waiting on the sidecar or the arrival-journal lock stops the webview painting for the whole round trip (rationale). **The clipboard commands included**: macOS waits on the sidecar, Linux on GTK. A source-scanning test in `lib.rs` enforces it.

`pty_graceful_kill`: §Routing; `docs/specs/transport.md` → Graceful shutdown. **The sidecar keeps each PTY's latest 200,000 UTF-16 code units for replay.** Pinned by `standalone/sidecar/pty-core.test.js`. `dor` control plumbing and the sidecar env: `docs/specs/dor-cli.md` → Host Plumbing.

### Burrow service

The Burrow — relay socket, enrollment, ACL, pairing ceremony, remote-api v1 — runs **in the sidecar**, never the webview (`docs/specs/relay.md` → "Burrow side"): the same `BurrowService` the VS Code extension host runs, bundled to `sidecar/burrow.cjs`.

**State.** In `DORMOUSE_STATE_DIR` (§Persistence), `FileBurrowStateStore` keeps enrollment and ACL as **one** `burrow.json`, so a write is one atomic rename (rationale), with the network policy beside it (`docs/specs/remote-network.md` → "Policy"). `burrowToken` is a bearer credential and **never enters a webview realm**. Against the shared store contract (`docs/specs/relay.md` → "Burrow side"):

- **Reads fail closed.** Only `ENOENT` and an unparseable file answer empty — but the network policy's unparseable file reads as Nothing (`docs/specs/remote-network.md` → "Policy"). Any other read error is neither answered nor memoized: the load rejects, taking the save behind it (rationale).
- **The in-memory view advances only after the rename succeeds.**
- **With no state directory** (Rust passes an empty value) **the store holds both values in memory** and warns once. The browser harness is not this case: its per-run temp directory makes a dev enrollment live and die with the run.

**The direct path.** The sidecar answers a `direct-offer` (`docs/specs/remote-api.md` → Transport → "Direct path") over `node-datachannel`. **A sidecar package's transitive dependencies do not ship** — the bundle copies `standalone/sidecar/node_modules` alone — so the addon, its platform packages and `detect-libc` are declared in `standalone/sidecar/package.json` directly, and **every entry it declares stays `external` to `burrow.cjs`**, since the addon resolves its `.node` beside its own `__dirname`. Source of truth: `assertNothingInlined` in `standalone/scripts/build-sidecar-proxy.mjs`.

**The bridge.** Webview → sidecar is one passthrough invoke, `burrow_command(payload)`; sidecar → webview is `burrow:result`, `burrow:ask` and `burrow:event`. **The correlation field is `burrowRequestId`, never `requestId`**: Rust swallows any sidecar line whose `data.requestId` matches a pending invoke (rationale).

**Asks and answers.** What the sidecar cannot know — a pane's name, its focus, its xterm size — it asks over `burrow:ask`, and `lib/src/remote/burrow/peer-surfaces.ts` answers naming the ask's `burrowRequestId`.

- Rust stamps the sending window's label on every `burrow:command`, which keys an ask's answers per window (`docs/specs/transport.md` → "Message protocol"); they concatenate in label order.
- **Rust pushes the live window labels** (`burrow:windows`) at setup and on every window create and destroy; **dropping one settles the asks that window can no longer answer**. An ask in flight is only ever narrowed.
- **An ask naming a `surfaceId` goes to that Surface's owner alone** — `attach`, `resize` and `release` act on the pane they reach — and Rust names the window it delivered to (`burrow:askDelivered`) so the collector settles on that one answer.

**The sidecar owns the parse**, standalone's only one (`docs/specs/terminal-escapes.md` → Parsing location): a `pty-core` `data` event reaches the webview as `pty:data`, `terminal:semanticEvents` and `terminal:toolEvents`, never raw, and every attached Client and the `AlertManager` read the same parse. The colour push it answers OSC queries from (`pty_theme_colors` → `pty:themeColors`): `docs/specs/transport.md` → "Message protocol".

**A remote sink must never break the local pipe**: a throw in the tap is logged and every `pty:*` event still goes out. **A spawn or an exit retires that PTY generation's parser**, so a half-read sequence cannot splice onto the next one.

Source of truth: `createSidecarHost` in `lib/src/host/remote/sidecar-entry.ts`; `standalone/sidecar/main.js` (the tap); `burrow_command` / `burrow_state_dir` in `standalone/src-tauri/src/lib.rs`.

### Alerts

The sidecar is the alert host (`docs/specs/transport.md` → "Message protocol"), each window a realm under its label.

- **Webview → sidecar is one passthrough, `alert_command(payload)`, and Rust stamps the invoking window's label on it as `window`**, over any the payload claimed. **An unstamped `alert:command` is ignored.** Human input rides `pty_write`'s `userInput` instead (`docs/specs/alert.md` → Engagement).
- `hello` at adapter init ends the label's previous realm, a reload keeping the label; a label gone from `burrow:windows` ends its realm too.
- **An await's answer carries `forWindow`**, the label that parked it — **never a Session `id`**, which would route it to that Session's owner, **nor a `requestId`**, which Rust swallows (rationale).
- A `sync`'s store snapshots carry `forWindow`; its Sessions' `alert:state` goes to each one's owner.
- **Rust passes a spawn's `options.alert` through opaque**; the sidecar seeds from it (`docs/specs/alert.md` → Public State) and strips it before `pty-core`.

Source of truth: `createSidecarHost` in `lib/src/host/remote/sidecar-entry.ts`; `alert_command` / `forward_stamped` in `standalone/src-tauri/src/lib.rs`.

### Windows node subsystem

On Windows the app carries **two** subsystem variants of the same `node.exe`:

- **The sidecar must run under a GUI-subsystem node**, or Win11's DefTerm handoff flashes a stray Windows Terminal window behind Dormouse (rationale). `build.rs` patches the bundled `node.exe` (`force_windows_gui_subsystem`).
- **`dor` must run under a console-subsystem copy**, or it silently drops everything it prints inside a shell's ConPTY (rationale). `start_sidecar` derives the copy (`resolve_dor_node_path`) and points `DORMOUSE_NODE` at it.
- **Never leave the GUI node's directory on a pane's PATH**: a bare `node` in a dev pane would be console-less (rationale). `start_sidecar` passes it as `DORMOUSE_GUI_NODE_DIR`; the sidecar strips it from each pane's PATH.

Source of truth: `standalone/src-tauri/src/pe_subsystem.rs`; `withoutGuiNodeDir` in `standalone/sidecar/pty-core.js`.

## Sidecar lifecycle

Source of truth: `standalone/sidecar/main.js`. Browser cleanup is pinned by `standalone/sidecar/shutdown.test.js`.

**Shutdown** (`sidecar:shutdown`, stdin EOF, SIGTERM, or SIGINT) **is idempotent**, and **its browser-host cleanup and the Burrow's last revocation save must finish inside Rust's `shutdown_sidecar_and_wait` grace**, after which Rust kills the process group (`docs/specs/dor-browser.md` owns the teardown contract). **The grace and the crash reaper wait for the Node process, never its Windows job**: the agent-browser daemon outlives Node.

**A parent-PID watchdog self-triggers shutdown if the Tauri process disappears**: stdin EOF is not always delivered on a force-kill, and an orphaned sidecar blocks the NSIS installer (`docs/specs/auto-update.md` → "Sidecar teardown on Windows").

Every quit trigger is driven through the webview quit orchestrator (§Quit flow); Tauri's `RunEvent::Exit` then runs `shutdown_sidecar_and_wait` as a final backstop.

## AppBar

Source of truth: `standalone/src/AppBar.tsx`.

The AppBar is the draggable titlebar. **Must make the bar's empty space, the strip's gap before the main tabs included, the window-drag region, never a tab or button.** The strip is `docs/specs/layout.md` → Workspace tabs; its indicators `docs/specs/alert.md` → Workspace union.

### Application menu

Source of truth: the `.menu(...)` builder in `standalone/src-tauri/src/lib.rs`; `isAppMenuChord` in `lib/src/components/wall/keyboard/chords.ts`.

The app replaces Tauri's default menu; its Reopen Closed item is `docs/specs/reopen.md` → "Reopen verb", and its Toggle Sidebar `docs/specs/layout.md` → "Sidebar". **Must keep the macOS fullscreen item**: it and its Ctrl+Cmd+F are the only exit from native fullscreen when AppKit does not reveal the traffic lights.

- **Must keep the Edit submenu on macOS**, Tool iframes' and pane webviews' only clipboard path (rationale).
- **Must cancel the keydown of any chord the app webview handles**, so the menu item skips it (rationale): `docs/specs/mouse-and-clipboard.md` §3.9, §8.2, §8.9; `docs/specs/dor-browser.md` → "Tabs".
- **Never add an Edit submenu on Windows or Linux** (rationale).
- **Never cancel a macOS menu chord in a pane holding the keyboard**, except Close Window's, a tabbed pane's tab close, the Edit submenu's, and the sidebar chord a proxied page's shim takes (`docs/specs/dor-browser.md` -> "Iframe Shim") (rationale).

## Siri affordance

**Never show macOS's Siri affordance in a Dormouse webview** (rationale): `install` answers NO to `allowsWritingToolsAffordance` class-wide on wry's `WKWebView` subclass, covering every window and browser pane.

Source of truth: `install` in `standalone/src-tauri/src/macos_siri_affordance.rs`.

## Windows

**Several windows, each with several Workspaces, over one sidecar** (`docs/specs/glossary.md`). The sidecar has no window concept, so **Rust owns the map from PTY to window** and every stdout line passes through it.

**The label is the window's persistence identity**: `main` for the first window (fixed in `tauri.conf.json`), `ws-<n>` for every later one, never reused (§Workspace registry). Journal-only labels reserve numbers without opening windows.

**Every new window is cloned from `app.windows[0]`**, window settings and CSP included. **Never let Tauri add a nonce to the CSP's `style-src`** (`dangerousDisableAssetCspModification`; rationale).

**Never let a window's app webview throttle or suspend in the background**: `app.windows[0]` sets `"backgroundThrottling": "disabled"` (macOS 14+; a no-op on Windows and Linux; rationale).

**Capabilities are split**: `default.json` covers `main` and the `ws-*` glob, and `main-only.json` scopes `updater:default`, `core:app:allow-version`, and `core:resources:allow-close` (an update handle's release) to `main`, which structurally enforces that the install runs in the window the walk tears down last (`docs/specs/auto-update.md`). `standalone/scripts/tauri-conf.test.mjs` pins these.

### Workspace registry

**Rust holds the union of every window's Workspaces**, since each webview's store (`lib/src/lib/workspace-store.ts`) sees only its own. Each window reports its ids and names on every change.

- **Must mint numbered ids only in Rust**, `workspace:<n>` off one counter, handed to a webview in blocks (`workspace_reserve_ids`; at boot `boot_reserve_ids`, the Surface block in the same write) so a create mints synchronously; an id never renumbers and never collides across windows. Window labels and Surface ids (`surface_reserve_ids`; `docs/specs/transport.md` → "Surface ids") come off app-wide counters of their own.
- **Must persist the Workspace and window counters as the Surface counter persists** (`docs/specs/transport.md` → "Surface ids"), all three high-water marks in `<state root>/ids.json`. **Must hand out a window label even when the write fails**, from memory (rationale).
- **Must allow boot and Workspace creation when reservation fails**, using `workspace:<uuid>` ids, and **retain those ids for their lifetime**, even after reservation recovers (`docs/specs/dor-cli.md` → "Handle Model").
- **Must seed every counter at boot without ever lowering it**, above its persisted mark and every id a snapshot or retained arrival-journal record names; a window's report raises the Workspace counter too. **Never mint `workspace:1`**: it is a bare Wall's only Workspace.
- **A `dor` request naming a Workspace or Window routes to the window holding it** (§Routing). A target the registry cannot place — one no window reports, or a name two windows carry — falls through to the caller's window, which refuses a name duplicated there and otherwise resolves its own. **A target routes as a number only when it reads as `NUMERIC_WORKSPACE_REF`** (`dor/src/protocol.ts`); `007` and `0` are names.
- **Must broadcast the union, `main` first then by label number, on every report and window loss** (`dormouse://workspace-registry`); a webview pulls it once (`workspace_registry`) for what it missed booting, and lists every other window's for the Surface move picker (`docs/specs/layout.md` → Moving Surfaces between Workspaces).
- **Must read an id's number identically in Rust and `dor/src/protocol.ts`**, which the webview and browser harness use: `dor/test/id-cases.json` holds the shared cases.

Source of truth: `standalone/src-tauri/src/workspaces.rs`; `standalone/src-tauri/src/ids.rs`; `installWorkspaceRegistry` in `standalone/src/workspace-registry.ts`; `followOtherWindows` in `standalone/src/workspace-move.ts`.

### Routing

*Showing* an id is the source still consuming it until its transfer mark, otherwise its owner.

| Sidecar event | Key | Goes to |
|---|---|---|
| `pty:data`, `terminal:semanticEvents`, `terminal:toolEvents`, `terminal:clipboardOffer` | `data.id` | the window showing it; after the mark, dropped until its replay, from whose bytes the receiving window re-derives the events (rationale) |
| `pty:exit`, `terminal:clientInput` | `data.id` | the window showing it, never suppressed; id-less input dropped |
| `pty:replay` | `data.forWindow`, then `data.id` | the requesting window, including exited buffers; without an address, its owner; never suppressed |
| `pty:marked` | `data.id` | the window showing it; the id then falls silent until its replay |
| `pty:list` | `data.forWindow` | the window that asked |
| `alert:*` | `data.forWindow`, then `data.id` | that window; else the window showing the Session; neither → every window |
| `dor:controlRequest` | `params.workspace`, `params.window`, `data.surfaceId` | in that precedence: the window holding the named Workspace (§Workspace registry), the named window, the caller's Surface's owner; none → the most recently focused window (a never-focused one last), **never all** |
| `dor:controlCancel` | `data.requestId` | the window its request went to; unknown → every window |
| `burrow:ask` | `data.params.surfaceId` | its owner; a Surface with no PTY here, or an ask naming none, → every window (§Burrow service) |
| `voice:result` | — | nowhere: only one that outlived its invoke gets here |
| everything else | — | every window |

- **Ownership is minted only in `pty_spawn`**, dropped by `pty_kill` or the window going away, and reassigned by a transfer. **Never dropped by an exit, nor does an exit end a transfer's marking phase** (rationale). Minting clears any suppression left under that id. `pty_kill` drops the owner before the sidecar removes the Session's alert entry, so the removal's state reaches no window.
- **A PTY event no window owns is dropped, and the shell is reaped** (rationale). Outside a quit, `Destroyed` sends `pty:reap` for whatever the departing window still owned; the sidecar removes their alert entries and kills them. A quit's exit stops the sidecar with every PTY instead. **The quit teardown's `pty:gracefulKill` removes no entry**: windows still show those PTYs.
- **A `dor` request naming a Surface no window owns is answered with an error**, never handed to a sibling.
- **`pty_request_init`, `pty_graceful_kill` and `capture_agent_recovery` target the invoking window's own PTYs and take no ids**: a window tearing down must never touch a sibling's terminals. Each also excludes what an arrival claims (§Arrival queue).
- **Every webview listener names its own window**: Tauri delivers an `emit_to` event to any listener with the default `Any` target (rationale). `listenToWindow` in `standalone/src/window-label.ts` is the only caller of the event API, pinned by `standalone/scripts/window-listeners.test.mjs`.

Source of truth: `route` in `standalone/src-tauri/src/routing.rs`; `dispatch_sidecar_event` in `standalone/src-tauri/src/lib.rs`.

### Boot and geometry

**Boot reopens every window `sessions/` names**, `main` first then each `ws-<n>` in numeric order, capped at `MAX_RESTORED_WINDOWS` with the excess logged and left on disk. **An unreadable snapshot still opens its window**, booting fresh. **A session naming no `main` relaunches with a fresh, empty one**.

**Geometry is a sibling of the snapshot**, `sessions/<label>.geometry.json`, written through the same atomic writer and re-applied at boot, a maximized one over its unmaximized box. No `tauri-plugin-window-state` (rationale).

**Every window has a minimum size**, set in `standalone/src-tauri/tauri.conf.json` and cloned to every later window. **A restored or reopened box is raised to it and re-centered on the primary display unless a minimum-size patch is visible** (rationale).

Source of truth: `note_geometry` / `restore_windows` / `fit_geometry` in `standalone/src-tauri/src/lib.rs`.

### What a window's `Destroyed` settles

**Must clear label-keyed ownership, registry, geometry, and close state in the `Destroyed` arm**, when Tauri has removed the window from `webview_windows()` (rationale), and send the remaining live labels to the sidecar. **Must remove incoming arrivals from the reap before killing orphaned PTYs**; the source still holds those Sessions.

Source of truth: `WindowEvent::Destroyed` in `standalone/src-tauri/src/lib.rs`.

### Per-window close

**Closing a window with siblings alive, not closing, ends that window alone**; only the last window's close is the quit, on macOS too.

1. Rust prevents the close and emits `dormouse://window-close-requested`.
2. The webview acks; failing that, a watchdog destroys the window, **keeping its snapshot**.
3. It applies the confirmation and Reopen rules in `docs/specs/reopen.md` → "Workspaces and windows".
4. It removes its snapshot, kills its PTYs, and calls back `close_window`.

- **Must attempt to remove the blob, geometry and temp sibling included, before killing this Window's PTYs** (`docs/specs/transport.md` → "The governing rule"). A removal failure is logged and the close proceeds.
- **It runs no agent-recovery capture**: nothing resumes; Reopen rebuilds.
- **Must also confirm before discarding an approved update.** That prompt alone leaves the window reopenable (`docs/specs/auto-update.md`).
- **Must refuse every later save for a label whose close removed its snapshot, geometry included, for the process lifetime**; no label is reused within a process.

**The ack and confirm gates are one shared flow with the quit** (`createTeardownFlow` in `standalone/src/teardown-flow.ts`): a quit votes and waits its turn in the walk, a close tears down at once.

**Arbitration.** **A second flow is never refused in silence**: an unsettled context parks its flow and leaves its host waiting on a decision that cannot come.

| Arriving | Holder | Outcome |
|---|---|---|
| quit | a close still on its dialog | the close is cancelled (`window_close_cancel`); the quit takes over |
| quit | any committed flow | the quit acks and **votes**, since this window is ending anyway |
| close | a quit, in any state | refused at once with `window_close_cancel`; the window stays |

**A quit cancelled elsewhere drops only a quit's dialog**, never this window's own close question. Pinned by `standalone/src/teardown-arbiter.test.ts`.

Source of truth: `standalone/src/window-close.ts`; `request_window_close` / `finish_window_close` in `standalone/src-tauri/src/lib.rs`.

### Transfer

Dirty Tool consent: `docs/specs/dor-tool.md` → Closing unsaved Tools.

A Workspace moves between windows without ending anything (`docs/specs/transport.md` → "Transferring a Workspace"); the protocol and every failure path are §Arrival queue. Presentation is `docs/specs/layout.md` → Workspace motion.

- **A window whose last Workspace left closes itself**, with no confirmation and no kill.
- **Must collapse the source only after `workspace-departed` confirms adoption, before committing its release and removing its tab or closing its Window.** `standalone/src/workspace-move.test.ts` pins this order.
- **Must preserve membership and aux terminal ownership from preparation through settlement**: refuse Surface creation, closure, Reopen, renderer changes, Break, and aux terminal creation, Reset, or Promote. Unfinished promotion refuses preparation.
- **A carrier — a payload naming `surfaceArrival` — mounts in the background and, after `adopt_done`, moves its Surface into the Workspace it names.**
- **A pane's aux terminal Session travels with it**, directly after its source, which lets the target's resume re-parent it; nothing else in the payload names it.
- **A Workspace that comes back must mount from the record it brought**, never the plan it first booted with.

Source of truth: `prepareWorkspaceTransfer` in `lib/src/components/wall/workspace-transfer.ts`, `standalone/src/workspace-move.ts`, `transfer_workspace` in `standalone/src-tauri/src/lib.rs`.

### Tear-out

A tear-out's first flush writes `sessions/ws-<n>.json`; everything else is the transfer above.

### Arrival queue

**An arrival is one transaction keyed by `workspaceId`**, carrying the source's Workspace, its `terminalIds`, and `allIds` naming every member Surface, under Rust's own `from` / `to`. Rust holds the record from the source's invoke until the target adopts the Workspace or dies, and every step reads that record rather than inferring it from the suppression map (rationale). The mark-and-replay split is `docs/specs/transport.md` → "Transferring a Workspace".

```mermaid
sequenceDiagram
  participant S as Source webview
  participant R as Rust
  participant P as Sidecar
  participant T as Target webview
  S->>R: transfer_workspace / open_workspace_window
  Note over R: begin_arrival: journal, then owner := target
  R->>P: pty:mark {ids}
  P-->>S: pty:marked {id, mark}
  Note over R: drop id's output until target replay
  S->>R: transfer_workspace_content (buffers at marks)
  R-->>T: workspace-arriving (tear-out: build window)
  T->>R: take_arrivals, then adopt_ready
  R->>P: pty:requestInit {ids, marks, requestId}
  P-->>T: pty:list, pty:replay since mark, alert:state
  alt adopted
    T->>R: adopt_done
    R-->>S: workspace-departed
  else adopt_failed, Destroyed, window not built, or ARRIVAL_MAX
    R-->>S: workspace-arrival-failed {replayIds}
    R->>P: pty:requestInit {forWindow: source, marked ids}
    P-->>S: pty:replay since mark
  end
```

- **Must refuse preparation if the captured Workspace changes during CWD probes.**
- **Must return preparation refusals as `{ moved: false, reason }` without changing ownership.** On `Ok` the source marks the Workspace **transferring**: still mounted, nothing released, omitted from `getWindowSnapshot`.
- **An arrival without content is not drainable.**
- **The target arms its collector before `adopt_ready`** (rationale), and `pty:requestInit` names **that arrival's ids and no others**. The target mounts the Workspace at the payload's index, else the drop index, and **never spawns or kills**.
- **`workspace-departed` names that Workspace alone.** Only then does the source release it (`docs/specs/transport.md` → "Transferring a Workspace") and close it, and its window if it was the last.
- **A transferring Workspace is in no snapshot its source writes, and neither end's teardown kills or interrupts its shells.**
- **Must await `adopt_done` before installing a torn-out Window; refusal releases its resumed Sessions and boots fresh.** **A refused `adopt_done` unwinds the mount** from the received payload, releasing (never killing) and closing the Workspace, without preparing another move (rationale).
- **A refused arrival hands the shells back**: Rust drops the record and the source clears **transferring**. With both ends gone the shells are reaped.
- **An arrival unadopted after `ARRIVAL_MAX` is handed back** by a watchdog armed at `begin_arrival`, retiring only the record it was armed for.
- **A hand-back replays what the marked ids missed** (rationale): each marked id stays suppressed until its since-mark replay lands in the source's existing xterm; an id never stamped goes straight back. **Must retain source cuts from `pty:marked` through target replay and natural exit until settlement, and discard them on explicit kill.** **Must apply a handed-back PTY's exit status after its replay**, leaving its pane dead with no running command.
- **`take_arrivals` does not consume**; the record settles at `adopt_done` or `adopt_failed`. **Never run two arrival drains in one window at once** (rationale).
- **`begin_arrival` journals the arrival in `sessions/arrivals.json` before ownership moves**, never in either window's snapshot (rationale); **a failed write refuses the move with nothing changed**. **Must retain the record until both snapshots reflect the outcome** — marked settled at adoption, its durable destination reversed on hand-back — and **tombstone settled arrivals into a deliberately closed Window until both snapshots omit them**; failed writes are logged and block nothing live.
- **A record left at boot merges into its recorded destination before `restore_windows`**, so the Workspace restores once, with fresh shells. **Must retain a failed merge's record for retry, roll back the target if trimming the source fails, and preserve a settled arrival's newer target record.**

Source of truth: `Arrival` in `standalone/src-tauri/src/routing.rs`; `begin_arrival` / `restore_arrivals` in `standalone/src-tauri/src/lib.rs`; `standalone/src/workspace-move.ts`; `markWorkspaceTransferring` in `lib/src/lib/window-session-aggregator.ts`.

### Dragging a Workspace between windows

**A pointer captured on a strip tab keeps delivering `pointermove` and `pointerup` outside the window**, so the gesture stays the webview's and Rust is only asked which window is under the cursor (`window_at_cursor`; rationale). **The release transfers there, or tears out with the cursor over no window or this window outside its strip, never a window's only Workspace.**

**Among windows containing the cursor the most recently focused wins** — the OS exposes no z-order. **The target decides the drop index**, never before its sidebar.

Source of truth: `window_at` in `standalone/src-tauri/src/routing.rs`; `standalone/src/workspace-drag.ts`.

### Console window parenting

On Windows the window holding a PTY owns its ConPTY console window, so a dialog a console program owns by `GetAncestor(GetConsoleWindow(), GA_ROOTOWNER)`, as MSAL sign-in does, stays above that window instead of falling behind Dormouse (rationale).

- **Only Rust names a window handle.** `pty:spawn` carries `parentWindow`, the HWND's native-order bytes as hex, beside the webview's options and never in them; the sidecar hands it to node-pty's `setParentWindow` in the spawn's own tick, before the shell launches. **Never persist it.**
- **Must re-parent where ownership settles**, with `pty:parentWindow {ids, parentWindow}`: at `adopt_done` to the target, at every hand-back to the source (§Arrival queue); never at a transfer's start, when a tear-out's target has no window yet.
- **A refused or failed parent never blocks a terminal**: the sidecar logs it and the PTY runs unparented.
- **A modal dialog disables its owner until dismissed**: the one window holding that terminal, every pane in it included; sibling windows stay usable.
- **Must re-enable a window that stays disabled, unminimized, with no visible window in its owner chain** over consecutive recovery ticks, so a dead dialog — its process the shell or a child the shell outlives — never strands the window (microsoft/node-pty#996 recovers only on shell exit). A minimized window hides the dialogs it owns, so it is never judged. **Never take foreground back** after a recovery: Windows has already activated another app, and the user clicks back in.

Source of truth: `standalone/src-tauri/src/console_parent.rs`; `pty_spawn` / `send_parent_window` / `start_console_parent_recovery` in `standalone/src-tauri/src/lib.rs`; `setParentWindow` in `standalone/sidecar/pty-core.js`. `standalone/scripts/conpty-dialog-probe.ps1` opens such a dialog by hand.

## Persistence

**One `PersistedWindow` per window, every Workspace in it**, restored on the next launch (`docs/specs/transport.md` → "The governing rule"). The Window collector's writer is `TauriAdapter.saveWindowState`; `getWindowState` is the boot reader. Collector and cwd probes: `docs/specs/transport.md` → "Persisted session types".

**Boot restores per Workspace off one live-PTY list.** Reload and relaunch are the same path: no `beforeunload` handler kills a PTY, so a reload's PTYs partition by saved pane id, while a relaunch's list is empty and every Workspace cold-restores at its saved cwds. **A live PTY no saved Workspace names goes to the active Workspace**, except an aux terminal, which goes to the Workspace holding its source.

**Nothing is deleted at boot but what the arrival merge settles and another format's state** (`docs/specs/transport.md` → "Retiring the transcripts already on disk"). **Before the arrival merge, boot must delete each snapshot of another `PersistedWindow.version`, with its temp and geometry, and each arrival record holding another `PersistedSession.version`** (`docs/specs/transport.md` → "Persisted session types").

**Never back the session blob with WebKit `localStorage`** — a WAL that grows without bound (rationale). The blob rides the `SessionKeyValueStore` seam over the Rust-backed `standalone/src/tauri-session-store.ts`. Theme selection still persists on `localStorage` (`docs/specs/theme.md`).

**Must serialize the native session-store writes and distinguish the read cache from the last successful disk write.** This is the complete write-pipeline model after boot hydration; dirty capture belongs to `docs/specs/layout.md` → Session persistence.

| Pipeline | Event | Next state / effect |
|---|---|---|
| Idle | Value equals both the read cache and last successful write | Idle; no write |
| Idle | New value, or retry of an unchanged failed value | Writing; update the read cache and send the value |
| Writing, with or without queued value | Same cached value requested | Unchanged; coalesce |
| Writing | Different value requested | Writing with queued value; update the read cache |
| Writing with queued value | Another different value requested | Keep only the latest queued value |
| Writing, with or without queued value | Write succeeds | Advance the successful value; write the queued value if any, otherwise idle |
| Writing, with or without queued value | Write fails | Log; leave successful value unchanged; write the queued value if any, otherwise idle |
| Any | Drain requested | Resolve only when idle; later queued writes extend the wait |

**Never interpret a resolved drain as proof every write succeeded.**

**Rust file store.** `save_session` / `load_session` persist the blob as one atomic file per Tauri window, `<state root>/sessions/<label>.json`:

- **The label is sanitized** so it cannot escape the directory.
- **Temp-then-rename**, the temp file fsynced first and, on unix, the directory after, best-effort (rationale). **The writer removes its own temp file on every error path**, so only a crash leaves one.
- **Window identity is implicit**: each command keys by the invoking window's label, so the frontend stays window-agnostic.
- Only §Per-window close, the boot merge (§Arrival queue), the discard above, and a failed Reopen delete a snapshot.

**Must keep all state in `dormouse_data_dir`**: `app_local_data_dir`, on Windows its `state` folder, never Roaming nor around WebView2's `EBWebView` (rationale). Windows pane webviews keep their profile in `pane-webview` beside both, outside `state`'s owner-only restriction. **Must root debug state at `<data dir>/dev`, release state at the data directory** (rationale), Burrow state directly under it. **Rust passes the sidecar its two directories by environment**, each created owner-only first and empty when it could not be: `DORMOUSE_STATE_DIR` (the Burrow store, the data directory) and `DORMOUSE_RECOVERY_DIR` (the state root; rationale). The browser-dev harness sets both to its per-run temp directory.

**The session store is owner-only before any bytes are written** (`docs/specs/security-local.md` -> "Persisted state"; rationale). **Must abort a snapshot save if either permission change fails**, preserving the previous snapshot. **Must withhold a state directory whose restriction fails**, logging a `WARNING` naming the path; the Burrow store and recovery record then stay in memory.

**Must await the store pipeline before exiting**, under the quit timeout (§Quit flow; rationale).

Source of truth: `windowStateSlot` in `standalone/src/window-recovery.ts`; `restoreWindowOrFresh` in `standalone/src/window-restore.ts`; `TauriSessionStore` in `standalone/src/tauri-session-store.ts`; `discard_other_formats` / `dormouse_data_dir` / `state_root_from` / `prepare_owner_only_dir` in `standalone/src-tauri/src/lib.rs`.

### Agent recovery

**Must run shared capture and record ownership in the sidecar**, under `docs/compatible-agents.md`. **`capture_agent_recovery` and `take_recovery_commands` answer `{ error }` on a throw** rather than stranding the invoke.

- **Must store the record at `<state root>/recovery.json`.**
- **Must claim the saved Window's pane ids across all its Workspaces from `TauriAdapter.init()`**.
- **Must restrict capture to the closing Window's eligible PTYs** (§Teardown ordering, §Arrival queue).
- **Never capture in the browser-dev harness**; it claims records but reloads resume live PTYs.

Source of truth: `pty:captureRecovery` / `recovery:take` in `standalone/sidecar/main.js`.

## Quit flow

Tool close consent: `docs/specs/dor-tool.md` → Closing unsaved Tools.

Source of truth: `QuitMachine` in `standalone/src-tauri/src/quit_state.rs`; `standalone/src/quit.ts` (the webview orchestrator).

**Must intercept every quit trigger in Rust but Windows session end and POSIX signals**, and run the webview teardown first (rationale).

**Every window votes before any window is torn down** (rationale); the walk then tears them down one at a time.

- **A cancel is refused once the walk starts**, and **the walk tears `main` down last**.
- **A window that leaves outside the flow is forgotten**, its vote never waited on. **A flow that runs out of windows exits.**
- **A quit keeps every window's snapshot on disk.** A quit mid-transfer restores the Workspace at most once: from the target once it has published it, or from a source handed it back; a source torn down before its target adopts leaves it in no snapshot (§Arrival queue).

### Trigger interception

Every trigger funnels into `request_quit(app)`:

| Arm | Fired by | Guard |
|---|---|---|
| `WindowEvent::CloseRequested` | the window close button | `api.prevent_close()` unless approved; refused outright while the walk runs. Only the **last** window's close is a quit (§Per-window close) |
| `RunEvent::ExitRequested` | a window-level exit request | `api.prevent_exit()` unless approved; its `code` is ignored |
| the app menu's Quit item | the menu and its `Cmd+Q` | a **custom** `MenuItem`, never `PredefinedMenuItem::quit` (macOS; rationale) |
| `applicationShouldTerminate:` | the Dock's Quit, `osascript`, logout, restart | spliced onto tao's live delegate class at `Ready`, holding it (`NSTerminateLater`) and starting the flow; after approval, `NSTerminateNow` (macOS; rationale) |
| the `quit_restart` command | the update notice (`docs/specs/auto-update.md`), `dor app restart` | `request_quit` with the restart intent (§Restart) |

**Never refuse an OS terminate** (rationale). **Must answer a held terminate on every exit and on `quit_cancel`**, or the app hangs.

Source of truth: `standalone/src-tauri/src/macos_terminate.rs`.

### Quit protocol

`request_quit` clears every window's `acked`, bumps `seq`, and broadcasts `dormouse://quit-requested`; **it must leave a walk in flight alone and keep every vote already cast**. Each window's orchestrator (`initQuitFlow`):

1. **always `quit_ack`s first**, even if it then dedupes the event out;
2. **`quit_vote`s** when ready — at once when all-idle, else after the user confirms; **a vote is not a teardown**;
3. `quit_progress`es when its own `quit-teardown` arrives, after the pending-kill drain, and at the install phase boundary;
4. tears down (§Teardown ordering), then `quit_window_done`, or `quit_proceed` in the last window, which approves and calls `app.exit(0)`;
5. on a dialog cancel, calls `quit_cancel`, which bumps `seq` and drops every window's dialog. **Nothing else cancels.**

A **watchdog** thread keeps quit bounded against a dead or wedged webview:

| Phase | State | Budget |
|---|---|---|
| 1 — ack | some window has not acked | **past §UI watchdog's threshold**, like the close's (rationale); then log and `app.exit(0)` |
| 2 — voting | acked, no window walking yet | **none** — a window may be waiting on a human, who must never be force-quit; only approval or a `seq` bump ends it |
| 3 — walking | one window tearing down | `QUIT_PHASE_TIMEOUT_MS` per phase, refreshed by `quit_progress` and by the walk advancing; no progress ⇒ log and exit |

**Phase 3's budget must exceed the webview's teardown ceiling and the install phase's sidecar-kill cap** (`docs/specs/auto-update.md` → "Sidecar teardown on Windows"); `lib/src/lib/mirrored-constants.test.ts` pins the ceiling, nothing pins the install phase.

**Must use the Workspace typed-letter confirmation for window close and quit**, naming every Workspace in the window, hidden ones included. It opens for running Sessions; an all-idle quit proceeds without a prompt. The letter rule is `docs/specs/layout.md` → Workspaces.

- **Must cancel an unconfirmed request if Workspace membership changes**, including while awaiting unsaved-file consent; switching and reordering preserve it.
- **Must exclude transfers from host teardown.** An app quit queues while any arrival is pending, a native window close while that window is an arrival endpoint, and each retries through normal confirmation once the transfer settles; quit supersedes queued closes. **Must refuse new transfers while app quit or either endpoint's close is queued, confirming, or tearing down.**

Source of truth: `openQuitConfirm` in `standalone/src/quit-confirm-store.ts`; `WorkspaceTeardownModalHost` in `standalone/src/WorkspaceTeardownModal.tsx`. Cross-window voting is pinned by `standalone/src/quit.test.ts`.

### Teardown ordering

**Every step of `runQuitTeardown` is individually bounded, and steps 2–7 sit under a ceiling derived from the sum of their bounds, never a literal**, counting Rust's round-trip margin for the two steps that reach the sidecar (`QUIT_TEARDOWN_CEILING_MS` in `standalone/src/quit.ts`; pinned by `lib/src/lib/mirrored-constants.test.ts`). The steps:

1. `finalizePendingKills` (`docs/specs/reopen.md` → "Labs: No-confirm delayed kill"), then a fresh `quit_progress`, so its bound never spends the ceiling's watchdog budget.
2. `captureAgentRecovery` — **before any save or kill**, since an agent's resume invocation exists only between the interrupt and the kill (§Agent recovery; rationale). **A failed capture must not abort the steps behind it.**
3. `requestSessionFlush` — while PTYs are alive, so CWDs are fresh.
4. `gracefulKillPtys` — this window's PTYs (§Rust ↔ sidecar bridge).
5. `requestSessionFlush({ probeCwd: false })` — the post-exit state (`docs/specs/transport.md` → "Persisted session types"; rationale).
6. `flushWindowSession` — the one Window blob, bounded like the rest.
7. `drainSessionSaves` (§Persistence).
8. **In the last window only**, if an update is pending, a fresh `quit_progress` then `installPendingUpdate()`, strictly after the save (`docs/specs/auto-update.md`); the phase-3 watchdog backstops a hung installer.
9. **Always** `quit_window_done`, or `quit_proceed` in the last window, in `finally`.

### Restart

A restart is a quit that relaunches: the same vote, confirmation and teardown, with only the exit changed.

- **The trigger that leaves `Idle` unapproved fixes the intent** — whether to relaunch, and the requesting Surface. A repeat trigger keeps it, a cancel clears it, and a quit queued behind a transfer carries it. `quit_restart` answers whether the quit it landed in relaunches — `false` when it joined a plain quit.
- **`dormouse://quit-requested` carries only `{ requester }`**: a restart asks exactly what a quit asks.
- **The requester never counts as running work in the restart's confirmation** (`quitRunningWork`); every other running Session still asks, and Workspace and window closes count everything.
- **Every approved exit stays `app.exit(0)`; the relaunch runs in `RunEvent::Exit`, after `shutdown_sidecar_and_wait`**, via `tauri::process::restart`, which on macOS re-reads `Info.plist`, so a bundle replaced in place starts as the new version. **Never `AppHandle::request_restart`** (rationale).
- **Must clear the restart intent when macOS re-sends an OS terminate after approval**, so logout never relaunches.
- **`quit_restart` refuses a debug build and an executable `tauri::process::current_binary` cannot resolve** (rationale).
- A Windows quit holding an update relaunches by its installer instead (`docs/specs/auto-update.md` → "Platform behavior at quit").

Source of truth: `quit_restart` in `standalone/src-tauri/src/lib.rs`; `QuitIntent` in `standalone/src-tauri/src/quit_state.rs`.

## Logging

Windows release builds (GUI subsystem) stream nothing to a launching terminal. Rust appends sidecar stderr, stray stdout, an unparseable protocol line's size alone, and its diagnostics to `dormouse.log`, overridable via `DORMOUSE_LOG_FILE`:

| Platform | Directory |
|---|---|
| Windows | `%LOCALAPPDATA%\Dormouse Terminal` |
| Linux | `$XDG_STATE_HOME/dormouse-terminal`, else `~/.local/state/dormouse-terminal`; `/tmp` only when neither is an absolute path |
| macOS | `$TMPDIR` |

Startup keeps the previous run's log as `dormouse.previous.log`. The log is owner-only (`docs/specs/security-local.md` -> "Persisted state").

Source of truth: `init_log` / `read_update_log` in `standalone/src-tauri/src/lib.rs`.

## UI watchdog

macOS release builds restart a page whose main thread stops answering, onto the live sidecar (rationale). Off in debug builds; `DORMOUSE_UI_WATCHDOG=1` or `=0` overrides either way.

- **Must probe with a script evaluation**, whose completion fires only once the page's main thread has run it, never with a page-side timer or listener. The page arms with `ui_watchdog_arm` only after its first commit, so a boot is never judged a hang; a page that starts loading, or a destroyed window, is disarmed until its successor arms.
- **Must count a page's silence only from when the host main thread sent the probe**, and never across a host stall, a sleep, a quit, or the window's own close.
- **A page silent for 5 s is restarted, or for 30 s when restarted in the last 5 min** (rationale): its WebContent process is sampled into `hangs/` under the state root, then SIGKILLed, and Tauri's default terminate handler reloads it onto its PTYs (§Persistence). **Must not register `on_web_content_process_terminate`**, which replaces that reload. Windows sharing the process restart with it.
- **The reloaded page says so once** in the Baseboard, with the sample's path; the host log records every restart.

Source of truth: `start_ui_watchdog` in `standalone/src-tauri/src/lib.rs`; `Watchdog` in `standalone/src-tauri/src/ui_watchdog.rs`; `UiWatchdogArm` in `standalone/src/ui-watchdog.tsx`.

## Objective-C exceptions

**Must build release with `panic = "unwind"`**, so an Objective-C exception that AppKit raises beneath a tao callback, such as the `sendEvent:` override, unwinds to AppKit, whose event loop reports it and keeps running (rationale).

**Rust panics still abort** (`abort_on_panic`, installed first in `run`). **An exception raised inside the Tauri event handler still aborts** (rationale).

Source of truth: `abort_on_panic` in `standalone/src-tauri/src/panic_policy.rs`; `[profile.release]` in `standalone/src-tauri/Cargo.toml`. Pinned by `standalone/src-tauri/tests/objc_exception_unwinds.rs`.

## Build and development

Source of truth: `standalone/package.json`, `standalone/src-tauri/tauri.conf.json`, and the root `package.json` for `dev:standalone` and `innerdogfood`; `standalone/scripts/tauri.mjs`; `runDev` in `standalone/scripts/dev-standalone.mjs`.

- **Must prepend the wrapper's Node directory to PATH without setting binary overrides.** Runtime requirements: `docs/specs/security-supply-chain.md` → "Bundled runtime".
- **The sidecar bundle and the webview bake `DORMOUSE_RELAY_ORIGIN`** (`docs/specs/relay.md` → "Relay origin"); the webview CSP has no relay sources (`standalone/scripts/tauri-conf.test.mjs`).
- **A self-host `tauri build` overlays no updater endpoint and no updater artifacts**, so the binary cannot reach `dormouse.sh` and needs no signing key. Pinned by `standalone/scripts/dev-standalone.test.mjs`.
- **Must keep each Tauri JS binding (`@tauri-apps/api`, `@tauri-apps/plugin-*`) on its crate's major.minor**: `tauri build` and `tauri dev` reject a mismatch and CI runs neither, so Renovate's `tauri` group moves the npm and cargo halves in one PR, with `wry`, the one copy `tauri-runtime-wry` links. Pinned by `standalone/scripts/tauri-lockstep.test.mjs`.
- The bundle ships the whole sidecar via the `../sidecar/**/*` resources glob, including node-pty's prebuilds + bundled ConPTY and the shell-integration scripts (`docs/specs/theme.md` -> "OSC color queries on Windows require the bundled ConPTY", `docs/specs/terminal-state.md` -> "Shell-integration injection").
- **Must start native dev with Vite on an OS-assigned loopback port** (`DORMOUSE_BROWSER_DEV_VITE_PORT` may pin it) **and key the Tauri identifier to the canonical worktree path**, so parallel worktrees and the installed app never share a port or app data.
- **Never stop another process to free a port**: an occupied pinned port fails, and Windows pre-dev cleanup touches only sidecars executing from this worktree's default debug directory, never a listener by port.
- **May point a dev build at a local `pnpm dev:hosted`** — the origin it prints, with `DORMOUSE_RELAY_IS_HOSTED=1` — to speak managed voice through it; it answers no other `Host` (`docs/specs/security-local.md` -> "Persisted state").

### Standalone browser-dev harness

`pnpm innerdogfood` starts the standalone sidecar directly, a localhost-only HTTP bridge, and Vite with `VITE_DORMOUSE_BROWSER_DEV_HOST`, then opens the app in an `agent-browser` session; that env var selects `BrowserSidecarAdapter`. Inside Dormouse, `dor tool innerdogfood` starts and shows it.

- **Must bind OS-assigned ports for Vite and the HTTP bridge by default**, and **derive the default browser key from the canonical worktree path**, so parallel worktrees are isolated. `DORMOUSE_BROWSER_DEV_VITE_PORT` / `DORMOUSE_BROWSER_DEV_HOST_PORT` and `DORMOUSE_BROWSER_DEV_AB_SESSION` may pin them, at the caller's own isolation risk; an occupied pinned port fails startup.
- **Must open through `dor agent-browser` when `DORMOUSE_SURFACE_ID` is set**, otherwise `agent-browser`, and print the app URL, the bridge token, the browser identity, and the command to drive it. **Must print a `--key` as a key, never as a session** (`docs/specs/dor-browser.md` → "Managed identity"). **Must leave the browser to the Tool when its own terminal is a Tool** and no session is pinned, printing the Tool's handle.
- **Must give its sidecar a private `AGENT_BROWSER_SOCKET_DIR`**, since the inner app names managed sessions as the installed app does; the harness's own browser keeps the caller's. **Must stop the daemons and browsers that directory names before removing it on exit**: nothing can reach them once it is gone.

The bridge is a transport shim over the same sidecar protocol, not a second PTY implementation, and mirrors the page's console output to the harness's terminal. The Burrow rides it too, against a per-run temp state directory.

**The bridge is authenticated**: its gates are `docs/specs/security-local.md` -> "Loopback Listeners". The token is per-run, attached by `BrowserSidecarHost.url()` alone, and **never the `dor` control-API `controlToken`** (rationale); **the CORS origin is never `*`** (rationale). **A CORS preflight is the one carve-out**: `OPTIONS` answers `204` with the CORS headers before the token check.

The harness **may omit** native-only desktop chrome and pane webviews but **must preserve** every `PlatformAdapter` contract the app uses, the sidecar's alerts included, so a rule that holds only across the host boundary is exercised. **Each page is the window its `?window=` names** (`main` by default, or `ws-<n>`): the bridge stamps that label as Rust does and routes lines per §Routing, without Workspace transfers. **Never reap a page's PTYs when its stream drops**: a reload resumes them. It **must mirror** standalone's Session-persistence answer — one `PersistedWindow` per window in `localStorage`, its id counters persisted per worktree (`docs/specs/transport.md` → "Surface ids"), and the same agent-recovery claim against a per-run temp state directory — and never captures (§Agent recovery). **Tauri APIs must not be required at static module-evaluation time** when `VITE_DORMOUSE_BROWSER_DEV_HOST` is set.

Source of truth: `standalone/scripts/dev-agent-browser.mjs`; `standalone/src/browser-sidecar-adapter.ts`.

## Future

**Scope: console-parenting-vscode** (§Console window parenting)

- **VS Code**, once it offers a supported way to name the window hosting a webview to Dormouse's own PTY host: `window.nativeHandle` is a proposed, Insiders-only API tracking the active window.

**Scope: siri-setting**

- **A setting to allow the Siri affordance**, for users who want Siri in Dormouse. The override stays installed and `disallow` reads the setting, answering from `WKWebView`'s own implementation when it allows Siri: the runtime cannot remove a method, so toggling is a flag, not a second swap.
