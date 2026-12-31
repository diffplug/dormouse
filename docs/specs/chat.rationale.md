# Chats: rationale

## Ownership

The owner, not the model, names a chat because a T3 thread is more than one agent session. T3 can change provider partway through a thread (`provider_handoff` in its `OrchestrationV2ContextTransferType`, prepared in `ProviderTurnStartService`), so one thread can span a Claude session and then a Codex one. T3 also keeps approvals, checkpoints, plans, attachments, a title, and a worktree around the provider's transcript. Checked against T3 Code v0.1.16, 2026-12.

Native ids as the canonical handle, with `chat:t3_` as an alias, was considered and dropped: verbs would then go around T3. A native fork makes a session T3 does not know, a native resume puts the chat in a terminal instead of T3's pane, and a terminal `claude --resume` writes behind T3's back. T3's Claude adapter carries code to notice messages a terminal resume appended to its session, so the case is real.

## Owners

Measured on macOS, 2026-12-17, Claude Code 2.1.352 and Codex 0.178.0:

- Claude writes `~/.claude/sessions/<pid>.json` per running process, with `sessionId`, `cwd`, `kind`, `entrypoint`, `version`, and a live `status` (`busy`, `idle`). Its subagents write `<session>/subagents/agent-*.jsonl`, entries marked `isSidechain: true`, beside a `.meta.json` naming the agent type.
- Of 179 Claude transcripts on one machine, `entrypoint` was `cli` for 166, `sdk-cli` for 11 (headless and SDK runs), and `t3-code` for 2 (made by T3).
- A running Codex holds its rollout open, and also its subagents' rollouts: one process held two. The first line's `source` was `cli` or `vscode` for interactive sessions and `{"subagent": "guardian"}` for 26 of the latest 40, which is why a listing must filter.
- On Windows (Windows 11, Codex 0.180.0, 2026-12-30) no documented call lists another process's files, so the lookup runs from file to process. One PowerShell 5.1 start with the P/Invoke compiled costs 0.4 s (0.66 s the first time); each file then adds about 10 ms when free and 60–110 ms when held. All 630 rollouts on one machine took 6.3 s, 546 of them subagents'. Picking recently written ones misses an idle resumed session: `codex resume` holds the rollout without touching its modified time.
- Codex takes `thread-writer-locks/<id>.lock` before it creates or resumes a thread, holds it for the thread's life, and sweeps the ones a crash left at its next start (`writer_lock.rs` in `openai/codex`; every thread since 2026-07-31, in 0.150 and not 0.145). An older Codex on Windows shows no chat.
- The Restart Manager answered for held, idle, resumed and SYSTEM-owned files without elevation, nothing after an exit or `taskkill /F`, and an error rather than nothing for a file it may not read. It writes two Application event log records per session, so per file asked about. The kernel query beneath it, `FileProcessIdsUsingFileInformation`, logs nothing and took 12 ms a file, but Microsoft reserves it for system use.
- `claude --resume <id> --fork-session` and `codex fork <id>` both exist in these versions.

- A T3 thread's `createdBy` cannot tell a person's thread: of 131 threads on one machine (T3 Code v0.1.18, 2026-12-30), 126 said `system` from `server`, imported ones included, and 5 `user`. So only a provider's subagent (`relationshipToParent: "subagent"`) is no user chat. T3's thread ids are any non-empty string; seen were UUIDs, `mcp:<uuid>`, and `import:claudeAgent:<uuid>` or `import:codex:<id>`, hence the `:` a chat id may hold.

Unknown entries are skipped rather than rendered into a stable format because the reader is a model, which handles the agents' raw entries well, and a Dormouse rendering would be one more format to chase as the agents change theirs.

## Which chat a Surface shows

A lookup needing no host was tried first: every process in a Dormouse terminal inherits `DORMOUSE_SURFACE_ID`, and macOS `ps -E` shows a same-user process's environment. It placed 8 of 10 running agents on 2026-12-17. The host already walks each PTY's process tree for listening ports (`getOpenPortsForPids` in `standalone/sidecar/pty-core.js`), which needs no environment read.

A plain `dor list` runs the scan, unlike `dor list --ports`, because it reads the process table only for a terminal whose command is an agent with chats, and at most once per run of that command, found or not. A miss has to be kept too: Claude installed with npm runs as `node` (`node.exe` on Windows), so its lookup never succeeds, and an uncached miss would cost a `ps`, or on Windows a PowerShell start of about 0.3 s, on every listing. A miss read early in a run is not kept because the run is stamped before the shell forks (on launch, on Enter, or at OSC 133;C from preexec), so a listing in that gap would otherwise hide the agent for the whole run; the foreground process name catches a later exec on POSIX, where node-pty reports it. A found pid is kept per run, not just while it lives, so a recycled pid never names another agent's chat. The pid is stable for an agent's life, but its chat is not: Claude's `/clear` and `/resume` change the session inside one process, and the per-process record follows it, so the chat is read at listing time from the pid.

Under Git Bash the process table alone finds an agent's own `.exe`: bash's fork waits for it, still its parent. It loses one started through a shell-script shim, as `npm i -g` installs: the shim's `sh` replaces the fork, so its parent pid names nothing (Git for Windows 2.56.1, 2026-12-30). MSYS's own `ps` keeps the link, as it does for a port scan. It took 23 ms, and runs only after the table shows a Git Bash pane no agent.

## dor chat

`dor chat` has verbs of its own because the existing ones already mean something else on the same Surface: `dor read surface:N` is its screen and `dor send` types raw keys, while a chat's `read` is its history and `send` submits a message. Choosing by handle type would serve only chat handles and leave "read surface:N", the common request, ambiguous; changing what `dor read` returns would break scripts.

`read` falls back to the screen so an agent told "read surface:N" has one command for every case: an agent with no owner fields yet, or one running over SSH whose process is not on this machine.

## Verbs

Approvals stay with a person because one agent approving another's permission request would bypass the permission model each agent enforces.

## One live place

Two live Claude processes in two Dormouse terminals held records for the same session id on 2026-12-17. Both append to one transcript, which neither expects.

## T3

A session per command, rather than one kept between commands, leaves no credential on disk: `t3 auth session issue` and `revoke` took 0.43 s together, warm (T3 Code v0.1.18, macOS, 2026-12-30). A default session is refused at `/mcp`, which takes only subject `mcp-client`, and gets `approval-required` access with `orchestration:operate`, read-only without it. T3's own `t3 thread` CLI issues its session in process, so `dor` cannot borrow that.

T3's MCP endpoint reports no thread's native Claude or Codex session ids (they stay in its database), and `t3_thread_import` takes only another T3's handoff, which is why reading while T3 is down and `adopt`/`eject` are blocked. The list rows carry no worktree, so a thread's cwd is its project's folder in every verb, rather than a worktree in `show` and the folder in `list`.

