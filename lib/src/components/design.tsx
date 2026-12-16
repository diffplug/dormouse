import { clsx } from 'clsx';
import { tv, type VariantProps } from 'tailwind-variants';
import { XIcon } from '@phosphor-icons/react';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ComponentProps, CSSProperties, HTMLAttributes, ReactNode, RefObject } from 'react';
import { EscapeLayers, escapeTopLayer, type EscapeLayer } from './escape-layers';
import { pressKeyed, stepFocus } from './focus-step';
import { isComposingKey, isEditableTarget } from '../lib/dom';
import type { CopyOutcome } from '../lib/mouse-selection';
import { rectsEqual } from '../lib/rect-tween';
import { OVERLAY_VIEWPORT_MARGIN_PX } from '../lib/ui-geometry';
import { useOccludePaneWebviews } from '../lib/pane-webview-occlusion';

// App-wide type scale, color strategy, and chrome conventions: see
// docs/specs/theme.md and AGENTS.md.

/** Desktop pane-header height. Geometry derived from the header (such as the
 * elevated zoom inset) must use this constant so the chrome stays proportional. */
export const PANE_HEADER_HEIGHT_PX = 30;

/** Every mobile top bar: the terminal's and the Sessions screen's, so the bar
 *  holds still between views. 44px because each control in it is a touch target. */
export const MOBILE_BAR_HEIGHT_CLASS = 'h-11';

/** Soft app-ground halo separates zoomed panes and context popups from content below. */
export const ELEVATED_PANE_SHADOW = '0 0 5px 5px var(--color-app-bg)';

/** Theme and shell pickers share a hairline that follows their foreground. */
export const PICKER_INSET_BORDER = 'inset 0 0 0 1px color-mix(in srgb, currentColor 25%, transparent)';

// Pane headers/doors own the top corners; terminal bodies own the bottom.
// All terminal-radius constants derive from this single source so the CSS
// class, the SVG-friendly px value, and the inline-style rem string can't
// drift apart. Tailwind's `lg` step is 0.5rem; if that ever changes, both
// the class names and BASE_REM must move together.
// Keep the class names as literals so Tailwind's scanner emits them.
const TERMINAL_BORDER_RADIUS_REM = 0.5;
export const TERMINAL_BORDER_RADIUS_PX = TERMINAL_BORDER_RADIUS_REM * 16;
export const TERMINAL_TOP_RADIUS_CLASS = 'rounded-t-lg';
export const TERMINAL_BOTTOM_RADIUS_CLASS = 'rounded-b-lg';
export const TERMINAL_SELECTION_BORDER_RADIUS = `${TERMINAL_BORDER_RADIUS_REM}rem`;

/** A Door's shape and size, without the app's type: also drawn by Hosted,
 *  whose page sets its own face. */
export const DOOR_SHAPE_CLASS = clsx('h-6 min-w-[68px] text-sm', TERMINAL_TOP_RADIUS_CLASS);

/** Shared shape, size bounds, and type for Baseboard Doors and Workspace tabs. */
export const DOOR_TAB_CLASS = clsx(
  'relative flex max-w-[220px] items-center overflow-hidden font-medium font-mono',
  DOOR_SHAPE_CLASS,
);

/** A Workspace name the app derived rather than one a user set
 *  (`docs/specs/layout.md` → "Workspace names"). */
export const AUTO_NAME_CLASS = 'italic';

/** What the copy editor's expanded scope adds beyond the drag: its text in the
 *  preview, and its dashed outline over the terminal (an SVG path). */
export const COPY_EXPANDED_TEXT_CLASS = 'rounded-[2px] bg-success/15 underline decoration-success decoration-dotted underline-offset-2';
export const COPY_EXPANDED_PATH_CLASS = 'fill-success/15 stroke-success';
/** A copied selection's fill while its copy confirms, the copy-confirm accent
 *  tint (an SVG path; `docs/specs/mouse-and-clipboard.md` §4.5). */
export const COPY_FLASH_PATH_CLASS = 'fill-header-active-bg/25';
/** A reused pane's header flash (`surface-flash.ts`): a wash of the header's
 *  own foreground, so it reads on the active and inactive palettes alike. */
export const SURFACE_FLASH_CLASS = `pointer-events-none absolute inset-0 ${TERMINAL_TOP_RADIUS_CLASS} bg-current/25 animate-surface-flash`;
/** How a Copy button says what its copy did. */
export const COPY_OUTCOME_LABEL: Record<CopyOutcome, string> = { copied: 'Copied', failed: 'Couldn’t copy' };

/** A preview slot's label in its Pane header and Door: italic alone, as an
 *  editor's preview tab is. A Preview pill beside it repeated the mark at a
 *  pill's width in every header (product decision, 2026-09-28). */
export const PREVIEW_LABEL_CLASS = 'italic';

/** The `max-w-` / `h-` / `min-w-` bounds of `DOOR_TAB_CLASS`, for code that has
 *  to reason about a tab's size without a rendered element (the cross-window
 *  tab drag) or replaces one bound (a Workspace tab's floor). Tailwind needs the
 *  arbitrary values spelled literally above, so these are a mirror — keep them
 *  in sync. */
export const DOOR_TAB_MAX_WIDTH_PX = 220;
export const DOOR_TAB_MIN_WIDTH_PX = 68;
export const DOOR_TAB_HEIGHT_PX = 24;

/** The surface an alarm inset is drawn on, which is what picks its token: each
 *  `--color-alarm-vs-*` is contrast-picked against one background. */
export type AlertRingGround = 'door' | 'header-active' | 'header-inactive';

export const ALERT_RING_INSET_CLASS = 'pointer-events-none absolute inset-0';

/** Spelled out per ground, never built from a template — Tailwind's scanner
 *  reads source text, so a composed arbitrary value would never be emitted. */
export const ALERT_RING_INSET_BY_GROUND: Record<AlertRingGround, string> = {
  door: 'shadow-[inset_0_0_0_2px_var(--color-alarm-vs-door)]',
  'header-active': 'shadow-[inset_0_0_0_2px_var(--color-alarm-vs-header-active)]',
  'header-inactive': 'shadow-[inset_0_0_0_2px_var(--color-alarm-vs-header-inactive)]',
};

// The Workspace strip's two halves of one idea: the selected tab is seated
// against the Wall, and the rest recede into the app ground. Keep them
// together so a palette change can't move one endpoint without the other.
export const TAB_WALL_JOIN_GRADIENT = 'linear-gradient(to bottom, var(--color-header-active-bg), var(--color-app-bg))';

/** The title bar a Workspace strip rests in: the standalone AppBar and the
 *  website playground's. The Wall begins a `PANE_GUTTER_PX` join band below. */
export const APP_BAR_HEIGHT_PX = 30;

/** The join band under a title bar, over the Wall's top gutter. The bar must
 *  be its positioned ancestor. The Workspace strip breaks it between a shown
 *  sidebar and main (`useMainColumnAlignment`). */
export function TabWallJoin() {
  return (
    <div
      data-tab-wall-join
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-full z-10"
      style={{ height: PANE_GUTTER_PX, ...tabWallJoinBackground(null) }}
    />
  );
}

const APP_GROUND = 'linear-gradient(var(--color-app-bg), var(--color-app-bg))';

/** The join band's background, broken across the gutter that starts `gapStart`
 *  px into the band, or whole for `null`. The gap is painted in the app ground
 *  rather than masked out: a host's page behind the band need not be that
 *  color. The band's end before the gap rounds off at its top, as a tab's
 *  corner does, its radius the band's height. */
export function tabWallJoinBackground(gapStart: number | null): Pick<CSSProperties, 'backgroundImage' | 'backgroundPosition' | 'backgroundSize' | 'backgroundRepeat'> {
  if (gapStart === null) return { backgroundImage: TAB_WALL_JOIN_GRADIENT, backgroundPosition: '', backgroundSize: '', backgroundRepeat: '' };
  const r = PANE_GUTTER_PX;
  return {
    backgroundImage: `radial-gradient(circle at 0 100%, transparent ${r - 1}px, var(--color-app-bg) ${r}px), ${APP_GROUND}, ${TAB_WALL_JOIN_GRADIENT}`,
    backgroundPosition: `${gapStart - r}px 0, ${gapStart}px 0, 0 0`,
    backgroundSize: `${r}px ${r}px, ${PANE_GUTTER_PX}px 100%, 100% 100%`,
    backgroundRepeat: 'no-repeat',
  };
}

// The inactive tab's fade, starting at 70% of the 24px tab — just below the
// label's baseline — and ending at 70% app background, i.e. a 30/70 sRGB mix
// with the header color under it. Deliberately TRANSLUCENT rather than a
// gradient between the two tokens: it composites over the `bg-header-*` class,
// so HEADER_PALETTE_TRANSITION_CLASS still crossfades beneath it. A gradient
// naming the header token would paint over that crossfade, which
// `transition-colors` cannot tween.
export const TAB_INACTIVE_FADE_STYLE = {
  backgroundImage: 'linear-gradient(to bottom, transparent 70%, color-mix(in srgb, var(--color-app-bg) 70%, transparent))',
} as const;

// The gutter between panes (and around the wall's top/sides — the baseboard
// side stays a tight 2px). Deliberately ODD: the passthrough ring is a 1px
// stroke, and a 1px stroke can only sit dead-center of a gutter on whole
// device pixels when the gutter is odd. Consumed by LATH_LAYOUT_OPTS.gap and
// mirrored by the Tailwind inset classes in Wall.tsx / Baseboard.tsx
// (`*-1.75` = 7px) — keep them in sync.
export const PANE_GUTTER_PX = 7;

/** A divider's pointer target, centred on its gutter: every split's sash and
 *  the sidebar's. */
export const SASH_HIT_PX = 8;

/** Pointer travel before a press becomes a drag; below it the element's own
 *  click behavior (select / enter passthrough / rename / activate) is untouched.
 *  Shared by the pane/Door drag and the Workspace strip's reorder, so both feel
 *  like one gesture vocabulary. */
export const DRAG_THRESHOLD_PX = 5;

// Concentric-corners rule: when a rounded outline wraps a rounded edge, both
// arcs must share a corner center — outer radius = inner radius + offset.
// Never tighten the inner radius to compensate. The pane focus ring draws on
// a rect inflated by SELECTION_RING_INFLATE_PX, so its radius grows by the
// same amount; rings at zero offset (doors, the Lath drop preview) keep the
// pane radius as-is.
//
// The inflate is derived so the ring is CENTERED in the gutter: the 1px
// passthrough border draws just inside the inflated rect, spanning
// [INFLATE-1, INFLATE] from the pane edge, so its center sits at
// INFLATE - 0.5 = PANE_GUTTER_PX / 2. (Both selection-ring strokes center on
// the same line via their path inset — see SelectionRing.)
export const SELECTION_RING_INFLATE_PX = (PANE_GUTTER_PX + 1) / 2;
export const PANE_SELECTION_RING_RADIUS_PX = TERMINAL_BORDER_RADIUS_PX + SELECTION_RING_INFLATE_PX;

/** The motion duration scale, `--motion-*` in wall.css spelled for JS (DESIGN.md
 *  -> "Motion"). `fast` is also Tailwind's default transition duration
 *  (theme.css); design.test.ts holds the spellings together. */
export const MOTION_MS = { fast: 150, enter: 200 } as const;

/** `--motion-ease-out` and `--motion-ease-in` for Web Animations, which take
 *  no `var()`; design.test.ts holds them to wall.css. */
export const MOTION_EASE = { out: 'cubic-bezier(0.22, 1, 0.36, 1)', in: 'cubic-bezier(0.4, 0, 1, 1)' } as const;

// Focus-ring motion: the one duration of the ring's travel, the pane header's
// palette crossfade, the ring's unfocus-saturate fade, and the copy editor's
// travel. DESIGN.md -> "Focus Ring Travel & Header Crossfade" owns why.
export const FOCUS_MOTION_MS = MOTION_MS.fast;

// The pane-header palette crossfade: Tailwind's default transition, whose
// duration and curve are FOCUS_MOTION_MS and the ring's. A colour fade, so it
// stays under reduced motion while the ring snaps.
export const HEADER_PALETTE_TRANSITION_CLASS = 'transition-colors';

/** The header palette, active or inactive, crossfading in step with the focus
 *  ring's travel: a Pane header's, and what wears it beside one (a Workspace
 *  tab, a browser's selected tab). */
export const HEADER_PALETTE = {
  active: `bg-header-active-bg text-header-active-fg ${HEADER_PALETTE_TRANSITION_CLASS}`,
  inactive: `bg-header-inactive-bg text-header-inactive-fg ${HEADER_PALETTE_TRANSITION_CLASS}`,
} as const;

/** A Pane header's root: the drag handle in the `HEADER_PALETTE`; children
 *  inherit via `text-inherit`. */
export const paneHeader = tv({
  base: `flex h-full min-w-0 flex-1 cursor-grab items-center gap-1.5 ${TERMINAL_TOP_RADIUS_CLASS} pl-2 pr-[5px] text-sm leading-tight font-mono select-none active:cursor-grabbing`,
  variants: { state: HEADER_PALETTE },
});

// Letter-spacing for the small semibold TODO pill — wider tracking keeps the
// tiny label legible. Shared so both pill sites stay in sync.
export const TODO_PILL_TRACKING_CLASS = 'tracking-[0.08em]';

// A header's bordered pill in its own foreground: the TODO pill. Its transition
// is the caller's: `transition-colors`, or PRESS_SHRINK_CLASS on a button.
export const HEADER_PILL_CLASS = `shrink-0 rounded border border-current px-1.5 py-px text-xs font-semibold ${TODO_PILL_TRACKING_CLASS} hover:bg-current/10 focus:outline-none`;

// Every button's press: a slight sink, by pointer or by its shortcut key
// (`holdKeyPress`), with the transition for its hover wash and dimming too (an
// element takes one `transition-*`). `scale` composes with
// a keyframe's `transform` and never reaches layout, so nothing beside the
// button moves. Reduced motion drops the sink. `lib/src/site/docs-tokens.ts`
// spells the site's own.
export const PRESS_SHRINK_CLASS = 'transition motion-safe:active:scale-[0.97] motion-safe:data-key-pressed:scale-[0.97]';

// Letter-spacing for the alarm overlay's `SPEAKING` / `SPOKEN` labels — wider
// tracking keeps the small all-caps label legible over the wash.
export const ALERT_SPEECH_TRACKING_CLASS = 'tracking-[0.12em]';

// Chrome for small anchored popovers (title candidates, TODO preview, pane
// context menu, rename warning). Text size and padding vary per popover and
// stay at the call site; the surface recipe is shared so they can't drift.
export const POPUP_SURFACE_CLASS = 'z-[1000] rounded border border-border bg-surface-raised font-mono text-foreground shadow-md';

// Message-only panes use the terminal ground because they stand in for a
// Surface, not chrome. PaneMessage pairs this scrollable root with content that
// stays centered when it fits and fully reachable when the pane is small.
const PANE_MESSAGE_CLASS = 'flex h-full min-h-0 w-full min-w-0 flex-col overflow-auto bg-terminal-bg px-6 py-6 text-center text-sm';

export function PaneMessage({
  children,
  className,
  contentClassName,
  ...props
}: ComponentProps<'div'> & { contentClassName?: string }) {
  return (
    <div {...props} className={clsx(PANE_MESSAGE_CLASS, className)}>
      {/* Auto margins center only spare space; overflowing content starts at the
          scroll origin instead of being centered beyond its reachable bounds. */}
      <div className={clsx('my-auto w-full min-w-0 max-w-[30rem] shrink-0 self-center [overflow-wrap:anywhere]', contentClassName)}>
        {children}
      </div>
    </div>
  );
}

// `ComponentProps<'div'>` rather than `HTMLAttributes<HTMLDivElement>` so `ref`
// is among the props (React 19 ref-as-prop): an anchored menu needs the row
// itself measured, not a wrapper around it.
export function PopupButtonRow({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      className={clsx(
        'flex items-stretch overflow-hidden rounded border border-border bg-surface-raised font-mono text-sm text-foreground shadow-md',
        className,
      )}
      {...props}
    />
  );
}

export const popupButton = tv({
  base: `m-0 px-1.5 py-0.5 ${PRESS_SHRINK_CLASS}`,
  variants: {
    flashed: {
      true: 'animate-copy-flash bg-header-active-bg/25 text-header-active-bg',
      false: 'hover:bg-foreground/10',
    },
    /** The chosen option of a segmented row (the copy editor's scope and format). */
    selected: {
      true: 'bg-header-active-bg text-header-active-fg hover:bg-header-active-bg',
    },
  },
  defaultVariants: { flashed: false },
});

/** One row of a popup menu inside a `PopupButtonRow` (`MenuPicker`, the
 *  Workspace tab menu). Any focus takes the hover wash: only the menu focuses a
 *  row, and a mouse-opened menu must still show where Enter lands. A disabled
 *  row stays focusable and reads as unavailable. */
export const POPUP_MENU_ITEM_CLASS = `flex w-full items-center gap-2 whitespace-nowrap px-3 py-1.5 text-left text-sm text-foreground ${PRESS_SHRINK_CLASS} not-aria-disabled:hover:bg-foreground/10 focus:bg-foreground/10 focus:outline-none aria-disabled:cursor-not-allowed aria-disabled:text-muted`;

/** The digit a choice answers, by position from 1; choices past nine have none.
 *  A menu row carries it as `aria-keyshortcuts` and shows it with `MenuRowKey`. */
export const digitKey = (index: number): string | undefined => (index < 9 ? String(index + 1) : undefined);

/** A menu row's key at the row's end; `className` may recolor it for a row in
 *  colors of its own (a theme's preview). */
export function MenuRowKey({ k, className }: { k: string | undefined; className?: string }) {
  return k ? <Shortcut className={clsx('ml-auto shrink-0 pl-2', className)}>{k}</Shortcut> : null;
}

export interface ModalRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** The selection ring's z-index. Under `WorkspaceWindow` it paints from
 *  `document.body`, where every modal layer must sit above it
 *  (docs/specs/layout.md → "Selection overlay"). */
export const SELECTION_RING_Z_INDEX = 50;

/** The copy editor's z-index, also on `document.body`
 *  (docs/specs/mouse-and-clipboard.md §4.5). */
export const COPY_EDITOR_Z_INDEX = 55;

/** The pending-kill stack's z-index: over the ring and copy editor, under
 *  every modal (docs/specs/reopen.md → "Labs: No-confirm delayed kill"). */
export const PENDING_KILL_Z_INDEX = 57;

export const MODAL_LAYERS = {
  app: 60,
  pane: 100,
  critical: 9999,
} as const;

export type ModalLayer = keyof typeof MODAL_LAYERS;

export const modalOverlay = tv({
  base: 'flex items-center justify-center',
  variants: {
    scope: {
      viewport: 'fixed inset-0',
      // The target veil covers the target's exact rect (zero offset), so the
      // Concentric-Corners Rule (DESIGN.md) makes its radius EQUAL the target's
      // — panes round at rounded-lg (TERMINAL_*_RADIUS_CLASS above).
      target: 'rounded-lg',
    },
    backdrop: {
      standard: 'bg-app-bg/50',
      strong: 'bg-app-bg/55',
    },
  },
  defaultVariants: { scope: 'viewport', backdrop: 'standard' },
});

export type ModalOverlayVariants = VariantProps<typeof modalOverlay>;

/**
 * The inset a modal overlay reserves around its surface. Hoisted because
 * `OVERLAY_MAX_HEIGHT.modal` below is derived from it — `py-6`, doubled — and
 * Tailwind needs both as literals, so the pair can only be kept honest by
 * living side by side.
 */
export const MODAL_OVERLAY_INSET = 'px-4 py-6';

/**
 * The custom properties viewport-bounded overlays read for their height caps.
 *
 * These exist so a bound can be *narrowed* by an ancestor: a story overrides one
 * to snapshot the short-viewport layout deterministically, which no `dvh` value
 * can (a Selfie render captures a story at one fixed viewport). Unset everywhere in the
 * app, so each entry below falls through to the real viewport.
 *
 * One property per kind, not one shared: inside the Settings dialog the popover
 * is a DOM descendant of the modal surface, and custom properties inherit
 * through `position: fixed` — so a single knob narrowed to constrain the
 * dropdown would silently cap the dialog containing it too.
 */
export const OVERLAY_MAX_HEIGHT_VAR = {
  modal: '--overlay-max-h-modal',
  popover: '--overlay-max-h-popover',
} as const;

/**
 * Height caps for things that float over the viewport. One spelling per kind of
 * inset, rather than the six hand-rolled `vh`/`dvh` literals these replaced.
 *
 * `dvh` rather than `vh` so a mobile browser's collapsing chrome counts. Written
 * as whole literals because Tailwind scans source statically and cannot see a
 * value assembled from a constant — `design.test.ts` pins `popover` to
 * `OVERLAY_VIEWPORT_MARGIN_PX` so the two cannot drift.
 */
export const OVERLAY_MAX_HEIGHT = {
  /** A `ModalFrame` surface: the viewport minus `MODAL_OVERLAY_INSET` doubled. */
  modal: 'max-h-[var(--overlay-max-h-modal,calc(100dvh-3rem))]',
  /** An anchored popover, matching `clampOverlayPosition`'s viewport margin. */
  popover: 'max-h-[var(--overlay-max-h-popover,calc(100dvh-24px))]',
} as const;

/**
 * The same caps as `OVERLAY_MAX_HEIGHT`, for an inline `style` rather than a
 * class. Assembled from the constants — only Tailwind needs whole literals, so
 * an inline consumer has no excuse to hand-roll a second copy.
 */
export const OVERLAY_MAX_HEIGHT_CSS = {
  popover: `var(${OVERLAY_MAX_HEIGHT_VAR.popover}, calc(100dvh - ${OVERLAY_VIEWPORT_MARGIN_PX * 2}px))`,
} as const;

export const modalSurface = tv({
  base: 'rounded-lg border border-border bg-surface-raised font-mono text-foreground shadow-lg',
  variants: {
    padding: {
      none: 'p-0',
      compact: 'p-3',
      default: 'p-4',
      spacious: 'px-6 py-4',
    },
    align: {
      start: 'text-left',
      center: 'text-center',
    },
    elevation: {
      raised: 'shadow-lg',
      modal: 'shadow-2xl',
    },
  },
  defaultVariants: { padding: 'default', align: 'start', elevation: 'raised' },
});

export type ModalSurfaceVariants = VariantProps<typeof modalSurface>;

/** The terminal context floats over its source pane: the modal surface with an
 *  edge that stays visible in dark themes. Its exit length is mirrored into CSS
 *  as `--context-exit-duration` (docs/specs/layout.md → "Header context menu"). */
export const TERMINAL_CONTEXT_SURFACE_CLASS = modalSurface({ padding: 'none', elevation: 'modal', class: 'border-foreground/20' });
export const TERMINAL_CONTEXT_EXIT_MS = MOTION_MS.fast;
/** Depth of the terminal context's teeth on the edge facing its source: the panel's whole
 *  overlap with the source, so placement and the view must agree (DESIGN.md → "Terminal
 *  Context Teeth"). Teeth are 90°, so each one is twice this wide. */
export const TERMINAL_CONTEXT_TEETH_PX = 10;

export const modalActionButton = tv({
  base: `rounded px-2 py-1.5 text-xs ${PRESS_SHRINK_CLASS} focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-45`,
  variants: {
    tone: {
      primary: 'bg-header-active-bg text-header-active-fg',
      secondary: 'border border-border text-muted hover:bg-header-inactive-bg hover:text-foreground',
    },
  },
  defaultVariants: { tone: 'secondary' },
});

/** A stacked choice list's key slot, as wide as `[Esc]`, so every label lines up. */
export const CHOICE_KEY_SLOT_CLASS = 'w-[5ch] shrink-0';
/** Its icon slot, as wide as the widest browser display glyph (provider and presentation),
 *  right-aligned, so labels line up past icons of either width. */
export const CHOICE_ICON_SLOT_CLASS = 'flex w-[30px] shrink-0 justify-end';

/** A modal choice labelled with the key that answers it. A single character
 *  (`1`) is pressed by `ModalFrame` when typed outside a text field; any longer
 *  label (`Esc`) only names the key `onEscape` answers. Numbered choices count
 *  from `1` by position, the default first, and a row of them reads `[1]` first
 *  and `[Esc]` last; a disabled one keeps its number. Only the button Enter
 *  presses, the one the dialog focuses, takes the primary tone, and its ring
 *  shows after that programmatic focus too. `keyClassName` sizes the key, and
 *  keeps its slot on a choice with none, to line up the labels of a stacked list. `keyboardOnly` draws the mobile
 *  composition's: its key a `keyboardOnly` `Shortcut`, its ring on keyboard
 *  focus only. */
export function ModalChoiceButton({ choiceKey, keyClassName, keyboardOnly = false, tone = 'secondary', className, children, ...props }: ComponentProps<'button'> & {
  choiceKey?: string;
  keyClassName?: string;
  keyboardOnly?: boolean;
  tone?: 'primary' | 'secondary';
}) {
  return (
    <button type="button" data-modal-key={choiceKey?.length === 1 ? choiceKey : undefined}
      className={modalActionButton({ tone, class: clsx(!keyboardOnly && 'focus:outline focus:outline-1 focus:outline-focus-ring', className) })} {...props}>
      {choiceKey ? <><Shortcut onFill={tone === 'primary'} keyboardOnly={keyboardOnly} className={keyClassName}>{choiceKey}</Shortcut>{!keyboardOnly && ' '}</>
        : keyClassName && <span className={keyClassName} />}
      {children}
    </button>
  );
}

export const modalReviewBlock = tv({
  base: 'block rounded border border-border bg-app-bg font-mono text-foreground whitespace-pre-wrap',
  variants: {
    density: {
      compact: 'p-2 text-xs',
      default: 'px-2.5 py-2 text-sm leading-relaxed',
    },
    overflow: {
      short: 'max-h-32 overflow-auto',
      medium: 'max-h-40 overflow-auto',
    },
    wrap: {
      breakAll: 'break-all',
      breakWords: 'break-words',
    },
  },
  defaultVariants: {
    density: 'default',
    overflow: 'medium',
    wrap: 'breakWords',
  },
});

export type ModalReviewBlockVariants = VariantProps<typeof modalReviewBlock>;
export type ModalReviewBlockProps = HTMLAttributes<HTMLDivElement> & ModalReviewBlockVariants;

export function ModalReviewBlock({
  density,
  overflow,
  wrap,
  className,
  ...props
}: ModalReviewBlockProps) {
  return (
    <div
      className={clsx(modalReviewBlock({ density, overflow, wrap }), className)}
      {...props}
    />
  );
}

export const modalIconButton = tv({
  base: `shrink-0 rounded p-0.5 text-muted ${PRESS_SHRINK_CLASS} hover:bg-foreground/10 hover:text-foreground focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring`,
});

export type ModalCloseButtonProps = ComponentProps<'button'>;

export function ModalCloseButton({
  ref,
  children,
  className,
  type = 'button',
  ...props
}: ModalCloseButtonProps) {
  const ariaLabel = props['aria-label'] ?? 'Close';
  return (
    <button
      ref={ref}
      type={type}
      {...props}
      aria-label={ariaLabel}
      className={clsx(modalIconButton(), className)}
    >
      {children ?? <XIcon size={13} weight="bold" />}
    </button>
  );
}

// Form controls. The app has no checkbox anywhere: a boolean is an OnOffSwitch,
// and a number is a NumericInput. Both live here so dialogs share one vocabulary
// rather than each restyling a bare <input> (DESIGN.md -> Inputs).

export type NumericInputProps = Omit<ComponentProps<'input'>, 'onChange' | 'type' | 'value'> & {
  value: string;
  onChange: (next: string) => void;
  /** Max digits the field holds — sizes the box so rows stay compact. */
  chars?: number;
};

/**
 * A compact underlined number field. Filters non-numeric input at the keystroke
 * rather than relying on `type="number"`, whose spinners and locale parsing do
 * not fit the app's chrome.
 */
export function NumericInput({ ref, value, onChange, chars = 4, className, style, ...props }: NumericInputProps) {
  return (
    <input
      ref={ref}
      type="text"
      inputMode="numeric"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))}
      style={{ width: `calc(${chars}ch + 0.5rem)`, ...style }}
      className={clsx(
        // Focus doubles the underline with an inset, which moves nothing.
        'border-0 border-b border-border bg-transparent px-0.5 py-0.5 font-mono text-foreground outline-none focus:border-focus-ring focus:shadow-[inset_0_-1px_0_var(--color-focus-ring)] disabled:cursor-not-allowed disabled:border-dashed disabled:text-muted',
        className,
      )}
      {...props}
    />
  );
}

export type TextInputProps = Omit<ComponentProps<'input'>, 'onChange' | 'value'> & {
  value: string;
  onChange: (next: string) => void;
};

/**
 * A full-width underlined text field — the string counterpart to
 * {@link NumericInput}, sharing its underline so a dialog mixing the two reads
 * as one form. Unlike NumericInput it filters nothing and sets no `type`, so a
 * caller passes `type="password"` for a credential.
 */
export function TextInput({ ref, value, onChange, className, ...props }: TextInputProps) {
  return (
    <input
      ref={ref}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={clsx(
        'w-full border-0 border-b border-border bg-transparent px-0.5 py-0.5 font-mono text-foreground outline-none placeholder:text-muted focus:border-focus-ring',
        className,
      )}
      {...props}
    />
  );
}

/**
 * Quiet action tint and interaction treatment, shared by switches and context actions.
 * Hover is gated on `not-aria-disabled` as well as `:enabled`, because a button that
 * drops its clicks via `aria-disabled` (an in-flight `ContextAction`) is still `:enabled`.
 * `focus-visible` is deliberately ungated: such a button keeps focus and must keep its ring.
 */
export const SUBTLE_ACTION_REST_COLOR_CLASS = 'text-[color:color-mix(in_srgb,var(--color-link)_35%,var(--color-muted))]';
export const SUBTLE_ACTION_COLOR_CLASS = `${SUBTLE_ACTION_REST_COLOR_CLASS} enabled:not-aria-disabled:hover:text-link enabled:focus-visible:text-link`;
export const SUBTLE_ACTION_INTERACTION_CLASS = 'enabled:not-aria-disabled:hover:bg-current/10 focus-visible:outline focus-visible:outline-focus-ring';
/** A quiet action inside running text, such as a link to another Settings topic. */
export const INLINE_ACTION_CLASS = `rounded px-0.5 ${SUBTLE_ACTION_COLOR_CLASS} ${SUBTLE_ACTION_INTERACTION_CLASS}`;

/**
 * The app's boolean control: compact track (off left, on right) and one state
 * label. Its width stays fixed across states. `titled` shows `label` before
 * the track, inside the button, so the words take the hover and the click too.
 * Disabled dims the track and state, and mutes the words, rather than fading
 * the words with them.
 * Native button behavior handles Space/Enter and surrounding disabled fieldsets.
 */
export function OnOffSwitch({
  on,
  onEnable,
  onDisable,
  label,
  tabIndex,
  disabled,
  titled,
}: {
  on: boolean;
  onEnable: () => void;
  onDisable: () => void;
  /** Describes what is being switched; announced with the current position. */
  label: string;
  tabIndex?: number;
  disabled?: boolean;
  titled?: boolean;
}) {
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      disabled={disabled}
      role="switch"
      aria-checked={on}
      aria-label={`${label} ${on ? 'on' : 'off'}`}
      onClick={() => (on ? onDisable() : onEnable())}
      className={clsx(
        'group inline-flex shrink-0 items-center gap-1.5 rounded px-1 font-mono text-sm font-normal disabled:cursor-not-allowed',
        // Titled, it overhangs by its padding so the words sit flush with the text under them.
        titled ? '-mx-1 min-h-6 text-left' : 'h-6 w-15',
        SUBTLE_ACTION_COLOR_CLASS,
        SUBTLE_ACTION_INTERACTION_CLASS,
      )}
    >
      {titled ? <span className="mr-0.5 min-w-0 text-foreground group-disabled:text-muted">{label}</span> : null}
      <span
        aria-hidden
        className={clsx('relative h-3.5 w-6 shrink-0 rounded-full transition-colors group-disabled:opacity-45', on ? 'bg-link/25' : 'bg-foreground/10')}
      >
        <span className={clsx('absolute top-0.5 h-2.5 w-2.5 rounded-full transition-[left,background-color] motion-reduce:transition-colors', on ? 'left-3 bg-link' : 'left-0.5 bg-muted')} />
      </span>
      <span className={clsx('w-[3ch] shrink-0 text-left group-disabled:opacity-45', !on && 'text-muted')}>{on ? 'On' : 'Off'}</span>
    </button>
  );
}

export function useMeasuredElementRect(element: HTMLElement | null): ModalRect | null {
  const [rect, setRect] = useState<ModalRect | null>(null);

  useLayoutEffect(() => {
    if (!element) {
      setRect(null);
      return;
    }

    // `resize` fires tens of times during a window drag and `ResizeObserver`
    // reports every intermediate frame; keeping the previous object when the
    // numbers match spares every consumer a re-render per event.
    const update = () => {
      const next = element.getBoundingClientRect();
      setRect((previous) =>
        previous && rectsEqual(previous, next)
          ? previous
          : { top: next.top, left: next.left, width: next.width, height: next.height },
      );
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(element);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [element]);

  return rect;
}

/** `node` rendered into `document.body`, so no Workspace's stacking context,
 *  presentation transform, or clipping holds it; in place under the server
 *  renderer, which has no portals. */
export function portalToBody(node: ReactNode): ReactNode {
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}

/**
 * Where a `ModalOverlay` mounts in place of `document.body`. A picture of the
 * app inside a page that is not the app (the homepage's Dor Tool demo) passes
 * its own inert box, which must contain fixed descendants (a transform does),
 * and its modals then take no keyboard: no initial focus, no Tab or Escape trap.
 */
export const ModalContainerContext = createContext<HTMLElement | null>(null);

export function ModalOverlay({
  children,
  targetElement,
  layer = 'pane',
  backdrop = 'standard',
  className,
  style,
  ...props
}: HTMLAttributes<HTMLDivElement> & ModalOverlayVariants & {
  targetElement?: HTMLElement | null;
  layer?: ModalLayer;
}) {
  const rect = useMeasuredElementRect(targetElement ?? null);
  useOccludePaneWebviews(true);
  const resolvedZIndex = MODAL_LAYERS[layer];
  const overlayStyle: CSSProperties = rect
    ? {
        position: 'fixed',
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        zIndex: resolvedZIndex,
        ...style,
      }
    : { zIndex: resolvedZIndex, ...style };

  const overlay = (
    <div
      className={clsx(modalOverlay({ scope: rect ? 'target' : 'viewport', backdrop }), className)}
      style={overlayStyle}
      {...props}
    >
      {children}
    </div>
  );
  const container = useContext(ModalContainerContext);
  if (container) return createPortal(overlay, container);
  // Over the selection ring (docs/specs/layout.md -> "Selection overlay").
  return portalToBody(overlay);
}

export type ModalSurfaceProps = ComponentProps<'div'> & ModalSurfaceVariants;

export function ModalSurface({
  ref,
  children,
  padding,
  align,
  elevation,
  className,
  ...props
}: ModalSurfaceProps) {
  return (
    <div
      ref={ref}
      className={clsx(modalSurface({ padding, align, elevation }), className)}
      {...props}
    >
      {children}
    </div>
  );
}

export type ModalFrameProps = HTMLAttributes<HTMLDivElement> & ModalSurfaceVariants & {
  titleId: string;
  targetElement?: HTMLElement | null;
  layer?: ModalLayer;
  backdrop?: ModalOverlayVariants['backdrop'];
  overlayClassName?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  onEscape?: () => void;
  /** Opt-in dismissal; clicks within the surface (including menus) stay inside. */
  onOutsideClick?: () => void;
  /** The dialog surface, for a caller that animates it. */
  surfaceRef?: RefObject<HTMLDivElement | null>;
};

export function ModalFrame({
  children,
  titleId,
  targetElement,
  layer,
  backdrop,
  overlayClassName,
  initialFocusRef,
  onEscape,
  onOutsideClick,
  surfaceRef: callerSurfaceRef,
  padding,
  align,
  elevation,
  className,
  ...props
}: ModalFrameProps) {
  const ownSurfaceRef = useRef<HTMLDivElement>(null);
  const surfaceRef = callerSurfaceRef ?? ownSurfaceRef;
  const startedOnBackdrop = useRef(false);
  // An open menu or inline confirm inside, which Escape closes before the dialog.
  const [escapeLayers] = useState<EscapeLayer[]>([]);
  const escape = useCallback(() => escapeTopLayer(escapeLayers) || onEscape?.(), [escapeLayers, onEscape]);
  useModalFocusTrap(surfaceRef, { initialFocusRef, onEscape: onEscape && escape, layer, disabled: useContext(ModalContainerContext) !== null });

  return (
    <ModalOverlay
      targetElement={targetElement}
      layer={layer}
      backdrop={backdrop}
      className={overlayClassName}
      onPointerDownCapture={(event) => {
        startedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onPointerCancel={() => { startedOnBackdrop.current = false; }}
      onClick={(event) => {
        // A drag out of the surface also produces a click on the overlay.
        const outside = startedOnBackdrop.current && event.target === event.currentTarget;
        startedOnBackdrop.current = false;
        if (outside) onOutsideClick?.();
      }}
    >
      <ModalSurface
        ref={surfaceRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        padding={padding}
        align={align}
        elevation={elevation}
        className={className}
        {...props}
      >
        <EscapeLayers value={escapeLayers}>{children}</EscapeLayers>
      </ModalSurface>
    </ModalOverlay>
  );
}

/**
 * A native modal `<dialog>`, shown on mount. Mount it only while open: closing
 * unmounts it, which discards everything its owner held, so no reset-on-close
 * logic is needed and no in-flight work can reach the next open.
 */
export function NativeModalDialog({
  onClose,
  className,
  children,
}: {
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useOccludePaneWebviews(true);
  useEffect(() => {
    const dialog = dialogRef.current;
    // StrictMode runs this twice on one element, and a second showModal throws.
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={dialogRef} onClose={onClose} className={className}>
      {children}
    </dialog>
  );
}

const MODAL_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]',
].join(',');

/** Mounted keyboard-taking modals, oldest first. Only the topmost answers keys
 *  and takes the focus: the highest layer, the latest among equals, so the
 *  modal drawn on top (pairing over Settings, Save changes? over a link
 *  question) is the one Escape closes. */
const modalStack: Array<{ z: number }> = [];

function topModal(): { z: number } | undefined {
  let top: { z: number } | undefined;
  for (const entry of modalStack) if (!top || entry.z >= top.z) top = entry;
  return top;
}

/** Codes of keys still down from a dialog that has closed. The key that closed
 *  it (Esc, Enter on a button, a choice) would otherwise hand its repeats, and
 *  its release, to the terminal that regains the focus (win32-input-mode and
 *  kitty report releases to the program), or its repeats to the Wall. */
const heldModalKeys = new Set<string>();
if (typeof window !== 'undefined') {
  // Added as this module loads, so ahead of every Wall's capture listener, which
  // only stopImmediatePropagation keeps from a repeat.
  window.addEventListener('keydown', (event) => {
    if (!heldModalKeys.has(event.code)) return;
    if (!event.repeat) return void heldModalKeys.delete(event.code);
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // Plain stopPropagation, as the Wall's own: other window listeners still see it.
  window.addEventListener('keyup', (release) => { if (heldModalKeys.delete(release.code)) release.stopPropagation(); }, true);
  // A release lost to another app would swallow the key's next real one. A
  // frame or native webview taking the focus blurs the window too, so it ends
  // the hold and gets the repeats.
  window.addEventListener('blur', () => heldModalKeys.clear());
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta']);

/** Records the keys pressed into a dialog: pass it each keydown the dialog
 *  answers. When it closes they are held past it, as above. A key
 *  already down when it opened is `blockRepeatActivation`'s and
 *  `answerModalChoice`'s. */
export function useHoldKeysPastClose(): (event: KeyboardEvent) => void {
  const [down] = useState(() => new Set<string>());
  // A key released since it went down needs no hold, but holding it anyway is
  // harmless: its next press, a fresh one, drops the hold.
  useEffect(() => () => {
    for (const code of down) heldModalKeys.add(code);
    down.clear();
  }, [down]);
  return useCallback((event: KeyboardEvent) => {
    // A virtual keyboard's key may name no code, which every other such key shares.
    if (!event.repeat && event.code && !MODIFIER_KEYS.has(event.key)) down.add(event.code);
  }, [down]);
}

/** Cancels an auto-repeat Enter or Space on a control in a dialog: the browser
 *  would press whatever the first press focused, such as the default of the
 *  dialog that press opened. Held keys in a text field still repeat. */
export function blockRepeatActivation(event: KeyboardEvent): boolean {
  if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ') || isEditableTarget(event.target)) return false;
  event.preventDefault();
  return true;
}

/** The `data-modal-key` an unrepeated keydown names: its character unmodified, a
 *  letter in lower case (Caps Lock still answers a typed-letter confirm), or a
 *  chord of one of Ctrl and Cmd with a key (`Control+Enter`, `Meta+C`). Cmd/Ctrl+C
 *  names nothing while text inside `modal` is selected, so that selection keeps its
 *  own copy; one left behind the dialog does not. */
function modalKeyName(modal: HTMLElement, event: KeyboardEvent): string | undefined {
  if (!event.ctrlKey && !event.metaKey) return event.key.length === 1 ? event.key.toLowerCase() : undefined;
  if (event.shiftKey || (event.ctrlKey && event.metaKey)) return undefined;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  const selection = document.getSelection();
  if (key === 'C' && selection?.toString() && (modal.contains(selection.anchorNode) || modal.contains(selection.focusNode))) return undefined;
  return `${event.ctrlKey ? 'Control' : 'Meta'}+${key}`;
}

/** Presses the choice of `modal` that an unrepeated key or chord names
 *  (`modalKeyName`), typed outside a text field, consuming the key; false when
 *  none does. A key held from before the dialog opened never presses one. */
export function answerModalChoice(modal: HTMLElement, event: KeyboardEvent): boolean {
  if (event.repeat || event.altKey || isComposingKey(event) || isEditableTarget(event.target)) return false;
  const name = modalKeyName(modal, event);
  if (name === undefined || document.querySelector('dialog[open]') || !pressKeyed(modal, 'data-modal-key', name, event.code)) return false;
  event.preventDefault();
  // Immediate: a modal under this one may listen after it.
  event.stopImmediatePropagation();
  return true;
}

function useModalFocusTrap<TModal extends HTMLElement, TInitial extends HTMLElement>(
  modalRef: RefObject<TModal | null>,
  {
    initialFocusRef,
    onEscape,
    layer = 'pane',
    disabled = false,
  }: {
    initialFocusRef?: RefObject<TInitial | null>;
    onEscape?: () => void;
    layer?: ModalLayer;
    disabled?: boolean;
  } = {},
): void {
  const [entry] = useState(() => ({ z: MODAL_LAYERS[layer] }));
  entry.z = MODAL_LAYERS[layer];
  const holdPastClose = useHoldKeysPastClose();
  useEffect(() => {
    if (disabled) return;
    modalStack.push(entry);
    return () => { modalStack.splice(modalStack.indexOf(entry), 1); };
  }, [entry, disabled]);

  useEffect(() => {
    if (!disabled && topModal() === entry) initialFocusRef?.current?.focus();
  }, [initialFocusRef, entry, disabled]);

  useEffect(() => {
    if (disabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const modal = modalRef.current;
      if (!modal || topModal() !== entry) return;
      holdPastClose(event);
      if (isComposingKey(event) || blockRepeatActivation(event) || answerModalChoice(modal, event)) return;

      if (event.key !== 'Escape' && event.key !== 'Tab') return;

      // A native modal <dialog> (ThemeStoreDialog, ThemeDebuggerDialog) sits in
      // the browser's top layer and owns the keyboard with its own Tab/Escape
      // handling. This listener is on window in the capture phase, so without
      // this bail it would preventDefault every Tab and cycle focus back into
      // the modal underneath — leaving the dialog's own fields untabbable.
      // Kept below the key filter: it is a full-document query, and this
      // handler runs for every keystroke while any modal is mounted.
      if (document.querySelector('dialog[open]')) return;

      if (event.key === 'Escape') {
        if (onEscape) {
          event.preventDefault();
          // Immediate, as for a choice above.
          event.stopImmediatePropagation();
          onEscape();
        }
        return;
      }

      event.preventDefault();
      stepFocus(
        // Mounted but hidden controls and negative tab indices are not Tab stops.
        Array.from(modal.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)).filter(
          (element) => element.tabIndex >= 0 && !element.closest('[hidden], [inert]'),
        ),
        event.shiftKey ? -1 : 1,
      );
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [modalRef, entry, onEscape, disabled, holdPastClose]);
}

// Chrome buttons: icon-only and labeled triggers used in the standalone app
// bar, plus the Windows/Linux native-style window controls. All inherit text
// color from the surrounding chrome so they tint with the active/inactive
// header palette — except `windowClose`, whose hover red matches the native
// OS close button across themes.
export const chromeButton = tv({
  base: `flex items-center ${PRESS_SHRINK_CLASS}`,
  variants: {
    kind: {
      icon: 'h-5 min-w-5 justify-center rounded hover:bg-current/10',
      labeled: 'h-5 min-w-5 gap-1 rounded px-1.5 text-xs text-inherit hover:bg-current/10',
      window: 'w-11 justify-center text-inherit hover:bg-current/10',
      windowClose: 'w-11 justify-center text-inherit hover:bg-[#b92a1b] hover:text-white',
    },
  },
  defaultVariants: { kind: 'icon' },
});

// Buttons that sit on a previewed theme rather than the host's: every theme
// picker surface paints a *candidate* palette, so these inherit `currentColor`
// where `modalIconButton` would reach for `text-muted`,
// `hover:bg-foreground/10`, or `outline-focus-ring` — host tokens that would
// read as a foreign color on the preview. Hover feedback is the label
// underline, not a fill, for the same reason.
export const themePreviewButton = tv({
  base: `flex min-w-0 items-center rounded ${PRESS_SHRINK_CLASS} focus-visible:outline-2 focus-visible:outline-current`,
  variants: {
    kind: {
      trigger: 'gap-2 px-2 py-1 font-mono text-sm pointer-coarse:min-h-11',
      // Inset so the ring stays inside the entry's own clipped corners. Rings on
      // any focus: only the menu focuses an entry, and a mouse-opened menu must
      // still show where Enter lands.
      entry: 'min-h-8 flex-1 py-1 pl-2 text-left text-sm pointer-coarse:min-h-11 focus:outline-2 focus:outline-current focus:-outline-offset-3',
      uninstall: 'mx-1 min-h-8 shrink-0 justify-center px-1.5 pointer-coarse:min-h-11 hover:opacity-65 focus-visible:-outline-offset-3',
    },
  },
});

/** Pane-header zoom control. The zoomed pane swaps its header foreground and
 * background tokens so Unzoom reads as the active escape hatch in every theme. */
export function paneZoomButtonClass(zoomed: boolean, activeHeader: boolean): string {
  return clsx(
    // The zoom pill's tokens flip with the header palette, so it rides the same
    // crossfade timing as the header background instead of the default transition.
    `flex h-5 min-w-5 items-center justify-center rounded ${HEADER_PALETTE_TRANSITION_CLASS}`,
    zoomed
      ? activeHeader
        ? 'bg-header-active-fg text-header-active-bg'
        : 'bg-header-inactive-fg text-header-inactive-bg'
      : 'hover:bg-current/10',
  );
}

/** Keyboard shortcut rendered as `[keys]` in muted color. Use everywhere key
 *  bindings appear in UI text so the bracket convention is consistent. */
export function Shortcut({
  children,
  className,
  onFill = false,
  keyboardOnly = false,
}: {
  children: ReactNode;
  className?: string;
  /** On a filled (primary) control, where muted text loses its contrast: the
   *  control's own colour, dimmed. */
  onFill?: boolean;
  /** The mobile composition's, before a choice's name: the control's own colour
   *  dimmed, filled or not, with its trailing space; touch never shows it, nor
   *  does the accessible name. */
  keyboardOnly?: boolean;
}) {
  return <span aria-hidden={keyboardOnly || undefined} className={clsx(keyboardOnly ? 'opacity-70 pointer-coarse:hidden' : onFill ? 'opacity-75' : 'text-muted', className)}>[{children}]{keyboardOnly && ' '}</span>;
}

/** Render a string with any `[...]` segments replaced by <Shortcut>; a
 *  segment may end in `]`, as `[⌘]]` does. */
export function renderShortcuts(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /\[([^\]]+\]?)\]/g;
  let lastIndex = 0;
  let idx = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push(<Shortcut key={idx++}>{match[1]}</Shortcut>);
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}
