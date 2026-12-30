# Dor CLI — Rationale

> Informative companion to [dor-cli.md](dor-cli.md): the evidence, symptoms, and dead-approach history behind its rules, keyed by that spec's headings (AGENTS.md → "What, not why"). Nothing here is normative.

## Bundling And PATH

The CLI's control client needs Node types, but the renderer imports CLI protocol and shell helpers as values. A browser-platform bundle check rejects Node imports in those helpers and their dependencies without splitting the CLI into separate TypeScript projects. The website playground runs the whole CLI that way, so every command's parsing, help, and output are the real ones.

**What a missing `ELECTRON_RUN_AS_NODE` looks like.** Under VS Code `DORMOUSE_NODE` is the editor's Electron binary — Node only when that variable is set, and terminals routinely strip it from the ambient env. Without it Electron launches its GUI, ignores the script, and exits 0: no error, no output, success exit code, reading as "the command did nothing" rather than as a launcher bug.

**What a verbatim path looks like.** cmd.exe fails with "The system cannot find the path specified.", naming neither the launcher nor the prefix that caused it. Tauri's `resource_dir()` returns a verbatim prefix in the bundled and dev layouts alike.

**What an LF-only `dor.cmd` looks like.** cmd.exe misparses rather than refuses, dropping the leading character of every line — `setlocal` → `tlocal`, `if not` → `not` — so the launcher spews parse errors even on runs that otherwise work, and the noise points at the batch source rather than at line endings.

## Git Bash PATH survival

**Why stripping `ORIGINAL_PATH` saves the prepend.** `/etc/profile` rebuilds `PATH` from an exported `ORIGINAL_PATH` whenever that variable is already set, and the value the PTY inherits predates our prepend — so a login shell would silently restore a `PATH` with no staged `bin` on it. Removing it forces the shell to recapture the exact `PATH` handed to node-pty.

## WSL interop

WSL inherits Windows PATH entries but not arbitrary environment variables: the launcher was discoverable while its control endpoint was missing. A Linux Node process also cannot open a Windows named pipe. Keeping the Windows runtime and script paths opaque through both environment crossings lets the launcher translate only the executable with `wslpath`; credentials remain in the environment, never a command line or file. The launcher's return-only `PWD/pw` entry translates mounted drives and Linux directories for Windows path resolution without overwriting the Linux shell's initial directory; adding it, and `ELECTRON_RUN_AS_NODE/w`, at the launcher rather than the pane keeps them away from `git.exe`, `code.exe`, and every other Windows program started from WSL. Configuring every Windows pane covers nested `wsl` invocations independently of shell-integration injection. WSL sets every name `WSLENV` lists in the distro, one the Windows side lacks as an empty variable, so listing them all put an empty copy of a variable only some panes carried, a rehydrated Tool's payload then, in every other WSL pane (seen on Windows 11, 2026-11-11).

The provider CLIs stay on Windows because the dev server, not the browser, is what lives in WSL: localhost forwarding (or mirrored networking) lets a Windows browser open it, while a Linux provider would need the host to drive a Linux daemon and Playwright's Unix-socket endpoint across the boundary. Path translation keys on path positions and an existing directory rather than on every `/`-leading argument, since XPath selectors, regex literals, and text typed into a page start with `/` too. Output is translated because agent-browser reports absolute Windows paths, such as its default screenshot under `%USERPROFILE%`, that an agent in WSL then opens (verified with agent-browser on Ubuntu, 2026-10).

## Spawning External Binaries

**The two Windows spawn failures cross-spawn absorbs.** Node's `spawn` does not consult `PATHEXT`, so a bare `agent-browser` ENOENTs instead of resolving the `agent-browser.cmd` shim npm/vfox installs (on POSIX that file is a real executable with a shebang); and Node ≥22 refuses to spawn `.cmd`/`.bat` without a shell (the CVE-2024-27980 hardening), so the resolved absolute `.cmd` EINVALs too. Neither failure has a POSIX counterpart.

**Why the bare name is a code-execution primitive on Windows.** On Windows cross-spawn 8 searches the child's cwd before `PATH` for a bare name (`src/util/command.js`). Version 7 delegated resolution to `which`, whose Windows branch prepended `process.cwd()` to the search path (`which@2.0.2/which.js:19-21`, comment *"windows always checks the cwd first"*), and its original `.cmd`-shim path re-emitted the **bare** name into `cmd.exe` (`cross-spawn@7.0.6/lib/parse.js:36,48-59`), which resolves the cwd first as well. `dor` inherits the pane's cwd, so before this rule a cloned repository containing `agent-browser.cmd` executed on the next `dor agent-browser` — and `dor skill` mandates `dor agent-browser` for every page view. The 2026-09-19 security audit ([run 35432996343](https://github.com/diffplug/dormouse/actions/runs/35432996343)) raised it as its one BLOCKER: the hijack needs a *legitimate* install present, because `browserBinaryIsMissing` refuses to spawn when the PATH walk finds nothing. The same audit named sidecar sites spawning Windows system programs by bare name; they now go by their `%SystemRoot%` path (`docs/specs/security-local.md` -> "Spawned programs").

**What promoting the walk to the spawn target changed.** Before it, the walk only proved the install present and travelled to the host as a hint, so its divergence from `which` was inert: a fixed `.cmd`/`.exe`/`.bat` order and a bare `existsSync`. Once it decides what runs, both diverge observably — a directory holding `agent-browser.exe` and `agent-browser.cmd` would switch which one runs, and a non-executable file or directory named `agent-browser` earlier on `PATH` would fail EACCES/EISDIR where `which` walked past it to the real install (that one is not Windows-specific). A second round found that `which@2`'s fallback list is npm's `.EXE;.CMD;.BAT;.COM` rather than `cmd.exe`'s `.COM;.EXE;.BAT;.CMD`, so copying the shell's order inverts `.com`-vs-`.exe` and `.bat`-vs-`.cmd`; that `which` uses `||` rather than `??` for it, so an empty `PATHEXT` falls back instead of yielding no candidates; and that it unshifts an empty extension when the command contains a `.`, so `agent-browser.exe` is searched as itself. All four are `getPathInfo` in `which/which.js`, read at 2.0.2.

**What a missing `windowsHide` looks like.** cross-spawn routes `.cmd` shims through `cmd.exe`, which owns a real console window, and the browser host's crisp-capture loop spawns one per changed stream frame — a live page flickers focus-stealing windows several times a second.

**Why none of the `exit`-vs-`close` trouble surfaced on macOS.** The `agent-browser` daemon double-forks and detaches from the inherited fds, so `close` fires normally; only on Windows, where the daemon holds the parent's stdout/stderr pipes for its whole life, does a `close`-only wait hang forever.

**Why byte chunks are not text boundaries.** In a subprocess regression on macOS in 2026-09, writing the bytes of `🐭` and `€` across separate pipe chunks produced `���` on both streams when each chunk was converted with `String`. Node's stream decoder holds incomplete UTF-8 sequences until the next chunk; the caller receives the command's text regardless of pipe chunking.

**Why settling the promise does not finish the CLI.** A subprocess reproduction on macOS in 2026-09 resolved capture at 279 ms but kept its caller alive until a pipe-inheriting descendant exited at 3054 ms. The `dor` entry point sets `process.exitCode` rather than forcing exit, so open read handles defeat the exit-grace fallback. In the long-lived host, their data listeners also keep appending daemon output after the result is immutable. Neither caller reads those bytes; capture owns the read ends and releases them at settlement.

**The daemon owns its remaining output lifetime.** Agent-browser 0.31.1 already expects its spawning CLI to drop the read end after startup: its [daemon setup](https://github.com/vercel-labs/agent-browser/blob/v0.31.1/cli/src/native/daemon.rs) redirects Unix stderr to a log or `/dev/null`, and daemon diagnostics discard write errors. Closing capture's read ends does not signal or kill descendants; a descendant that continues writing must tolerate a closed output sink.

A Windows reproduction in 2026-10 (Node 22.22.3, cross-spawn 7.0.6) passed a literal percent-delimited environment expression unchanged through simple and npm-shaped global/local batch shims.

## Handle Model

Separate id and name prefixes make a numeric name addressable without letting a rename redirect an id lookup. Preserving name whitespace also lets a caller round-trip the exact name in a listing. Bare labels provided a second grammar that the CLI, webview, and Rust router each had to interpret.

## Current Implemented Commands

Option values previously passed through two incompatible scanners: help detection scanned every token, while stricli rejected empty or multiline inline values and interpreted leading dashes as options. Consuming declared valued options first makes both spellings equivalent; invocation-local scanner tokens preserve values without introducing an escaping syntax for callers.

**What `dor list` replaced.** Two retired cmux-shaped commands, `list-panes` and `list-pane-surfaces`, plus `dor identify`, whose whole output became the top-level identity block of `dor list --json`. Collapsing all three into one listing is why new selection power goes into `dor list`'s filters rather than a second enumeration command.

**Why `dor await` prints no terminal text.** Mirroring `dor read` would drag its whole output-flag surface (`--lines`, mode selection) onto `await` and spend the one thing `await` has that composes cleanly: a stdout that is nothing but the cause, so `CAUSE=$(dor await …)` needs no parsing. `dor await … && dor read …` gets the screen back for one extra command.

**Why quoting covers curly quotes and fish backslashes.** The 2026-10-07 security audit (#1027) found both. PowerShell's tokenizer treats U+2018–U+201B as single quotes, and its own `CodeGeneration.EscapeSingleQuotedStringContent` doubles them, so a file name such as `a’;calc;’b` substituted as `$TARGET` closed the literal and ran `calc`. fish has no shell kind of its own; the `'\''` idiom is right for it, but a bare `\` before the closing quote was not: `x 'a\' ';echo INJECTED;#'` ran `echo INJECTED` in fish 4.9. `'a'\\''` parses to `a\` in sh, bash, zsh, dash and fish alike, which `dor/test/shell-quote.test.mjs` checks against each installed shell.

**Why cmd escapes quotes rather than nesting them.** Before #162 the `cmd` style caret-escaped operators and then wrapped the argument in quotes, but cmd reads `^` literally inside quotes, so `a&b` reached the program as `a^&b` and `console.log(1)` as `console.log^(1^)`; an inner `^"` closed cmd's quoting, so `a"&calc&"b` ran `calc`; and `%%` is a batch-file escape a prompt keeps as `%%`. MSVCRT's `\"` toggles cmd's quoting while leaving the program's on, so no form nests the two; escaping every quote keeps cmd outside quoting where `^` works. A `%` needs the caret after it, not before: `^%PATH:a=b^%` still names `PATH` with a substitution. `dor/test/shell-quote.test.mjs` models both parsers; the real cmd.exe round-trip in `lib/src/lib/shell-escape.test.ts` runs only on the Windows CI job, not yet observed at an interactive prompt (2026-10).

**Why PowerShell pins legacy binding.** Windows PowerShell 5.1 and pwsh before 7.3 build a native command line by passing each value raw and adding `"` only around whitespace outside the value's own quotes, so `'say "hi"'` reaches the program as `say hi`, and an unspaced `a&b` reaches a `.cmd` target's cmd as an operator. pwsh 7.3+ escapes for the MSVCRT split itself (batch targets excepted), so a value pre-escaped for 5.1 arrives there with its backslashes. No value reads alike under both, and a webview knows only the shell's name, not its version or the target's kind. Pinning `Legacy` inside `& { }` makes every PowerShell bind one way without touching the Session, and a value already MSVCRT-quoted has no whitespace outside its quotes, so the binder passes it unchanged. The model in `dor/test/shell-quote.test.mjs` follows `NeedQuotes` in `NativeCommandParameterBinder`; `lib/src/lib/shell-escape.test.ts` runs both shells on the Windows CI job (2026-10).

Windows PowerShell 5.1 and PowerShell 7.6.7 (measured on Windows, 2026-10) remove quotes around a no-space argument before invoking `dor.cmd`: `"C:\repo\a&rem.md"` reaches the CLI as `C:\repo\a`, and `"C:\repo\a^b.md"` loses the caret. Empty arguments disappear in legacy native binding, and a quoted trailing backslash escapes the closing quote in native argv parsing. Testing a PowerShell function alone observes none of these failures; the portable-form tests now also invoke the shipped batch launcher with an argv recorder.

## Browser Surface Addressing

**Why Dormouse's options are read anywhere.** Drop-in parity: both providers document `<command> [args] [options]`, options after the command, so a provider command line must work unchanged after `dor`. The intercepted names are Dormouse-only except `--session`, which means the same thing natively; a provider value spelled like one of them goes after `--`, which is the only way to pass one: shell quoting reaches `dor` as the same argument. Keeping that delimiter preserves native dash-leading positional values. Removing it (#1758) made such a value impossible to pass, and was reverted.

**Why the bind waits past the host's browser request timeout.** `surface.browser` answers only once the host has asked the browser where it streams, and that `attach` queues behind any launch, relaunch or close of the same browser, which can take the host's whole budget. At the client's default 5 s deadline, a command run just after a pop-out printed "could not open the Dormouse browser surface … timed out" and the pane bound anyway; agents read stderr, so the warning misled them (review of #777, 2026-09).

**Why 4 for an unbound pane.** agent-browser 0.31.1 and playwright-cli 0.1.21 exit only 0 or 1 (read from their source, 2026-11), so a provider's own status never collides with 4; a crash or signal status (101, 128+n) still could not.

**Why interactive forms are refused rather than streamed.** The final command's stdout and stderr are captured and printed when it exits, because a WSL caller's output has its Windows paths rewritten to Linux ones. So `agent-browser chat` with no message on a terminal (a REPL), `agent-browser mcp` (a stdio server that replies on stdout until stdin closes), and `playwright-cli show --port` (a blocking HTTP server whose URL is its output) sat silent and looked hung, and Ctrl+C discarded what was captured. Streaming would change how every passthrough's output is produced; the maintainer chose refusal (2026-11). Read from the providers' help: agent-browser 0.31.1, playwright-cli 0.1.21; piped `chat` input runs once and exits, and `show` without `--port` returns.

## Browser Open Target Resolution

On macOS in November 2026, a Dormouse website Tool owned `*:5173` while an older pridm process owned `[::1]:5173`. Turning the website listener into `localhost:5173` sent Chromium to pridm. A port number identifies neither an address family nor the process a connection reaches; explicit loopback binds need their numeric address, and wildcard binds need the host to check competing listeners before discarding processes outside the requested tree.

**Why the port, and not the hostname, picks `http`.** A public HTTPS site lives on 443 and is written without a port, whereas a bare `host:port` is overwhelmingly a dev or infra server — loopback, a LAN container, a Tailnet peer — and those speak `http`. The hostname carries no usable signal: `box.ts.net` is a private Tailnet peer and looks like any other domain, so the CLI does not try to classify it. A portless hostname is therefore a public site, `https` as a browser's address bar assumes; loopback is the exception, as `https://localhost` only fails its certificate.

**Why a purely numeric "host" is rejected explicitly.** `new URL` accepts `800:600` and `1.2` and packs them into a bogus IPv4 rather than failing, so a resolution-looking argument would silently navigate somewhere real instead of erroring.

## Agent Skill

**The pointer-only stub was tried and was too soft.** A stub that only said "run `dor skill`" left agents skipping it and falling back to native subprocesses and their own browser tools — the two behaviors needing redirection *before* an agent would think to read the skill. Hence the same two directives in the stub itself and again at the top of `dor/skill.md`, so an agent that does run `dor skill` meets them up front.

**Why exactly those two directives and no more.** `dor ensure` and `dor agent-browser` are foundational command names, the least likely `dor` facts to drift, so a stub built only from them stays correct without maintenance — the point of committing it to a repo nobody will revisit. Every extra fact is one more thing that can go stale in every clone.


**Why the user-level install writes both a skill and the block.** An agent loads a skill only when it judges the description relevant, which is softer than the pointer-only stub above, so the two directives still need the file the agent always loads; the skill adds discovery (`/dormouse` in Claude Code). Rex's installer (2026-12) writes the same pointer-at-the-CLI skill into both `~/.claude/skills` and `~/.agents/skills`. Gemini's block goes to `~/.gemini/GEMINI.md`, not `~/.gemini/AGENTS.md`: Gemini CLI reads only `GEMINI.md` unless its `context.fileName` setting says otherwise, while Antigravity reads both (their docs, 2026-12). Byte-equality catches any edit, ours or the user's, as out of date, and the user decides whether to rewrite it. The revision exists because the standalone app and the VS Code extension each bundle the texts and update on different schedules: by bytes alone, whichever is older would call the newer install out of date and its Update would write the older text back, then the other would do the same (review of #2450, 2026-12).

**Why one current install silences the nudge.** A user who wants Dormouse in one agent only would otherwise be nagged forever about the other.

**Why a click hides the nudge for one launch only.** Opening Settings shows the user the choice, so declining it there must not leave the nudge behind for the rest of the session; asking again each launch keeps the skills, which make agents use the panes, from being forgotten (Ned, 2026-12-17).

## Focus intent

One flag, no default, so nothing needs an exception. A bare `dor split` once took focus while `dor split --` did not, so an agent that forgot the `--` moved the user's keyboard into its pane mid-keystroke. A successor focused only what the caller's shell reported typed alone at a prompt, which then needed exceptions for `--minimize`, the preview slot, and an already-visible browser, and a mark on the webview's own requests (2026-11). A person who wants the result types `--focus`.
