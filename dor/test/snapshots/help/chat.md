# dor chat

Invocation: `dor chat --help`

```text
USAGE
  dor chat list [--all] [--owner claude|codex] [--cwd path] [--live] [--limit n] [--json]
  dor chat show <chat|surface> [--json]
  dor chat read <chat|surface> [--turns n|--full] [--json]
  dor chat --help

A chat is one agent conversation (Claude Code or Codex), named chat:<owner>_<id> by the agent's own session id, so the handle outlives every Surface that shows it and Dormouse itself. dor list names the chat each terminal runs. Chats are read from the agents' own files, never written.

A <chat|surface> target is a chat handle, or any Surface target dor read takes, meaning the chat that Surface shows. A terminal showing none fails with NO_CHAT, except for read.

list prints chats newest first: those a person started, of every owner; --all adds SDK and headless runs and Codex subagents. --owner keeps one owner's, --cwd those started in a directory (resolved like dor list --cwd), --live those a Surface shows, and --limit caps the rows (default 20). Each row names the Surfaces showing that chat when a host answers.

show prints a chat's owner, id, name, cwd, last update, transcript file, parent chat, and the Surfaces showing it.

read prints the chat's latest 10 turns (--turns n, or --full for all): each person's message, then the agent's replies, with one line per tool call. Tool output and reasoning are left out; the transcript file has them. read on a Surface that shows no chat prints its screen and scrollback instead (the last 200 lines, or all with --full), its first line saying so, so "read surface:N" works whatever runs there.

JSON output: list gives { chats: [...] }; show gives the chat; read gives { chat, turns, total_turns, messages: [{ role, text }] }, role one of user, assistant, tool, or summary (a compaction's recap), or { chat: null, surface_id, text } for a Surface's screen. A chat is { chat, owner, id, name, cwd, updated, transcript, parent, user, surfaces }.

FLAGS
     [--json]   Print a JSON result or error object.
     [--all]    list: include chats no person started.
     [--owner]  list: only this owner's chats.                           [claude|codex]
     [--cwd]    list: only chats started in this directory.
     [--live]   list: only chats a Surface shows.
     [--limit]  list: at most this many chats.
     [--turns]  read: this many of the latest turns.
     [--full]   read: the whole chat.
  -h  --help    Print help information and exit
      --        All subsequent inputs should be interpreted as arguments

ARGUMENTS
  args...  Action, then its target.

```
