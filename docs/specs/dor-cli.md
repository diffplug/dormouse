# Dor CLI

> - See `docs/specs/glossary.md` for canonical Surface / Session / Pane vocabulary. A Surface is `dor`'s user-facing handle; Pane stays layout vocabulary, out of the public target grammar.
> - Owns the bundled CLI: staging, the PTY env contract, external-binary spawning, control plumbing, handles, the shipped command set, and the bundled agent skill. **The CLI is the public API; any socket under it is private host plumbing.**
> - Defers to `docs/specs/dor-browser.md` for what a browser Surface renders, to `docs/specs/alert.md` for `dor await`'s wake conditions, and to the generated help (`dor/test/snapshots/help/`, pinned exhaustive by `dor/test/cli-help.test.mjs`) for command names, syntax, flags, defaults, output shapes, and `await`'s exit codes. Evidence: [dor-cli.rationale.md](dor-cli.rationale.md).

## Bundling And PATH

**`dor` must work without `npm i -g`.** Both hosts stage `dor` (`scripts/stage-dor-cli.mjs`) before build and prepend its `bin` directory to every spawned PTY's `PATH`.

**Both launchers must set `ELECTRON_RUN_AS_NODE=1` themselves** before `exec "$DORMOUSE_NODE" "$DORMOUSE_CLI_JS"`, or under VS Code `dor` silently does nothing and **exits 0** (rationale). **Dormouse-launched terminals must rely on injected env, never on a globally installed Node**; each launcher's `PATH`-`node` fallback is for developer/manual use. **Both launchers must return the CLI's exit status** (`dor/test/launcher.test.mjs`, including `dor.cmd` on Windows). **`dor.cmd` must give its shell the prompt back after a Ctrl+C stops the CLI**, never stop at cmd's "Terminate batch job (Y/N)?": the host's in-place retarget and navigation wait for that prompt (`docs/specs/dor-tool.md` → Run end; `standalone/sidecar/shell-conformance.test.js`).

**Must supply the current directory as `PWD` from the Windows launcher**, replacing stale inherited values.

Public PTY env:

- `DORMOUSE_NODE` — Node runtime the launcher execs; `process.execPath` under VS Code; standalone on Windows: `docs/specs/standalone.md` -> "Windows node subsystem".
- `DORMOUSE_CLI_JS` — absolute path to staged `dist/dor.js`.
- `DORMOUSE_SURFACE_ID` — stable invoking Session/surface id.
- `DORMOUSE_HOST` — hosting app kind: `vscode` or `standalone`.
- `DORMOUSE_HOST_WORKSPACE` — VS Code only: the loaded on-disk `.code-workspace` file, else the first workspace folder (an untitled workspace has no file and falls through). Unset under standalone and for an empty VS Code window.
- `DORMOUSE_CONTROL_SOCKET` and `DORMOUSE_CONTROL_TOKEN` — private control endpoint credentials, **set together or not at all**. The token is a CSPRNG value (`docs/specs/security-local.md` → "The dor control socket").

The CLI also reads `DORMOUSE_AGENT_BROWSER_BIN` and `DORMOUSE_PLAYWRIGHT_BIN`, the user's own binary overrides that no host sets (`docs/specs/dor-browser.md`). **An empty override must read as unset**, in `dor` and the hosts alike.

**`DORMOUSE_CLI_BIN` is host-internal spawn configuration, never terminal-facing:** `pty-core` prepends its value to the child's `PATH`, then deletes it (with `DORMOUSE_SHELL_INTEGRATION_DIR`) from the child env. **Must delete the sidecar's storage roots, `DORMOUSE_STATE_DIR` and `DORMOUSE_RECOVERY_DIR`, from the child env too**, so a dev server run in a pane never writes into the running app's state.

**On Windows, `DORMOUSE_CLI_BIN` and `DORMOUSE_CLI_JS` must be plain paths, never `\\?\` verbatim paths** — cmd.exe cannot execute `dor.cmd` through one, and Tauri's `resource_dir()` hands out a verbatim prefix (rationale).

**`dor.cmd` (and any `.cmd`/`.bat`) must be checked out with CRLF** — cmd.exe misparses LF-only batch files (rationale), and staging copies bytes verbatim. `.gitattributes` pins it (`*.cmd text eol=crlf`; the POSIX launcher `eol=lf`).

**Must keep `dor/src/cli-core.ts`, its command modules, and the other browser-shared CLI modules free of Node runtime dependencies**, even though the CLI package uses Node types: Node reaches the CLI only through the `CliHost` that `dor/src/node-host.ts` supplies, which the website playground replaces. `dor/test/browser-shared.test.mjs` bundles their dependency graphs for the browser. (rationale)

### Git Bash PATH survival

**On Windows the `PATH` prepend must survive Git Bash / MSYS login:** the PTY core strips `ORIGINAL_PATH` from the child env on win32, so a login shell cannot rebuild a pre-prepend `PATH` from it (rationale). No-op for cmd.exe / PowerShell, which never read it.

**Must convert MSYS drive paths to native Windows paths before sending a caller cwd.**

**Must compare discovery and reuse cwds with the same normalization:** MSYS drive paths (including bare drive roots), Windows slash direction, and drive-letter case are equivalent; case and spaces in directory names remain significant. Missing cwds never match.

Source of truth: `scripts/stage-dor-cli.mjs`, `dor/bin/dor`, `dor/bin/dor.cmd`, `paneEnvironment` in `standalone/sidecar/pty-core.js`, `callerWorkingDirectory` in `dor/src/commands/shared.ts`, `cwdPathsEqual` in `dor/src/commands/cwd.ts`.

### WSL interop

**Must forward through `WSLENV` each variable the CLI reads that a Windows pane has, never an unset one but `DOR_TOOL_KEY`**, keeping unrelated user entries; a Tool's launch line sets that one in the distro for a built-in Tool's Windows runtime. (rationale)

- **Must run the bundled Windows runtime from WSL**, translating only its executable path; script and pipe paths stay opaque. Requires WSL's Windows interop.
- **Must translate the caller's `PWD` back to Windows for the CLI only**, never for other Windows programs, and forward its distro name.
- **Must run `dor agent-browser` / `dor playwright`'s provider CLI on Windows**, where its browser reaches the caller's dev server over WSL's localhost forwarding. **Must translate an absolute Linux path in a provider's path positions** (its path verbs' arguments and path options' values) **when its directory exists, and Windows paths in those verbs' output back**; other arguments cross unchanged (rationale).

Source of truth: `WSL_CLI_ENV` in `standalone/sidecar/pty-core.js`, `dor/bin/dor`, `dor/src/commands/wsl-paths.ts`.

## Spawning External Binaries

**Every spawn of an external/user-installed binary must go through `spawnAndCapture` from `dor-lib-common`, never raw `node:child_process` `spawn`**; `spawnAndCapture` owns the Windows recipe (rationale).

**Must leave Windows shim quoting to `spawnAndCapture`.** Forwarded argv can contain literal percent expressions; never interpolate them into an independently constructed shell command. (rationale)

- **Must spawn the `PATH`-resolved absolute path for `dor agent-browser`, `dor playwright` and both browser hosts. Never search the cwd implicitly.** (rationale)
- **Must preserve the first executable in `PATH` order across launcher upgrades.** On Windows try a dotted name as written first, then follow `PATHEXT` in order, falling back to `.EXE;.CMD;.BAT;.COM` when unset or empty (rationale).
- **Must resolve only to an absolute path**: a relative `PATH` entry is skipped, and a relative explicit path (one with a separator) is a missing install.
- **A bare name the walk cannot resolve is a missing install, reported before the spawn** — including when there is no `PATH` to search at all, since the spawn's own fallback is the bare name.

**`spawnAndCapture` never throws:** a spawn-level failure resolves as `{ ok: false, error }`, including synchronous argv-validation errors.

**Must decode stdout/stderr as continuous UTF-8 streams**, retaining partial characters across pipe chunks (rationale).

**Must release captured stdout/stderr pipes when the result settles**, including the exit-grace fallback, without terminating descendants (rationale).

**Must skip launch for an already aborted signal** and return `ABORT_ERR`. **An optional `timeoutMs` must kill the child and resolve `{ ok: false }` with `SPAWN_TIMEOUT_CODE`** (`ETIMEDOUT`), without waiting for the kill; an aborted `signal` likewise, with `ABORT_ERR`. **On Windows it must end the whole tree**, since a `.cmd` shim's child is `cmd.exe` and the real CLI is its descendant.

**Must run a `.cmd`/`.bat` shim's own target, never `cmd.exe`, in a UNC cwd** (a WSL caller's), since `cmd.exe` falls back to `%SystemRoot%` there; a shim of no known shape keeps `cmd.exe`.

Source of truth: `dor-lib-common/src/spawn.ts`, `dor-lib-common/src/resolve-binary.ts`, `cmdShimTarget` in `dor-lib-common/src/cmd-shim.ts`.

## Host Plumbing

The control channel carries every Surface verb — `send` keystrokes in, `read` screen and scrollback out, `kill` — and `dor app` from `dor` to the Wall. The control server runs in the sidecar (Standalone) or `pty-host.js` (VS Code):

```mermaid
sequenceDiagram
  participant D as dor
  participant S as control server
  participant H as Rust / extension host
  participant A as TauriAdapter / VSCodeAdapter
  participant W as Wall handler
  D->>S: request line, dor-* requestId
  S->>H: dor:controlRequest
  H->>A: to the routed window / owning webview
  A->>W: dormouse:control-request + AbortSignal
  W-->>A: respond
  A-->>H: dor_control_response / dor:controlResponse
  H-->>S: dor:controlResponse
  S-->>D: response
  opt socket closes, or server reaper fires
    S-->>D: timeout error (reaper only)
    S->>H: dor:controlCancel {requestId}
    alt Standalone
      H->>A: the window that took the request
    else VS Code
      H->>A: broadcast to every webview
    end
    A->>W: signal aborts
  end
```

### Standalone

Rust starts the Node sidecar with `DORMOUSE_HOST`, `DORMOUSE_NODE`, `DORMOUSE_CLI_BIN`, `DORMOUSE_CLI_JS`, and `DORMOUSE_CONTROL_TOKEN`; the shared PTY core then prepends `DORMOUSE_CLI_BIN` and sets `DORMOUSE_SURFACE_ID` per PTY. **Rust must not set `DORMOUSE_CONTROL_SOCKET`:** the sidecar picks the path itself and restores both control variables to the env `pty-core` merges into every shell only once the socket is bound, holding stdin commands until then so no PTY spawns with the channel's fate undecided.

Routing precedence, the refusal for a Surface no window owns, and a cancel following its own request belong to `docs/specs/standalone.md` -> "Routing"; a target the registry cannot place, to `docs/specs/standalone.md` -> "Workspace registry".

### VS Code

The extension host computes the staged paths under `context.extensionPath/dor-cli`, forks `pty-host.js`, and sends the same dor env on each PTY spawn. **`getDorRuntimeEnv` must omit both control variables:** the token reaches `pty-host.js` through the fork env alone, and the host folds it with a bound socket path onto each spawn's env itself. Its `ready` message is held until the channel settles, so no spawn can race the bind.

One extension host can hold multiple Dormouse webviews, so the request carries `DORMOUSE_SURFACE_ID` and `message-router.ts` routes it to the webview that owns that surface. **A named surface no active webview owns must fail** rather than fall back to a sibling; a request with no surface id goes to the first active router.

### Control-channel security

`docs/specs/security-local.md` → "The dor control socket" owns the control server's path, directory, token, handshake, and lost-bind rules.

### Deadlines And Cancellation

**Every valid request must preserve `host ceiling < client socket < server reaper`**, except a `surface.tool` queued behind others. The client sends its own `timeoutMs` as a hint and the server reaps 10s above it. `dor send`'s delivery deadline is 24h; `dor await`'s host ceiling is at most 24h (`--timeout` takes 1–86400 whole seconds, the host's `MAX_AWAIT_TIMEOUT_MS`) and its socket deadline 5s later, so the server accepts hints up to 24h + 5s; an absent or nonsense hint (non-finite, ≤ 0, or above that) falls back to 65s, which clears the longest fixed client deadline (`dor ensure --restart` at 60s).

**Must answer a malformed control request with an error before forwarding it, and keep serving later connections** (`standalone/sidecar/dor-control-server.test.js`).

**Some requests outlive their client.** Standalone routes their cancel by request id; VS Code broadcasts it, since only the webview holding that id has anything to abort. **The control server must refuse, before forwarding, a request id other than `dor-` and 1–128 of `[A-Za-z0-9_-]`, or one already in flight**: answers and cancels find their request by id, and Rust's own invoke ids are `req-*`. **A handler that parks must release whatever it armed when the signal fires**, and **the webview must drop its late answer, even once a new request reuses the id**.

**Must cancel `ensure`'s polling when the client disconnects**: before an interrupted command returns to its prompt it prevents the relaunch; before its command is typed it closes the temporary Surface (`lib/src/components/Wall.test.tsx`).

**`ensure --restart` must refuse, interrupting nothing, when the matched Surface's process directory differs from `--cwd`**: the command line and directory it matched on are the shell's reports. The host compares the two canonically (the `runsIn` terminal context operation), since the process directory is physical and `--cwd` may pass through a link. Where the host cannot read a process directory (Windows), the reports alone decide (`docs/specs/security.md` -> "What is not defended").

**Must exclude Surfaces with a Wall closure in progress from reuse.**

Source of truth: `standalone/sidecar/dor-control-server.js`, `dor/src/control-client.ts`, `lib/src/lib/platform/dor-control-dispatch.ts`.

## Handle Model

`Window ⊃ Workspace ⊃ Pane ⊃ Surface` (`docs/specs/glossary.md`). **Must use Surface handles for Surface verbs and container refs for container verbs.** `dor move` takes a destination Workspace, while `--workspace <ref>` scopes the source ([dor workspace](#dor-workspace)). Cross-window request routing follows [Standalone](#standalone).

Invariants:

- **A Surface's handle is its id, `surface:<n>`** (a fallback `surface:<uuid>`), the one spelling `DORMOUSE_SURFACE_ID`, `--json`, and text output all carry; unique across its host (`docs/specs/transport.md` → "Surface ids"). Layout churn, render swaps, aux terminal promotion, and moves between Workspaces or Windows leave it unchanged. **An id naming a killed Surface must fail; numbers are never reused.** `surface:focused` selects the focused Surface in the current Workspace; `surface:self` the invoking Surface from `DORMOUSE_SURFACE_ID`. An omitted target falls back to the caller, then to the focused Surface. Aux terminal callers follow [Aux callers and targets](#aux-callers-and-targets).
- **Must route a moved caller by its id**: unscoped `ensure` searches the destination and may duplicate work left behind.
- Surface targets also accept `title:<exact display title>`; titles drift, so automation should prefer ids. Action commands (`read`, `send`, `await`, `kill`, `set`, `dor agent-browser --surface`) resolve against listed Surfaces, **minimized ones included**; `split` and `ensure --from` resolve their *reference* the same way, so minimized peers participate in ambiguity checks. Browser placement commands (`iframe`, `webview`, browser creation) resolve against visible Surfaces. **If multiple Surfaces in the relevant scope match, the command fails and lists the matching ids.**
- **Must refuse every other Surface target** — a bare number, `pane:N`, `surface-N`, a bare string — naming the `surface:N` form; in the verbs `docs/specs/chat.md` -> "Handles in Surface verbs" lists, a chat handle is resolved first. Pane refs stay reserved for future layout-only commands.
- **Must distinguish Workspace ids from exact names by prefix:** `workspace:<id>` selects only an id; `workspace-name:<name>` selects only a name, including numeric names. Names are literal and untrimmed (rationale). An ambiguous name lists its candidates. **Never accept a bare Workspace or Window reference or fall back from id to name.** Workspace ids are registry-minted (`docs/specs/standalone.md` → "Workspace registry"), or page-counted from `workspace:1`; reordering and moves preserve them. A Window is `window:<label>` (`window:main`, `window:ws-2`, or `window:1` on a single-Window host). A Surface id alone never identifies a Workspace. `parseWorkspaceRef` in `dor/src/protocol.ts` owns the CLI, renderer, and VS Code grammar; Rust’s `parse_target` in `standalone/src-tauri/src/workspaces.rs` implements it separately, checked against the shared `dor/test/reference-cases.json` cases.
- **One Wall answers each request**, in the figure's order below; `dor list --all` fans out to every Wall, and **a Surface target named by id routes to the Workspace holding it**, Window-wide. **A Wall not yet registered — the active Workspace's or a resolved `--workspace`'s — answers `workspace '<id>' is still mounting` after a bounded retry**, never the unknown-Workspace refusal nor the caller's deadline (`docs/specs/dor-browser.md` → "Managed identity"). **Every request is answered, including a container ref of the wrong type and a handler that throws** — an unanswered one blocks its caller to the deadline. A Workspace being closed refuses the Surface-creating verbs (`docs/specs/layout.md` → "Workspaces"). **Every other Surface target resolves within the answering Workspace**, so a `dor split` from a background Workspace lands beside its caller, and **a caller the answering Workspace does not hold is dropped by the router**, leaving that Workspace's focused Surface as the fallback rather than a failure — what gives `--workspace` a reference to place against. Cross-window duplicate ids follow `docs/specs/vscode.md` → "Peer surfaces across windows".

```mermaid
flowchart TD
  R[request] --> AT{app.*, tool.* or window.*?}
  AT -- yes --> WIN[the Window answers]
  AT -- no --> BAD{malformed or aux terminal Surface reference, or another --window?}
  BAD -- yes --> REF[refuse]
  BAD -- no --> C{workspace verb, list --all?}
  C -- yes --> WIN
  C -- no --> WS{--workspace?}
  WS -- unresolved --> REF
  WS -- registered --> H[that Wall answers]
  WS -- unregistered --> P["retry, then refuse if still unmounted"]
  WS -- absent --> ST{id target held?}
  ST -- yes --> H
  ST -- no --> CA{caller or aux terminal source held?}
  CA -- yes --> H
  CA -- no, aux terminal --> P
  CA -- no --> AC{active Wall registered?}
  AC -- yes --> H
  AC -- no --> P
```

Source of truth: `dor/src/commands/shared.ts`, `parseWorkspaceRef` and `parseSurfaceTarget` in `dor/src/protocol.ts`, `resolveWorkspaceRef` in `lib/src/lib/workspace-store.ts`, and `resolveDorControlRoute` in `lib/src/components/wall/dor-control-router.ts`.

## Current Implemented Commands

**Must consume each declared valued option’s next argument literally**, including an empty string, a leading dash, `--help`, or `--`; `--option=value` is equivalent, including multiline values. **Must recognize help and the forwarding delimiter only outside consumed values.** Command-specific semantic validation still applies (rationale). **Must reject empty `--cwd` and intercepted browser option values.**

Implemented commands call private `surface.*` control methods, **enumerated once in `dor/src/protocol.ts`** so the emitting client and the dispatching webview cannot drift.

`surface.list` joins one Workspace's Surfaces — visible panes **plus minimized (doored)** ones, each tagged `view` — with terminal state, activity, and program status (`docs/specs/alert.md` → Program status) snapshots, and reports the answering Workspace's id and Window's `window:<label>`. **Its `scope: 'all'` spans every Workspace of the Window**, tagging each row with its Workspace; **one Workspace that cannot answer fails the whole listing** — including one whose Wall never registers, after the routing retry ([Handle Model](#handle-model)) — since a missing Workspace reads as one holding nothing. **Only the active Workspace's selection is `focused`** in such a listing.

**`surface.list` reports the answering Workspace's panes as `layout`, one layout expression**, the grammar [dor arrange](#dor-arrange) takes, printed from the live tree and its stored weights; Doors are not in it and zoom does not change it. With `scope: 'all'` each Workspace row carries its own. **Each paned or zoomed row carries a `size`**: a terminal-backed Surface's columns and rows, else its pane's body in CSS pixels; a Door has none. **Must report the size the committed layout settles at**, never an animation's or a grid not yet refit; a held terminal (`docs/specs/remote-api.md` → "Size authority: last-attach-wins") reports its grid. **A host that omits either must leave the listing working**, with no layout line.

**Port enumeration is opt-in** (`dor list --ports` / `--port`): the host scans each terminal Surface's process tree (`docs/specs/dor-browser.md` → Dev-Server Chip). **One listing costs one scan** (`PlatformAdapter.getOpenPortsMany`), `--all` included. A remote paired session reports none, and any error degrades to an empty list rather than failing the call. Source of truth: `attachSurfacePorts` in `lib/src/components/wall/surface-ports.ts`, `getOpenPortsForPids` in `standalone/sidecar/pty-core.js`.

**Must require `--` before `dor split`'s initial command.**

**`dor` forwards command tails as raw argv; the host quotes them** — `dor` cannot know the configured default shell, so tails after `--` travel as `command: string[]` and the host renders **one** command string, used for output, JSON responses, default `ensure` titles, and the launched command alike, picking its style with the same classifier clipboard/drop path escaping uses ([mouse-and-clipboard.md](mouse-and-clipboard.md) §8.6).

**Must quote for every parser a style covers**: `powershell` doubles each character that closes a PowerShell single-quoted string, `'` and U+2018–U+201B, and when an argument holds `"`, `&|<>^`, is empty, or has whitespace and a trailing `\`, pins `$PSNativeCommandArgumentPassing = 'Legacy'` for the command and passes such arguments MSVCRT-quoted, since the webview cannot tell 5.1's binding from pwsh 7.3+'s (rationale); `posix` steps each `'` and `\` outside its single quotes, so fish, classified `posix`, parses it too; `cmd` passes cmd's parser, then the program's MSVCRT argv split, caret-escaping every quote and operator of an argument holding `"` or `%` (rationale); in both styles a batch target's `%*` re-parse still breaks an argument holding `"`; a PowerShell command, not a program, receives each MSVCRT-quoted argument with its MSVCRT quotes; and a `%NAME%` naming a set variable in a cmd program path expands.

**Must keep the Windows-portable form literal in cmd, Windows PowerShell, and pwsh alike**: an argument is bare only when every character is Windows-safe, else double-quoted, and has no form when it carries `"`, U+201C–U+201E, a backtick, `%`, `!`, or a `$` not before `\`; a program needing quotes has none. **Must refuse empty arguments, quoted arguments ending in a backslash, and arguments containing `&`, `|`, `<`, `>`, or `^` without an ASCII space**, including when the destination is a native command or batch shim (rationale).

**Every public first-party command except the `dor agent-browser` and `dor playwright` passthrough accepts `--json`**, emitting a stable object with the same handles as its text output: **one key per id** (`id`, `surface_id`, `workspace_id`), never a second spelling of it. Text output is the primary interface, for agents as much as humans. **Must emit one JSON object on stdout for every first-party `--json` result, including failure**, retaining nonzero exit status and stderr diagnostics. Error codes come from `CliErrorCode` in `dor/src/commands/errors.ts`; they describe the failure category, never inferred from host message text. **`CONTROL_UNAVAILABLE` must mean no request frame reached a host** (no endpoint, a failed connect or handshake), so nothing ran; a failure after it is the command's. Help remains text, and a literal `--json` option value or forwarded argument never selects JSON mode. Any JSON mode under a native browser command belongs to its delegated CLI; `dor-embed-size` and `dor-diagnostics` own their JSON output.

**A command that operates on existing Surfaces takes them as required positional handles** (`read` / `send` / `await` / `kill`, one each; `set`, one or more); **a command that creates or places a Surface keeps `--from` as an optional *reference* Surface** (`split`, `ensure`, `iframe`, `webview`, browser creation). `--from` controls placement; `--surface` selects the browser operated on by [`dor agent-browser` and `dor playwright`](#browser-surface-addressing), whose positional space belongs to the provider's CLI. **Must reject browser `--from` with `--surface`**, and resolve a managed key in the Workspace selected by its placement reference before invoking the provider.

Where `stricli` cannot express a shape, a command may declare narrow, snapshot-tested help patches, never a general docs renderer. **Must resolve `o` to `open` before parsing both `dor o` and `dor help o`**; the takeover gate resolves the same alias through `canonicalDorVerb` in `dor/src/protocol.ts`. **Must accept only the full browser command names**, with no `ab` or `pw` compatibility aliases. Behavior help does not carry:

- `read` returns clean, ANSI-free rendered lines; **must reject a supplied line limit unless it is a positive integer counting rendered lines**.
- `kill` accepts browser Surfaces.
- `ensure` answers `created` only once it typed its command; an unintegrated shell closes the temporary Surface, cmd at its first prompt and another at the timeout, unless the user typed into it first (`docs/specs/dor-tool.md` → Lifecycle).
- `list` **owns every Workspace read**.
- Every command exits 1 on a usage or target error; besides 0, only `await` (2, 3; help) and the browser providers ([Browser Surface Addressing](#browser-surface-addressing)) use others. `await` prints no terminal text (rationale).
- **`await --until quiet` must keep parsing as `rest`**, its name in 2.0.0.

`list --json` carries Host identity and runtime paths but **never the control socket**. **Consumers must gate on `has_terminal` / `has_browser`, not `kind`**, the capability vocabulary commands also use in target errors.

Source of truth: `dor/src/cli-core.ts`, `dor/src/commands/`, `buildShellCommandForKind` in `dor/src/commands/shell-quote.ts`, and `useDorControl` in `lib/src/components/wall/use-dor-control.ts`.

## Command state

**Must report a launch's `command_state` separately from its creation/reuse `status`, using current evidence.** Shell integration alone proves neither command startup nor application readiness; a completed earlier run never proves a new retarget or restart. New and restarted commands can finish before acknowledgment. `CommandState` in `dor/src/commands/types.ts` owns the values, each response type narrows them to what its command can report, and each command's help lists only those.

A successful request or approval-pending response never promises later execution. Takeover acknowledgement follows `docs/specs/dor-tool.md` → "Take-over", app restart [dor app](#dor-app), and input delivery [dor send](#dor-send).

## dor send

**Must validate the complete event batch before reading stdin or sending any event.** **Must preserve input order across `--stdin`, `--text`, and `--key`**, with no CLI escaping or newline conversion. The renderer encodes named keys against the target terminal’s cursor-key mode and preserves event kinds through the host boundary. Program completion remains `dor await`’s concern. Delivery receipts and cancellation follow `docs/specs/transport.md` → "Paced input".

Source of truth: `dor/src/commands/send.ts`; `dor/src/input-events.ts`; `useDorControl` in `lib/src/components/wall/use-dor-control.ts`.

## dor move

**Must move one Surface within this Window through the shared move coordinator.** Interaction and refusal rules follow `docs/specs/layout.md` → Moving Surfaces between Workspaces.

**Must require exactly one destination: a Workspace reference or `--new-workspace`.** `--workspace` scopes the source. CLI moves preserve focus unless `--focus` follows the pane; if the active source disappears, activate the destination in command mode. **Must refuse iframe moves unless `--dangerously-destroy-iframe-page-state` is explicit**, without a GUI prompt. Single-Workspace hosts refuse `surface.move`.

Source of truth: `moveCommand` in `dor/src/commands/move.ts`; `moveSurface` in `lib/src/components/wall/surface-move.ts`.

## dor arrange

**Must rearrange one Workspace's panes to a layout expression in one store commit**, so one animation plays. The CLI parses first to fail fast; the host parses again and decides.

- **Must resolve every handle against the listed Surfaces, Doors included**, as `dor kill` does, and refuse an unknown, closing, or dying Surface, an aux terminal, and one Surface named twice under any spelling.
- `rest` stands for the paned Surfaces the expression does not name, kept as they are arranged, as one block; with none, it drops out after the shares are read.
- **Must refuse to leave a paned Surface unplaced**, naming it, unless `--minimize-others` minimizes every such Surface, so an arrange built from a stale listing fails. **Must refuse `rest` with `--minimize-others`.** The focused Surface follows [Focus intent](#focus-intent).
- A named Door is restored where the expression puts it. A minimized Surface becomes a Door as a minimize makes one (`docs/specs/tiling-engine.md` → "Parked leaves"), its token captured against the tree before the arrange. Both changes reach the Baseboard in the commit's tick; a new Door is not selected.
- **Must leave selection, mode, and keyboard focus put**, except that a selected Door's selection follows it onto its pane; zoom clears only when its pane is minimized. **A refused arrange changes nothing.** A Workspace being closed refuses it.

Source of truth: `arrangeCommand` in `dor/src/commands/arrange.ts`; `parseLayout` in `dor-lib-common/src/layout-expression.ts`; `handleDorControl` in `lib/src/components/wall/use-dor-control.ts`.

## dor set

**Must set only properties `dor list` reports, by its names and values** — `view`, `title`, `todo`, `ringing`, `preview` — plus focus.

- **Must validate all Surfaces and properties before applying any change.** Leave properties already in the requested state alone. The first Surface routes the request ([Handle Model](#handle-model)), and every other one resolves in the Workspace answering it. Aux terminals and closing Surfaces are refused, and so is any `surface.set` while the Workspace is being closed.
- **Must minimize and restore focus-neutrally**: a pane becomes a Door, a Door reattaches by its restore token, a zoomed pane unzooms (`docs/specs/layout.md` → "Minimize and reattach"). The focused Surface follows [Focus intent](#focus-intent).
- **Must refuse a zoom without focus**, since zoom belongs to the selected pane (`docs/specs/layout.md` → "Zoom (elevated expansion)"). Focus reveals and enters the Surface as the creating commands' `--focus` does. Focus, zoom, and a title take one Surface.
- **Never acknowledge the Session by showing or hiding it.** `todo` and `ringing` apply one verb each of `docs/specs/alert.md` → "Clearing And TODO".
- A title takes the inline rename's validation, on terminal and Tool Surfaces only (`docs/specs/layout.md` → "Inline rename"); clearing `preview` pins the slot (`docs/specs/dor-tool.md` → "Preview slot").

Source of truth: `setCommand` in `dor/src/commands/set.ts`; `setSurfaceRefusal` in `dor/src/commands/types.ts`; `handleDorControl` in `lib/src/components/wall/use-dor-control.ts`.

## dor workspace

**`dor workspace` mutates and `dor list` enumerates**, so the overview has one home. Its verbs are container verbs, answered by the Window rather than by a Wall ([Handle Model](#handle-model)):

- `new` **creates in the background**, never activating; an unnamed Workspace is auto-named (`docs/specs/layout.md` → "Workspace names").
- `rename` renames the Workspace only, no Surface title (`docs/specs/layout.md` → "Workspaces"); `dor list --workspaces --json` reports `auto`.
- `close` **refuses without a confirmation** when the Workspace's close would ask (`docs/specs/reopen.md` → "Workspaces and windows") unless `--force`, as `dor kill` does. It also refuses when another close is in flight, or when its Wall never registers (`still mounting`, after the routing retry), which would leave its Sessions running with nothing holding them. Member Surfaces close in sequence; a refusal leaves the Workspace open and the user where they were. A dirty Tool refuses even `--force` (`docs/specs/dor-tool.md` → Closing unsaved Tools); the sidebar refuses until unpinned.
- `move` runs the same transfer the strip's drag does (`docs/specs/standalone.md` → Transfer), answers `moved` only once the target Window has adopted the Workspace, and **refuses a move between Windows while the Workspace holds a plain iframe Surface unless the flag is passed** (`docs/specs/layout.md` → Workspaces). A host with one Window reorders only. The sidebar refuses until unpinned.

**Each verb ships as one action of one command**, not a route map: the published CLI reference renders one help page per top-level command (`docs/specs/website-docs.md` → /dor), and a nested command would have none.

**VS Code refuses every Workspace-spanning request at the extension host** — `dor workspace`, `dor list --workspaces`, `dor list --all`, and any `--workspace` but this webview's own — because each Workspace there is a separate webview (`docs/specs/vscode.md` → "Workspaces").

Source of truth: `dor/src/commands/workspace.ts`, `handleWorkspaceControl` in `lib/src/components/wall/workspace-control.ts`, and `dorWorkspaceRefusal` in `vscode-ext/src/dor-workspace-guard.ts`.

## dor app

**`dor app` verbs act on the running app, so the webview's control router answers them first** ([Handle Model](#handle-model)); Rust still delivers them by the caller's Surface ([Standalone](#standalone)). `restart` is the only one: it asks the host for the quit that relaunches (`docs/specs/standalone.md` → "Restart"), so the running-work confirmation still applies and the relaunch restores what any quit restores (`docs/specs/transport.md` → "The governing rule").

- **Must request the restart before answering**, so the caller sees a host refusal (a dev build) and whether the request joined a quit already in progress, which exits without relaunching. The CLI fails on the latter.
- The caller's `DORMOUSE_SURFACE_ID` is the restart's requester (`docs/specs/standalone.md` → "Restart").
- **A host without `PlatformAdapter.requestAppRestart` refuses** — VS Code and the browser-dev harness.
- **A Dormouse older than the verb answers `unsupported Dormouse control method 'app.restart'`** (`unsupportedControlMethodMessage`, whose text is frozen), which a newer `dor` meets once the bundle is replaced under the running app. The CLI turns it into a quit-and-reopen hint **only when `DORMOUSE_HOST` is `standalone`**; VS Code answers with the same text.

Source of truth: `dor/src/commands/app.ts`, `handleAppControl` in `lib/src/components/wall/app-control.ts`.

## dor reopen

**`dor reopen` is the Reopen verb (`docs/specs/reopen.md` → "Reopen verb"), answered by the webview's control router before any Workspace resolves** ([Handle Model](#handle-model)); Rust delivers it by the caller's Surface ([Standalone](#standalone)), so it reopens into the caller's Window.

- **Must stay focus-neutral** and answer what came back: a Surface's handles (for a tab, its Surface's), a Workspace's, or a window.
- **Must refuse an empty stack** rather than answer nothing.
- **A Dormouse older than the verb answers `unsupported Dormouse control method 'window.reopen'`**, which the CLI names as a host that predates it.

Source of truth: `dor/src/commands/reopen.ts`, `handleReopenControl` in `lib/src/components/wall/reopen.ts`.

## dor webview and dor iframe

**`dor webview` must show its URL in the Workspace's webview Surface — a plain browser Surface on the `webview` renderer, visible or a Door, never a Tool or an automated browser — opening one only when there is none or `--fresh` is given.**

- **Must select the tab already showing the page** (URLs equal ignoring `#fragment`), else open a new active tab. Of several Surfaces, the one showing the page wins, else the selected one, else the oldest.
- **`dor iframe` must reveal an iframe Surface already showing the page** unless `--fresh` is given; any other URL opens a new Surface.
- A reuse reveals a Door unless `--minimize` and answers `existing`; focus follows [Focus intent](#focus-intent), and `--from` places only a Surface the request opens.

Source of truth: `openBrowserPage` in `lib/src/components/wall/use-dor-control.ts`.

## Browser Open Target Resolution

`dor agent-browser open <target>`, `dor iframe <target>`, and `dor webview <target>` accept, wherever they take an absolute URL, a terminal **`surface:` handle** ([Handle Model](#handle-model)) or a schemeless **`host:port`** (including `:port`); `dor iframe` and `dor webview` also take a schemeless **hostname**, with an optional path: dotted, `localhost`, or a bracketed IPv6 literal. Scheme inference is a string rewrite and works outside Dormouse; a Surface handle requires a live control endpoint.

**The explicit port is the signal for the `http` default; a hostname without one defaults to `https`, except `http` for `localhost` and loopback addresses** (rationale). An explicit scheme is always honored. This overrides `agent-browser`'s own `https` default for a bare `host:port`. **`dor iframe` and `dor webview` reject** an input that is none of these, including a purely numeric "host" like `800:600` or `1.2` (rationale); `dor agent-browser` forwards any such target, a portless hostname included, to the provider unchanged. **`dor webview` is refused before any pane opens on a host without pane webviews**, naming `dor iframe <url>` for an `http:` target and `dor agent-browser open <url>` otherwise.

**Must resolve only the first positional target of a navigation verb before forwarding to the provider.** Skip known option values. An unknown option before the target leaves the argv unchanged. When viewport preparation requires identifying the destination, an ambiguous target fails before launch.

`surface.resolveOpen` shares `dor list --ports`' scan, grouping bindings by port. Zero or multiple ports fail; multiple ports list the choices. **Must open discovered ports at numeric addresses**, preferring loopback over LAN/Tailnet and IPv4 over IPv6 within either group; never substitute `localhost` (rationale). **Must use host-selected wildcard destinations, omitting those reported as shadowed** (`docs/specs/transport.md` → Port scan destinations). Browser-Surface handles are rejected: only terminal Surfaces own ports.

Source of truth: `dor/src/commands/open-target.ts`, `resolveOpenTargetArgs` in `dor/src/commands/browser-cli.ts`, `listenerUrlsByPort` in `lib/src/components/wall/port-url.ts`.

## Browser viewport control

**Must intercept `dor-embed-size` under either browser command before native passthrough.** Identity flags select one existing bound Surface; raw `--session` must match uniquely. No selection creates or restarts a browser. A provider mismatch fails with the matching full command name; sizing mutations require a screencast.

**Must query without dimensions or a preset; otherwise apply the requested sizing and await its measurement.** A disconnected browser reports no invented dimensions. Dimensions and preset selection are mutually exclusive; `pane-sync` rejects a DPR override. Fail invalid settings before changing size.

**Must intercept `dor-diagnostics` the same way**, selecting one browser Surface of that provider, with or without a session, and printing its webview and host records as JSON, changing nothing.

**Must keep a new managed browser's viewport preparation out of native stdout**; when and how it is sized is `docs/specs/dor-browser.md` → Viewport presets. Native `playwright open` still restarts its browser.

Source of truth: `runBrowserCli` in `dor/src/commands/browser-cli.ts`; `BrowserViewportRequest` / `BrowserViewportResponse` in `dor/src/commands/types.ts`.

## Browser Surface Addressing

**Must intercept `dor agent-browser` and `dor playwright` before stricli parses provider arguments.**

- **Must read Dormouse's options anywhere in the provider argv**, up to an optional bare `--` that ends interception and is forwarded unchanged (rationale). **Must refuse a `--` before the provider's command**, which would hide the command and bind no pane. Only a lone `--help`/`-h` is `dor`'s help; any other is the provider's.
- **Exactly one identity flag**: `--key` (default `default`), `--session`, or `--surface`, plus `--workspace` and optional placement `--from`; any two identities fail. Except Dormouse-owned `dor-embed-size` and `dor-diagnostics`, forward arguments and exit status, and stdout and stderr at exit. **Must refuse a form that waits on the terminal or never exits** (`BLOCKING_FORMS`; rationale). **Must forward stdin only to the requested command**, never preparation or status probes.
- **Resolution is host-side**: a `--key` or `--surface` takes one `surface.resolveBrowser { provider, key | surface, from?, proposed? }` round trip before the binary runs, answered with a binding `{ session, cwd?, binaryPath? }` (`docs/specs/dor-browser.md` → Managed identity). `proposed` — the caller's cwd and executable — rides only a command that may bind. `--session` and an informational command ask nothing. Outside Dormouse a `--surface` fails.
- **After a command that may bind succeeds, `surface.browser { provider, key?, surface?, from?, session, cwd, binaryPath, wsPort?, minimized }` opens or reuses its Surface**, routed by its browser target or placement reference: `dor agent-browser` first reads the stream port itself (`docs/specs/dor-browser.md` → agent-browser), and the host reports Playwright's stream. **The call must wait past `BROWSER_REQUEST_TIMEOUT_MS`** (rationale). **Must exit 4 (`BROWSER_UNBOUND_EXIT`) when binding fails after a successful provider command** (rationale), keeping the provider's output and stating on stderr that the command already ran; never retry it. **Exception: a fixed-DPR Playwright `open` binds before navigating**, and on a DPR mismatch kills a Surface it created and fails unopened.
- **Browser `--from` must fail only a placement the request would make**: `surface.resolveBrowser` checks it before the provider runs when a command that may bind finds no Surface for its key, and `surface.browser` before attaching when no Surface here shows the key or session. A stale, minimized, or other-Workspace reference never fails a reuse.
- **`--minimize` must door only a Surface the bind creates**, attached and keyed as a shown one; a reused Surface keeps its View.

A `--surface` handle resolves against **listed** Surfaces ([Handle Model](#handle-model)), and the host applies two gates in order:

- **Browser-gated** (`docs/specs/glossary.md` → Panes and Surfaces): a target with no browser fails with the capability wording of [`dor list`](#current-implemented-commands).
- **Render-mode-gated.** A browser Surface on the `iframe` or `webview` renderer has nothing to drive, and one the other provider renders is driven by the other CLI. **The refusal must name the command that works** (`dor playwright --surface …`, or `dor agent-browser open <its url>` for either).

Neither gate covers a Surface without a session ([dor-browser.md](dor-browser.md) → Browser Connection); it fails for lacking a session.

For a project-scoped provider: **must pass the bound cwd through `spawnAndCapture`'s optional cwd argument**; **never spawn a bound executable the provider's allowlist refuses**, since the binding comes back off persisted params — run the caller's own resolution instead; **must run the caller's own executable, with a stderr warning, when the bound one is gone**, and **must fail naming a bound cwd that no longer exists** rather than report the CLI missing.

Source of truth: `runBrowserCli` in `dor/src/commands/browser-cli.ts`; `BROWSER_PROVIDERS` in `dor-lib-common/src/browser-providers.ts`; `requireListedSurface` in `lib/src/components/wall/use-dor-control.ts`.

## Agent Workflows

Agents **discover the target Surface with `dor list` (filtered), then act on it with a handle-taking command.** Matching lives in `dor list` alone; `read` / `send` / `await` / `kill` / `set` **must not grow their own match syntax**, and a bare `dor kill "npm dev"` stays unsupported.

**Identity follows the Surface, not a user-supplied key:** a terminal Surface is named by its `surface:N` id or rediscovered by `--command` / `--cwd` / `--port`, and `dor ensure`'s command+cwd match is an implicit key that also lets an agent adopt a command the user started by hand. Browser join keys follow `docs/specs/dor-browser.md` → Managed identity; Tool keys follow `docs/specs/dor-tool.md` → Identity and dedupe. The worked examples are `dor/skill.md`'s "## Recipes".

## Agent Skill

`dor/skill.md` is the agent skill, teaching a coding agent inside a Dormouse terminal to drive it through `dor`. A topic is a further document: `dor skill tools` prints `dor/skill-tools.md`, on writing and changing Dor Tools. Distribution splits into content and bootstrap:

- **Content ships with the CLI.** The bundle inlines every document, so `dor skill` prints text version-locked to the CLI that staged it. **The skill body must carry no environment detection:** if `dor skill` ran, `dor` is available. **Its connection troubleshooting must distinguish sandbox socket denial from stale caller context**, directing agents to sandbox approval or a fresh caller environment, never socket discovery or authentication bypass.
- **Bootstrap is a loud stub that barely drifts.** `dor skill --install` writes a marker-delimited block (`<!-- dor-skill:begin` … `dor-skill:end -->`) into the project's agent instructions file, resolved against the invoking shell's PWD. It holds the detection rule plus two mandatory directives (rationale): never background a long-running process (use `dor ensure`), never use a native browser tool (use `dor agent-browser`). **Nothing else may join them**, and **`dor/skill.md` must lead with the same two** (rationale). **Committing the block is the point** — the env guard keeps it inert for collaborators without Dormouse. **A begin marker without a well-ordered end marker fails** rather than guessing.
- **A topic joins `dor/skill.md` only as a pointer**, and the stub names none.
- **The user-level install is the same block plus a skill that only points at `dor skill`** (rationale), written by `dor skill --install --global` for each agent whose home exists, where that agent looks:

| Agent | Skill | Always-loaded block |
|---|---|---|
| Claude Code | `~/.claude/skills/dormouse/SKILL.md` | `~/.claude/CLAUDE.md` |
| Codex | `~/.agents/skills/dormouse/SKILL.md` | `~/.codex/AGENTS.md` |
| Gemini and Antigravity | `~/.agents/skills/dormouse/SKILL.md` | `~/.gemini/GEMINI.md` |

- **A shared skill belongs to every agent using it that has its block:** removing one agent keeps it while another still has its block, and it alone never marks an agent without a block out of date.

- **An install is current only when each file matches this build byte for byte or carries a later `SKILL_REVISION`**, so an older Dormouse leaves a newer one's install alone (rationale).
- **Never write the user's home without their action** (`dor skill`, or a Settings → Agent skills button). Both hosts read the state at startup; the Baseboard nudges, opening that topic, while no agent found has a current install or any has a stale one, and a click hides the nudge until the next launch, never saved (rationale).

Source of truth: `dor/src/commands/skill.ts`, whose printed text is pinned byte-identical to `dor/skill.md` and `dor/skill-tools.md` by `dor/test/cli-output.test.mjs`; `lib/src/host/skill-tools-guide.test.ts` parses the guide's sequences and examples; the block and the user-level install in `dor-lib-common/src/agent-skills.ts`, which `lib/src/host/agent-skills.ts` serves to Settings in both hosts.

## Focus intent

**Must focus the Surface `split`, `ensure`, `tool`, `open`, `iframe`, `webview`, `agent-browser`, or `playwright` creates or reuses only on `--focus`**; otherwise focus stays where it is, on creation and reuse alike, whoever ran the command (rationale).

- **Must always send `focus`**, true only for `--focus`.
- **Must reject `--focus` with `--minimize` before side effects.** A focused reuse reveals a Door.
- **Must leave the layout unchanged on creating a Surface minimized**, unless it replaces a terminal (`docs/specs/dor-browser.md` → "Placement And Lifetime").
- **Never send `focus` from the webview's own requests** (link clicks, OSC 367 `open`, document navigation), the only requests without it: they create focus-neutrally and focus what they reveal, except a quiet preview slot. An aux terminal is never the caller ([Aux callers and targets](#aux-callers-and-targets)).
- Workspace creation stays in the background; activation uses `dor workspace switch`.
- **Must refuse a command that would minimize the focused Surface**, naming it.

Source of truth: `handleDorControl` in `lib/src/components/wall/use-dor-control.ts`.

## Aux callers and targets

**Must derive aux-origin metadata from the PTY host before routing across Windows**, preserving the actual caller Session id. **Never accept that metadata from a control-socket client.**

- **Must route an unscoped aux-origin request through the source's Workspace.** A missing source refuses rather than falling back to the active Workspace.
- **Must keep unpromoted aux terminals out of discovery, matching, and explicit targeting**, including `surface:self`, the aux terminal's id, and its `surface:<n>`, **except as the `<surface>` of `dor read` and `dor kill`**, which take the id of the aux terminal its source shows, answered by the source's Workspace. Never substitute the source for an explicit aux terminal target or mark the source as the caller in a listing. Promotion makes its id targetable without changing Session identity.
- **Must name the aux terminal's id in a command's refusal to close its source** (`docs/specs/terminal-context.md` → "Promotion and source closure").
- **Must use the source as the aux terminal's default placement reference, never as its caller.** An aux terminal is never the caller a Wall sees, even once promoted, so nothing marks, takes over, or retargets the source on its behalf.
- **Never promote, take over, or replace an aux terminal or placement reference to fulfill an aux-origin creation**, including for a request accepted before promotion; matching, keyed reuse, and preview slots still apply. A captured placement reference disappearing before creation fails.
- **Must retain the actual aux terminal Session as an app-restart requester**, without exempting its source from running-work checks.

Source of truth: `createDorControlServer` in `standalone/sidecar/dor-control-server.js` (host); `installDorControlRouter` in `lib/src/components/wall/dor-control-router.ts` (renderer).

## Dor Tools

**Must route `dor tool` and `dor open` through the Tool launch contract**, including approval, explicit-key reuse, and placement (`docs/specs/dor-tool.md` → CLI).

**The router answers `tool.list` (`dor tool --list` and its bare picker) and `tool.openHandlers` (the `dor open` picker) first**, like `app.*` ([Handle Model](#handle-model)).

### Tool runs

A Tool's launch line sets `DOR_TOOL_KEY` from `dor __tool-key <launch>` in the pane's own shell (`docs/specs/dor-tool.md` → OSC 367). It redeems the launch with `tool.redeem`, which the PTY owner answers before any webview sees it, and prints the key.

- **Must print nothing and exit 0, its error on stderr, when the launch is unknown or spent**, so the command after it runs without a key in every shell, including pwsh with `$PSNativeCommandUseErrorActionPreference` set.

Source of truth: `toolCommand` in `dor/src/commands/tool.ts`; `openCommand` in `dor/src/commands/open.ts`; `handleToolControl` in `lib/src/components/wall/tool-control.ts`; `toolKeyResult` in `lib/src/host/owner-pty.ts`; `runCli` in `dor/src/cli-core.ts`.

## Future

**Scope: dor-cli-next** — unordered:

- **Surface a dead control channel in the UI.** A lost bind leaves one `[dor-control]` line on the host's stderr, and all a user sees is `dor` reporting "Dormouse control endpoint is not available in this terminal yet" — which reads like a startup race rather than a channel that will never come up. Open design question: where the visible notice goes, given that the Baseboard carrying the standalone update notice (`docs/specs/auto-update.md`) has no VS Code counterpart. The plumbing exists — both hosts already know the outcome at `ready` (see [Control-channel security](#control-channel-security)).

- **`dor skill` follow-ons** — skill-ecosystem publication (plugin marketplaces, npm) distributes the bootstrap stub, never a copy of the content.

- **Cross-Window `--all`.** `dor list --window <ref>` lists one other Window and `--workspace` reaches a sibling's Workspace ([Standalone](#standalone)), but `dor list --all` still lists the answering Window alone; a union would read the registry (`docs/specs/standalone.md` → "Workspace registry").
- **Cross-Workspace listing in VS Code.** Each Workspace is its own webview there, so `dor list --all` would have to aggregate at the extension host rather than in a per-webview control handler; until it does, VS Code refuses the Workspace-spanning requests ([dor workspace](#dor-workspace)).
- **Additional `dor list` filters** — activity/state filters are deliberately deferred: `--running` as shorthand for `--activity running`, full `--activity unknown|prompt|editing|running|finished`, and possible alert filters such as `--alert` / `--todo`. Add only once a story needs them, each with snapshot-tested help.
- **Pending minimize and kill.** A command that would minimize the focused Surface would wait instead of being refused ([Focus intent](#focus-intent)), and `dor kill` of the focused Surface, which acts at once today, would wait the same way: the Surface shows a notice — "Pending kill: takes place when this surface loses focus", with Cancel — and the act runs once focus leaves it.
