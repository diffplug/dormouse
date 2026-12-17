# Layout Spec

> - See `docs/specs/glossary.md` for canonical state names, layer definitions, and transition verbs. This spec uses the glossary's vocabulary throughout.
> - **Owns:** the interaction model on top of Lath — modes and keyboard dispatch, navigation, minimize/reattach, kill/rename, the selection overlay, session lifecycle + persistence recovery, and the Workspace model. Pane chrome: placement and any size another module relies on.
> - **Defers:** engine internals (split tree, rects, DnD, animator) to `docs/specs/tiling-engine.md`; alert/TODO/speech behavior and which visual state shows when to `docs/specs/alert.md`; per-Session semantic state (CWD, command lifecycle, title candidates, header derivation, grouping keys) to `docs/specs/terminal-state.md`; browser surfaces to `docs/specs/dor-browser.md`; selection/copy/paste and the mouse-override icon to `docs/specs/mouse-and-clipboard.md`; persisted shapes to `docs/specs/transport.md`; tokens to `docs/specs/theme.md`.
> - **Convention:** "Session" where a statement is terminal-specific, "Surface" where it holds for both.

## Conceptual model

A Wall renders one Workspace's Surfaces as Panes in Content or Doors on the Baseboard. Pane↔Door preserves the Surface; a Doored browser or Tool Surface keeps its backing session while releasing its viewer resources ([Minimize and reattach](#minimize-and-reattach)). Standalone and the website's desktop playground mount one Wall per Workspace and switch between them ([Workspaces](#workspaces)), one of which may be pinned beside the rest ([Sidebar](#sidebar)). VS Code maps each Workspace to a webview (`docs/specs/vscode.md`).

## Shell layout

Lath holds the geometry; the Wall holds selection (`selectedId` / `selectedType`) and modes. Source of truth: `Wall` in `lib/src/components/Wall.tsx`.

## Content

Pane drag scopes: `docs/specs/tiling-engine.md` → "Hierarchical drag and drop". The Wall commits the op and owns selection after it: a center drop lands exactly where `Cmd/Ctrl+Arrow` would ([Spatial navigation](#spatial-navigation)). Source of truth: `onProposeMove` in `lib/src/components/Wall.tsx`.

### Pane header

**Must keep a Tool's unsaved-change dot visible in its Pane header and minimized Door**, across header widths and faces (`docs/specs/dor-tool.md` → Unsaved changes): in a Pane it rides in Kill, else at the right edge where the tier or the rename editor hides Kill.

**Must mark every preview slot in its Pane header and Door**, naming it Preview in the label's tooltip and the Door's accessible name. **Must keep the slot on a double-click of its Pane header whose first press lands in the header itself, off its controls** (every button, and an open rename; rationale). **Must offer Keep open in its terminal context too**, only while it is the slot. Slot semantics: `docs/specs/dor-tool.md` → Preview slot.

**Must hold the slot's header while a switch holds its ghost** (`docs/specs/dor-tool.md` → Switching the slot): the ghost's face and Display glyph stay until the new view is ready. A terminal face's label keeps its name until the retarget, then shows the Tool's name (`docs/specs/dor-tool.md` → Naming); derivation resumes once ready. A serving Tool's name, read from its params, needs no hold (rationale).

**Must offer document Back/Forward on both Tool faces when the Surface has history**, in Terminal Context at narrow widths (`docs/specs/dor-tool.md` → Document navigation). **Never give a Tool an address or a dev-server chip** (rationale).

Every Pane header ends with the pane-action group: zoom/unzoom, minimize, kill.

**Must place the status slot right after the title, before the fail glyph**, in Pane headers, Doors, and Workspace tabs, so status never moves the title (contents: `docs/specs/alert.md` → Pane Header).

The label is the `DerivedHeader` (`docs/specs/terminal-state.md`). Click renames, except on a preview slot, whose label is drag area; right-click opens the terminal context ([Header context menu](#header-context-menu)).

Source of truth: `TerminalPaneHeader` in `lib/src/components/wall/TerminalPaneHeader.tsx`; `SurfacePaneHeader` in `lib/src/components/wall/SurfacePaneHeader.tsx`; `ToolPaneHeader` in `lib/src/components/wall/ToolPaneHeader.tsx`.

#### Header context menu

**Must open the terminal context from terminal header, body, and command-mode `a`, `?`, and `!` entry points.** **Must open a browser Surface's context from its header and `?`**, properties only, so `a` and `!` are consumed no-ops there (`docs/specs/dor-browser.md` → Browser Context). Doors have no context.

**Must offer switching between properties and the terminal.** A Session's properties show the Surface id, directory, and ports. For Tools see `docs/specs/terminal-context.md` → Tool context. **Must open on properties by default.** `!`, a Tool's Terminal Context button, and a refused source closure open on the terminal (`docs/specs/terminal-context.md` → Promotion and source closure). Mouse ownership follows `docs/specs/mouse-and-clipboard.md` → Terminal context input.

**Must render one context per Wall in a stable Wall-level overlay**, anchored to the invoking source and following its painted bounds without resizing panes or remounting the aux terminal. An outside pointer press or explicit close dismisses it; its copy editors count as inside.

**Must choose placement on opening and retain its side while usable. Never reposition in response to terminal output.** It goes beside the source where a usable candidate fits, else over the source's top half, or from `!`, its half opposite its visible terminal cursor; minimized panes do not count, and zoom uses single-pane placement. **Must always offer above and below**, covering that half of the source where no panel fits beside it, so every move can be undone. **Must remember a manual side choice per source for the mounted Wall's lifetime**, never on disk; an unavailable choice falls back automatically. **Never place properties below their source on their own**, a remembered choice included; a terminal below switched to properties keeps its side.

**Must offer a port's or page's launch targets through one action that lists them all, at every width** (rationale).

**Must focus context controls on opening.** Choosing the terminal by `!` or the properties' switch focuses it once shown. **Must focus the fresh aux terminal after Reset only if the original context still shows the terminal in the active Workspace.**

**Must show every choice list inside the context, never a native picker**: its nth row answers key n up to nine, disabled or not, and focus starts on the first enabled row (rationale). **Must answer the properties' keys for every opening, in either Wall mode, and label each but the placement arrows and `Esc`** (`docs/specs/shortcuts.md` → Terminal context properties, Browser context properties). Explicit entry into the aux terminal's xterm gives it terminal keys, Escape there included. Escape from controls closes the innermost disclosure, then the context. Terminal clipboard routing uses the focused aux terminal rather than the selected source.

**Must promote by adopting the aux terminal Session into a new split beside the source**, preserving identity and focusing it. Aux terminal lifetime and source closure: `docs/specs/terminal-context.md`.

Source of truth: `TerminalContextOverlay` in `lib/src/components/wall/TerminalContextOverlay.tsx`.

### Pane body

**The terminal host's background must match the terminal screen exactly** and clip to the pane's rounded bottom corners (rationale); **never paint terminal content backgrounds from the outer leaf containers**.

**Must share scroll-safe pane messages across iframe status, Tool approval, and port conflicts**, keeping all controls reachable in small panes.

**Must pin a held pane's strip to the body's bottom-right corner, never in the header**. Hold semantics: `docs/specs/remote-api.md` → "Size authority: last-attach-wins".

Source of truth: `lib/src/components/TerminalPane.tsx`; `PaneMessage` in `lib/src/components/design.tsx`; `SizeHoldStrip` in `lib/src/components/wall/SizeHoldStrip.tsx`.

### Alarm overlay

A ringing terminal Session gets an overlay spanning its whole Lath leaf through the engine's per-leaf overlay slot; browser surfaces never render it. **Must never intercept pointer/focus routing or change geometry.** Its two layers straddle the header: the wash and label sit above terminal content but below the header, the mouse-override banner, and the held-pane strip, so none is tinted; the perimeter ring sits above the header and below the sashes, so the treatment reads as one rounded rectangle around the Pane (rationale). Which row shows when: `docs/specs/alert.md` → Pane Header.

Source of truth: `AlertRingIndicator` in `lib/src/components/wall/AlertRingIndicator.tsx`.

### Pane header responsive sizing

**Must measure each header's own border-box width, never the viewport, retaining its tier at zero width** (rationale).

**Must yield the pane-action group last, and zoom last within it** (to the popover where there is one), since zooming restores everything the header dropped. Narrowing, each header drops:

| Header | In order |
|---|---|
| Terminal | split; then the TODO pill and mouse-override icon (the label truncates); then minimize and kill |
| Browser | split; then navigation; then the chrome, into a viewport-clamped popover behind one trigger; then minimize and kill, into the popover |
| Serving Tool (no popover) | split; then Display; then minimize and kill — each boundary reserving the widest Display glyph (rationale) |

A port conflict's terminal header adds its Terminal Context button to each terminal boundary.

**Must keep the popover keyboard reachable** (focus enters on open, Tab stays inside, Escape returns it to the trigger) **and dismiss it on resize** — returning focus to the trigger when a focused minimize or kill moves into it — and, without restoring focus, when its Surface is hidden; it reclamps on content resize, and controls dismiss only after acting. Keys and connection labels truncate before controls.

Source of truth: `useHeaderTier` in `lib/src/components/wall/use-header-tier.ts`; `terminalHeaderTier` in `lib/src/components/wall/TerminalPaneHeader.tsx`.

## Baseboard

**Must group the right-hand controls**, in order: the `N more →` overflow arrow, the live-minimized-pages count (`docs/specs/dor-browser.md` → "Resource Policy"), the host-supplied `notice` slot, the one-time connection indicator (`docs/specs/one-time.md` -> "Laptop UI"), the Improve Dormouse wrench on a host that sets `reapsTools`, then the always-present spoken-alarm, push, and Settings buttons.

A minimized session becomes a door, showing its label plus the alert badge cluster (`docs/specs/alert.md` → Door); both speech states also name themselves in the Door's `title` and accessible name. **A Door's label is header-derived only for a terminal-backed Surface** (`hasTerminal`); any other keeps its stored title.

### Door interaction

- Click (any mode) or `Enter` (command mode): restore the session as a pane and enter passthrough.
- `m` / `d` (command mode): restore into a pane but stay in command mode — the inverse of `m`/`d` on a pane, making them toggles.
- `x` / `k` (command mode): restore into a pane, then show the kill confirmation; a close that asks nothing closes the Door as it is, so Reopen returns it to the Baseboard ([Kill confirmation](#kill-confirmation)).

### Baseboard responsive sizing

- **Never give Doors the width of the right cluster's fixed controls** (page count, notice, one-time indicator, the three buttons).
- **Must always show at least one Door**, even if it overflows; past that, Doors fit while room remains for an overflow arrow. A scrolled baseboard shows `← N more` and/or `N more →`; clicking one reveals one Door in that direction. One Door too long to fit between both arrows keeps both.
- **An arrow hiding a ringing or TODO Door must say so**, visibly and in its accessible name.
- **Must reveal the selected Door when selection or membership changes**, without overriding manual overflow scrolling.

Source of truth: `lib/src/components/Baseboard.tsx`.

## Workspaces

### Workspace tabs

- Middle-click may close an inactive tab.
- **Must give a tab's Workspace the keyboard in command mode on click; clicking the tab holding it renames without changing mode.** A tab's selected look and `×` follow whether its Workspace is shown ([Sidebar](#sidebar)).
- **Must make a tab's TODO pill and blocked mark (`docs/specs/alert.md` → Workspace union) each its own button, beside the tab's and never inside it.** Its click activates the Workspace and enters the next member with a TODO after the current selection — panes in tree pre-order, then Doors in baseboard order — wrapping. It enters that member as a click on it would, unlike the tab's click: passthrough, reattaching a Door (rationale). With none left it only activates in command mode, never renaming. The Surface entered plays the landing spotlight (`spotlightTodo` in `lib/src/lib/todo-spotlight.ts`). The blocked mark does the same for blocked members alone, without the spotlight.
- **Must enter the Workspace `+` creates in passthrough, keyboard focus included, after mount, unless the user has switched away.** Deactivation restores a Wall's chrome selection to its last live pane. External removal of the highlighted Workspace selects a live pane.
- **Must route command-mode `x` / `k` on a highlighted Workspace tab through the tab's `×` close action**, including inactive tabs.
- **Must reveal a Workspace in command mode before a user close or its confirmation.** Successful user closure selects the next Workspace tab in command mode (previous at the end). Command closures stay focus-neutral.
- **Must order the strip: the tabs on screen in the store's list order, then "N more…" while any is hidden, then `+` (then any host control), then empty space**: a new Workspace goes last in the list.
- **Never shrink a tab: a main tab with no room at its natural width goes into the "N more…" dropdown.** **Must keep the shown main tab, and one renamed or dragged, on screen**, last before "N more…", the list order unchanged; the sidebar's tab never overflows. Each dropdown row ([Menus](#menus)) names what its Workspace owes and activates it as its tab's click would. A highlighted tab going into the dropdown hands the highlight to "N more…", and that to `+` once nothing is hidden. **While the sidebar is expanded, the main tabs must start over the main column's panes**, or just after a wider sidebar tab. **The empty space, the gap before them included, belongs to the host, never to the strip's drag or drop targets.**
- **Must open the tab menu on right-click, `Shift+F10` / `ContextMenu` on a focused tab, or command-mode `?` on a highlighted one** ([Menus](#menus)): Rename, Use automatic name, Pin as sidebar (Unpin sidebar on the sidebar), Copy id, Reorder to first (`←`) among the main tabs, Hide and move to last (`h`; on the shown tab it also shows the first main tab, leaving a keyboard in the sidebar there), Move to new window (hosts that tear out, with the tear-out's consents), Close (on the sidebar, its tab's toggle). **Never drop a row that does not apply** (an automatic name's Use automatic name, the sidebar's reorders, a sole Workspace's Move to new window): it stays disabled with its reason, so no number shifts. **It holds the chrome keyboard lease and never opens over a rename or pending confirmation, or for a closing or transferring Workspace; any of those starting dismisses it. A right press or Control-click must never start a reorder.**

Source of truth: `WorkspaceStrip` in `lib/src/components/WorkspaceStrip.tsx`; `nextTodoMember` in `lib/src/lib/workspace-union.ts`.

### Workspace names

A Workspace's name is auto, derived from its terminals, until a user renames it; an empty rename or `dor workspace rename --auto` hands it back.

- One vote per member terminal, Doored ones included, with `cwdAtStart` while a command runs, else `cwd`; browsers do not vote.
- Any vote inside a git repository wins: the name is the most common `<repo> @ <branch>`, and directories outside a repository are ignored. `<repo>` is origin's repository name, else the main checkout's folder, so every worktree shares it; a detached HEAD shows a short hash.
- Otherwise the most common directory, counted by `cwdIdentity` and shown by basename: `~` for local home, a remote one with its host.
- A tie keeps the current name when it is among the tied, else takes the earliest member's (Lath leaf order, then Doors).
- **Must hold the current name for a never-answered path through a bounded run of unanswered lookups** (rationale), then vote "no repository"; `Workspace N` until a terminal reports a directory.
- **Never ask git about a remote cwd.** **Must re-ask after a command finishes** (rationale). A host without `gitInfo` names by directory.
- **Never treat a path absent from a `gitInfo` answer, or any path of a rejected request, as "no repository"**: it is unanswered. **A host failure must reject**, never answer `{}`. An unanswered path keeps its last answer, else holds the name, and is re-asked later.
- **Never submit an untouched rename editor**: opening it must not pin an auto-name, even one that changed while it was open.
- **Must run only `config --get`, reading `HEAD` where `localGitRepository` finds it**, so `core.fsmonitor` never runs; a lookup past its deadline is left out of the answer.

Source of truth: `installWorkspaceAutoNaming` in `lib/src/lib/workspace-autoname-controller.ts`; `gitInfo` in `lib/src/host/git-info.ts`.

### Workspace motion

A Workspace but the sidebar expands from its tab on activation, creation, and arrival, its layout box full-size throughout ([Animations](#animations)).

- **Must keep the outgoing Workspace visible and inert beneath the incoming Workspace during a switch**, then hide it and detach its terminal elements when its fade finishes ([Workspace lifecycle](#workspace-lifecycle)).
- **Must collapse a closing Workspace before disposing its Surfaces or removing its tab**, then expand the successor; a refusal restores an active Workspace. Transfer sequencing: `docs/specs/standalone.md` → Transfer.

Source of truth: `createWorkspaceMotion` in `lib/src/components/workspace-motion.ts`.

### Moving Surfaces between Workspaces

- **Must move a Pane or Door on release over another Workspace tab**, inserting beside the destination's last selected live pane, **or over another shown Wall, where its preview showed**. **Never activate on hover.** A header or Door press owns a pane drag; a tab press owns reorder and cross-Window tear-out. A drop on a strip gap, the source tab, or a disabled target, Escape, and pointer cancellation move nothing.
- **Must offer `+` and New workspace only when the source has more than one Surface**, counting Panes and Doors; create a receiving Wall with only the moved Surface. Otherwise disable both, and refuse CLI `--new-workspace`.
- **Must offer Move to workspace in terminal and Tool context.** **Never add a browser context menu. Never add a command-mode move binding.** Browser Surfaces move by dragging or CLI.
- **Must list every other Window's Workspaces in Move to workspace, under a header per Window**, from the host's registry (`docs/specs/standalone.md` → Workspace registry). Such a move takes the Surface, even a sole one, into a new background Workspace that transfers to that Window (`docs/specs/standalone.md` → Transfer), where the Surface moves on and is followed; consent and refusals are the source's. **A handed-back transfer must return the Surface to its source when that remains**; a refused onward move leaves it in its carrier, activated, with the reason.
- **Must retain stable Surface identity and Session state while remounting in the destination Wall**: terminals keep their registry instance, browser automation reconnects, and a retained aux terminal follows its source. **Never close a departing Session.** A moved preview slot is pinned, and a moved browser drops its `--key`, reachable by id.
- **Must confirm plain iframe and serving iframe Tool moves before creating a destination or changing membership**, with the typed-letter Workspace confirmation ([Workspace lifecycle](#workspace-lifecycle)): the Surface reopens at its last-known saved URL, possibly losing page state. Doors remain minimized while waiting. CLI consent: `docs/specs/dor-cli.md` → dor move.
- **Must refuse dirty Tools, pending Tool approval, a Tool whose command is not yet written, browser startup, closing Surfaces/Workspaces and aux terminal promotion**, rechecking after consent and asynchronous preparation. Iframe consent never bypasses a dirty or pending refusal.
- **Must follow a GUI move into destination passthrough** (acknowledgement: `docs/specs/alert.md` → Workspace union); CLI focus: `docs/specs/dor-cli.md` → dor move. Remove a source with no Panes or Doors; if Doors remain but no pane does, refill normally.
- **Must prepare before departure and roll back failed adoption**, restoring layout, Doors, parked state, selection, zoom and metadata. Refs: `docs/specs/dor-cli.md` → Handle Model; durable publication: `docs/specs/transport.md` → Persisted session types.

Source of truth: `moveSurface` and `requestSurfaceMoveToWindow` in `lib/src/components/wall/surface-move.ts`.

### Workspace lifecycle

VS Code mounts a bare Wall with no Workspace id, which behaves exactly as a single-Workspace Window.

- **Must mount every Workspace's Wall in one grid cell**, the sidebar's aside ([Sidebar](#sidebar)), hidden Walls `inert`, then `visibility:hidden` after their fade and never `display:none` (rationale).
- **Must preserve mounted leaves across switches**: no re-seed, no re-parent, no leaf unmount, and no `resumeTerminal` / `restoreTerminal`; the only mount work is the terminal reattach below, which replays nothing, so I8 holds by construction.
- **A hidden Wall's terminals must hold no element and no GL context**: the outgoing fade's completion unmounts every terminal element, as minimize does ([Renderer](#renderer)); activation mounts and fits through the [Animations](#animations) gate, so an unchanged grid sends no PTY resize. Browser Surfaces keep their live documents (rationale).
- **An inactive Wall must consume no window input**: every listener that dispatches, forwards, or `preventDefault`s window input is gated on `active`. **Never let a page the user cannot see take the keyboard** — in a hidden Workspace, an inert subtree, or a parked leaf of any Wall, the shown one without the keyboard included: focus landing there returns to the active Wall (`docs/specs/tiling-engine.md` → Parked leaves). **Only the active Wall may render the modal hosts and the overlays that trap keys** — the kill confirmation and a terminal's copy editor; a staged prompt survives the switch and is answered only where the user can see it. A picture of the app (`ModalContainerContext`, as the homepage's demos) shows its inactive Wall's copy editor in its own box and scale, routing it no keys.
- Exactly one Wall answers a `dor` request (`docs/specs/dor-cli.md` → "Handle Model").
- **Never unmount a Wall before its Surfaces are disposed**, a Surface born during the close included (`docs/specs/glossary.md` → "Invariants" I4). **Must refuse when a kill fade outlasts the engine's exit duration rather than report clean.**
- **A closing Workspace must take no new Surfaces**: while `closeAll` walks, this Wall answers every Surface-creating `dor` verb with an error, rechecked after any host round trip the verb makes before creating (`CREATING_CONTROL_METHODS` in `lib/src/components/wall/use-dor-control.ts`).
- **Must reject duplicate Workspace IDs before mutating the model.**
- **Must retain mode and selection across switches unless the [activation gesture](#workspace-tabs) changes them.**
- Close confirms first when any member's own close would (`docs/specs/reopen.md` → "Workspaces and windows"; under Labs a pending kill instead), then closes every member Surface. **Must select the fresh Workspace that replaces the last closed one. Must serialize closes across the Window.**
- **Must refuse a Workspace whose Wall has not registered** (`workspace '<id>' is still mounting`, one wording for every caller), never close past it (I4). A gesture waits out the registration gap first, as `dor workspace close` does, and is dropped unannounced on its timeout, a pending transfer, or a close in flight.
- Rename edits the Workspace `name` only, never a Surface title or the per-pane inline rename, and keeps it ([Workspace names](#workspace-names)). **A press inside the open rename editor must never start a reorder.**
- **Must drop the closing Workspace's rename editor and pending confirmation, and no other's.**
- **Must run every Workspace verb outside the strip**, which renders the rename editor and confirmation from a store, so tab gestures and `dor` commands take one path. Every Workspace verb but pinning has a `dor` counterpart (`docs/specs/dor-cli.md` → "dor workspace"): a command close raises no confirmation, refusing instead, and closes its member Surfaces silently.

A Workspace may leave the Window for another: `docs/specs/standalone.md` -> "Transfer". **Must confirm before a move that would destroy an iframe's page state**: a Workspace holding a plain iframe or serving iframe Tool, Doored ones included, asks with the Close's typed confirmation before it leaves, since that document reopens at its saved URL; agent-browser Surfaces reconnect and ask nothing (`iframeSurfaceIds` on the Wall handle). **Must show drag refusals over Window content in a dialog** until dismissal, retry, or Workspace departure; it waits behind a pending confirmation and an open rename.

**Must use `WorkspaceKillConfirm` for Workspace close, the iframe move gates, and host termination confirmations**: a bare matching letter or a click on it confirms, another bare key cancels, and a modifier or chord never answers, so `Cmd+Q` still quits. **Must ignore the close confirmation's answer while that Workspace transfers, and refuse renaming it.** **Must hold at most one pending Workspace confirmation** (close, cross-Window move gate, Surface move iframe consent), answered no when a newer one is raised or any close, cross-Window move, or Surface move starts, by gesture or `dor`, even one that refuses. **Must abandon superseded preparation while awaiting a Wall, window probe, persistence flush or editor decision**, so an older verb cannot later act or replace the newer question. A successful transfer dismisses only the departing Workspace's pending confirmation and rename UI; a failed transfer retains them. No pending kill follows a Workspace to its destination.

Source of truth: `WorkspaceWindow` in `lib/src/components/WorkspaceWindow.tsx`; the hidden-Wall mount gate in `lib/src/components/TerminalPane.tsx`; `requestWorkspaceClose` in `lib/src/components/wall/workspace-lifecycle.ts`; `requestConfirmation` in `lib/src/lib/workspace-ui-store.ts`; `prepareWorkspaceTransfer` in `lib/src/components/wall/workspace-transfer.ts`; `onDropOnOtherWindow` in `standalone/src/workspace-drag.ts`.

### Sidebar

A Window may pin one Workspace as its **sidebar**, in a left column beside its **main** Workspace. The sidebar is never the main Workspace. A Workspace is **shown** while it is main or the expanded sidebar, else hidden; the active Workspace, holding the keyboard, is one of those shown.

- **Must pin and unpin only from the tab menu**. Pin stays disabled while another Workspace is the sidebar or for a sole Workspace; both refuse while that Workspace transfers or any close is in flight, and starting either answers a pending confirmation no.
- **Pinning the main Workspace must show its next neighbor (previous at the end) as main, leaving the keyboard in the sidebar.** Unpinning a sidebar holding the keyboard makes it main.
- **The sidebar must lead the list and never move**: reorders and arrivals from another Window land behind it, and its tab never overflows, drags, or tears out.
- **Never close or move the sidebar until unpinned**: middle-click and `x` / `k` do nothing, Move to new window stays disabled, and the close verb, `dor workspace close`, and `dor workspace move` refuse. A Surface move that empties it refills it. Closing or transferring the last other Workspace replaces it with a fresh main Workspace.
- **Activating the sidebar must expand it and give it the keyboard; activating any other Workspace makes it main.** Its tab's toggle, in the `×` slot, and `⌘B` / `Ctrl+B` in either mode, from a focused proxied page too (`docs/specs/dor-browser.md` -> "Iframe Shim"), collapse it, handing main the keyboard, and expand it, taking it. **Must bind `⌘B` as a macOS menu item.** **Never claim the chord with none pinned, or `⌘B` without that item.**
- **Must place the sidebar and main Walls as two columns of one grid by CSS alone, never moving or remounting a Wall**. A collapsed sidebar is hidden and takes no width, but keeps its expanded box, so expanding sends no PTY resize.
- **The sidebar must show its stored width, at least 200px and at most half the content area, which wins; a narrower window never changes the stored width.** Its divider drags as a sash does (`docs/specs/tiling-engine.md` → "The HTML adapter (LathHost)"), storing the width shown at release with the Window (`docs/specs/transport.md` → "Persisted session types").
- **A pointer press, or focus the user can see, in the shown Wall not holding the keyboard must give it the keyboard** ([Workspace lifecycle](#workspace-lifecycle) for focus they cannot see). Until then it presents as in an unfocused window.
- **Its Baseboard must show Doors only**, the controls and notice staying on main's ([Baseboard](#baseboard)). **Only the leftmost shown Baseboard may show the command-mode hint.**

Source of truth: `pinSidebar` in `lib/src/lib/workspace-store.ts`; `WorkspaceWindow` in `lib/src/components/WorkspaceWindow.tsx`; `SidebarDivider` in `lib/src/components/SidebarDivider.tsx`; `toggleSidebarPin` in `lib/src/components/wall/workspace-lifecycle.ts`.

## Modes

Wall starts in `command` mode. Embedders may pass `initialMode="passthrough"` when the first pane is an already-running interactive surface that should receive keyboard input immediately.

### Passthrough mode
- Keyboard input routes to the active session's xterm.js instance, which holds DOM focus.
- Three interceptions only: the mode-exit gesture (below), the terminal selection/copy/paste chords (`docs/specs/mouse-and-clipboard.md`), and clipboard chords inside one of Dormouse's own text fields.
- In VS Code, selected workbench chords are mirrored: xterm still processes the key and the extension host runs the matching VS Code command (`docs/specs/vscode.md`).

### Mode switching

Enter passthrough mode: clicking any pane body or header; `Enter` or `z` on a selected pane; creating a terminal through a manual split (`|` / `%` / `-` / `"`, a header split button) or a host New Terminal action; clicking or pressing `Enter` on a door (restoring the session first); clicking a Workspace tab's TODO pill or blocked mark ([Workspace tabs](#workspace-tabs)); a context terminal taking focus, by any route, leaving the source unfocused.

Enter command mode: the gesture's first key, then its second, under 500 ms apart, even while xterm or a pane webview holds focus. From a context terminal it moves focus to the context's controls.

- The gesture is two different modifier keys, matched by `KeyboardEvent.code`, so AltGr is Right Alt. Settings → General sets it; the default is Left Cmd → Right Cmd on macOS and Left Alt → Right Alt elsewhere (rationale).
- **Must hand every detector — the Wall, the iframe shim, the Standalone host — the whole `LeaderGesture`**, never its keys apart.
- **Must consume every bare press of a gesture key outside the terminal context in this detector**, so no later handler mistakes it for a command key.
- **Must cancel a pending gesture when any other key intervenes**, except one Left Control when the second key is Right Alt and the first is not that Control (rationale).
- **Must keep every key but Escape from every Wall while Settings' gesture test is open**: its window listener, added as its module loads, runs first.

Source of truth: `useWallKeyboard` in `lib/src/components/wall/use-wall-keyboard.ts`, `dualTap` in `lib/src/lib/dual-tap.ts`, `CommandModeGestureSettings` in `lib/src/components/CommandModeGestureSettings.tsx`, `setCommandModeGestureSetting` in `lib/src/lib/command-mode-gesture.ts`.

## Keyboard shortcuts (command mode)

**Must leave Cmd/Ctrl/Alt chords unhandled except swaps, printed symbols, and the [Interrupt gesture](#interrupt-gesture)** ([Spatial navigation](#spatial-navigation)): Shift permits the symbol bindings; a letter verb matches its capital only under Caps Lock without Shift; Option/AltGr permits `|`, `%`, `"`, `?`, `!`, `[`, `]`.

**Must use `,` to rename the selected terminal pane or Workspace tab in command mode**, without activating an inactive Workspace.

**Must support Workspace navigation in command mode through bare `1`–`9`, arrows, and `Enter`.** A digit activates the Workspace at that position among the tabs on screen (none behind "N more…") with its tab selected; out-of-range positions are consumed without switching. **Never bind `c`, `n`/`p`, `$`, or `&`.** Rename inputs and confirmation dialogs retain their own controls.

One capture-phase `keydown` listener on `window` delegates in a fixed order; a handler that handles the key, or a gate that holds, ends the chain:

```mermaid
flowchart TD
  K["window keydown, capture phase"] --> A{"Wall active, key unanswered?"}
  A -- yes --> X{"target inside data-terminal-context?"}
  X -- yes --> X1["diagnostic copy → field clipboard → selection keys (context terminal)"]
  X -- no --> D["dual-tap → editable-field clipboard → mouse-selection keys"]
  D --> P{"passthrough?"}
  P -- no --> R{"pane rename or chrome lease?"}
  R -- no --> KC["kill confirmation → stray-key prompt"]
  KC --> DL{"dialog lease held?"}
  DL -- no --> W["interrupt gesture → Workspace shortcuts → pane shortcuts → pane navigation → stray key"]
  M["iframe shim or pane webview leader, accepted by its panel"] --> MA{"passthrough?"}
  MA -- yes --> CM["command mode"]
```

**Must let one Wall answer each key**, even a key that activates another Workspace. **Must prevent default and stop propagation for a handled key, and stop propagation of its `keyup`**, which win32-input-mode or kitty would report to the program. **Must swallow a handled key's held repeats, arrows excepted**, or a key that moved focus to the terminal types its repeats there. A bare press of a gesture key stops only internal dispatch: the detector leaves its `keydown` untouched and cancels only its `keyup`.

Every open dialog holds its own reference-counted lease on the dialog gate; command-mode dispatch resumes only once the last lease is released.

**Must let only the topmost modal (highest layer, then latest) take keys and focus.** A key-marked choice answers its key outside text fields, numbered by position from `1`, disabled included, default first. **Must press every keyed choice (a dialog's, a menu row, a context's control or list row) on its key's release, holding it down until then**, as a pointer press does: another key pressed first presses it at once, `Esc` or the window losing focus drops it, and a key with no code presses at once. **Never number a dialog a program can raise, or one raised after the gesture**, but a link's (`docs/specs/mouse-and-clipboard.md` -> "OSC 8 hyperlinks"). **Never let Enter change meaning, or an auto-repeat press anything, in a dialog.** **Must swallow repeats and `keyup` of keys held past a dialog, frames and webviews excepted.** **Must draw a pane's dialog inside it**, answering only its own keys, leasing only while focused. **A trust prompt a program can raise in a pane must focus itself, never a choice, only while its pane holds the keyboard, not a dialog or context, answering `Esc` alone, declining** (rationale).

**Must raise the stray-key prompt on a key no command-mode binding claims**: a printed character (Space included) or Backspace, with no modifier but Shift. A bound key inert on the selection (`t` on a Door) is not one, nor is a key the focused control uses (Space on a button, any key in a text field); a bare Wall's digit is. The prompt answers every key ahead of the dialog gate, so the rest of a word typed in the wrong mode reaches neither a verb nor the Session:

- `Escape` dismisses it.
- `Enter` dismisses it, then acts as usual.
- Modifiers and host chords pass, as for the kill confirmation.
- Any other key is swallowed.

A mode or selection change, or a kill confirmation, takes it down.

**Must defer the pending Workspace confirmation while an inline Workspace rename editor is open**, leaving its keys to the input; it appears after rename ends.

Chrome outside every Wall takes the chrome keyboard lease instead: the Workspace strip's rename editor, close confirmation, and tab menu live in the app bar (rationale). The Workspace branch is inert on a Wall with no Workspace id.

**Must leave Escape, Tab, and choice keys to IME composition in modal/popover focus traps, and Enter/Escape in shared inline editors** (`isComposingKey` in `lib/src/lib/dom.ts`).

Source of truth: `useWallKeyboard` in `lib/src/components/wall/use-wall-keyboard.ts`; `acquireChromeKeyboardLease` in `lib/src/components/wall/chrome-keyboard-lease.ts`; `handleStrayKey` in `lib/src/components/wall/keyboard/handle-stray-key.ts`; `useModalFocusTrap` in `lib/src/components/design.tsx`.

### Split cwd inheritance

A split from an existing pane (`|`/`%`/`-`/`"` or the header split buttons) spawns the new pane with its source pane's last-known cwd, then selects it and enters passthrough; host New Terminal actions share that focus tail (rationale). Focus-neutral control-plane creation keeps its background behavior ([Corner cases](#corner-cases) #6).

**Never inherit a remote cwd** (`isRemote === true`, e.g. an OSC 7 path reported over ssh). The host default applies when the source cwd is unknown, remote, or absent. Source of truth: `getInheritableCwd` in `lib/src/lib/terminal-state-store.ts`.

### Kill confirmation

Dirty Tool close consent: `docs/specs/dor-tool.md` → Closing unsaved Tools.

`x`/`k` (or the kill button, which first leaves passthrough) shows a confirmation with a random lowercase letter; typing or clicking it confirms the kill. **Never draw `x`, `k`, or Reopen's `u` as that letter**, so neither a double-tap nor a reopen accepts it. Which closes skip it: `docs/specs/reopen.md` → "The rule"; under Labs one that would show it becomes a pending kill instead (`docs/specs/reopen.md` → "Labs: No-confirm delayed kill"). `Escape`, the cancel button, and any entry into passthrough (a click on another panel or Door included) cancel, as does its Surface closing another way (`dor kill`, a Client); any other answer key dismisses it. **Never answer a kill prompt with a bare modifier or a Cmd/Ctrl/Alt chord.**

**Must return keyboard selection to the next surviving Door after killing a revealed Door**, falling back to previous Doors, then a pane only if no Doors remain. Apply this to confirmed and unasked kills only while the revealed pane, or the Door, is still selected in command mode; cancellation, refusal, or navigating away discards the return target.

A newly spawned shell starts `untouched: true`; the first user-originated PTY input flips it to false, resume and restore seed the persisted value, and **missing snapshot data must default to touched**, keeping close confirmation conservative. Counted: printable keys, Enter, control keys, keyboard CSI such as arrows/history, paste, forwarded mouse reports, `dor send` input, and a Client's input, which the host owning the PTY reports to the webview as `terminal:clientInput`. Not counted: replay-shaped terminal reports and mouse reports removed by an override.

Source of truth: `requestKill` in `lib/src/components/Wall.tsx`; `wireXtermHandlers` in `lib/src/lib/terminal-lifecycle.ts` (untouched input gate).

### Interrupt gesture

Command-mode `Ctrl+C`, without Shift, Meta, or Alt and on every platform, charges an interrupt on the selected pane; on a Door or Workspace chrome it is consumed and does nothing.

- **Must fire on the second press on one pane within a second of the first.** Held repeats never count ([Keyboard shortcuts (command mode)](#keyboard-shortcuts-command-mode)). Any other key but a bare modifier, a mode or selection change, a kill confirmation, or the lapse drops the charge.
- **Must act by the Surface's kind when it fires, then enter passthrough on the terminal it leaves:**

| Kind | Effect |
|---|---|
| Terminal | Writes `^C` as user input. |
| Tool | Ends the designation at once, after its unsaved-changes consent (`docs/specs/dor-tool.md` → Run end), then writes `^C` as user input with no host hold. |
| Browser | Replaced in place by a new terminal Surface (I10), in the browser's cwd when it carries one; Reopen gets the record its close would leave (`docs/specs/reopen.md` → Reopenable kinds). |

- **Never route it through the kill confirmation or a Labs pending kill**: the charge is its confirmation.

Source of truth: `handleInterrupt` in `lib/src/components/wall/keyboard/handle-interrupt.ts`; `interruptSurface` in `lib/src/components/Wall.tsx`.

## Selection overlay

One ring marks the one active pane or Door: a solid stroke in passthrough, marching ants in command mode.

- **Must march for as long as command mode lasts in a focused window** (rationale), pausing only during Workspace title editing, under reduced motion, or under `cfg.marchingAnts.paused`; an unfocused window pauses it. **Never restart or retime the march for travel.**
- Under `WorkspaceWindow` the ring renders into `document.body`, outside the Workspace's transform and stacking context. **Every modal must render into `document.body` too, at a `MODAL_LAYERS` value above the ring's**, or the ring crosses it — by value, never insertion order.

Source of truth: `WorkspaceSelectionOverlay` in `lib/src/components/wall/WorkspaceSelectionOverlay.tsx`.

### Ring travel

**Must drive the ring's travel by a per-frame JS tween, never a CSS transition, and never through per-frame React state** (rationale). A selection change glides from the ring's current position; a same-selection re-measure snaps, or retargets a tween in flight without resetting its clock. `motionIsInstant()` settles it instantly — the predicate the Lath animator uses, so ring and leaves agree.

- **Must continue from the last painted frame across Workspace activation**, not the incoming Wall's stale frame. Hidden Walls neither animate nor publish ring geometry.

Source of truth: `lib/src/lib/rect-tween.ts`; `lib/src/lib/ring-geometry.ts`.

#### Directional motion smear

**Must smear each travelling edge by its own perpendicular analytic velocity**, with no smear when settled, under reduced motion, or around a source/context panel union, **separate from the crisp, unbroken outline**. **Never use an SVG `feGaussianBlur` here** (rationale).

Source of truth: `writeSmear` in `lib/src/components/wall/WorkspaceSelectionOverlay.tsx`.

### Position tracking

The ring measures a pane's enclosing Lath leaf (header + body) through `resolvePaneElement`, and only visible Doors — an overflowed door has no element to measure. It re-measures on every Lath store commit and animation frame as well as on selection, size, scroll, and Workspace changes. **Must hold the last painted frame when the target is missing, detached, or zero-sized.**

Source of truth: `resolvePaneElement` in `lib/src/components/wall/resolve-pane-element.ts`.

## Spatial navigation

**Must resolve arrow navigation through the engine-neutral `WallNav` seam to Lath's `neighborOf`, never a DOM rect scan.** Neighbor eligibility: `docs/specs/tiling-engine.md` → "Layout".

**Must return to the previous pane on the opposite arrow** (its breadcrumb). Any other selection change clears it, including selecting the same Surface as a Door.

Pane↔door: Down from a pane with no pane below it selects the first door; Up from a door selects the last pane; Left/Right moves along the ordered Doors, with no spatial query.

**Must carry `←` / `→` past the facing edges of main and the expanded sidebar into the other, which takes the keyboard in command mode.** A pane lands by the neighbor rule over both Walls' panes in window coordinates, a zoomed pane filling its Wall; the breadcrumb spans the crossing. Main's first Door and the sidebar's last cross likewise, stopping where the other Baseboard has none. Swap chords never cross.

**Must let Up from a top-edge pane highlight the active Workspace tab when a strip is mounted.** Left/Right traverses tabs and `+` in strip order ([Workspace tabs](#workspace-tabs)), stopping at either end; Down returns to the originating live pane, else the first. Highlighting changes neither the active Workspace nor DOM focus.

**Must keep Workspace tabs and `+` command-mode-only selection targets.** `Enter` on an inactive tab activates it and retains tab selection in command mode; on the active tab it enters the last live pane in passthrough, falling back to the first. `Enter` on `+` creates a Workspace ([Workspace tabs](#workspace-tabs)). Other pane actions and terminal clipboard operations are inert there. Every passthrough entry selects a live pane.

`Cmd/Ctrl+Arrow` swaps Surface content with the neighbor, keeping the layout's shape (`docs/specs/glossary.md` → "User verbs"); selection stays on the moved Surface, its breadcrumb naming the partner, so the opposite chord swaps back and a plain opposite arrow selects the partner. **Must ignore swap chords while non-pane chrome is selected**, breadcrumb or not.

Source of truth: `WallNav` in `lib/src/components/wall/keyboard/types.ts`; `handlePaneNavigation` in `lib/src/components/wall/keyboard/handle-pane-navigation.ts`.

## Minimize and reattach

### Minimize (`m`/`d`, the header button, or a drag onto the baseboard)

Minimizing detaches the leaf into a Door with its restore token (`docs/specs/tiling-engine.md` → "Restore tokens") and moves selection to the new door in command mode. **Never dispose on minimize**: the Session stays in the registry. A Door carries no metadata copy, and a minimized browser or Tool Surface parks: `docs/specs/tiling-engine.md` → "Parked leaves".

### Reattach (click door, `Enter`/`m`/`d` on door, or drag out)

Reattach applies the token's restore policy (`docs/specs/tiling-engine.md` → "Restore tokens") with the selected pane if live, else the first pane, as its fallback reference; a tokenless or failed restore splits beside the last leaf (or roots an empty tree), so **a reattach must never be silently swallowed**. A Door dragged out: `docs/specs/tiling-engine.md` → "Hierarchical drag and drop".

### Splitting from a Door

**Must create the new terminal directly as a Door when `dor split` or `dor ensure` references a minimized Surface, unless it takes focus** (`docs/specs/dor-cli.md` → "Focus intent"). The Door is immediately to the reference Door's right and reports `minimized: true` even without `--minimize`. Its restore token's neighbor tier points at the reference Door, and `--auto` resolves to `right` — there is no visible pane geometry to inspect.

## Inline rename

**Must consume `,` without starting a rename on a Door or browser Surface.** Only a terminal or Tool pane, on every face, mounts the title editor.

The editor confirms on `Enter` or blur and cancels on `Escape`; whichever lands first settles the edit. **Never submit it untouched**: that would pin the derived label. **Must seed each rename from the current label and preserve the user's draft and selection across header re-renders**. Clipboard chords follow `docs/specs/mouse-and-clipboard.md` §8.9.

Submitted values are rejected when empty or when they fail the `setTerminalUserTitle` validation that also guards title seeding (`docs/specs/terminal-state.md` → Supported OSC Inputs); `<unnamed>` is allowed as a user pin. On rejection the input still closes and a transient warning names the offending value.

Source of truth: `usePaneRename` in `lib/src/components/wall/use-pane-rename.tsx`.

## Menus

**Must number anchored menu rows `1`–`9` by position, including disabled rows.** Later rows are unnumbered. A fixed key may override numbering (Other… on `0`); a row with a key of its own takes no number. However opened, a bare digit acts on release ([Keyboard](#keyboard-shortcuts-command-mode)). Focus starts on the chosen or first row. Arrows, `Home`, and `End` navigate, `Enter` selects, and `Escape` or `Tab` closes and refocuses the trigger.

**Must show each shell's full display name in the Settings menu.**

**Inside a dialog, `Escape` must close an open menu or inline confirm before the dialog.** An inline confirm focuses its safe choice; cancelling refocuses the button that asked.

Source of truth: `useAnchoredMenu` in `lib/src/components/use-anchored-menu.ts`; `useEscapeLayer` in `lib/src/components/escape-layers.ts`.

## Session lifecycle and terminal registry

**Must use one stable Session id for a terminal Surface, its registry key, and its platform PTY.** Layout moves and swaps change position only. A browser surface's pane ID is a Surface id with no registry entry or PTY; its DOM is rebuilt from persisted params, never from the registry.

| Op | Behavior |
|---|---|
| Create `getOrCreateTerminal` | Creates xterm.js and a PTY; reuses an existing entry. |
| Resume `resumeTerminal` | Creates the xterm entry and writes replay data, spawning no PTY. Webview recreated over retained Live or Exited PTYs (Link: Severed → Resuming → Live). |
| Restore `restoreTerminal` | Creates the xterm entry and spawns a new PTY with the saved cwd; replays no transcript (`docs/specs/transport.md` → "What is persisted"). Cold start (Link: Cold → Live). |
| mount / unmount | Reparents or removes the persistent DOM element. The Registry entry survives, and neither fits the terminal — the caller owns fitting ([Animations](#animations)). |
| Dispose `disposeSession` | Kills the PTY, disposes xterm, removes the registry entry on kill or Surface replacement; never on minimize. |

- Shell selection replacement: the standalone Settings dialog's Shell row and the VS Code shell picker send `dormouse:new-terminal` with `replaceUntouched` when the selected shell type changes. **Must identify a shell by executable path plus ordered arguments**, so WSL distributions and Windows Developer shells sharing an executable stay distinct. The replacement is a new Surface (`docs/specs/glossary.md` → "Invariants" I10). An untouched selected plain terminal pane or door is replaced in its leaf (an atomic identity swap), the old session disposed; a touched selection, or none, spawns a new pane beside it.
- **Replay-time terminal reports must be dropped; user input must not be** (`docs/specs/transport.md` → "Report filtering on the input side").

Source of truth: `lib/src/lib/terminal-registry.ts` (the facade over `lib/src/lib/terminal-store.ts` and `lib/src/lib/terminal-lifecycle.ts`).

### Agent resume on cold restore

On cold restore, a terminal pane with a host-captured recovery invocation runs it automatically (`docs/compatible-agents.md` → "Cold restore"). **Must write its one-line resume notice to xterm, never the PTY**: a passive mark of the discontinuity. Source of truth: `restoreTerminal` in `lib/src/lib/terminal-lifecycle.ts`.

### Renderer

**Must use `@xterm/addon-webgl` for mounted terminals when available**, falling back to xterm's DOM renderer on unsupported WebGL, activation failure, or context-budget eviction; `cfg.terminal.webglRenderer` disables it (rationale). **Must report the active renderer as `data-renderer="webgl"|"dom"`** on the persistent terminal host.

- **Must acquire GPU resources only once the mounted pane's geometry has settled and its first fit has run (a size-held pane acquires them without it; [Animations](#animations)), never at Session creation, and release them on unmount/minimize, Workspace deactivation, aux terminal parking, and Session disposal** (rationale), never letting a release failure abort teardown. The xterm, grid, buffers, PTY, and other addons survive the release; a reattach loads a fresh addon without resizing.
- **Must fit a mounted pane from its own task, never inside an animation-frame callback** (rationale).
- **Must first fit a mount that will attempt WebGL on the GPU's narrower cell, and refit if it falls back to DOM** (rationale).
- **Must attempt WebGL at most once per mount**: failure or context loss stays on DOM until remounted (re-arming: [Future](#re-arming-the-webgl-renderer-after-context-loss)).
- **Must preserve the addon's shared atlas cache** across compatible mounted terminals (rationale).
- **Must align the rendered grid with mouse selection** even under device-pixel-ratio emulation (rationale).
- **Every `@xterm/*` pin must be exact, every addon's core peer must equal `^<core pin>`, and each `standalone` pin must equal `lib`'s**: the packages share a repo but carry independent beta counters (rationale). `scripts/xterm-lint.mjs` owns the check list; `pnpm bump:xterm` writes the newest coherent set.

Source of truth: `TerminalPane` in `lib/src/components/TerminalPane.tsx`; `TerminalWebglRenderer` in `lib/src/lib/terminal-webgl.ts`; `scripts/xterm-lint.mjs`; `scripts/xterm-bump.mjs`.

### Inline graphics

**Must support SIXEL (`DCS ... q ... ST`), iTerm IIP (`OSC 1337 ; File=` and its multipart forms), and Kitty graphics (`APC G ... ST`) in every Session through stock `@xterm/addon-image`**, gated by `cfg.terminal.inlineImages`; Kitty support follows the addon's alpha-quality subset. **Must load the addon at Session creation, never on the first image**: it answers the DA1, XTSMGRAPHICS, and cell-size probes a program reads before sending one (rationale).

**Must bound each Session to 8,388,608 pixels per image, 33,554,432 bytes per SIXEL/IIP/Kitty sequence, and 34 MB of FIFO image storage** (rationale). **Must forward only the bytes carried in the sequence and resolve no filename**; ImageAddon discards a transfer without `inline=1`.

**Every host's CSP must grant `'wasm-unsafe-eval'`, never `'unsafe-eval'`** — the addon compiles its WebAssembly SIXEL decoder at Session creation (rationale).

Source of truth: `IMAGE_ADDON_OPTIONS` in `lib/src/lib/terminal-lifecycle.ts`; `OSC1337_FORWARDED` in `lib/src/lib/terminal-protocol.ts`; the host CSPs: `getWebviewHtml` in `vscode-ext/src/webview-html.ts`, `app.security.csp` in `standalone/src-tauri/tauri.conf.json`, `pocketContentSecurityPolicy` in `remote-lib-common/src/remote/relay-common.ts`.

### Session persistence

The snapshot stores its layout in the native Lath format (`docs/specs/tiling-engine.md` → "Persistence"); `docs/specs/transport.md` → "Persistence policy" lists what is persisted. **Derived command/app labels on minimized doors are display-only** — never persisted as user-pinned titles.

Three save triggers, in ascending urgency:

- Any Lath store commit, or a Session's first input, schedules the save.
- Content changes with no Lath commit only mark the session dirty; a heartbeat persists only when dirty, so an idle app stops writing.
- PTY exit, `onRequestSessionFlush`, `pagehide`, unmount, and extension shutdown requests flush immediately and unconditionally — the net for any dirty-trigger gap (a program calling `chdir()` emits no event, so its persisted CWD may go stale until the next output — accepted).

**Must keep dirty state independent of a save in flight**, applying this capture model; a fresh Wall starts dirty.

| Event | Dirty state | Save obligation |
|---|---|---|
| Owned content-change notification | Dirty | Preserve the change even while a capture is outstanding |
| Save begins | Unchanged | Capture the current dirty generation before serializing |
| Another flush arrives during capture | Unchanged | Coalesce a follow-up using the latest request's options |
| Capture fulfills | Clean only through its captured generation | A newer change remains dirty |
| Capture rejects | Unchanged | Retain dirty state; still run a queued follow-up |
| Flush resolves | Independent of dirty state | All queued captures have settled, not necessarily succeeded |

**Never publish a Workspace capture after its ownership revision changed or the Workspace closed.** Host disk acknowledgement is `docs/specs/standalone.md` → Persistence, beyond the Wall's capture pipeline.

Under a Workspace, a Wall publishes its record to the Window aggregator instead of the platform slot, comparing each save against its own Workspace's previous record (`docs/specs/transport.md` → "Persisted session types"). **A Wall must mark itself dirty only for Surfaces it owns.** VS Code persists one Workspace per webview.

Startup recovery plans each Workspace from its slice of one live-PTY list (`docs/specs/standalone.md` → Persistence); a single-Wall host plans through `resumeOrRestore`.

```mermaid
flowchart TD
  L{"live PTYs in this slice?"} -- yes --> R["resume: resumeTerminal each"]
  L -- no --> S{"saved panes?"}
  S -- no --> E["one new pane"]
  S -- yes --> C["restore: restoreTerminal per non-browser pane"]
  R --> RC{"saved session covers every live PTY?"}
  RC -- no --> RF["live PTYs as fresh splits, no Doors"]
  RC -- yes --> G{"Lath leaf set = visible panes?"}
  C --> G
  G -- yes --> OK["saved layout + saved Doors"]
  G -- no --> T{"cold, with a visible Tool?"}
  T -- yes --> SY["single-row layout + saved Doors"]
  T -- no --> F["fresh splits + saved Doors"]
```

- Resume (webview recreated, retained Live or Exited PTYs): saved pane and door titles are seeded back via `setTerminalUserTitle()`, so persisted placeholder labels never replay as user pins. **Never fall through to cold restore just because the visible `paneIds` list is empty** — a wall whose retained sessions are all minimized is still a resume.
- Restore (app restart, cold start): each pane respawns with saved cwd and title, plus the single-use agent resume invocation (`docs/compatible-agents.md` → "Cold restore") and the pane's persisted TODO, which rides the spawn (`docs/specs/alert.md` → Public State). Every PTY a restore or the one new pane spawns uses the current default shell selection.
- A visible browser Surface is rebuilt only from the saved layout, which alone carries its params; a browser Door returns with the saved Doors.

Source of truth: `lib/src/components/wall/use-session-persistence.ts` (capture and save triggers); `createSessionDirtyTracker` in `lib/src/lib/session-dirty.ts`; `collectLivePtys` / `resumeOrRestoreFrom` in `lib/src/lib/reconnect.ts` (recovery priority).

## Animations

All pane motion belongs to the Lath animator (`docs/specs/tiling-engine.md` → "Animation"). **Never resize terminals to intermediate animation or divider-drag dimensions.** Fit after the final geometry is painted, including a divider's release at its last preview size; canceled drags preserve the original grid, and same-size reattachment sends no PTY resize (rationale).

Source of truth: `TerminalResizeContext` in `lib/src/components/wall/wall-context.tsx`.

### Zoom (elevated expansion)

Zoom is presentation-only (`docs/specs/tiling-engine.md` → "Core model"). **Must couple zoom to the selected pane**: acquiring it enters passthrough and focuses that pane; command mode keeps it while its selection stays on that pane; selecting another pane, a Door, or a Workspace tab starts unzoom immediately.

Only the owner's header shows Unzoom, and only the owner's control toggles zoom off. Other headers stay reachable around the zoomed pane, so **their Zoom control must hand zoom over, focus included**, rather than merely unzooming the owner. Source of truth: `releaseZoomExcept` in `lib/src/components/Wall.tsx`.

### Kill (two-phase fade + tween reclaim)

**Must move selection at removal time only when the killed pane is still the selected pane** — to a survivor, or to `null` and then auto-spawn when the last pane goes. A background kill leaves selection untouched and a selection move during the fade is honored both ways (rationale).

A doored Surface has no visible pane to fade, so its kill disposes it at once. Source of truth: `killPaneImmediately` in `lib/src/components/Wall.tsx`.

### Auto-spawn refill

A store commit that empties the tree (last pane killed or minimized) spawns one leaf re-entrantly on the same commit chain, so the refill appears with no separate delay (rationale). Like a split, it takes the default shell selection and the departing pane's local cwd.

**The refill must adopt the replacement only when the current selection points at nothing real** — null or still naming the removed pane — leaving a valid selection alone: the just-created door on the minimize path, or a live pane after an unselected kill. Only an explicit user selection of a pane — a click, a drag, or an embed focusing itself — moves selection off that door afterwards.

## Corner cases

> Numbers are cited from other specs and code: never renumber; leave a retired one retired.

- #2 — A focused iframe surface, which blurs the window while `document.hasFocus()` stays true, or a focused pane webview is no window blur, so presence ends (`docs/specs/alert.md` → Engagement), and a pane or sash drag cancels, only on a real blur. Source of truth: `isRealBlur` in `lib/src/lib/window-focus.ts`.
- #6 — Focus-neutral surface creation (a CLI creation `docs/specs/dor-cli.md` → "Focus intent" leaves unfocused): the create never re-parents the caller's subtree, steals activation, or selects. The one exception: `dor iframe` / `dor agent-browser` replacing the pane the user is *currently selected on* moves selection to the replacement, else it would dangle on the removed leaf; any other pane, or a door selection, is left untouched. Any completed teardown preserves the caller's live selection.

## Future

**Scope: webgl-rearm** — [Re-arming the WebGL renderer after context loss](#re-arming-the-webgl-renderer-after-context-loss).

### Re-arming the WebGL renderer after context loss

A mounted pane that loses its WebGL context ([Renderer](#renderer)) stays on the DOM renderer until it is unmounted and mounted again, even once other panes close and free budget. The eviction order is also backwards for a tiling terminal: browsers evict *oldest-first*, but the pane that most deserves the GPU is the focused one.

The future policy permits another WebGL attempt when a DOM-fallback pane gains focus. Unbuilt because the naive version thrashes: past the context cap, focusing panes in turn would evict and rebuild glyph atlases on every focus change, plausibly worse than sitting still on the DOM renderer. Any implementation needs a re-arm budget (at most once per pane, or a cooldown) and a measurement showing focus-cycling does not regress.
