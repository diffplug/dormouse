# Compatible agents

> - See `docs/specs/glossary.md` for Surface, Session, Pane, resume, and restore vocabulary.
> - Owns the public agent guide and shared agent capture, recovery records, detection, and cold-restore execution. Host shutdown ordering and target selection belong to `docs/specs/vscode.md` and `docs/specs/standalone.md`; program status and alerts belong to `docs/specs/alert.md`.

Dormouse runs CLI agents in ordinary terminal panes. For the agents below, it can also save the conversation's resume command, as the agent reports it or during an orderly shutdown, and reopen that conversation on the next start.

## Supported agents

Install and sign in to the agent separately, then launch it from a Dormouse terminal. `<id>` below is the conversation identifier printed by the agent when it exits.

| Agent | Command | Resume command |
| --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude` | `claude --resume <id>` |
| [Codex](https://developers.openai.com/codex/cli/) | `codex` | `codex resume <id>` |
| [Pi](https://pi.dev/) | `pi` | `pi --session <id>` |
| [GitHub Copilot](https://docs.github.com/en/copilot/how-tos/copilot-cli) | `copilot` | `copilot --resume <id>` |
| [Antigravity](https://antigravity.google/docs/cli/commands/resume) | `agy` | `agy --conversation <id>` |
| [Warp](https://docs.warp.dev/agents/cli/reference/) | `warp` | `warp --resume <id>` |
| [Cursor](https://cursor.com/docs/cli/overview) | `agent` | `agent --resume <id>` |
| [Cursor](https://cursor.com/docs/cli/overview) | `cursor-agent` | `cursor-agent --resume <id>` |
| Muse | `muse` | `muse resume <id>` |

Hints printed with `=`, such as `copilot --resume=<id>`, are recognized too. Claude's older `claude --continue` hint is also recognized; every other integration requires an explicit ID, so conversations that share a directory restore separately. Warp's integration uses the `warp` agent CLI.

## How recovery and status work

### Conversation recovery

During an orderly app shutdown or VS Code window reload, Dormouse interrupts running programs and looks for the resume commands they print. On the next cold start, it restores each pane's working directory and automatically runs its captured command once the shell is ready.

The agent restores its saved conversation. This does not automatically resubmit a prompt or restart the interrupted task. The agent must remain installed and its conversation must still be available. Its own authentication or permission prompts may appear.

Recovery requires a fresh exit hint followed by a separator, such as a newline. An empty conversation may produce none. Muse produces none when shutdown catches a turn before its first output, because its exit then takes more `^C` presses than capture sends. A crash or force-quit can prevent capture, and a conversation you already exited before Dormouse shuts down is not recovered from old terminal output. In these cases, use the agent's own conversation history. Standalone window reloads keep the live terminal processes, so those conversations keep running without this recovery step.

An agent that reports its resume command over `OSC 7577`, the Program Resume Protocol, needs no exit hint: Dormouse saves the command the moment the agent reports it, leaves that pane uninterrupted at shutdown, and restores it after a crash or force-quit too. Dormouse gives each terminal its own `OSC7577_TOKEN` and keeps only a report signed with it that names one of the resume commands above, without further flags. An agent that does not report is recovered from its exit hint as before.

### Agent status

An agent that reports its own state over `OSC 7501`, the Program Status Protocol, is read directly. Dormouse answers the protocol's probe, shows a spinner beside the pane title while the agent reports it is working and a blocked mark while it waits on a permission, a question, or a sign-in, and rings when it reports that it is blocked, finished, or failed. While an agent reports, its other terminal notifications raise nothing, so one event never rings twice.

An agent in the table above that does not report gets only a busy spinner, inferred from its terminal output, which never rings. It rings when it sends its own terminal notification (`BEL`, `OSC 9`, `OSC 99`, or `OSC 777`) or when its command exits, as any other program does. The inferred spinner requires shell integration that reports the running command; nothing needs configuring.

## Adding an agent

Add a registry entry, exit fixture, and table row. Both hosts share recovery.

### Add the definition and fixture

1. Edit [the coding agent registry](../dor-lib-common/src/coding-agents.ts). For example, Copilot's definition is:

   ```ts
   {
     name: 'GitHub Copilot',
     commands: ['copilot'],
     resume: '--resume',
   }
   ```

2. Declare the installed executable names and resume option or subcommand, and `id: 'opaque'` only if its ids are not UUIDs. [Detection](#detection) owns parsing and ID rules. If the agent cannot identify the exact conversation on exit, discuss its capture mechanism in an issue first; never substitute a “latest conversation” command.
3. Add a sanitized exit excerpt to [the fixtures](../lib/src/lib/__fixtures__/coding-agents.ts), with the expected rebuilt command, agent version, and operating system. Replace personal paths, account information, and session IDs; preserve relevant wording and terminal escapes. Record real exit output rather than reconstructing a hint from documentation.
4. Add the agent and its command forms to the supported-agents table. Registry tests pin fixture coverage; website tests pin the table.

### Verify the integration

Install dependencies with `pnpm install`, then run the focused tests from the repository root:

```sh
pnpm --filter dormouse-lib exec vitest run src/lib/coding-agents.test.ts src/lib/resume-patterns.test.ts src/host/recovery-capture.test.ts
pnpm --filter dormouse-website test
pnpm lint:public-docs
pnpm lint:specs
```

These tests use fixtures and require no installed agents or credentials. Before submitting, also run `pnpm test` and verify the real agent in disposable conversations:

- Interrupt it while idle, mid-response, and while its input contains unsent text. Record which gestures produce its resume hint and how long that takes.
- Check that an orderly Dormouse shutdown captures the conversation and that a cold start restores the same one, including when two panes use the same working directory.
- Check its status during a response, after completion, at a permission prompt, and while idle. An agent that reports over `OSC 7501` should show the blocked mark at the prompt and ring once when it finishes; one that does not should stop its busy spinner whenever it waits on you.
- Record the agent version, operating system, Dormouse host tested, and any limitations. Do not claim a platform or scenario you have not tested.

Open a **draft pull request** with the entry, fixture, documentation, and verification results. Changes to shared behavior also update its owning spec: [recovery and shutdown capture](#recovery-contract-maintainers), or [program status](specs/alert.md#program-status).

## Recovery contract (maintainers)

### Program resume reports

`OSC 7577`, Program Resume Protocol rev 0.5 (superlogical.com/rex/docs/build/program-resume), read only by the host that owns the PTY; the token checks in it are `docs/specs/security-local.md` -> "Terminal output".

- **Must issue every PTY spawn a fresh `OSC7577_TOKEN`** from `ProgramResume.spawned`, in the spawn's environment, and drop the previous generation's record with it.
- **Must keep one record per Surface: the latest accepted report's agent command and its owner pid.** A report is ignored, changing nothing, when its mac fails, its `time` is more than 60 seconds off this clock, or it is older than the last one accepted from that pid. A signed report that breaks the grammar, names a `need` this host lacks, clears from the owner, or names any command `agentResumeCommand` refuses — another program, an extra flag — drops the owner's record; a report from a pid that is not running keeps nothing.
- **Must drop the record when the PTY exits, is killed, or is reaped, or when a capture finds its owner gone**, and report every change to the recovery store at once.
- **Never resume a report's `cwd`**: a cold restore starts in the pane's saved directory, as for a captured hint.

Source of truth: `createProgramResume` in `lib/src/host/program-resume.ts`, fed by `onResumeReport` in `lib/src/host/owner-pty.ts`; pinned by `lib/src/host/program-resume.test.ts`.

### Capture

- **Must use the shared `captureAgentRecovery` machine in both hosts.**
- **Must capture before killing the target PTYs**, within the host's bounded teardown. Each host owns the target scope; record each live PTY whose report names a command from a still-running owner without pressing it, interrupt every other live PTY within it, regardless of recognized command, and exclude exited PTYs. (rationale)
- **Must write one `^C` into each target PTY per interrupt call, never signal it.** The shared machine alone decides every further press. Host interrupts must settle within their timeout. (rationale)
- **Never press a pane a third time unless it asked (`Ctrl+C again`) since its latest press, nor a fourth time.** (rationale)
- **Never finish early on quiet or replace the retry gates with a blanket second press.** (rationale)
- **Must widen every target before its first press.** (rationale)
- The scan starts at the mark taken before the first interrupt, a rule `docs/specs/security-local.md` -> "Terminal output" owns; buffer eviction may discard fresh output but never promotes stale output into the scan. (rationale)
- **Must report each detected command immediately**, retaining earlier detections if a later target times out.

Source of truth: `captureAgentRecovery` / `RecoveryHost` in `lib/src/host/recovery-capture.ts`; pinned by `lib/src/host/recovery-capture.test.ts`.

### Detection

**Must derive supported executable names and resume options from `CODING_AGENTS`.**

- **Must rebuild only a known invocation plus an opaque id.** The command is *rebuilt* as label, space, captured id, never sliced from the buffer, keeping the hint's executable alias; a long option's id may follow a space or `=`, and only Claude's legacy `claude --continue` omits it. An agent's id must be a UUID unless it registers `id: 'opaque'`, whose ids begin with an ASCII alphanumeric and contain only ASCII alphanumerics, hyphens, and underscores. The invocation must end on a word break but nothing stronger (rationale).
- **Must observe a separator after the newest invocation before capturing it.** Buffer end is insufficient, even at the capture deadline; never fall back to an older hint while the newest is unterminated. Pinned by `lib/src/host/recovery-capture.test.ts` (rationale).
- **Must strip the scan window as a whole, in one pass, with an unterminated control swallowing the rest of it** — the string controls (OSC, DCS, SOS, PM, APC) **in either introducer form, `ESC` or bare C1**, and equally a CSI the window was cut off *inside* (rationale). **Must match every escape by its full ECMA-48 shape**, never by the Fe range (rationale). **Must share one grammar**: `stripTerminalControls` removes string controls through the introducer and terminator tables `TerminalProtocolParser` frames with, so the two cannot disagree.
- **Must strip in boundary mode**: complete non-string ESC/CSI sequences and standalone C1 controls become newlines, except SGR and charset designators. ESC and C1 counterparts must produce the same boundary. String controls and their payloads vanish; LF, CR, and TAB remain text boundaries; other C0 controls that do not move or erase text vanish. **Must discard incomplete trailing presentation controls without creating a boundary** (rationale).
- **Must select the rightmost well-formed match in the last 50 lines**, newest *by position* and never by pattern order, skipping a terminated id of the wrong shape (rationale).

Source of truth: `detectResumeCommand` / `normalizeResumeCommand` in `lib/src/lib/resume-patterns.ts`; pinned by `lib/src/lib/coding-agents.test.ts`, `lib/src/lib/resume-patterns.test.ts`, and `lib/src/lib/terminal-controls.test.ts`.

### Recovery record

- **Must keep one rebuilt invocation per Surface in a host-owned, single-use record outside the persisted Session.** The renderer save path never derives or writes it. (rationale)
- **Must call `beginCapture` before capture can return early.** The first call per host process clears the previous record but keeps live reports, so a quit cut short loses no later Window's; subsequent calls merge, preserving captures from other Windows. **Each host process must have a directory of its own.** (rationale)
- **Must persist each live report change at once**, so a host that dies without a teardown leaves its reports for the next cold start, and claim the previous record into memory before this process first writes the name.
- **Must persist every detection synchronously through `createRecoveryStore`**, using `recovery.json` in the host-selected directory, a temporary file with mode `0600` on Unix, and atomic rename. Windows storage permissions follow `docs/specs/security-local.md` -> "Persisted state". A failed write must not throw through teardown. Without a directory the store is memory-only.
- **Must take the durable record off its name on the first claim, renaming it to a per-claim name, then read and remove that**, including on parse failure; never read it and then unlink it by name; if the rename fails, ignore it. After claiming, discard a record whose `createdAt` is not a finite number or is older than 7 days. Within the process, each container claims only its saved pane ids, and each entry is handed out once. (rationale)
- **Must deliver claimed commands out of band on boot through `PlatformAdapter.getRecoveryCommands()`**; adapters whose hosts capture nothing may omit it. Only cold restore consumes these commands for execution; live resume never executes them.

Source of truth: `createRecoveryStore` in `lib/src/host/recovery-store.ts`; `PlatformAdapter` in `lib/src/lib/platform/types.ts`; pinned by `lib/src/host/recovery-store.test.ts`.

### Cold restore

- **Must automatically run a captured command on the next cold restore**, without a confirmation prompt, only while both detection validation and provenance hold: output after the interrupt, or a report signed with the pane's token. Weakening either requires restoring a confirmation gate. (rationale)
- The stored invocation is revalidated with `normalizeResumeCommand` before it is typed, a rule `docs/specs/security-local.md` -> "Terminal output" owns.
- **Must wait for the fresh shell's prompt before typing, with a best-effort write after a bounded wait if no prompt is detected.** Stop without typing if the Session disappears or exits. Command-state seeding follows `docs/specs/terminal-state.md` → Supported OSC Inputs; the passive notice follows `docs/specs/layout.md` → Agent resume on cold restore.

Source of truth: `restoreSession` in `lib/src/lib/session-restore.ts`; `restoreTerminal` in `lib/src/lib/terminal-lifecycle.ts`; pinned by `lib/src/lib/session-restore.test.ts` and `lib/src/lib/terminal-registry.alert.test.ts`.

## Future

**Scope: agent-startup-opt-out**

If automatic agent startup becomes disruptive, expose an opt-out setting while retaining prompt-free recovery for users who enable it.

**Scope: program-resume**

What remains of the Program Resume Protocol, in staged order:

1. Retire an agent's exit-hint capture once its released versions report natively; the registry entry stays as the allowlist reports are checked against. The shared scan goes only once every agent reports and step 2 covers a report with extra flags, which falls back to the exit hint until then.
2. Offer, behind a confirmation, any other program's report and an agent's report carrying extra flags.
3. Honor a report's `cwd`, skipping a record whose directory no longer exists.
4. Track several records per pane by owner, preferring an ancestor's, as the protocol allows.

Native reporting, the ledger for step 1 (checked 2026-11):

| Agent | `OSC 7577` | Upstream |
| --- | --- | --- |
| Pi | Reports since 1.7.0, verified on Windows | — |
| Claude Code | Requested | [anthropics/claude-code#112408](https://github.com/anthropics/claude-code/issues/112408) |
| Codex | Requested | [openai/codex#64667](https://github.com/openai/codex/issues/64667) |
| Antigravity | Requested | [google-antigravity/antigravity-cli#1939](https://github.com/google-antigravity/antigravity-cli/issues/1939) |
| GitHub Copilot, Warp, Cursor, Muse | No request found | — |
