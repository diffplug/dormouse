# The Dor Tool protocol

> **Status: draft for 0.1.** This is the protocol as Dormouse implements it today. It is not published yet and may change before it is.

A **Dor Tool** is a command that runs in a terminal and serves a page. A **host** is a terminal that runs the command and shows its page in the same pane. [Dormouse](https://dormouse.sh) is the first host. This document is what a second host, or a Tool written without this repository's packages, needs to agree on.

The two sides talk over four channels, each one-way:

| Channel | Direction | Carries |
| - | - | - |
| Escape sequences in the Tool's terminal output | Tool to host | everything the Tool tells the host |
| The URL of the page's first request | host to Tool | a state to restore |
| One HTTP request to the Tool's own port | host to Tool | "save now" |
| The terminal's interrupt | host to Tool | "stop now" |

```mermaid
flowchart LR
  subgraph tool [Tool]
    process[process]
    page[page]
  end
  subgraph host [Host]
    terminal[terminal]
    webview[webview]
    prompt[unsaved prompt]
  end
  process -. serves .-> page
  process -- "OSC 367: serve, state, open, dehydrate" --> terminal
  terminal -- "interrupt: stop now" --> process
  webview -- "first URL, with rehydrate" --> page
  prompt -- "POST: save now" --> process
```

## What a host must do

A Tool never asks what its host supports. It sends the messages it has a use for, and a Tool that never sends one never sees what that message brings. So the burden is on the host: **a host does everything a Tool would notice missing.**

| A Tool sends | Every host |
| - | - |
| `serve` | shows the page |
| `state`, and a `save` path | marks the pane unsaved, asks before closing it, and can ask the Tool to save |
| `open` | opens the named file, however that host opens files |
| `open` with `disposition: "current"` | replaces the Tool in its own pane with the target, keeps a history, and offers Back and Forward once there is one |
| `open` with `disposition: "other"` | opens the target in another pane |

A host may leave out only what a Tool cannot notice:

| A Tool sends | A host may |
| - | - |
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
- No other terminal uses the number. The published sequence lists of xterm, iTerm2, WezTerm, ConEmu, mintty and DomTerm, and the terminfo.dev table, were read in 2026-12; none assigns `OSC 367`, and the nearest is mintty's `OSC 440`. A terminal that is not a host ignores it, as terminals do every `OSC` they do not know.

Terminal output is not trusted. A file printed with `cat`, or a program on another machine, can write these bytes too. A host must act on a message only when it comes from the output of a command the host itself started as a Tool, while that command is running. It must treat every field as untrusted text: bound it, drop control characters, and never let a path name another machine.

### `serve`

Written once the Tool's server is listening, and again whenever a field changes.

| Field | Type | Meaning |
| - | - | - |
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
| - | - | - |
| `path` | string | an absolute local path: starting with `/`, or a drive letter followed by `:\` or `:/`; at most 2,048 characters, with no control character (C0, DEL, C1) |
| `preview` | boolean | open in the host's reusable preview pane, if it has one; default `false` |
| `disposition` | `"current"` or `"other"` | a link between documents: replace this Tool's pane, or use another pane |
| `fragment` | string | a heading in the target, at most 2,048 characters, with no control character; needs a `disposition` |

A `disposition` never combines with `preview`. The Tool gets no answer.

A link from one document to a heading in another, then Back:

```mermaid
sequenceDiagram
  participant A as Tool on a.md
  participant H as Host
  participant B as Tool on b.md
  Note over A: the user clicks a link to b.md, heading Second
  A->>H: open b.md, disposition current, fragment Second
  H->>A: interrupt
  A->>H: dehydrate, with its position
  Note over H: history is a.md with its state, then b.md
  H->>B: starts the Tool on b.md
  B->>H: serve
  H->>B: opens the page, rehydrate carries the fragment
  Note over H: offers Back
  Note over H: the user presses Back
  H->>B: interrupt
  B->>H: dehydrate, with its position
  H->>A: starts the Tool on a.md, rehydrate carries its state
```

### `dehydrate`

```json
{"v": 1, "state": {"tab": "open", "scroll": 1240}}
```

A small state the Tool writes just before it exits on the host's interrupt. `state` is any JSON value except `null`, and means nothing to the host, with one exception: `false` says nothing was kept. A host keeps only a payload written after its own interrupt, and hands it back unread.

## Saving

A Tool that announced a `save` path can be saved from the host's "unsaved changes" prompt.

1. The host sends `POST <save>` to the announced port on loopback, with `Content-Type: application/json`, the body `{"v":1}`, and no `Origin` header.
2. The Tool saves, then answers `200` with `{"v":1,"dirty":false}`, or with `{"v":1,"dirty":true,"error":"Disk full"}` to say why it could not.
3. The host counts it saved only on a 2xx reply with `dirty: false` and no `error`. It waits at most 15 seconds, follows no redirect, and reads at most 4,096 bytes.

```mermaid
sequenceDiagram
  participant P as Tool's page
  participant T as Tool's process
  participant H as Host
  T->>H: serve, with a save path
  P->>T: an edit
  T->>H: state, dirty true
  Note over H: marks the pane unsaved
  Note over H: the user closes the pane and picks Save
  H->>T: POST to the save path
  T->>P: save, in the Tool's own way
  T-->>H: 200, dirty false
  Note over H: closes the pane
```

**Put an unguessable token in the `save` path, made fresh each run.** Any page open in the user's browser can reach a loopback port, and the token is all that keeps such a page from asking. A browser always sends `Origin` on a cross-site POST, so a Tool should also refuse a save request that carries one.

## Stopping and restoring

A host stops a Tool with the terminal's interrupt, the one a person sends by pressing Ctrl+C at a running command: the Tool's process receives `SIGINT`, or `CTRL_C_EVENT` on Windows.

- **This is not the copy shortcut.** A key pressed in the Tool's page belongs to the page. A host never turns it into an interrupt, so copying in a page never stops a Tool.
- **A Tool cannot tell the host's interrupt from a person's.** Both mean stop.
- **A Tool with a terminal interface that reads keys itself** receives the interrupt as the byte `0x03`, with no signal. If it announced `dehydrate: true` it must treat that byte as stop, so it cannot use Ctrl+C for anything else.

A Tool that announced `dehydrate: true` promises that its arguments alone start it correctly. Such a Tool may write one [`dehydrate`](#dehydrate) message before it exits. The state only adds fidelity: a scroll position, an open tab. It is never a document; unsaved work belongs to [`state` and saving](#saving).

A host may stop such a Tool whenever it is out of sight, and must not stop one that reported `dirty: true` or announced `persist: "never"`.

### Restoring state

The next run of that Tool gets its state back in the URL of its page's first request. The host appends one query parameter to the path the Tool announced:

```
http://127.0.0.1:<port><path>?rehydrate=<percent-encoded JSON>
```

The JSON is `{"v": 1, "state": ...}`, the object the Tool wrote. When a link named a heading it also has `"fragment": "..."`, and it may have a fragment with no state. A path that already has a query gets the parameter after `&`.

- **A host sends it once**, on the first load of that run. The URL it remembers for the pane, and any reload, never carries it.
- **A Tool reads it from that first request only**, and starts from its arguments when it is absent or unreadable. A missing, malformed, or oversized state is never an error.
- **A host sends no parameter when its encoded value is over 4,096 characters**, since a server may refuse a longer URL. The state and the fragment are both lost, and the run starts from its arguments. A Tool with more to keep can write a file and put its path in the state; what that file holds is the Tool's own risk.
- **A state of exactly `false` means nothing was kept.** A host leaves `state` out for it, and sends a parameter only if a fragment remains. A Tool can write `false` on the interrupt to say it has nothing to restore.
- **A Tool with no page gets nothing back.** It can still announce `dehydrate: true` and be stopped; it starts from its arguments.

A Tool stopped while hidden, and shown again:

```mermaid
sequenceDiagram
  participant T as Tool, first run
  participant H as Host
  participant N as Tool, next run
  T->>H: serve, dehydrate true
  Note over H: the pane goes out of sight
  H->>T: interrupt
  T->>H: dehydrate, with a state
  Note over T: exits
  Note over H: keeps the state in memory
  Note over H: the pane is shown again
  H->>N: starts the same command
  N->>H: serve
  H->>N: opens the page, rehydrate on the first URL
  Note over N: restores from the state
```

## Not in 0.1

- **Declaring and starting a Tool.** Each host has its own way. Dormouse reads a `dormouse.yml` and runs `dor tool <name>`; the [README](README.md) shows both. A second host may read the same file or not.
- **Theme.** Dormouse gives a Tool's page its colors by rewriting the page as it passes through a proxy, publishing `--vscode-*` CSS variables, a body class, and a `dormouse:theme` event. None of that is protocol yet. A page should give every variable a fallback and follow `prefers-color-scheme` without one. The theme enters the protocol in 0.2.
- **`X-Dormouse-Preserve-CSP`.** A response header that tells Dormouse's proxy to keep the page's own Content Security Policy. It goes with the theme.
