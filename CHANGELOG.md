# Changelog

All notable changes to this project will be documented in this file. Also available at [blyg.dormouse.sh](https://blyg.dormouse.sh/).

- 🔌 - affects only the VS Code plugin
- 🖥️ - affects only the standalone desktop app
- no emoji - affects both distributions

The format is based on [Keep a Changelog](https://keepachangelog.com/). Release checklist in [deploy.md](docs/specs/deploy.md).

## [Unreleased]

## [2.5.0] - 2026-12-17

### Added

- `dor open --preview --slot <key>` keeps one preview pane per key, and `dor tool --preview` previews a Tool ([#2426](https://github.com/diffplug/dormouse/pull/2426)).
- A Tool's context menu lists the files it has open ([#2367](https://github.com/diffplug/dormouse/pull/2367)).
- Terminal links offer every way to open them, with icons, and Enter opens an `owner/repo#N` link like Claude Code prints ([#2417](https://github.com/diffplug/dormouse/pull/2417), [#2418](https://github.com/diffplug/dormouse/pull/2418), [#2437](https://github.com/diffplug/dormouse/pull/2437)).
- 🖥️ Workspace tabs that don't fit go behind "N more…" ([#2429](https://github.com/diffplug/dormouse/pull/2429)).

### Fixed

- New and restored terminals fill their pane's width ([#2378](https://github.com/diffplug/dormouse/pull/2378)).
- Shift+Enter keeps working in Codex after a reload ([#2381](https://github.com/diffplug/dormouse/pull/2381)).
- Agent-browser screencasts: copy and paste, narrow sizes, and headless browsers left running after quit ([#2407](https://github.com/diffplug/dormouse/pull/2407), [#2374](https://github.com/diffplug/dormouse/pull/2374), [#2382](https://github.com/diffplug/dormouse/pull/2382)).
- 🖥️ On macOS, ⌘B and other menu shortcuts work while Claude Code has the keyboard ([#2369](https://github.com/diffplug/dormouse/pull/2369)).

## [2.4.1] - 2026-12-14

### Changed

- On Windows, `dor open`, Dor Tools, and Open in Explorer refuse a mapped network drive, and a link that leads to another drive, so a path a program names cannot reach a network share ([#2313](https://github.com/diffplug/dormouse/pull/2313), [#2335](https://github.com/diffplug/dormouse/pull/2335)).
- 🖥️ With reduced motion on, switching Workspaces crossfades instead of snapping ([#2329](https://github.com/diffplug/dormouse/pull/2329)).

### Fixed

- On Windows, a Git Bash pane no longer freezes and fills memory after Codex exits ([#2291](https://github.com/diffplug/dormouse/pull/2291)).
- Clicking a link in a program that reads the mouse, such as Codex on Windows, no longer also sends the click to that program ([#2292](https://github.com/diffplug/dormouse/pull/2292)).
- On Windows, the shell picker offers the stable PowerShell when a preview is installed beside it ([#2317](https://github.com/diffplug/dormouse/pull/2317)).
- Popping out a browser pane whose active tab is blank keeps its other tabs ([#2302](https://github.com/diffplug/dormouse/pull/2302)).
- A Tool shown as a screencast offers a browser pane's sizes in its context: `d` desktop, `p` phone, `z` resize with pane, `v` for the rest ([#2328](https://github.com/diffplug/dormouse/pull/2328)).
- In an aux terminal, file links open, a refused paste says why, and Discard and reset puts the keyboard in the fresh terminal ([#2305](https://github.com/diffplug/dormouse/pull/2305), [#2332](https://github.com/diffplug/dormouse/pull/2332)).
- A Kill prompt closes when its pane is closed another way, and the Settings gear works while Settings is closing ([#2331](https://github.com/diffplug/dormouse/pull/2331), [#2289](https://github.com/diffplug/dormouse/pull/2289)).
- After `dor await` consumes one of a pane's alerts, the pane shows the one that remains ([#2299](https://github.com/diffplug/dormouse/pull/2299)).
- Pocket lists all your computers after you sign in by scanning one, and a gesture never lands in another terminal when its own closes ([#2311](https://github.com/diffplug/dormouse/pull/2311), [#2300](https://github.com/diffplug/dormouse/pull/2300)).
- 🔌 The WSL distribution you pick is remembered ([#2304](https://github.com/diffplug/dormouse/pull/2304)).
- 🖥️ A window reopened after its display was unplugged comes back on a connected one ([#2320](https://github.com/diffplug/dormouse/pull/2320)).

## [2.4.0] - 2026-12-10

### Added

- **Improve Dormouse** — a wrench on the Baseboard walks you from an idea to a pull request: start today's note, clone the repo, and copy a prompt for your coding agent. A built-in Tool's Improve this Tool links to the issue for replacing it ([#2262](https://github.com/diffplug/dormouse/pull/2262), [#2277](https://github.com/diffplug/dormouse/pull/2277)).
- **Simpler Settings** — Network asks two questions: whether networking is on, and whether phones connect only from allowed networks. Remote control gets its own topic with two ways in: **Try Pocket** for a phone browser session with no account, and **Pair with Pocket** for a phone that reconnects any time and gets push notifications ([#2270](https://github.com/diffplug/dormouse/pull/2270), [#2272](https://github.com/diffplug/dormouse/pull/2272)).
- **Agents tidy the Workspace** — `dor skill` teaches agents to arrange panes with `dor arrange`, `dor set`, and `--minimize` ([#2216](https://github.com/diffplug/dormouse/pull/2216)).

### Fixed

- ⌘B / Ctrl+B toggles a pinned sidebar from inside a Tool or iframe page, and otherwise reaches the page, so bold works in a screencast's editors ([#2253](https://github.com/diffplug/dormouse/pull/2253), [#2257](https://github.com/diffplug/dormouse/pull/2257)).
- A new iframe pane, and a screencast pane after its context closes, get the keyboard ([#2248](https://github.com/diffplug/dormouse/pull/2248)).
- On Windows, Dor Tools open files whose names contain `%` or `!` ([#2268](https://github.com/diffplug/dormouse/pull/2268)).
- A self-host Relay whose `account.json` holds a half-deleted passkey row treats it as revoked instead of failing every passkey request ([#2261](https://github.com/diffplug/dormouse/pull/2261)).
- 🖥️ The Settings shell menu shows long shell names in full ([#2269](https://github.com/diffplug/dormouse/pull/2269)).

## [2.3.0] - 2026-12-09

### Added

- 🖥️ **Pin a Workspace as the sidebar** — a left column that stays beside whichever Workspace is in the main area. Toggle it with ⌘B (Ctrl+B elsewhere), drag its width, drag panes between the columns, and cross between them with the command-mode arrows ([#2206](https://github.com/diffplug/dormouse/pull/2206), [#2207](https://github.com/diffplug/dormouse/pull/2207), [#2214](https://github.com/diffplug/dormouse/pull/2214), [#2217](https://github.com/diffplug/dormouse/pull/2217)).
- **Agents can arrange your panes** — `dor arrange` lays out a Workspace from one expression that `dor list` prints, `dor set` minimizes, restores, zooms, focuses, or renames existing panes, and `dor agent-browser` and `dor playwright` take `--minimize` ([#2210](https://github.com/diffplug/dormouse/pull/2210), [#2211](https://github.com/diffplug/dormouse/pull/2211), [#2212](https://github.com/diffplug/dormouse/pull/2212), [#2213](https://github.com/diffplug/dormouse/pull/2213)).
- **Browser tab menu and navigation chords** — right-click a tab to reload, duplicate, or close it and its neighbors; ⌘[ / ⌘] (Alt+← / Alt+→) go back and forward; the selected tab wears the pane header's colors ([#2204](https://github.com/diffplug/dormouse/pull/2204)).

### Changed

- 🖥️ Pin as sidebar replaces Pin right on Workspace tabs, along with `dor workspace pin` / `unpin` ([#2200](https://github.com/diffplug/dormouse/pull/2200)).

### Fixed

- A pending kill's countdown keeps running when you switch away from the window with the pointer resting on it ([#2190](https://github.com/diffplug/dormouse/pull/2190)).
- `dor kill` refused by aux terminal work no longer steals focus, and names the aux terminal for `dor read` and `dor kill` ([#2167](https://github.com/diffplug/dormouse/pull/2167)).
- cmd prompts that Windows OpenSSH prefixes with `user@host` are recognized, and Enter works again in "Save changes?" after a failed save ([#2168](https://github.com/diffplug/dormouse/pull/2168), [#2187](https://github.com/diffplug/dormouse/pull/2187)).

## [2.2.0] - 2026-12-08

### Added

- **Browser tabs** — agent-browser, Playwright, and webview panes share one tab strip, with ⌘T, ⌘W, ⌘1–9, ⌃Tab, and ⌘⇧T to reopen a closed tab ([#2074](https://github.com/diffplug/dormouse/pull/2074)).
- **A number for every choice** — dialogs, menus, and the context views list their choices with numbers: a number acts at once, Enter takes option 1, Esc cancels ([#2085](https://github.com/diffplug/dormouse/pull/2085), [#2086](https://github.com/diffplug/dormouse/pull/2086), [#2087](https://github.com/diffplug/dormouse/pull/2087), [#2091](https://github.com/diffplug/dormouse/pull/2091)).
- **Terminal font and size** — choose them under Settings → General ([#2034](https://github.com/diffplug/dormouse/pull/2034)).
- **Post-quantum remote control** — pairing uses a hybrid X25519 + ML-KEM-768 handshake, and a paired phone's connections and pushes also need a secret minted at pairing ([#2029](https://github.com/diffplug/dormouse/pull/2029), [#2049](https://github.com/diffplug/dormouse/pull/2049)).
- 🖥️ **One webview pane per Workspace** — `dor webview`, terminal links, and new tabs reuse it, and a bare host such as `example.com` opens over https; `--fresh` opens another pane ([#2077](https://github.com/diffplug/dormouse/pull/2077)).

### Changed

- Smoother motion across panes, Workspace switches, overlays, and tooltips ([#2082](https://github.com/diffplug/dormouse/pull/2082), [#2084](https://github.com/diffplug/dormouse/pull/2084), [#2089](https://github.com/diffplug/dormouse/pull/2089)).
- A browser pane's Display menu shows every renderer, grouped by whether agents can read the page ([#2161](https://github.com/diffplug/dormouse/pull/2161)).

### Fixed

- Revoking a phone or removing a passkey now always cuts that phone off ([#2024](https://github.com/diffplug/dormouse/pull/2024)).
- Shell integration loads under PowerShell's Restricted execution policy and in WSL fish without bash ([#2120](https://github.com/diffplug/dormouse/pull/2120), [#2143](https://github.com/diffplug/dormouse/pull/2143)).
- A browser pane hidden for an hour keeps its browser ([#2017](https://github.com/diffplug/dormouse/pull/2017)).
- Security hardening: program output can no longer fake Dormouse's command boundaries, stricter checks on `..` link targets and lookalike link labels, and dependency security updates ([#2028](https://github.com/diffplug/dormouse/pull/2028), [#2025](https://github.com/diffplug/dormouse/pull/2025), [#2038](https://github.com/diffplug/dormouse/pull/2038)).

## [2.1.0] - 2026-12-02

### Added

- **Improve this Tool** — a running Tool's context shows how it was launched and copies a prompt for changing it ([#1909](https://github.com/diffplug/dormouse/pull/1909), [#1922](https://github.com/diffplug/dormouse/pull/1922)).
- 🖥️ **Webview panes** — on macOS 14 or later and on Windows, a native browser pane shows a page at its real origin, so https pages and sign-ins work. Terminal links and new tabs open in one by default, and `dor webview <url>` opens one from the command line ([#1851](https://github.com/diffplug/dormouse/pull/1851), [#1986](https://github.com/diffplug/dormouse/pull/1986)).
- **Push to phone** — send any terminal's open port or any open browser to a paired phone as a push notification; tapping it opens the page ([#1997](https://github.com/diffplug/dormouse/pull/1997)).
- **Interrupt any pane** — in command mode, press `Ctrl+C` twice within a second ([#2002](https://github.com/diffplug/dormouse/pull/2002)).
- **Configurable command-mode gesture** — choose it under Settings → General → Command mode. On Windows and Linux the default is now Left Alt then Right Alt ([#2004](https://github.com/diffplug/dormouse/pull/2004)).
- **OSC 7501** — an agent that reports its own status, as Claude Code and Codex do, shows when it is working or blocked and rings once when it needs you. This replaces the visual watcher ([#1908](https://github.com/diffplug/dormouse/pull/1908)).
- **Browser context** — right-click a browser pane's header, or press `?` on it ([#1986](https://github.com/diffplug/dormouse/pull/1986)).
- 🖥️ "move to workspace…" also lists the Workspaces of your other windows ([#1798](https://github.com/diffplug/dormouse/pull/1798)).

### Changed

- **Dor Tools have their own home** — the Tool spec and the built-in Tools are now MIT-licensed at [diffplug/dor-tools](https://github.com/diffplug/dor-tools), with a guide at [dor.tools](https://dor.tools) ([#2009](https://github.com/diffplug/dormouse/pull/2009)).
- The terminal context opens on a properties view. In command mode `?` opens it and `!` opens its aux terminal; `>` is removed ([#1828](https://github.com/diffplug/dormouse/pull/1828)).
- 🖥️ The update check tells dormouse.sh which version is checking, without identifying the computer ([#1788](https://github.com/diffplug/dormouse/pull/1788)).

### Fixed

- Save from the close prompt works for the built-in editors however they are shown ([#1915](https://github.com/diffplug/dormouse/pull/1915), [#1923](https://github.com/diffplug/dormouse/pull/1923)).
- agent-browser panes open again with agent-browser 0.41.1 and later ([#1902](https://github.com/diffplug/dormouse/pull/1902)).
- Security updates: safer argument passing to batch files on Windows, a stricter check before running git in a folder you have not trusted, and the bundled Node.js and Linux libraries ([#1975](https://github.com/diffplug/dormouse/pull/1975), [#1921](https://github.com/diffplug/dormouse/pull/1921), [#1977](https://github.com/diffplug/dormouse/pull/1977), [#1930](https://github.com/diffplug/dormouse/pull/1930)).

## [2.0.0] - 2026-11-12

### Added

- **Pocket shows pages and Tools** — open local embedded pages and serving Tools on your phone over the encrypted connection, through Hosted Pocket or a one-time link. Automated-browser screencasts and self-hosted Pocket are not included ([#1515](https://github.com/diffplug/dormouse/pull/1515)).
- **Pocket's new terminal UI** — a full-screen terminal, a Type composer that sends only when you tap Send and masks passwords, and a Sessions screen with theme and font-size settings ([#1495](https://github.com/diffplug/dormouse/pull/1495)).
- **Tool picker** — a bare `dor tool` lists your Tools with fuzzy search, and your user Tools can import a Tool from another `dormouse.yml` ([#1689](https://github.com/diffplug/dormouse/pull/1689), [#1690](https://github.com/diffplug/dormouse/pull/1690)).
- Settings lists your paired phones, each with Revoke and an access log; revoking disconnects the phone immediately ([#1459](https://github.com/diffplug/dormouse/pull/1459), [#1538](https://github.com/diffplug/dormouse/pull/1538)).
- Double-click selects a word and triple-click a line; on Windows and Linux, Shift-drag selects even over a program that handles the mouse ([#1475](https://github.com/diffplug/dormouse/pull/1475)).
- Muse conversations resume after Dormouse restarts ([#1577](https://github.com/diffplug/dormouse/pull/1577)).

### Changed

- **Breaking: the `dor` CLI is literal and explicit.** Scripts and agent prompts that call `dor` need updating; the [dor 2.0 migration guide](https://github.com/diffplug/dormouse/blob/main/docs/dor-v2-migration.md) lists every change ([#1738](https://github.com/diffplug/dormouse/pull/1738), [#1739](https://github.com/diffplug/dormouse/pull/1739), [#1740](https://github.com/diffplug/dormouse/pull/1740), [#1741](https://github.com/diffplug/dormouse/pull/1741), [#1742](https://github.com/diffplug/dormouse/pull/1742), [#1743](https://github.com/diffplug/dormouse/pull/1743), [#1744](https://github.com/diffplug/dormouse/pull/1744), [#1745](https://github.com/diffplug/dormouse/pull/1745), [#1758](https://github.com/diffplug/dormouse/pull/1758), [#1768](https://github.com/diffplug/dormouse/pull/1768)).
  - `dor split` takes its command after `--`: `dor split -- npm test`.
  - `dor send` sends exactly what you give it and never adds Enter: `dor send surface:3 --text 'hello' --key Enter`. `--raw` is removed.
  - No command moves focus unless you pass `--focus`.
  - Pane placement uses `--from` instead of `--surface`, and Workspace and window references need a prefix: `workspace:<id>`, `workspace-name:<exact name>`, `window:<label>`.
  - `--json` failures print a structured `error` on stdout with a nonzero exit status, and launch results report `command_state` instead of `completion`.
- **Breaking: Tool configuration uses `$HERE` instead of `$PROJECT_ROOT`** — the directory of the `dormouse.yml` that declares the Tool ([#1686](https://github.com/diffplug/dormouse/pull/1686)).
- **Breaking: the terminal-context autorun is removed.** Opening a terminal's context gives you a helper shell without running a configured command ([#1540](https://github.com/diffplug/dormouse/pull/1540)).
- **Breaking for self-hosted remote control: update the desktop and your Relay together.** An updated Relay rejects older desktops ([#1759](https://github.com/diffplug/dormouse/pull/1759)).
- **Alerts no longer defer a ring.** A program that reports its progress finishes a turn when that progress ends, and a repaint after a click or the echo of your first keystroke no longer counts as new work ([#1368](https://github.com/diffplug/dormouse/pull/1368), [#1563](https://github.com/diffplug/dormouse/pull/1563), [#1222](https://github.com/diffplug/dormouse/pull/1222), [#1746](https://github.com/diffplug/dormouse/pull/1746)).
- An unrecognized key in command mode opens a prompt instead of reaching the terminal ([#1476](https://github.com/diffplug/dormouse/pull/1476)).
- Embedded pages on other machines load only from an allowed network. Settings shows Allowed networks at every network level, and none is turned on automatically ([#1593](https://github.com/diffplug/dormouse/pull/1593), [#1716](https://github.com/diffplug/dormouse/pull/1716)).
- 🖥️ **Breaking on Windows: saved state moves from Roaming to Local AppData and is not migrated.** Recreate your layouts, then enroll and pair your phones again ([#1716](https://github.com/diffplug/dormouse/pull/1716)).

### Fixed

- **Markdown editor** — table-cell edits, hard line breaks, heading spacing, and literal `>` and `=` survive a save; source mode shows the file's own text; edits made while a reload is in flight are kept ([#1255](https://github.com/diffplug/dormouse/pull/1255), [#1665](https://github.com/diffplug/dormouse/pull/1665), [#1670](https://github.com/diffplug/dormouse/pull/1670), [#1703](https://github.com/diffplug/dormouse/pull/1703), [#1754](https://github.com/diffplug/dormouse/pull/1754), [#1288](https://github.com/diffplug/dormouse/pull/1288)).
- **Windows shells and WSL** — `dor`, browser commands, and dev-server discovery work across PowerShell, cmd, Git Bash, and WSL, with argument quoting intact and far less background scanning ([#1267](https://github.com/diffplug/dormouse/pull/1267), [#1303](https://github.com/diffplug/dormouse/pull/1303), [#1343](https://github.com/diffplug/dormouse/pull/1343), [#1348](https://github.com/diffplug/dormouse/pull/1348), [#1463](https://github.com/diffplug/dormouse/pull/1463), [#1617](https://github.com/diffplug/dormouse/pull/1617), [#1285](https://github.com/diffplug/dormouse/pull/1285), [#1735](https://github.com/diffplug/dormouse/pull/1735)).
- **Tools** open the server their own process started, not another on the same port; breaking a Tool leaves its terminal a terminal, and idle cleanup never stops a Tool that took over your shell ([#1691](https://github.com/diffplug/dormouse/pull/1691), [#1287](https://github.com/diffplug/dormouse/pull/1287), [#1664](https://github.com/diffplug/dormouse/pull/1664)).
- **Browser panes** keep their page, viewport size, and launch configuration on reload, and agent-browser reconnects on Windows ([#1304](https://github.com/diffplug/dormouse/pull/1304), [#1305](https://github.com/diffplug/dormouse/pull/1305), [#1293](https://github.com/diffplug/dormouse/pull/1293), [#1300](https://github.com/diffplug/dormouse/pull/1300)).
- **Pocket** picks up the running program's keyboard and terminal modes, shows alarms and TODOs in its headers, and one-time links work when the phone's clock is wrong ([#1711](https://github.com/diffplug/dormouse/pull/1711), [#1282](https://github.com/diffplug/dormouse/pull/1282), [#1716](https://github.com/diffplug/dormouse/pull/1716)).
- PowerShell keeps Unicode commands and reports the right exit status, and bash keeps your existing `PROMPT_COMMAND` ([#1729](https://github.com/diffplug/dormouse/pull/1729), [#1391](https://github.com/diffplug/dormouse/pull/1391)).
- Fast terminal output no longer builds an unbounded backlog ([#1722](https://github.com/diffplug/dormouse/pull/1722)).
- Copying keeps line breaks in tables and rewraps quoted text with its quote markers ([#1700](https://github.com/diffplug/dormouse/pull/1700), [#1466](https://github.com/diffplug/dormouse/pull/1466)).
- A minimized or hidden page can no longer hold the keyboard, and closing a dialog returns focus to the terminal ([#1730](https://github.com/diffplug/dormouse/pull/1730), [#1757](https://github.com/diffplug/dormouse/pull/1757), [#1718](https://github.com/diffplug/dormouse/pull/1718)).
- Terminal file links ask before opening a page that runs scripts ([#1734](https://github.com/diffplug/dormouse/pull/1734)).
- 🔌 VS Code shutdown continues after a storage failure, and changing the global default shell clears a stale workspace override ([#1289](https://github.com/diffplug/dormouse/pull/1289), [#1632](https://github.com/diffplug/dormouse/pull/1632)).
- 🖥️ Moving a Workspace to another window keeps Shift+Enter working in Claude Code and other kitty-protocol programs ([#1497](https://github.com/diffplug/dormouse/pull/1497)).
- 🖥️ Windows restores maximized windows and keeps sign-in dialogs above Dormouse; Windows and Linux reuse the running app when launched again; macOS Workspace dragging works across monitors with different scaling ([#1709](https://github.com/diffplug/dormouse/pull/1709), [#1394](https://github.com/diffplug/dormouse/pull/1394), [#1704](https://github.com/diffplug/dormouse/pull/1704), [#1674](https://github.com/diffplug/dormouse/pull/1674)).
- 🖥️ Linux reads the clipboard natively, and AppImage-launched shells and browsers no longer inherit the launcher's private paths ([#1672](https://github.com/diffplug/dormouse/pull/1672), [#1669](https://github.com/diffplug/dormouse/pull/1669)).
- 🖥️ Quit, window-close, and update-restart confirmations stay tied to the work you approved, and a failed update stops reminding you hourly ([#1279](https://github.com/diffplug/dormouse/pull/1279), [#1605](https://github.com/diffplug/dormouse/pull/1605), [#1314](https://github.com/diffplug/dormouse/pull/1314)).

## [1.3.0] - 2026-10-20
### Added
- **Built-in editors**
  - `.md` and `.markdown` files open in a rich Markdown editor — tables, task lists, front matter, Mermaid, source mode, image paste and drop — whose relative links open in place, with `#heading` links and per-pane Back/Forward ([#929](https://github.com/diffplug/dormouse/pull/929), [#975](https://github.com/diffplug/dormouse/pull/975), [#1172](https://github.com/diffplug/dormouse/pull/1172)).
  - A built-in PNG/JPEG image editor (markup, redact, crop, pixel tools) saves in place; Markdown images render at the size the document states, as on GitHub, with resize handles ([#1148](https://github.com/diffplug/dormouse/pull/1148), [#1174](https://github.com/diffplug/dormouse/pull/1174)).
  - `dor o` is short for `dor open`, and a bare `dor open` opens a fuzzy file picker that shows each file's handler; `builtin:code` opens any text file in Monaco ([#930](https://github.com/diffplug/dormouse/pull/930), [#965](https://github.com/diffplug/dormouse/pull/965), [#1092](https://github.com/diffplug/dormouse/pull/1092)). Confirmed terminal file links such as `[Image #2]` open in a Dor viewer ([#953](https://github.com/diffplug/dormouse/pull/953)).
- **Reopen** — command-mode `u` or `dor reopen` brings back closed Surfaces and Workspaces; clean viewers and untouched shells now close without a confirmation ([#967](https://github.com/diffplug/dormouse/pull/967)).
- **Tools** — a Break button turns a Tool back into a plain terminal and moves its page into a browser pane; Tools hidden and idle for 30 minutes stop and restart when shown, restoring their state when they opt in ([#980](https://github.com/diffplug/dormouse/pull/980), [#961](https://github.com/diffplug/dormouse/pull/961)).
- `dor` commands work from helper terminals without promoting them ([#952](https://github.com/diffplug/dormouse/pull/952)).
- Pi agent sessions resume across app restart ([#898](https://github.com/diffplug/dormouse/pull/898)).
- Settings → About names the exact build (official, development, or self-host) with a Copy details button; Activity settings moved under Notifications ([#1106](https://github.com/diffplug/dormouse/pull/1106)).
- A "Copy failed" dialog appears when a clipboard write fails every way, with diagnostics to share ([#1091](https://github.com/diffplug/dormouse/pull/1091)).
- Pocket: "Sign out and forget this phone" removes every paired computer and its push registrations ([#1251](https://github.com/diffplug/dormouse/pull/1251)).
- 🖥️ **Workspaces** — right-click a tab to Rename, Pin right, Copy ref, Move to new window, or Close, with `dor workspace pin` / `unpin`; tabs size to their names and animate reorders; Pocket groups its session list by Workspace ([#1009](https://github.com/diffplug/dormouse/pull/1009), [#1045](https://github.com/diffplug/dormouse/pull/1045), [#956](https://github.com/diffplug/dormouse/pull/956)).
- 🖥️ ⌘⇧T / File → Reopen Closed on macOS, including closed windows ([#967](https://github.com/diffplug/dormouse/pull/967)).
- 🖥️ On macOS, a frozen window is sampled and restarted onto the still-running terminals ([#993](https://github.com/diffplug/dormouse/pull/993)).
- 🖥️ Labs: "No-confirm delayed kill" replaces close confirmations with a 10-second restore window ([#969](https://github.com/diffplug/dormouse/pull/969)).

### Changed
- Surface and Workspace ids are `surface:<n>` / `workspace:<n>`: unique across the app, never reused, and unchanged when a pane moves. `DORMOUSE_SURFACE_ID` carries the same string. `dor list --id-format` and the `surface_ref` / `workspace_ref` JSON keys are removed, and old forms like `3` or `pane-…` are refused. Layouts saved by older builds are discarded on the first launch after upgrading; settings, pairings, and Tool trust are kept ([#1085](https://github.com/diffplug/dormouse/pull/1085)).
- A Tool lasts one run: when its command quits, crashes, or fails to boot, the pane becomes a plain terminal, and only the run Dormouse launched may open files ([#979](https://github.com/diffplug/dormouse/pull/979), [#1061](https://github.com/diffplug/dormouse/pull/1061)).
- Pane drag and drop: drop on a pane's middle to swap, on its outer thirds to split, or on gutters and window edges; pause on an edge and slide along it to drop beside a group of panes (replacing scroll-wheel scope cycling); Escape cancels; Tool and browser panes drag and resize like terminals ([#1177](https://github.com/diffplug/dormouse/pull/1177), [#905](https://github.com/diffplug/dormouse/pull/905), [#1168](https://github.com/diffplug/dormouse/pull/1168)).
- Alerts are never silently dropped: a task finishing while you watch becomes a TODO, deferral waits only while a program is confirmed busy, only output that changes the screen counts as working, and "pause" is now "defer" ([#1080](https://github.com/diffplug/dormouse/pull/1080), [#1083](https://github.com/diffplug/dormouse/pull/1083), [#1171](https://github.com/diffplug/dormouse/pull/1171), [#1107](https://github.com/diffplug/dormouse/pull/1107)).
- The terminal context panel is denser and torn from its source pane, with the other panes dimmed behind it ([#1010](https://github.com/diffplug/dormouse/pull/1010)).
- Browser panes nobody can see stop streaming; iframe pages keep their origin and data across Reload ([#958](https://github.com/diffplug/dormouse/pull/958)).
- Settings → Network levels are renamed "Nowhere", "Local networks only", "Anywhere", and "Anywhere, through \<your Relay>" ([#1039](https://github.com/diffplug/dormouse/pull/1039)).
- Pocket asks for a passkey far less often: it stays signed in across launches, and reconnects to a recently used computer within that computer's presence window ([#1044](https://github.com/diffplug/dormouse/pull/1044)).
- Only a paired phone can register for push notifications. Phones paired before this release keep their registrations, but must pair again to re-enable push ([#1226](https://github.com/diffplug/dormouse/pull/1226)).
- Natural Voice (formerly managed voice, still a Hosted preview) enrolls separately from remote control, offers a curated set of voices, works in VS Code, and deletes its token at Hosted when turned off ([#999](https://github.com/diffplug/dormouse/pull/999), [#1000](https://github.com/diffplug/dormouse/pull/1000), [#1191](https://github.com/diffplug/dormouse/pull/1191), [#1207](https://github.com/diffplug/dormouse/pull/1207)).
- A terminal link that opens another app names it in a confirmation, a document link to an HTML or SVG page asks first, and dangerous Windows protocol handlers are blocked ([#1101](https://github.com/diffplug/dormouse/pull/1101), [#1201](https://github.com/diffplug/dormouse/pull/1201)).
- The pairing approval dialog shows only the device names Pocket itself sends ([#1163](https://github.com/diffplug/dormouse/pull/1163)).

### Fixed
- Security hardening: safe path quoting for PowerShell and fish, control and bidi characters refused in Tool definitions and links, a tighter webview CSP, no repo-configured git fsmonitor, planted Windows executables and network-share browser paths refused, Playwright loaded only from its own install, owner-only logs, and stricter Local networks and passkey checks ([#1033](https://github.com/diffplug/dormouse/pull/1033), [#1065](https://github.com/diffplug/dormouse/pull/1065), [#1060](https://github.com/diffplug/dormouse/pull/1060), [#1040](https://github.com/diffplug/dormouse/pull/1040), [#1197](https://github.com/diffplug/dormouse/pull/1197), [#1162](https://github.com/diffplug/dormouse/pull/1162), [#1034](https://github.com/diffplug/dormouse/pull/1034), [#988](https://github.com/diffplug/dormouse/pull/988), [#1031](https://github.com/diffplug/dormouse/pull/1031), [#1224](https://github.com/diffplug/dormouse/pull/1224), [#1240](https://github.com/diffplug/dormouse/pull/1240), [#1223](https://github.com/diffplug/dormouse/pull/1223), [#1243](https://github.com/diffplug/dormouse/pull/1243), [#1237](https://github.com/diffplug/dormouse/pull/1237), [#1242](https://github.com/diffplug/dormouse/pull/1242)).
- Copying goes through the host's native clipboard, so copies no longer fail intermittently ([#1198](https://github.com/diffplug/dormouse/pull/1198)).
- On Windows, WSL and Git Bash terminals start correctly again, shells stop promptly on close, typing no longer lags while ports are probed, and copy-editor keys no longer leak to the terminal ([#1253](https://github.com/diffplug/dormouse/pull/1253), [#985](https://github.com/diffplug/dormouse/pull/985), [#928](https://github.com/diffplug/dormouse/pull/928), [#951](https://github.com/diffplug/dormouse/pull/951)).
- Agent-browser panes no longer freeze on a stale tab, hover and wheel reach unselected browser panes, and narrow viewports render cleanly and survive a provider swap; `dor agent-browser dor-diagnostics` reports on a frozen stream ([#1176](https://github.com/diffplug/dormouse/pull/1176), [#1175](https://github.com/diffplug/dormouse/pull/1175), [#1100](https://github.com/diffplug/dormouse/pull/1100), [#1124](https://github.com/diffplug/dormouse/pull/1124)).
- App restart resumes every supported agent, including Codex 0.160, agents interrupted mid-reply, and narrow or hidden panes ([#960](https://github.com/diffplug/dormouse/pull/960)).
- A crashed full-screen program no longer leaves mouse modes stuck, and starting Dormouse from Claude Code no longer turns off transcript saving in its panes ([#1157](https://github.com/diffplug/dormouse/pull/1157)).
- Restarting a command in place no longer rings a spurious exit alert, and a serving Tool shows its TODO pill ([#976](https://github.com/diffplug/dormouse/pull/976)).
- A shell displaced by session restore stops instead of streaming into the pane ([#1050](https://github.com/diffplug/dormouse/pull/1050), [#1070](https://github.com/diffplug/dormouse/pull/1070)).
- Pane resizing follows the pointer when minimum sizes clamp the layout ([#901](https://github.com/diffplug/dormouse/pull/901)).
- `dor ensure` and `dor tool` accept `--flag=value` before `--`, and `dor kill` / `dor reopen` help shows valid JSON ([#1116](https://github.com/diffplug/dormouse/pull/1116), [#1184](https://github.com/diffplug/dormouse/pull/1184)).
- Enabling Pocket push no longer fails on removed or other-account computers, and a removed computer's push registration is retired ([#1095](https://github.com/diffplug/dormouse/pull/1095), [#1238](https://github.com/diffplug/dormouse/pull/1238), [#1239](https://github.com/diffplug/dormouse/pull/1239)).
- One-time connection: a stalled attempt can be retried, and the phone page shows expiry at the deadline ([#918](https://github.com/diffplug/dormouse/pull/918), [#916](https://github.com/diffplug/dormouse/pull/916)).
- Fixed update approval during the launch check, `dor` request routing across windows, VS Code terminal adoption on reload, and lost pairing outcomes ([#959](https://github.com/diffplug/dormouse/pull/959)).
- 🔌 Closing VS Code shuts terminals down gracefully, and a malformed theme push no longer half-applies ([#983](https://github.com/diffplug/dormouse/pull/983)).
- 🔌 On Windows, remote control between VS Code windows uses an unpredictable pipe name ([#1252](https://github.com/diffplug/dormouse/pull/1252)).
- 🖥️ macOS logout or restart with Dormouse open no longer aborts ([#990](https://github.com/diffplug/dormouse/pull/990)).
- 🖥️ On macOS, Cmd+C/X/V and undo work inside Tool editors through a native Edit menu ([#943](https://github.com/diffplug/dormouse/pull/943)).
- 🖥️ Windows have a minimum size and reopen on screen ([#1058](https://github.com/diffplug/dormouse/pull/1058)).
- 🖥️ Updated rustls for GHSA-2mjx-qc3c-rqvc ([#1073](https://github.com/diffplug/dormouse/pull/1073)).

## [1.2.0] - 2026-10-01
### Added
- **Pairing improvements and phone connections**
  - Connect without an account using a one-time QR link. ([#836](https://github.com/diffplug/dormouse/pull/836), [#865](https://github.com/diffplug/dormouse/pull/865)).
  - Persistent pairing via hosted.dormouse.sh is allowed for beta users ([#512](https://github.com/diffplug/dormouse/pull/512), [#517](https://github.com/diffplug/dormouse/pull/517), [#422](https://github.com/diffplug/dormouse/pull/422), [#458](https://github.com/diffplug/dormouse/pull/458), [#467](https://github.com/diffplug/dormouse/pull/467)).
  - Enroll with Hosted from Settings; persistent Hosted connections and encrypted push delivery are available as an admin-only preview ([#872](https://github.com/diffplug/dormouse/pull/872), [#870](https://github.com/diffplug/dormouse/pull/870)).
- **Dor Tools and local files**
  - Run project-defined Tools with terminal and browser views. Browse files and folders with `dor open`, or reuse one preview pane with `--preview` ([#676](https://github.com/diffplug/dormouse/pull/676), [#835](https://github.com/diffplug/dormouse/pull/835)).
  - Added a built-in VS Code-style text editor and folder browser. ([#851](https://github.com/diffplug/dormouse/pull/851)).
- **Copy preview** — edit selected terminal text before copying ([#885](https://github.com/diffplug/dormouse/pull/885)).
- **Terminal context and agent controls**
  - Inspect commands, directories, notifications, and listening ports; open a helper terminal beside its source and promote it to a pane ([#573](https://github.com/diffplug/dormouse/pull/573), [#768](https://github.com/diffplug/dormouse/pull/768)).
  - Use `dor await` to wait for completion and paced `dor send` input to drive TUIs reliably ([#434](https://github.com/diffplug/dormouse/pull/434), [#689](https://github.com/diffplug/dormouse/pull/689)).
- **Alerts and alarms**
  - Watch commands across terminals, hear spoken alerts, and receive encrypted phone push notifications. Configure delivery delays and per-Workspace overrides ([#325](https://github.com/diffplug/dormouse/pull/325), [#327](https://github.com/diffplug/dormouse/pull/327), [#332](https://github.com/diffplug/dormouse/pull/332), [#667](https://github.com/diffplug/dormouse/pull/667)).
  - Alerts follow user attention and can wait for output to stop, preserving pending alerts without repeating alarms ([#776](https://github.com/diffplug/dormouse/pull/776), [#886](https://github.com/diffplug/dormouse/pull/886)).
- **Pocket improvements** — direct connections from both desktop hosts, edge scrolling with momentum, and more reliable Safari pairing and iOS push ([#613](https://github.com/diffplug/dormouse/pull/613), [#821](https://github.com/diffplug/dormouse/pull/821), [#848](https://github.com/diffplug/dormouse/pull/848), [#854](https://github.com/diffplug/dormouse/pull/854), [#629](https://github.com/diffplug/dormouse/pull/629), [#338](https://github.com/diffplug/dormouse/pull/338)).
- **Inline images** — display Sixel and iTerm2 images in desktop terminals and Pocket ([#548](https://github.com/diffplug/dormouse/pull/548)).
- 🖥️ **Workspaces and windows**
  - Organize terminals into tabs, transfer Workspaces between windows, or tear one into a new window while processes keep running ([#630](https://github.com/diffplug/dormouse/pull/630)).
  - Move panes between Workspaces by dragging or `dor move`; automatic names reflect the repository and branch, and tab TODO buttons jump to pending work ([#887](https://github.com/diffplug/dormouse/pull/887), [#760](https://github.com/diffplug/dormouse/pull/760), [#787](https://github.com/diffplug/dormouse/pull/787)).

### Changed
- **Agent recovery** — supported agents automatically resume captured conversations after orderly shutdown; cold starts restore layouts and working directories without replaying saved scrollback. Standalone can restart from the app menu or updater ([#391](https://github.com/diffplug/dormouse/pull/391), [#786](https://github.com/diffplug/dormouse/pull/786), [#686](https://github.com/diffplug/dormouse/pull/686)).
- **Browser controls** — use `dor agent-browser` and `dor playwright` in place of `dor ab` and `dor pw`. Update saved Tool renderer names to the full provider names and reopen old automated browser panes. Viewports default to 1440×900, with fixed presets or pane synchronization ([#791](https://github.com/diffplug/dormouse/pull/791), [#833](https://github.com/diffplug/dormouse/pull/833)).
- **Settings and network policy** — search Settings by topic and choose which connections Dormouse opens automatically. New installs start at Nothing; enable a network policy for remote control and automatic desktop update checks. Self-hosting requires a build configured for your Relay ([#792](https://github.com/diffplug/dormouse/pull/792), [#863](https://github.com/diffplug/dormouse/pull/863), [#857](https://github.com/diffplug/dormouse/pull/857)).
- **Rendering** — WebGL terminal text, smoother focus-ring motion, and preserved browser state when panes are minimized ([#326](https://github.com/diffplug/dormouse/pull/326), [#611](https://github.com/diffplug/dormouse/pull/611), [#612](https://github.com/diffplug/dormouse/pull/612)).

### Fixed
- **Security hardening** — safer paste and shell-path handling, authenticated control sockets, and stronger browser-proxy and VS Code message boundaries ([#453](https://github.com/diffplug/dormouse/pull/453), [#432](https://github.com/diffplug/dormouse/pull/432), [#433](https://github.com/diffplug/dormouse/pull/433), [#378](https://github.com/diffplug/dormouse/pull/378)).
- **Browser launches** — use the shell's environment to find provider commands, leave layout and focus intact on failure, and keep viewport resizing synchronized ([#830](https://github.com/diffplug/dormouse/pull/830), [#820](https://github.com/diffplug/dormouse/pull/820), [#788](https://github.com/diffplug/dormouse/pull/788)).
- 🖥️ Fixed the macOS 27 event-loop crash and slow clipboard reads freezing the app; Workspace moves and confirmations no longer lose saved state or act on superseded requests ([#824](https://github.com/diffplug/dormouse/pull/824), [#321](https://github.com/diffplug/dormouse/pull/321), [#888](https://github.com/diffplug/dormouse/pull/888)).

## [1.1.0] - 2026-07-16
### Changed
- Zooming a pane (`z`) now elevates and animates it above the tiled layout and couples it to focus: pressing `z` zooms the pane **and** enters passthrough, and the zoom ends the moment you leave passthrough or focus another pane (rather than staying maximized until you toggle it back). Manual splits (`|` `%` `-` `"`, header split buttons) and Host New Terminal actions now immediately select the new pane and enter passthrough, so building a layout with several splits in a row means re-entering command mode between them; background control-plane creation (`dor split`, `dor ensure`, `dor agent-browser`, `dor iframe`) is unchanged ([#265](https://github.com/diffplug/dormouse/pull/265)).

### Fixed
- 🖥️ zsh no longer writes its command history (`.zsh_history`) into the signed macOS app bundle, which could corrupt the app's code signature and make Gatekeeper refuse to launch it as "damaged"; history now lands in your home directory as it would without Dormouse ([#266](https://github.com/diffplug/dormouse/pull/266)).

## [1.0.1] - 2026-07-14
### Fixed
- 🖥️ CI release artifacts now include the zsh shell-integration files (`.zshenv`, `.zshrc`, `.zprofile`), which `actions/upload-artifact` silently dropped as hidden dotfiles. This is what blocked the standalone v1.0.0 binaries from shipping — hash verification correctly refused the incomplete artifacts — so 1.0.1 is the first standalone release of the 1.0 feature set. The VS Code extension was unaffected ([7ef0f440](https://github.com/diffplug/dormouse/commit/7ef0f440c8631a9616093e1c682b0425b682369a)).

## [1.0.0] - 2026-07-14
### Added
- Added the **`dor` CLI**, staged onto the `PATH` of every Dormouse-launched terminal so you — or a coding agent — can drive the terminal grid from the command line. Surface commands open in the background without stealing focus ([#120](https://github.com/diffplug/dormouse/pull/120), [#212](https://github.com/diffplug/dormouse/pull/212), [#234](https://github.com/diffplug/dormouse/pull/234), [#239](https://github.com/diffplug/dormouse/pull/239), [#240](https://github.com/diffplug/dormouse/pull/240)):
  - `dor split` / `dor ensure` — open a new surface, or reuse-or-launch a command by working directory (with `--restart` to interrupt and re-run in place).
  - `dor list` — one unified surface listing, with `--ports`, `--json`, and filters.
  - `dor send` / `dor read` / `dor kill` — drive input, read the screen, or close a surface, addressed by stable `surface:N` handles.
  - `dor skill` (`--install`) — print the bundled agent skill, or drop a bootstrap stub into your project so a coding agent knows how to use `dor`.
- Added **browser surfaces** — any pane can now host a web view in one of three swappable render modes: an AI-agent-driven browser screencast (`dor agent-browser`), a popped-out browser window, or a proxied iframe that loads pages which normally block framing (`dor iframe`), with back/forward, an editable URL bar, and one-click links to detected local dev servers ([#140](https://github.com/diffplug/dormouse/pull/140), [#143](https://github.com/diffplug/dormouse/pull/143), [#156](https://github.com/diffplug/dormouse/pull/156), [#241](https://github.com/diffplug/dormouse/pull/241)).
- Terminals now detect shell prompts and command boundaries automatically via injected OSC 633 shell integration — covering zsh, bash, PowerShell, Git Bash, and WSL — so pane titles and command-run tracking populate without any setup ([#133](https://github.com/diffplug/dormouse/pull/133), [#147](https://github.com/diffplug/dormouse/pull/147)).
- Dormouse now answers terminal color queries (OSC 10/11/12) from the active theme, so TUIs like Codex that probe the background color render their adaptive UI correctly instead of assuming a dark terminal on light themes ([#202](https://github.com/diffplug/dormouse/pull/202)).
- 🔌 The VS Code extension reflects a workspace's attention status onto native chrome — appending a bell and/or `[TODO]` to the panel/tab title and showing a badge on the view — so ringing terminals and pending TODOs are visible even when the Dormouse view isn't focused ([#197](https://github.com/diffplug/dormouse/pull/197)).

### Changed
- **BREAKING** Rebuilt the tiling layout engine in-house (replacing the dockview library): rearranging panes no longer blurs the focused terminal or reloads embedded browser views, drag-and-drop can drop against an ancestor split (scroll to cycle drop depth), and split/close/restore animations were reworked. Upgrading from an earlier version starts with a fresh window — terminals, layout, and minimized panes saved by older releases are not restored; sessions save and restore normally from 1.0.0 onward ([#228](https://github.com/diffplug/dormouse/pull/228), [#232](https://github.com/diffplug/dormouse/pull/232)).
- Smoother browser screencast: byte-identical frames skip re-decoding and off-screen browser panes park their stream; on the standalone app, screenshot data no longer shares the terminal's data pipe, so terminals no longer stutter while a screencast streams ([#204](https://github.com/diffplug/dormouse/pull/204)).
- 🖥️ The standalone app now intercepts every quit path (Cmd+Q, window close, Dock quit, OS shutdown) to shut terminals down gracefully, capture their final scrollback, and durably save your session before exiting — prompting for confirmation when terminals are still running ([#230](https://github.com/diffplug/dormouse/pull/230)).

### Fixed
- Pane header minimize and close buttons stay fully visible as a pane narrows, instead of being clipped or pushed off ([#148](https://github.com/diffplug/dormouse/pull/148)).
- Terminal text selection no longer gets stuck when the mouse button is released over an adjacent browser or iframe pane; the drag finalizes immediately ([#157](https://github.com/diffplug/dormouse/pull/157)).
- The command-mode selection highlight now wraps the entire browser-surface pane, including its tab header, instead of stopping short below the tab bar ([#164](https://github.com/diffplug/dormouse/pull/164)).
- `dor` and `dor agent-browser` now work on Windows — spawning `agent-browser` through its `.cmd` shim without hanging on the browser daemon, and on the standalone app `dor` output now appears, its `PATH` survives Git Bash login shells, and `dor --version` / `-v` is accepted ([#188](https://github.com/diffplug/dormouse/pull/188), [#224](https://github.com/diffplug/dormouse/pull/224)).
- On Windows, Shift+Enter and Ctrl+J now insert a newline (instead of submitting or doing nothing) in TUIs that read keyboard input via the Console API behind ConPTY, such as Codex. Dormouse advertises win32-input-mode so those apps receive faithful Win32 key events, the same way Windows Terminal does. Claude Code and macOS/Linux are unaffected — they continue to use the kitty keyboard protocol ([#117](https://github.com/diffplug/dormouse/pull/117)).
- 🖥️ Windows auto-update no longer fails with an "Error opening file for writing" on `conpty.node`; the Node sidecar is killed and fully exits before the installer runs ([#119](https://github.com/diffplug/dormouse/pull/119)).
- 🖥️ Pasting on the Windows desktop app no longer spawns flickering, focus-stealing PowerShell windows; clipboard reads go through native Win32 calls ([#205](https://github.com/diffplug/dormouse/pull/205)).
- 🖥️ The macOS desktop app shows the correct, padded Dock icon at launch ([#163](https://github.com/diffplug/dormouse/pull/163)).
- 🖥️ Native controls (scrollbars, form inputs, autofill) in the desktop app follow the selected theme's light or dark appearance instead of the OS setting ([#238](https://github.com/diffplug/dormouse/pull/238)).
- 🖥️ Long-running standalone sessions no longer grow the app's on-disk storage without bound; session state now uses a bounded Rust-backed per-window file store instead of WebKit `localStorage` ([#225](https://github.com/diffplug/dormouse/pull/225)).


## [0.11.0] - 2026-05-28
### Added
- Pane titles now read the running command off the rendered prompt line, so the title is correct whether the command was typed, recalled from history, or pasted, and it survives session restore / VS Code panel reopen ([#102](https://github.com/diffplug/dormouse/pull/102)).
### Changed
- 🖥️ The standalone app is now named **Dormouse Terminal** so it surfaces when you search for "Term" ([#111](https://github.com/diffplug/dormouse/pull/111)).
### Fixed
- On Windows, pane titles no longer show a bare interpreter path such as **cmd.exe**; the detected command is shown instead, and cmd.exe and Git Bash prompts are now recognized ([#103](https://github.com/diffplug/dormouse/pull/103)).
- 🖥️ A stray Windows Terminal window no longer flashes behind the standalone app on Windows 11 where Windows Terminal is the default terminal ([#110](https://github.com/diffplug/dormouse/pull/110)).
- 🔌 VS Code workbench chords now reach the terminal: **Cmd/Ctrl+P** (Go to File), **Cmd/Ctrl+Shift+P** and **F1** (Command Palette), and **Cmd/Ctrl+B** (toggle sidebar) fire even when a focused TUI has switched on an enhanced keyboard protocol ([#112](https://github.com/diffplug/dormouse/pull/112)).


## [0.10.2] - 2026-05-19
### Changed
- Internal refactor unifying modal primitives and renaming dialog components to modals; Storybook entries reorganized to match ([#78](https://github.com/diffplug/dormouse/pull/78)).

## [0.10.1] - 2026-05-19
### Changed
- Refreshed dependencies ([#76](https://github.com/diffplug/dormouse/pull/76)).

## [0.10.0] - 2026-05-18
### Added
- OSC 8 hyperlinks emitted by terminal programs are now clickable, with a confirmation dialog before opening external URLs ([#75](https://github.com/diffplug/dormouse/pull/75)).
- Kitty keyboard protocol is enabled so TUIs like Claude Code can distinguish Shift+Enter from Enter ([#71](https://github.com/diffplug/dormouse/pull/71)).
- Per-pane shell CWD tracking, plus an inline warning popover when a terminal program attempts an illegal rename ([#59](https://github.com/diffplug/dormouse/pull/59)).
- iTerm2-style OSC notifications and terminal bells are now recognized and surfaced as alerts ([#57](https://github.com/diffplug/dormouse/pull/57)).
- New panes inherit the working directory of the source pane when splitting ([#66](https://github.com/diffplug/dormouse/pull/66), closes [#4](https://github.com/diffplug/dormouse/issues/4)).
- Panes whose shell is still untouched skip the kill-confirmation prompt ([#61](https://github.com/diffplug/dormouse/pull/61)).

### Changed
- **BREAKING** Rebranded from MouseTerm to Dormouse — new VS Code extension (`diffplug.dormouse`), new standalone bundle identifier (`sh.dormouse.standalone`), and new home at [dormouse.sh](https://dormouse.sh). Existing MouseTerm installs will not auto-update; install Dormouse fresh ([#70](https://github.com/diffplug/dormouse/pull/70)).
- Alert model reworked to unify our existing "watching" model with OSC 9/99/777 and command-exit ([#67](https://github.com/diffplug/dormouse/pull/67)).
- 🖥️ Auto-update banner now requires explicit approval before downloading, and "What's new" links are pinned to the target version ([#48](https://github.com/diffplug/dormouse/pull/48)).

### Fixed
- Mouse events no longer leak through to the PTY while the mouse-override modifier is held ([#55](https://github.com/diffplug/dormouse/pull/55)).
- 🖥️ Ctrl+V no longer triggers the macOS WKWebView paste permission prompt on standalone ([#65](https://github.com/diffplug/dormouse/pull/65)).

## [0.9.1] - 2026-05-01
### Changed
- 🖥️ Drop-to-paste from the OS file explorer is temporarily inert on standalone while we wait on upstream Tauri ([tauri#14373](https://github.com/tauri-apps/tauri/issues/14373)) to allow native drag-drop without blocking HTML5 drag events ([#39](https://github.com/diffplug/dormouse/pull/39)).

### Fixed
- The mouse-override banner now renders inline in the terminal pane body and no longer stacks with the action-button tooltip ([#43](https://github.com/diffplug/dormouse/pull/43)).
- Themes with translucent selection backgrounds (e.g. Selenized Dark) no longer bleed through MouseTerm's solid AppBar and tab fills ([#37](https://github.com/diffplug/dormouse/pull/37)).
- 🖥️ Force-closing the standalone host now reliably kills the Node sidecar tree via a Windows Job Object / Unix process group, so subsequent builds no longer hit orphan `node.exe` processes locking files ([#41](https://github.com/diffplug/dormouse/pull/41)).
- 🖥️ Standalone macOS terminals run zsh as a login shell when no args are provided, so `~/.zprofile` runs and Homebrew/asdf land on `PATH` ([#40](https://github.com/diffplug/dormouse/pull/40)).
- 🖥️ Pane drag-and-drop reordering works again on standalone ([#39](https://github.com/diffplug/dormouse/pull/39)).

## [0.9.0] - 2026-04-30

### Added
- 🖥️ Debug dialog for failed auto-updates — surfaces the error and copies a pre-filled bug report (version, platform, last ~10 KB of `mouseterm.log`) ([#35](https://github.com/diffplug/dormouse/pull/35)).

### Fixed
- Terminals auto-spawned from a blank workspace now respect the selected shell ([#33](https://github.com/diffplug/dormouse/pull/33)).
- 🖥️ Polish app bar header to align with pane chrome and shared design tokens ([#34](https://github.com/diffplug/dormouse/pull/34)).
- 🖥️ macOS auto-update — strip AppleDouble (`._*`) sidecars from the signed tarball that were breaking every v0.7.x → v0.8.0 install ([#35](https://github.com/diffplug/dormouse/pull/35)).

## [0.8.0] - 2026-04-29
- Add intuitive shortcuts alongside the tmux shortcuts.
- Simplify the TODO behavior to clear when ENTER pressed within a session, got rid of the "soft TODO" system.
- Improve VS Code theme translation.
  - Added a "Theme debugger" to assist with this.
- Fix terminal selection on Windows.

## [0.7.0] - 2026-04-22
- Overhaul the theming system.
- Overhaul mouse and clipboard handling.
- Overhaul alerting system.

## [0.6.2] - 2026-04-13
- Fix issues with deployed Tauri on Win and Mac (Linux is working great!)

## [0.6.1] - 2026-04-13
- Fix missing Tauri update permissions.

## [0.6.0] - 2026-04-13
- Standalone: fix some issues with node sidecar.
- Standalone: app-rendered title bar.

## [0.5.2] - 2026-04-10
- Codex fixes.

## [0.5.1] - 2026-04-10
- Fix uploading glob.

## [0.5.0] - 2026-04-10
- Get ready to test auto-update for the standalone apps.
- Add icons to the standalone apps.

## [0.4.0] - 2026-04-10
- Yet yet another initial release to test publishing.

## [0.3.0] - 2026-04-10
- Yet another initial release to test publishing.

## [0.2.0] - 2026-04-09
- Another initial release to test publishing.

## [0.1.0] - 2026-04-09
- Initial release to test publishing.
