# Reopen — Rationale

> Informative companion to [reopen.md](reopen.md): the evidence and decisions behind its rules, keyed by that spec's headings (AGENTS.md → "What, not why"). Nothing here is normative.

## Reopenable kinds

`iframe` browsers are reopenable at their URL, reloaded: a closed browser tab is universally understood to lose its live page, so the table, not losslessness of page state, decides (design session, 2026-10-02). Before this, every browser close confirmed, since a browser has no `untouched` notion.

A touched idle shell is never reopenable, even at lower fidelity: replaying scrollback into a fresh shell looks like the old one while its exports, history, and jobs are gone.

A Tool closes without asking on the reaping contract, never on a clean report: a Tool that reports clean can still hold what no args restore, and only the Tool knows (`dor-tool.rationale.md` → Reaping, decided 2026-10-03). Keying the row on the contract rather than on built-in names (2026-11-30) lets a modified built-in run as a user Tool behave as the bundled one; `builtin:code`, which had confirmed only because the first table named `builtin:file` alone, follows the same rule. A Tool whose command has ended has left a shell the user may have typed into, which the record would not bring back.

A Tool that took over its caller's shell confirms for the reason Reaping excludes it: its PTY is the user's own shell, and closing it ends that shell's history, exports, and jobs, while Reopen starts a fresh one. Before 2026-11-30 a clean taken-over `builtin:file` closed without asking.

## Browser tabs

A `dor` close of a Surface records like a gesture, but a tab closed by `dor agent-browser tab close` does not: the provider's CLI drives the browser directly, and Dormouse sees only the stream's tab list shrink, as it does when a page closes itself. Recording either would mean guessing from that diff, which cannot tell an agent's deliberate close from a page's `window.close()`.

A tab record is dropped when Reopen reaches it rather than when its Surface goes: closes, moves between windows, and renderer swaps all end a Surface's tabs on different paths, and one check of the live Surface at reopen covers them all. A stale record still holds a slot of the cap until then (2026-12-05). Sweeping every stale record up front instead lost a tab whose browser was a pending kill newer than it: the browser, parked and so out of every Wall, made the record look stale, and the same Reopen then restored that browser, leaving the next `dor reopen` with nothing (reproduced 2026-12).

## Reopen verb

Reopen awaits the host's closed-window answer between choosing a candidate and taking it. Two overlapping calls (a repeated `u`, or `dor reopen` from two terminals) each compared the same snapshot and then popped from the live stack, so one could skip an older pending kill and answer `Nothing to reopen` while it was still pending, or two calls could reopen two tabs past a pending terminal between them: outcomes no serial order produces (reproduced with a held host answer, 2026-12). Queuing the calls costs a gesture at most one host round trip of delay.

## Workspaces and windows

The ids are remapped when a window reopens, not when it closes: reserving a whole window's ids at close put a host round trip and a flushed write in front of every close, and burned numbers for a Reopen that rarely comes. The fresh ids are saved at once because a reload that read the closed window's ids again would remap over the Sessions the first boot started.

## Labs: No-confirm delayed kill

A countdown removes its entry from the undo list before a Workspace's asynchronous close finishes. Treating that absence as completion let quit move on to recovery capture and persistence while the Workspace was still closing; an aux terminal's refusal could even restore it after teardown started. Finalization therefore remains tracked separately, and an overlapping teardown upgrades its context before awaiting it (regression reproduced with deferred close completion, 2026-11). A Workspace-scoped drain does not take responsibility for another Workspace's close.
