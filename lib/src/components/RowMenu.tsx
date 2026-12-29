import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { clsx } from 'clsx';
import { digitKey, MenuRowKey, OVERLAY_MAX_HEIGHT, POPUP_MENU_ITEM_CLASS, PopupButtonRow, portalToBody } from './design';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';

export interface RowMenuItem {
  key: string;
  label: string;
  /** Shown muted at the row's end. */
  hint?: string;
  /** Why the row does nothing, which also makes it inert. */
  disabledReason?: string;
  separatorBefore?: boolean;
  /** A key of its own in place of a number (`key` as `KeyboardEvent.key`,
   *  `glyph` as shown); the numbers go to the other rows. */
  shortcut?: { key: string; glyph: string };
  /** False when the action puts focus somewhere itself (the rename editor). */
  restoresFocus?: boolean;
  run(): void;
}

/**
 * A context menu of numbered rows under `anchor`, left edges aligned, or right
 * edges where it would run off the window's right. Every row is always there,
 * so its number or key never moves; one that does not apply says why. A close hands
 * focus to `focusReturn`'s element, else whatever held it as the menu opened.
 */
export function RowMenu({ anchor, widthPx, items, onClose, focusReturn, rowAttribute, label, isolate, ...attributes }: {
  /** Read as the menu opens. */
  anchor: HTMLElement | null;
  /** Fixed for the anchor's start/end flip. */
  widthPx: number;
  items: readonly RowMenuItem[];
  onClose(): void;
  focusReturn?: () => HTMLElement | null;
  /** The data attribute naming each row by its key. */
  rowAttribute: `data-${string}`;
  label: string;
  /** Stop its presses and keys, for a menu under a pane in React's tree, which
   *  would take its presses and send its keys to the page. */
  isolate?: boolean;
} & { [attribute: `data-${string}`]: string }) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const anchorRef = useRef(anchor);
  const restoreFocus = () => (focusReturn ? focusReturn() : opener)?.focus({ preventScroll: true });
  const { setTriggerEl, setMenuEl, menuStyle, onMenuKeyDown } = useAnchoredMenu(true, widthPx, {
    align: 'auto',
    onClose: () => {
      onClose();
      restoreFocus();
    },
  });
  useLayoutEffect(() => setTriggerEl(anchorRef.current), [setTriggerEl]);
  useCloseOnOutsideAndEscape(true, menuRef, onClose, { anchor: anchorRef });

  let numbered = 0;
  return portalToBody(
    <PopupButtonRow
      {...attributes}
      ref={(element: HTMLDivElement | null) => { menuRef.current = element; setMenuEl(element); }}
      role="menu"
      aria-label={label}
      className={clsx('flex-col py-1', OVERLAY_MAX_HEIGHT.popover)}
      style={menuStyle}
      onKeyDown={(e) => {
        onMenuKeyDown(e);
        if (isolate) e.stopPropagation();
      }}
      onMouseDown={isolate ? (e) => e.stopPropagation() : undefined}
      // A keyboard-opened menu takes focus before the browser's own context
      // menu event lands on it.
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => {
        // Numbered among the rows without a key of their own.
        const key = item.shortcut?.key ?? digitKey(numbered++);
        return (
          <div key={item.key} className="contents">
            {item.separatorBefore && <div role="separator" className="my-1 border-t border-border" />}
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              {...{ [rowAttribute]: item.key }}
              aria-keyshortcuts={key}
              aria-disabled={item.disabledReason ? true : undefined}
              aria-description={item.disabledReason}
              title={item.disabledReason}
              className={POPUP_MENU_ITEM_CLASS}
              onClick={() => {
                if (item.disabledReason) return;
                // Committed before focus returns, so a remounted target is in place.
                flushSync(() => {
                  onClose();
                  item.run();
                });
                if (item.restoresFocus !== false) restoreFocus();
              }}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.hint && <span className="min-w-0 shrink truncate pl-4 text-muted">{item.hint}</span>}
              <MenuRowKey k={item.shortcut?.glyph ?? key} />
            </button>
          </div>
        );
      })}
    </PopupButtonRow>,
  );
}
