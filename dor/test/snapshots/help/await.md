# dor await

Invocation: `dor await --help`

```text
USAGE
  dor await <surface> --until condition [--json] [--timeout seconds] [--workspace ref]
  dor await --help

Waits until a terminal surface finishes what it is doing, then reports why the wait ended. Lets an agent block on a peer it launched with `dor split` instead of polling `dor list` in a loop.

Prints no terminal text. Follow with `dor read` to see the screen.

--until says what counts as finished:
  rest  The surface no longer needs waiting on: its program reported that it is blocked on an answer, finished, or failed; its work stopped; the running command exited; or the surface sent a notification. Use for agents that keep running, such as claude or codex.
  exit  The running command exited, and nothing else. Use for builds, tests, and migrations, whose bell or progress bar can end before they do.

Waiting absorbs the alert. A surface that finishes while awaited does not ring the bell, speak an alarm, or notify a paired phone, and is not marked TODO — the wait already delivered the news.

Text mode prints the cause alone on stdout:
  blocked  The program is waiting on an answer: a permission, a question, or a sign-in. Answer it with dor send or ask the user.
  done     The program finished its turn.
  error    The program's turn failed.
  idle     Nothing is running, or work stopped without a result.
  exit     The running command exited.
  bell     The surface sent a notification (BEL, OSC 9, OSC 99, or OSC 777).

Under rest, a surface whose program is already blocked, finished, or failed when the wait starts resolves at once with that cause.

A one-line summary naming the cause and how long the wait took goes to stderr, so it stays out of the captured value: `done: program finished after 10m 15s`. The duration is how long this command blocked, not how long the surface had been working.

--timeout accepts whole seconds up to 86400 (24h). The default is 600.

JSON output:
  {
    "workspace_id": "workspace:1",
    "surface_id": "...",
    "cause": "done",
    "waited_ms": 615000,
    "detail": "program finished after 10m 15s"
  }

Exits 0 on any resolution, 2 on timeout, and 3 if the surface died before finishing. With --json, failures print an error object with a stable code (TIMEOUT or SURFACE_DIED) and message on stdout. The exit status and stderr explanation also report the failure.

Examples:
  dor await surface:3 --until rest
  dor await surface:3 --until rest && dor read surface:3
  dor await surface:3 --until exit --timeout 1800
  CAUSE=$(dor await surface:3 --until rest)

FLAGS
     [--json]       Print a JSON result or error object.
     [--timeout]    Seconds to wait before giving up. Default 600; max 86400.
      --until       What to wait for: rest or exit.
     [--workspace]  Workspace id or exact workspace-name: reference.
  -h  --help        Print help information and exit
      --            All subsequent inputs should be interpreted as arguments

ARGUMENTS
  surface  Surface to wait on.

```
