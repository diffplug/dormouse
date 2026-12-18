# Dor Browser Surface

> - See `docs/specs/glossary.md` for canonical Surface / Session / Pane vocabulary, and `docs/specs/dor-cli.md` for the shared `dor` CLI, surface handle model, and host control plumbing this surface builds on.
> - Owns the browser Surface end to end — params, chrome, the renderers, the iframe proxy boundary. Its security boundaries are audited in `docs/specs/security-local.md`, whose `FAIL IF` lines own the properties this spec's mechanisms serve. Evidence behind the rules: [dor-browser.rationale.md](dor-browser.rationale.md).

One body component renders all web content: `BrowserPanel`, persisted as `surfaceType: 'browser'` with a swappable `renderMode`. A browser pane has a target (today always a bare URL; process-backed targets belong to the **dor-tools** scope, `docs/specs/dor-tool.md`) and a render mode (`agent-browser-screencast`, `agent-browser-popout`, `playwright-screencast`, `playwright-popout`, `iframe`, `webview` (`docs/specs/webview-pane.md`)). **Never make render a separate surface kind**: it is a pane parameter, and `docs/specs/glossary.md` owns the `kind` / `render_mode` mapping.

Browser entry points take a URL, a schemeless `host:port`, or a terminal Surface handle (`docs/specs/dor-cli.md` → Browser Open Target Resolution): `dor agent-browser ...` and `dor playwright ...` bind the user's own installed CLI to a browser pane; `dor iframe <url>` uses the [Iframe Renderer](#iframe-renderer), `dor webview <url>` a pane webview (`docs/specs/webview-pane.md`).

Source of truth: `lib/src/components/wall/BrowserPanel.tsx`, `lib/src/components/wall/browser-surface.ts` (`resolveRenderMode`), `lib/src/components/Wall.tsx` (`createContentSurface`).

## Providers

An automated renderer belongs to one provider, the CLI that drives its browser. **Must read every per-provider fact from the one registry** — render modes, CLI, binary for `dor`, the hosts and the webview; label and viewport hint for the GUI — never a ternary on the provider or a mode prefix. **Must spell provider names in full and lowercase in commands and renderer identifiers**, including public `render_mode` and `dormouse.yml` `render` values; abbreviated modes are not aliases. `parseRenderMode` reads anything but a provider's mode or `webview` as `iframe`.

The remembered provider preference defaults to agent-browser, else an available provider; [Open Targets](#open-targets) list it first, and choosing one of a provider's remembers that provider.

Source of truth: `BROWSER_PROVIDERS` and `parseRenderMode` in `dor-lib-common/src/browser-providers.ts`; `BROWSER_PROVIDER_GUI` in `lib/src/components/wall/browser-automation.ts`; `BrowserProviderSwitch` in `lib/src/components/wall/BrowserProviderSwitch.tsx`.

## Canonical Params

- **Must treat `renderMode` as canonical, resolving an absent one to `iframe`, never to a live agent-browser.** Only params may omit it; a live `ScreenSnapshot` always carries one.
- `url` is the canonical target across render swaps and relaunches. Agent-browser mirrors the newest http(s) active tab URL into it, and the host relaunches at nothing else; iframe persists only navigations Dormouse chrome initiated; webview, and its `views`: `docs/specs/webview-pane.md` -> "Lifetime".
- `tabs` and `activeTab` name the http(s) tabs in strip order and the active index for relaunch ([Tabs](#tabs)). Omit both below two pages and for Tools. **For a blank active tab, align the relaunch URL and index with its nearest http(s) tab on the left, else the first page.**
- **Must keep persisted browser params flat** — `browserViewport` stores resolved sizing, `launchFallback` may carry restore params — and derive popped-out presentation from `renderMode`, never a separate flag.
- **Never carry a stream in params**: the stream a launch, `attach`, or `dor` hands over goes straight to the Surface's controller (rationale).
- `contextPortKey` is persisted, carried only by a Surface the pane context menu opened for a port. **Must keep agent-browser's provider suffix `agent`**, the value persisted before Playwright existed, so a restored pane still matches.
- **Never move a browser Surface's DOM, and never let a minimize unmount it** (rationale): a minimize parks the leaf (`docs/specs/tiling-engine.md` → "Parked leaves"), keeping scroll, form, and script state. A restart is a cold load: every param survives it, no document state does.

Source of truth: `resolveRenderMode` and `launchFallbackFromParams` in `lib/src/components/wall/browser-surface.ts`; `openContextPort` in `lib/src/components/Wall.tsx`.

## Placement And Lifetime

**Must share one placement rule across browser entry points**: replace an untouched terminal caller without an aux terminal in place, else split next to the reference surface. **Never replace a reference that already has a browser.** A replacement is a new Surface (`docs/specs/glossary.md` → "Invariants" I10). The pane context menu never replaces ([Pane Context Menu Connect](#pane-context-menu-connect)); `dor webview` and `dor iframe` may show a page in an open Surface instead (`docs/specs/dor-cli.md` → "dor webview and dor iframe"); aux terminal callers follow `docs/specs/dor-cli.md` → Aux callers and targets.

CLI focus follows `docs/specs/dor-cli.md` → "Focus intent"; Pane Context Menu placement and `docs/specs/layout.md` corner case #6 retain their GUI focus behavior.

- **Must unpark a doored pane before killing it**, so its DOM dies with the Surface.
- **Must kill an automated or webview pane, or swap away from its renderer, through `closeBrowserSurface`**: it closes the session or view and releases every client resource; the Surface's work in flight never outlives the close ([Browser Host](#browser-host)).
- **Must release a Workspace transfer's browser controllers without closing their sessions**; the destination attaches to them, or opens the same named session a launch was opening. An abandoned launch closes only a session the host minted.
- An iframe view's proxy grant ends with its lease ([Iframe Proxy Leases](#iframe-proxy-leases)).

Source of truth: `createContentSurface` in `lib/src/components/Wall.tsx`, `closeBrowserSurface` in `lib/src/components/wall/agent-browser-surface-controller.ts`, `prepareWorkspaceTransfer` in `lib/src/components/wall/workspace-transfer.ts`.

## Resource Policy

A Surface's pane is in sight when its window (VS Code: webview) is shown, its Workspace active, its leaf unparked, and no other leaf zoomed over it. **Must derive sight in one pure place from the existing View states** (`Doored`, `Hidden` arrive as parked); a popped-out pane's window is its consumers' concern. **Must report the VS Code webview's shown state to it** on each (re)initialization and change (rationale).

- An unseen screencast parks ([Browser Connection](#browser-connection)).
- An iframe proxy grant follows its view's lease, not sight.
- **Never evict or reload a minimized iframe page to bound resources**; past `RETAINED_PAGES_WARN_ABOVE` of them the Baseboard shows a count (`docs/specs/layout.md` → Baseboard places it).

Source of truth: `lib/src/lib/surface-sight.ts`, `useSurfaceVisibility` in `lib/src/components/wall/use-surface-visibility.ts`, `lib/src/components/RetainedPagesIndicator.tsx`.

## Browser Chrome

**Must register a screen controller from every renderer, unconditionally**: chrome is keyed by it, and render swaps are separately host-gated.

**Must follow CLI scheme selection in the URL editor**, plus bare loopback → `http://` and bare remote → `https://` (`normalizeNavUrl`), and refuse any other scheme, since no renderer opens one.

Source of truth: `lib/src/components/wall/SurfacePaneHeader.tsx`, `lib/src/components/wall/browser-url.ts`.

## Tabs

The screencasts and `webview` are tabbed, `webview` with a pane webview per tab (`docs/specs/webview-pane.md` -> "Lifetime"); `iframe` is single-page (its page's new-tab request: [Iframe Renderer](#iframe-renderer)). A Tool's page takes no tab chords and offers no new tab by any route (rationale). A minimized browser's Door counts the tabs `tabs` names. A `webview` tab drags to a new place, which its params keep.

- **Must open a new tab blank, active, and shown, its header's URL editor holding the keyboard**; an address entered there navigates that tab, even before the host answered.
- **Never close the last tab from the pane.** Next and previous wrap; an nth past the last tab does nothing.
- **Must activate a closed active tab's right neighbour, else its left**, as both CLIs do natively (rationale).
- **Must offer on a tab's right-click Reload, Duplicate, Close, Close other tabs, and Close tabs to the right**, a row that does not apply disabled with its reason (`docs/specs/layout.md` -> "Menus"). Reload keeps the selection, but a screencast's CLI reloads only the active tab. Duplicate opens the page in a new active tab, after the original where tabs move. Every close is the strip's, run right to left so Reopen restores strip order.
- **Must claim the tab chords (`docs/specs/shortcuts.md` → "Browser surfaces (passthrough)") in a tabbed pane holding the keyboard**, its header included, so none reaches the page; a pane webview's host reports them instead (`docs/specs/webview-pane.md` -> "Keyboard and pointer").
- **Must reopen the tabs params name in every browser a `launch` or `attach` starts** — a restore whose browser is gone, a pop-out, a pop-in, a provider swap — in order with the active one selected, a navigation still pending in its place so no page loads twice, and answer only once they are open; a tab that fails, or the request's deadline, ends the reopen there, and the launch still answers (rationale).
- **Never reopen tabs in a browser found live**, by an `attach` or a named `launch`: its own tabs then replace those params name (rationale).

A tab the user closes joins the Reopen record: `docs/specs/reopen.md` → "Browser tabs".

Source of truth: `runTabCommand` and `dispatchTabChord` in `lib/src/components/wall/browser-tabs.ts`, `TabStrip` in `lib/src/components/wall/TabStrip.tsx`, `tabActions` in `lib/src/components/wall/agent-browser-surface-controller.ts`, `WebviewTabs` in `lib/src/components/wall/webview-tabs.ts`, `tabPages` in `lib/src/components/wall/browser-surface.ts`, `openTabs` in `lib/src/host/browser-host.ts`.

## Open Targets

**Must list where a page can open in one order**, in a context's port or display row and a link's dialog: native webview, iframe, each provider's screencast then popout, the current one's first, the system browser, [Push to phone](#push-to-phone). The dialog omits pushes and what this host cannot show; the Display modal keeps its own grouping.

Source of truth: `urlTargets` in `lib/src/components/wall/TerminalContextView.tsx`.

## Browser Context

A browser Surface's header right-click and `?` open its context, the terminal context's frame with properties only (`docs/specs/layout.md` → Header context menu); a Tool's opens the terminal context.

- **Must list as display targets what the Display modal offers, as [Open Targets](#open-targets)**, the current renderer marked, iframe off for a page the iframe would refuse ([Iframe Renderer](#iframe-renderer)).
- **Must name the origin terminal only as the [Dev-Server Chip](#dev-server-chip) matches it**, else that no terminal matched the page's port.
- **Must size a screencast only with Resize with pane or a preset of the same browser configuration the Display modal reads** ([Viewport presets](#viewport-presets)); any other size opens the Display modal.
- **Must show an automated browser's `dor` command, `--key` where it has one, else `--surface`**; an iframe or webview says agents cannot drive it.

Source of truth: `BrowserContext` in `lib/src/components/wall/BrowserContext.tsx`.

## Push to phone

A display action of the browser context and of a terminal context's port row, offered once the Burrow service answers where a phone can open the page. **Must offer none where no push could go**: no Burrow service, no Relay, or no paired phone.

- **Must send a page off this machine as it is.** **Must rewrite one served here — a loopback or wildcard host — onto this machine's addresses inside the allowed networks** (`docs/specs/remote-network.md` -> "Policy"), one action per network on its first address that answers, named by its network where there are several; with none, one action refused, pointing at Settings → Network.
- **Must refuse an address on which nothing answers at the page's port**, saying to serve on `0.0.0.0`: a server listening on loopback alone. The check is one TCP connection to each of this machine's allowed addresses, per context opening.
- **The push reaches the phones an alarm's does, sealed alike, the URL beside its title** (`docs/specs/alert.md` -> "Push notifications"). **Burrow and worker each accept only an `http:` or `https:` URL within `MAX_PUSH_URL_LENGTH`** (`pushUrl`), so the plaintext stays inside the seal's bound.
- **Must open the page on a notification tap.** On iOS and iPadOS, Pocket hands HTTPS to Safari. The worker opens HTTP unchanged without asking a running Pocket to navigate (`docs/specs/pocket-app.md` -> "Installable web app"). One collapse key serves every pushed page, and a replacement still alerts.

Source of truth: `phoneUrls` in `lib/src/host/remote/phone-url.ts`; `sendUrlPush` in `lib/src/remote/burrow/push-delivery.ts`; `pushUrl` in `remote-lib-common/src/security/push.ts`; `PortLaunchActions` in `lib/src/components/wall/TerminalContextView.tsx`.

## Dev-Server Chip

For loopback URLs (`localhost`, `*.localhost`, `127.0.0.1`, `::1`) the header asks which terminal-backed Surface — mounted, or a minimized Door — serves the port (`PlatformAdapter.getOpenPortsMany`).

- **Must show a chip only when exactly one candidate Surface owns that port**; zero or two-plus leave it unsettled, so a later dev server still matches.
- **Must match only binds that serve localhost** — loopback or any-interface (`0.0.0.0`, `::`), never a specific non-loopback bind.

Source of truth: `lib/src/components/wall/use-dev-server-ports.ts`, `servesLoopback` in `lib/src/components/wall/port-url.ts`.

## Pane Context Menu Connect

**Must scan once per context opening**, with the per-port URL selection of `docs/specs/dor-cli.md` → Browser Open Target Resolution; a failed scan is distinct from no listeners. **Must always preserve the source terminal when opening from context**, even an untouched one.

**Must reuse targets per source, port, and provider**: a provider's screencast and popout share a browser session, and a reuse is one `setRenderMode(mode, { url })` intent to the Surface's controller, so a mode switch relaunches at the port's page rather than racing a navigation into it (rationale). An iframe or webview target is its own, and a reuse navigates it to the port's page. Minimized targets are reattached, closed ones recreated.

**Must start a new automated target's controller before any Pane exists**; the split appears, and takes focus, once the host confirms startup, never waiting for page load (rationale). A failure reports in context without changing layout or focus. **Must cancel a pending placement when its context closes or is replaced, its source disappears or minimizes, or its Workspace deactivates or closes**, closing a browser that arrives after cancellation or cannot be placed. Context dismisses after a successful placement or reuse, leaving focus on the browser (rationale).

**Must give a new target no `cwd`, as does a Tool's Break**, so it runs in the neutral directory ([Browser Host](#browser-host)) and reads no project's provider or viewport config. **Never pass the source's reported directory.**

Source of truth: `openContextPort` in `lib/src/components/Wall.tsx`; `prepareForPlacement` in `lib/src/components/wall/agent-browser-surface-controller.ts`; `listenerUrlsByPort` in `lib/src/components/wall/port-url.ts`.

## Display Modal And Render Swaps

The Display modal is the GUI for render mode and screencast resolution, Resize with pane or Fixed size. **Must offer only the render modes the Surface's screen controller declares** (`renderModes`), never the host's global capabilities: both presentations of a provider its host drives (`browserProviders`), the running one's screencast even where it does not; always `iframe`; `webview` where the host has pane webviews; for a Tool, only its declarable renders (`docs/specs/dor-tool.md` → Declaring tools). `setRenderMode` refuses any other mode.

The host owns Resize with pane (rationale), answering each engagement — a choice of Resize with pane, named in every size sent — with its state: applying, synced, or off.

- **Must send the pane's laid-out CSS size and display ratio over the viewer socket while engaged**, never `getBoundingClientRect()`, which a Workspace presentation scales, and never from a popped-out pane (rationale).
- **Must serialize all viewport writes per browser in the host**, never while a launch or close settles it, and end an engagement when another writer changes the viewport, judged only by a viewport taken after the host's own write landed, as the provider vouches for it (rationale).
- **Must write a page shown anew at the pane's size while synced, else at the last Fixed viewport the host wrote, a headless launch's included** (rationale).
- **Must carry a Fixed choice's ended engagement to the host**, which rejects that engagement's later socket intents; the webview disengages only on the host's `off`.

**Must persist resolved viewport settings**, restoring them when the browser is recreated without rereading a preset definition.

Surface identity across swaps: `docs/specs/glossary.md` → "Invariants" I10. A swap carries the tabs to a renderer that shows them (`renderModeHasTabs`); to one that does not, it keeps the active tab alone, after a confirm when others are open.

| From -> To | Behavior |
| --- | --- |
| any other renderer -> `agent-browser-*` / `playwright-*` | Swaps at once to a session-less renderer whose controller launches at the current URL, headed for a popout (rationale). A failed launch restores the previous renderer in place (`launchFallback: { restore }`), even minimized: the embed or webview, or the previous provider reopened in its own session, keeping its `key` (rationale). Inert without the capability; a non-http(s) `url` refuses the swap (`browserSurfaceUrl`). |
| `agent-browser-screencast` ↔ `agent-browser-popout` | Same session, headed/headless relaunch ([Tabs](#tabs)). |
| any other renderer -> `iframe` | Frames the page on screen (chrome URL, then `params.url`). |
| any other renderer -> `webview` | Opens the page on screen, if http(s). Inert without the capability. |

Source of truth: `lib/src/components/wall/AgentBrowserScreenModal.tsx`, `offeredRenderModes` in `lib/src/components/wall/browser-automation.ts`, `onSwapRenderMode` in `lib/src/components/Wall.tsx`, `createViewportSync` in `lib/src/host/browser-sync.ts`.

## Viewport presets

**Must default new automated screencasts to fixed `desktop` sizing**, independent of pane layout; splitting, resizing, minimizing and maximizing change presentation only. **Must preserve live browser sizing on reuse**, including native resize/device choices and externally attached browsers. Iframes stay pane-sized, popouts window-sized.

**Must resolve the nearest ancestor `dormouse.yml` browser settings over user configuration over built-ins**, from the browser's bound working directory. A named preset replaces its whole lower-priority definition; `pane-sync` is reserved and cannot be redefined; `browser.default_viewport` defaults to `desktop`; a Tool's explicit viewport wins. User-only Tool lookup excludes project settings. Browser configuration is data and grants no Tool execution authority. **Must parse browser preferences independently of Tool declarations**; invalid YAML or browser settings still fail explicitly.

**Must preserve the current device-pixel ratio when DPR is omitted.** A missing measurement or unsupported ratio fails before changing dimensions. Playwright accepts only its context’s current ratio. **Never turn an observed Playwright DPR into an explicit request for future contexts.** Presets describe viewport geometry, not devices.

**Must size managed CLI, GUI and Tool browsers before destination scripts run.** **Must preserve launch settings during preparation and stream discovery; apply `--state` once, on the blank page** (rationale). Deferred `pane-sync` starts fixed until placement. **Must engage sync when resolving that preset**, sending actual pane dimensions on first attach. Failed initialization never navigates at a substituted size. **Must apply a renderer and viewport chosen together to the new renderer.**

**Must query the active page's measured CSS dimensions and DPR**, never infer them from the pane or a screenshot. `dor`'s sizing commands share the Display modal's serialized writes (`docs/specs/dor-cli.md` → Browser viewport control).

Source of truth: `resolveBrowserViewport` in `dor-lib-common/src/browser-viewports.ts`; `parseBrowserConfig` in `lib/src/host/browser-config.ts`.

## Automated Browser

Dormouse is a viewer and client for the user's installed provider CLI; it neither bundles nor forks a browser. `dor agent-browser` / `dor playwright` extract identity flags, handle `dor-embed-size` and `dor-diagnostics`, and prepare initial sizing ([Viewport presets](#viewport-presets)); native commands then run against the resolved session, and flags Dormouse does not model pass through (`docs/specs/dor-cli.md` → Browser Surface Addressing). The webview's two channels:

```mermaid
flowchart LR
  C[webview]
  subgraph Host[browser host]
    BH[createBrowserHost]
    VS[viewer server, 127.0.0.1]
  end
  subgraph Provider
    CLI[provider CLI or client]
    UP[agent-browser stream, or CDP]
  end
  DOR[dor, trusted] -- native passthrough --> CLI
  C -- PlatformAdapter.browser --> BH
  C <-- "ViewerInput / ViewerState, binary ViewerFrame" --> VS
  BH -- fixed argv or client call --> CLI
  VS -- bounded local dial --> UP
```

**Must resolve new GUI launches in a fresh shell environment** — the user's selected shell with its initialization arguments, in the binding's cwd while it exists, else the neutral directory ([Browser Host](#browser-host)), through the staged `dor __launch-env` helper, creating no terminal Surface (rationale) — and retain it only for the browser session's lifetime. **Must start that shell in a session of its own off Windows**, with no controlling terminal (rationale). **Must close without starting or waiting for a shell**, and refuse launches a close overtook. **Never send this environment to the webview, persist it, or include helper output in diagnostics**; a failed initialization reports without falling back to the GUI environment. A WSL selection resolves on the native host, where providers run.

**Must resolve each new GUI browser independently**, never borrowing another session's executable; `dor` resolves from its calling terminal. Spawning follows `docs/specs/dor-cli.md` → Spawning External Binaries.

Source of truth: `browserLaunchEnv` in `lib/src/host/browser-launch-env.ts`, `createBrowserHost` in `lib/src/host/browser-host.ts`. `lib/src/host/browser-launch-env.test.ts` pins the launch environment on native Windows and macOS CI.

### Managed identity

- **Must match `--key <name>` against `[A-Za-z0-9_-]+`**, since it becomes part of a session name, which agent-browser holds to those characters (rationale); the default is `--key default`. Identity-flag exclusivity: `docs/specs/dor-cli.md` → "Browser Surface Addressing".
- **Must resolve a key to the Surface of that provider holding it in the answering Wall**, whose stored binding — session, cwd, executable — the command runs with, so a Surface keeps its session however keys were named when it was made.
- **Must mint a key no Surface holds as `dormouse_<scope>_<name>`**, scoped by the id of the Workspace that will hold the browser, so a strip reorder renames nothing; **Must scrub every character outside `[A-Za-z0-9_-]` from scope and key**, the id's `:` included (`workspace:3` → `dormouse_workspace-3_<name>`). **Must give a bare Wall (a VS Code webview, Pocket), which has no Workspace id, a scope of its own for its life**, so two webviews' `--key default` are two browsers (rationale). A key's concurrent first commands share one reservation of the caller's cwd and executable (`BrowserBindingReservations`). **Never mint a session a Surface anywhere in the Window holds, or the provider's reservation of another key**: take the first free `_2`, `_3`, … suffix (rationale).
- **Must let only the answering Workspace name a key**, so `dor` resolves it host-side (`docs/specs/dor-cli.md` → "Browser Surface Addressing") and names `dormouse_1_<name>` itself only with no control endpoint at all, outside Dormouse, where `dor` is a pure passthrough. **Never fall back CLI-side when the host refuses a managed invocation**, a passthrough verb included: that would name the wrong Workspace's browser, so the refusal fails the command before the binary runs (`docs/specs/dor-cli.md` → "Handle Model").
- **Must name GUI-spawned sessions `dormouse_1_gui-<hex>`, minted host-wide**, which no `--key` names; `--surface <handle>` reaches them. **Must answer only for a Surface its provider renders**: an `iframe` Surface has no session to drive.
- **Must map one browser to one Surface window-wide**, found by its host-reported native identity (agent-browser: the session; Playwright: installation, project scope and session, which a raw `--session` shares across one project's subdirectories). A command for a browser that has a Surface hands its stream over, refreshes `binaryPath` and reuses the pane — not an invariant: a Surface killed or render-swapped mid-command lets the trailing request mint a fresh pane; a killed `--surface` fails it (rationale).

Source of truth: `sessionForKey` in `dor-lib-common/src/browser-providers.ts`, `runBrowserCli` in `dor/src/commands/browser-cli.ts`, `BrowserBindingReservations` in `lib/src/components/wall/browser-binding-reservations.ts`, `ensureBrowserSurface` in `lib/src/components/wall/use-dor-control.ts`.

### Browser Connection

A Surface-id-keyed controller registry owns one connection per Surface, its end of a [Viewer Socket](#viewer-socket). **Must scope the controller to the Surface, not the panel**: it survives panel unmount and keeps the daemon/session alive while parked.

A stream is what a launch or `attach` answers for a live browser — agent-browser's daemon stream port, the host's number for a Playwright connection — and what `view` takes back. **Never ask a daemon-spawning CLI verb for a stream**: streams come from a launch or relaunch answer, a `dor` handover, or `attach`.

- **Must keep a navigation or Fixed viewport asked outside `live`, a pop-out or pop-in asked before the browser is bound, and a new `url` in params while launching as the one latest intent**, run once it can be (a viewport never on a headed window; rationale). A launch or relaunch opens the pending page itself, so it never loads twice (rationale).
- **Must report a failed first launch once to the Wall**, which applies the Surface's `launchFallback`: `close` the pane, `embed` (a Tool's iframe), or `{ restore }` the params a swap replaced (rationale).
- **Must send a launch into a named session only once every close of that session this webview sent has been answered**, whatever the transport's order; a Surface's close is sent at once ([Browser Host](#browser-host)).

**Must park hidden or unmounted panes after a debounce**, disconnecting only the viewer ([Resource Policy](#resource-policy), rationale). **Never park popouts.** **Must default agent-browser to finite idle expiry in both hosts and `dor`, renewing managed headless sessions even while parked** (rationale). **Must honor explicit `AGENT_BROWSER_IDLE_TIMEOUT_MS` without renewal.**

**Must forward hover and wheel to the page over any screencast pane on screen, selected or not, in either mode, never selecting it or taking focus** (rationale). **Must end the page's hover when the pointer leaves the canvas**, except mid-drag of the canvas's own press (rationale). **Must preserve a selection drag even when the press reports no held buttons** (rationale).

- **Must send a local paste as bounded `input_text` messages**, discarding a clipboard read across navigation, tab change or relaunch (rationale).
- **Must route select-all, copy and cut through `edit` and tab chords through `tab`.** Copy and cut take plain text from a cancelling page handler or the selection, leaving the OS clipboard alone for empty text and password fields.
- **Must carry other macOS Cmd editing chords as keyDown commands from `VIEWER_KEY_COMMANDS` only.** agent-browser below 0.45.0 ignores them.
- **Never forward a keyup whose keydown the page never got** (rationale).

Source of truth: `lib/src/components/wall/agent-browser-surface-controller.ts` (`Phase`, `driver`), `lib/src/components/wall/AgentBrowserPanel.tsx`, `lib/src/components/wall/agent-browser-input.ts`, `viewerTextInputs` in `lib/src/lib/platform/browser-automation.ts`, `onBrowserLaunchFailed` in `lib/src/components/Wall.tsx`.

### Viewer Socket

**Must reach a browser from the webview only through its host's viewer socket**, never a daemon's stream or CDP: one loopback listener in the host serves a socket per Surface onto the browser at the stream `view` names. Its upgrade gate and upstream dials are `docs/specs/security-local.md` → "Loopback Listeners".

- **Must treat malformed or non-finite wheel deltas as zero** while preserving fractional scrolling.
- **Must send state only on change, and current state to a connecting socket**, except `sync`, which answers each size sent, and agent-browser's `url`, a commit edge sent even when unchanged, since a reload commits the same URL (rationale).
- **Must report a browser that goes on its own as `status { connected: false }` before its socket closes**, ending a headless pane and auto-reverting a headed one seen connected; a headed browser left with no page is gone after a grace (rationale). A launch or close of the browser ends every socket on it.
- A headed socket carries no frames. Others paint changed stream frames provisionally, replaced by a host device-resolution capture once the page rests (rationale). **Must spend one host-wide capture budget across all sockets**, with every provider's capture bounded (rationale).
- **Must carry the viewport's CSS size and the CSS width of the window on every frame**: a stream frame, and real Chrome's capture, shows the browser's whole window with the viewport at its top left, and the pane draws only the viewport's part (rationale).

A headed agent-browser window is followed over its browser's CDP, held host-side (rationale): its pages, as `tabs` in the daemon's order and ids with the shown one active, and the shown page's viewport and ratio, which replace the daemon's own in `status` (rationale). Playwright's headed active tab is its visible page. **Must bound every upstream dial.**

Source of truth: `createViewerServer` and `BrowserView` in `lib/src/host/browser-viewer.ts`; `ViewerState` in `lib/src/lib/platform/browser-automation.ts`; `viewStream` in `lib/src/host/agent-browser-host.ts`.

### Pop-Out

A popout relaunches the same session headed, because Chrome fixes headed/headless at launch; the pane becomes a stub. Its tabs carry over ([Tabs](#tabs)), as does the window's resolution on a pop-in; DOM state, scroll, form inputs, session storage, and cookies/logins do not survive.

A pop-out or pop-in is a `launch` of the bound session ([Browser Host](#browser-host)), resolving once the relaunched browser is up and its tabs reopened, never waiting for the page otherwise (rationale); agent-browser's first stops the live daemon (rationale). **Never query the daemon during the close/reopen gap** (rationale): Dormouse supplies the active-tab URL and the host trusts it. **Never run a CLI verb for a browser whose window closed but the pop-in's own `close`** (rationale).

A window seen connected that goes auto-reverts to the pane. **Must fix the screencast at the window's last reported viewport and ratio on a pop-in**: sync disengages, and that size waits as the pending intent for the headless browser.

Source of truth: `lib/src/components/wall/agent-browser-surface-controller.ts` (`fixViewport`), `createAgentBrowserProvider` in `lib/src/host/agent-browser-host.ts`.

### Browser Host

**Must carry every automated browser operation on one `PlatformAdapter.browser(request)`**, a provider-tagged `BrowserRequest` answered by a `BrowserResult`. A host lists the providers it drives in `browserProviders`; one without them (the web demo) offers no automated renderer. VS Code runs the shared host in the extension host, standalone the bundled copy in the sidecar. **Never put a frame on a request's transport** (rationale).

- `launch` opens an http(s) `url` in a new GUI session, or for a named session navigates its browser when up in the mode asked for, else relaunches it headed or headless; it resolves when the browser is up, not the page. With `tabs` (pages in strip order and the active index), a browser a `launch` or `attach` starts comes up at the first and reopens the rest ([Tabs](#tabs)). **Never stop a browser a named launch finds up in its mode**: a Tool re-announced (rationale).
- **Never start a browser from `attach` or `measure`**, except that `attach` relaunches a gone one at the page its caller names, answering `relaunched`.
- **Never expose arbitrary CLI arguments, JavaScript or CDP methods through the webview channel**: each operation is one fixed argv or client call, and `edit` runs fixed host-owned JS plus an OS clipboard write. The trusted `dor` process keeps native passthrough.

**Must answer a launch inside `BROWSER_REQUEST_TIMEOUT_MS`**, queueing included — the wait every transport gives any reply, past agent-browser's own 25 s action timeout, so the webview never re-asks while the host still works.

**Must run one lifecycle for both providers** (`BrowserProvider` holds the native primitives):

- **Must serialize a browser's launches, relaunching attaches and closes per native identity**, in arrival order. A close runs after the work already running, supersedes work queued, and cancels by webview-minted `requestId` the closing Surface's own unanswered launches and attaches, so one arriving after it opens nothing (rationale).
- **Must refuse every operation but `launch`, `attach` and `close` on a browser a launch is replacing or a close is ending**, `view` included, until it is done, whichever Surface asks — except `diagnostics`, answered read-only from what the host holds, asking the provider nothing then and resolving no launch environment.
- **Must bound every provider call a browser's queue waits on**, and shutdown's wait on it (rationale).
- **Must close every headed browser at shutdown, one still launching included.**
- Once a launch's page opens, the host closes the blank tabs the launch left beside it (rationale), before it reopens any tabs.

**Must rebuild every request field by field in `parseBrowserRequest` before a provider sees it**, the security boundary: a known provider and operation, an http(s) navigation, new-session, or new-tab URL, bounded dimensions, a tab id that cannot read as an option, a launch's `tabs` as a bounded list of bounded http(s) pages or none, a session name neither CLI reads as an option or a path, and bounded request ids (rationale).

**Must run a provider CLI or launch shell with no binding `cwd` in the neutral directory**, `~/.dormouse/browser-cwd`, which the host creates and leaves empty, failing the launch when it cannot; **never in the host's own cwd**, since a CLI reads project config from where it runs and an extension host's can be a workspace folder. Only the `dor` command that made a binding gives it a project directory, which a swap keeps; a Tool's browser takes the Tool's. What may reach these is `docs/specs/security-local.md` -> "Spawned programs".

What `binaryPath` may name is `docs/specs/security-local.md` -> "Spawned programs"; the host's own override variables are `DORMOUSE_AGENT_BROWSER_BIN` and `DORMOUSE_PLAYWRIGHT_BIN`. **A refused `binaryPath` is dropped, never fatal**, so the host's own candidates run (rationale).

**Must land each crisp capture a CLI writes in a fresh, randomly named file in a private per-process `mkdtemp` directory** (mode `0700` on Unix), deleted however the capture ends; the directory goes at shutdown (rationale). Windows permission limits are `docs/specs/security-local.md` -> "Browser panes".

Source of truth: `parseBrowserRequest` and `createBrowserHost` in `lib/src/host/browser-host.ts`, `isAllowedBinary` in `dor-lib-common/src/browser-providers.ts`, `BrowserRequest` in `lib/src/lib/platform/browser-automation.ts`, `createBrowserCaptures` in `lib/src/host/browser-capture.ts`, `vscode-ext/src/agent-browser-host.ts`, `standalone/sidecar/main.js`. `lib/src/host/browser-host.test.ts` pins the lifecycle.

### agent-browser

agent-browser alone has a per-session daemon, state files beside its socket, and one fixed argv per operation. **Must state a Surface's mode (`--headed true|false`) on every agent-browser command Dormouse runs for its session**, unless the user's command gives its own: the host's from the mode it last launched the session in, else headless, and `dor`'s from the bound Surface the host reports (rationale). Its daemon's stream server and its browser's CDP port accept unauthenticated loopback TCP connections from any local process, refusing only a foreign `Origin`; Dormouse sets neither listener's flags (`docs/specs/security.md` -> "Known gaps").

- **Must bridge plain text for the active screencast tab of a proven daemon** (rationale). Wait for a busy page without letting repeated pointer moves exhaust the input queue. Offer pasted text to its paste handler and insert it once unless cancelled. Without a page connection, fall back to stream keys and retry a timed-out attach on the next gesture.
- **Must mirror a page's nonempty text copy only for a viewer click or keyboard activation**, discarding pending results on tab change or disconnect. **Never grant clipboard access or send local clipboard contents without a paste.**
- **Must restart a headless daemon's screencast (`screencast_stop`, `screencast_start`) when its first viewer connects or its active tab changes**, once per change per browser, and stop it when its last viewer closes. **Never change the active tab during a restart** (rationale). **Must leave the stream unchanged on refusal.**
- **Must close managed headless sessions at shutdown**, including in-flight launches, attaches and CLI handovers. **Never renew or close unmanaged or replaced headless sessions** ([Managed identity](#managed-identity)).
- **Must send screencast, renewal and headless shutdown actions only to the proven daemon's Unix socket or Windows loopback port in `<session>.port`**, refusing missing, stale, or invalid port metadata. An oversized or late reply counts as a refusal.
- **Never spawn a daemon outside a launch's own steps**: any CLI verb starts one at `about:blank`, so `attach` reads the live port from `<session>.pid` / `<session>.stream` and a port probe, and every other verb runs only on proof of a live daemon (`liveDaemon`) — a pid file from this boot, alive, beside a stream port that accepts.
- **Never signal a pid without that proof** (rationale).
- **Must drop a stream frame repeating the last's image and size**, whatever its timestamp (rationale).
- **Must run a launch's `open` in the binding's project directory while it exists**, so a relaunch reads the same `./agent-browser.json` the `dor agent-browser` there did, **and every other verb in the neutral directory** ([Browser Host](#browser-host)).
- **Must read the stream port in `dor agent-browser` after a command that may bind** (`stream status --json`) and hand it over (rationale). **Never carry a socket directory to the host**, which kills the pid it reads there; host-side operations and captures for a session in a socket directory the host does not share are refused, while its viewer socket still streams and a close still runs.
- **Must warn, never refuse, below the version floor**, the oldest release Dormouse is verified against: `dor agent-browser` checks once per new browser, a GUI launch never. **Never warn above it.** **Must raise the floor only to a release at least six months old, verified against a real daemon, deleting fallbacks for older releases in the same change.** **Must use a release's new features as soon as it ships**, by feature test or by version, keeping the path for older releases until the floor passes them (rationale).

Source of truth: `createAgentBrowserProvider` in `lib/src/host/agent-browser-host.ts`, `clipboardInput` in `lib/src/host/browser-clipboard.ts`; `streamStatus` and `versionFloor` in `dor/src/commands/agent-browser.ts`.

### Playwright

**Must use the user's installed `@playwright/cli`**, resolved from `DORMOUSE_PLAYWRIGHT_BIN` or `PATH` (`playwright-cli` under the `binaryPath` gate). Its installation is the one that launcher belongs to: a bin symlink into the package, an npm shim beside `node_modules`, a `node_modules/.bin` shim, or a shim naming one script below its own directory (`pnpm add -g`); any other layout is unsupported, and what may load is `docs/specs/security-local.md` -> "Spawned programs". The viewer requires CLI 0.1.19's local browser-binding endpoint. GUI launches use Chromium. Native commands keep Playwright semantics: `open` restarts, `goto` navigates. **Must pin every later command to a binding's cwd and executable**; once the cwd is removed, to its workspace, else the neutral directory, refusing a close the registry scopes to another removed workspace holding it, since a Playwright session lives in its CLI project scope; `--session` uses the caller's own scope, GUI Connect and a swap without one the neutral directory's.

**Must connect with the validated installation's own Playwright client**, accepting only a unique registry entry matching session, workspace and library, with a local pipe endpoint and Chromium engine. **Never load modules from the registry's library path.** `attach` relaunches at the page only when the registry lists no browser for the session. **Must apply a host-reported headedness before the new stream**, so sync never sizes a headed window. Native CLI tabs and the pane share the selected tab. **Must name a tab by a key its page keeps for life (`pageKey`), translated to the CLI's index when an operation runs**, since an index shifts when an earlier tab closes (rationale).

**Must kill every CLI call a launch waits on at its deadline, and bound every other but `open`**, whose end could take its browser down. A viewer disconnect leaves the CLI browser alive; a browser that disconnects on its own is reported gone to its viewers.

**Must drop a screencast frame byte-identical to the last**, still acknowledging it, and pace acknowledgements (rationale). **Must write a page's viewport only through Playwright's own `setViewportSize`**, never a CDP metrics override from the host's session (rationale). **Must add new-headless Chrome's frame to the page's window after a viewport write that left the window at the viewport's height** (rationale). **Must warn below playwright-cli 0.1.24** as [agent-browser](#agent-browser) warns below its floor (rationale).

Source of truth: `createPlaywrightProvider` in `lib/src/host/playwright-host.ts`; `versionFloor` in `dor/src/commands/playwright.ts`; `resolvePlaywrightInstall` in `lib/src/host/playwright-install.ts`; `updateParams` in `lib/src/components/wall/agent-browser-surface-controller.ts`.

## Iframe Renderer

**Must reload the current observed page, preserving its query, fragment, and history position**, including on hosts without a proxy.

`dor iframe <url>` frames the page's own DOM — zero-lag for human inspection, but agents cannot drive or read it. On hosts with `createIframeProxyUrl`, `IframePanel` frames a per-grant loopback proxy URL; without it, a raw uninstrumented iframe. The desktop playground's `createIframeProxyUrl` fronts only its own viewers (`docs/specs/tutorial.md` → Playground filesystem).

The proxy instruments any `http://` upstream it fronts, loopback and remote alike — a remote one only on an allowed network ([Iframe External Origins](#iframe-external-origins)): headers are rewritten per the table below and the shim injected into a document load's HTML, never a fetch's; HTTP and WebSocket traffic passes through. A site's "do not embed" is overridden, not obeyed (rationale); the sandbox neutralizes JS framebusting. **Must connect a grant, over HTTP and WebSocket alike, only to the addresses its upstream resolved to when minted.** **Must refuse (`scheme`) an upstream resolving to any link-local / cloud-metadata address**, in any spelling, including an IPv6 literal that reaches one through a translator (rationale); one that does not resolve is `unreachable`.

**Must refuse `https://`, regardless of scheme casing, at every entry to the iframe renderer on a host with the proxy** (a host without it frames https raw):

| Entry | Outcome |
| --- | --- |
| `surface.iframe` (`dor iframe`) | refused before any pane opens, naming `dor webview <url>` where the host has pane webviews, else `dor agent-browser open <url>` |
| Display modal | iframe option disabled |
| Render swap to `iframe`, tool or not | refused, judged on the page on screen (chrome URL, then `params.url`) |
| New-tab request from a framed page | a webview pane where the host has them; else the remembered provider's screencast where hosted, closed on a failed launch; otherwise the iframe refusal |
| A pane already holding one | `scheme` panel error |

Header rewriting beyond `Origin`, `Cookie`, `Set-Cookie`, and the framing headers, which `docs/specs/security-local.md` -> "Loopback Listeners" owns:

| Direction | Header | Treatment |
| --- | --- | --- |
| request | `Host` | upstream host |
| request | `Referer` | an exact parsed proxy origin replaced with the upstream origin, path and query kept |
| request | `Accept-Encoding` | deleted on a document load (`Sec-Fetch-Dest` `document`, `iframe`, `frame`, `embed`, `object`, or none sent), so its HTML comes back identity; kept on every other request |
| request | `Service-Worker: script` or `Sec-Fetch-Dest: serviceworker` | answered `403` without reaching the upstream, on every grant but a tunneled one |
| response | `X-Dormouse-Preserve-CSP: 1` | consumed; preserves upstream CSP headers and meta policies |
| response | hop-by-hop (RFC 7230 §6.1) | dropped |
| response | `Location` | an exact upstream origin rewritten back to the proxy origin, so a redirect stays inside the proxy; any other origin on a frame load is [Iframe External Origins](#iframe-external-origins) |
| response | `Vary` | `Sec-Fetch-Dest` appended, since the `Accept-Encoding` sent upstream depends on it |
| response | `Clear-Site-Data` | `"cache", "storage"` on a freshly minted grant's first frame load only, clearing what another upstream on its port left; never on a tunneled grant, whose page is not at that port |
| response body | `<meta http-equiv="content-security-policy">` | removed unless the response opts into CSP preservation |

**Must keep every service worker off a non-tunneled grant's origin**, so none survives its grant to answer the next one on that port ahead of the proxy and its `Clear-Site-Data` (rationale). A page previews without its worker.

**Must instrument only an identity-encoded, ASCII-compatible HTML body, keeping its `content-type` as sent**, charset included; a compressed body, or a UTF-16 one (any WHATWG label, or a byte-order mark), passes through uninstrumented (rationale), except that a tunneled grant decodes every compressed body first (`docs/specs/remote-api.md` -> "Frames"). **Never place the shim ahead of the doctype, a `<meta charset>` or a UTF-8 BOM.**

**Must preserve enforced and report-only CSP verbatim when the upstream response sends `X-Dormouse-Preserve-CSP: 1`**, for every MIME type, adding the validated ancestor policy separately; opted-in policies may still prevent framing or shim execution (rationale). **Never infer this opt-in from request headers.**

**Must serve each grant from one dedicated `127.0.0.1:0` server, with no token in the path**: the origin is the grant boundary (rationale).

Current limits: absolute-origin subresources (`http://localhost:5173/...`, `ws://localhost:5173/...`) bypass the proxy uninstrumented, acceptable for loopback; and the shim reclaims only Dormouse control messages and the sidebar chord, leaving other input inside the frame.

Source of truth: `lib/src/components/wall/IframePanel.tsx`, `lib/src/host/iframe-proxy.ts`, `lib/src/host/iframe-proxy-rewrite.ts` (`instrumentHtml`, `isBlockedAddress`), `iframeRefusal` in `lib/src/components/wall/browser-url.ts`.

### Iframe External Origins

An upstream is local when every address it resolved to at mint is on this machine (`docs/specs/remote-api.md` -> "Frames"); its name never counts. This section governs a local pane's grants: a tunneled grant is on this machine or refused, whatever the allowed networks hold, and its redirects pass as sent.

- **A non-local upstream gets a grant only when every pinned address off this machine is private (`PRIVATE_RANGES`: RFC 1918, `100.64.0.0/10`, `fc00::/7`) and inside the network policy's `allowed` while networking is on** (`docs/specs/remote-network.md` -> "Policy"), read again at every mint and lease reuse; otherwise it is refused `external`. **Never front a public address**, whatever `allowed` holds (rationale). A policy the host cannot read allows none (`docs/specs/security-local.md` -> "Browser panes").
- **Each host reads the stored policy itself**: the sidecar from its Burrow service, a VS Code window from its service or, with none, from `globalState`. The request carries no allowance.
- The `external` warning names the page's origin. **Where every refused address lies in a prefix of this machine's interfaces (`listNetworkInterfaces`), it offers to allow those prefixes**, adding them through `setNetworkPolicy` from the service's latest answer, the level left alone; a public address, or one on no interface's prefix, gets no such offer. It also offers a webview where the Surface can take one, then the remembered provider's screencast, Open in browser, and Cancel (back one entry, else close the pane), and says what allowing a network lets its pages reach (`ALLOWED_NETWORK_REACH`).
- **Must re-ask the host when `allowed` or networking changes**, from any window or Settings: a framed pane on a removal, a refused one on an addition, so a removal closes an open preview whose grant it no longer covers. **With networking off, the warning's Allow must also turn it on.**
- A page off this machine gets a preview only: cookies stay stripped and `https://` stays refused.

Both webview CSPs admit only loopback frames (`docs/specs/security-local.md` -> "Network policy"), so a form, script, or link off the proxy to a remote origin is refused. A pane's frame load (`Sec-Fetch-Dest` `document` or `iframe`) redirected to another origin, given an embedder chain, gets a Dormouse page in place of the `Location`. In the pane's frame it posts `navigate` with the target and its own URL; the panel takes it as a URL-bar entry, replacing the redirecting history entry (rationale). A nested frame, outside the webview CSP, follows the redirect itself.

Source of truth: `mintGrant`, `offMachineRefusal`, and `offOriginRedirect` in `lib/src/host/iframe-proxy.ts`, `PRIVATE_RANGES` in `lib/src/host/remote/network-interfaces.ts`, `errorPageHtml` in `lib/src/host/iframe-proxy-rewrite.ts`, `lib/src/components/wall/IframePanel.tsx`.

### Iframe Proxy Leases

**Must mint every grant under a lease**, refusing a request without one; each mounted `IframePanel` mints its own, held under an owner the host transport names (VS Code router, standalone window label), never the webview. A remote session's frame holds its own lease under that session, which no window's end releases, whose upstream is on this machine, and whose pages carry a socket shim (`docs/specs/remote-api.md` -> "Frames").

- **Never give a grant an idle TTL or evict it.** It ends, with every connection and upgraded pipe, when its lease is released (unmount), its owner reinitializes or ends, or the lease moves to another upstream origin (rationale).
- The same lease, upstream origin and embedder chain reuse the grant, so Reload, Back and Forward keep the page's origin and storage.
- **Must bound leases by `MAX_IFRAME_LEASES`**; past it a new one is refused, never made room for.

Source of truth: `createIframeProxyUrl` and `releaseIframeProxyLease` in `lib/src/host/iframe-proxy.ts`, `attachRouter` in `vscode-ext/src/message-router.ts`, `iframe_release_proxy` in `standalone/src-tauri/src/lib.rs`.

### Iframe Shim

**Must send only fixed shim message kinds to the app** — `leader`, `pointerdown`, `sidebar-toggle`, `location`, `open-window`, `theme-request`, `themed`, `leader-gesture-request`, `sidebar-chord-request`, `pong`; `location` always carries `nav`: `push`/`replace`/`traverse`, plus `loaded: true` on its document's load. `pong` answers a `ping` from the parent window at the app's origin, and stays in the outer document. **Must relay only `leader`, `pointerdown`, `sidebar-toggle`, and `open-window` from nested documents.** `open-window` intercepts nonempty anchor targets other than `_self`, except links with `download`, plus `window.open`. Theme delivery is `docs/specs/theme.md` → Tool iframe themes; `theme-request` and `themed` stay in the outer document. A shim posts no `leader` until the app's gesture (`docs/specs/layout.md` -> "Mode switching") arrives. **Must take `leader-gesture` and `sidebar-chord` only from the parent window, at the app's origin or the shim's own**, the gesture as two different listed keys; a document answers, and passes each new one down to, its same-origin child frames.

**While its `sidebar-chord` names a modifier, the shim must cancel that chord ahead of the page and the macOS menu, posting `sidebar-toggle` once per press; the panel must toggle on one only then** (`docs/specs/layout.md` -> "Sidebar").

The proxy's redirect page also posts `navigate` ([Iframe External Origins](#iframe-external-origins)), which any proxied document can forge.

**Must let only `http:` and `https:` reach a browser Surface, re-checked at the sink**: `open-window`, `navigate`, and the control socket's `surface.iframe` and `surface.webview` go through `browserSurfaceUrl`, and `IframePanel` and `WebviewPanel` check `params.url` again before loading it, since the header's URL editor writes there too (rationale).

The panel's listener checks the message origin against its own proxy origin (`docs/specs/security-local.md` -> "Browser panes", which also bounds `leader`, `pointerdown`, and `sidebar-toggle`). A `pointerdown` enters its pane like a click; the shim focuses its own frame before posting one, since a browser gives a page that cancels a press no focus (rationale). A leader message exits passthrough like an in-document dual-tap; a `location` maps back to its upstream URL for chrome and history without reloading the frame; a new-tab request opens an adjacent browser pane once the user confirms, except as `docs/specs/webview-pane.md` -> "Entry points" and `docs/specs/security-local.md` -> "Browser panes" say.

A proxied frame whose shim has reported, then fires a load that neither a `location` load report nor a `pong` to the panel's `ping` follows soon after, shows its document as uninstrumented (not HTML, off the proxy, refused, or its grant gone); a new frame source waits for its first report again (rationale).

Source of truth: `iframeShim` in `lib/src/host/iframe-proxy-rewrite.ts`, `browserSurfaceUrl` in `lib/src/components/wall/browser-url.ts`, `lib/src/components/wall/IframePanel.tsx`.

### Iframe Focus And Rendering Notes

- **Must tell cross-origin iframe focus from app backgrounding in focus code**: it blurs the parent window while `document.hasFocus()` stays true.
- Every framed page, proxied or raw, is sandboxed and granted permissions under the token sets `docs/specs/security-local.md` -> "Browser panes" owns (rationale).

Source of truth: `lib/src/components/wall/IframePanel.tsx`, `subscribeWindowFocus` in `lib/src/lib/window-focus.ts`.

## Iframe Host Capability And CSP

The optional `PlatformAdapter.createIframeProxyUrl`, the `IframeProxyResult` union, and `releaseIframeProxy`, which ends a lease, are canonical in the platform types. VS Code routes the request to `vscode-ext/src/iframe-proxy-host.ts`; standalone through the sidecar's `iframe:createProxyUrl`. The VS Code webview CSP allows loopback frames (`docs/specs/vscode.md` → CSP policy).

**Must pass the webview's own ancestor chain with every request for a proxy URL** — `location.origin` plus `location.ancestorOrigins`, knowable only in the realm that has a `location` (rationale). The host validates it and uses it all-or-nothing: an unparseable or opaque (`"null"`) entry means no chain (rationale), and with no chain the proxy preserves framing headers and injects nothing.

The proxy binds loopback only, a mitigation and not the boundary; each grant fronts exactly one upstream; no user script is injected; and every user-supplied `http://` target on this machine, or on an allowed network off it ([Iframe External Origins](#iframe-external-origins)), but none resolving to a refused address ([Iframe Renderer](#iframe-renderer)), is trusted as the user's command, at the cost of the upstream's own XSS policy unless it opts into preservation. The `Host`, `Origin`, cookie, `frame-ancestors`, shim-targeting and grant-refresh rules are `docs/specs/security-local.md` → "Loopback Listeners" and "Browser panes".

Source of truth: `lib/src/lib/platform/iframe-proxy-types.ts`, `embedderOrigins` in `lib/src/lib/embedder-origins.ts`, `normalizeEmbedderOrigins` in `lib/src/host/iframe-proxy-rewrite.ts`, `lib/src/host/loopback-guard.ts`. `lib/src/host/iframe-proxy.test.ts` pins the upgrade path as well as the request path.

A moved iframe Surface remounts at its saved URL after consent: `docs/specs/layout.md` → Moving Surfaces between Workspaces.

## Future

**Scope: dor-browser-next** — unordered, plus [Daemon-owned crisp captures](#daemon-owned-crisp-captures):

- Stable agent-browser profile/state persistence so pop-out preserves logins, cookies, DOM state, and scroll.
- Upstream support for stream keyboard `commands`, replacing the host edit workaround and enabling undo/redo.
- General per-surface teardown hook for future Dormouse-owned backend processes; agent-browser surfaces already dispose their controller on kill/swap, and iframe views release their leases.
- Process-backed targets are owned by the **dor-tools** scope (`docs/specs/dor-tool.md` `## Future`), which subsumes the plugin/backend target axis formerly staged here.
- Optional terminal-side "this port is viewed by surface:N" indicator.
- Following an off-proxy link click or form submission in place through the [Iframe External Origins](#iframe-external-origins) gate, where the webview CSP refuses it today.
- Cookie support for authenticated local tools, scoped from stories of real tools that fail; a jar must authorize its caller before attaching stored credentials.
### Daemon-owned crisp captures

Replace spawn-per-shot CLI screenshots only with a daemon-owned capture channel or an upstream answer exposing current viewport and DPR. **Must retain device-resolution output and external viewport/device changes without adding a second viewport writer.** The host cannot reconstruct an externally chosen DPR from screencast frames; a host-owned CDP metrics override is safe only while sync-to-pane owns the values. (rationale)
