import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { CaretDownIcon, CheckIcon } from '@phosphor-icons/react';
import {
  NumericInput,
  OVERLAY_MAX_HEIGHT,
  PICKER_INSET_BORDER,
  POPUP_MENU_ITEM_CLASS,
  PopupButtonRow,
  TextInput,
  themePreviewButton,
} from './design';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';
import { isComposingKey } from '../lib/dom';
import { installedMonospaceFonts, isFontInstalled, splitFontFamilies } from '../lib/installed-fonts';
import {
  getHostTerminalFont,
  getTerminalFontSetting,
  subscribeToTerminalFontSetting,
  updateTerminalFontSetting,
} from '../lib/terminal-font-settings';

const MENU_WIDTH_PX = 240;

const commitOnEnter = (commit: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Enter' || isComposingKey(event.nativeEvent)) return;
  event.preventDefault();
  commit();
};

const inFont = (family: string) => ({ fontFamily: `${JSON.stringify(family)}, monospace` });

export interface TerminalFontSettingsProps {
  /** The family menu, controlled so the Settings dialog's Escape closes it
   *  before the dialog (as `ShellPicker`). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Settings → General: the terminals' font family and size, showing the host's
 * editor font until one is chosen. Choosing the host's own font or size, or
 * clearing the size, follows the host again. The family menu offers the known
 * monospace fonts this machine has, each in itself, and "Other…" to type any
 * name. Typed values commit on blur or Enter, not per keystroke, so typing
 * does not refit every terminal (and resize its PTY) at each letter;
 * `sizeDraft === null` shows the stored size, `familyDraft === null` the menu.
 */
export function TerminalFontSettings({ open, onOpenChange }: TerminalFontSettingsProps) {
  const setting = useSyncExternalStore(subscribeToTerminalFontSetting, getTerminalFontSetting);
  const [familyDraft, setFamilyDraft] = useState<string | null>(null);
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

  const rootRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback(() => onOpenChange(false), [onOpenChange]);
  useCloseOnOutsideAndEscape(open, rootRef, closeMenu);
  const { setTriggerEl, setMenuEl, menuStyle } = useAnchoredMenu(open, MENU_WIDTH_PX);

  const chooseFamily = (family: string) => {
    const name = family.trim();
    if (name) updateTerminalFontSetting({ family: name === hostFamily ? null : name });
  };
  const commitFamily = () => {
    if (familyDraft !== null) chooseFamily(familyDraft);
    setFamilyDraft(null);
  };
  const commitSize = () => {
    if (sizeDraft !== null) {
      const px = Number(sizeDraft);
      // Empty or the host's size follows the host; anything else non-positive snaps back.
      if (sizeDraft === '' || px === host.size) updateTerminalFontSetting({ size: null });
      else if (Number.isFinite(px) && px > 0) updateTerminalFontSetting({ size: px });
    }
    setSizeDraft(null);
  };

  return (
    <div className="flex flex-col gap-2 text-sm text-foreground">
      <div className="flex items-center gap-1.5">
        <span className="shrink-0">Terminal font:</span>
        {familyDraft !== null ? (
          <TextInput
            value={familyDraft}
            onChange={setFamilyDraft}
            aria-label="Terminal font name"
            placeholder="Font name"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            style={{ width: '18rem' }}
            className="min-w-0"
            onBlur={commitFamily}
            onKeyDown={commitOnEnter(commitFamily)}
          />
        ) : (
          <div ref={rootRef} className="relative flex min-w-0 items-center">
            <button
              ref={setTriggerEl}
              type="button"
              aria-haspopup="menu"
              aria-expanded={open}
              aria-label={`Terminal font: ${current}`}
              onClick={() => onOpenChange(!open)}
              className={`group/font ${themePreviewButton({ kind: 'trigger' })} bg-terminal-bg text-terminal-fg`}
              style={{ boxShadow: PICKER_INSET_BORDER }}
            >
              <span className="min-w-0 truncate decoration-1 underline-offset-2 group-hover/font:underline" style={inFont(current)}>
                {current}
              </span>
              <CaretDownIcon size={10} weight="bold" className="shrink-0 opacity-65" aria-hidden="true" />
            </button>
            {open ? (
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
                        onOpenChange(false);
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
                      onOpenChange(false);
                      setFamilyDraft('');
                    }}
                  >
                    <span className="w-3.5 shrink-0" />
                    <span>Other…</span>
                  </button>
                </div>
              </PopupButtonRow>
            ) : null}
          </div>
        )}
      </div>
      <label className="flex items-center gap-1.5">
        <span>Terminal font size:</span>
        <NumericInput
          value={sizeDraft ?? String(setting.size ?? host.size)}
          onChange={setSizeDraft}
          chars={3}
          onBlur={commitSize}
          onKeyDown={commitOnEnter(commitSize)}
        />
        <span className="text-muted">px</span>
      </label>
    </div>
  );
}
