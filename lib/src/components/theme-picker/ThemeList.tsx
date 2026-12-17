import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { XIcon } from '@phosphor-icons/react';
import type { DormouseTheme } from '../../lib/themes';
import { digitKey, MenuRowKey, themePreviewButton } from '../design';
import { useConfirmStep } from '../escape-layers';
import { ScrollFades } from '../ScrollFades';
import { getThemePreview, ThemePreview } from './ThemePreview';

/** The preview list shared by every ThemePicker placement. */
export function ThemeList({
  menu = false,
  themes,
  activeId,
  onSelect,
  onUninstall,
  className,
}: {
  /** Rows are a menu's radio items, each drawing the digit the caller's menu answers
   *  (`onMenuKeyDown`); otherwise a plain list of pressed-state buttons. */
  menu?: boolean;
  themes: DormouseTheme[];
  activeId: string;
  onSelect: (id: string) => void;
  onUninstall: (theme: DormouseTheme) => void;
  /** A height cap, past which the list scrolls. */
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);
  const [below, setBelow] = useState(false);
  const previews = themes.map((theme) => ({ theme, preview: getThemePreview(theme) }));
  const backgroundColor = previews.find(({ theme }) => theme.id === activeId)?.preview.style.backgroundColor
    ?? 'var(--color-terminal-bg)';
  // Undone only by finding the extension in Open VSX again, so the × asks
  // first, in its row. Its row then leaves, and the active theme's takes focus.
  const uninstall = useConfirmStep<string>();
  const uninstalled = useRef(false);
  useLayoutEffect(() => {
    if (!uninstalled.current) return;
    uninstalled.current = false;
    contentRef.current?.querySelector<HTMLElement>('[aria-checked="true"], [aria-pressed="true"]')?.focus();
  }, [themes]);
  // Inside a dialog its Escape reaches the step first; outside one, nothing
  // above the step may hear Escape, or Tab, which closes a menu.
  const onStepKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' && event.key !== 'Tab') return;
    event.stopPropagation();
    if (event.key === 'Tab') return;
    event.preventDefault();
    uninstall.cancel();
  };

  useLayoutEffect(() => {
    const scroll = scrollRef.current!;
    const update = () => {
      // scrollTop may be fractional (or negative during Safari overscroll),
      // while scrollHeight/clientHeight are rounded to integer CSS pixels.
      setAbove(scroll.scrollTop > 1);
      setBelow(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop > 1);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    observer.observe(contentRef.current!);
    scroll.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', update);
    };
  }, [themes]);

  return (
    <div className={`relative flex min-h-0 flex-1 flex-col ${className ?? ''}`} style={{ backgroundColor }}>
      <div ref={scrollRef} data-theme-list-scroll="" className="min-h-0 overflow-y-auto">
        {/* 8px gap and inset, so the list background reads between entries. */}
        <div ref={contentRef} className="flex flex-col gap-2 p-2">
          {previews.map(({ theme, preview }, index) => {
            const isInstalled = theme.origin.kind === 'installed';
            return (
              <div
                key={theme.id}
                className="flex items-center overflow-hidden rounded"
                // The active theme's row is ringed in its own foreground.
                style={theme.id === activeId ? { ...preview.style, boxShadow: 'inset 0 0 0 2px currentColor' } : preview.style}
              >
                <button
                  type="button"
                  role={menu ? 'menuitemradio' : undefined}
                  aria-checked={menu ? theme.id === activeId : undefined}
                  aria-pressed={menu ? undefined : theme.id === activeId}
                  aria-keyshortcuts={menu ? digitKey(index) : undefined}
                  title={theme.label}
                  onClick={() => onSelect(theme.id)}
                  className={`group/theme-preview ${themePreviewButton({ kind: 'entry' })} ${isInstalled ? 'pr-1' : 'pr-2'}`}
                  style={{ color: 'inherit' }}
                >
                  <ThemePreview colors={preview.swatch} label={theme.label} />
                  {menu && <MenuRowKey k={digitKey(index)} className="text-inherit! opacity-65" />}
                </button>
                {!isInstalled ? null : uninstall.asking === theme.id ? (
                  <span role="group" aria-label={`Uninstall ${theme.label}?`} className="flex shrink-0 text-xs" onKeyDown={onStepKeyDown}>
                    <button
                      type="button"
                      className={`${themePreviewButton({ kind: 'uninstall' })} font-semibold`}
                      style={{ color: 'inherit' }}
                      onClick={() => {
                        uninstall.done();
                        uninstalled.current = true;
                        onUninstall(theme);
                      }}
                    >
                      Uninstall
                    </button>
                    <button
                      ref={uninstall.safeRef}
                      type="button"
                      className={themePreviewButton({ kind: 'uninstall' })}
                      style={{ color: 'inherit' }}
                      onClick={uninstall.cancel}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    ref={uninstall.askRef}
                    type="button"
                    aria-label={`Uninstall ${theme.label}`}
                    title={`Uninstall ${theme.label}`}
                    // Keep a gap from selection.
                    className={themePreviewButton({ kind: 'uninstall' })}
                    style={{ color: 'inherit' }}
                    onClick={() => uninstall.ask(theme.id)}
                  >
                    <XIcon size={12} weight="bold" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <ScrollFades above={above} below={below} backgroundColor={backgroundColor} />
    </div>
  );
}
