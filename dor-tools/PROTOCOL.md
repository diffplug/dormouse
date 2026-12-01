# The Dor Tool protocol

> **Status: draft for 0.1.** This describes the protocol as 0.1 will publish it. Two names in it are not built yet and are marked where they appear: the `dortool` command (today `dor tool`, in Dormouse) and `DORTOOL_DEHYDRATE` (today `DORMOUSE_DEHYDRATE`).

A **Dor Tool** is a command that runs in a terminal and serves a page. A **host** is a terminal that runs the command and shows its page in the same pane. [Dormouse](https://dormouse.sh) is the first host. This document is what a second host, or a Tool written without this repository's packages, needs to agree on.

The two sides talk over four channels, each one-way:

| Channel | Direction | Carries |
|---|---|---|
| Escape sequences in the Tool's terminal output | Tool to host | everything the Tool tells the host |
| An environment variable, set when the host starts the Tool | host to Tool | a state to restore |
| One HTTP request to the Tool's own port | host to Tool | "save now" |
| The terminal's interrupt | host to Tool | "stop now" |

A fifth, the `dortool` command, lets a Tool ask its host one question. Only hosts that start a Tool inside a shell that is already running need it; see [Restoring state](#restoring-state).

## What a host must do

A Tool never asks what its host supports. It sends the messages it has a use for, and a Tool that never sends one never sees what that message brings. So the burden is on the host: **a host does everything a Tool would notice missing.**

| A Tool sends | Every host |
|---|---|
| `serve` | shows the page |
| `state`, and a `save` path | marks the pane unsaved, asks before closing it, and can ask the Tool to save |
| `open` | opens the named file, however that host opens files |
| `open` with a `disposition` | replaces the Tool in its own pane with the target, keeps a history, and offers Back and Forward once there is one |

A host may leave out only what a Tool cannot notice:

| A Tool sends | A host may |
|---|---|
| `dehydrate: true` | stop the Tool while it is out of sight and start it again later with its state; a host that never stops a Tool has left nothing out |
| `open` with `preview` | reuse one preview pane; a host without one opens the file as any other |

## Messages

A Tool writes a message to its terminal as one escape sequence:

```
ESC ] 367 ; <verb> ; <json> BEL
```

- `<verb>` is `serve`, `state`, `open`, or `dehydrate`.
- `<json>` is one JSON object of at most 4,096 characters, with `"v": 1`. `serve` alone may omit `v`. A host ignores a message whose `v` it does not speak.
- A host consumes every `OSC 367` sequence, including malformed ones and verbs it does not know, shows none of it, and never replies.

Terminal output is not trusted. A file printed with `cat`, or a program on another machine, can write these bytes too. A host must act on a message only when it comes from the output of a command the host itself started as a Tool, while that command is running. It must treat every field as untrusted text: bound it, drop control characters, and never let a path name another machine.

### `serve`

Written once the Tool's server is listening, and again whenever a field changes.

| Field | Type | Meaning |
|---|---|---|
| `port` | integer, 1 to 65535 | the loopback port to show |
| `path` | string | the path and query to open on that port; default `/` |
| `save` | string | the path and query on that port for the [save request](#saving) |
| `dehydrate` | boolean | `true`: this run can be stopped and restarted from its arguments alone |
| `persist` | `"respawn"` or `"never"` | `"never"` forbids stopping this run; `"respawn"` is the default |
| `key` | array of 1 to 8 strings, each at most 512 characters | relabels the Tool's own pane; it never merges two panes |
| `name` | string | reserved; hosts read and ignore it |

- `path` and `save` are at most 2,048 characters, start with exactly one `/`, and hold no backslash, space, or control character (C0, DEL, C1). A host ignores an invalid one and keeps the rest of the message.
- A `serve` with no `port` is valid when it states `key`, `dehydrate`, or `persist`: a Tool with no page can still say how it stops.
- **A host must show a port only if the Tool's own process tree is listening on it.** `serve` chooses among the Tool's ports; it never grants access to another program's.

### `state`

```json
{"v": 1, "dirty": true}
```

Written whenever the Tool's unsaved state changes. A host starts each run not knowing, takes the latest report, and forgets it when the run ends. A report is never a save and never permission to stop the Tool.

### `open`

```json
{"v": 1, "path": "/abs/notes/todo.md", "preview": true}
{"v": 1, "path": "/abs/notes/other.md", "disposition": "current", "fragment": "Second heading"}
```

| Field | Type | Meaning |
|---|---|---|
| `path` | string | an absolute local path: starting with `/`, or a drive letter followed by `:\` or `:/`; at most 2,048 characters, with no control character (C0, DEL, C1) |
| `preview` | boolean | open in the host's reusable preview pane, if it has one; default `false` |
| `disposition` | `"current"` or `"other"` | a link between documents: replace this Tool's pane, or use another pane |
| `fragment` | string | a heading in the target, at most 2,048 characters, with no control character; needs a `disposition` |

A `disposition` never combines with `preview`. The Tool gets no answer.

### `dehydrate`

```json
{"v": 1, "state": {"tab": "open", "scroll": 1240}}
```

A small state the Tool writes just before it exits on the host's interrupt. `state` is any JSON value except `null`, and means nothing to the host. A host keeps only a payload written after its own interrupt, and hands it back unread.

## Saving

A Tool that announced a `save` path can be saved from the host's "unsaved changes" prompt.

1. The host sends `POST <save>` to the announced port on loopback, with `Content-Type: application/json`, the body `{"v":1}`, and no `Origin` header.
2. The Tool saves, then answers `200` with `{"v":1,"dirty":false}`, or with `{"v":1,"dirty":true,"error":"Disk full"}` to say why it could not.
3. The host counts it saved only on a 2xx reply with `dirty: false` and no `error`. It waits at most 15 seconds, follows no redirect, and reads at most 4,096 bytes.

**Put an unguessable token in the `save` path, made fresh each run.** Any page open in the user's browser can reach a loopback port, and the token is all that keeps such a page from asking. A browser always sends `Origin` on a cross-site POST, so a Tool should also refuse a save request that carries one.

## Stopping and restoring

A host stops a Tool with the terminal's interrupt, the one a person sends by pressing Ctrl+C at a running command: the Tool's process receives `SIGINT`, or `CTRL_C_EVENT` on Windows.

- **This is not the copy shortcut.** A key pressed in the Tool's page belongs to the page. A host never turns it into an interrupt, so copying in a page never stops a Tool.
- **A Tool cannot tell the host's interrupt from a person's.** Both mean stop.
- **A Tool with a terminal interface that reads keys itself** receives the interrupt as the byte `0x03`, with no signal. If it announced `dehydrate: true` it must treat that byte as stop, so it cannot use Ctrl+C for anything else.

A Tool that announced `dehydrate: true` promises that its arguments alone start it correctly. Such a Tool may write one [`dehydrate`](#dehydrate) message before it exits. The state only adds fidelity: a scroll position, an open tab. It is never a document; unsaved work belongs to [`state` and saving](#saving).

A host may stop such a Tool whenever it is out of sight, and must not stop one that reported `dirty: true` or announced `persist: "never"`.

### Restoring state

The next run of that Tool looks for its state in this order:

1. **The environment.** A host that starts the run as a new process sets `DORTOOL_DEHYDRATE` to the payload, the same JSON object the Tool wrote. **Not built yet:** today the variable is `DORMOUSE_DEHYDRATE`.
2. **Asking.** A host that types the Tool's command into a shell that is already running cannot set a variable for it. The Tool runs `dortool --rehydrate`, which prints one JSON line with `"v": 1` and either or both of `state` (the Tool's own payload) and `fragment` (the heading a link named), or prints nothing. It answers once.
3. **Neither.** The Tool starts from its arguments.

A missing, malformed, or oversized state always means "start from arguments", never an error.

## The `dortool` command

**Not built yet:** today this is `dor tool`, part of Dormouse's own command. A host puts `dortool` on the `PATH` of every terminal it starts.

| Command | For | Does |
|---|---|---|
| `dortool <name> [args...]` | a person or an agent | runs the Tool declared under that name |
| `dortool --list` | a person or an agent | prints the Tools declared for the current directory |
| `dortool --rehydrate` | a running Tool | prints what is held for the caller's pane, a state, a heading, or both; see [Restoring state](#restoring-state) |

A host may add commands and flags of its own.

## Declaring a Tool

A Tool is an entry under `tools:` in a `dormouse.yml`.

```yaml
tools:
  # This project's dev server.
  dev:
    run: npm run dev
    port: auto
    prespawn_dedupe: [dev, $HERE]
```

| Key | Meaning |
|---|---|
| the comment above the name | the Tool's description, shown by `dortool --list` |
| `run` | a string is literal shell syntax and takes no arguments; a list is the command's words, with substitutions |
| `port` | `announced` (the default) shows nothing until a `serve`; `auto` shows the one port the command opens |
| `prespawn_dedupe` | the Tool's identity: running it again shows the pane already open |
| `from`, `tool` | import an entry from the `dormouse.yml` in another folder, in place of `run` |

Substitutions in a `run` list and in `prespawn_dedupe`:

| Name | Value |
|---|---|
| `$HERE` | the folder of this `dormouse.yml` |
| `$CWD` | the caller's folder |
| `$TARGET` | the one file or folder argument, as an absolute path |
| `$ARGS` | as a whole element, every argument; without `$ARGS` or `$TARGET`, arguments are appended |

A host looks for the nearest `dormouse.yml` at or above the current folder, then the user's own (`$XDG_CONFIG_HOME/dormouse/dormouse.yml`, else `~/.config/dormouse/dormouse.yml`). A project's file runs nothing until the user has approved that project; the user's own file needs no approval, and may import.

## Not in 0.1

- **Theme.** Dormouse gives a Tool's page its colors by rewriting the page as it passes through a proxy, publishing `--vscode-*` CSS variables, a body class, and a `dormouse:theme` event. None of that is protocol yet. A page should give every variable a fallback and follow `prefers-color-scheme` without one. The theme enters the protocol in 0.2.
- **`X-Dormouse-Preserve-CSP`.** A response header that tells Dormouse's proxy to keep the page's own Content Security Policy. It goes with the theme.
- **`render` and `viewport`** keys in `dormouse.yml`, which choose among Dormouse's ways of showing a page.
- **`open:` rules** in `dormouse.yml`, which choose a Tool for a file.

## Open questions

- **The number.** `OSC 367` has not been checked against the private ranges other terminals use. It will be before 0.1.
- **Running `dortool` on Windows.** A program cannot safely start a `.cmd` file directly, so "a `dortool` on `PATH`" needs a second rule there: a real executable, or one variable naming the command.
- **The file name.** `dormouse.yml` names one host. A second host would read it as it is; whether the protocol also gives it a neutral name is undecided.
