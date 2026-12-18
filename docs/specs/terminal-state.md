# Terminal CWD and Command State

> - See `docs/specs/glossary.md` for Session vocabulary.
> - Owns the per-Session terminal semantic state that layout and grouping consume, and the shell integration that reports it.
> - **Defers:** alert/TODO behavior and the notification and program-status OSCs (OSC 9 / 9;4 / 99 / 777 / 7501 / BEL) to `docs/specs/alert.md`; the escape-sequence registry and parsing-location rules to `docs/specs/terminal-escapes.md`.

**`cwd` means "the shell/session reported this directory"** — not the internal CWD of a foreground program. **A command snapshots `cwdAtStart` at start**; grouping and header disambiguation use that snapshot while it runs.

## Core Model

`TerminalPaneState`'s canonical types: `lib/src/lib/terminal-state.ts` (`CwdState`, `ShellActivity`, `CommandRun`, `TerminalTitle`).

- **Host identity is part of directory identity**: `file://localhost/Users/me/project` and `file://prod-box/home/me/project` are different locations even where their display labels compact alike.
- **`ShellActivity` is not `isRunning`** — the shell process keeps running; what matters is whether a foreground command is active.
- **Terminal title is a label override, never a command lifecycle signal.** `titleCandidates` keeps the latest value per channel with its own timestamp — the only store of it — so app, shell, and user sources stay independently inspectable; a later title never erases another source's candidate.

**Must transfer semantic state and OSC-driven status at the stream mark, before applying the destination's since-mark replay.** Screen serialization carries no command lifecycle; newer replay events still win, including command finish. Source of truth: `snapshotTerminalState` / `restoreTransferredTerminalState` in `lib/src/lib/terminal-state-store.ts`; tested in `standalone/src/workspace-move.test.ts`.

## Normalized Events

- **Feature code must consume `TerminalPaneState` or `TerminalSemanticEvent`, never raw OSC sequences** — all protocol parsing emits that canonical union (`lib/src/lib/terminal-state.ts`) first.
- **Must timestamp protocol-derived events in stream order before the reducer, across PTY chunks and clock adjustments**, including a stalled or backward clock (pinned by `lib/src/lib/terminal-protocol.test.ts`).
- `AlertManager` consumes command lifecycle events only from the protocol parser (`docs/specs/alert.md` -> "Command-exit Track").

## Supported OSC Inputs

CWD, sourced `osc7`, `osc9_9`, `osc633` (`P ; Cwd=`), `osc1337` (`CurrentDir=`):

- **OSC 7 is parsed as a `file:` URI, its host taken from the URL parser's normalized hostname, preserving raw case and the literal `localhost` spelling only.**
- **An OSC 7 host, or for `CurrentDir=` the last `OSC 1337 ; RemoteHost=` host, is local and dropped when it names this machine**, as `dor open` decides (`namesMachine`; rationale).
- **OSC 9;9 drops one surrounding pair of double quotes; its drive-letter and UNC paths are Windows paths, every other path `unknown`, never `posix`** (rationale).
- **A path opening with two separators in either spelling is remote**, OSC 7's `file:////host/share` included (`isUncOrDevicePath` in `dor-lib-common/src/browser-providers.ts`).
- **Must preserve native CWD text, including percent signs, semicolons and edge spaces; percent-decode only OSC 7 file URIs** (rationale).
- `process` — the adapter polled the PTY's process for its working directory.
- `manual` — a spawn or restore seed, or a cmd prompt ([Keystroke fallback](#keystroke-fallback)).

Command lifecycle, for both `OSC 133` and `OSC 633`, as `ShellActivity` (from `unknown`); any event applies in any state:

| Boundary | Event | `ShellActivity` |
| --- | --- | --- |
| `A` | `promptStart` | `prompt` |
| `B` | `promptEnd` | `editing` |
| `C` | `commandStart` | `running` |
| `D` | `commandFinish` | `finished`, with an optional exit code |

**An `A`, a `B`, or another `C` drops a run that saw no `D`**, recording no last command.

`C` and the command line, by emitter:

- `OSC 133 ; C` → `commandStart(source: "osc133_boundaries")`, preceded by `commandLine` when it carries one: fish ≥ 4's percent-encoded UTF-8 `cmdline_url`, else kitty's `printf %q` `cmdline`, which runs to the end of the sequence.
- `OSC 633 ; E ; <commandline> [; <nonce>]` → `commandLine` from the command field alone, decoding VS Code `\xAB` / `\\` escapes.
- `OSC 633 ; C` → `commandStart(source: "osc633_boundaries")`. **The stored run is re-labelled `osc633_E` when a command line is pending; the *event* source stays a boundary**, which is what promotes the pane to OSC-driven ([Keystroke fallback](#keystroke-fallback)).

Titles:

- `OSC 0` / `OSC 2` → `title` sourced `osc0` / `osc2`.
- **Only the OSC 9 *message* form feeds the title channel** (`osc9`, which may override the header); the *progress* form `OSC 9 ; 4` contributes no candidate.
- **`OSC 99` / `OSC 777 ; notify` candidates (`osc99`, `osc777`) are diagnostics only**, never a header override.
- `user` — pinned by `setTerminalUserTitle`. **Always wins** over every other candidate. **Titles starting with `<idle>` are rejected as reserved**.

**A programmatic interactive launch writing directly to the platform PTY must emit `commandLine` + `commandStart(source: "user_input")` synchronously before the write**, through `seedLaunchedCommand` — it bypasses xterm's keystroke fallback; an integrated shell's later boundaries stay authoritative.

**Every semantic value `TerminalProtocolParser` *retains* is bounded and stripped of control characters before storage**, whatever the emitter: `TITLE_LIMIT` / `BODY_LIMIT` for titles and notification bodies, whose whitespace controls collapse to spaces before the trim and whose direction controls (`\p{Bidi_Control}`) are removed; `COMMAND_LINE_LIMIT` for the command line (`OSC 633 ; E`, `OSC 133 ; C`), source bounded at 4× `COMMAND_LINE_LIMIT` code points for OSC 633 or shell-quoted input, or 12× for percent-encoded UTF-8, then decoded, sanitized, and capped at `COMMAND_LINE_LIMIT` code points (rationale), **line breaks kept as `\n`**; `MAX_CWD_LENGTH` for every CWD source, interior whitespace preserved. **Semantic value limits count code points**, so a cut never splits a surrogate pair. **A value that reduces to nothing is dropped, never stored empty.**

**Supported-but-malformed semantic OSCs are consumed without changing state.**

Source of truth: `TerminalProtocolParser` / `commandLineEvents` in `lib/src/lib/terminal-protocol.ts`; `fileUriHost` / `cwdFromManualPath` / `boundedCwdValue` in `lib/src/lib/terminal-state.ts`; `seedTerminalManualCwd` and `seedLaunchedCommand` in `lib/src/lib/terminal-state-store.ts`.

## Shell-integration injection

**Dormouse injects its own shell integration when it spawns a shell** (rationale); the scripts emit the `OSC 633` boundaries above (`A`, `B`, `C`, `D;<exit>`, `E`, `P;Cwd=`). **Injection is fail-safe**: missing scripts skip it and the shell spawns as before, on the [Keystroke fallback](#keystroke-fallback). An env channel fires as reliably as the `PATH` prepend; an args channel only for the launch shapes below (rationale).

| Shell | Channel | Injected when |
|---|---|---|
| zsh | env (`ZDOTDIR`) | Always. **Nothing may be written into that directory at runtime** — it ships inside the signed macOS bundle (`.zshrc` has the why). |
| bash | args (`--init-file`) | **The launch args are only `-i` / `-l` / `--login`** — Git Bash's `--login -i` included, a `-c <cmd>` not (rationale). |
| PowerShell (`pwsh`, `powershell.exe`) | args (`-Command` dot-sources the script's text, which **must load under any execution policy**, `Restricted` included) | **A bare launch or one carrying `-NoExit`, unless it uses `-File` / `-EncodedCommand`, ignoring a leading `-l`, which stays first** (a macOS or Linux login shell); appended after any startup command it carries (rationale). |
| WSL | args (a `sh -c` detector inside the distro, reaching the bash script by its `/mnt/...` path) | **Only the exact two-argument `-d <distro>` launch.** **bash is the only integrated WSL shell** (rationale). A Linux starting directory, which Windows cannot resolve, is a leading `--cd <dir>` added after injection, from the default Windows directory. |
| cmd.exe | — | Never: always the keystroke fallback, with no exit codes. |

**bash's `E` is the submitted line, read back from history only when the last entry provably is it, else its first simple command** (`$BASH_COMMAND`), a Tool launch line's key statement skipped (`docs/specs/dor-tool.md` → OSC 367) (rationale).

**Both distributions ship scripts**: standalone via sidecar resources (`docs/specs/standalone.md` -> "Build and development"), VS Code in `dist/shell-integration`, located through `DORMOUSE_SHELL_INTEGRATION_DIR`.

**Must ship bash/zsh scripts as LF, including Windows packages** (rationale).

**Emitted fields must be filtered before they are written — a security boundary.** An attacker-chosen directory name or command can carry an OSC terminator (BEL, `ESC \`, or the C1 ST `U+009C`) that ends the `633` sequence early, so the remainder arrives as a fresh, fully-trusted OSC. **The parser cannot defend against this** — it scans raw bytes (rationale). The field grammar the parser decodes:

- **`E` escapes** BEL, CAN, SUB, ESC and the C1 ST alongside `\`, `;`, LF and CR; the parser decodes `\xNN` back, so it still reports verbatim.
- **`Cwd=` is read verbatim**, no `\xNN` decoding, so a Windows path's backslashes arrive intact — its control characters are therefore *removed*, not escaped.

Source of truth: `applyShellIntegration` in `standalone/sidecar/pty-core.js`; the scripts under `standalone/sidecar/shell-integration/`; pinned by `standalone/sidecar/shell-integration.test.js`.

### Signed boundaries

**Must sign every boundary and command line the shipped scripts emit**, but `P ; Cwd=`, with a trailing `;<nonce>`: a fresh one the host draws per PTY spawn, which pty-core passes as `DORMOUSE_SHELL_NONCE` only to a shell it injects, dropping any inherited one.

- **The scripts must move the nonce out of the environment before any user file runs, and out of an exported `PS1`**, so no command inherits it; PowerShell's profile and a user `-Command` run before its script (`docs/specs/security-local.md` -> "Terminal output"; rationale).
- **Once a PTY's owner parse has read one correctly signed boundary, it must ignore every other `OSC 633` boundary or command line and every `OSC 133` boundary for the rest of that PTY generation.** Until then it reads unsigned ones, so a shell Dormouse does not inject still reports (rationale).
- **A replay sent with its PTY's nonce must be read signed from its first byte**; the host sends it once that PTY's owner parse has signed (rationale).
- **Never sign a reported directory**: it is display and split inheritance only, never where a Tool or a restarted command runs (`docs/specs/dor-tool.md` -> "Persistence and hosts", `docs/specs/dor-cli.md` -> "Host Plumbing"; rationale).

Source of truth: `TerminalProtocolParser` in `lib/src/lib/terminal-protocol.ts`; `parseReplay` in `lib/src/lib/platform/replay-parse.ts`; each host's `pty:spawn` (`lib/src/host/remote/sidecar-entry.ts`, `vscode-ext/src/message-router.ts`); pinned by `standalone/sidecar/shell-conformance.test.js`.

## Reducer

`reduceTerminalState(state, event)` is the only state transition surface.

### OSC-driven events

- **`promptStart` and `promptEnd` clear the running command and any pending command line** (rationale).
- **A `commandStart` with no pending command line** (a bare `OSC 133 ; C`) takes its `displayCommand` from the newest OSC 0/2/9 title candidate set since the last command finished, filtered as below, else the literal `shell`.
- **`commandFinish` snapshots the latest in-run OSC 0/2/9 title into `lastCommand.finalTerminalTitle`; with no `currentCommand` it only sets the activity**, never inventing a `lastCommand`.

**Must tokenize without selecting a shell dialect, and read back exactly the `POSIX_ESCAPABLE` set that `shellEscapePosix` writes.** **Must derive the same suffix-free program name for headers, command keys, and terminal context**: `npm.cmd` and `C:\tools\claude.exe` become `npm` and `claude`; launcher variants in one directory share a key. (rationale)

**`displayCommand` is a one-line, per-program summary of those tokens.**

Source of truth: `reduceTerminalState` / `tokenizeCommand` / `commandProgramName` / `summarizeCommandLine` in `lib/src/lib/terminal-state.ts`; `POSIX_ESCAPABLE` in `lib/src/lib/posix-escape.ts`; pinned by `lib/src/lib/terminal-state.test.ts`.

### Keystroke fallback

For shells without OSC 133/633 integration, the command is read off the screen rather than reconstructed from keystrokes (rationale). **It is best effort and renderer-only.**

- **Prompt shape.** Every detected idle prompt — the shell's first at spawn included — teaches a cwd-invariant shape keyed on the prompt's trailing terminator. **A prompt with no recognized terminator yields no shape**, hence no title rather than a wrong one.
- **Submit.** On an Enter outside a bracketed paste — a CR or LF, or under win32-input-mode (every ConPTY pane, `docs/specs/terminal-escapes.md`) a key-down record for VK_RETURN without Ctrl — the command is split off the cursor's rendered logical line at the shape. **A non-empty result emits `commandLine` + `commandStart(source: "user_input")` immediately, and nothing further while it is current** — keystrokes into a running program are not submissions.
- **The shape survives across commands and is pre-seeded from replay during resume**, including VS Code panel reopen; cold restore has no transcript to seed from. **Seeding is learn-only and fires no prompt transition.** (rationale)
- **Must key fallback state, including learned prompt shapes, by the stable Session id** (`docs/specs/layout.md` → Session lifecycle and terminal registry).
- **A returned prompt may synthesize the command's finish and the idle transition only when `currentCommand.source === "user_input"`**; prompt-looking output refreshes the shape until the pane is OSC-driven. **A cmd drive-path prompt (`C:\repo>`) of any length gives the directory**, alone or after one `user@host ` token (Windows OpenSSH's `user@host $P$G`); Clink and oh-my-posh prompts are unrecognized. (rationale)
- **What counts as a returned prompt.** Judged over a bounded tail of `TerminalProtocolParseResult.textData`, never the raw chunk (rationale), **with alternate-screen output removed** (rationale). **Matching is anchored to a fixed set of prompt shapes; a custom prompt carrying neither a path/user signal (`/`, `~`, `@`, `:`) nor a recognized terminator must not match**, a false positive flipping a running command back to idle.
- **Stripping runs in boundary mode** (`docs/compatible-agents.md` → "Detection"): **a genuine trailing newline must keep reading as no prompt, a trailing boundary must not**; both directions pinned by `lib/src/lib/terminal-state-store.test.ts` (rationale).
- **Per-pane retirement.** **The keystroke fallback and real OSC 633/133 integration are mutually exclusive per pane.** The first authentic boundary (`promptStart`/`promptEnd`/`commandFinish` always, or a `commandStart` sourced `osc633_boundaries`/`osc133_boundaries`) promotes the pane to **OSC-driven**, after which no `user_input` event is synthesized, so injected shells never double-count. **The fallback's own synthesized prompt markers must not trigger promotion.** The flag is per-pane runtime state, **never persisted**; `isPaneOscDriven()` exposes it for `dor ensure --restart` (`docs/specs/dor-cli.md`; rationale).

Source of truth: `recordTerminalUserInput` / `recordTerminalOutput` / `seedPromptShapeFromScrollback` in `lib/src/lib/terminal-state-store.ts`.

### CWD precedence

| Source | Rule |
|---|---|
| `osc7`, `osc9_9`, `osc633`, `osc1337` | Wins over everything. **Once an OSC has reported a directory, only a later OSC can replace it.** |
| `process` | Updates only when the current source is `null`, `manual`, or another `process` reading — **source-based, never time-based**; fills the gap when the shell emits no CWD OSC. |
| `manual` | **Must seed only a pane without a CWD.** A cmd prompt can update an existing directory. Any later source can replace a manual reading. |
| (none) | Default `null`. |

**Must scope process-CWD answers to their originating PTY run**, discarding them after exit, disposal, or respawn (pinned by `lib/src/lib/terminal-lifecycle.cwd.test.ts`).

Source of truth: `seedProcessCwdAfterSpawn` in `lib/src/lib/terminal-lifecycle.ts`; precedence: `fillTerminalProcessCwd` in `lib/src/lib/terminal-state-store.ts`.

## Header Derivation

`DerivedHeader` and its fields are canonical in `lib/src/lib/terminal-state.ts`; status grouping reads `pane.activity`.

Header priority — first match wins:

1. User-pinned title.
2. While a command is running (`currentCommand` is set):
   - The newest in-run `OSC 0` / `OSC 2` / `OSC 9` candidate.
   - `currentCommand.displayCommand`.
3. After a command has finished (`currentCommand` null and `lastCommand` set): `<idle> ${LAST_TITLE}`, `LAST_TITLE` applying the same priority to `lastCommand` with the in-run title taken from `lastCommand.finalTerminalTitle` **so a post-finish title event cannot overwrite it**.

   On a non-zero exit a trailing fail glyph is appended to `<idle> ${LAST_TITLE}` and `lastCommandFailed` set. **"Failed" requires a real non-zero `exitCode`**: the keystroke fallback never records one, so it shows no glyph either way. **The glyph rides in `primary`.** (rationale)
4. Otherwise (no running command and no last command): `<idle>`.

**Must filter app-sent title overrides.** A bare interpreter name or executable path (`zsh`, `C:\WINDOWS\system32\cmd.exe`) is discarded; cmd.exe's `<path>\cmd.exe - <command>` form is reduced to the `<command>` half; titles carrying arguments or prose (`lazygit: dormouse`, `README.md - VIM`) are kept. (rationale)

**Shell titles from outside a command's window — before it started or after it finished — are never promoted**: they neither replace `<idle>` nor pollute `LAST_TITLE`.

**`<idle> ${LAST_TITLE}` persists across prompt/editing transitions** until a new `commandStart` replaces it, keeping visible which program just exited; only a pane with no `lastCommand` shows plain `<idle>`.

Callers showing one Session's label use `deriveSurfaceLabel()` = `deriveHeader` + `resolveDisplayPrimary()`, which substitutes the Session's saved/fallback title when the derived primary is the generic `shell` label. **`<idle>` is never substituted**, so an idle pane is not mislabeled with a stale saved title.

**Must distinguish duplicate primary labels by the shortest unique directory suffix**, from `currentCommand.cwdAtStart` while a command runs, else `pane.cwd`. Where suffixes still collide, keep the reported path and show its host at most once.

Source of truth: `deriveHeader` / `deriveSurfaceLabel` / `resolveDisplayPrimary` / `meaningfulTerminalTitle` in `lib/src/lib/terminal-state.ts`.

## Grouping

**Directory keys use `cwdIdentity(cwd)`** (`host|pathKind|path`, no scheme), so remote hosts and Windows/POSIX path kinds stay distinct.

Source of truth: `cwdIdentity` in `lib/src/lib/terminal-state.ts`.

## Terminal context diagnostics

**Must abbreviate home only at a complete path boundary**, retaining the absolute path for copying and native directory operations. Compare aux terminal and source host identity as well as directory paths.

Source of truth: `cwdDisplay` in `lib/src/lib/terminal-state.ts`; `TerminalContext` in `lib/src/components/wall/TerminalContext.tsx`.

## Future

**Scope: fish-integration**

- **fish shell integration** — inject via `XDG_DATA_DIRS`: fish auto-sources `*/fish/vendor_conf.d/*.fish`, so the integration ships as a vendor conf file (env channel, as reliable as the `PATH` prepend). Until it lands, fish ≥ 4 reports `OSC 133` itself, command line included, and older fish uses the keystroke fallback.
