import { useCallback, useRef, useState } from 'react';
import { CaretDownIcon } from '@phosphor-icons/react';
import type { DormouseTheme } from '../lib/themes';
import {
  applyTheme,
  getAllThemes,
  getAppliedThemeSnapshot,
  getBundledThemes,
  removeInstalledTheme,
  restoreActiveTheme,
  setActiveThemeId,
} from '../lib/themes';
import { ThemeDebuggerDialog } from './ThemeDebugger';
import { ThemeList } from './theme-picker/ThemeList';
import { getThemePreview, ThemePreview } from './theme-picker/ThemePreview';
import { ThemeStoreDialog } from './theme-picker/ThemeStoreDialog';
import { useAnchoredMenu, useCloseOnOutsideAndEscape } from './use-anchored-menu';
import { OVERLAY_MAX_HEIGHT, POPUP_SURFACE_CLASS, themePreviewButton } from './design';
import { useBrowserLayoutEffect } from '../lib/use-browser-layout-effect';

/**
 * `compact` is the free-floating trigger for a page with no baseboard and
 * therefore no Settings dialog.
 * `row` names the active theme, for a row in the Settings dialog, where every
 * host with a baseboard sets its theme (docs/specs/theme.md).
 * `list` is every theme at once with no trigger, for the mobile Settings page.
 */
export type ThemePickerVariant = 'compact' | 'row' | 'list';

/** Which way `compact` opens its menu. Ignored by `row`, which
 *  anchors off its measured trigger rect instead. */
export type ThemePickerMenuSide = 'below' | 'above';

export interface ThemePickerProps {
  variant: ThemePickerVariant;
  /** Controlled dropdown state. Omit both for the uncontrolled default; the
   *  Settings dialog controls them so its `onEscape` can close the menu before
   *  the dialog itself (`ModalFrame`'s capture-phase Escape handler would
   *  otherwise swallow the key before the picker ever sees it). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Default `below`. A `compact` trigger pinned to the bottom of the viewport
   *  needs `above`, or its menu opens off-screen. */
  menuSide?: ThemePickerMenuSide;
  /**
   * The user chose a theme from this picker.
   *
   * Fires on every selection, including re-selecting the active one — unlike
   * `subscribeToActiveTheme`, which reports a changed id. A caller asking
   * "has this person picked a theme yet" needs the choice, not the change:
   * `restoreActiveTheme` persists an id of its own, so storage cannot answer
   * it (docs/specs/theme.md).
   */
  onPick?: (theme: DormouseTheme) => void;
  /**
   * Offer "Install theme from OpenVSX", which fetches open-vsx.org from the
   * page. Only the website passes it: no network policy governs that fetch,
   * and Standalone's content policy blocks it.
   */
  offerStore?: boolean;
  /** Default true. Offer "Debug current theme" below the list. */
  offerDebugger?: boolean;
  /** Default true. False (the one-time page, which keeps nothing) offers
   *  bundled themes only and holds a pick for this page alone. */
  persist?: boolean;
}


/** Menu width, applied inline by `useAnchoredMenu` for both variants. */
const MENU_WIDTH_PX = 280;

export function ThemePicker({
  variant,
  open: controlledOpen,
  onOpenChange,
  menuSide = 'below',
  onPick,
  offerStore = false,
  offerDebugger = true,
  persist = true,
}: ThemePickerProps) {
  // The server and first client render must agree. Installed themes and the
  // active id come from browser storage, so reading either here leaves React
  // with an attribute mismatch it deliberately will not patch during hydration.
  // `getBundledThemes` is the same module array every call, so both initializers
  // are stable without a ref to latch them.
  const [themes, setThemes] = useState(getBundledThemes);
  const [activeId, setActiveId] = useState(() => themes[0]?.id ?? '');
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [storeOpen, setStoreOpen] = useState(false);
  const [debuggerOpen, setDebuggerOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  const isRow = variant === 'row';
  // `themes` is seeded from the non-empty bundled array and only ever grows,
  // so a picker always has an active theme to preview.
  const activeTheme = themes.find((theme) => theme.id === activeId) ?? themes[0]!;
  const preview = getThemePreview(activeTheme);

  // `compact` stays absolute to its trigger: a fixed descendant of the docs'
  // sticky mobile bar is offset by that containing block in Chromium.
  const { setTriggerEl, setMenuEl, menuStyle } = useAnchoredMenu(
    open,
    MENU_WIDTH_PX,
    isRow ? undefined : { side: menuSide, align: 'end', strategy: 'absolute' },
  );

  const closeDropdown = useCallback(() => setOpen(false), [setOpen]);
  useCloseOnOutsideAndEscape(open, rootRef, closeDropdown);

  const refreshThemes = useCallback(() => {
    if (!persist) {
      const applied = getAppliedThemeSnapshot()?.theme.id;
      if (applied) setActiveId(applied);
      return;
    }
    setThemes(getAllThemes());
    const theme = restoreActiveTheme();
    if (theme) setActiveId(theme.id);
  }, [persist]);

  // Hosts restore the visible body theme at boot. The picker separately
  // reconciles its stored rows and selected value after hydration so its first
  // markup stays deterministic without leaving its label or swatch stale.
  useBrowserLayoutEffect(refreshThemes, [refreshThemes]);

  const selectTheme = (id: string) => {
    const theme = themes.find((candidate) => candidate.id === id);
    if (!theme) return;
    if (persist) setActiveThemeId(id);
    setActiveId(id);
    applyTheme(theme);
    setOpen(false);
    onPick?.(theme);
  };

  const deleteTheme = (theme: DormouseTheme) => {
    if (theme.origin.kind !== 'installed') return;
    removeInstalledTheme(theme.id);
    // Re-resolves the active theme through the host default, which is what
    // uninstalling the *active* theme needs; a no-op re-apply otherwise.
    refreshThemes();
  };

  if (variant === 'list') {
    return (
      <div role="menu" aria-label="Select theme" className="flex overflow-hidden rounded">
        <ThemeList themes={themes} activeId={activeId} onSelect={selectTheme} onUninstall={deleteTheme} />
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative flex min-w-0 items-center">
      <button
        ref={setTriggerEl}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Theme: ${activeTheme.label}`}
        onClick={() => setOpen(!open)}
        // The compact trigger stands alone on a touch surface, so it takes the
        // 44px minimum on every pointer, not only a coarse one.
        className={`group/theme-preview ${themePreviewButton({ kind: 'trigger' })} ${isRow ? '' : 'min-h-11 min-w-11'}`}
        style={preview.style}
      >
        <ThemePreview colors={preview.swatch} label={isRow ? activeTheme.label : 'Theme'} />
        <CaretDownIcon size={10} weight="bold" className="shrink-0 opacity-65" aria-hidden="true" />
      </button>

      {/* `OVERLAY_MAX_HEIGHT.popover` is the cap for the frame before the
          trigger has been measured; `menuStyle` narrows it to the space
          actually left beside the trigger from then on. */}
      {open ? (
        <div
          ref={setMenuEl}
          role="menu"
          aria-label="Select theme"
          className={`${POPUP_SURFACE_CLASS} flex flex-col overflow-hidden ${OVERLAY_MAX_HEIGHT.popover}`}
          style={menuStyle}
        >
          <ThemeList
            className="max-h-80"
            themes={themes}
            activeId={activeId}
            onSelect={selectTheme}
            onUninstall={deleteTheme}
          />

          <div className="shrink-0 border-t border-border p-1 empty:hidden">
            {offerDebugger ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setDebuggerOpen(true);
                }}
                className="w-full rounded px-3 py-1.5 text-left text-sm font-medium text-foreground transition-opacity hover:opacity-85"
              >
                Debug current theme
              </button>
            ) : null}
            {offerStore ? (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setStoreOpen(true);
                }}
                className="w-full rounded px-3 py-1.5 text-left text-sm font-medium text-link transition-opacity hover:opacity-85"
              >
                Install theme from OpenVSX
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {storeOpen ? (
        <ThemeStoreDialog onClose={() => setStoreOpen(false)} onThemesChanged={refreshThemes} />
      ) : null}
      {debuggerOpen ? <ThemeDebuggerDialog onClose={() => setDebuggerOpen(false)} /> : null}
    </div>
  );
}
