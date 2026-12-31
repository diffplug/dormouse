# dor list

Invocation: `dor list --help`

```text
USAGE
  dor list [--workspace ref|--all] [--window ref] [--kind terminal|browser|tool] [--view paned|zoomed|minimized] [--command text] [--cwd path] [--port number] [--ports] [--json]
  dor list --workspaces [--window ref] [--json]
  dor list --help

Lists every Surface in the current Workspace — terminals and browser Surfaces, including minimized ones (view "minimized").

Text output starts with the layout line: layout, then the Workspace's panes as a layout expression, the grammar dor arrange takes (minimized Surfaces are not in it, and zoom does not change it). Filters never remove it. Then one row per Surface: a * marks the focused Surface, then its id (surface:<n>, the handle every command takes), kind, render mode ("-" for terminals), view with its size (a terminal's columns x rows, else its pane in CSS pixels, as 640x480px; the size the layout settles at, even mid-animation; none when minimized), location (cwd for terminals, URL for browser Surfaces), and title. Trailing tags: (you) for the calling terminal, [ringing], [todo], its program status ([blocked: permission|question|auth] or [blocked], [error], or [done] as its program reports over OSC 7501; [working 75%] or [working] while it reports work, while OSC 9;4 progress runs, or while a known coding agent paints output), [awaited] while a dor await is parked on it, [preview] for the Workspace's preview slot (dor open --preview), [chat:<owner>_<id>] for the agent chat a terminal runs or a Tool shows, and listening ports with --ports.

--ports adds each terminal's listening TCP ports. Each listing costs the host one scan of its process table and listening sockets, so it is opt-in; remote sessions report none.

--port <number> filters to terminal Surfaces listening on that port. It implies the same opt-in port scan as --ports, includes port details in JSON, and shows port tags in text output.

Filters are ANDed. --command is an exact match against the running command line reported by shell integration, which JSON rows carry as command_line (command is its short label). --cwd resolves to an absolute path like dor ensure --cwd, relative to the invoking shell's PWD when available.

JSON output (--json) gives each row its id, has_terminal (a PTY), and has_browser (a browser renderer) — gate on those, not on kind, so a Surface that has both still matches — and the preview slot's row adds preview: true. A paned or zoomed row adds size: { cols, rows } for a terminal, else { width, height } in CSS pixels. Each row's program is that status ({ state, kind, progress }, state one of blocked, error, done, or working), or null when it shows none. Each row's chat is the handle of the agent chat its terminal runs (chat:claude_<id> or chat:codex_<id>), read from the agent's own files, or of the chat a Tool reports it shows (chat:t3_<id> for a T3 Code thread), or null. A named Tool's row adds tool_name and tool_scope (project, user, or builtin), and a project or user Tool's adds tool_origin.file, the dormouse.yml that declares it; an imported user Tool's adds tool_origin.imported_by, the user file importing it, and tool_origin.entry, its name in tool_origin.file when that differs. It adds top-level caller_surface_id and focused_surface_id — the calling and focused Surfaces, null when neither is in the list — plus workspace_id, window_ref, layout (the layout line's expression), and a host block (app, workspace, cli_js_path, node_path): the identity dump dor identify used to print.

--workspace <ref> lists another Workspace instead, in this window or another: its id workspace:<id> or workspace-name:<name>, which resolves only when exactly one Workspace carries that name. Bare references are refused. --window <ref> lists another window's Surfaces or Workspaces (window:main, window:ws-2).

--all lists every Workspace of this Window, grouped under a Workspace header tagged [sidebar] for the Window's pinned sidebar and [shown] while on screen, then its layout line — every Workspace keeps both, including one holding nothing and one the filters emptied. Ids are unique across the groups, and a row from another Workspace is targeted by its id as it stands. Only the active Workspace's selection carries the focus marker; each JSON row adds workspace_id, and the payload adds a workspaces array, each with its layout, plus caller_workspace_id/focused_workspace_id.

--workspaces prints the Workspace overview instead of any Surface: one row per Workspace with the active marker, its name, [sidebar] for the Window's pinned sidebar, [shown] while on screen, [ringing]/[todo] when any member Surface is, and [attention N] for the number owing it. It takes --json and --window, and no other flag.

Text output:
  layout  surface:1 50% | surface:2 50%
  * surface:1  terminal  -                         paned 118x52     /Users/me/projects/site  pnpm dev  :5173
    surface:2  browser   agent-browser-screencast  paned 640x480px  http://localhost:5173    Vite App

  workspace:1  agent  [sidebar]  [shown]  [active]
    layout  surface:1
    * surface:1  terminal  -  paned 118x52  /Users/me/projects/site  claude

  * workspace:1  agent  [sidebar]  [shown]
    workspace:2  site   [shown]  [ringing]  [attention 1]

FLAGS
     [--all]         List every Workspace, grouped by a Workspace header.
     [--command]     Exact running command to match.
     [--cwd]         Working directory to match.
     [--json]        Print a JSON result or error object.
     [--kind]        Surface kind to show.
     [--port]        Show terminal Surfaces listening on this TCP port.
     [--ports]       Include each terminal's listening ports.
     [--view]        Surface view to show.
     [--workspace]   Workspace id or exact workspace-name: reference.
     [--workspaces]  Print the Workspace overview instead of Surfaces.
     [--window]      Another window to list, by its window:<label> reference (window:main, window:ws-2).
  -h  --help         Print help information and exit
      --             All subsequent inputs should be interpreted as arguments

```
