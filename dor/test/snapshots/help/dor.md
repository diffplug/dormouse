# dor

Invocation: `dor --help`

```text
USAGE
  dor split [--left|--right|--up|--down|--auto] [--focus] [--json] [--minimize] [--from handle] [--workspace ref] [-- <command>...]
  dor ensure [--focus] [--json] [--minimize] [--restart] [--from handle] [--cwd path] [--workspace ref] -- <command>...
  dor tool [--global] [--focus] [--json] [--minimize] [--fresh] [--from handle] [--cwd path] [--workspace ref] <name> [args...]
  dor tool --preview [--slot key] [--global] [--focus] [--json] [--from handle] [--cwd path] [--workspace ref] <name> [args...]
  dor tool [--focus] [--json] [--minimize] [--from handle] [--cwd path] [--workspace ref] -- <command>...
  dor tool [--global] [--focus] [--json] [--minimize] [--fresh] [--from handle] [--cwd path] [--workspace ref]
  dor tool --list [--global] [--cwd path] [--json]
  dor open [--focus] [--json] [--minimize] [--fresh] [--from handle] [--workspace ref] [--cwd path] [--tool name] [--preview] [--slot key] [<path>]
  dor version [--json]
  dor skill [--install] [--json] [<topic>]
  dor send <surface> (--text value | --key name | --stdin)... [--json] [--workspace ref]
  dor send <surface> --sequence json [--json] [--workspace ref]
  dor read <surface> [--json] [--lines count] [--scrollback] [--workspace ref]
  dor await <surface> --until condition [--json] [--timeout seconds] [--workspace ref]
  dor kill <surface> [--confirm-if-read text|--confirm-dangerously] [--json] [--workspace ref]
  dor reopen [--json]
  dor move <surface> <workspace>|--new-workspace [--workspace source] [--focus] [--dangerously-destroy-iframe-page-state] [--json]
  dor arrange <layout> [--minimize-others] [--workspace ref] [--json]
  dor set <surface>... [--view paned|zoomed|minimized] [--focus] [--title text] [--todo on|off] [--ringing off] [--preview off] [--workspace ref] [--json]
  dor iframe [--focus] [--json] [--minimize] [--from handle] [--fresh] [--workspace ref] <target>
  dor webview [--focus] [--json] [--minimize] [--from handle] [--fresh] [--workspace ref] <target>
  dor agent-browser [--key name|--session name|--surface handle] [--from handle] [--workspace ref] [--focus] [--minimize] [args...]
  dor playwright [--key name|--session name|--surface handle] [--from handle] [--workspace ref] [--focus] [--minimize] [args...]
  dor list [--workspace ref|--all] [--window ref] [--kind terminal|browser|tool] [--view paned|zoomed|minimized] [--command text] [--cwd path] [--port number] [--ports] [--json]
  dor list --workspaces [--window ref] [--json]
  dor workspace new|rename|close|switch|move [args...] [flags...]
  dor app restart [--json]
  dor chat [--json] [--all] [--owner claude|codex] [--cwd path] [--live] [--limit n] [--turns n] [--full] [--no-start] [--focus] [--workspace ref] <args>...
  dor --help

Dormouse bundles the dor CLI into every terminal it launches.

First-party --json prints one result object on stdout. Failures print {"error":{"code":"...","message":"..."}} and retain a nonzero exit status; stderr carries diagnostics. Error codes are INVALID_ARGUMENT (parsing), CONTROL_UNAVAILABLE (no host endpoint, or no host answered before the request was sent), COMMAND_FAILED (validation or execution), TIMEOUT, SURFACE_DIED, CANCELLED (a picker was dismissed), and NO_CHAT (dor chat's target shows no chat). Exit 1 means failure; await uses 2 for timeout and 3 for Surface death. Help stays text. Browser-provider output and exit status belong to the provider, except exit 4: the provider command succeeded but its browser Surface could not be opened, so do not repeat it blindly.

FLAGS
  -h --help  Print help information and exit
     --      All subsequent inputs should be interpreted as arguments

COMMANDS
  split          Create a new terminal surface by splitting an existing surface.
  ensure         Ensure one surface is running a command.
  tool           Run a command as a Dor Tool.
  open           Open a local file or folder with a Dor Tool (alias: o).
  version        Print the dor CLI version.
  skill          Print the Dormouse agent skill, or install its bootstrap stub.
  send           Send text or key input to a terminal surface.
  read           Read terminal text from a surface.
  await          Wait until a terminal surface finishes.
  kill           Kill a surface.
  reopen         Reopen the most recently closed surface, browser tab, workspace, or window.
  move           Move a surface to another workspace.
  arrange        Rearrange this workspace's panes.
  set            Set the view, focus, title, TODO, alert, or preview of surfaces.
  iframe         Open a target in an iframe surface.
  webview        Open a target in a native webview surface.
  agent-browser  Drive a browser surface via your agent-browser install.
  playwright     Drive a browser surface via your playwright CLI install.
  list           List Dormouse Surfaces.
  workspace      Create, rename, close, switch, or move Workspaces.
  app            Restart Dormouse Standalone, resuming supported agent sessions.
  chat           List, show, read, open, or fork agent chats.

```
