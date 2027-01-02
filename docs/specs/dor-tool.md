# Dor Tools

> - See `docs/specs/glossary.md` for Surface / Session / Pane / Door vocabulary.
> - Owns tool designation, configuration, trust workflow, serving, naming, and command lifecycle. Browser chrome belongs to `docs/specs/dor-browser.md`; aux terminals belong to `docs/specs/terminal-context.md`; the built-in Tools themselves to `docs/specs/dor-tools-suite.md`; the integration library to `docs/specs/dor-tools-api.md`; the audited local boundaries to `docs/specs/security-local.md` → Dor Tool configuration.

## Availability

**Must make `dor tool` and `dor open` available without a feature flag or Settings opt-in.** Project execution follows [Trust](#trust).

Source of truth: `SURFACE_CONTROL_METHODS.tool` in `lib/src/components/wall/use-dor-control.ts`.

## The tool capability set

**Must designate the Surface as `tool` before its command starts serving.** A Tool has terminal and browser capabilities for one run of its command ([Run end](#run-end)), including while booting, awaiting approval, or showing a port conflict. Browser operations still require the renderer/session they operate on.

- **Must retain the Session id, Surface id, and terminal across serving and renderer changes.**
- **Never offer or apply a renderer swap outside a Tool's declarable `render` values** ([Declaring tools](#declaring-tools)), in the Display modal, the context's switch row, or `onSwapRenderMode` (rationale).
- **Must run the terminal Activity model for a Tool**, including when its browser is visible (`docs/specs/alert.md`).
- **Never apply the untouched-shell kill or shell-replacement shortcut to a Tool**, which spawns touched; the Tools a close does not ask about are `docs/specs/reopen.md` → "Reopenable kinds".

Source of truth: `surfaceKindFromParams` in `lib/src/components/wall/browser-surface.ts`; `onSwapRenderMode` in `lib/src/components/Wall.tsx`.

## Declaring tools

**Must resolve a named Tool from the nearest ancestor `dormouse.yml`, then fall back to user Tools when that name is absent.** `--global` skips project discovery. Malformed project files fail lookup; if only the user file exists, an unknown name reports that file and its Tool names. The host owns discovery, bounded reads, YAML parsing, and substitutions; the renderer receives the resolved result. `ToolEntry` / `parseToolFile` own declaration fields and defaults; [Serving](#serving) owns port selection; `docs/specs/dor-browser.md` → Viewport presets owns sizing resolution.

**Must read user Tools from `$XDG_CONFIG_HOME/dormouse/dormouse.yml` only when that value is absolute**, else `~/.config/dormouse/dormouse.yml`, on both local hosts. User Tools require no project grant; malformed or unreadable user configuration fails lookup. Project and user Tools occupy separate reuse scopes.

**Never resolve the user file as a project file**: project discovery ends, finding none, at the configured user file's directory, matched lexically or canonically before reading there; a nearer `dormouse.yml` below it stays a project file.

- **Must reject unknown `prespawn_*` fields and unknown substitutions**; unknown ordinary fields produce warnings. `$HERE` is the directory of the declaring `dormouse.yml` in either scope, `$CWD` the caller's resolved directory, and `$TARGET` the canonical local file or directory input (rationale).
- **Must deliver the parsed file's warnings on the untrusted answer and on a built-in open**, as well as on a trusted lookup.
- **Must preserve scalar `prespawn_dedupe` as a one-element literal list**, never a command to execute; future computed keys get fields of their own (rationale).
- **Must expand a whole `$ARGS` element of `prespawn_dedupe` to the invocation's input arguments, and to no element when there are none**, so a key that gains `$ARGS` keeps the value it had for a launch without arguments; `$ARGS` within a larger element is an unknown substitution.
- **Must reject an empty `prespawn_dedupe` list, and `$TARGET` or `$ARGS` in a `prespawn_dedupe` whose `run` is a shell-command string**, which takes no inputs.
- **Must warn when a project file's key omits `$HERE` (never an imported one's), or a `$TARGET` run has a key without `$TARGET`**, still allowing intentional cross-checkout or cross-file dedupe.

**May import one Tool into the user file from another `dormouse.yml`**: an entry takes exactly one of `run` or `from` (that file's directory, relative to the user file or absolute), plus an optional `tool` naming it there.

- **Must reject `from` in a project file.** Reserved: project-file imports; see scope **dor-tools** under [Future](#future).
- **Must reject import fields other than `from` and `tool`**, so nothing overrides, and a `from` with `~` or `$`, since nothing expands.
- **Must read the imported file as a project file**, bounded, never a symlinked file or a UNC or device path, **and use only the named entry**: `$HERE` is its directory, and imports cannot chain.
- **Must resolve an import as a user Tool under its local name, needing no grant**, its lookup path the imported file.
- **Must fail a broken import (missing, unreadable, or malformed file or entry) only in its own lookup and the opens selecting it, without fallback**, naming both files; so does a rule selecting an import whose `run` is a string.

**May declare `chats`: an owner's name, the argument list answering for its chats, and `sessions`, its agent sessions' marks** (`docs/specs/chat.md` -> "Tool owners"). **Must reject another field, a malformed name, `claude` or `codex`, a mark `dor` tells itself, and any substitution in `run` but `$HERE`**, and **Must ignore it, warning, in a project file**: `dor chat list` runs it unasked. `dor tool --list` reports it with `$HERE` substituted.

**Must pass named-tool inputs as argument values, never substitute them into a shell-command string.** String `run` accepts no arguments and remains literal shell syntax. List `run` expands `$TARGET`, `$CWD`, and `$HERE` within elements, preserving surrounding text verbatim; a whole `$ARGS` element expands all input arguments; without `$ARGS` or `$TARGET` the inputs are appended. **Must quote argv for the destination Session's shell**, using the default only for new Sessions; takeover stores that quoted command for restarts. A cmd or PowerShell take-over caller or navigation source gets the Windows-portable form (`docs/specs/dor-cli.md` -> "Current Implemented Commands"): another Windows shell may be at its prompt.

**Must require exactly one existing local regular file or directory when `$TARGET` appears in the run list or dedupe key**, resolving a relative path against the invocation CWD and following symlinks, never to a UNC or device path, to a canonical absolute path before substitution and reuse. **Must accept a `file:` URL only when its host is empty, `localhost`, or this machine's name** (case-insensitive, either side in its short form before the first dot); reject other URLs, missing paths, and every other file kind (fifo, socket, device). Run and key inputs are validated before approval shows. **Must record that canonical path as the Surface's target, whichever of `dor tool` and `dor open` launched it.**

**Must resolve a Tool's initial viewport host-side with its declaration, including after approval.** Iframe Tools accept only `pane-sync`; automated Tools accept a preset or inline dimensions. Reuse keeps live sizing (`docs/specs/dor-browser.md` → Viewport presets).

Source of truth: `createToolHost` in `lib/src/host/tool-host.ts`; `readUserToolFile` in `lib/src/host/tool-user-config.ts`; `toolRunCommand` in `lib/src/components/wall/use-dor-control.ts`.

## Identity and dedupe

**Must dedupe only when an explicit key exists and `--fresh` is absent**, apart from a launch a preview slot already shows ([Preview slot](#preview-slot)). Neither a command nor its CWD implicitly creates identity; anonymous `dor tool -- <command>` invocations create fresh Surfaces (rationale).

- **Must namespace keys by the host-resolved Tool name**, and never take one from the Tool's output.
- **Must dedupe within the answering Workspace**; `--workspace` uses the routing in `docs/specs/dor-cli.md` → Handle Model.
- **Must serialize every Tool launch request and approval completion in the renderer through one queue**, not per key, so two requests never both create a match. **Never hold it across a dialog the user answers**: a request releases the queue while one is open and, once it retakes it, re-reads every match and placement before acting.
- **Must reveal a live matching Tool and report `existing` without sending input.** A match idle while the host replaces its run ([Run end](#run-end)) restarts its stored command in its own directory and reports `adopted`; a failed restart reports an error.
- **Must reuse and reveal a matching pending approval Surface unless `--fresh` is set**, matching Tool name, project root, CWD, arguments, and fresh intent; preserve its approval state and report `pending`.
- A marked preview slot never matches ([Preview slot](#preview-slot)).

Source of truth: `SURFACE_CONTROL_METHODS.tool` in `lib/src/components/wall/use-dor-control.ts`; `namespacedToolKey` in `lib/src/components/wall/browser-surface.ts`.

## Trust

A repo-local named Tool runs only after a recorded grant; anonymous command invocations carry the caller's explicit command and need none. Both halves of that boundary are audited in `docs/specs/security-local.md` → Dor Tool configuration.

1. Grant keys are derived host-side; either recorded key, the canonical upstream remote URL or the project-root folder, satisfies lookup, so upstream trust spans clones and worktrees (rationale).
2. **Must present unapproved named invocations in a visible pending Tool pane**, returning `pending` without spawning a PTY. Defer requested minimization until approval. Pending approval is never persisted as a runnable Tool.
3. A grant comes only from the approval controls in Dormouse chrome. The prompt names the proposed command and is not itself executable terminal content (rationale).
4. **Must require `trust-recorded` before re-resolving the named entry**, staging the resolved command, renderer, port strategy, key, and target before exposing its terminal. A rejected grant keeps the approval with its error; a failed re-resolution keeps it with its error and no PTY, offering Retry (lookup only) and Close (permission kept). A closed approval never starts later or shows a stale error.
5. **Must recheck the resolved key before launching an approved Tool**, honoring its original `--fresh` intent. A now-redundant approval closes before the match is revealed or restarted; a failed closure retains the approval and sends no command.
6. **Must close a declined approval through the ordinary close coordinator and record no denial**; an aux terminal's refusal may retain the pane (rationale).
7. **Must record each grant as its own atomically written file** under the host's state directory, so hosts sharing one never lock or merge; a host that supplies no state directory keeps grants in memory for that process only, never inventing a location the user cannot find to revoke.
8. **Never content-hash grants or re-prompt solely because the config changed** (rationale).

**Never restore pending approval once launch clears its marker**, including after PTY/minimization failure. Approval layout follows `docs/specs/layout.md` → Pane body.

**Must validate a bounded regular, non-symlink grant receipt for the requested key.** Missing, corrupt, or mismatched records grant nothing; a filename alone is never approval.

**Must keep implicit file dispatch user-global and limited to user-global Tools or the built-ins.** Reserved: any future repo `prespawn_*` execution uses the same approval; see scope **dor-tools** under [Future](#future).

Source of truth: `createToolHost` in `lib/src/host/tool-host.ts`; `resolveToolApproval` in `lib/src/components/Wall.tsx`.

## Serving

URL selection follows `docs/specs/dor-cli.md` → Browser Open Target Resolution.

A Tool frames a port owned by its Session's process tree while its designated command runs; audit: `docs/specs/security-local.md` → Dor Tool configuration. OSC announcements select among discovered ports. **Must recheck Tool designation and command run after asynchronous discovery and browser startup.**

| Policy | Selection |
| --- | --- |
| Announced port present | Match that exact port in the scan; absent match frames nothing |
| `port: announced`, no announced port | Frame nothing, without scanning |
| `port: auto`, no announced port | Wait for one unchanged poll; one port frames, several show a conflict, zero keeps waiting |
| Anonymous command | Uses `auto` |

- **Must scan unbound Tools on a poll while their command runs, and a Tool alone at once when its announced port or path changes** (rationale).
- **Must reset settle memory and retire browser resources when the observed command run changes**, even with unchanged command text (rationale).
- **Must let a changed announced port or path override a committed conflict or browser**, but only after a matching scan; an unchanged announcement never undoes URL-bar navigation (rationale).
- **Must stop ordinary port scans once a browser or conflict is committed**, so an unannounced port appearing after settle is not detected.
- **Must display the browser destination at once and leave the launch to the Surface's controller** (`docs/specs/dor-browser.md` → Browser Connection), in the session the Tool has or else its own `tool.<leafId>`, falling back to the embed.
- **Must hand a run's held state ([Reaping](#reaping), [Document navigation](#document-navigation)) to its first page load alone**, as the `rehydrate` parameter ([OSC 367](#osc-367)) the renderer opens once, remembering only bare URLs. **Must drop a state past `REHYDRATE_PARAM_LIMIT`, keeping the fragment, and drop all once its run ends or is replaced unserved** (rationale).

Reserved: **Must derive a Tool's URL again on cold restore**, compatible with future `prespawn_port` and `DORMOUSE_TOOL_PORT` in scope **dor-tools**; [Persistence and hosts](#persistence-and-hosts) owns the saved projection.

Source of truth: `useToolServing` in `lib/src/components/wall/use-tool-serving.ts`; `toolFirstLoadUrl` in `lib/src/components/wall/browser-surface.ts`; `rehydrateUrl` in `dor-tools/api/src/osc.ts`.

## Lifecycle

**Must create a shell-hosted PTY and type the command only at its launch prompt**: one integration reports, or cmd's learned prompt (`hasLaunchPrompt`). Its directory is the requested one until its shell reports one. A line left untyped (timeout, cancellation, refused mint, input first) answers an error, never `created`, and closes the temporary Surface; **never close one the user typed into**, which stays theirs as a plain terminal. No newer preview supersedes it. An approval's untyped line leaves its plain terminal.

| Transition | Result |
| --- | --- |
| Spawn | Terminal visible; Tool identity already established |
| Serving | Browser becomes visible in the same Surface |
| Port conflict | Explanation occupies the browser half; terminal remains available |
| Designated run ends | The Surface becomes a plain terminal ([Run end](#run-end)) |
| Host replaces the run | Same Surface serves the successor ([Run end](#run-end)) |

**Must show the full terminal before serving**, except during a preview switch with a browser ghost ([Switching the slot](#switching-the-slot)). While serving, Terminal Context reveals the primary terminal without unmounting the browser (`docs/specs/terminal-context.md` → Tool context; rationale). Port conflicts occupy the browser half. **Never mount either capability pending approval.**

**Must hide Tools in hidden Workspaces and minimized leaves without unmounting.**

Source of truth: `ToolPanel` in `lib/src/components/wall/ToolPanel.tsx`.

## Run end

A Tool is designated for one run of its command, not for the life of its Surface.

**Must turn a Tool whose designated run ended into a plain terminal in place**: the user's Ctrl+C or quit, a crash, a failed boot, a suspend (the shell's prompt is the only signal; a resumed run is an ordinary terminal's, its announcements inert as [OSC 367](#osc-367) has them). Keep the Session id, Surface id, scrollback, and a user rename; retire the browser, announcements, and unsaved state ([Serving](#serving)); drop a preview mark. Only a finished run ends it: the designated command's, including one that starts and finishes in one output chunk, or any command once a host replacement has lapsed or a restore's line went unwritten; booting, pending approval, and a takeover waiting for its prompt have ended nothing, unless the Session exits first. It then persists as a terminal, keyed reuse never matches it, and Terminal Context gives it an aux terminal (`docs/specs/terminal-context.md` → Tool context). (rationale)

**Must keep the designation while the host replaces a run**: an in-place restart (idle keyed match, `dor ensure --restart`, approval match), a preview retarget with its kept or restored retypes ([Preview slot](#preview-slot)), and a reap's stop until rehydrate ([Reaping](#reaping)). One host hold both exempts the end here and silences its command-exit alert (`docs/specs/alert.md` → Command-exit Track). A replacement the host gives up on ends the run; so does a rehydrate's failed run (Error tier).

**Must offer Break only in a serving Tool's Terminal Context, behind the kill confirmation's typed letter** (`docs/specs/layout.md` → Kill confirmation), since nothing rejoins what it splits; Kill stays Kill (`docs/specs/reopen.md`; rationale). Break releases the designation without ending the run: the Surface becomes a plain terminal still running the command, and its page reopens, reloaded at the URL on screen, in a new ordinary browser Surface split beside it and focused, with browser chrome and every renderer its host offers (`docs/specs/dor-browser.md`). A dirty Tool asks Save / Discard / Cancel first ([Closing unsaved Tools](#closing-unsaved-tools)); a preview slot's mark goes with the Tool, so the next preview opens a new slot.

Source of truth: `useToolRunEnd` in `lib/src/components/wall/use-tool-run-end.ts`; `holdForHostInterrupt` in `lib/src/lib/tool-run-hold.ts`; `onBreakTool` in `lib/src/components/Wall.tsx`.

## Reaping

A reap stops an idle Tool's Session, shell included; rehydrate starts it again in the same Surface, which keeps its leaf, Tool metadata, scrollback, rename, and alert, and reads as an exited Session meanwhile.

**Must reap only a Tool whose running designated command declared itself safe to stop** with `dehydrate: true` in the run's latest `serve` ([OSC 367](#osc-367)): its args alone restart it, and a state only adds fidelity. Clean or unreported state never qualifies (rationale). **Never reap a Tool** that reports unsaved changes, is a marked preview slot or popped out, awaits approval or document navigation, has an aux terminal, is a pending kill (`docs/specs/reopen.md`), or belongs to a closing or transferring Workspace (rationale). **Never reap a Tool that took over its caller's shell** ([Take-over](#take-over)); a cold-restored one has its own shell (rationale).

**Must reap only after 30 minutes continuously out of sight and without PTY output** — Doored, in a hidden Workspace, or in a hidden webview (rationale): never on the minimize or switch itself, and never for memory pressure. The stop:

1. Hold the run ([Run end](#run-end)), then write Ctrl+C to the PTY, the graceful-stop signal on every platform; ConPTY delivers it as `CTRL_C_EVENT` (rationale).
2. Keep the last `dehydrate` the run emits from then until the kill; none earlier counts.
3. Kill the PTY at the prompt or after a grace, whichever comes first, so a hung Tool blocks nothing.

**Never abandon a stop once its Ctrl+C is written**: only a close or a replacement Session cancels the kill, never input, a dirty report, or being shown, which rehydrates once the stop ends (rationale).

**Must rehydrate a reaped Tool when it becomes visible, or when `dor tool` or `dor open` matches it** (reporting `adopted`), never into a closing or transferring Workspace: a fresh shell in the directory the host launched it in (its `cwd` param), never one its terminal reported, the saved command typed as cold restore types it ([Persistence and hosts](#persistence-and-hosts)). It degrades in tiers:

| Tier | When |
| --- | --- |
| Dehydrated | A state was kept ([Serving](#serving)) |
| Bare args | None was kept |
| Error | The run fails: its output stays above the prompt, never retyped, and the Surface is a plain terminal ([Run end](#run-end); rationale) |

- **Must keep the state in renderer memory, never on disk** (rationale). A `reaped` mark in Tool metadata persists, so a resume, cold restore, or Workspace transfer keeps the Tool reaped, to rehydrate from bare args when shown.
- **Must refuse a Workspace transfer or Surface move while a Tool is stopping.**

The declaration also lets a close ask nothing (`docs/specs/reopen.md` → "Reopenable kinds"). The built-ins declare it; what each loses is `docs/specs/dor-tools-suite.md`'s. The website playground runs no processes and reaps nothing.

Source of truth: `useToolReaper` in `lib/src/components/wall/use-tool-reaper.ts`.

## Naming

**Must name a serving Tool's Pane header from its params and a user rename alone**, never its port, page, or terminal output, so the name changes only with a retarget or a rename (rationale). The first that applies:

1. A user rename.
2. Its target's name, as the built-in viewers title it (`docs/specs/dor-tools-suite.md` → File handlers), previewed or pinned.
3. Its Tool name, then each dedupe-key element that adds to it, space-separated: an absolute path by its last component, an element that shows as the name skipped.
4. An anonymous Tool's command.

Source of truth: `toolSemanticName` in `lib/src/components/wall/tool-name.ts`.

## CLI

**Must return the Tool Surface handle**, placed in this order (rules in [Trust](#trust), [Preview slot](#preview-slot), [Identity and dedupe](#identity-and-dedupe), [Take-over](#take-over)):

```mermaid
flowchart TD
  R[surface.tool] --> O{OSC open, not from a running Tool?}
  O -- yes --> X[refuse]
  O -- no --> L{named Tool or dor open?}
  L -- no --> PS
  L -- yes --> LK{host lookup}
  LK -- untrusted --> PE[pending pane: pending]
  LK -- failed --> X
  LK -- failed, OSC preview --> EV[error viewer] --> PS
  LK -- ok --> PS{slot answers?}
  PS -- yes --> S[slot's answer]
  PS -- no --> K{keyed match?}
  K -- yes --> M[existing or adopted]
  K -- no --> T{take-over holds?}
  T -- yes --> TO[run in caller: takeover]
  T -- no --> SP[split: created]
```

**Must retain `dor tool` and `dor open` as Surface-producing commands on every supported host**, never routing them to a native editor (rationale). Generated help owns syntax and response types own shape. CLI focus and acknowledgements follow `docs/specs/dor-cli.md` → "Focus intent" and "Command state".

**Must answer `dor tool --list` from the files `dor tool <name>` resolves from the same directory, executing nothing.** A project lists without a grant and reports whether it has one. Each entry carries the comment block directly above it as its description, and a user Tool hidden by a same-named project Tool is `shadowed`. A malformed file fails the listing as it fails lookup. Bare, `dor tool` picks or lists one ([Choosing a Tool](#choosing-a-tool)).

Source of truth: `toolCommand` in `dor/src/commands/tool.ts`; `listTools` in `lib/src/host/tool-list.ts`; `ToolSurfaceResponse` / `ToolListResponse` in `dor/src/commands/types.ts`.

## Opening local files

**Must accept exactly one existing local regular file or directory for `dor open`**, resolved by the `$TARGET` rules in [Declaring tools](#declaring-tools); [Folders](#folders) owns directories.

**Must select the first matching entry of the user file's ordered `open` list.** Every association names an argument-list Tool in that same user file, an import ([Declaring tools](#declaring-tools)), or a built-in handler of its kind. **Never discover project configuration during this lookup**; project `open` rules are ignored with a warning during explicit project-tool lookup.

**Must use a matching rule's optional `preview` handler for a `--preview` request**, validated as `tool` is, and its `tool` otherwise; an explicit `--tool` overrides both.

**Must use the supplied CWD when canonicalization fails**, and never let matching change the Tool's run directory or `$CWD`. A miss names the user config path and suggests `--tool` (rationale).

**Must pass the canonical path as the selected Tool's one input, and record it as the Surface's target.** Reuse follows [Identity and dedupe](#identity-and-dedupe), `$TARGET` in the key providing per-file identity; placement follows [Take-over](#take-over), and `--preview` follows [Preview slot](#preview-slot).

**Must reject declared Tool names beginning with `builtin:` in either configuration scope**, so built-in handler names cannot be shadowed.

**Must fail without fallback on an explicit unknown handler or malformed user configuration**; a built-in named for a format it cannot open reports that limitation and its remedy. Built-in identity is the canonical file path in its own scope, separate from user and project Tools.

**Must open an unmatched file with the first built-in supporting it** (`docs/specs/dor-tools-suite.md` → File handlers).

Source of truth: `openCommand` in `dor/src/commands/open.ts`; `resolveOpenTool` in `lib/src/host/tool-open.ts`.

## Folders

**Must match a directory as its name suffixed with `.📁` (U+1F4C1)**, in the filename and both path forms. A pattern ending in `.📁` matches only directories, and a directory matches only such patterns, so a catch-all file rule never captures one (rationale). Dot-directories follow the dotfile rule: `*.📁` skips them and `.*.📁` names them.

**Must open `builtin:folder` for a directory no rule matches.** **Never let a file handler open a directory, or `builtin:folder` a file**: a rule naming the other kind fails the configuration, and `--tool` fails the open, naming the built-in that fits, if any.

A folder viewer is any Tool that selects on single-click and activates on double-click through the [Preview slot](#preview-slot) invocations; `builtin:folder`, the default, belongs to `docs/specs/dor-tools-suite.md` → Folder viewer.

Source of truth: `resolveOpenTool` in `lib/src/host/tool-open.ts`.

## Choosing a file

**Must open a fuzzy file picker for `dor open` with no path when stdin and stdout are TTYs**, else fail asking for a path. The chosen file opens as `dor open <file>` with the invocation's flags; a cancel prints nothing and exits 1.

- **Must list the files under the resolved CWD as git does in a work tree** — tracked and untracked, less ignored and deleted. Outside one, a walk lists each work tree it reaches likewise and skips dot-entries, `node_modules`, and the macOS home `Library`.
- **Never transfer a handler choice between files.** **Must preserve `tool.openHandlers` order**: what [Opening local files](#opening-local-files) selects, then later matching rules' `tool` and `preview`, then each built-in offered for it (`offered` in `BUILTIN_HANDLERS`, `dor-tools/suite/src/file-viewer-format.ts`) — each once, with what it runs and the rule or built-in that offers it.
- **Must apply query edits before navigation in the same read and preserve query and selection on resize.** **Must rank ties by shorter path or name, then listing order.**

Source of truth: `runFilePicker` in `dor/src/commands/open-picker.ts`; `listOpenHandlers` in `lib/src/host/tool-open.ts`.

## Choosing a Tool

**Must open a fuzzy Tool picker for `dor tool` with neither a name nor `--` when stdin and stdout are TTYs and `--json` is absent**, offering what `dor tool --list` lists from the same directory, in its order until a query ranks them. The chosen Tool launches as `dor tool <name>` with the invocation's flags, placed by [Take-over](#take-over) as a typed one is; a cancel prints nothing and exits 1.

- **Must launch a chosen `shadowed` user Tool as `--global` would.**
- **Must print the listing and a pointer to `dor skill tools` when no Tool is declared**, never an empty picker.
- **Must print what `dor tool --list` prints, exiting 0, without a TTY or with `--json`**, unless a flag only a launch reads asks for one, which fails for want of a target.
- Shared picker behavior follows [Choosing a file](#choosing-a-file).

Source of truth: `runToolPicker` in `dor/src/commands/tool-picker.ts`; `toolCommand` in `dor/src/commands/tool.ts`.

## Document navigation

- **Must resolve a Tool's document-link request through ordinary open dispatch and trust checks**, relative to the current canonical document's directory, else the Session's local CWD, else the target's. Ordinary reuse focuses an existing match, changing neither Surface's history.
- **Must keep Back/Forward history on the navigating Surface**, covering every file/folder handler, including user Tools. Traversal reopens the recorded canonical target with its selected handler, scope included (a project Tool by name, under its grant), and lookup directory in that Surface even when another Surface shows the target; a new in-place visit after Back drops the forward branch. Pin a preview on a committed in-place file visit.
- **Must obtain Save / Discard / Cancel before replacing a dirty document**, using [Closing unsaved Tools](#closing-unsaved-tools). A request for the document already shown, or reuse of another Surface, leaves the draft alone. Never cache drafts or undo state in history.
- **Must ask in the external-link dialog before a document link opens a page that runs its own script**, Back/Forward included, unless its `open` is `trusted` ([OSC 367](#osc-367); `docs/specs/security-local.md` -> "Terminal output"); a cancel is a navigation failure, and the document already shown never asks.
- **Must validate the destination before interrupting the current Tool**, and keep the current location/history on lookup failure or cancelled consent. A cmd or PowerShell source opens a destination with no Windows-portable form as an ordinary `dor open`. Refuse overlapping navigation from one Surface and stale requests whose source run changed. When the interrupt or the new run fails, keep or restore the source's run, never typing over user input. Report navigation failures on the source.
- **Must retain history through minimize, renderer changes, and live Workspace transfer, but never in durable saves**. Only the current document restarts after cold restore. Ending designation, Break, or closing discards history. Refuse Workspace transfer during navigation.
- **Must dehydrate the run an in-place navigation leaves**, when it declared `dehydrate: true`: keep the last `dehydrate` it emits from the navigation's Ctrl+C until its prompt, or a moment past the prompt while none has come, on the history entry it leaves, in renderer memory alone. A run that declared nothing is not waited for.
- **Must hold for the run a navigation starts** the destination entry's state on Back/Forward ([Serving](#serving)), never in durable saves. A heading in the document shown is its page's own to scroll (`docs/specs/dor-tools-suite.md` → "Markdown editor").

Source of truth: `SURFACE_CONTROL_METHODS.tool` in `lib/src/components/wall/use-dor-control.ts`; `commitToolHistory` in `lib/src/components/wall/tool-navigation.ts`.

## Preview slot

**Must keep at most one unkeyed preview slot per Workspace, and one per key** ([Keyed preview slots](#keyed-preview-slots)): a Tool Surface whose params carry `toolPreview`, `true` on the unkeyed slot and the key on a keyed one, marked in its Pane header and Door (`docs/specs/layout.md` → Pane header) and tagged `[preview]` by `dor list` whatever its key. Creating a slot pins every other marked Surface of its key, a closing one included, so a refused close never leaves two. **Must resolve a preview through the user's ordered `open` list**, as `dor open` does, never through a faster built-in-only renderer (rationale). A Tool browsing files selects with `dor open --preview <file>` and activates with `dor open <file>`, or sends either as an OSC 367 `open` ([OSC 367](#osc-367)). **Must preview a named Tool for `dor tool --preview <name> [args...]`** as a file, its resolved arguments standing for the target: a slot shows it when it runs the same Tool with the same arguments and no target. Same Tool means same scope, name and run, arguments included; a run a superseded retarget interrupted is not running. Each rule below applies to the slot of the preview's key; a launch without `--preview` reads every slot.

```mermaid
flowchart TD
  Q{--preview?}
  Q -- yes --> P1{pinned Tool with resolved key?}
  P1 -- yes --> EX1[reveal: existing]
  P1 -- no --> P2{slot?}
  P2 -- no --> NEW[new slot: created]
  P2 -- yes --> P3{slot shows same Tool and target?}
  P3 -- running --> EX2[reveal: existing]
  P3 -- not running --> RR[re-run: adopted]
  P3 -- no --> P4{unkeyed, asked from slot's Session?}
  P4 -- yes --> PIN[pin slot, new slot: created]
  P4 -- no --> RT[retarget: retargeted]
  Q -- no --> A1{a slot of any key shows target, no --fresh?}
  A1 -- no --> ORD[ordinary open]
  A1 -- yes --> A2{pinned Tool with resolved key?}
  A2 -- yes --> ORD
  A2 -- no --> A3{asked from slot's Session?}
  A3 -- yes --> PO[pin slot] --> ORD
  A3 -- no --> A4{slot runs same Tool?}
  A4 -- running --> EXP[pin, reveal: existing]
  A4 -- not running --> RRP[re-run, pin: adopted]
  A4 -- no --> RTP[retarget, pin: retargeted]
```

- **Must retarget in place**: interrupt the slot's command with Ctrl+C, then type the new Tool's, quoted for the slot's shell, in its directory, keeping the Session id, Surface id, terminal, and a user rename; the new Tool may differ, and answers once the line is typed, ending the slot's designation if it is not. The old command's browser, announcements, and unsaved state retire at once ([Serving](#serving)); a Door slot reattaches. Slot Tools should exit on Ctrl+C (`less -K`, `glow`). **Never send Ctrl+C to a shell without integration** (cmd): a host-created one is respawned in place, its run finished, the line typed at its prompt; a takeover's in-place `open` opens beside it (rationale).
- **Must pin a slot whose occupant outlives a short grace after the interrupt** and place the launch as if there were no slot (rationale); a slot pinned before the new line is written gets its previous command typed again, and the launch is placed likewise unless superseded.
- **Must let the newest preview for a key in a Workspace supersede older ones for that key** not yet past lookup or interrupt, which answer `superseded` with the slot's handle, or an error while there is no slot (rationale). A kept slot, or a run an abandoned retarget interrupted and nothing replaced, gets its command typed again when its prompt comes late (rationale). **Never retype a Surface the user has typed into since the interrupt**, one a newer command or retarget has taken, or one going away with its Workspace.
- **Never let a preview take over its caller or become a Door.** A new slot splits from `--from` when given, else from the slot of its key pinned last while it is a visible pane of the Workspace, else from the caller (rationale). `--preview` rejects `--fresh` and `--minimize`, and `dor tool --preview` the `--` command form.
- **Must pin the unkeyed slot for a preview asked from its own Session**, placing the new slot beside it, so the `dor` awaiting the answer is never interrupted; a keyed slot's own Session retargets it ([Keyed preview slots](#keyed-preview-slots)).
- **Must exclude a marked slot from keyed dedupe.** It keeps its key, which counts once pinned, so pinning only clears the mark.
- **Must pin at once when the slot's Tool reports unsaved changes** ([Unsaved changes](#unsaved-changes)); clean and unreported state never pin. A double-click on its Pane header, Keep open in its terminal context, or `dor set --preview off` pins too (`docs/specs/layout.md` → Pane header). **Never pin on keyboard input or focus** (rationale).
- **Must pin without restarting when a launch without `--preview` resolves the slot's running Tool and target.**

Source of truth: `SURFACE_CONTROL_METHODS.tool` in `lib/src/components/wall/use-dor-control.ts`; `decidePreviewSlot` in `lib/src/components/wall/preview-slot.ts`.

### Keyed preview slots

A preview may name a key, chosen by whoever asks: `--slot <key>` beside `--preview` on `dor open` and `dor tool`, or OSC 367 `open`'s `slot` on a `preview` ([OSC 367](#osc-367)). Naming none is the unkeyed slot. Keys let a Tool browsing something other than files, such as a review queue's pull requests, preview as a folder viewer does, and a Tool shown in a keyed slot preview the next item in its own place (rationale).

- **Must accept a key of 1 to 256 bytes with no control character** (`validToolSlot`), and refuse `--slot` without `--preview`.
- **Never let a key grant anything an unkeyed preview lacks**, or namespace it by Tool: every caller naming it shares its slot (rationale).
- **Must retarget a keyed slot for a preview of its key asked from the slot's own Session, answering `retargeted` before the interrupt** that ends the asking `dor`; nothing after that answer reaches the caller, and a newer preview, the slot kept meanwhile, or a failed start still applies (rationale).
- **Must pin, for a launch without `--preview`, a slot of any key that shows its Tool and target**, as the unkeyed one; the ways a slot pins, `dor set --preview off`, and terminal links, which name no key, are the same for every slot.

Source of truth: `decidePreviewSlot` in `lib/src/components/wall/preview-slot.ts`; `previewSlotKeyFromParams` in `lib/src/components/wall/browser-surface.ts`.

### Switching the slot

**Must hold a preview's slot as a ghost of what a visible slot last fully showed, from the moment `dor open --preview` reaches the renderer until the new view is ready** (rationale) — never a Door's, and never for an unkeyed preview from the slot's own Session, which never retargets it. A preview that places the Tool elsewhere or answers otherwise ends the hold at once. The ghost takes no input; a press on it selects the pane. The header holds as `docs/specs/layout.md` → Pane header.

Source of truth: `beginPreviewSwitch` in `lib/src/components/wall/use-dor-control.ts`; `ToolPanel` in `lib/src/components/wall/ToolPanel.tsx`.

### Terminal links

**Must open a local `file:` `OSC 8` link as a `dor open` from the Session showing it**: a click previews, a double-click's second click pins, and later clicks of that burst do nothing (rationale). The request carries the URL ([Declaring tools](#declaring-tools)) and the Session's local CWD, else the target's directory.

- **Must send a link to the confirmation dialog unless its display text names its target**: trimmed, with at most one trailing `ls -F` classifier removed, the text equals the decoded path or a whole-component suffix of it, case-sensitively — `x/README.md` names `/x/README.md`, `EADME.md` does not (rationale). A host that is not a plain name, or a control character in the decoded path, sends it there too. The dialog belongs to `docs/specs/mouse-and-clipboard.md` -> "OSC 8 hyperlinks".
- **Must ask in the external-link dialog before a link's resolved target opens as a page that runs its own script**, as [Document navigation](#document-navigation) does, including a dialog fallback's selected viewer; a cancel opens nothing further, and a double-click's pin replaces its preview's question (rationale).
- **Must fall back to the dialog when the open fails**, a superseded preview or a declined question excepted — its status, or its error while there is no slot. A double-click's pin never reopens the dialog its failed preview opened. A host without Tool operations sends every link to the dialog.
- **Must open a confirmed `file:` link as a pinned `dor open` from its originating Session**, with the CWD captured at the click, never through the system URL opener; a closed source or a host without Tool operations reports an error.
- **Must offer it the `tool.openHandlers` answer as [Choosing a file](#choosing-a-file) does.**
- **Must keep an opening failure in the dialog, open to retry or cancel**.

Source of truth: `activateTerminalLink` in `lib/src/lib/terminal-link-activation.ts`; `ExternalLinkModalHost` in `lib/src/components/ExternalLinkModalHost.tsx`.

## Take-over

**Must run a standalone `dor tool` or `dor open` invocation in its calling pane when every takeover condition holds**, after the earlier rungs of [CLI](#cli) (rationale). Aux terminal callers follow `docs/specs/dor-cli.md` → Aux callers and targets.

| Condition | Required state |
| --- | --- |
| Verb | `dor tool` or `dor open` (or its alias `dor o`) run in the caller; never an open a terminal link, an OSC 367 `open`, or a page asked for |
| Caller | Visible pane of a shown Workspace; plain terminal (not an existing Tool) at a launch prompt ([Lifecycle](#lifecycle)); not closing or dying |
| Command line | Its shell reports the invocation alone; compound shell syntax rejects takeover |
| Directory | Resolved Tool CWD equals the caller's reported CWD |
| Placement | Neither `--from` nor `--minimize` supplied |
| Aux terminal | No existing aux terminal; preserve it by splitting |
| Quoting | A cmd or PowerShell caller's argv has a Windows-portable form |

A taken-over Surface is a Tool for one run ([Run end](#run-end)), in the caller's own shell ([Reaping](#reaping)): once that run ends, a later invocation from its prompt takes the plain terminal over afresh.

```mermaid
sequenceDiagram
  participant Sh as caller's shell
  participant D as dor
  participant W as Wall
  Sh->>D: runs dor tool alone
  D->>W: surface.tool
  W-->>D: takeover
  D->>Sh: prints the handle, exits
  Sh-->>W: back at a prompt
  W->>Sh: recheck, then type the command
  W->>W: become the Tool
```

**Must answer `takeover` before waiting for the calling shell's prompt**: the answer promises placement, not command startup.

- **Must leave the caller unchanged on prompt timeout, cancellation, a refused mint, or input typed first**, rechecking transfer/closing state, pane membership, CWD, kind, and aux terminal presence after the wait. **Must complete an accepted takeover after switching Workspaces** without changing the active Workspace (rationale).
- **Must retain the Session id, Surface id, scrollback, and any user rename** through the transformation.
- **Must report an error when the caller is its own keyed match and that match is not running**, instead of reporting a misleading `existing` result.
- **May interleave user keystrokes arriving between the prompt and command injection.**
- **Must include already-owned background listeners in the usual process-tree scan**; [Serving](#serving) owns selection.

Source of truth: `toolTakesOverCaller` in `lib/src/components/wall/tool-takeover.ts`; `runToolInCallerPane` in `lib/src/components/wall/use-dor-control.ts`.

## OSC 367

The wire is `dor-tools/PROTOCOL.md`: each message ends with its run's key, which the Tool reads from `DOR_TOOL_KEY` and writes only to its terminal. The verbs are `serve`, `state`, `files`, `open`, and `dehydrate`, registered in `docs/specs/terminal-escapes.md`.

The owner takes every OSC 367 out of a PTY's output before the replay buffer, any parse, or any send sees it, answers none, and acts on one only under the live run's key. It mints that key beside a one-time launch id for a command line the host types to run at a launch prompt ([Lifecycle](#lifecycle); a Tool's, `dor ensure`'s, a restored one) in the family of the shell the PTY's owner started (`keyedShell`). Its line sets `DOR_TOOL_KEY` from `dor __tool-key <id>` (`docs/specs/dor-cli.md` → Tool runs) in that shell's syntax, then the command (`toolLaunchLine`); an owner that names no shell gets it bare. **Must give any shell but cmd, PowerShell, and fish the POSIX line**, so Nushell, Elvish, and tcsh are unsupported: the command never runs (rationale). cmd's key retires only at the next mint or its PTY's exit (accepted; rationale). The key's custody, which lines get one, when a launch is never typed, and when a key retires and a launch is spent (rationale) are `docs/specs/security-local.md` → Terminal output.

- **Must keep the reports a run made under its key through a start its shell reports late.**
- **Must report, persist, display, and match the bare command**, never the key's statement (`withoutToolLaunch`). A report or title naming the owner's pending launch, cut short or the statement alone, reads as the command it was minted for; one naming a spent launch reads as typed (rationale).

The typed line has limits: cmd expands no DOSKEY macro on it, and a `%DOR_TOOL_KEY%` inside the command expands to the value from before the line; a PowerShell command opening with `using` fails to parse; and the command's `$?`, `$_`, and `$LASTEXITCODE` see the key's statement.

- **Must sanitize and bound the payload before retaining it**, counting every wire limit in UTF-8 bytes (rationale). The `parseTool*` functions own the field shapes and limits.
- **Must make each encoder throw on what its parser drops**, JSON escaping included (rationale).
- **Must reject a payload of any verb without `"v": 1`**, and **extend version 1 only by optional fields, verbs, and `place` values**, which a host not knowing them ignores or reads as `new`; **must act on version 1 for good**; a message a version-1 host would misread takes `"v": 2`, and a Tool sends its version-1 form first.
- **Must take a `dehydrate` payload only from live output during its Session's stop** ([Reaping](#reaping)) or a navigation's interrupt ([Document navigation](#document-navigation)), keeping its `state` alone, `{"v":1}` (none) ending the wait. The `rehydrate` parameter ([Serving](#serving)) is unpadded base64url of UTF-8 JSON, `{"v":1}` plus `"state"` when held and an `open`'s `"fragment"`, at most 4,096 characters (3,072 bytes of JSON). **A Tool must read it from its page's first request alone, anything else being nothing held** (rationale).
- **Must treat an optional serve `path` or `save` as a path/query on the discovered port, never as another authority.** Accept at most 2,048 bytes starting with one `/`, with no backslash, ASCII whitespace, C0/C1 control, DEL, or `rehydrate` query parameter; an invalid one is ignored while the rest of the announcement stands. Live binding memory includes the path; durable saves omit both.
- **Must forward keyed announcements, state reports, file lists, open requests, and each command start as a run start, in stream order, to the owning renderer.** A start clears the previous command's reports; later reports in that chunk survive.
- **Must hand a replay a live PTY's last run's `serve`, `state`, and `files` the owner kept (`toolReports`) and its launch, for its line (`toolLaunch`), never acting on an `open` or `dehydrate`**; a replay without them, as an exited PTY's, clears the Session's reports. Ordinary terminals' announcements stay inert.
- **Must let each `serve` replace the run's last one whole**: a field it leaves out returns to its default, and one carrying only `dehydrate` announces, selecting no port. **Never move the page shown for a `serve` without `port`**; it moves only for a different `port` or `path`. `dehydrate` governs only [Reaping](#reaping), never cold restore.
- Reserved: **Must retain `name` as an inert parsed field**, serving the announced-name item under [Future](#future).
- **Must act on `open` only from a Tool Session's keyed run**: an absolute path free of controls, unanswered. **Must read an absent or unknown `place` as `new`, and refuse an `open` whose `trusted` is not a boolean (absent: false)**; `fragment` rides any `place`, and `slot` names a `preview`'s key ([Keyed preview slots](#keyed-preview-slots)); an invalid one refuses the `open` on any `place`, and a valid one is ignored on another. `trusted` claims, unverifiably, that the user picked this exact file in the Tool's page (rationale). **Must honour `trusted` only for a target inside the folder the sending Tool shows**; any other reads as `trusted: false`.

| `place` | `trusted` | Opens |
| --- | --- | --- |
| `preview` | true | As `dor open --preview` from that Session, resolved from its local CWD, else the target's directory; a failed lookup shows the error viewer there |
| `preview` | false | The same, after the script question ([Document navigation](#document-navigation)); a decline opens nothing |
| `new` | true | As `dor open`, likewise; a failure retries as a preview unless another `open` follows |
| `new` | false | [Document navigation](#document-navigation) to another Surface |
| `self` | either | The host interrupts the sending Tool and puts the target in its pane ([Document navigation](#document-navigation)); from a Tool showing no document, another Surface |

- **Must hold an `open`'s `fragment` for the run it starts** ([Serving](#serving)), never in a Surface it only reveals.
- **Never give an OSC 367 verb a role an existing title or progress protocol holds.**

Source of truth: `dor-tools/api/src/osc.ts`; `createToolMessageSplitter` in `lib/src/lib/tool-message-splitter.ts`; `ToolRunKeys` in `lib/src/lib/tool-run-keys.ts`; `toolLaunchLine` in `lib/src/lib/tool-launch-line.ts`; `applyLiveToolEvents` in `lib/src/lib/tool-events.ts`.

## Open files

A Tool's `files` message lists the files and folders it has open, each with an optional label (`before`, `after`), and the Tool's context shows them (`docs/specs/terminal-context.md` → Tool context).

- **Must replace the run's list whole on each message**, dropping an entry that names a UNC or device path.
- **Never read the list as the Tool's identity, target, or a grant**: it feeds the context alone, and only a user's press acts on an entry.
- **Must open an entry as the Tool's own untrusted `open`** ([OSC 367](#osc-367)), so a page that runs its own script asks first.

Source of truth: `recordToolFiles` in `lib/src/lib/tool-files-store.ts`; `parseToolFiles` in `dor-tools/api/src/osc.ts`.

## Unsaved changes

**Must accept a Tool's keyed `OSC 367;state;{"v":1,"dirty":true}` report as unsaved state**, with `false` reporting clean. Malformed, oversized, and unknown-version reports leave the last state unchanged. State reports never change serving hints, Tool identity, or designation; ordinary terminal reports have no dirty UI.

**Must distinguish unreported state from clean.** Start unknown, update immediately on valid reports, and return to unknown on command start, explicit restart, or Session disposal. Command completion is not a save: its last report stays until reset. Serve announcements never clear unsaved state.

**Must retain unsaved state through minimize/reattach, renderer changes, and live Workspace transfer**, never in durable session metadata; a cold-started Tool reports its own new state. Its Pane and Door indicator: `docs/specs/layout.md` → Pane header.

**Never treat a dirty-state report as a save acknowledgement or permission to reap.**

Source of truth: `parseToolState` and `stateSequence` in `dor-tools/api/src/osc.ts`; `recordToolDirty` in `lib/src/lib/tool-dirty-store.ts`.

### Closing unsaved Tools

Save sends the host save request (`PlatformAdapter.saveTool`) when the keyed run announces `save` and `port` ([OSC 367](#osc-367)) and the host can send it, under any renderer, minimized or visible (rationale); otherwise the Tool must be saved in its own UI or discarded.

**Must name a Tool alike in the prompt and a Client's `unsaved` answer**, under any renderer, mounted or minimized.

The host sends a `POST` of `TOOL_SAVE_REQUEST`, typed `application/json`, to the URL-encoded path and query on that port, never from Windows to a listener inside WSL (rationale), within `docs/specs/security-local.md` → Dor Tool configuration. **Must count it saved only on a 2xx reply that `parseToolSaveReply` reads with `dirty: false` and no `error`**; anything else keeps the prompt with its reason. **Must record the reply's `dirty` at once, only for the run and save endpoint asked**, which an equivalent re-announcement keeps, and never let a clean reply clear a dirty report received during the request (rationale). The bridge deadline covers port discovery, the HTTP exchange, and IPC.

**Must offer Save / Discard / Cancel before closing dirty Tools through Dormouse**: Pane closure, standalone window/app teardown, iframe reload or renderer change, and Workspace movement to another Window; a Workspace close asks once, before any Surface closes. Discard authorizes that action without declaring the edit clean; Save proceeds only after successful acknowledgement and no newer edits. **Never prompt for a command close or move**: `dor kill`, `dor workspace close` (even `--force`), and cross-window `dor workspace move` (even `--dangerously-destroy-iframe-page-state`) refuse a dirty Tool. VS Code webview/host closure, forced termination, and crashes cannot be vetoed; drafts are not persisted.

Source of truth: `confirmToolEditorsClose` in `lib/src/lib/tool-editor.ts`; `requestToolSave` in `lib/src/host/tool-save.ts`.

## Security

The Tool-specific local boundaries are `docs/specs/security-local.md` → Dor Tool configuration; browser content follows `docs/specs/security-local.md` → Browser panes.

## Persistence and hosts

**Must persist the command and stable Tool metadata with `surfaceType: 'tool'`**, its CWD field the directory the host launched it in, never a probe's or a shell's report, whatever a save or a VS Code shutdown refresh reads. Never persist a derived URL, browser session binding, conflict, or pending approval as runnable Tool state (rationale). **Must persist a Tool's title only when the user renamed it**: a restored title is the user's, and would hide the title the Tool announces when it runs again.

**Must retain resolved browser viewport settings with Tool metadata**, including cold restore and Workspace transfer.

**Must persist a preview slot's mark and a Tool's target ([Declaring tools](#declaring-tools)) with its Tool metadata**, so a cold-restored slot is still the slot ([Preview slot](#preview-slot)); a persisted target containing terminal controls is rejected, as argv is. **Must persist a keyed slot's key in a field of its own (`previewSlot`), never in `preview`**, so a build without keys restores it as a pinned Tool (rationale).

**Must persist a `dor` caller's launch with its Tool metadata**: the directory `dor tool` or `dor open` resolved and ran it from (`--cwd`, else the caller's), and a named Tool's arguments. **Never record one for an open a page, an OSC 367 `open`, or a terminal link asked for, nor take it from the Surface's or a shell's directory** (rationale). One with a relative directory or terminal controls is never saved, and a persisted one is rejected, as argv is.

**Must persist a declared Tool's origin, the `dormouse.yml` that declared it, with its Tool metadata**, plus, for an import, the user file importing it and, where it differs, its name in the imported file. **Never record or save an origin the reader rejects** (a relative or control-bearing path, or a control-bearing or importer-less name). It is the host lookup's answer, never the renderer's, a request's, or the Tool's; a retarget replaces it; built-in and anonymous Tools have none.

**Must retain resolved argv for argument-list Tools and re-quote it for the shell selected at cold restore** (rationale). Literal shell-string commands retain their saved text. Persisted argv containing terminal controls is rejected before any PTY restores.

**Must cold-restore an approved Tool by starting its saved command at its shell's launch prompt** ([Lifecycle](#lifecycle)), then rediscover its port. Agent-resume commands do not override it. Pending approvals and unlaunched Tools restore as ordinary terminals, executing nothing. **Must rebuild visible Tool metadata from its pane row when layout geometry is unusable**, never starting the command in a plain terminal with no serving behavior.

Dirty or pending Tools refuse Surface moves between Workspaces: `docs/specs/layout.md` → Moving Surfaces between Workspaces.

**Must retain live Tool browser params in volatile Workspace-transfer content**, applying them to the destination plan without mutating the durable record (rationale). A serving iframe Tool participates in the ordinary iframe move confirmation. **Must refuse transfer while a Tool awaits approval, its command write, or a browser session binding.**

**Must pause serving updates during Workspace closure or transfer, and never launch a Tool, looked up or approved, into a closing or transferring Workspace.**

**Must provide Tool host operations in standalone and VS Code**; the desktop playground answers `open` and `open-handlers` from its snapshot (`docs/specs/tutorial.md` → Playground filesystem). Remote terminal transport remains protocol-v1; remote browser presentation is staged in `docs/specs/remote-api.md`.

Source of truth: `PersistedToolMetadata` in `lib/src/lib/session-types.ts`; `captureToolParams` / `restoreToolParams` in `lib/src/components/wall/tool-transfer.ts`; `toolControl` in `lib/src/lib/platform/types.ts`.

## Future

**Scope: dor-tools** — remaining design, in implementation order.

- **The announced `name`.** Wire the reserved [OSC 367](#osc-367) `name` into the title-candidates channel and `dor list`'s location column.
- **Later** — `prespawn_*` beyond the dedupe literal and its substitutions: a key a command computes, and `prespawn_port`. Project-file imports, which need a containment rule because a project grant covers only the project root. Pocket/remote browser view (rides the browser-surface staging in `docs/specs/remote-api.md`; reserve the kind on the wire now). An in-pane terminal/browser strip (decide against the glossary's reserved multiple-Surfaces-per-Pane). A `boots: web` hint if the terminal flash grates. `--has terminal` / `--has browser` *filter flags* for `dor list`, whose rows already carry the fields.

**Scope: open-folder** — the [Preview slot](#preview-slot)'s speed within the open rules: opt-in retarget without restart, built-ins first.

**Scope: preview-keys** — what remains of [Keyed preview slots](#keyed-preview-slots): an OSC 367 `open` naming a Tool and arguments in place of `path`, so a Tool previews another run without calling `dor`; and whether `builtin:folder` keys its previews by the folder it shows, so two folder viewers stop sharing a slot.

### Open questions

The final marketing noun ("Dor Tools" carries the LLM-tool-use collision-avoidance; the spec says "tool" throughout).
