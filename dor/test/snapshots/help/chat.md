# dor chat

Invocation: `dor chat --help`

```text
USAGE
  dor chat list [--all] [--owner claude|codex|t3] [--cwd path] [--live] [--limit n] [--json]
  dor chat show <chat|surface> [--json]
  dor chat read <chat|surface> [--turns n|--full] [--json]
  dor chat open <chat> [--no-start] [--workspace ref] [--json]
  dor chat fork <chat|surface> [--focus] [--workspace ref] [--json]
  dor chat --help

A chat is one agent conversation, named chat:<owner>_<id> by its owner's own id, so the handle outlives every Surface that shows it and Dormouse itself: a Claude Code or Codex session, read from the agent's own files and never written, or a T3 Code thread (chat:t3_<thread>), reached through the running T3 Code. dor list names the chat each terminal runs and each ttt Tool shows. While T3 Code is not running, its chats fail with OWNER_UNAVAILABLE and list leaves them out.

A <chat|surface> target is a chat handle, or any Surface target dor read takes, meaning the chat that Surface shows. A terminal showing none fails with NO_CHAT, except for read.

list prints chats newest first: those a person started, of every owner; --all adds SDK and headless runs and Codex subagents. --owner keeps one owner's, --cwd those started in a directory (resolved like dor list --cwd), --live those a Surface shows, and --limit caps the rows (default 20). Each row names the Surfaces showing that chat when a host answers.

show prints a chat's owner, id, name, cwd (a T3 thread's project folder), last update, transcript file (none for T3), parent chat, and the Surfaces showing it, most recently focused first, as list does.

read prints the chat's latest 10 turns (--turns n, or --full for all): each person's message, then the agent's replies, with one line per tool call. Tool output and reasoning are left out; the transcript file has them. read on a Surface that shows no chat prints its screen and scrollback instead (the last 200 lines, or all with --full), its first line saying so, so "read surface:N" works whatever runs there.

open reveals the Surface showing the chat that most recently had focus; when none does, it resumes the chat in a new terminal Surface beside the caller (--workspace to place it in another Workspace), in the directory the chat started in, since that is where an agent finds its sessions. A live chat never gets a second process. A T3 chat opens in a ttt Tool Surface instead, through dor-ttt. --no-start only reveals, failing when no Surface shows the chat. fork starts a new Surface on a branch of the chat, with the same agent (T3 makes a T3 chat's branch, as a new thread), leaving focus where it is unless --focus; the original is left as it was. Either prints the new Surface with command_state unconfirmed: the agent may not have started yet.

Every other dor command's Surface target (read, send, kill, split --from, ...) takes a chat handle too, meaning the one Surface that shows it; none or several fail, naming them.

JSON output: open gives { status (revealed or opened), surface_id, chat }, and fork { status: forked, surface_id, source_chat, plus chat for a T3 fork }, each new Surface with command_state; list gives { chats: [...] }; show gives the chat; read gives { chat, turns, total_turns, messages: [{ role, text }] }, role one of user, assistant, tool, or summary (a compaction's recap), or { chat: null, surface_id, text } for a Surface's screen. A chat is { chat, owner, id, name, cwd, updated, transcript, parent, user, surfaces }.

FLAGS
     [--json]       Print a JSON result or error object.
     [--all]        list: include chats no person started.
     [--owner]      list: only this owner's chats.                           [claude|codex|t3]
     [--cwd]        list: only chats started in this directory.
     [--live]       list: only chats a Surface shows.
     [--limit]      list: at most this many chats.
     [--turns]      read: this many of the latest turns.
     [--full]       read: the whole chat.
     [--no-start]   open: only reveal a Surface already showing the chat.
     [--focus]      fork: focus the new Surface.
     [--workspace]  open, fork: the Workspace a new Surface goes in.
  -h  --help        Print help information and exit
      --            All subsequent inputs should be interpreted as arguments

ARGUMENTS
  args...  Action, then its target.

```
