# Reopen and delayed kill

> - See `docs/specs/glossary.md` for Surface / Session / Pane / Door vocabulary.
> - This spec owns which user closes confirm, reopening closed Surfaces, browser tabs, Workspaces, and windows, and the Labs delayed-kill mode. `docs/specs/layout.md` → "Kill confirmation" owns the confirmation's interaction; `docs/specs/dor-tool.md` → "Unsaved changes" owns Tool dirty state.

## The rule

- **Must confirm a user close unless Reopen restores it losslessly.** Lossless is defined per kind by the [Reopenable kinds](#reopenable-kinds) table, nowhere else; a kind absent from the table confirms.
- **Must decide at the close, from state already in memory.** Pending or unknown state (a Tool's undeclared safety to stop, an aux terminal whose host inspection has not answered) confirms, so the user can always tell in advance whether a close will ask.
- **Never confirm on `dor` command closes**; they keep their explicit flags (`docs/specs/dor-cli.md`) and push a record exactly like a gesture close.
- **A trivial close leaves no trace.** It is closing an untouched shell (`docs/specs/layout.md` → "Kill confirmation") that is not running and owns no aux terminal with user input, or replacing one in place (`dor iframe`, the shell picker). **Never push a record for it**, so reopen reaches past it to the last close that mattered. Inside a Workspace or window record its Pane is kept as layout.

Source of truth: `closeKind` in `lib/src/components/wall/close-kind.ts`; `requestKill` and `closeSurface` in `lib/src/components/Wall.tsx`.

## Reopenable kinds

"Lost" names what Reopen cannot recover. (rationale)

| Surface at close | Reopen rebuilds | Lost | Confirms? |
|---|---|---|---|
| Trivial close ([The rule](#the-rule)) | Nothing: no record | Nothing | No |
| A Tool whose designated command runs or was reaped, declared safe to stop (`docs/specs/dor-tool.md` → "Reaping"), reporting no unsaved changes | Its command, run again from its args | What its page or process held | No |
| `iframe` or `webview` browser | Same URL, reloaded | Live page state | No |
| Browser tab ([Browser tabs](#browser-tabs)) | A new tab at its URL | Live page state | No |
| Touched or running shell, agent-browser / playwright, any other Tool | — | — | Yes |

**Never key a Tool's row on its name or scope**, so a built-in's copy run as a user Tool closes as the bundled one does. A Tool that took over its caller's shell (`docs/specs/dor-tool.md` → "Take-over") confirms (rationale).

## The reopen record

- **Must capture at the close**: `persistableLeafMeta`, the `PersistedPane` projection with the cwd the Session last reported (a Tool's launch directory), the Workspace id, and a Pane's restore token or a Door's index.
- **Must keep records in memory, per Window, newest first, capped.** **Never persist them**; `docs/specs/transport.md` → "What is persisted" stands, and cold restore already covers quit.
- **Must reopen through the cold-restore per-pane path**: a Pane from its token, with the selected pane as fallback; a Door at its index. A Surface whose Workspace has closed reopens in the active Workspace.
- **Must mint a new Surface id** (`docs/specs/dor-cli.md` → "Handle Model").

Source of truth: `lib/src/lib/reopen-stack.ts`; `reopenSurface` in `lib/src/components/Wall.tsx`; `reopenPane` in `lib/src/lib/session-restore.ts`.

## Reopen verb

**Reopen** takes the newest record across this Window's stack and the host's closed windows ([Workspaces and windows](#workspaces-and-windows)). A gesture brings what it reopened into view; an empty stack does nothing.

- **Must bind `⌘⇧T` as a native menu item on macOS**, so it fires in passthrough with no interception in the window keydown dispatcher; a pane holding the keyboard: `docs/specs/standalone.md` → "Application menu".
- **Must bind command-mode `u` on every platform**, whatever is selected. **Never bind `Ctrl+Shift+T` on Windows or Linux**: in legacy encoding it reaches programs as `Ctrl+T` (readline, fzf, emacs).
- **Must answer `dor reopen` (`window.reopen`) in the Window**, focus-neutral, refusing an empty stack (`docs/specs/dor-cli.md` → "dor reopen").

Every host takes `u` and `dor reopen`; window records and the menu item are Standalone's. Transfer refusals: `docs/specs/standalone.md` → Transfer.

Source of truth: `reopenClosed` in `lib/src/components/wall/reopen.ts`; the `.menu(...)` builder in `standalone/src-tauri/src/lib.rs`.

## Workspaces and windows

- **Workspace close records the Workspace whole, and its members push no records**; reopening it creates a new Workspace at its strip slot through cold restore, every Surface with a fresh id. **Reopenability is all-or-nothing**: one member whose own close would confirm makes the Workspace close confirm and leaves no record.
- **Must confirm closing one window of several and withhold its Reopen record if any Workspace would confirm, a Wall has yet to mount, or a pending kill holds running work.** Update prompt in `docs/specs/standalone.md` → "Per-window close".
- **Must hand the host a reopenable window's snapshot before removing it from disk**, under its own ids and marked `reopened`. The host keeps those snapshots in memory, newest first and capped.
- **Must ask the host first on Reopen.** If its newest window record is newer than the caller's, the host writes the snapshot under a fresh label and opens the window at its last geometry. **Must give every Workspace and Surface a fresh id before restoring a `reopened` snapshot** and save them at once (rationale).

Source of truth: `closeWorkspaceWithSurfaces` in `lib/src/components/wall/workspace-lifecycle.ts`; `lib/src/components/wall/window-reopen.ts`; `push_closed_window` / `reopen_closed_window` in `standalone/src-tauri/src/lib.rs`.

## Browser tabs

- **Must record a tab the user closes from its pane** (its strip or tab menu, a tab chord, or one its host reports) as its Surface and http(s) URL. A blank tab, a Tool page's tab, and one its provider's CLI or own page closes record nothing (rationale).
- **Must reopen it as a new active tab at the end of its Surface's strip**; a gesture brings the pane into view as a click does.
- **Must drop a tab record Reopen reaches once its Surface opens no tab in this Window** (closed, moved, swapped to `iframe`), going on to the next candidate; that Surface's own record holds its tabs.

Source of truth: `closeTab` in `lib/src/components/wall/browser-tabs.ts`; `reopenTab` in `lib/src/components/wall/reopen.ts`.

## Labs: No-confirm delayed kill

**Offer No-confirm delayed kill only in Standalone and the desktop playground**, under Settings → Labs. It defaults off and syncs across windows. A **pending kill** removes the Surface immediately and keeps its process alive until its own countdown ends. **Never apply an expired countdown to a later close of the same Surface.**

| Confirmation | With the toggle on |
|---|---|
| Pane or Door kill (letter prompt) | Pending kill |
| Unsaved Tool close (Save / Discard / Cancel) | Pending kill; the parked page keeps the edits until finalize, which discards them |
| Workspace close | Pending kill of the whole Workspace |
| Aux terminal Reset | Pending kill of the old aux terminal; the fresh one starts at once |
| Reopenable close | Unchanged: immediate, onto the reopen stack |
| Quit, window close | Unchanged: confirm; nothing can outlive them |
| iframe moves, render swap to fewer tabs | Unchanged: confirm; a reload has no delayed form |
| Links, Tool trust, remote control | Unchanged: outward, not local state |
| `dor` command closes | Unchanged: immediate |

- **Must detach a pending Surface the way minimize does** (keep the token, park its page, keep the PTY Live) without creating a Door. **A pending Workspace leaves the strip** — a successor activates, or a fresh replacement if it was the last — **while its Wall stays mounted and inactive**.
- **Restoring a pending kill reattaches the same Surface or Workspace**, id and process intact, at its slot. **Must reopen the newest restorable entry across pending kills, local records, and closed windows** ([Reopen verb](#reopen-verb)).
- **On restore, discard a replacement only if still auto-named, without alert overrides, and holding one trivial shell without an aux terminal.**
- **Must silence alerts from pending Sessions and omit them from `dor` listings and Clients**; a `dor` request naming one by id, made by one, or reaching a pending Workspace's Wall fails as a pending kill.
- **Must count pending running work at quit and drain pending kills during teardown** (rationale). Window close follows [Workspaces and windows](#workspaces-and-windows). Nothing pending is persisted, so none survives a restart.

**Must follow this complete pending-kill lifecycle**, independent of countdown pause state. Pending entries are undoable; finalizing entries have left the undo list but still belong to drains. Settled entries leave this lifecycle.

| State | Event / guard | Next state / effect |
|---|---|---|
| Pending | Hold or release countdown | Pending; preserve remaining time while held |
| Pending | Restore accepted | Settled; reattach |
| Pending | Restore refused | Pending; countdown unchanged |
| Pending | Countdown ends, early finalize, or owning drain | Finalizing; run the kill path once, closing every member for a Workspace |
| Finalizing | Matching drain | Finalizing; join the existing completion |
| Finalizing | Matching teardown drain | Finalizing; prohibit restoration, including after an outstanding close answers |
| Finalizing | Workspace close refuses outside teardown | Settled; restore the Workspace |
| Finalizing | Otherwise completes or fails | Settled; log a failure |
| Settled | Late countdown or repeated finalize | No action |

**Must scope a drain to its selected entries**, leaving unrelated finalizers' completion and teardown status alone. Source closure and transfer use scoped drains; quit and window close use all entries.

Source of truth: `lib/src/lib/pending-kills.ts`; `pendKillRef` in `lib/src/components/Wall.tsx`; `pendWorkspace` in `lib/src/components/wall/workspace-lifecycle.ts`; `resetAux` in `lib/src/lib/aux-terminal.ts`; `lib/src/components/PendingKillOverlay.tsx`; `lib/src/lib/labs-settings.ts`.
