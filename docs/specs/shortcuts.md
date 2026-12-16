# Keyboard Shortcuts

> - See `docs/specs/glossary.md` for the Session / Pane / Door / baseboard vocabulary and the two mode names used in every row.
> - Behavior belongs to [layout.md](layout.md) (modes, kill/rename, navigation, header menu), [mouse-and-clipboard.md](mouse-and-clipboard.md) (selection, copy, paste), [dor-browser.md](dor-browser.md) (browser surfaces), [tiling-engine.md](tiling-engine.md) (drag gestures), [mobile-terminal-ui.md](mobile-terminal-ui.md) (mobile) and [vscode.md](vscode.md) (the workbench mirror) — change it there first, then sync here.
> - Bindings dispatched before layout's passthrough gate fire in both modes; the rest are command-mode only ([layout.md](layout.md#keyboard-shortcuts-command-mode) owns dispatch order and the dialog gate).

## Mode switching

| Key | Action | Description |
|-----|--------|-------------|
| The command-mode gesture: Left ⌘ → Right ⌘ on macOS, Left Alt → Right Alt elsewhere (less than 500 ms) | Enter command mode | Only exits passthrough; inert in command mode. Settings → General picks two other modifier keys. |
| `Enter` (command) | Enter passthrough or activate | Focus the selected pane or reattach a door; Workspace targets follow the table below. |

An iframe's proxy shim (`docs/specs/dor-browser.md`) and a pane webview's host (`docs/specs/webview-pane.md`) detect the gesture where the Wall cannot.

## Pane actions (command mode)

Modifier handling: [layout.md](layout.md#keyboard-shortcuts-command-mode).

| Key | Action | Description |
|-----|--------|-------------|
| `\|` or `%` | Split left/right | New pane to the right, selected, in passthrough. |
| `-` or `"` | Split top/bottom | New pane below, selected, in passthrough. |
| `z` | Zoom and focus | Zooms the selected pane and enters passthrough; on the zoomed pane, unzooms it and stays in command mode. |
| `m` or `d` | Minimize / reattach | Stays in command mode, unlike `Enter` on a door. |
| `k` or `x` | Kill | Kills the selected pane or door behind a random-letter prompt; a reopenable or trivial close skips it. |
| `Ctrl+C` ×2 | Interrupt | Interrupts a terminal; a Tool becomes its terminal, interrupted; a browser becomes a fresh terminal. Then passthrough. Not `Ctrl+Shift+C`. |
| `u` | Reopen | Reopens the last closed Surface, browser tab, Workspace, or window, whatever is selected; macOS `⌘⇧T` works in both modes. |
| `,` | Rename selected item | Rename the selected terminal or Tool pane or Workspace tab; consumed no-op on browser surfaces, doors, "N more…", and `+`. |
| `a` | Alert | Dismiss the ring if any, then open the terminal context's properties. Terminal Surfaces only; doors excluded. |
| `t` | Toggle todo | Toggle the TODO marker on the selected Surface, terminal or browser; doors excluded. |
| `?` | Context properties | The terminal context on terminal panes, the browser context on browser panes; inert on doors. |
| `!` | Terminal context terminal | Focuses the aux terminal, or a Tool's primary terminal. Terminal panes only; consumed no-op on browser panes, inert on doors. |
| `]` / `[` | Next / previous tab | On a tabbed browser pane ([dor-browser.md](dor-browser.md#tabs)), in command mode; consumed no-op elsewhere. |

## Workspaces (command mode)

Standalone and the desktop playground — a bare Wall (VS Code) leaves these keys unbound.

| Key | Action | Description |
|-----|--------|-------------|
| `1`–`9` | Select by position | Activate the nth Workspace in strip order with its tab selected; out of range is a consumed no-op. |
| `,` | Rename selected item | Edit the highlighted Workspace tab, without activating it. |
| `k` or `x` | Close Workspace | Close the highlighted tab through its `×` action, including its confirmation. |
| `Enter` (Workspace tab) | Activate / focus | An inactive tab activates in command mode; an active tab enters its terminal in passthrough. |
| `Enter` (`+`) | New Workspace | Creates and focuses its terminal in passthrough after mount. |
| `?` (Workspace tab) | Tab menu | Opens the highlighted tab's menu (`docs/specs/layout.md` → Workspace tabs). |
| `Enter` or `?` ("N more…") | Hidden Workspaces | Opens the dropdown of tabs with no room in the strip. |
| `⌘B` (macOS) / `Ctrl+B` (others), both modes | Toggle pinned sidebar | Proxied pages too ([layout.md](layout.md#sidebar)). |

## Navigation (command mode)

| Key | Action | Description |
|-----|--------|-------------|
| `↑` / `↓` / `←` / `→` (without Cmd/Ctrl/Alt) | Move selection | Navigate panes and doors, `←` `→` crossing between main and an expanded sidebar; opposite directions backtrack. Down with no pane below selects the first door, Up from a door the last pane, Up from a top-edge pane the active Workspace tab. |
| `←` / `→` (Workspace strip) | Highlight tab / "N more…" / `+` | Traverse what the strip shows, in its order (`docs/specs/layout.md` → Workspace tabs), without activation, stopping at either end. Down returns to the originating live pane, else the first. |
| `⌘`+arrows or `Ctrl`+arrows | Swap surfaces | Swap the two panes' Surfaces; the opposite chord swaps back. Either modifier, every platform; consumed no-op on non-pane chrome. |

## Terminal selection & clipboard

Both modes, ahead of the passthrough gate, and only on a terminal **selected** Surface — a browser surface or a Tool without its terminal view shown owns its page clipboard keys (below); a focused context terminal owns terminal clipboard keys; a focused Dormouse text field owns its clipboard chords (`docs/specs/mouse-and-clipboard.md` §8.9).

| Key | Action | Description |
|-----|--------|-------------|
| `e` | Extend to token | Mid-drag only: extend the selection to the full URL/path token at the cursor; consumed but inert with no token. |
| `Alt` (hold) | Block / linewise | Block (rectangular) rather than linewise, live through the drag; touch latches it with a double-tap-then-drag. |
| `Esc` | Cancel selection | Cancel the in-progress drag, or in passthrough close the copy editor and clear its selection. |
| *(any other key)* | — | Swallowed during a terminal-handled drag, never reaching the inside program (`docs/specs/mouse-and-clipboard.md` §3.6); with the copy editor open, closes it and reaches the terminal. |
| `⌘C` (macOS) / `Ctrl+C` (others) | Copy | Copy editor: copy what it shows (`⇧` optional); over a program-owned drag, open it. |
| `e` / `⇧E`, `f` / `⇧F`, `←` `→` / `⇧←` `⇧→`, `↵` | Copy editor | Passthrough only: scope, format, edges, copy (`docs/specs/mouse-and-clipboard.md` §4.3). |
| `⌘V` / `⌘⇧V` / `Ctrl+V` / `Ctrl+Shift+V` | Paste | Paste into the terminal; the `Ctrl` variants are intercepted on every platform, macOS included. |

On macOS `Ctrl+C` still reaches the running program. Literal-next input: `docs/specs/mouse-and-clipboard.md` §8.3.

## Browser surfaces (passthrough)

Every key not claimed above forwards to the embedded page while a screencast pane is interactive; an `iframe`-rendered surface receives keys natively (`docs/specs/dor-browser.md`).

| Key | Action | Description |
|-----|--------|-------------|
| `⌘V` (macOS) / `Ctrl+V` (others) | Paste into page | Inserts the *local* clipboard as text through the host. On macOS, `Ctrl+V` goes to the page. |
| `⌘` (macOS) / `Ctrl` (others) + `a` / `c` / `x` | Select all / copy / cut | Routed through the host's `edit` operation. On macOS, `Ctrl` + these keys goes to the page. |
| `⌘=` / `⌘-` / `⌘0` (macOS) / `Ctrl` + those keys or the wheel (Windows), `webview` surface | Zoom in / out / actual size | Zooms the page in the pane webview that holds the keyboard (`docs/specs/webview-pane.md` -> "Keyboard and pointer"). |
| `⌘T` (macOS) / `Ctrl+T` (others) | New tab | On a tabbed browser pane ([dor-browser.md](dor-browser.md#tabs)), as every tab chord here; never reaches the page. |
| `⌘W` (macOS) / `Ctrl+W`, `Ctrl+F4` (others) | Close tab | |
| `⌃Tab` / `⌃⇧Tab`; `⌘⇧]` / `⌘⇧[` (macOS); `Ctrl+PgDn` / `Ctrl+PgUp` (others) | Next / previous tab | Where VS Code claims a chord first, only the command-mode keys work. |
| `⌘1`–`⌘8` / `⌘9` (macOS); `Ctrl+1`–`Ctrl+8` / `Ctrl+9` (others) | Nth tab / last tab | |
| `⌘[` / `⌘]` (macOS); `Alt+←` / `Alt+→` (others) | Back / Forward | |
| `⌘R` (macOS); `Ctrl+R`, `F5` (others) | Reload | |
| `⌘⇧T` (macOS) | Reopen | [reopen.md](reopen.md#reopen-verb) |

## Terminal context properties

Live whenever the properties show; a field keeps its keys. Option/AltGr permits the symbol keys. A list, the Reset confirmation included, shows in the context: `1`–`9` choose by position, `n` a new workspace, `Enter` the focused row, arrows move, `Esc` closes it.

| Key | Action |
|-----|--------|
| `s` / `c` | Copy the Surface id / the directory |
| `m` | Improve the Tool |
| `w` | Move to workspace |
| `r` | Reveal the directory |
| `p` | Choose a port |
| `i` | List where the port, or a serving Tool's page, can show |
| `d` / `p` / `z` / `v` | A serving Tool's screencast sizes, as in the browser context |
| `b` | Break a serving Tool apart, from its `i` list |
| `1`–`9` | List the actions for a Tool's nth open file |
| `t` | Toggle TODO |
| `!` | Show and focus the terminal |
| `k` | Keep open (preview slot) |
| `[` / `]` | Tool document Back / Forward |
| `←` `→` `↑` `↓` | Place the context |
| `Esc` | Close |

## Browser context properties

Live as the terminal context's are.

| Key | Action |
|-----|--------|
| `s` / `c` / `u` | Copy the Surface id / the title / the URL |
| `w` | Move to workspace |
| `o` | Focus the origin terminal |
| `i` | List where the page can show |
| `d` / `p` / `z` / `v` | Desktop / phone / Resize with pane / the other sizes |
| `a` | Copy the command that drives the browser |
| `t` | Toggle TODO |
| `←` `→` `↑` `↓` | Place the context |
| `Esc` | Close |

## Dialogs, menus & prompts

| Key | Action | Description |
|-----|--------|-------------|
| `Esc` | Close / cancel | Dismiss a dialog or popover; cancel a rename or kill confirmation; decline a pane's trust prompt, which no other key answers; abort an in-progress sash or pane drag. |
| `1`–`9` (numbered dialog) | Choose | Acts on release; `Enter` takes the focused default, `1`. Owned by [layout.md](layout.md#keyboard-shortcuts-command-mode). |
| `Enter` | Confirm rename | Save the new name while renaming a pane; blur commits too. |
| `Tab` / `Shift+Tab` | Focus cycle | Cycle popover/dialog controls. In terminal context, navigate controls into the aux terminal; once the aux terminal's xterm has focus, Tab belongs to its program. |
| `Shift+F10` / `ContextMenu` | Workspace alert settings | On a focused baseboard alarm button (`docs/specs/alert.md` → Settings dialog). |
| `Shift+F10` / `ContextMenu` | Workspace tab menu | On a focused Workspace tab. |
| `1`–`9` (menu open) | Choose a row | The numbered row, on release, however the menu opened ([layout.md](layout.md#menus)). |
| `←` / `h` (Workspace tab menu) | Reorder first / Hide | Moves the tab first, or last (into "N more…" once tabs overflow) ([layout.md](layout.md#workspace-tabs)). |
| `↑` / `↓`, `Home` / `End` | Move in a menu | `Enter` chooses; `Esc` or `Tab` closes. |
| Prompted letter (unmodified, Shift optional) | Confirm kill | Type the letter shown; prompt routing: [layout.md](layout.md#kill-confirmation). |
| `Enter` / `Esc` (stray-key prompt) | Type / stay | Raised by a key no command-mode binding claims ([layout.md](layout.md#keyboard-shortcuts-command-mode)). |
| `Space` (command) | Activate control | On a focused button or switch; never a stray. |
| `⌘C` / `Ctrl+C` (terminal context) | Copy diagnostic | Copies selected diagnostic text, never the aux terminal's. |
| `⌘A` (macOS) | — | Cancelled outside text fields, both modes (`docs/specs/mouse-and-clipboard.md` → "3.9 Select All"). |

## Mobile physical keyboard

| Key | Action | Description |
|-----|--------|-------------|
| `Esc` (Sessions, Settings) | Back | One screen. |
| `⌘↵` / `Ctrl+↵` (Type) | Send | |
| `1` / `2` (Save changes?) | Save / Discard | |
| `Enter` / `Esc` (Paste?) | Paste / Cancel | |

## VS Code host

Mirrored workbench chords — the terminal still receives the key too; [vscode.md](vscode.md) owns the `lib/src/lib/vscode-keybindings.ts` allowlist and its revalidation.

| Key | VS Code command |
|-----|-----------------|
| `⌘P` / `Ctrl+P` | `workbench.action.quickOpen` |
| `⌘⇧P` / `Ctrl+Shift+P`, or `F1` (unmodified) | `workbench.action.showCommands` |
| `⌘B` / `Ctrl+B` | `workbench.action.toggleSidebarVisibility` |

Surface moves have no command-mode binding; see `docs/specs/layout.md` → Moving Surfaces between Workspaces.

The standalone host contributes no chords; `docs/specs/standalone.md` owns its native-menu contract.

## Implementation references

- `lib/src/components/wall/use-wall-keyboard.ts` — the capture-phase listener; `lib/src/components/wall/IframePanel.tsx` — the iframe-shim leader `message`
- `lib/src/components/wall/keyboard/` — one module per dispatch branch, platform modifiers included
- `lib/src/components/wall/chrome-keyboard-lease.ts`, `lib/src/lib/workspace-ui-store.ts` — the strip's keyboard suppression and rename/confirmation state
- `lib/src/lib/vscode-keybindings.ts` — the workbench mirror allowlist
- `lib/src/lib/terminal-mouse-router.ts` — live Alt tracking during a drag
- `lib/src/components/wall/TerminalContextView.tsx`, `lib/src/components/wall/InlineEditInput.tsx` — the popover/dialog handlers
- `lib/src/components/wall/agent-browser-surface-controller.ts` — browser key forwarding and the edit-chord bridge
