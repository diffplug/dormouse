import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { CaretDownIcon, CheckIcon, MinusIcon, PlusIcon } from '@phosphor-icons/react';
import { clsx } from 'clsx';
import {
  modalActionButton,
  NumericInput,
  OVERLAY_MAX_HEIGHT,
  PICKER_INSET_BORDER,
  POPUP_MENU_ITEM_CLASS,
  POPUP_SURFACE_CLASS,
  PopupButtonRow,
  TextInput,
  themePreviewButton,
} from './design';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';
import { isComposingKey } from '../lib/dom';
import { installedMonospaceFonts, isFontInstalled, splitFontFamilies } from '../lib/installed-fonts';
import { IS_MAC, IS_WINDOWS } from '../lib/platform';
import {
  getHostTerminalFont,
  getTerminalFontSetting,
  subscribeToTerminalFontSetting,
  TERMINAL_FONT_SIZE_MAX,
  TERMINAL_FONT_SIZE_MIN,
  updateTerminalFontSetting,
} from '../lib/terminal-font-settings';

const MENU_WIDTH_PX = 240;
const NAME_POPUP_WIDTH_PX = 340;

const STEPPER_BUTTON_CLASS = clsx(
  'grid size-6 place-items-center rounded border border-border text-foreground transition-colors hover:bg-foreground/10',
  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-ring',
  'disabled:pointer-events-none disabled:opacity-35',
);

const FONT_NAME_HELP = IS_MAC
  ? <>Open <b>Font Book</b>, select the font, and use the family name it is listed under, without a style such as Bold.</>
  : IS_WINDOWS
    ? <>Open <b>Settings → Personalization → Fonts</b> and use the name shown for the font, without a style such as Bold.</>
    : <>Run <code>fc-list : family</code> in a terminal and use one of the family names it prints.</>;

const commitOnEnter = (commit: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
  event.preventDefault();
  commit();
};

const inFont = (family: string) => ({ fontFamily: `${JSON.stringify(family)}, monospace` });

/** Which family popup is open: the font menu, or "Other…"'s name entry. */
export type TerminalFontMenu = 'list' | 'name' | null;

export interface TerminalFontSettingsProps {
  /** Controlled so the Settings dialog's Escape closes it before the dialog
   *  (as `ShellPicker`). */
  menu: TerminalFontMenu;
  onMenuChange: (menu: TerminalFontMenu) => void;
}

/**
 * Settings → General: the terminals' font family and size, showing the host's
 * editor font until one is chosen. Choosing the host's own font or size, or
 * clearing the size, follows the host again. The family menu offers the known
 * monospace fonts this machine has, each in itself, and "Other…", a popup that
 * takes any name and says how to find one. A typed size commits on blur or
 * Enter, not per keystroke, so typing does not refit every terminal (and
 * resize its PTY) at each digit; `sizeDraft === null` shows the stored size.
 */
export function TerminalFontSettings({ menu, onMenuChange }: TerminalFontSettingsProps) {
  const setting = useSyncExternalStore(subscribeToTerminalFontSetting, getTerminalFontSetting);
  const [nameDraft, setNameDraft] = useState('');
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);
  const host = getHostTerminalFont();
  // What the host's stack lands on here, not its first name: 'SF Mono' leads
  // the default stack but only Apple's own apps can always use it.
  const hostFamily = useMemo(
    () => splitFontFamilies(host.family).find(isFontInstalled) ?? 'monospace',
    [host.family],
  );
  const current = setting.family ?? hostFamily;
  const families = useMemo(
    () => [...new Set([hostFamily, ...installedMonospaceFonts(), current])],
    [hostFamily, current],
  );
  const size = setting.size ?? host.size;

  const rootRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => onMenuChange(null), [onMenuChange]);
  useCloseOnOutsideAndEscape(menu !== null, rootRef, closeMenu);
  const { setTriggerEl, setMenuEl, menuStyle } = useAnchoredMenu(
    menu !== null,
    menu === 'name' ? NAME_POPUP_WIDTH_PX : MENU_WIDTH_PX,
  );

  const chooseFamily = (family: string) => {
    const name = family.trim();
    if (name) updateTerminalFontSetting({ family: name === hostFamily ? null : name });
  };
  const commitName = () => {
    if (!nameDraft.trim()) return;
    chooseFamily(nameDraft);
    onMenuChange(null);
  };
  const chooseSize = (px: number) => updateTerminalFontSetting({ size: px === host.size ? null : px });
  const commitSize = () => {
    if (sizeDraft !== null) {
      const px = Number(sizeDraft);
      // Empty follows the host; anything else non-positive snaps back.
      if (sizeDraft === '') updateTerminalFontSetting({ size: null });
      else if (Number.isFinite(px) && px > 0) chooseSize(px);
    }
    setSizeDraft(null);
  };
  const stepSize = (delta: number) => {
    setSizeDraft(null);
    chooseSize(size + delta);
  };

  const name = nameDraft.trim();
  return (
    <div className="flex flex-col gap-2 text-sm text-foreground">
      <div className="flex items-center gap-1.5">
        <span className="shrink-0">Terminal font:</span>
        <div ref={rootRef} className="relative flex min-w-0 items-center">
          <button
            ref={setTriggerEl}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu === 'list'}
            aria-label={`Terminal font: ${current}`}
            onClick={() => onMenuChange(menu ? null : 'list')}
            className={`group/font ${themePreviewButton({ kind: 'trigger' })} bg-terminal-bg text-terminal-fg`}
            style={{ boxShadow: PICKER_INSET_BORDER }}
          >
            <span className="min-w-0 truncate decoration-1 underline-offset-2 group-hover/font:underline" style={inFont(current)}>
              {current}
            </span>
            <CaretDownIcon size={10} weight="bold" className="shrink-0 opacity-65" aria-hidden="true" />
          </button>
          {menu === 'list' ? (
            <PopupButtonRow
              ref={setMenuEl}
              role="menu"
              aria-label="Select terminal font"
              className={`flex-col ${OVERLAY_MAX_HEIGHT.popover}`}
              style={menuStyle}
            >
              <div className="min-h-0 flex-1 overflow-y-auto py-1">
                {families.map((family) => (
                  <button
                    key={family}
                    type="button"
                    role="menuitemradio"
                    aria-checked={family === current}
                    className={POPUP_MENU_ITEM_CLASS}
                    onClick={() => {
                      onMenuChange(null);
                      chooseFamily(family);
                    }}
                  >
                    <span className="flex w-3.5 shrink-0 items-center justify-center">
                      {family === current ? <CheckIcon size={12} weight="bold" /> : null}
                    </span>
                    <span className="min-w-0 truncate" style={inFont(family)}>{family}</span>
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  className={POPUP_MENU_ITEM_CLASS}
                  onClick={() => {
                    // A name typed here before comes back for editing.
                    setNameDraft(setting.family && !installedMonospaceFonts().includes(setting.family) ? setting.family : '');
                    onMenuChange('name');
                  }}
                >
                  <span className="w-3.5 shrink-0" />
                  <span>Other…</span>
                </button>
              </div>
            </PopupButtonRow>
          ) : null}
          {menu === 'name' ? (
            <div
              ref={setMenuEl}
              role="dialog"
              aria-label="Other terminal font"
              className={`${POPUP_SURFACE_CLASS} flex flex-col gap-2 p-3 text-sm`}
              style={menuStyle}
            >
              <label className="flex items-center gap-1.5">
                <span className="shrink-0">Font name:</span>
                <TextInput
                  value={nameDraft}
                  onChange={setNameDraft}
                  aria-label="Terminal font name"
                  autoFocus
                  spellCheck={false}
                  autoComplete="off"
                  className="min-w-0"
                  onKeyDown={commitOnEnter(commitName)}
                />
              </label>
              <p className="text-xs leading-relaxed text-muted">{FONT_NAME_HELP}</p>
              {name ? (
                <>
                  <div
                    data-testid="terminal-font-sample"
                    className="truncate rounded bg-terminal-bg px-2 py-1 text-terminal-fg"
                    style={{ fontFamily: `${JSON.stringify(name)}, ${host.family}` }}
                  >
                    {'The quick brown fox 0O 1lI {}'}
                  </div>
                  {!isFontInstalled(name) && (
                    <p role="status" className="text-xs text-muted">
                      Not found on this machine, so terminals would use {hostFamily}.
                    </p>
                  )}
                </>
              ) : null}
              <div className="flex justify-end gap-2">
                <button type="button" className={modalActionButton({ tone: 'secondary' })} onClick={closeMenu}>
                  Cancel
                </button>
                <button type="button" className={modalActionButton({ tone: 'primary' })} disabled={!name} onClick={commitName}>
                  Use font
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-1.5">
          <span>Terminal font size:</span>
          <NumericInput
            value={sizeDraft ?? String(size)}
            onChange={setSizeDraft}
            chars={3}
            onBlur={commitSize}
            onKeyDown={commitOnEnter(commitSize)}
          />
          <span className="text-muted">px</span>
        </label>
        <button
          type="button"
          aria-label="Smaller terminal font"
          disabled={size <= TERMINAL_FONT_SIZE_MIN}
          onClick={() => stepSize(-1)}
          className={STEPPER_BUTTON_CLASS}
        >
          <MinusIcon size={12} />
        </button>
        <button
          type="button"
          aria-label="Larger terminal font"
          disabled={size >= TERMINAL_FONT_SIZE_MAX}
          onClick={() => stepSize(1)}
          className={STEPPER_BUTTON_CLASS}
        >
          <PlusIcon size={12} />
        </button>
      </div>
    </div>
  );
}
