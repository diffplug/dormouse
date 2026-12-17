# Writing and changing Dor Tools

Read this when you are asked to create a Dor Tool or to improve a running one. It assumes `dor skill`: its two hard rules still hold, so run servers as Tools or with `dor ensure`, and look at pages only through `dor agent-browser` or `dor playwright`.

## What a Tool is for

A Tool gives the {user, agent, or both} a web UI that is pleasant to use. It may back that UI with a terminal program that is cheap in tokens for an agent, and it may build itself from source on every run, so that changing it is a matter of editing that source. A Tool has up to three faces:

- the page a person uses;
- the same page as an agent drives it, through a snapshot of its accessibility tree;
- optionally, a command or terminal UI an agent can use without rendering a page at all.

## Where a Tool lives

A Tool is an entry under `tools:` in a `dormouse.yml`. `dor tool --list` prints both files it reads: the nearest project file above your directory, and the user's own (`$XDG_CONFIG_HOME/dormouse/dormouse.yml`, else `~/.config/dormouse/dormouse.yml`).

```yaml
tools:
  # Review board for this repo's fixtures. Agents: `node board.mjs --json` in this folder prints the same data as text.
  board:
      # NOTE: the comment above a tool's name is parsed as the tool's description
      #       and is displayed in `dor tool --list`. State the tool's high-level purpose.
    run: [node, $HERE/board.mjs, $ARGS]
      # A list may use substitutions; a string is literal shell syntax and takes no arguments.
      #   $HERE    the directory of this dormouse.yml
      #   $CWD     the caller's directory
      #   $TARGET  the one local file or folder argument
      #   $ARGS    as a whole element, all arguments; without $ARGS or $TARGET they are appended
      # Any other $NAME is an error.
    render: agent-browser-screencast
      # iframe (the default), agent-browser-screencast, or playwright-screencast
    port: announced
      # announced (the default) frames nothing until the command announces its port with OSC 367.
      # auto frames the one port the command opens.
    prespawn_dedupe: [board, $HERE]
      # The Tool's identity: running it again reveals the running one instead of starting another.
      # Put $HERE in it so each checkout gets its own, and a whole $ARGS element to give each set of arguments its own.
    # viewport: pane-sync
      # Optional: a preset name or dimensions. An iframe Tool takes only pane-sync.
```

A Tool kept across projects can live in a clone beside the user file, ideally a git submodule, imported from it. `from` is the clone's directory, relative to the user file or absolute; `tool` names its entry if different. `$HERE` is then the clone; imports need no approval.

```yaml
tools:
  # Notes board; its source is the notes-tool clone beside this file.
  notes:
    from: notes-tool
```

A project file runs nothing until the user approves it in Dormouse, and no `dor` command grants that. Once approved, edits to it need no new approval.

## Finding the Tool you were asked to change

Given a Surface id, find its row:

```sh
dor list --json    # add --all when it is in another Workspace
```

A named Tool's row carries `tool_name`, `tool_scope` (`project`, `user`, or `builtin`), and `tool_origin.file`: the `dormouse.yml` that declares it, which for an import is the file inside the clone. Read that entry's `run` to find the source. A `builtin` Tool has no file: it ships with Dormouse.

## Serving

When the Tool serves, its pane shows a browser of the port. Only a port the Tool's own process tree listens on is ever framed.

- `port: auto` frames the one port the command opens; two or more show a conflict.
- `port: announced` frames nothing until the command announces its port.

Announce once the server listens. `path` is optional and must start with one `/`:

```sh
printf '\033]367;serve;{"v":1,"port":%s};%s\033\\' "$PORT" "$DOR_TOOL_KEY" > /dev/tty
printf '\033]367;serve;{"v":1,"port":%s,"path":"/review?tab=open"};%s\033\\' "$PORT" "$DOR_TOOL_KEY" > /dev/tty
```

Each `serve` replaces the last whole, so restate every field you want kept, `save` and `dehydrate` included; one without `port` leaves the page where it is.

Every sequence on this page is `ESC ] 367 ;`, a verb, `;`, one JSON object of at most 4,096 UTF-8 bytes, `;`, the run's key, and `ESC \`. Dormouse gives each run its own key as `DOR_TOOL_KEY` and hears only a sequence ending with the live one, so never print the key anywhere else or pass it to a program you do not trust. Write the sequences to the terminal, `/dev/tty` (`\\.\CONOUT$`, opened read/write, on Windows), never to standard output; with no key, write nothing. Write the same bytes from any language. `@dor-tools/api` on npm encodes them for a Tool written in JavaScript, and `@dor-tools/scaffold`'s `tellHost` writes them.

## Talking to the host

Report unsaved changes whenever they change. While dirty, Dormouse asks before closing the pane, and `dor kill` refuses it:

```sh
printf '\033]367;state;{"v":1,"dirty":true};%s\033\\' "$DOR_TOOL_KEY" > /dev/tty
printf '\033]367;state;{"v":1,"dirty":false};%s\033\\' "$DOR_TOOL_KEY" > /dev/tty
```

Let that prompt's Save button save your Tool by announcing a `save` path beside `port`. Put an unguessable token in it, made fresh each run: any page open in the user's browser can reach a loopback port, and the token is all that keeps it from asking.

```sh
printf '\033]367;serve;{"v":1,"port":%s,"save":"/%s/save"};%s\033\\' "$PORT" "$TOKEN" "$DOR_TOOL_KEY" > /dev/tty
```

Dormouse then sends `POST /<token>/save` to that port on loopback, typed `application/json`, with the body `{"v":1}`. Save, then answer `200` with `{"v":1,"dirty":false}`, or with `{"v":1,"dirty":true,"error":"Disk full"}` to keep the pane open and show your reason. Answer within 15 seconds, without redirecting. Only the Tool's own run may announce `save`, and Dormouse on Windows cannot ask a Tool running inside WSL. Without `save`, the user has to save in your page or discard.

Open a file from your Tool with `"place"`: `"preview"` for the Workspace's preview pane, `"self"` to have Dormouse interrupt your Tool and put the file in its pane, or `"new"`, the default, for another pane. Add `"trusted":true` only when the user picked this exact file in your page; leave it out for a path from content, such as a link in a document, and Dormouse asks before opening that as a page that runs its own script. A `"fragment"` names a heading, and a preview's `"slot"` names which preview pane: every Tool naming the same one shares it, and a Tool shown there can name it to replace itself. The path is absolute, and only the Tool's own run may send it:

```sh
printf '\033]367;open;{"v":1,"path":"/abs/notes/todo.md","place":"preview","trusted":true};%s\033\\' "$DOR_TOOL_KEY" > /dev/tty
```

A shell script can run `dor open --preview <path>` instead. A Tool browsing things that are not files, such as pull requests, previews a named Tool's run with `dor tool --preview --slot <key> <name> [args...]` and keeps it open with the same command without `--preview`; `$ARGS` in its `prespawn_dedupe` gives each run its own identity.

Let Dormouse stop the Tool after 30 minutes out of sight and quiet, and start it again when it is shown, by declaring that its arguments alone restart it:

```sh
printf '\033]367;serve;{"v":1,"port":%s,"dehydrate":true};%s\033\\' "$PORT" "$DOR_TOOL_KEY" > /dev/tty
```

To keep it from being stopped for a while, announce again without `dehydrate`, or with `"dehydrate":false` alone when the Tool has no port. On Ctrl+C it may write a small state just before exiting:

```sh
printf '\033]367;dehydrate;{"v":1,"state":{"tab":"open"}};%s\033\\' "$DOR_TOOL_KEY" > /dev/tty
```

Dormouse also stops it this way when a document link in its page replaces it, and keeps the state for Back. Write `{"v":1}` with no `state` when there is nothing to keep. A restarted run gets `{"v":1}` plus your `"state"` and any `"fragment"` its `open` named, as the `rehydrate` query parameter of its page's first request, and only that one: unpadded base64url of the JSON's UTF-8 bytes. Read it there, and start from the arguments when it is absent or unreadable. A Tool with no page gets nothing back. Keep the JSON within 3,072 bytes, or the state is dropped. A Tool with more to keep can write a file and put its path in the state, reading only a path it wrote itself: whoever opens the page writes the parameter.

## The loop: change, reload, look

1. Read its terminal: `dor read <id>`, or `dor read <id> --scrollback --lines 200`.
2. Look at its page. A `*-screencast` Tool is a browser you can drive: `dor agent-browser --surface <id> snapshot` for `agent-browser-screencast`, `dor playwright --surface <id> snapshot` for `playwright-screencast`. An `iframe` Tool is view-only: open its row's `url` in your own browser with `dor agent-browser --key <name> open <url>`.
3. After an edit:
   - A dev server with hot reload needs nothing.
   - If only the page's files changed, reload it (`dor agent-browser --surface <id> reload` for an `agent-browser-screencast` Tool).
   - If the server's code changed, restart it in place, passing its command as words (a list `run` after substitution) and the row's `cwd`:
     ```sh
     dor ensure --restart --cwd <cwd> -- <command words>
     ```
     It must print `restarted <id>`: the same Surface, still a Tool. If it prints `created`, the command did not match exactly and the new pane is a plain terminal: kill that pane and relaunch as below.
   - If you changed the entry itself (`run`, `render`, `port`), a restart retypes the old command. Relaunch: `dor kill <id> --confirm-if-read <text>`, then `dor tool <name>`, which prints a new id.

Never restart with `dor send <id> --key ctrl-c`: once its command exits, the pane becomes a plain terminal, and `dor tool <name>` starts another.

## Building for agents

- Give controls stable, accessible names and roles, so a snapshot stays small and its refs mean the same thing between runs.
- Keep state in the URL, so `path` and `open <url>` can deep-link to it.
- Give the command a mode that prints its facts as text or `--json`, so an agent can run it in its own shell instead of scraping the page.
- Say in the entry's comment which of these exist and when an agent should use each.
