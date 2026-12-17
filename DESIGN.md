---
name: Dormouse
description: A mouse-friendly multitasking terminal that feels native inside VSCode.
colors:
  app-bg: "var(--vscode-sideBar-background)"
  app-fg: "var(--vscode-sideBar-foreground)"
  surface-raised: "var(--vscode-editorWidget-background)"
  foreground: "var(--vscode-editor-foreground)"
  muted: "var(--vscode-descriptionForeground)"
  border: "var(--vscode-panel-border)"
  header-active-bg: "var(--vscode-list-activeSelectionBackground)"
  header-active-fg: "var(--vscode-list-activeSelectionForeground)"
  header-inactive-bg: "var(--vscode-list-inactiveSelectionBackground)"
  header-inactive-fg: "var(--vscode-list-inactiveSelectionForeground)"
  door-bg: "var(--color-door-bg)"
  door-fg: "var(--color-door-fg)"
  focus-ring: "var(--color-focus-ring)"
  terminal-bg: "var(--vscode-terminal-background)"
  terminal-fg: "var(--vscode-terminal-foreground)"
  input-bg: "var(--vscode-input-background)"
  input-border: "var(--vscode-input-border)"
  error: "var(--vscode-terminal-ansiRed)"
  success: "var(--vscode-terminal-ansiGreen)"
  alarm-vs-header-active: "var(--color-alarm-vs-header-active)"
  alarm-vs-header-inactive: "var(--color-alarm-vs-header-inactive)"
  alarm-vs-door: "var(--color-alarm-vs-door)"
  alarm-vs-terminal: "var(--color-alarm-vs-terminal)"
  link: "var(--vscode-textLink-foreground)"
  button-bg: "var(--vscode-button-background)"
  button-fg: "var(--vscode-button-foreground)"
typography:
  body:
    fontFamily: "var(--vscode-editor-font-family)"
    fontSize: "0.75rem"
    lineHeight: "1rem"
    fontWeight: 500
  label:
    fontFamily: "var(--vscode-editor-font-family)"
    fontSize: "0.625rem"
    lineHeight: "1rem"
    fontWeight: 600
    letterSpacing: "0.08em"
  shortcut:
    fontFamily: "var(--vscode-editor-font-family)"
    fontSize: "0.75rem"
    fontWeight: 500
rounded:
  sm: "4px"
  lg: "8px"
spacing:
  xs: "2px"
  sm: "6px"
  md: "10px"
  lg: "16px"
components:
  door:
    backgroundColor: "{colors.door-bg}"
    textColor: "{colors.door-fg}"
    rounded: "{rounded.lg}"
    height: "24px"
    padding: "0 10px"
    typography: "{typography.body}"
  header-action-button-icon:
    rounded: "{rounded.sm}"
    height: "20px"
    width: "20px"
  header-action-button-labeled:
    rounded: "{rounded.sm}"
    height: "20px"
    padding: "0 6px"
    typography: "{typography.body}"
  popup-button-row:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.sm}"
    typography: "{typography.body}"
  chrome-button-window:
    width: "44px"
    height: "20px"
  chrome-button-window-close:
    width: "44px"
    height: "20px"
  todo-pill:
    typography: "{typography.label}"
    textColor: "{colors.foreground}"
  kill-confirm-dialog:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "16px 24px"
---

# Design System: Dormouse

## 1. Overview

**Creative North Star: "The Native Tenant"**

Dormouse is a tenant in someone else's house. The house is VSCode. The user picked the furniture (their theme), the lighting (their mode), the typography (their editor font). Dormouse moves in, multiplies what the user can do with their terminals, and leaves the decor alone. The interface should be indistinguishable from a built-in panel: not because it imitates VSCode, but because it inherits from VSCode. Every color, every font, every surface is a passthrough of the host's tokens.

The system is intentionally minimal and bg-only. Chrome recedes; terminals are the content. Hierarchy is conveyed through background shifts between `header-active-bg` and `header-inactive-bg`, not through borders, shadows, or accent stripes. Status is conveyed through shape and position (a door's alert state, a ringing Pane's outline) and through the active terminal palette's own ANSI red/green/yellow, not through a separate design-system palette.

The system explicitly rejects: rounded SaaS cards, gradient accents, hacker-aesthetic green-on-black, "Slack-style" Electron chrome bloat, decorative animations, and any token that hardcodes a color. If a user installs a high-contrast theme, the chrome can look flatter than usual: that is accepted, not "fixed" with overrides.

**Scope.** This design system governs every product surface: the lib components, the VS Code webview, the standalone app, and the server-served Pocket app — auth screens included (`docs/specs/pocket-app.md`). The marketing website keeps its own separate "homepage" design system (`lib/src/site/`: Ubuntu Sans Mono headings and labels, Ubuntu Sans prose, Ubuntu Mono code, a dark palette with the caramel accent, which its reference pages repaint from a bundled editor theme's `--vscode-*`), scoped to marketing pages only. The two share nothing except lib components embedded in the site's playgrounds, which bring this system's tokens with them; product surfaces never consume homepage tokens. Hosted's account pages (`hosted/DESIGN.md`) are the one product surface outside this system: they are built from the site's reference-page design (`lib/src/site/`), which themes the site's type and wordmark from a bundled editor theme.

**Key Characteristics:**
- Host-theme-driven palette: every color is a `var(--vscode-*)` passthrough.
- Bg-only chrome: no decorative borders, no resting shadows, no accent stripes.
- Monospace everywhere: sans and mono resolve to the same VSCode editor font.
- Tight type scale: `text-xs` (10px) and `text-sm` (12px) override Tailwind defaults; almost everything sits on these two steps.
- Status through palette already in the room: alerts use the user's ANSI red / green / yellow, not a brand color.
- Motion: short, exponential ease-out for what enters or leaves, a strong in-out for what moves on screen; sparing spring-overshoot reserved for celebratory state-resolution.

## 2. Colors

The palette has no fixed values. Every semantic token resolves to a `--vscode-*` variable at runtime. Inside VSCode, those variables are injected by the host. Outside VSCode (standalone, website playground), `applyTheme()` materializes the same variable shape on `document.body` from a bundled Dormouse theme.

### Primary
This system has no "primary" accent in the brand sense. The closest analogue is the **focused-header pair**:
- **Header Active Background** (`var(--vscode-list-activeSelectionBackground)`): the bg of the focused pane's header tab. This is the only consistent visual cue for "this pane has focus." Used at full opacity for the header bg, and at `/25` opacity for the active terminal selection ring and copy-confirm flash background.
- **Header Active Foreground** (`var(--vscode-list-activeSelectionForeground)`): text on the focused header. Inherited by buttons inside the focused header.

### Secondary
- **Header Inactive Background** (`var(--vscode-list-inactiveSelectionBackground)`): unfocused pane headers and the candidate bg for doors. The bg-bg delta between this and `header-active-bg` is the entire focus affordance.
- **Header Inactive Foreground** (`var(--vscode-list-inactiveSelectionForeground)`): text on unfocused headers. Inherits the nearest `sideBar.foreground`, not the active-selection white.

### Tertiary
- **Door Background / Foreground** (`var(--color-door-bg)` / `var(--color-door-fg)`): runtime-chosen at body level by `computeDynamicPalette()`. Picks whichever of (inactive-header bg/fg) or (terminal bg/fg) has stronger OKLab perceptual separation from the app bg, so doors stay readable regardless of how close the user's chosen header and terminal palettes happen to be.
- **Focus Ring** (`var(--color-focus-ring)`): runtime-chosen. Prefers a chromatic `focusBorder`, then a chromatic active-header background, then the highest-contrast fallback. Used for the marching-ants command-mode ring and the terminal text-selection border.

### Neutral
- **App Background** (`var(--vscode-sideBar-background)`): the chrome host. Baseboard, Lath sashes, gaps around panes. Reads as "the editor's sidebar," because it literally is.
- **App Foreground** (`var(--vscode-sideBar-foreground)`): default text on app chrome.
- **Surface Raised** (`var(--vscode-editorWidget-background)`): popovers, tooltips, dialogs, kill-confirm sheet, theme picker dropdown. Roughly one step above app-bg in the host's vocabulary.
- **Foreground** (`var(--vscode-editor-foreground)`): primary text in raised surfaces (popups, dialogs).
- **Muted** (`var(--vscode-descriptionForeground)`): secondary text, shortcut hints inside `[brackets]`.
- **Border** (`var(--vscode-panel-border)`): hairline border on raised surfaces (popups, dialogs, theme picker). The only place borders carry weight.

### Status
- **Terminal Background / Foreground** (`var(--vscode-terminal-background)` / `var(--vscode-terminal-foreground)`): the terminal content surface and xterm default text. Orthogonal to the chrome.
- **Error** (`var(--vscode-terminal-ansiRed)`): destructive actions and the kill-confirm letter.
- **Success** (`var(--vscode-terminal-ansiGreen)`): TODO check.
- **Alarm** (`var(--vscode-terminal-ansiYellow)` baseline; runtime-overridden): alert tint. `computeDynamicPalette()` replaces each `--color-alarm-vs-*` token with plain white or black by the OKLab lightness of its background (active header, inactive header, Door, or terminal body), so every alarm inset and the whole-Pane alarm treatment stay maximally legible on any surface.

### Fixed Exceptions
Every literal color the Host-Theme-Only Rule below permits, in full. Each is here because the surface it paints is not read as part of the theme; a literal anywhere else is a bug.
- **Window Close Hover** (`#b92a1b`): native OS close-button hover on Windows/Linux chrome buttons; matches the platform convention across themes.
- **Setup QR** (`#ffffff` ground, `#000000` modules, in `lib/src/components/QrCode.tsx`): a phone camera reads this control, not a person. Scanners expect dark-on-light and many refuse an inverted code, and no theme token promises either the polarity or the contrast ratio in both light and dark.
- **Iframe ground** (`bg-white`, in `lib/src/components/wall/IframePanel.tsx` and `lib/src/remote/pocket-app/PocketBrowserFrame.tsx`): a framed page paints its own colors and many assume the browser's white canvas, so the frame behind it is white in every theme.
- **Alarm picks** (`#ffffff` / `#000000`, in `pickAlarmColor` in `lib/src/lib/themes/dynamic-palette.ts`): the runtime value of each `--color-alarm-vs-*`, whichever contrasts the surface behind it (see Alarm above).
- **Terminal last resort** (`#1e1e1e` background, `#cccccc` foreground, in `lib/src/lib/terminal-theme.ts`): xterm.js needs two readable colors to render at all, and `pnpm dev:lib` runs with no resolver and no applied theme. The rest of the terminal palette carries no literal — an unset key is omitted and xterm uses its own default, except the cursor, which derives from the resolved foreground.

### Named Rules
**The Host-Theme-Only Rule.** Never write a hex value or `oklch()` literal into `theme-colors.css`, `theme.css`, or a component. Never use `var(..., fallback)` chains. Every color must resolve through `--vscode-*` or one of the body-published runtime picks (`--color-door-*`, `--color-focus-ring`, `--color-alarm-vs-*`). The only exceptions are the ones rostered under Fixed Exceptions above, and adding one means adding it there.

**The Bg-Only Chrome Rule.** Pane headers, doors, and the baseboard convey hierarchy through background shifts only. Do not add borders or shadows to "make the hierarchy work." If a high-contrast theme makes a header look flat against the app bg, that is the user's theme speaking; do not override.

**The Active Header Doubles as Accent Rule.** Animated emphasis (copy-confirm flash, active-pane selection ring) tints with `header-active-bg/25`. The accent is not separate from the focus signal; they are the same color, used at different opacities.

## 3. Typography

**Display Font:** none (no display tier). **Body Font:** `var(--vscode-editor-font-family)`. **Label/Mono Font:** same as body. Sans and mono resolve to the same VSCode editor font.

**Character:** monospace, the user's own editor face. The system has no opinion about Cascadia vs. SF Mono vs. JetBrains Mono vs. Fira Code; whatever is set in the editor is what Dormouse uses, including ligature settings. This is the typographic equivalent of the host-theme rule.

### Hierarchy
- **Body** (weight 500, `text-sm` = 0.75rem / 12px, line-height 1rem): pane headers, doors, popup contents, button labels. The single most-used step.
- **Label** (weight 600, `text-xs` = 0.625rem / 10px, line-height 1rem, `tracking-[0.08em]`): TODO pills, kill-confirm hint, shortcut prompts. The wider tracking is non-negotiable at this size; without it the pill characters smear together.
- **Shortcut** (weight 500, `text-sm`, muted color): keybinding text inside `[brackets]`. Always rendered with the `Shortcut` component or `renderShortcuts()`, never inline.

The Tailwind defaults for `text-xs` (12px) and `text-sm` (14px) are overridden in `theme.css` to 10px and 12px respectively. The override is intentional: the chrome needs to recede, and the default Tailwind sizes are too loud against terminal output.

### Named Rules
**The Two-Step Rule.** Almost everything sits on `text-xs` or `text-sm`. If a new surface wants `text-base` or larger, the surface is probably wrong. Make it smaller or rethink the affordance.

**The Bracket-Shortcut Rule.** Keybindings always render as `[k]` in muted color via `<Shortcut>` or `renderShortcuts(...)`. Never put `Ctrl+K` or `⌘K` in chrome text. The bracket convention is the entire visual hint system for "this is a key."

## 4. Elevation

Flat by default. Pane headers, doors, the baseboard, and terminal panes carry zero shadow at rest. Hierarchy is delegated to background shifts (active vs. inactive header) and to position (doors sit on the baseboard, the baseboard sits below panes).

Shadows appear only on **raised surfaces that float above content**: popovers, tooltips, dialogs. They are ambient, not structural; they say "I am temporary and on top," not "I have weight."

### Shadow Vocabulary
- **Popover** (`box-shadow: var(--tw-shadow-md)`): tooltips (`PopupButtonRow`), illegal-rename warning, terminal-pane header tooltips, theme picker menu.
- **Dialog** (`box-shadow: var(--tw-shadow-lg)`): kill-confirm sheet, TODO alert dialog.
- **Modal** (`box-shadow: var(--tw-shadow-2xl)`): theme debugger, theme store dialog, copy editor.
- **Inset hairline** (`box-shadow: inset 0 0 0 1px var(--color-focus-ring)` / `var(--color-border)`): mobile UI segmented controls. Used instead of `border` when the surface needs a 1px stroke that does not shift layout on state change.

### Named Rules
**The Flat-At-Rest Rule.** Surfaces in the resting layout (panes, doors, baseboard, terminal content) carry no shadow. Shadow appears only when a surface enters the air (popover, tooltip, dialog, modal).

**The Inset-Over-Border Rule.** When a surface needs a 1px stroke that may toggle on state change (active vs. inactive), prefer `shadow-[inset_0_0_0_1px_…]` over `border`. The shadow does not affect layout; the border does.

**The Concentric-Corners Rule.** When a rounded corner nests inside another rounded corner (a focus ring wrapping a pane, an outline hugging a rounded surface), both arcs must share a corner center: outer radius = inner radius + the gap between them. Resolve violations by growing the outer radius — never tighten the inner one. Rings at zero offset keep the wrapped element's radius. Theme-picker exception: `docs/specs/theme.md` → "Where the user picks a theme". Source of truth: the `SELECTION_RING_INFLATE_PX` / `PANE_SELECTION_RING_RADIUS_PX` derivation in `lib/src/components/design.tsx`.

## 5. Motion

Motion is feedback, never decoration. Its values live once, as `--motion-*` at the top of `lib/src/wall.css`; `lib/src/theme.css` (and the site's `lib/src/site/site.css`) spells them as Tailwind's default transition, so a bare `transition-*` or `ease-out` takes them, and `MOTION_MS` in `design.tsx` spells them for JS. `design.test.ts` holds the spellings together.

| Token | Value | For |
|---|---|---|
| `--motion-ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | The default: anything entering, leaving, pressed, hovered, or travelling (`LATH_EASING` in JS) |
| `--motion-ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | Something already on screen moving or pulsing in place: panes making room or swapping (`LATH_MOVE_EASING` in JS), the alarm pulse, the surface flash |
| `--motion-ease-in` | `cubic-bezier(0.4, 0, 1, 1)` | A collapse into a point: the terminal context into its pinhole, Settings into its button |
| `--motion-ease-spring` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | State resolution only: the TODO check, the copy flash. Never on an exit or on layout |
| `--motion-fast` | 150ms | Hover, press, small fades, every exit, focus travel |
| `--motion-enter` | 200ms | A popover-sized entrance: the terminal context, its scrim, the preview ghost |

- **Never ease in, except a collapse into a point**: the terminal context's exit accelerates into its pinhole, since an ease-out collapse is gone before the eye sees it. `linear` is only for spinners and timers.
- **An exit is faster than its entrance**: `fast` after `enter`.
- **Everything pressable presses**: buttons, menu and list rows, radios, sinking to 97% (`PRESS_SHRINK_CLASS`) under a pointer or while its key is down. It rides the shared classes (`modalActionButton`, `popupButton`, `chromeButton`, `pkButton`, `POPUP_MENU_ITEM_CLASS`, `themePreviewButton`), never per call site, so a new pressable control uses one of them or takes the class itself. **Hover applies only to a fine pointer** (`@custom-variant hover` in `theme.css` and `site.css`), so a tap never sticks; a press needs no gate.
- **A key presses its control, never clicks it.** Every keyed choice goes through `holdKeyPress` in `lib/src/components/focus-step.ts`: down on keydown, acting on keyup, so a choice that closes its dialog shows before it goes (`docs/specs/layout.md` → Keyboard shortcuts (command mode) owns the rule). A test presses with a keydown and then a keyup. A command-mode key with no control acts on keydown.
- **Judge motion in the running app.** A test proves a duration, never that the eye sees it: the ease-out context exit passed every test and looked instant.
- **Reduced motion drops movement and scaling and keeps fades and colour changes.** In CSS, a keyframe's `transform` or `translate` is pinned `!important` so its opacity still plays; JS motion asks `motionIsInstant()`.
- **Attention keeps its own length**: the alarm pulse, surface flash, copy fill, TODO flourish and spotlight write theirs where they are defined. A new token needs a second user.

## 6. Components

### Keyboard Choices
Every choice surface is driven from the keyboard as fully as from the mouse; `docs/specs/layout.md` → Keyboard shortcuts (command mode) and Menus own the contracts.
- **Number every choice** `1`–`9` by position, disabled ones included, and answer its digit (pressed as above). `Enter` takes the focused default and `Esc` cancels. A dialog a program can raise is never numbered.
- **Never a native `<select>`** or picker: a choice list is a numbered menu (`useAnchoredMenu`) or a list inside the surface that asked.
- **Never let a key path depend on width.** A control a narrow tier hides keeps its key somewhere still shown. One is left to fix: a narrow serving Tool pane drops its Display glyph (`toolHeaderTier`), and its context's Display row cannot open the Display modal.
- **A right-click and a keyboard opening take the same keys**, and focus lands inside the surface either way.

### Doors
Doors are the pane-header indicators on the baseboard. The most signature component in the system.
- **Shape:** top corners only — `rounded-t-lg` (8px). The bottom is square so the door visually anchors to the baseboard. The pane body owns the bottom corners (`rounded-b-lg`); together they form one continuous rounded rectangle when expanded.
- **Surface:** `bg-door-bg` + `text-door-fg`. These resolve at runtime via `computeDynamicPalette()` and may match either the inactive-header palette or the terminal palette, whichever has stronger separation from `app-bg`.
- **Dimensions:** `h-6` (24px), `min-w-[68px]`, `max-w-[220px]`; the button pads `px-2.5` (10px), with `gap-2` between its glyph, title, and badges.
- **Type:** `text-sm font-medium font-mono`.
- **Content:** leading browser-display icon cluster on a browser Surface (`size={12}` each, `gap-0.5` — the provider's glyph (agent-browser's wide robot, Playwright's mask) plus the presentation glyph, or the presentation glyph alone for `iframe`; named in the Door's accessible name), then a browser's tab count from two (`text-xs tabular-nums`); truncated title; optional TODO pill (`text-xs font-semibold tracking-[0.08em]`, success-tinted when flourishing).
- **Alarm:** one 2px inset overlay (`--color-alarm-vs-door`) draws the edge for both the unlabelled ring, where it flashes once on arrival, and `SPOKEN`, which persists until the ring clears and adds a speaker icon *beside* the TODO pill instead of evicting it. `SPEAKING` instead inverts and pulses the whole Door and takes the badge slot for its speaker-plus-label, for one utterance. Both speech states carry a speaker icon (shape, not color); all three name the state in the accessible name. The row inventory is `alertRingRow` in `lib/src/components/alert-ring.tsx`; the overlay's layering is `docs/specs/layout.md` → Alarm overlay.
- **Hover/Focus:** no decorative hover on the door itself; the focus state is conveyed by the parent pane's selection ring, not by a per-door treatment. The door is a labelled `role="group"` wrapper with one button that reattaches.

### Buttons

#### Header Action Button
The icon-and-tooltip button used inside pane headers (kill, minimize, etc.).
- **Shape:** `rounded` (4px) when icon-only, also `rounded` for labeled variants.
- **Color:** `text-inherit` — inherits the header's foreground, so it tints with the active/inactive header palette.
- **Hover:** `hover:bg-current/10` — a 10%-opacity wash of the current text color. Theme-agnostic, works light or dark.
- **Tooltip:** rendered through a portal as a `PopupButtonRow` 8px below the button, one `text-sm` line right-aligned to its edge. Keybindings inside the tooltip auto-render as `[bracketed]` shortcuts. A hover shows it after a rest, then the next button's at once while the pointer crosses the header; focus shows it at once (`use-tooltip-trigger.ts`, shared with the TODO pill's preview). No animation.

#### Popup Button (`popupButton`)
The flat segments inside a `PopupButtonRow` — the row owns the border, background, shadow, and `text-sm`, so a segment contributes only padding and state. Every segment currently inherits the row's foreground; these rows offer rather than ask, so none of them carries an emphasized action.
- **Hover:** `hover:bg-foreground/10`, a wash over the row's surface.
- **Flash:** `flashed` swaps in `animate-copy-flash` with `bg-header-active-bg/25` for copy-confirm moments.

#### Chrome Button (window controls)
The Windows/Linux native-style window control row in the standalone app bar.
- **Variants:** `icon` (h-5 min-w-5, hover bg-current/10), `labeled` (h-5 min-w-5 px-1.5 text-xs), `window` (w-11, hover bg-current/10), `windowClose` (w-11, hover bg `#b92a1b` text-white).
- **The exception:** `windowClose` is a rostered literal hex color (Fixed Exceptions), because the platform convention is a hard red regardless of theme.

### Cards / Containers

The system uses **raised surfaces**, not "cards." There are no nested cards. There is no resting card grid.
- **Raised surface** (`PopupButtonRow`, tooltips, popups): `bg-surface-raised`, `border border-border`, `rounded` (4px), `shadow-md`, `font-mono text-sm`.
- **Dialog** (`KillConfirm`, the terminal context's detail dialogs): `bg-surface-raised`, `border border-border`, `rounded-lg` (8px), `shadow-lg`, generous padding (`px-6 py-4` for kill-confirm).
- **Modal** (`ThemeStoreDialog`, `ThemeDebugger`): `border`, `shadow-2xl`, fixed-position with viewport-clamped sizing; the store is `modalSurface` (`bg-surface-raised`, `rounded-lg`), the debugger `bg-app-bg`, `rounded`.
- **On-palette surface** (theme previews): a surface painting a *previewed* palette rather than the host's, so its controls take `themePreviewButton` and inherit `currentColor` instead of `text-muted` / `hover:bg-foreground/10` / `outline-focus-ring`. `docs/specs/theme.md` → "Where the user picks a theme" owns candidate palettes, selection, and scroll affordances.

**The Viewport-Bound Rule.** Anything floating over the viewport takes its height cap from `OVERLAY_MAX_HEIGHT` in `design.tsx` — `.modal` for a `ModalFrame` surface (the viewport minus `MODAL_OVERLAY_INSET` doubled), `.popover` for an anchored overlay (matching `clampOverlayPosition`'s margin). Don't hand-write a `vh`/`dvh` literal at the call site: the six that predated this token had drifted to five different budgets, and one silently shadowed its own overlay's padding. Each entry reads its own custom property first (`--overlay-max-h-modal` / `--overlay-max-h-popover`), so a story — or a host with less room than the window — can narrow one bound without touching the component; set the modal bound on `body`, where every modal renders (docs/specs/layout.md → "Selection overlay"). They are deliberately separate: a popover inside a modal is a DOM descendant of it, and custom properties inherit, so one shared knob would cap the dialog too. A deliberately *smaller* budget than the viewport (a context menu at `max-h-[70vh]`) is a different decision and stays at the call site.

### Inputs
- Used by the Settings search and the theme store search. Style: `bg-input-bg`, `border border-input-border`, `rounded`, `font-mono`, `text-sm`.
- **Focus:** native browser focus outline; this is acceptable because the entire input lives inside a raised surface that already has `shadow-2xl` and a border.
- **Form fields inside a dialog** use the underlined pair in `design.tsx` instead, so a form mixing them reads as one: `NumericInput` for a number (filtered at the keystroke, sized in `ch`) and `TextInput` for a string (full width, `type` passed through — `type="password"` for a credential). The app has no checkbox anywhere: a boolean is an `OnOffSwitch`.
- **On/off switch:** a compact track with the thumb left when off and right when on, followed by only the current `On` / `Off` label. Off is neutral; on uses the host link accent. Its 60×24px button uses the subdued action tint and hover from `design.tsx`, with native keyboard and disabled-fieldset behavior. A settings row puts its words first, inside the same button (`titled`), so the words take the hover and the click; what it governs sits flush under them, never indented past the switch. A switch in a list of like rows, such as Allowed networks, leads its row instead, so the switches form a column.

### Navigation

The system has no traditional product top-nav. Three surfaces play navigational roles:
- **Workspace strip** (standalone app bar, top): Door geometry, pane-header palettes, and the gradients seating the selected tab against the Wall and fading the rest into the app ground — `TAB_WALL_JOIN_GRADIENT` and the shared Door/tab constants in `lib/src/components/design.tsx`. Union indicators belong to `docs/specs/alert.md` → Workspace union; VS Code uses its native chrome (`docs/specs/vscode.md`).
- **Baseboard** (bottom of the app): horizontal strip of doors representing minimized panes plus chrome action buttons. Doors are the primary navigation affordance to a minimized terminal. Buttons use `chromeButton` with 24px height, muted text, and `hover:text-foreground`; Settings icons use square buttons with 2px gaps, while labeled overflow buttons keep horizontal padding.
- **Pane Header (TerminalPaneHeader)**: the tab-replacing strip at the top of each pane. Lath is a headless tiling engine with no tab-bar chrome of its own; the React header IS the tab.

### Signature Components

#### TODO Pill
A tiny inline label that appears in pane headers and inside doors when a terminal has a TODO state.
- `text-xs font-semibold tracking-[0.08em]` — the tracking is mandatory at this size.
- Grid-stacked `<letters>` and `<check>` so width stays stable when the dismiss flourish runs.
- **Flourish:** the letters fade while the check springs in with a small overshoot, then the whole pill dissolves. Reduced motion keeps the fades, not the scaling.
- **Workspace tab pill + landing spotlight:** the tab's pill is a borderless button — the text as a Door's pill draws it, on a `rounded px-1 py-0.5` hit area (20px tall in the 24px tab) that takes `hover:bg-current/10` and `active:bg-current/20`, with `cursor-pointer` and a `current`-coloured focus-visible outline; no state changes its size, so none moves the tab. The header pill of the Surface its click enters, a reattached Door's included, takes the landing spotlight (`TodoSpotlight`): a `bg-current/30` wash that rises, holds while the focus ring arrives, and fades, with no spring. It is attention, not resolution: no check, no alarm colour, no repeat; a fade, so reduced motion keeps it.

#### Pane Spawn / Kill Choreography
The most distinctive motion in the system. The Lath animator writes each pane's real geometry every frame for `LATH_MOTION_MS` (`lib/src/lib/lath/animator.ts`), so `getBoundingClientRect` stays accurate during the animation (the selection overlay measures real bounds).
- **Spawn:** the new pane grows and fades in from the edge it was split from, on the house ease-out `cubic-bezier(0.22, 1, 0.36, 1)`.
- **Move:** panes already on screen (siblings making room, swap) move on the in-out `cubic-bezier(0.77, 0, 0.175, 1)`.
- **Zoom:** zoom and unzoom answer a key or click, so they ease out like an entrance and start at once.
- **Kill:** the dying pane fades in place on the ease-out (the last pane also shrinks to its bottom-right), then the survivors move into the space.
- **Reduced-motion:** the same code path at zero duration.

#### Marching Ants (Command Mode)
The selection ring around the focused pane in command mode is an SVG with `stroke-dasharray` and a `marching-ants` keyframe that increments `stroke-dashoffset` by `var(--march-offset)`. Color: `var(--color-focus-ring)`. It is the visual signature of "you are now in command mode," so it marches for as long as command mode lasts, pausing only while a Workspace title is being edited, the window is unfocused, or the user prefers reduced motion (timing in `marchingAnts` in `lib/src/cfg.ts`). The ring stays crisp while travelling; motion reads instead from soft directional bands drawn behind each edge, sized by how fast that edge is moving across itself.

#### Focus Ring Travel & Header Crossfade
When selection moves between panes/doors, the focus ring **glides** to the new target over `FOCUS_MOTION_MS` (`--motion-fast`, shorter than pane motion) on the house ease-out, and the source/destination pane headers crossfade their active/inactive palette on the same duration and curve (`HEADER_PALETTE_TRANSITION_CLASS` in `design.tsx`, Tailwind's default transition), so the two read as one gesture. The ring's rect is a per-frame JS tween (`rect-tween.ts`), not a CSS transition; same-identity re-measures (sash drag, window resize, animator frames) snap 1:1, and a pane↔door move lerps the corner radii so the shape never pops. Under reduced motion the ring snaps and the header crossfade, a colour fade, stays.

#### Copy Editor Travel
The copy editor's moves glide by a transform on the focus ring's duration and curve (`FOCUS_MOTION_MS`, `rect-tween.ts` driven by `rect-motion.ts`, which owns when it snaps instead). Its size snaps: on each axis it glides from the edge that moved least, so a resize against the selection stays put and the text wraps once.

#### Terminal Context Teeth
The terminal context reads as torn from its source. The edge facing the source is cut corner to corner into 90° teeth, `TERMINAL_CONTEXT_TEETH_PX` deep and twice that wide, in every other tooth-wide slot with a tooth at each end; the slots between stay flat, so each tooth reads on its own. That depth is the panel's whole overlap with the source. Each row carries its own background into the teeth beside it, so the cut is the content's edge rather than a border; that side has square corners and no halo, while the other three keep the elevated pane's. In terminal mode the header names the terminal and sits on the panel surface above a hairline, the terminal ground below it. While the context is open, every other pane recedes under a scrim of the app ground and the selection ring wraps source and panel together. Source of truth: `contextTeeth` in `lib/src/components/wall/TerminalContextView.tsx`.

## 7. Do's and Don'ts

### Do:
- **Do** route every color through a `--vscode-*` variable or a body-published runtime pick (`--color-door-*`, `--color-focus-ring`, `--color-alarm-vs-*`). The frontmatter is the contract.
- **Do** keep chrome on `text-xs` (10px) and `text-sm` (12px). The Tailwind defaults are overridden for a reason; do not write `text-base` into chrome to "make it readable."
- **Do** use `hover:bg-current/10` for neutral hover feedback inside theme-tinted chrome. It is the one hover treatment that always works.
- **Do** convey active-vs-inactive pane state through the `header-active-bg` / `header-inactive-bg` background swap. That is the entire focus affordance.
- **Do** render keybindings as `[k]` via `<Shortcut>` / `renderShortcuts`. Always muted, always bracketed.
- **Do** use `shadow-[inset_0_0_0_1px_var(--color-…)]` instead of `border` when a stroke may toggle on state change. Border shifts layout; inset shadow does not.
- **Do** treat doors as the navigation primitive. Doors own `rounded-t-lg`; terminal bodies own `rounded-b-lg`; together they form one rectangle.

### Don't:
- **Don't** write a hex color outside the Fixed Exceptions roster above — and adding one is an edit to that roster, not a local judgement call. No `oklch()` literals either; even those bypass the host theme.
- **Don't** add `var(--vscode-*, #fallback)` fallback chains in `theme-colors.css` or `theme.css`. The runtime host plus the resolver are responsible for providing the variable; a fallback hides a real bug.
- **Don't** add borders or shadows to pane headers or doors to "make the hierarchy work." The hierarchy is `header-active-bg` vs. `header-inactive-bg`. If a high-contrast theme makes that look flat, accept it.
- **Don't** introduce a `text-muted` color inside an active or inactive pane header. Header-internal text inherits the header foreground; muting inside it breaks the focus signal.
- **Don't** use rounded SaaS cards, gradient accents, gradient text, or glassmorphism. PRODUCT.md names these directly: "Generic SaaS (rounded cards, gradients, startup illustrations)," "Electron bloat (Slack — heavy, slow-feeling, too much chrome)."
- **Don't** use hacker-aesthetic green-on-black, terminal-cliché Matrix tints, or any color that signals "this is a programmer tool." The user's theme decides what color this tool is.
- **Don't** animate layout properties (`width`, `height`, `top`, `left`, `padding`) **with a CSS transition**. Pane transitions use `clip-path` and `opacity` deliberately so layout measurements stay valid mid-animation. The one carve-out is a JS tween that writes true intermediate geometry every frame (the Lath animator on the leaves; the `rect-tween` that carries the focus ring) rather than letting the browser interpolate an opaque box, so measurements stay valid mid-flight — a CSS `transition: top/left/width/height` does not qualify and stays banned.
- **Don't** add an emoji, mascot, or illustration to chrome. PRODUCT.md is explicit: "Overly playful (too many animations, emojis, mascots)."
- **Don't** gate app chrome on `window.alert` / `confirm` / `prompt`. Native dialogs are not dependable in the desktop webview: the theme uninstall was gated on `confirm` and silently did nothing there, because the call returned without ever showing a dialog. Whether a given webview suppresses the panel or never implements it, a control gated on one cannot be trusted to run. Use `ModalFrame`, or make the action a single click when it is cheap and reversible. The marketing website is exempt — it only ever runs in a real browser, where `ShareUrlButton`'s `prompt` is a reasonable last-resort clipboard fallback.
- **Don't** wrap things in containers. Most surfaces don't need one; the host's sidebar already is the container.
- **Don't** introduce a new pass-through `--mt-*` token or a one-off color for tabs, badges, accents, or button hovers. If a new rendered surface truly needs a token that isn't in the hierarchy above, update `theme-colors.css` and `design.tsx` together, document the addition in `docs/specs/theme.md`, and update `CONSUMED_VSCODE_KEYS` in `lib/src/lib/themes/convert.ts`.
