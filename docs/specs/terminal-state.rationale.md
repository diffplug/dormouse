# Terminal CWD and Command State — Rationale

> Informative companion to [terminal-state.md](terminal-state.md): the evidence behind its rules, keyed by that spec's headings (AGENTS.md → "What, not why"). Nothing here is normative.

## Supported OSC Inputs

**Why a non-Windows path on `osc9_9` is `unknown`, not `posix`.** The channel is a Windows-ism (Windows Terminal, ConEmu), so a lone `/foo` on it is no evidence of a POSIX shell; guessing `posix` would collide two genuinely different locations on the `host|pathKind|path` grouping key.

**Why an OSC 7 host can be local.** fish reports its directory only by OSC 7, with the machine's hostname, on every prompt (`__fish_update_cwd_osc`, captured from fish 4.9.3, 2026-11), and oh-my-zsh's `omz_termsupport_cwd` writes `file://$HOST$PWD`; a foreign OSC 7 also follows Dormouse's own `633;P` report, so it wins. Read as remote, such a pane's splits opened in the default directory, its directory was not persisted, and its Workspace was never named from git. The scheme left the grouping key for the same reason: `file:///x` and `/x` are one directory. The owner's parse takes the name from the OS and the webview's replay parse from the host's `terminalContext` `home` answer, which each replay collection waits for first, at most 500 ms, since a boot parses every replay before any window mounts; a collection that times out, and the fake adapter and Pocket, which give no name, read every named host as remote, as before. iTerm2's shell integration sends `1337;RemoteHost=user@host` before each `CurrentDir=` on local shells too, so that host is judged by the same rule: read as remote, every local pane using it would have lost the same things; ignored, an ssh pane's directory was tried on this machine.

**Why `osc9_9` drops quotes.** Microsoft's new-tab-same-directory prompt quotes the path, and Windows Terminal and ConEmu strip one pair; keeping them made every split and restore look for a directory named with quotes.

Native path payloads are not URLs: decoding `%20` or trimming edge spaces changes directory identity. The [iTerm2 CurrentDir contract](https://iterm2.com/documentation-escape-codes.html) reports a directory, while OSC 7 carries a file URL; Dormouse's OSC 633 emitters likewise write the sanitized path verbatim.

**What the CWD bound and control-character strip protect.** A directory name may hold any byte but `/` and NUL, and the CWD it produces is retained per Session, rendered in the pane header, and used as a grouping key — so unbounded or control-bearing text reaches the UI and a map key, not just a log line.

**Why command-line source and decoded output have separate bounds.** The source caps allow encoding expansion while bounding decoder allocation. The retained result has its own cap; post-decode sanitization removes controls introduced by decoding.

## Shell-integration injection

**Why Unix integration scripts stay LF in Windows builds.** A Windows checkout with `core.autocrlf=true` converted the bundled Bash script to CRLF; WSL Bash failed on `do\r` before sourcing the user profile, so commands installed through that profile disappeared from PATH (observed on WSL2, 2026-10). `.gitattributes` keeps the packaged source valid for Unix shells.

**Why the mechanism cannot be uniform.** One env var guarantees a `PATH` binary is *found*, but no shell has an env var for *run our hook code on every prompt* — hence a per-shell mechanism, and hence the Channel column: an env-var channel is as reliable as the `PATH` prepend, while a `shellArgs` channel only fires for the launch shapes Dormouse recognizes.

**Why bash injection keys on the launch args.** `--init-file` and login mode are mutually exclusive, so the script has to replace login-profile sourcing itself, which is only safe when the launch was a plain interactive/login shell — Git Bash's `--login -i` is why login flags stay in the allowed set, while anything with a specific `-c <cmd>` is a job, not a session.

**Why bash reads `E` back from history, and when it declines.** In the `DEBUG` trap `$BASH_COMMAND` is only the simple command about to run, so `cd web && pnpm dev` reported `cd web` and keyed on `cd`. The last history entry is the line only if reading it added one: ignorespace, ignoredups, `HISTIGNORE`, `set +o history` and `HISTSIZE` all leave the previous entry in place, and that entry often contains the current first command (` cd /` after `cd / && echo hi`). A count taken at the prompt cannot tell: `HISTCMD` reads 1 inside traps and `PROMPT_COMMAND` before bash 5.1, and erasedups renumbers. `fc -l` skips the current line by bash's own did-this-line-add-an-entry flag, which is exact; bash 3.2 leaves that flag stale while history is off, hence the history-on check. A line that added nothing is still the last entry when only ignoredups (or a multi-line command's joined entry) explains it; under ignoreboth a leading space could explain it too, so a repeat falls back. The containment check against `$BASH_COMMAND` exists for traps fired outside a fresh line — a hook appended after ours, a `bind -x` key on 3.2 — which would otherwise re-report the previous line; an aliased first command fails it too, and an entry spanning lines (a here-document) fails the listing parse, so both fall back. Measured on bash 3.2.57 (macOS and Linux), 4.4.23, 5.0.18, 5.1.16, 5.2.37 and 5.3.20, 2026-09.

**Why a `bind -x` key is recognized by `READLINE_LINE`.** The key's command runs through the same `DEBUG` trap while the prompt is armed, so it was reported as the command and spent the arming: the line it left, as fzf's Ctrl-R leaves the chosen command, ran with no `E`/`C` at all. From bash 4.0 `READLINE_LINE` is bound for exactly the key command's run and unbound after it. 3.2 binds nothing, and nothing else the trap can read differs from a submitted line — `BASH_SOURCE`, `BASH_LINENO`, `FUNCNAME`, `$-`, `BASH_SUBSHELL` — while its `READLINE_LINE` is an ordinary variable that a widget written for 4.x leaves set, which would silence every later line without the version check. Measured on bash 3.2.57 (macOS), 4.0.44, 4.4.23, 5.0.18, 5.2.37 and 5.3.20, 2026-09.

**Why the PowerShell dot-source is appended, not prepended.** A launch that already carries a startup command — the VS "Developer PowerShell" arrives as `-NoExit -Command "& { Import-Module … }"` — is setting up an environment our wrapper should install *after*, or the wrapper wraps a `prompt` that the startup command then replaces.

**Why the WSL detector prefers bash.** It has to decide without knowing the distro. Bash whenever it exists — including when detection returns nothing — integrates the common case, stepping aside for an explicitly configured zsh or fish login shell avoids replacing a shell the user chose, and the login-shell fallback covers a distro with no bash at all, e.g. Alpine.

**Why the emit-side filter is a security boundary and not tidiness.** A POSIX path component may hold any byte but `/` and NUL, and a command line anything at all, so an attacker who names a directory or a command controls bytes that can close the `633` sequence early. `OSC 9` is the most damaging thing to forge in the remainder the parser then trusts: an alert latches a ring, persists, is spoken aloud, and is pushed to the paired phone. The attack is invisible and durable — the injected bytes are consumed by the parser, so nothing appears on screen, and a poisoned directory re-fires for everyone who enters it, outliving the process that planted it.

## Signed boundaries

**Why strictness starts at the first signed boundary.** fish 4 emits its own `OSC 133`, and a shell the host injects nothing into (cmd, a nested shell, a WSL distro without bash) reports through no script of ours, so a parser strict from the first byte would leave them with no boundaries at all. Starting at the first boundary carrying this spawn's nonce costs only the output written before the shell's first prompt, which is the shell's own startup.

**Why a replay is strict from its first byte.** The host's replay buffer is a bounded window of the newest output; once it has rolled past the shell's first signed prompt, a lazy parse of it would read every unsigned boundary up to the next signed one, which a program printing just before a webview reload chooses.

**Why PowerShell's profile may see the nonce.** PowerShell loads `$PROFILE` and runs a user `-Command` before the dot-sourced script, so a program either starts inherits the nonce and can sign that PTY's boundaries. Both are the user's own code, so a program they run could already do worse than forge a boundary. Decided 2026-12.

**Why the directory stays unsigned.** `P ; Cwd=` runs to the end of the sequence so a Windows path's `;` and `\` survive verbatim, which leaves no field a signature could follow; and other programs report directories too (OSC 7 from ssh, OSC 9;9 from Windows Terminal setups). Rather than trust any of them, nothing that spawns a shell for a Tool or restarts a command takes its directory from a report: Tools use the host's launch directory, `dor ensure --restart` the process's own. A command typed into a live shell runs wherever that shell really is.

**Why a nonce in the environment, held in a shell variable.** The shell must know it before its first prompt and nothing else may: the environment is the one channel that reaches all three scripts (and, through the WSL detector, bash in a distro), and the bash and zsh scripts move it into a shell variable before sourcing a user file, so no command started from that shell inherits it. Decided 2026-12.

## OSC-driven events

**What clearing on a prompt boundary buys.** Pending input no `commandStart` consumed is dropped instead of attaching to the next command, and a `user_input` run that never got an explicit finish returns the header to `<idle>` rather than a command that ended long ago.

**Why the tokenizer is dialect-free rather than shell-aware.** Matching `shellEscapePosix` exactly keeps POSIX escapes meaning what they meant while leaving a native Windows path with the separators the basename step splits on. The two halves disagreed once, about `~`: a path Dormouse itself had escaped rendered with a stray backslash in the pane header, hence `terminal-state.test.ts` → "command tokenizer dialects" pinning both directions character by character.

**Why a redirection's `&` and a comment are lexed.** bash now reports its whole history line rather than `$BASH_COMMAND`, which strips comments, and the command key takes a list's last command, so a redirection's bare `&` and a comment's words decided the key: `make 2>&1 | tee build.log` keyed on `1`, and `claude # fix auth; then deploy` on `deploy` (review, 2026-09-24).

**Why an unquoted Windows path with spaces stays split.** Which token ends the program name is undecidable without asking the filesystem, and the tokenizer has no filesystem.

**What the launcher-suffix rule prevents.** PATHEXT gives one program several spellings (`npm`, `npm.cmd`, `npm.exe`); keying the header, the command key, and terminal context on the suffixed name would split one program into two keys and let the three disagree about which is running.

## Keystroke fallback

**Why the command is read off the screen, not reconstructed from keystrokes.** The rendered line is correct however the command arrived — typed, recalled from history, or pasted — and is independent of the race between shell output and idle detection.

**Why the shape is pre-seeded from replay.** On resume over a live PTY the shell will not re-emit its prompt, leaving the first command no shape to strip against — untitled until the next prompt. The replay ends at whatever was on screen: an idle prompt teaches a shape, anything else no-ops.

**Why synthesis is scoped to `user_input` while shape learning is not.** Shape learning is harmless for a shell without integration; an OSC-driven pane never reads a shape, so it learns none (about 15 µs per output chunk, measured 2026-11). Synthesizing finish/start transitions for a shell that emits its own boundaries would fight the authentic ones.

**Why alt-screen spans are dropped.** Fullscreen TUIs (vim, lazygit, less) render into the alt buffer, so a `$` painted there is the program's, not the user's prompt. The previous stateless scan ran after truncation: once enough output displaced the enter marker, a TUI could falsely end the command. `keeps long chunked alternate-screen output out of the prompt heuristic` in `lib/src/lib/terminal-state-store.test.ts` reproduces that failure.

**Why the heuristic reads `textData` rather than filtering for itself.** The protocol parser has already framed every string control on that chunk, so a separate scanner in front of the prompt detector re-derived a classification the parser threw away — and did it per character over 100% of PTY output, which measured 5.9 ms/MB on plain text. Projecting the answer the parser already has costs nothing on the wire (the field is omitted when it would equal `data`) and leaves one classifier instead of three.

**Why boundary mode is needed, and why its trailing boundary must be trimmed.** Deleting a redraw's cursor move welds text never adjacent on screen: `building...\x1b[1;1HC:\Users\me>` reads as one line starting with `building`, which no anchored shape matches. But a boundary is not a real line break. A genuine trailing newline means nothing is painted on the current line yet — no prompt, and reading one as a prompt flips a running command back to idle. A trailing *boundary* means only that a control closed the line, which is what a prompt clearing to end-of-line after painting itself emits (`C:\Users\me>\x1b[K`); reading it as an empty last line would hide every such prompt.

**Why `isPaneOscDriven()` is exposed.** `dor ensure --restart` can only match a surface whose shell re-reports its command, so it must know whether this pane's command state came from real OSC boundaries or the heuristic.

## Header Derivation

**Why app-sent titles are filtered.** Under Windows ConPTY the console title is relayed for every child process whether or not it chose one, so an `OSC 0`/`OSC 2` title is frequently just the child's image path (`C:\WINDOWS\system32\cmd.exe`, which pnpm's script shell broadcasts) — no command information, so letting it through replaces a correctly detected command label with noise. A title carrying arguments or prose did come from a program that chose it.

**Why the fail glyph lives in `primary` rather than only in the flag.** Plain-text title consumers — OS window titles, tab titles — render `primary` and nothing else, so a flag-only signal would lose the failure there.
