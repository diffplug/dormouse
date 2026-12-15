# Dormouse

**So many terminals. Which ones need attention?** A dormouse knows when to wake.

A multitasking terminal for mice and thumbs (and hotkey wizards too): your terminals and browsers tiled side by side inside VS Code, and the one that needs you lights up.

[![Dormouse in VS Code: a browser pane with the Dormouse intro video beside README.md, and below them a coding agent's finished terminal marked TODO](images/window.png)](https://youtu.be/hKDIwntUBRo)

Try it in your browser first: [dormouse.sh/playground](https://dormouse.sh/playground). Or watch the [2-minute tutorial](https://youtu.be/hKDIwntUBRo).

## Tmux with browsers

<!-- TODO: GIF of splitting, dragging, zooming, and minimizing panes (the homepage's tmux video would do) -->

Soft as a mouse, sharp as a tmux: a real tiling layout for terminals and browsers. Split, drag, zoom, and minimize panes with the mouse, or keep your hands on [tmux keybinds](#keyboard-shortcuts). A minimized pane becomes a **door** on the baseboard and keeps running. Dormouse follows your VS Code theme exactly, so it's hard to tell it isn't built in.

## Alerts

<!-- TODO: image of a ringing pane beside a pane showing a TODO pill -->

A pane rings when its program asks for you (`BEL`, `OSC 9`, `OSC 99`, `OSC 777`), or when a command you started finishes while you're away — no setup. An agent that reports its status over `OSC 7501` shows a spinner beside the pane title while it works and a blocked mark while it waits on you, and rings when it is blocked, finished, or failed.

Look at a ring without typing and it becomes a **TODO**; type into the pane to clear both. Rings also show on the VS Code tab, and can be spoken aloud. Command-exit alerts use shell integration (`OSC 633` / `OSC 133`), which Dormouse sets up for zsh, bash, PowerShell, and WSL.

## Push notifications you can self-host

[![Dormouse Pocket on a phone: a request typed to a coding agent, its question answered with two gestures, then the README it changed, with a 3D cheese wedge turning in it](images/pocket.gif)](https://dormouse.sh/playground/pocket)

Your agent hits a permission prompt four minutes after you leave, then sits there until you get back. The agent tells Dormouse it needs you, so Dormouse Pocket buzzes your phone. Tap it and keep going: every terminal and browser on your laptop is on your phone, full screen, and one drag on its gesture menu sends `y`, `n`, Esc, or Ctrl+C.

Pairing goes through a Relay: use [Dormouse Hosted](https://dormouse.sh/hosted/?ref=readme), or [self-host your own](https://dormouse.sh/self-host). The released extension connects through Hosted, with **Pair with Pocket** in Settings → Remote control; a self-hosted Relay takes a build from source. Sessions are end-to-end encrypted between your laptop and your phone, peer-to-peer over WebRTC whenever the network allows, no cloud service decides who gets in, and the whole application is audited every night, with a heavier pass every month ([security](https://dormouse.sh/security)).

With no account, **Try Pocket** in Settings → Remote control shows a link that puts your terminals, pages, and Tools on your phone for one session, without push. Try the phone interface at [dormouse.sh/playground/pocket](https://dormouse.sh/playground/pocket).

## Terminals that know their ports

Six dev servers running on different worktrees. Is your browser looking at the right port? Right-click a terminal pane and Dormouse reads its process tree for the ports it opened. One click sends a port to your system browser, a browser pane inside Dormouse, a Playwright or agent-browser instance, or your phone as a push notification.

[![A dev server's terminal context open on where 127.0.0.1:3000 can go: an iframe embed, an agent-browser screencast or popout, or the system browser](images/ports.png)](https://dormouse.sh/playground)

## Browsers for you (and your agents)

<!-- TODO: image of a dev server's page in a browser pane next to the terminal running `pnpm dev` -->

A browser is just another pane, and your agent drives the same one you're watching:

```sh
dor ensure -- pnpm dev              # created surface:3
dor agent-browser open surface:3    # open the port surface:3 is serving
```

Dormouse drives the agent-browser or Playwright CLI you already have rather than shipping a browser. See the [`dor agent-browser` reference](https://dormouse.sh/dor#agent-browser).

## Read the plan, see the running app

`dor open` shows a local file or folder in a pane: Markdown in an editor that draws its tables and Mermaid diagrams, PNG and JPEG in an image editor to mark up, redact, or crop, and source in a code editor. HTML and media open in viewers, and a folder as a list you can click through. `--preview` reuses one preview pane, or one per `--slot` key, without taking focus.

Those editors are Dor Tools, and your agents can run `dor open` too. See the [`dor open` reference](https://dormouse.sh/dor#open).

## Tools your agents build and improve

A browser and a terminal in one pane: how was it ever so hard? A Dor Tool is a command that serves a page, shown as one pane: its terminal until it serves a port, then that page, and the terminal again when it exits. A few lines in your project's `dormouse.yml` declare one:

```yaml
tools:
  # This project's dev server.
  dev:
    run: npm run dev
    port: auto
    prespawn_dedupe: [dev, $HERE]
```

`dor tool dev` opens it, and running it again from the same folder shows the pane that is already there, so you never look at a server from the wrong worktree. A project's `dormouse.yml` runs nothing until you approve it once. A dev server is the plainest Tool; a review board, a log viewer, or a form for the config you keep editing by hand is the same few lines around whatever small page your agent writes you, with navigation, saving, and restore after a restart through the [Tool protocol](https://github.com/diffplug/dor-tools). Commit Tools to your project's `dormouse.yml`, or keep personal ones in `~/.config/dormouse/dormouse.yml`.

When a Tool annoys you, open its context and press **improve tool**. It shows what Dormouse itself recorded about the Tool, its name and the file that declares it, and copies that as a prompt for your agent, ending where you type what you want changed. `dor skill tools` teaches the agent the rest.

Run `dor skill --install` once in the project and the [agent skill](https://dormouse.sh/agent-skill) tells your agents to start a declared dev server through `dor tool`. See the [`dor tool` reference](https://dormouse.sh/dor#tool).

## Select and copy-paste like you meant

<!-- TODO: GIF of overriding a TUI's mouse capture and copying in Auto from the copy editor -->

In a terminal whose program grabbed the mouse, click and drag doesn't select text: it sends mouse escape codes to whatever's running. Dormouse notices, and one click in the pane header takes the mouse back. Every selection opens a copy editor showing exactly what lands on the clipboard: **Auto** joins the hard wraps back into the line the program printed, **Exact** keeps them, and `e` expands a clipped selection to the whole URL, path, or paragraph. Paste a screenshot to hand your agent its path.

## Getting started

1. Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=diffplug.dormouse) or [Open VSX](https://open-vsx.org/extension/diffplug/dormouse). It also works in Cursor, Windsurf, Antigravity, and any other VS Code fork.
2. Open the **Dormouse** tab in the Panel, or run **Dormouse: Focus**. **Dormouse: Open in Editor** opens more as editor tabs.

## Keyboard shortcuts

Tap **Left Alt, then Right Alt** (Left ⌘, then Right ⌘ on a Mac) for command mode; press `Enter` or click a pane to go back to typing.

| Key | Action |
| --- | --- |
| `\|` or `%` | Split left/right |
| `-` or `"` | Split top/bottom |
| Arrows | Move between panes; with `⌘`/`Ctrl`, swap |
| `z` | Zoom |
| `m` or `d` | Minimize, or reattach a door |
| `k` or `x` | Kill |
| `,` | Rename |

The [shortcut reference](https://github.com/diffplug/dormouse/blob/main/docs/specs/shortcuts.md) has the rest.

## Coding agents

[Claude Code, Codex, GitHub Copilot, Antigravity, Warp, and Cursor](https://dormouse.sh/compatible-agents) resume their conversations after VS Code reloads. Every terminal has the `dor` CLI on its `PATH`, so agents can open panes, run a dev server exactly once, and drive browser panes: see the [`dor` reference](https://dormouse.sh/dor) and the [agent skill](https://dormouse.sh/agent-skill).

## Dormouse Hosted

Optional and paid: the Hosted Relay, so Pocket works without running your own, and Natural Voice, a higher-quality voice for spoken alarms. [See plans and pricing](https://dormouse.sh/hosted/?ref=readme#pricing).

## Standalone app

Don't settle for your operating system's built-in terminal: Dormouse is also a desktop app for macOS, Windows, and Linux that starts in a blink, with the same features, at [dormouse.sh](https://dormouse.sh/#download).

[![Dormouse.sh, the multitasking terminal for mice](images/hero.jpg)](https://dormouse.sh/#download)

## Links

[Changelog](https://dormouse.sh/changelog) · [Issues](https://github.com/diffplug/dormouse/issues) · [Source](https://github.com/diffplug/dormouse) · [Security](https://dormouse.sh/security) · [Supply chain](https://dormouse.sh/supply-chain) · [@dormouse_sh on X](https://x.com/dormouse_sh) · [Dev log](https://nedshed.dev) · by [DiffPlug](https://www.diffplug.com/)
