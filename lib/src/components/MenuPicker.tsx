import { useCallback, useRef, useState } from 'react';
import { CaretDownIcon, CheckIcon } from '@phosphor-icons/react';
import { clsx } from 'clsx';
import { digitKey, MenuRowKey, OVERLAY_MAX_HEIGHT, PICKER_INSET_BORDER, POPUP_MENU_ITEM_CLASS, PopupButtonRow, themePreviewButton } from './design';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';

export interface MenuChoice {
  value: string;
  label: string;
  /** Why the row does nothing; it keeps its place and its number. */
  disabledReason?: string;
}

/**
 * One value from a list, as a trigger naming it and a numbered menu
 * (`useAnchoredMenu`'s `onClose`), where a native `<select>` would make the
 * user open a list the keyboard cannot reach.
 */
export function MenuPicker({
  label,
  choices,
  value,
  onChoose,
  placeholder = label,
  disabled,
  widthPx,
  className,
}: {
  /** Names the trigger (`<label>: <choice>`) and the menu. */
  label: string;
  choices: readonly MenuChoice[];
  value: string | undefined;
  onChoose: (value: string) => void;
  /** The trigger's face while no choice is `value`. */
  placeholder?: string;
  disabled?: boolean;
  /** Leave unset to fit the longest choice within the viewport. */
  widthPx?: number;
  /** The trigger's colors, where they differ from the dialog's. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useCloseOnOutsideAndEscape(open, rootRef, close);
  const { setTriggerEl, setMenuEl, menuStyle, onMenuKeyDown } = useAnchoredMenu(open, widthPx ?? 'max-content', { onClose: close });
  const face = choices.find((choice) => choice.value === value)?.label ?? placeholder;

  return (
    <div ref={rootRef} className="relative flex min-w-0 items-center">
      <button
        ref={setTriggerEl}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${face}`}
        // Not `disabled`: a choice that makes its caller busy disables the
        // trigger in the render that closes the menu, and a disabled trigger
        // cannot take focus back.
        aria-disabled={disabled || undefined}
        onClick={() => { if (!disabled) setOpen(!open); }}
        className={clsx('group/picker aria-disabled:cursor-not-allowed aria-disabled:opacity-45', themePreviewButton({ kind: 'trigger' }), className)}
        style={{ boxShadow: PICKER_INSET_BORDER }}
      >
        <span className="min-w-0 truncate decoration-1 underline-offset-2 group-hover/picker:underline">{face}</span>
        <CaretDownIcon size={10} weight="bold" className="shrink-0 opacity-65" aria-hidden="true" />
      </button>

      {open ? (
        <PopupButtonRow
          ref={setMenuEl}
          role="menu"
          aria-label={label}
          className={`flex-col ${OVERLAY_MAX_HEIGHT.popover}`}
          style={menuStyle}
          onKeyDown={onMenuKeyDown}
        >
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {choices.map((choice, index) => (
              <button
                key={choice.value}
                type="button"
                role="menuitemradio"
                aria-checked={choice.value === value}
                aria-keyshortcuts={digitKey(index)}
                aria-disabled={choice.disabledReason ? true : undefined}
                title={choice.disabledReason}
                className={POPUP_MENU_ITEM_CLASS}
                onClick={() => {
                  if (choice.disabledReason) return;
                  close();
                  onChoose(choice.value);
                }}
              >
                {/* Fixed-width slot so the labels line up whether or not the
                    row is the chosen one. */}
                <span className="flex w-3.5 shrink-0 items-center justify-center">
                  {choice.value === value ? <CheckIcon size={12} weight="bold" /> : null}
                </span>
                <span className={widthPx === undefined ? 'min-w-0 whitespace-normal wrap-anywhere' : 'min-w-0 truncate'}>{choice.label}</span>
                <MenuRowKey k={digitKey(index)} />
              </button>
            ))}
          </div>
        </PopupButtonRow>
      ) : null}
    </div>
  );
}
