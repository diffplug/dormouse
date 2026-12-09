import { useCallback, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { CaretDownIcon, CheckIcon, MinusIcon, PlusIcon } from '@phosphor-icons/react';
import { clsx } from 'clsx';
import {
  menuRowKey,
  MenuRowKey,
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
import { fontStack, installedMonospaceFonts, isFontInstalled } from '../lib/installed-fonts';
import { IS_MAC, IS_WINDOWS } from '../lib/platform';
import {
  getHostTerminalFont,
  getTerminalFontSetting,
  hostFamilyName,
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

const inFont = (family: string) => ({ fontFamily: fontStack(family, 'monospace') });

/** "Other…" answers a key of its own, so it never moves with the fonts installed. */
const OTHER_KEY = '0';

/** Settings → General: the terminals' font family and size, showing the
 *  host's editor font until one is chosen. Two label-and-control pairs, as
 *  cells of the grid General lays its rows out on. */
export function TerminalFontSettings() {
  const setting = useSyncExternalStore(subscribeToTerminalFontSetting, getTerminalFontSetting);
  return (
    <>
      <span>Terminal font:</span>
      <div className="flex min-w-0">
        <FontFamilyPicker family={setting.family} />
      </div>
      <FontSizeField size={setting.size ?? getHostTerminalFont().size} />
    </>
  );
}

function FontFamilyPicker({ family }: { family: string | null }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'list' | 'name'>('list');
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useCloseOnOutsideAndEscape(open, rootRef, close);
  const { setTriggerEl, setMenuEl, menuStyle, onMenuKeyDown } = useAnchoredMenu(
    open,
    view === 'name' ? NAME_POPUP_WIDTH_PX : MENU_WIDTH_PX,
    { onClose: close },
  );
  const hostFamily = hostFamilyName();
  const current = family ?? hostFamily;
  const choose = (name: string) => {
    updateTerminalFontSetting({ family: name });
    close();
  };

  return (
    <div ref={rootRef} className="relative flex min-w-0 items-center">
      <button
        ref={setTriggerEl}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open && view === 'list'}
        aria-label={`Terminal font: ${current}`}
        onClick={() => {
          setView('list');
          setOpen(!open);
        }}
        className={`group/font ${themePreviewButton({ kind: 'trigger' })} bg-terminal-bg text-terminal-fg`}
        style={{ boxShadow: PICKER_INSET_BORDER }}
      >
        <span className="min-w-0 truncate decoration-1 underline-offset-2 group-hover/font:underline" style={inFont(current)}>
          {current}
        </span>
        <CaretDownIcon size={10} weight="bold" className="shrink-0 opacity-65" aria-hidden="true" />
      </button>
      {open && view === 'list' ? (
        <PopupButtonRow
          ref={setMenuEl}
          role="menu"
          aria-label="Select terminal font"
          className={`flex-col ${OVERLAY_MAX_HEIGHT.popover}`}
          style={menuStyle}
          onKeyDown={onMenuKeyDown}
        >
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {[...new Set([hostFamily, ...installedMonospaceFonts(), current])].map((name, index) => (
              <button
                key={name}
                type="button"
                role="menuitemradio"
                aria-checked={name === current}
                aria-keyshortcuts={menuRowKey(index)}
                className={POPUP_MENU_ITEM_CLASS}
                onClick={() => choose(name)}
              >
                <span className="flex w-3.5 shrink-0 items-center justify-center">
                  {name === current ? <CheckIcon size={12} weight="bold" /> : null}
                </span>
                <span className="min-w-0 truncate" style={inFont(name)}>{name}</span>
                <MenuRowKey k={menuRowKey(index)} />
              </button>
            ))}
            <button
              type="button"
              role="menuitem"
              aria-keyshortcuts={OTHER_KEY}
              className={POPUP_MENU_ITEM_CLASS}
              onClick={() => setView('name')}
            >
              <span className="w-3.5 shrink-0" />
              <span>Other…</span>
              <MenuRowKey k={OTHER_KEY} />
            </button>
          </div>
        </PopupButtonRow>
      ) : null}
      {open && view === 'name' ? (
        <FontNamePopup
          ref={setMenuEl}
          style={menuStyle}
          initial={family && !installedMonospaceFonts().includes(family) ? family : ''}
          hostFamily={hostFamily}
          onUse={choose}
          onCancel={close}
        />
      ) : null}
    </div>
  );
}

/** "Other…": any family name, with how to find one on this platform, a sample,
 *  and a warning when this machine lacks it. */
function FontNamePopup({ ref, style, initial, hostFamily, onUse, onCancel }: {
  ref: (element: HTMLElement | null) => void;
  style: React.CSSProperties;
  initial: string;
  hostFamily: string;
  onUse: (name: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const name = draft.trim();
  const use = () => {
    if (name) onUse(name);
  };
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Other terminal font"
      className={`${POPUP_SURFACE_CLASS} flex flex-col gap-2 p-3 text-sm`}
      style={style}
    >
      <label className="flex items-center gap-1.5">
        <span className="shrink-0">Font name:</span>
        <TextInput
          value={draft}
          onChange={setDraft}
          aria-label="Terminal font name"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          className="min-w-0"
          onKeyDown={commitOnEnter(use)}
        />
      </label>
      <p className="text-xs leading-relaxed text-muted">{FONT_NAME_HELP}</p>
      {name ? (
        <>
          <div
            className="truncate rounded bg-terminal-bg px-2 py-1 text-terminal-fg"
            style={{ fontFamily: fontStack(name, getHostTerminalFont().family) }}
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
        <button type="button" className={modalActionButton({ tone: 'secondary' })} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className={modalActionButton({ tone: 'primary' })} disabled={!name} onClick={use}>
          Use font
        </button>
      </div>
    </div>
  );
}

/** A typed size commits on blur or Enter, not per keystroke, so typing does
 *  not refit every terminal (and resize its PTY) at each digit; empty follows
 *  the host and anything else non-positive snaps back. */
function FontSizeField({ size }: { size: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const px = Number(draft);
    if (draft === '') updateTerminalFontSetting({ size: null });
    else if (draft !== null && Number.isFinite(px) && px > 0) updateTerminalFontSetting({ size: px });
    setDraft(null);
  };
  const step = (delta: number) => {
    setDraft(null);
    updateTerminalFontSetting({ size: size + delta });
  };
  const id = useId();
  return (
    <>
      <label htmlFor={id}>Terminal font size:</label>
      <div className="flex items-center gap-1.5">
        <NumericInput
          id={id}
          value={draft ?? String(size)}
          onChange={setDraft}
          chars={3}
          onBlur={commit}
          onKeyDown={commitOnEnter(commit)}
        />
        <span className="text-muted">px</span>
        <button
          type="button"
          aria-label="Smaller terminal font"
          disabled={size <= TERMINAL_FONT_SIZE_MIN}
          onClick={() => step(-1)}
          className={STEPPER_BUTTON_CLASS}
        >
          <MinusIcon size={12} />
        </button>
        <button
          type="button"
          aria-label="Larger terminal font"
          disabled={size >= TERMINAL_FONT_SIZE_MAX}
          onClick={() => step(1)}
          className={STEPPER_BUTTON_CLASS}
        >
          <PlusIcon size={12} />
        </button>
      </div>
    </>
  );
}
