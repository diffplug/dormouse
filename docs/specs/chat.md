# Chats

> Status: design — nothing here is implemented yet.
>
> - See `docs/specs/glossary.md` for canonical Surface / Session / Pane vocabulary. A chat is an agent's conversation: never a Dormouse Session, and it outlives every Surface that shows it.
> - Owns the `chat:` handle, the `chat` field of `dor list`, the `dor chat` verbs, and chat owners with their per-agent fields. Defers to `docs/specs/dor-cli.md` for handle grammar and request routing, to `docs/compatible-agents.md` for agent detection and resume, and to `docs/specs/dor-tool.md` for OSC 367.
> - Evidence: [chat.rationale.md](chat.rationale.md).

## Future

**Scope: chat-wave-1** — in order:

1. The `claude` and `codex` [Owners](#owners): their fields in `CODING_AGENTS`, and the host finding a terminal Surface's agent process ([Which chat a Surface shows](#which-chat-a-surface-shows)).
2. The `chat` field of `dor list` ([dor list](#dor-list)).
3. `dor chat show`, `read`, and `list` ([Verbs](#verbs)), `read` with its screen fallback.
4. `dor chat open` and `fork`.
5. Chat handles in Surface verbs ([Handles](#handles)).
6. The bundled agent skill: "read surface:N", "continue its work", and "bring back that chat" become `dor chat read`, `fork`, and `open`.

**Scope: chat-wave-2** — in order:

1. Live status (working, blocked, idle) of terminal chats in `dor chat show` and `list`.
2. `dor chat await`, `send`, and `interrupt`.

**Scope: chat-t3** — in order:

1. The `t3` owner ([T3](#t3)): the `ttt-thread` Tool of `diffplug/dor-ttt` reports its chat over OSC 367, and every verb on a `chat:t3_` handle goes through T3.
2. Reading a T3 chat from its providers' transcripts while T3 is not running.
3. `dor chat adopt` and `eject`.

**Scope: chat-agents** — unordered:

- Owner fields for the rest of `CODING_AGENTS` (Pi, GitHub Copilot, Antigravity, Warp, Cursor, Muse), as each agent's stores allow.
- A chat id carried by an agent's `OSC 7577` report (`docs/compatible-agents.md` -> "Program resume reports"), replacing the process lookup for an agent that reports one.
- Codex on Windows, where finding the rollout a process holds open needs another lookup.
- Subagent transcripts by handle: `dor chat read --subagent`.

### Chat

A *chat* is one agent conversation, named by its *owner*: the program that drives it and keeps its history.

- **A chat's handle is `chat:<owner>_<id>`, split at the first `_`.** `<owner>` is a lowercase name from [Owners](#owners); `<id>` is the owner's own id, verbatim: `chat:claude_b06c73d8-f2de-40bc-a784-fcfbd2a23506`, `chat:t3_<threadId>`.
- **Never mint a chat id.** The handle is the owner's id, so it survives restarts, moves between Surfaces, and Dormouse being closed or uninstalled.
- **The owner is the program that drives the chat, not the model behind it.** A chat T3 drives is `chat:t3_…` while its turns run on Claude or Codex, and every verb on it goes through T3 (rationale).
- **Ownership changes only by `adopt` or `eject`.** A T3 chat's Claude session resumed by hand in a terminal is a separate chat, `chat:claude_…`, whose `show` names the T3 chat it came from.
- A *user chat* is one a person started or typed into. Subagents, side chats, and headless runs are chats too, readable by handle, but listed only with `--all`; [Owners](#owners) says how each owner tells them apart.

### Owners

**Must declare each agent owner as fields of its `CODING_AGENTS` entry** (`lib/src/lib/coding-agents.ts`), never in a second registry. An agent without them has no chats, and a Surface running it shows `chat: null`.

`<config>` is the agent process's `CLAUDE_CONFIG_DIR`, else `~/.claude`; `<home>` is its `CODEX_HOME`, else `~/.codex`.

| Owner | A process's live chat | History | User chat | Resume / fork |
| --- | --- | --- | --- | --- |
| `claude` | `sessionId` in `<config>/sessions/<pid>.json` | `<config>/projects/<cwd>/<id>.jsonl` | a top-level transcript whose `entrypoint` is `cli` | `claude --resume <id>`, in the chat's cwd / plus `--fork-session` |
| `codex` | the newest rollout the process holds open whose `source` is not a subagent | `<home>/sessions/<date>/rollout-<time>-<id>.jsonl` | a rollout whose first line's `source` is `cli` or `vscode` | `codex resume <id>` / `codex fork <id>` |
| `t3` | the Tool's OSC 367 report | T3 | a thread T3 lists (`isListedThreadLineage`) | T3 |

- **A transcript T3 made belongs to a `t3` chat, never to an agent owner**: a Claude transcript whose `entrypoint` is `t3-code` is not a `claude` chat.
- **Never write to an owner's store.** Dormouse reads history and runs the agent's own resume and fork commands; it never edits, moves, or deletes a transcript.
- **Must skip transcript entries it does not recognize**, never fail on them: the formats are the agents' own and undocumented, and `read` serves them to a model (rationale).

### Which chat a Surface shows

- **A terminal Surface shows the chat of its outermost agent process**: the shallowest descendant of its PTY whose executable `CODING_AGENTS` names. An agent another agent runs, such as Codex under Claude's Codex plugin, is its own chat, not the Surface's.
- **Must not add a process-table scan to a plain `dor list`.** The host finds the agent's pid once per agent command, a command shell integration reports as a known agent's (`docs/specs/terminal-state.md` -> "Supported OSC Inputs"), and reads that pid's live chat at listing time, since one process can move between chats (rationale).
- **A Tool Surface shows the chat its run last reported** over OSC 367 (`docs/specs/dor-tool.md` -> "OSC 367"). A Tool showing several chats, such as a thread list, reports none.
- A browser Surface shows none.
- Several Surfaces may show one chat, such as two terminals resuming one session; [One live place](#one-live-place) says which one drives it.

### Handles

Extends `docs/specs/dor-cli.md` -> "Handle Model".

- **Every `dor chat` verb takes a chat handle or a Surface target; a Surface target means the chat that Surface shows.** A Surface showing none fails with `NO_CHAT`, `read` excepted ([Verbs](#verbs)).
- **Every Surface verb takes a chat handle as the Surface showing it**, so `dor kill chat:…`, `dor move chat:…`, and `dor set chat:… --focus` work. **A chat no Surface shows fails, naming `dor chat open`; a chat several Surfaces show fails, listing their ids.**
- **Never accept a chat id without its owner**: a bare id is refused, naming the `chat:<owner>_<id>` form.

### dor list

- **Every `dor list` row carries `chat`: the handle of the chat its Surface shows, or `null`.** Text rows tag it as `[chat:…]`.
- `dor list` lists Surfaces with their chats; `dor chat list` lists chats with their Surfaces, including chats no Surface shows.

### Verbs

| Verb | Does | Needs |
| --- | --- | --- |
| `list` | User chats of every owner, newest first; `--all` adds subagents and headless runs; `--owner`, `--cwd`, `--live` filter | — |
| `show` | Owner, id, cwd, name, live status, the Surfaces showing it, its parent, its last update | — |
| `read` | The transcript: the latest turns by default, `--full` for all, `--json` for the owner's entries | — |
| `open` | Reveals a Surface showing the chat; else resumes it in a new Surface. `--no-start` only reveals | T3, for `t3` |
| `fork` | A new Surface on a branch of the chat, same agent | T3, for `t3` |
| `send` | Submits a message to the chat | a live chat |
| `await` | Waits until the chat's turn finishes or blocks | a live chat |
| `interrupt` | Stops the chat's turn, leaving it open | a live chat |
| `adopt` / `eject` | Moves a chat into T3 / out of T3 ([T3](#t3)) | T3 |

- **`read` on a Surface that shows no chat must return its screen text, its first line saying so**, so "read surface:N" is one command whatever runs there (rationale).
- **`open` and `fork` place their Surface as `dor split` does**, beside the caller, and take `--workspace`. **`open` must resume a chat in its recorded cwd**: Claude finds a session only from the directory that made it.
- **`send` to a terminal chat types the message into the Surface showing it and submits it**; to a `t3` chat it goes through T3.
- **`await` on a terminal chat ends on the conditions of `dor await --until rest`** and keeps `dor await`'s exit codes.
- **Never approve or deny an owner's permission request from a `dor chat` verb.** A blocked chat waits for a person.
- **Never delete or archive a chat.** Closing its Surface stops its process; `open` brings it back.
- Failures add three codes to `dor`'s set: `NO_CHAT` (the target shows no chat), `NOT_LIVE` (`send`, `await`, or `interrupt` on a chat nothing is running), and `OWNER_UNAVAILABLE` (a `t3` verb other than `read` while T3 is not running).

### One live place

- **Never run a second process on a live chat's history.** `open` reveals a Surface already showing the chat instead of resuming it again, and Dormouse never resumes a chat headless.
- **Must drive a live chat through the one Surface or owner running it.** When several Surfaces show one chat, `open` reveals the most recently focused, and `send`, `await`, and `interrupt` fail, listing them.

### T3

[T3 Code](https://github.com/pingdotgg/t3code) is the `t3` owner, reached through the `ttt` and `ttt-thread` Tools of `diffplug/dor-ttt`.

- **Must reach T3 only through its published surfaces** (its CLI, MCP endpoint, and wire contracts), never its database.
- **Must remember each `t3` chat's native session ids whenever T3 reports them**, so `read` can fall back to those transcripts, read only, while T3 is not running.
- `adopt chat:claude_…` or `adopt chat:codex_…` creates a T3 thread from the native session (T3's `importedNativeThread`) and prints its `chat:t3_` handle; the native handle's `show` then names its new owner.
- `eject chat:t3_…` resumes the chat's latest native session in a new terminal Surface, as a `claude` or `codex` chat, and leaves the T3 thread as it was.

### Open questions

- Which `source` a rollout carries when T3 drives Codex, so a `codex` listing leaves it to `t3`.
- After `eject`, T3 can still resume the same session, making two writers; whether `eject` should archive the T3 thread, a write to T3, or only warn.
- Whether Claude's per-process record says that a chat is blocked on a permission, or only the screen and `OSC 7501` do (`docs/compatible-agents.md` -> "Agent status").
