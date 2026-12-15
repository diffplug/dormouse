import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { MODAL_LAYERS, OVERLAY_MAX_HEIGHT_CSS, useMeasuredElementRect } from './design';
import { useEscapeLayer } from './escape-layers';
import { pressKeyed, stepFocus } from './focus-step';
import { isComposingKey } from '../lib/dom';
import { useOccludePaneWebviews } from '../lib/pane-webview-occlusion';
import {
  clampOverlayPosition,
  insetOverlayBounds,
  overlayViewportBounds,
  OVERLAY_VIEWPORT_MARGIN_PX,
  subscribeOverlayViewport,
} from '../lib/ui-geometry';

/** Gap between the trigger's near edge and the menu. */
const MENU_GAP_PX = 4;

interface AnchoredMenuOptions {
  /** Which side of the trigger the menu prefers. */
  side?: 'above' | 'below';
  /** Which of the menu's edges lines up with the trigger's matching edge.
   *  `auto` is `start` while the menu fits to the trigger's right, else `end`. */
  align?: 'start' | 'end' | 'auto';
  /**
   * `fixed` measures the menu and positions it in viewport coordinates;
   * `absolute` offsets it off the trigger in CSS alone.
   *
   * Fixed is the default because the Settings dialog surface is
   * `overflow-y-auto` and would clip an absolutely-positioned menu; a fixed
   * descendant escapes ancestor overflow because no modal ancestor sets
   * `transform`. Absolute is for a trigger inside a `position: sticky`
   * ancestor, which Chromium treats as the containing block for fixed
   * descendants and so offsets them by it.
   */
  strategy?: 'fixed' | 'absolute';
  /** Makes the panel a menu, closed by this (see `useAnchoredMenu`). */
  onClose?: () => void;
}

/** A menu's rows, in order: what its arrows step through and its digits pick. */
const MENU_ROW = '[role^="menuitem"]';

/**
 * Position a dropdown menu off its trigger's measured rect.
 *
 * The returned style is the menu's whole geometry — width, stacking, height
 * cap, and placement — so no caller re-implements placement beside it.
 *
 * The height cap reserves the roomier side of the trigger, flipping away from
 * the preferred side when needed; a full-viewport cap alone is too tall once
 * the panel starts below the top edge. Under `fixed` the menu's own rect feeds
 * the final viewport clamp. It is unmeasured on the first pass, which is why
 * the style keeps the menu hidden until then.
 *
 * The style also carries the stacking (`MODAL_LAYERS.app`): inside the Settings
 * dialog the alarm sections' `opacity-50` wrappers are stacking contexts too,
 * and being later in tree order they would otherwise paint through the menu.
 *
 * `open` gates the measurement so closed pickers do not keep observers alive,
 * and `absolute` never measures the menu at all.
 *
 * With `onClose` the panel is a menu, whichever way it opened
 * (`docs/specs/layout.md` → "Menus"): once placed, focus enters on its checked
 * row, else its first; `onMenuKeyDown` on the panel steps rows with the arrows,
 * Home, and End, picks the row whose `aria-keyshortcuts` names a bare digit
 * (`digitKey`), and closes on Escape or Tab. A close that took focus with
 * the menu hands it to the trigger.
 */
export function useAnchoredMenu(
  open: boolean,
  width: number | 'max-content',
  { side = 'below', align = 'start', strategy = 'fixed', onClose }: AnchoredMenuOptions = {},
): {
  setTriggerEl: (element: HTMLElement | null) => void;
  setMenuEl: (element: HTMLElement | null) => void;
  menuStyle: CSSProperties;
  onMenuKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
} {
  const [triggerEl, setTriggerEl] = useState<HTMLElement | null>(null);
  const [menuEl, setMenuEl] = useState<HTMLElement | null>(null);

  const triggerRect = useMeasuredElementRect(open ? triggerEl : null);
  const menuRect = useMeasuredElementRect(open && strategy === 'fixed' ? menuEl : null);

  // `useMeasuredElementRect` deliberately preserves its object when a resize
  // leaves the element fixed in place. The geometry below still depends on the
  // viewport, so subscribe independently instead of relying on a coincidental
  // rect allocation. `visualViewport` covers mobile browser chrome and the
  // on-screen keyboard on engines that report those separately.
  const [, setViewportRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    return subscribeOverlayViewport(() => setViewportRevision((revision) => revision + 1));
  }, [open]);

  const viewport = triggerRect ? overlayViewportBounds() : null;
  const space = triggerRect && viewport
    ? {
        above: Math.max(
          0,
          triggerRect.top
            - MENU_GAP_PX
            - viewport.top
            - OVERLAY_VIEWPORT_MARGIN_PX,
        ),
        below: Math.max(
          0,
          viewport.bottom
            - (triggerRect.top + triggerRect.height + MENU_GAP_PX)
            - OVERLAY_VIEWPORT_MARGIN_PX,
        ),
        viewportHeight: viewport.height,
      }
    : null;
  const widthPx = typeof width === 'number' ? width : menuRect?.width ?? 0;
  const resolvedAlign = align !== 'auto'
    ? align
    : triggerRect && viewport && triggerRect.left + widthPx > insetOverlayBounds(viewport).right ? 'end' : 'start';
  const otherSide = side === 'above' ? 'below' : 'above';
  // Flip only a menu that overflows its preferred side; an unmeasured one
  // (`absolute`, or the hidden first pass) goes to the roomier side.
  const overflows = !!space && (!menuRect || menuRect.height > space[side]);
  const resolvedSide = overflows && space[otherSide] > space[side] ? otherSide : side;
  // If a malformed/off-screen trigger leaves no room on either side, fixed
  // placement can still clamp a usable panel over it; never collapse to 0px.
  const availableHeight = space
    ? Math.max(
        space.above,
        space.below,
        space.above === 0 && space.below === 0
          ? space.viewportHeight - OVERLAY_VIEWPORT_MARGIN_PX * 2
          : 0,
      )
    : null;
  const effectiveMenuHeight = menuRect && availableHeight !== null
    ? Math.min(menuRect.height, availableHeight)
    : null;

  const placement: CSSProperties =
    strategy === 'absolute'
      ? {
          position: 'absolute',
          ...(resolvedAlign === 'end' ? { right: 0 } : { left: 0 }),
          ...(resolvedSide === 'above'
            ? { bottom: `calc(100% + ${MENU_GAP_PX}px)` }
            : { top: `calc(100% + ${MENU_GAP_PX}px)` }),
        }
      : triggerRect && menuRect && effectiveMenuHeight !== null
        ? clampOverlayPosition({
            left: resolvedAlign === 'end'
              ? triggerRect.left + triggerRect.width - widthPx
              : triggerRect.left,
            top: resolvedSide === 'above'
              ? triggerRect.top - effectiveMenuHeight - MENU_GAP_PX
              : triggerRect.top + triggerRect.height + MENU_GAP_PX,
            width: widthPx,
            height: effectiveMenuHeight,
          })
        : { position: 'fixed', visibility: 'hidden' };

  const menuStyle: CSSProperties = {
    width,
    maxWidth: width === 'max-content' && viewport ? Math.max(0, viewport.width - 2 * OVERLAY_VIEWPORT_MARGIN_PX) : undefined,
    zIndex: MODAL_LAYERS.app,
    ...(availableHeight === null
      ? null
      : { maxHeight: `min(${OVERLAY_MAX_HEIGHT_CSS.popover}, ${availableHeight}px)` }),
    ...placement,
  };

  // A hidden element cannot take focus, so focus enters once the menu is placed.
  const isMenu = !!onClose;
  const placed = placement.visibility !== 'hidden';
  const focusedIn = useRef(false);
  useLayoutEffect(() => {
    if (!isMenu) return;
    if (open) {
      if (focusedIn.current || !placed || !menuEl) return;
      focusedIn.current = true;
      const rows = [...menuEl.querySelectorAll<HTMLElement>(MENU_ROW)];
      (rows.find((row) => row.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus();
    } else if (focusedIn.current) {
      focusedIn.current = false;
      if (!document.activeElement || document.activeElement === document.body) triggerEl?.focus();
    }
  }, [isMenu, open, placed, menuEl, triggerEl]);

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!onClose || isComposingKey(event.nativeEvent)) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(MENU_ROW)];
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') stepFocus(rows, key === 'ArrowDown' ? 1 : -1);
    else if (key === 'Home' || key === 'End') rows[key === 'Home' ? 0 : rows.length - 1]?.focus();
    else if (key === 'Escape' || key === 'Tab') onClose();
    // A bare digit is consumed whether or not a row answers it.
    else if (/^[0-9]$/.test(key) && !event.metaKey && !event.ctrlKey && !event.altKey) pressKeyed(event.currentTarget, 'aria-keyshortcuts', key, event.code);
    // Any other bare key a row claims as its own (a tab menu's arrows).
    else if (event.metaKey || event.ctrlKey || event.altKey || !pressKeyed(event.currentTarget, 'aria-keyshortcuts', key, event.code)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  return { setTriggerEl, setMenuEl, menuStyle, onMenuKeyDown };
}

/**
 * Close on pointerdown outside the ref, on Escape, or on a scroll that actually
 * moves the dropdown's anchor. Inside a dialog, whose own Escape listener hears
 * the key first, the dialog's Escape closes it (`useEscapeLayer`).
 *
 * The scroll rule is narrower than `wall/use-dismiss-overlay.ts`'s. That one
 * exempts scrolls originating *inside* the overlay; a capture-phase listener on
 * `window` still sees every other scroller in the document, which for this
 * dropdown means a background terminal pane auto-scrolling closes a theme list
 * the user is reading. Only a scroller the trigger actually sits inside can
 * move it, so that is the test — which also exempts the theme list's own
 * `overflow-y-auto` (a descendant, never an ancestor) for free.
 */
export function useCloseOnOutsideAndEscape(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  {
    anchor,
    captureKeys = false,
  }: {
    /** What a scroll must move to close the menu, when the menu itself is
     *  positioned away from its trigger (a portal); defaults to `ref`. */
    anchor?: RefObject<HTMLElement | null>;
    /** Hear Escape in the capture phase, for an overlay that leaves the
     *  keyboard with a terminal, which swallows its own keys. It stops nothing. */
    captureKeys?: boolean;
  } = {},
) {
  useOccludePaneWebviews(open);
  useEscapeLayer(open, onClose);
  useEffect(() => {
    if (!open) return;

    const containedInRef = (target: EventTarget | null): boolean =>
      !!ref.current && target instanceof Node && ref.current.contains(target);

    const closeOnPointerDown = (event: PointerEvent) => {
      if (!containedInRef(event.target)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const closeOnScroll = (event: Event) => {
      const root = (anchor ?? ref).current;
      // Only a scroller the trigger sits inside can move it. `document` is
      // itself a Node containing everything, so viewport scrolling — which the
      // DOM dispatches at the Document — satisfies this too.
      if (!root || !(event.target instanceof Node)) return;
      if (event.target.contains(root)) onClose();
    };

    window.addEventListener('pointerdown', closeOnPointerDown, true);
    window.addEventListener('keydown', closeOnEscape, captureKeys);
    window.addEventListener('scroll', closeOnScroll, true);
    return () => {
      window.removeEventListener('pointerdown', closeOnPointerDown, true);
      window.removeEventListener('keydown', closeOnEscape, captureKeys);
      window.removeEventListener('scroll', closeOnScroll, true);
    };
  }, [open, ref, onClose, anchor, captureKeys]);
}
