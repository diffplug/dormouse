# Chats

> - See `docs/specs/glossary.md` for canonical Surface / Session / Pane vocabulary. A chat is an agent's conversation: never a Dormouse Session, and it outlives every Surface that shows it.
> - Owns the `chat:` handle, the `chat` field of `dor list`, the `dor chat` verbs, and chat owners. Defers to `docs/specs/dor-cli.md` for handle grammar and request routing, to `docs/compatible-agents.md` for agent detection and resume, and to `docs/specs/dor-tool.md` for OSC 367.
> - Evidence: [chat.rationale.md](chat.rationale.md).

## Chat

A *chat* is one agent conversation, named by its *owner*: the program that drives it and keeps its history.

- **A chat's handle is `chat:<owner>_<id>`, split at the first `_`.** `<owner>` is a lowercase name from [Owners](#owners); `<id>` is the owner's own id, verbatim: `chat:claude_b06c73d8-f2de-40bc-a784-fcfbd2a23506`.
- **Never mint a chat id.** The handle is the owner's id, so it survives restarts, moves between Surfaces, and Dormouse being closed or uninstalled.
- A *user chat* is one a person started or typed into. Subagents, side chats, and headless runs are chats too, but never a Surface's.

## Owners

**Must name each agent's owner in the `chat` field of its `CODING_AGENTS` entry**; an agent without one has no chats, and a Surface running it shows `chat: null`. **Must read an owner's chats only in `dor`, through `CliHost.chats`**, since `cli-core` also loads in a browser.

`<config>` is the `dor` process's `CLAUDE_CONFIG_DIR`, else `~/.claude`; `<home>` is its `CODEX_HOME`, else `~/.codex`.

| Owner | History | User chat | A process's live chat |
| --- | --- | --- | --- |
| `claude` | `<config>/projects/<cwd>/<id>.jsonl` | a top-level transcript whose `entrypoint` is neither an SDK's (`sdk-*`) nor T3's (`t3-code`) | `sessionId` in `<config>/sessions/<pid>.json`, when its `pid` matches and its `entrypoint` is a user chat's |
| `codex` | `<home>/sessions/<date>/rollout-<time>-<id>.jsonl`, and `<home>/archived_sessions` | a rollout whose `source` is `cli` or `vscode` | the open user-chat rollout whose `session_meta` is newest; read by `lsof` on macOS and `/proc` on Linux, none elsewhere |

- **Never write to an owner's store.** Dormouse reads history and runs the agent's own commands; it never edits, moves, or deletes a transcript.
- **Must skip transcript entries it does not recognize**, never fail on them: the formats are the agents' own and undocumented (rationale).
- **Never resolve an id outside its owner's store**: an id is a file name, so one holding a path separator names no chat.

Source of truth: `CODING_AGENTS` in `dor-lib-common/src/coding-agents.ts`; `nodeChats` in `dor/src/chat.ts`.

## Which chat a Surface shows

- **A `terminal` Surface shows the chat of its outermost agent process**: the shallowest descendant of its PTY, breadth first, whose executable the `CODING_AGENTS` entry its running command matches names. An agent another agent runs, such as Codex under Claude's Codex plugin, is its own chat, not the Surface's.
- **Must ask the host only about a terminal whose running command is an agent with chats**, and **the host reads its process table at most once per settled command run**: it keeps one lookup for the run and its foreground process, a found process while it lives, and a miss only when read a few seconds into the run; a slow lookup leaves the row without a chat; `dor` reads the process's live chat at listing time, since one process can move between chats (rationale).
- Other Surfaces show none.
- Several Surfaces may show one chat, such as two terminals resuming one session.

Source of truth: `attachSurfaceAgents` in `lib/src/components/wall/surface-agents.ts`; `findAgentProcess` in `standalone/sidecar/pty-core.js`.

## dor list

**Every `dor list` row carries `chat`: the handle of the chat its Surface shows, or `null`.** Text rows tag it as `[chat:…]`.

Source of truth: `withChats` in `dor/src/commands/list.ts`.

## dor chat

| Verb | Does |
| --- | --- |
| `list` | User chats of every owner, newest first, once each, with the Surfaces showing it; `--all` adds the rest, and `--owner`, `--cwd`, `--live` filter |
| `show` | Owner, id, name, cwd, last update, transcript, parent chat, the Surfaces showing it |
| `read` | The latest turns, `--full` for all: each person's message, the agent's replies, one line per tool call |
| `open` | Reveals a Surface showing the chat; else resumes it in a new terminal Surface. `--no-start` only reveals |
| `fork` | A new terminal Surface on a branch of the chat, same agent, focused only with `--focus` |

- `show` and `read` take a chat handle or a Surface target (`docs/specs/dor-cli.md` -> "Handle Model"); a Surface target, refused where `dor read` refuses it, means the chat it shows. **A terminal showing none fails with `NO_CHAT`, `read` excepted.**
- **`read` on a Surface showing no chat returns its screen and scrollback**, its first line saying so, so "read surface:N" is one command whatever runs there (rationale).
- **Must refuse a chat handle whose owner is missing or unknown**, naming the `chat:<owner>_<id>` form.
- `open` and `fork` place their Surface as `dor split` does, beside the caller, take `--workspace`, and report its `command_state` (`docs/specs/dor-cli.md` -> "Command state"); `fork` names the chat it branched as `source_chat`. **Must start a resumed or forked chat in its recorded cwd, refusing when that is gone**: Claude finds a session only from the directory that made it.

| Owner | Resume | Fork |
| --- | --- | --- |
| `claude` | `claude --resume <id>` | `claude --fork-session --resume <id>` |
| `codex` | `codex resume <id>` | `codex fork <id>` |

Source of truth: `chatCommand` in `dor/src/commands/chat.ts`.

### One live place

- **Never give a live chat's history a second process**: `open` reveals a Surface already showing the chat (the one most recently focused, when several do) instead of resuming it again, and Dormouse never resumes a chat headless.
- **Must refuse to resume a chat any process runs**, where no Surface of this Window shows it (a Surface of another Window, or a terminal outside Dormouse), going by the owner's files: a Claude per-process record naming the chat whose pid runs, or a process holding any copy of the Codex rollout open. **Must fail, never resume, when the host cannot list the Window's Surfaces or those files cannot be read**, Codex's on Windows among them.

### Handles in Surface verbs

Every Surface target `dor` sends its host, a verb's own or a `--from` or `--surface`, takes a chat handle as the Surface showing it (a `dor arrange` operand excepted), resolved by `dor` against this Window's Surfaces (in VS Code, the caller's Workspace) before the request: **a chat none shows fails, naming `dor chat open`; a chat several show fails, listing them.**

Source of truth: `withChatTargets` in `dor/src/commands/chat.ts`.

## Future

**Scope: chat-wave-2** — in order:

1. Live status (working, blocked, idle) of terminal chats in `dor chat show` and `list`, and `read --json` with the owner's own entries.
2. `dor chat await`, `send`, and `interrupt`.

**Scope: chat-t3** — in order:

1. The `t3` owner ([T3](#t3)): the `ttt-thread` Tool of `diffplug/dor-ttt` reports its chat over OSC 367, and every verb on a `chat:t3_` handle goes through T3.
2. Reading a T3 chat from its providers' transcripts while T3 is not running.
3. `dor chat adopt` and `eject`.

**Scope: chat-agents** — unordered:

- Owners for the rest of `CODING_AGENTS` (Pi, GitHub Copilot, Antigravity, Warp, Cursor, Muse), as each agent's stores allow.
- A chat id carried by an agent's `OSC 7577` report (`docs/compatible-agents.md` -> "Program resume reports"), replacing the process lookup for an agent that reports one.
- Codex's live chat on Windows, where finding the rollout a process holds open needs another lookup.
- One `open` at a time per chat: two at once can both find it not running and resume it twice, until the host holds the handle from the check to the agent's start.
- An agent installed as a Node script, whose process is named `node`, not its command.
- An agent under Git Bash on Windows, whose MSYS exec breaks the parent chain the lookup walks; port scanning repairs it.
- Claude subagent transcripts by handle: `dor chat read --subagent`.
- A chat's other branches: `read` follows a transcript's file order, not the branch a rewind left current.

### Ownership

- The owner is the program that drives the chat, not the model behind it. A chat T3 drives is `chat:t3_…` while its turns run on Claude or Codex, and every verb on it goes through T3 (rationale).
- A transcript T3 made belongs to a `t3` chat, never to an agent owner: a Claude transcript whose `entrypoint` is `t3-code` is not a `claude` chat.
- Ownership changes only by `adopt` or `eject`. A T3 chat's Claude session resumed by hand in a terminal is a separate chat, `chat:claude_…`, whose `show` names the T3 chat it came from.
- A Tool Surface shows the chat its run last reported over OSC 367 (`docs/specs/dor-tool.md` -> "OSC 367"); a Tool showing several chats, such as a thread list, reports none.

### Verbs

| Verb | Does | Needs |
| --- | --- | --- |
| `send` | Submits a message to the chat | a live chat |
| `await` | Waits until the chat's turn finishes or blocks | a live chat |
| `interrupt` | Stops the chat's turn, leaving it open | a live chat |
| `adopt` / `eject` | Moves a chat into T3 / out of T3 ([T3](#t3)) | T3 |

- `open` and `fork` of a `t3` chat go through T3.
- `send` to a terminal chat types the message into the Surface showing it and submits it; to a `t3` chat it goes through T3.
- `await` on a terminal chat ends on the conditions of `dor await --until rest` and keeps `dor await`'s exit codes.
- A live chat is driven through the one Surface or owner running it: when several Surfaces show one chat, `send`, `await`, and `interrupt` fail, listing them.
- No `dor chat` verb approves or denies an owner's permission request. A blocked chat waits for a person.
- No verb deletes or archives a chat. Closing its Surface stops its process; `open` brings it back.
- Failures add two codes to `dor`'s set: `NOT_LIVE` (`send`, `await`, or `interrupt` on a chat nothing is running), and `OWNER_UNAVAILABLE` (a `t3` verb other than `read` while T3 is not running).

### T3

[T3 Code](https://github.com/pingdotgg/t3code) is the `t3` owner, reached through the `ttt` and `ttt-thread` Tools of `diffplug/dor-ttt`.

- Dormouse reaches T3 only through its published surfaces (its CLI, MCP endpoint, and wire contracts), never its database.
- Dormouse remembers each `t3` chat's native session ids whenever T3 reports them, so `read` can fall back to those transcripts, read only, while T3 is not running.
- `adopt chat:claude_…` or `adopt chat:codex_…` creates a T3 thread from the native session (T3's `importedNativeThread`) and prints its `chat:t3_` handle; the native handle's `show` then names its new owner.
- `eject chat:t3_…` resumes the chat's latest native session in a new terminal Surface, as a `claude` or `codex` chat, and leaves the T3 thread as it was.

### Open questions

- Which `source` a rollout carries when T3 drives Codex, so a `codex` listing leaves it to `t3`.
- After `eject`, T3 can still resume the same session, making two writers; whether `eject` should archive the T3 thread, a write to T3, or only warn.
- Whether Claude's per-process record says that a chat is blocked on a permission, or only the screen and `OSC 7501` do (`docs/compatible-agents.md` -> "Agent status").
