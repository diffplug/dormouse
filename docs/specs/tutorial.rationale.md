# Playground Tutorial — Rationale

> Informative companion to [tutorial.md](tutorial.md): the evidence behind its rules, keyed by that spec's headings (AGENTS.md → "What, not why"). Nothing here is normative.

## Layout

**Why the page restores its own theme.** Theme selection moved out of `SiteHeader` into the Wall's Settings dialog, so nothing on the page guarantees a picker ever mounts. `useRestoredTheme(DOCS_THEME_ID)` makes the restore unconditional, and declares the host fallback the Settings picker later re-resolves through.

**Why the desktop layout is an explicit Lath seed.** The synchronous `initialPaneIds` path creates its leaves before the later ones have measured geometry, so it cannot reliably choose alternating split axes — the shape comes out however the measurements land. A valid Lath snapshot fixes the shape and every divider's axis.

**Why `tut-boxed` is the copy target.** Its wrapped detail lines exercise the copy editor's Auto format, and its TUI captures the mouse, the state `cp-override` exists to demonstrate. Pocket's `pocket-changelog` session is there for the same two reasons.

**Coverage audit, against `mouse-and-clipboard.md`'s section numbers as of 2026-09.** Exercisable: §§1–2 (mouse reporting + override), §§3.1–3.3 (drag, block shape, block hint), §§3.6–3.7 (drag keys + popup), §§4.1–4.3 (Raw / Rewrapped copy, shortcuts, dismissal; since replaced by the copy editor). Partial: §3.4 exposes change/resize cancellation but not pure scroll; §3.5 lacks enough scrollback; §8.2 writes paste chords to the fake PTY, whose shell ignores bracket markers. Missing: §§3.3 and 5 lack smart tokens and therefore `e` extension; §8.5 lacks a scenario that enables bracketed paste. Auto-scroll during a drag and right-click paste are deferred in the implementation ([§9. Future](mouse-and-clipboard.md#9-future)), not Playground gaps.

## Playground filesystem

**Why the registry prints the first prompt.** The desktop used to play `SCENARIO_SHELL_PROMPT` on every spawned terminal; it prints a prompt without `OSC 633 ; A/B`, so a split Tool, which waits for its launch prompt, never saw integration and closed after its wait. Adding the OSCs to the scenario does not help: `writePty` is dropped while a scenario's timers hold the id, and the integration poll can type the Tool's command into that window.

**Why `/bin/fake` is the default shell.** With no shell named, `shellCommandKind` reads a Windows platform string as `cmd`, which refuses every split Tool and quotes for `cmd` (measured 2026-10).

**Why the overlay lives in memory only.** Ned chose a writable playground (2026-10-03) so pasting a screenshot and saving work as on a real machine, and the `op-paste` step can show the image editor. Keeping writes out of storage means no second storage contract beside [Storage](tutorial.md#storage), no quota, and no reconciling a stale overlay with a newer snapshot after a release; a refresh is the reset.

**Why a service worker.** A built-in viewer is a server its page reaches by relative `fetch`; a browser page has no loopback listener, and a `srcdoc` or `blob:` frame breaks the pages' relative URLs and the Monaco worker, which would mean patching the editors. Scoping a worker to `/playground-fs/` serves the unchanged pages at real http(s) URLs. It keeps no token map because an idle worker is stopped and restarted at will; asking the windows costs one `MessageChannel` round trip per request.

## Fake shell behavior

**Why the Alerts section runs real commands.** It used to teach tutorial-only keys: `s`, `n`, and `x` reported fake commands onto the changelog and `ascii-splash` panes. A `Build finished` notification rang the changelog viewer, the `longtask` reported on `ascii-splash` could never go quiet because that pane animates forever, and one ring ticked unrelated items (2026-10-08). Running `agent` and `build` in a pane the user split teaches the real habit — start work, look elsewhere, get summoned — and each ring has the cause its item names.

**Why `agent` reports its status only behind a flag.** A blocked report never leaves a TODO, and while a program reports its `OSC 9` raises nothing, so the look, answer, and stay-in-the-pane steps need the agent that only notifies. Being `agent` (Cursor's CLI) it still gets the inferred spinner. `agent --status` then shows what a reporting agent adds: a blocked mark that stays until answered instead of turning into a TODO.

**Why shell integration is mandatory rather than nice-to-have.** A playground pane emitting no `OSC 633` would report "No command running" for every alert — including the pane hosting the tutorial itself, leaving the alert section with nothing to demonstrate. Reporting them also makes every playground pane OSC-driven, which is what keeps `docs/specs/terminal-state.md`'s keystroke fallback from engaging there.

## Lib hooks backing the tutorial

**Why `move` is emitted from two call sites.** The Cmd/Ctrl-Arrow swap and the center-drop swap are separate code paths producing the same user-visible result; emitting from only one would make an event consumer — the tutorial detector first among them — credit the item for a keyboard swap but not a drag.

**What `sendOutput` is for.** It is the playground shells' output path: bytes go through the real parser, so the alert programs' `OSC 633`, `OSC 9`, and `OSC 7501` reach the Activity layer as a real PTY's would.

**Why a theme change is a tutorial item.** Picking a theme needs no command-mode vocabulary; the picker remains operable through ordinary keyboard focus. The detector credits the store's own change notification, which `applyTheme` sends only when the applied theme id changes: the theme a page restores at boot is applied before the detector subscribes, so it grants nothing, while a pick counts even when saving it fails, as with full storage, and counts again after progress is reset.
