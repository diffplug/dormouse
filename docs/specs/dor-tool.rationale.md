# Dor Tools — Rationale

> Informative evidence for `docs/specs/dor-tool.md`, keyed by its headings.

## The tool capability set

Before the Display modal read the Surface's own render modes (2026-09), it offered a Tool Playwright screencast and popout wherever the host wired Playwright. `onSwapRenderMode`'s Tool branch then wrote `toolRender: 'pw-*'`, cleared the session and launched only for `agent-browser-screencast`, so the pane sat on its placeholder until the next save coerced it to `iframe`; `playwright-popout` also popped out a Tool. The Wall refuses independently because the in-controller popout never reaches it.

## Declaring tools

YAML authors naturally collapse one-element lists to scalars. Overloading a scalar dedupe key as a command would make `prespawn_dedupe: storybook` execute instead of identify. Separate future fields avoid that ambiguity.

A misspelled substitution such as `$HEER` retained as a literal silently makes distinct checkouts share a key. Rejecting unknown substitutions exposes the typo before reuse can target another checkout.

Argument-list commands let the renderer quote each value for the actual target shell. Keeping shell strings literal avoids needing a shell-template parser to distinguish an author-provided pipeline from punctuation in a filename. Canonical file targets make symlink aliases reuse the same document viewer.

A Session can keep running PowerShell after its user's default changes to Bash. Takeover therefore cannot use the default's quotation rules: apostrophes and quoted executable paths differ between those shells. Pending invocations also depend on their CWD, since identical relative filenames in two subdirectories identify different documents.

## Identity and dedupe

`pnpm storybook`, `pnpm run storybook`, and `pnpm storybook --quiet` are different command strings for the same intended tool. `dor ensure` already supplies exact-command/CWD identity. An explicit Tool key allows authors to choose their own scope without making the declaration of a short command name implicitly enable dedupe.

A key list makes scope visible: `$HERE` distinguishes worktrees without string-concatenation conventions.

## Trust

A prompt rendered as terminal output is forgeable, and `dor send` can type bytes identical to a user's. The dedicated chrome action prevents terminal/control-socket input from granting approval through the normal command path. It does not establish a boundary against arbitrary programs running as the same OS user.

Upstream grants reduce repeated approval across clones and worktrees. They rely on the URL reported by Git, without authenticating the checkout's provenance. Folder grants provide narrower scope. A copied directory carrying `.git/config` can claim a previously trusted URL; cloning a chosen URL has a different provenance story.

Remembering a denial would disable tools across worktrees without a corresponding grant-management UI. Closing the pending pane is recoverable on another explicit invocation. Content-hashing approval would prompt after routine edits or pulls, making acceptance habitual.

## Serving

An exit and rerun can both occur inside the 1.5-second polling interval. Command text alone then leaves the previous browser and settle state attached to a new process. Run ids expose that transition; observing a transferred Workspace for the first time does not imply a restart. Clearing hints at the command-start event, in stream order, also avoids deleting a new serve emitted before the next poll.

Renderer swaps and Workspace transfers can give a Tool a browser session name other than the serving hook's default. Reopening that existing session preserves its browser state and avoids orphaning it behind a second daemon.

The standalone browser harness binds more than one HTTP port. Choosing the lowest port or the first observed listener cannot identify which service the user intended to see. A conflict in the browser area gives that refusal a visible explanation while keeping the terminal accessible.

Successive startup listeners can appear in different scan ticks. One unchanged tick catches changes within that window; it does not prove no later listener will appear. Remembering the last applied announced port keeps repeated announcements from undoing URL-bar navigation.

A hardcoded Storybook port can disagree with the port it obtains under contention, while Vite with strict-port behavior can fail entirely. Discovery therefore checks the Session process tree. An OSC can cross SSH, but the current host scan still requires a locally discoverable listener.

Every preview-slot retarget of a serving Tool (the built-in file viewer, `builtin:folder`, a web viewer) otherwise waits up to one 1.5-second poll before its browser frames (2026-09). The `serve` announcement already names the port, so scanning when it arrives removes most of that wait without trusting it any further. A full tick per announcement (2026-09-28) let autobind count a rescan milliseconds after the poll as its unchanged tick, so the scan covers the announcing Tool alone.

The held state rides the page URL because that is the one channel every host already has (decided 2026-12-01). The environment reached only a host that spawns the shell: a navigation types into the shell it interrupted, where only a `VAR=value` prefix could set one, which has no PowerShell spelling, lands in shell history, and breaks command matching; it also leaked to every later command in the shell, so three shell integrations unset it, and WSL needed a `WSLENV` entry. Asking the host through a `dor` subcommand needed the CLI on `PATH`, an absolute-`PATH` search so an opened folder could not plant a `dor`, the launcher's Node and script on Windows, and a spawn before the Tool could announce (47 ms median against 22 ms for a bare `node -e 0`, macOS, 2026-12). A query parameter needs a host to append to a URL it already builds.

The renderer, not `params.url`, carries the parameter because the iframe's source URL is its reload key: a host that put the parameter there and later removed it would reload the frame, and one that kept it re-sent the state on every renderer change and Workspace transfer and showed it in `dor list` (prototype, 2026-12-01).

Node's HTTP parser refuses a request whose line and headers pass 16 KiB with 431 (16,025 characters of parameter beside 383 bytes of browser headers, Node 24.23, 2026-12), and the iframe proxy and the Tool's server both run it. A payload at `TOOL_PAYLOAD_LIMIT` encodes to 5,462 characters, so the host caps the encoded value. The cap is 4,096: with a path at its own 2,048 limit the request line stays near 6 KB, inside the 8 KB that Kestrel, Tomcat, nginx and Apache document as their default (read, not measured, 2026-12). The encoder refuses a state past it, so a Tool learns when it writes. Real states fit (a Markdown position and heading 123 characters from 92 bytes, a folder with 64 expanded paths 3,287 from 2,465, measured 2026-12-02), and a Tool with more to keep can write a file and put its path in the state, what that file holds being its own risk (decided 2026-12-01). Whoever makes the page's first request writes the parameter, so such a Tool reads only a path it wrote itself.

The value is base64url of the JSON's bytes, not the JSON percent-encoded (decided 2026-12-02): each language's URL encoder escapes a different set of characters, so a Tool in Python or Go could not tell whether its state fitted, and non-ASCII text grew sixfold. Base64url is four characters for every three bytes in any language and needs no further escaping, so 4,096 characters is a byte count, 3,072, an author can check.

The host builds the object rather than forwarding the Tool's (decided 2026-12-02): a forwarded object carried whatever else the Tool wrote, and the host had to read one state value, `false`, as nothing kept inside a field otherwise opaque to it. A `dehydrate` with no `state` says that instead, at once, so a navigation never waits on a view with nothing to restore, and appends nothing to its URL. A fragment alone fits unless JSON escaping doubles it past the limit (2,048 bytes of quotation marks); a heading is worth keeping when a state is not.

A run with no page never spends what was held for it, and a held value outliving its run would reach whatever served next in that Surface.

## Lifecycle

The September 2026 integration reuses Terminal Context for the Tool's primary terminal. The aux terminal's Reset and Promote semantics do not describe a serving command, whose Session also owns the browser and remote terminal identity. Sharing the presentation avoids introducing a second navigation mechanism or a second shell.

## Reaping

Clean or unreported state cannot mean "safe to stop" (decided 2026-10-03). Most Tools report no `state` at all, and a viewer that reports clean can still hold what no args restore: a REPL's variables, a tree's expansion, a half-run job. Reaping such a Tool would lose work while its pane looked intact. The Tool is the only party that knows, so it opts in, and `dehydrate: true` is the opt-in: a stateless Tool announces it and emits nothing, and its args are its whole state. A run that opted in withdraws for a stretch (a long job) by announcing again with `dehydrate: false`, or, when it has a port, without `dehydrate`. A separate `persist: "never"` veto did the same until 2026-12, when it was removed as a second way to say one thing.

Ctrl+C is the graceful-stop signal because it is the one stop every host can already deliver. SIGTERM to the PTY leader reaches the shell, which an interactive shell ignores; node-pty exposes neither the foreground process group nor the master fd to signal it; Windows has no SIGTERM for console programs. Writing `\x03` to the PTY makes the line discipline (or ConPTY's `CTRL_C_EVENT`) deliver an interrupt to the foreground job, which Node surfaces as `SIGINT` on both. The preview slot's retarget already relies on it (Preview slot). Unverified on a Windows machine as of 2026-10-03.

The default threshold, 30 minutes, trades a boot against memory. A rehydrate costs a cold start (seconds for a dev server), and the payload keeps the Tool's own state, so a premature reap costs little; Edge's sleeping tabs, which restore pages without any payload, default to 2 hours with 5 minutes as their shortest setting. Switching Workspaces within a task takes minutes; one left over a meeting is parked work. Output resets the clock because a Tool still printing (a watcher rebuilding on save) is in use even when unseen.

The state stays in memory because the snapshot holds structure, never process state (`docs/specs/transport.md` → What is persisted), and a state written there would outlive the run that vouched for it. The `reaped` mark does persist: without it a resume drops a pane whose PTY is gone as a stale save, and a cold restore would boot every reaped Tool of every hidden Workspace at once.

The ladder has no retype (decided 2026-10-03, PR #961 review): no shipped Tool needs one — `readRehydrateParam` answers null for a bad value, and `builtin:folder` skips paths it no longer has — and a draft that retyped misfired: a user's Ctrl+C during startup (exit 130) relaunched the Tool, and a Tool whose args fail printed its error twice.

The stop silences the run's command-exit watch first. Observed in the innerdogfood harness (2026-10-03): a folder viewer launched while engaged had its exit seen, so the reap's Ctrl+C rang `COMMAND_EXIT` while it sat Doored, and the rehydrate carried that ring back as a TODO; a push or spoken alarm would have announced the host's own housekeeping.

The stop commits at the interrupt (decided 2026-10-21, PR #1286 review). By the time the grace ends the run has usually exited, so skipping the kill restores nothing: it lapses the host hold, turns the Surface into a plain terminal, and drops the payload just captured, where finishing leaves a Tool that rehydrates from it. The window is a few seconds on a Tool already out of sight for the idle threshold.

A taken-over Tool is excluded because `dehydrate: true` vouches for the Tool, never for a shell it did not start (decided 2026-11-09). A reap keeps scrollback, title, and cwd and starts a fresh shell, lossless only when the host spawned that shell for the Tool. After a take-over the PTY is the user's own shell: killing it sends its background jobs SIGHUP, drops its exported variables, virtualenv, agents, directory stack, and unsaved history, and breaks Take-over's promise that quitting the Tool returns the user to their prompt. Stopping only the Tool with Ctrl+C and keeping the shell was considered and not built: it changes the stop sequence for one placement to save an idle viewer's memory. The mark is saved, so a resume onto the same shell keeps it (a webview reload otherwise made the Tool reapable again), and dropped wherever a restore spawns a fresh PTY: a cold restore, a Reopen.

A preview slot is excluded because its retarget interrupts and retypes in place (Preview slot), which a Session with no shell cannot take. A Tool with an aux terminal keeps a second shell alive anyway, and killing the parent would orphan it.

## Naming

A name read from a browser or terminal passes through whatever those show mid-switch: the dev-server chip that named serving Tools went chip, bare address, chip on every preview retarget (`docs/specs/layout.rationale.md` → Pane header, 2026-09-29). The dedupe key is what tells two Surfaces of one Tool apart, so its elements beyond the name are what the name adds; an absolute path's last component is usually the checkout or file it scopes to.

## CLI

Routing `dor tool` to a native editor on one host would change its result from a Surface handle to a host-specific side effect. Native file opening remains a separate operation.

## Opening local files

The supported VS Code host floor runs Node 20 (2026-10), which lacks native glob matching; `docs/specs/vscode.md` records the pinned runtime floor. Bundled picomatch keeps association behavior the same across hosts. Patterns with separators test both the CWD-relative and canonical absolute path: files above the CWD otherwise start with `../` and can miss patterns intended to cover an absolute directory. Canonicalization also gives symlink aliases one matching identity. Canonicalizing only the target mixed physical and logical paths under a symlinked CWD, so relative slash patterns missed files inside that directory. An absolute target can still be opened after its caller's CWD disappears; matching falls back to the supplied directory in that case.

## Folders

Directories match through a name suffix rather than a new rule field, so folder rules share the ordered `open` list and picomatch syntax. The suffix alone would let `*` or `**` file rules capture directories, and a regular file literally named `x.📁` capture a folder rule; making suffixed patterns and directories match only each other closes both.

## Preview slot

Customizable viewers are the point of `dor open`, so previews trade speed for flexibility. A design considered on 2026-09-28 previewed inside one long-lived built-in viewer with a folder-scoped grant: every selection was an in-page navigation, but user Tools never saw a preview. Retargeting the slot instead costs an interrupt, a process start, and a port scan for a serving Tool, which its `serve` announcement now starts at once ([Serving](#serving)); terminal-only viewers skip the scan. A rule's `preview` handler and the speed item in scope **open-folder** narrow that cost without bypassing the open rules.

Measured in the innerdogfood harness (Chromium, macOS, 2026-09-28), a built-in viewer retarget took 255–285 ms from issuing the click to the new document's `load`, about 100 ms of it the automation round trip. That left retarget without restart, the remaining speed item, unbuilt.

Most slot occupants are viewers scrolled with the keyboard (`less`, `glow`), so pinning on keyboard input would pin nearly every preview. Editors report `OSC 367 state`; one that does not loses unsaved work on the next selection.

Splitting the pinned pane keeps a double-clicked file visible, the intent of the gesture. Minimizing it to a Door, the closer analogue of a VS Code tab left behind the preview, was rejected for that reason. Without latest-wins supersession, the Tool launch queue would run one restart per click in order.

`less` without `-K`, vim, nvim, and hx ignore Ctrl+C. Waiting out the 15s prompt timeout for one held the serial Tool queue on every click after the first, then failed, and a terminal link then fell back to its dialog. Considered on 2026-09-28: signalling the foreground process group with SIGTERM needs new plumbing in every host's PTY owner and has no Windows equivalent; typing `q` risks inserting it into an editor's buffer; killing the Session could lose editor state. Keeping the slot as it stands costs a pane, and its occupant never agreed to exit.

At the 1s mark an ignored Ctrl+C looks the same as a slow exit: a serving Tool's shutdown work, or a prompt hook that reports late, such as a git-status prompt in a large repository (reasoned 2026-09-28). Watching for that late prompt off the queue gives a kept pane its content back, and a marked slot its viewer, without holding the queue past the 1s; 15s is the prompt timeout the interrupt waited before the grace existed. A Surface typed into since the interrupt is the user's again, and a retyped command would land in their line.

cmd runs a built-in Tool through `dor.cmd`, a batch file, so a Ctrl+C there can stop at "Terminate batch job (Y/N)?", which no prompt follows (reasoned 2026-12). A host-created cmd Surface is therefore respawned rather than interrupted: the hosts stop the generation a spawn displaces, and the Session's id, terminal, and history survive, which opening beside it lost (decided 2026-12). A takeover's shell is the user's own, holding their history and state, so it is never replaced.

Supersession stops once a retarget has typed its command. A newer preview interrupting a line the shell has not yet reported could send its Ctrl+C before the shell reads that line, and its own command would then be typed into the old command's input (reasoned 2026-09-28, not reproduced). The wait it keeps is the command's startup report, normally milliseconds.

## Switching the slot

Observed live in the innerdogfood harness (2026-09-28), a retarget without a hold went: the old browser retired at once, the pane flipped to its terminal face (`^C`, a prompt, the typed command), the new frame appeared as a white blank, then the new document painted, while the header label passed through the terminal's derived titles and the dev-server chip came and went.

## Terminal links

xterm.js 6.1.0-beta.304 activates a link on every `mouseup` whose press began on that link, passing the `mouseup`. A two-press double-click sent to Chromium over CDP activated with `detail` 1, then 2 (2026-09-28). `agent-browser dblclick` sends a single press with click count 2, so it activates once and cannot probe this. A triple-click's third activation would be another `dor open`, starting an unkeyed Tool twice.

The display-text rule replaces the dialog's consent for a file that only shows: the path the click opens is the text clicked. Output that can run `dor open` gains nothing from a link. Output that cannot, such as a remote shell over ssh, names its own host only by choice, as `ls --hyperlink` does: an empty host claims this machine, and the text can name any path. The host check therefore does not bound remote output, so a page that runs its own script asks as a document link's does. Asking of the resolved target keeps a symlink from answering for its name and lets a user's inert handler skip the question. OSC 7 locality (`isRemoteFileHost` in `lib/src/lib/terminal-state.ts`) differs: it treats every named host as remote, this machine's name included, while a link naming this machine opens, since `ls --hyperlink` names the local host too.

## Take-over

An accepted takeover has already answered the CLI and promised its placement. Switching Workspaces while the shell returns to its prompt changes presentation without changing ownership of that shell; abandoning the launch then silently loses a successful request. Initial visibility still distinguishes a human's invocation from background placement, while the post-prompt checks protect the live Session and Workspace.

**Why the gate is conservative in the split direction.** Every condition can be read wrong in two directions, and the two costs are nowhere near equal. Declining a take-over that should have happened costs a pane the user closes — the tool still runs, in the placement `dor tool` has always used. Taking over a pane that should have split types a command into a shell that belongs to something else: an agent's session, a line with work queued behind `dor`, a directory the tool was not asked to run in. So each condition is written to fail closed, and quoting is not unpicked — a line carrying `&&` inside quotes splits rather than being parsed for whether that `&&` is real.

**Why the naked test is worth having at all, given `dor send`.** It answers "did a human ask for this *here*", not "is this trustworthy". The discrimination it actually makes is placement: an agent's `dor tool` runs under the agent's own command line, so the pane reports `claude` (or `bash script.sh`) and never matches — which is the whole point, since an agent's tool must not commandeer the pane the human is watching the agent in. Trust is a separate gate with a separate ceremony, and it is the one that carries the security weight.

## Persistence and hosts

A Tool may take over a PowerShell Session even while the selected default is Bash, and the selected default may change before restart. Its already-quoted command string cannot safely move between those shells. Retaining resolved argv preserves literal filenames and lets cold restore quote for its actual shell without retaining an obsolete shell executable.

The launch record is its own field because no existing one equals it in every case. A preview retarget and a document navigation keep the leaf's `cwd`, so the slot's directory stays its first launch's; a cold restore from pane rows takes `cwd` from the PTY probe or, failing that, the shell's OSC 7 report, which the Tool controls; and an OSC 367 `open` or a terminal link sends the shell-reported directory as its `cwd`. Those opens name a file the page or the output chose, so their argv and target are withheld from the improve prompt too.

A derived URL or browser daemon binding belongs to one execution. Reusing it after cold restore can connect a Tool to another process that obtained the old port. The saved command and declaration metadata are sufficient to start again and discover the new endpoint.

A Workspace transfer carries the live browser binding separately from its durable record. The arrival record can reach disk while the windows coordinate, whereas the content channel stays in memory; reusing the saved-record projection alone would reopen a Tool browser and lose its current page state. Pending approvals and unfinished browser startup still own asynchronous work in the source window, so the move waits for the user to resolve the approval or retry after startup.

A keyed slot persists its key in `previewSlot` rather than in `preview`: a build without keys validates a persisted `preview` as `true` alone (`isPersistedToolMetadataShape` in `lib/src/lib/session-types.ts`) and would reject the row for a string there, but it ignores an unknown field, and it reads a leaf's `toolPreview` as a slot only when it is `true`, so a keyed slot restores there as a pinned Tool (read 2026-12).

## OSC 367

Every wire limit counts UTF-8 bytes because a host written in Rust or Go measures bytes or code points, never JavaScript's UTF-16 units, and would disagree with a JavaScript host on any text outside ASCII (decided 2026-12).

`trusted` is separate from `place` because whether to ask depends on where the path came from, not where it opens (decided 2026-12). A folder view's click names a file the user chose and saw by name; a Markdown link names whatever the document's author wrote, under any link text, `..` included. The host has no way to tell the two apart, so the Tool says which, and a Tool that lies gains nothing it lacked: its own code already runs as the user, and its page can show any content it likes. The claim travels as bytes on the Tool's terminal, though, where anything the Tool prints (a file it echoes, a child's output) can carry it, so since 2026-12 it stands only for a file inside the folder the Tool shows, the one place a page lists files to pick from. A proof from the page itself would need the Tool protocol to carry one.

JSON escaping can double the source length of a valid path, so a field within its own bound can still exceed the serialized payload cap of the host. C1 OSC and ST are literal JSON characters, unlike escaped C0 controls; allowing them in a serve path inserts terminal framing into the emitted sequence.

Every message carries its run's key since 2026-12. Before, the host admitted an `open` only after a start that followed its own `launch` write, a latch on terminal boundaries. Terminal output is a channel anything in the pane can write to, and the latch had to trust it: output written between the host's write and the shell's report of the start could take the run, a nested integrated shell or a printed prompt ended it early, a replay could not tell a Tool's report from a printed copy, and every guard against those grew the parse. A key only the run holds needs no reading of boundaries to authorize, only to retire.

- The key travels in the environment of the Tool's whole command, so every process that command starts holds it (a pipeline's other stages, a setup step before the Tool), and returns on the terminal, where the host already reads. A Tool writes it to `/dev/tty` so a pipe or a log of its output never holds it.
- The owner strips every OSC 367 before anything stores output, so no scrollback, replay, or remote Client holds a whole message, and a replayed message has nothing to act on. A message another writer cuts short leaves its key in the output (accepted 2026-12): what reads a pane's output can already read and type into the pane. A replay carries the owner's last reports instead, `dehydrate` and all: they were heard under the run's key, which a replayed byte never was.
- The launch line carries a one-time id rather than the key, so the key never appears in the terminal, scrollback, or shell history; the id is spent once redeemed, and redeeming needs the control socket's token. The line sets the key in the pane's own shell, then runs the command as typed, so aliases, functions, pipelines, shell state, and PowerShell cmdlets and scripts work as at the prompt (decided 2026-12). A wrapper running the command under a second shell kept the key out of the typing shell, but lost what only the interactive shell defines and needed a quoting grammar per shell. The key therefore stays in the shell until its prompt unsets it, and `set -x` prints it (accepted 2026-12: the terminal's only reader is the user); the owner's retirement, not the unset, is what makes it dead. fish ships no Dormouse integration script, so its spawn adds only a prompt handler that unsets it. bash with history off reports `$BASH_COMMAND`, a line's first simple command, which is the key's statement; the owner reads it as the command it minted that launch for, which a window's own memory of its typed launches never reached where reports are parsed (found 2026-12). Skipping the statement in bash's DEBUG trap left the trap armed through the statement's own substitution, which under `set -T` ran the trap and wrote OSC 633 records into the key (found 2026-12). The line lands in shell history like any typed line (accepted 2026-12): recalling it fails its spent id and runs the command without a key.
- A redemption trusts the `surfaceId` its control-socket request claims (accepted 2026-12): anything holding the socket's token can already type into that Session, so checking the caller's process would add machinery without a boundary.
- Nushell, Elvish, and tcsh reject `export X="$(…)"` as they parse the line, so the command after it never runs either (read from the code and their syntax, not run; #2193). Typing the command bare there would run it without a key, so the Tool's messages would be ignored and it would never show a page. Unsupported instead, by decision (2026-12).
- A key redeemed ahead of its run's start reading is kept through that start, which begins the run at the redemption, so its reports survive a start PowerShell without PSReadLine reports at the next prompt together with its finish; any later start, or a prompt, retires it, so a key cannot outlive its run even when the finish is lost. A launch minted at a prompt and still unredeemed at the next prompt's start was abandoned (the line was cleared, or the shell rejected it), so it is spent there; one minted between a finish and its prompt survives that one prompt.
- cmd reports no boundaries, so the owner cannot retire a cmd run's key at its finish: it retires at the Session's next mint or its PTY's exit (accepted 2026-12), and the line clears the variable after the command, which a Ctrl+C ending the line skips. cmd is keyed anyway because a bare launch left every message of a Tool there unheard. Its line sets the key with `for /f` in a block of its own, since a `do` body runs to the end of the line: the command follows outside any block, where a `)` it holds ends none, and the loop variable `%k` cannot pair with a `%` of the command's into a defined name.
- The hold limit is four times the largest valid message, so a valid message split across reads is always held whole, while output that never ends an OSC 367 cannot grow the owner's memory.

A Tool reads the parameter from its first page request alone because no host can promise one load: a second host may keep the parameter in the URL it remembers, and even this one loads twice where React mounts a view twice. The built-ins move the state into their server's memory on that request, so whichever load survives reads it from the server. Whoever makes that request writes the parameter, so the Tool treats it as input, never as its own word.

## Closing unsaved Tools

The host's save request replaced "save it in its own view" for every Tool but the built-in editors (decided 2026-11). The iframe save channel reaches only a frame Dormouse connected, so it was a privilege of the built-ins, and no `*-screencast` renderer has a frame to post to. An HTTP request to the Tool's own server works under any renderer and asks nothing of a Tool that does not announce `save`. Alternatives considered:

- Writing a save request to the Tool's terminal: nothing reads it, since a Tool's UI is its page and most never read stdin, and a host write into PTY input is what `docs/specs/security-local.md` → `S124` confines to its answer families, because a shell with no reader stages it as a command line.
- Sending it from the webview: the page would need CORS from the Tool, and the webview cannot see the process tree, so it could not check that the port is still the Tool's.

The built-in editors answer the request too (2026-11), the website playground in the window and a phone's frame through its viewer, so the iframe save channel, a privilege only a built-in frame had, was retired: it kept the built-ins on a path no `*-screencast` renderer, unmounted Door, or native webview pane can take, and hid gaps in the one every Tool has.

The request goes to the loopback address the Tool's own listener holds, from the host's scan, never a fixed `127.0.0.1` or `localhost`: a Tool bound only on `::1` while another process holds `127.0.0.1` on the same port would otherwise hand that process the token, the reason framing never substitutes `localhost` either.

Windows and a NAT-mode WSL distro can have different listeners at the same loopback address and port. A WSL scan alone cannot identify the recipient of a Windows POST.

The host goes by a Tool's last dirty report and never asks the Tool before acting on it. An edit followed at once by another selection or Back can reach the Tool as an interrupt before its `state` OSC reaches the host, a window the retired iframe save channel closed inside an iframe. Measured in the dev harness on macOS, 2026-11: the OSC report trailed the retired channel's message by 4–6 ms, while asking the Tool's server first cost about 70 ms of `ps` + `lsof` per action, uncached (about 600 ms on Windows), on every close and preview switch. A 70 ms tax on each action does not pay for closing a 5 ms window, and the ask would have been a `serve` field to keep.

The reply's `dirty` is recorded at once because the Tool's `OSC 367 state` report travels the PTY stream, which can arrive after the HTTP reply; the "no newer edits" check would then read the stale `true` and refuse a save that succeeded. The streams can also arrive in reverse order. A further dirty report can describe an edit made after the write, even when it repeats the previous dirty bit.

## Run end

A retained designation outlived its purpose (2026-10-03): `dor o` took over a plain terminal, the viewer exited, and the pane looked and behaved like an ordinary shell, yet its Terminal Context, still in Tool mode, showed the pane's own terminal. Claude, then `ls`, appeared live in what read as the aux terminal slot, with no Reset or Promote and the "Tool terminal" label hidden below 48rem. The app log showed no aux terminal PTY spawned all afternoon until the user moved to a fresh pane.

Ned chose an end on command exit over an end on the next different command (2026-10-03): an exited Tool has nothing left to present, and the host's own interrupts need one hold anyway to keep them from ringing, so the same hold exempts them here.

Kill stays Kill so it keeps coordinating with the deferred-kill restore window; Break is the separate gesture. Break asks for the kill confirmation's letter, since an accidental Break has no rejoin (Ned, 2026-10-03). Break splits into parts rather than stopping the run, because what users reach for is the page's browser chrome and renderer (a Storybook renderer swap, Back), which a plain browser Surface already has; Tool headers keep no navigation ([Pane header](layout.rationale.md)).

## Keyed preview slots

Decided 2026-12, for pridm's review queue: a Tool pane stays one terminal and one browser, so each pinned pull request runs its own process, and a preview switches by retargeting as files do. Views of one running Tool, which would have made a switch a page load, were rejected for that reason. Every request that names no key keeps the slot it had, so no existing caller changes.

A key is a string the requester names, not a slot owned by the requesting Surface. A pull request shown in the queue's slot retargets that same slot for Previous and Next, which only a shared name allows. An owned slot also needed rules for its owner closing, moving Workspace, or running another Tool. A Tool that wants an owned slot names its own Surface id (`DORMOUSE_SURFACE_ID`).

Keys are not namespaced by Tool, and a key grants nothing: any Tool can already retarget the unkeyed slot, so a collision only shares a preview pane.

The unkeyed slot's own Session pins it rather than retarget it, so a folder viewer shown in the slot keeps showing the folder, and the `dor` its page ran, awaiting the answer, is not killed by the interrupt. A keyed slot's own preview means replace me, which the pin would defeat. Answering first is what makes the retarget safe: the reply is the last thing the asking `dor` needs, and the dispatcher forgets a request once answered, so the hang-up the interrupt causes cancels nothing (`dispatchDorControlRequest` in `lib/src/lib/platform/dor-control-dispatch.ts`, read 2026-12). The cost is a reply that can be wrong: a slot kept or superseded after the answer leaves the caller told `retargeted`, but that caller is the run being replaced, and nobody reads its output. Waiting for the typed line, as other retargets do, would have the interrupt kill the waiting `dor` first, and the retarget with it, since the preview's ticket follows the request's cancellation.
