# Pane Webview

> - See `docs/specs/glossary.md` for canonical Surface / Session / Pane / Door vocabulary.
> - Owns the `webview` render mode of the browser Surface, a native view that loads the page at its real origin. `docs/specs/dor-browser.md` owns the browser Surface, its other renderers, and render swaps; `docs/specs/standalone.md` the host it runs in; `docs/specs/security-local.md` -> "Webview panes" what a page may reach.
> - A *pane webview* is the native view this spec describes; the *app webview* is the one that runs Dormouse.

## Host capability

A host offers the mode by setting `PlatformAdapter.paneWebview` before the first render; standalone sets it on macOS 14 and later and on Windows (rationale). **Must send one view's commands to the host one at a time, in order**, a still request aside (rationale). On Windows `open` answers before the view exists, and its page follows as events (rationale). **Must render a `webview` Surface with the iframe renderer on a host without it, keeping `renderMode` stored**, so the Surface returns to its mode on a host that has it.

Every pane webview is built with wry on the app window, in one Rust file, never through Tauri's `unstable` multiwebview (`docs/specs/security-local.md` -> "Webview panes"; rationale).

Source of truth: `PaneWebviewHost` in `lib/src/lib/platform/types.ts`; `initPaneWebview` in `standalone/src/tauri-adapter.ts`; `rendersInIframe` in `lib/src/components/wall/browser-surface.ts`; `standalone/src-tauri/src/pane_webview.rs`.

## Entry points

A webview pane opens from `dor webview` (`docs/specs/dor-cli.md` -> "dor webview and dor iframe"), a render swap, and the iframe renderer's refusals (`docs/specs/dor-browser.md` -> "Iframe Renderer"). A Client frames its local `http:` page as an iframe pane's (`docs/specs/remote-api.md` -> "Frames").

**Must open a web link in a webview pane by default on a host with them**:

- a confirmed `http(s)` terminal link, as its `dor webview`, the dialog's first choice (`docs/specs/dor-browser.md` -> "Open Targets");
- every iframe page's new-tab request, a Tool's included, as its `dor webview` too (`docs/specs/dor-browser.md` -> "Iframe Renderer");
- a listening port, its port row's first target (`docs/specs/dor-browser.md` -> "Pane Context Menu Connect").

Source of truth: `webviewCommand` in `dor/src/commands/iframe.ts`; `pageOf` in `lib/src/remote/burrow/embedded-pages.ts`; `PendingLinkDialog` in `lib/src/components/ExternalLinkModalHost.tsx`; `onOpenBrowserPane` and `openContextPort` in `lib/src/components/Wall.tsx`.

## Lifetime

Each tab (`docs/specs/dor-browser.md` -> "Tabs") has its own pane webview, which the host keys by an opaque view id derived from the Surface id; `views` in params names each tab's.

- **Must keep a Surface's tabs past its panel**: a mounting panel opens or adopts its active tab's view, an unmounting one only hides it.
- **Must create a tab's view only when the tab is first shown.**
- A move between Workspaces reloads nothing; one to another window reparents each tab's view as the tab is first shown there, so a background tab keeps its live page (rationale).
- **Only closing its tab, `closeBrowserSurface` from any window, the end of its window, a reload of that window's app webview, a first load that fails, its page's process ending, or, on Windows, its page closing itself destroys one** (rationale); on Windows a failed load shows the engine's error page, and only a view that cannot be built is destroyed. A background tab whose page ended reloads once selected.

`url` in params is the active tab's newest top-level `http(s)` URL, `about:blank` if only blank tabs remain, and `tabs` each tab's. **Restore one blank if all are blank.** Restart keeps profile cookies and storage.

Source of truth: `WebviewTabs` in `lib/src/components/wall/webview-tabs.ts`; `WebviewPanel` in `lib/src/components/wall/WebviewPanel.tsx`; `closeBrowserSurface` in `lib/src/components/wall/agent-browser-surface-controller.ts`; `forget_window` in `standalone/src-tauri/src/pane_webview.rs`.

## Visibility

A pane webview paints above everything the app webview draws, and takes neither transform nor clip.

- **Must show only the active tab's pane webview, and only while its pane is in sight** (`docs/specs/dor-browser.md` -> "Resource Policy"); a hidden one keeps its page, which the engine throttles (rationale).
- Every modal, menu, and prompt hides them all first, except a page's own dialog and the refused-download notice, which hide their pane's view alone (`docs/specs/security-local.md` -> "Webview panes").
- **Never wait for a still to hide a view.** Capture the active page only while shown. A hidden view uses its latest still. Discard stored and pending stills on a tab switch, URL change or close, even if the same URL reopens.

Source of truth: `useOccludePaneWebviews` in `lib/src/lib/pane-webview-occlusion.ts`.

## Keyboard and pointer

The app webview receives no key or pointer event while a pane webview holds focus.

- **Must give a pane webview the keyboard only while it is shown and its pane is the passthrough pane**; hiding or closing one that holds it returns focus to the app webview (rationale), and a pane's release moves nothing unless its own view holds the keyboard.
- The host observes keys and presses natively, never through the page, and reports the leader, the tab chords, presses, and the pointer leaving as events (`docs/specs/security-local.md` -> "Webview panes"; rationale). **Must detect the leader exactly as `dualTap` does**, with the gesture the app sends it (`docs/specs/layout.md` -> "Mode switching"); a press enters its pane like a click.
- **Must recognize the tab chords exactly as `tabChord` does, withholding each from the page** (rationale).
- **Must report which pane webview holds focus**: that is no real blur (`docs/specs/layout.md` -> "Corner cases" #2), and keeps presence (`docs/specs/alert.md` -> "Engagement").
- `⌘=`, `⌘-`, and `⌘0` on macOS, matched by the character typed, and on Windows `Ctrl` with those keys or the wheel, zoom the page that holds the keyboard, unless the page handled the chord (rationale).
- On macOS a chord bound to a menu item reaches the menu, never the page, but for a tab chord (rationale); the Edit submenu is the page's clipboard path (`docs/specs/standalone.md` -> "Application menu").

Source of truth: `install`, `on_raw_input`, and `tab_chord` in `standalone/src-tauri/src/pane_webview.rs`; `paneWebviewHoldsFocus` in `lib/src/lib/window-focus.ts`.

## Page boundary

- A page may also frame its own `about:`, `blob:`, and `data:` documents (rationale); its permission requests meet an explicit handler, and its fullscreen never leaves its pane (rationale).
- The panel says so when the host refuses a page's download, for a page on screen. On Windows the page menu has no "Save as" (`docs/specs/security-local.md` -> "Webview panes").
- A new-window request takes a press, opens nothing itself, and counts only from a page on screen: the panel opens the URL as a new active tab in its own pane, without asking (rationale).
- **Must answer each of a page's alerts, confirms, and prompts exactly once** (rationale). The panel asks one at a time in its pane, from a page on screen; any other, and one pending when its panel unmounts, its tab is left, its header navigates, or its view closes, is answered no, a prompt null. A page's `beforeunload` asks nothing: the page leaves.
- A page reaches a local file only as one the user picks in the system's file picker or drops on it.
- One persistent profile serves every pane webview.
- The network policy does not gate a pane webview: it is the user's own connection, as a terminal's is (rationale).

Source of truth: `may_load` and `Dialog` in `standalone/src-tauri/src/pane_webview.rs`; `WebviewPanel` in `lib/src/components/wall/WebviewPanel.tsx`.

## Future

**Scope: webview-panes** — what remains, in staged order:

1. The pane context menu and a Tool's Break opening a webview pane.
2. Surviving an app-webview reload, by adoption.

Not planned: Linux, VS Code, a Client rendering one, an agent driving one.
