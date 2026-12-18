![Dormouse — Multitasking Terminal for Mice](website/public/og-image.jpg)

[![maintained with tend](https://img.shields.io/badge/maintained_with-tend-bba580?logo=data:image/svg%2bxml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGcgdHJhbnNmb3JtPSJ0cmFuc2xhdGUoMCwxNikgc2NhbGUoMC4wMTI1LC0wLjAxMjUpIiBmaWxsPSIjZmZmIiBzdHJva2U9Im5vbmUiPjxwYXRoIGQ9Ik02ODAgMTEyOCBjNjIgLTk2IDY5IC0xNzggMjAgLTI0MSAtMTcgLTIyIC0yMCAtNDAgLTIwIC0xMzQgbDEgLTEwOCAyMSAyOCBjMTEgMTYgMzAgNDcgNDIgNzAgMTIgMjIgMzIgNDkgNDYgNTkgMzcgMjcgMTE0IDM4IDE4NCAyNyA5MyAtMTUgOTQgLTE4IDQ0IC03OSAtNzIgLTg4IC0xMDkgLTExMyAtMTc2IC0xMTcgLTMxIC0yIC02NCAxIC03MiA2IC0yMyAxNSAyMSA1NiAxMDcgOTggNDAgMjAgNzEgMzggNjkgNDAgLTYgNyAtODggLTE3IC0xMjYgLTM3IC00OSAtMjUgLTEwMCAtNzggLTEyMSAtMTI1IC0xNSAtMzMgLTE5IC02NiAtMTkgLTE4OCAwIC0xNTcgOCAtMTk1IDUwIC0yMzIgMTcgLTE2IDM2IC0yMCA4NSAtMTkgNjIgMSA2MyAxIDczIC0zMiA5IC0zMiA5IC0zMyAtMjIgLTQwIC01MCAtMTIgLTEzMiAtNyAtMTY0IDEwIC00MCAyMSAtNzkgNjkgLTkyIDExNCAtNSAyMCAtMTAgMTAyIC0xMCAxODIgMCA4MCAtNSAxNjIgLTExIDE4NCAtMjIgNzkgLTEzNSAxNjYgLTIzNCAxODEgLTM3IDYgLTM1IDMgMzAgLTI4IDc4IC0zOSAxNDQgLTkxIDEzMiAtMTA0IC01IC00IC0zNyAtOCAtNzEgLTggLTc3IDAgLTExNyAyNCAtMTgyIDEwOSAtNTIgNjggLTUxIDcwIDQyIDg1IDcxIDExIDE0MyAwIDE4MyAtMjkgMTYgLTExIDQwIC00MyA1NCAtNzMgMTMgLTI5IDMyIC01OSA0MSAtNjYgMTQgLTEyIDE2IC03IDE2IDU4IDAgNTkgNCA3NyAyMyAxMDIgMTkgMjYgMjMgNDYgMjUgMTMwIDMgNjcgMCA5OSAtNyA5OSAtNyAwIC0xMSAtMjMgLTEyIC01NyAwIC0zMiAtNiAtNzYgLTEyIC05NyBsLTEyIC00MCAtMjcgMzIgYy0zNCA0MSAtNDMgOTYgLTI0IDE1MSAxNCA0MSA3NSAxNDEgODYgMTQxIDMgMCAyMSAtMjQgNDAgLTUyeiIvPjwvZz48L3N2Zz4K)](https://github.com/max-sixty/tend)

A multitasking terminal for VS Code and the desktop — a real tiling layout, tmux keybindings, full mouse support, browser panes your agents can drive, and alerts that tell you when something needs you.

## Try it

- **[Playground](https://dormouse.sh/playground)** - try in your browser, no install
- **[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=diffplug.dormouse)** / **[Open VSX](https://open-vsx.org/extension/diffplug/dormouse)** - works in VS Code and its forks
- **[Standalone app](https://dormouse.sh/#download)** - Mac, Windows, Linux

## Documentation

- [CLI reference](https://dormouse.sh/dor) — every `dor` command
- [Compatible agents](https://dormouse.sh/compatible-agents) — conversation recovery, agent status, and contributing an agent integration
- [Agent skill](https://dormouse.sh/agent-skill) — the operating guide Dormouse bundles for coding agents
- [Self-host](https://dormouse.sh/self-host) — run the coordinating Relay on your own tailnet
- [Hosted](https://dormouse.sh/hosted/?ref=readme) — the Hosted Relay and Natural Voice, from $10 a month
- [Security](https://dormouse.sh/security) — what Dormouse guarantees, what it does not, and how that is checked

## Features

- **Alerts when something needs you.** Agents that report their own state over `OSC 7501` show when they are working or blocked on you and alert when they finish, fail, or need an answer; terminal notifications (`BEL`, `OSC 9/99/777`) and unattended command exits alert too, all with no setup.
- **tmux-style keybindings.** Tap Left then Right Alt (or ⌘) for command mode, where tmux's split, kill, and arrow-key navigation keys (`%` `"` `x` `←` `→`) work as you expect.
- **Full mouse support.** Click to split, drag to resize, scroll to navigate. Or stay on the keyboard.
- **Copy-paste that works.** Click and drag selects text the way you'd expect, even in mouse-aware TUIs that normally swallow it as escape codes.
- **Minimize to doors.** Minimize a terminal to a compact status indicator. It keeps running and keeps reporting whether its task needs attention.
- **Browser panes.** Put a browser in the tiling layout next to the terminal serving it, drivable by you or your agents.
- **Read the plan, see the running app.** `dor open` shows a local file or folder in a pane: Markdown in an editor that draws its tables and Mermaid diagrams, PNG and JPEG in an image editor to mark up, redact, or crop, and source in a code editor. `dor tool <name>` runs a dev server declared in your project's `dormouse.yml` in one pane: its terminal until it serves a port, then that page.
- **Dual distribution.** Standalone desktop app (Mac/Windows/Linux) or VS Code extension.

## Development

This project uses pnpm, react, typescript, vite, tailwind, storybook, and xterm.js. The standalone app is built with Tauri.

The terminal is currently hosted by `node-pty`, but we plan on switching to a Rust backend for the PTY.

### Quickstart

```sh
git submodule update --init  # dor-tools/; again when a pull moves its pin
pnpm install
pnpm dev:website    # vite hotreload at http://localhost:5173
pnpm dev:standalone # tauri hotreload
pnpm dev:relay      # selfhost Relay + Pocket, for remote control

pnpm dogfood:vscode # builds the VSCode extension and installs it into your local VSCode
pnpm dogfood:standalone              # installs your local build overtop of your existing system installation (then `dor app restart`)
pnpm dogfood:standalone --no-install # builds and runs the standalone app from the build dir, without installing

pnpm storybook    # http://localhost:6006
pnpm test         # lints (spec lint first), then each package's tests but Hosted's database suites
pnpm lint:specs   # docs/specs conventions only
```

### Folder structure

| Path | Description |
|------|-------------|
| `lib/` | Shared React terminal library, plus the remote/Pocket modules |
| `website/` | dormouse.sh — marketing, playground, and the generated docs pages |
| `standalone/` | Tauri desktop app and its Node PTY sidecar |
| `vscode-ext/` | VS Code extension (the README there is the canonical product guide) |
| `relay/` | Selfhost coordinating Relay for remote control |
| `hosted/` | The Hosted service's Cloudflare Workers: accounts, the Hosted Relay, one-time connections, voice |
| `dor/` | The `dor` CLI staged onto every Dormouse terminal's `PATH` |
| `dor-tools/api/` | The Tool integration protocol, for Tools and their hosts (MIT) |
| `dor-tools/scaffold/` | Helpers for building a Tool on the protocol (MIT) |
| `dor-tools/suite/` | The built-in Tools: Markdown, image, HTML, media, code, and folder (MIT) |
| `remote-lib-common/`, `dor-lib-common/` | Shared remote-control security and wire code; shared process spawning |
| `deploy/` | Self-host Relay installers and the Blyg changelog site |
| `docs/specs/` | Internal specs — the reference for how everything actually behaves |

### Agent strategy

This project was built with a combination of Claude, Codex, and Devin. We make heavy use of the [impeccable.style](https://impeccable.style/) agent skill, we recommend having it installed. See [AGENTS.md](AGENTS.md) for more detail.

## License

[FSL-1.1-MIT](LICENSE) — Copyright 2026 DiffPlug LLC

`dor-tools/` is the submodule [`diffplug/dor-tools`](https://github.com/diffplug/dor-tools), [MIT](https://github.com/diffplug/dor-tools/blob/main/LICENSE).

[Supply chain](https://dormouse.sh/supply-chain)
