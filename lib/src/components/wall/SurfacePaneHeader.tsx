import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';
import { POPOVER_FOCUSABLE_SELECTOR, usePopoverFocusTrap } from '../use-popover-focus-trap';
import { useDismissOverlay } from './use-dismiss-overlay';
import { useHeaderTier } from './use-header-tier';
import { useSurfaceVisibility } from './use-surface-visibility';
import { clampOverlayPosition, OVERLAY_VIEWPORT_MARGIN_PX } from '../../lib/ui-geometry';
import {
  DotsThreeIcon,
  ArrowClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  PlusIcon,
} from '@phosphor-icons/react';
import { HeaderActionButton } from '../HeaderActionButton';
import { chromeButton, OVERLAY_MAX_HEIGHT, paneHeader, POPUP_SURFACE_CLASS } from '../design';
import { MinimizeKillButtons, PaneActionGroup, SplitButtons } from './PaneActionButtons';
import {
  useAgentBrowserChromeSnapshot,
  useAgentBrowserScreenController,
  useAgentBrowserDisplayMode,
} from './agent-browser-screen';
import { dispatchTabChord, runTabCommand } from './browser-tabs';
import { isBlankUrl } from '../../lib/platform/browser-automation';
import { BrowserDisplayButton } from './BrowserDisplayIcon';
import { InlineEditInput } from './InlineEditInput';
import type { PaneProps } from './pane-props';
import { browserSurfaceUrl, loopbackPort, pathDisplay } from './browser-url';
import { AnchoredWarning } from './AnchoredWarning';
import { triggerDevServerRescan, useDevServerMatch } from './agent-browser-ports';
import {
  ModeContext,
  SelectedIdContext,
  TerminalContextContext,
  WallActionsContext,
  WindowFocusedContext,
  ZoomedIdContext,
  useDialogKeyboardOwner,
} from './wall-context';

/** What the browser chrome shows inline at a header width (`docs/specs/layout.md`
 *  → "Pane header responsive sizing"). Below `minimal` the chrome moves into the
 *  popover, where it renders at `full`. A Tool has its own header,
 *  `ToolPaneHeader`. */
type BrowserInlineTier = 'full' | 'compact' | 'minimal';
type BrowserHeaderTier = BrowserInlineTier | 'overflow' | 'tiny';
// Border-box widths; `docs/specs/layout.rationale.md` derives each boundary.
const browserHeaderTier = (width: number): BrowserHeaderTier =>
  width >= 420 ? 'full' : width >= 360 ? 'compact' : width >= 180 ? 'minimal' : width >= 94 ? 'overflow' : 'tiny';

export function SurfacePaneHeader({ id, title, parked }: PaneProps) {
  const visible = useSurfaceVisibility(parked);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const mode = useContext(ModeContext);
  const selectedId = useContext(SelectedIdContext);
  const windowFocused = useContext(WindowFocusedContext);
  const zoomed = useContext(ZoomedIdContext) === id;
  const actions = useContext(WallActionsContext);
  const context = useContext(TerminalContextContext);
  const isActiveHeader = mode === 'passthrough' && selectedId === id && windowFocused;

  // Presence of a screen controller for this pane is exactly what marks it a
  // browser surface — both renderers register one, terminals never do, so the
  // whole browser chrome (nav + URL + connection) is strictly scoped to it.
  const screen = useAgentBrowserScreenController(id);
  const displayMode = useAgentBrowserDisplayMode(screen);
  const chrome = useAgentBrowserChromeSnapshot(screen);
  // Dev-server connection: when the active tab is loopback, correlate its port
  // to the Dormouse terminal pane serving it (resolved Wall-side). Hooks run
  // unconditionally; a non-loopback/no-screen surface just yields null.
  const port = chrome ? loopbackPort(chrome.url) : null;
  const devServer = useDevServerMatch(port);

  // With a dev-server chip in front, the chip already shows host:port, so the
  // URL collapses to just the path; otherwise it's the full host+path.
  const urlText = chrome ? (devServer ? pathDisplay(chrome.url) : chrome.displayUrl) : '';

  // Clicking the URL opens an inline editor (like renaming a terminal tab) to
  // navigate elsewhere. While it's open we flag dialog-keyboard so the Wall's
  // keyboard handler stands down (the panel's own key-forwarder skips editable
  // targets); the editor closes itself when the surface stops being a browser.
  const [editingUrl, setEditingUrl] = useState(false);
  // What the editor opens on: the page's URL, or nothing for a new tab, whose
  // page the provider may not have shown yet.
  const [urlSeed, setUrlSeed] = useState('');
  const editUrl = useCallback((seed: string) => {
    setUrlSeed(isBlankUrl(seed) ? '' : seed);
    setEditingUrl(true);
  }, []);
  useDialogKeyboardOwner(editingUrl);
  useEffect(() => {
    if (!screen && editingUrl) setEditingUrl(false);
  }, [screen, editingUrl]);

  // Every renderer shows http(s) only — the iframe sink and both provider
  // hosts refuse anything else — so another scheme is refused here, visibly.
  const [urlRefusal, setUrlRefusal] = useState<{ rect: DOMRect; value: string } | null>(null);
  const closeUrlRefusal = useCallback(() => setUrlRefusal(null), []);
  const submitUrl = (value: string, el: HTMLInputElement) => {
    const url = browserSurfaceUrl(value);
    if (url) screen?.chromeActions.navigate(url);
    else if (value.trim()) setUrlRefusal({ rect: el.getBoundingClientRect(), value: value.trim() });
    setEditingUrl(false);
  };

  // Below the `minimal` tier the chrome lives in a popover behind one trigger;
  // resizing or a hidden Surface closes it, the latter without pulling focus
  // back to a trigger nobody can see. `closeMenu` stays identity-stable
  // (reading `visibleRef`) so the popover's listeners subscribe once.
  const headerRef = useRef<HTMLDivElement>(null);
  const overflowRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = useCallback((restoreFocus = true) => {
    setMenuOpen(false);
    setEditingUrl(false);
    if (restoreFocus && visibleRef.current) overflowRef.current?.focus();
  }, []);
  const tier = useHeaderTier(headerRef, browserHeaderTier, { onResize: () => setMenuOpen(false) });
  const inline: BrowserInlineTier | null = tier === 'overflow' || tier === 'tiny' ? null : tier;
  // The URL editor lives inline or in the popover; with neither mounted it
  // ends, or `editingUrl` would hold its keyboard lease with no editor.
  useEffect(() => {
    if (inline === null && !menuOpen) setEditingUrl(false);
  }, [inline, menuOpen]);
  // Zoom stays in the header at every width, so only its two companions move;
  // a focused one hands focus to the trigger as it goes.
  const inlineMinimizeKill = tier !== 'tiny';
  const minimizeKillFocused = useRef(false);
  useLayoutEffect(() => {
    if (!inlineMinimizeKill && minimizeKillFocused.current) closeMenu();
    minimizeKillFocused.current = false;
  }, [inlineMinimizeKill, closeMenu]);
  const popoverOpen = visible && inline === null && menuOpen;
  const overflowLabel = 'Browser controls';
  useEffect(() => {
    if (!visible) closeMenu(false);
  }, [visible, closeMenu]);

  // A new tab hands the keyboard to an empty URL editor, in the popover when
  // the chrome is collapsed.
  const collapsed = inline === null;
  useEffect(() => {
    if (!screen) return;
    const open = () => {
      if (collapsed) setMenuOpen(true);
      editUrl('');
    };
    screen.urlEditor = open;
    return () => {
      if (screen.urlEditor === open) screen.urlEditor = null;
    };
  }, [screen, collapsed, editUrl]);

  const renderBrowserControls = (placement: BrowserInlineTier | 'popover') => {
    return (
      <>
        {screen && displayMode && chrome ? (
          <>
            {/* Render/screen chip → far left, out of the way of the nav controls.
                The glyph reflects reality — frame = embed, and robot +
                presentation = agent-visible browser. */}
            <BrowserDisplayButton mode={displayMode} onOpen={screen.actions.setRenderMode ? () => screen.actions.openModal() : undefined} />

            {/* Back / forward / refresh — native agent-browser commands; always
                enabled (no canGoBack/Forward in the stream). Collapse before the
                URL but after the splits. */}
            {placement !== 'minimal' && <div className="flex shrink-0 items-center gap-0.5">
              <HeaderActionButton
                className="flex h-5 min-w-5 items-center justify-center rounded transition-colors hover:bg-current/10"
                onClick={(e) => { e.stopPropagation(); screen.chromeActions.back(); }}
                ariaLabel="Back"
                tooltip="Back"
              ><ArrowLeftIcon size={14} /></HeaderActionButton>
              <HeaderActionButton
                className="flex h-5 min-w-5 items-center justify-center rounded transition-colors hover:bg-current/10"
                onClick={(e) => { e.stopPropagation(); screen.chromeActions.forward(); }}
                ariaLabel="Forward"
                tooltip="Forward"
              ><ArrowRightIcon size={14} /></HeaderActionButton>
              <HeaderActionButton
                className="flex h-5 min-w-5 items-center justify-center rounded transition-colors hover:bg-current/10"
                onClick={(e) => { e.stopPropagation(); screen.chromeActions.reload(); triggerDevServerRescan(); }}
                ariaLabel="Reload"
                tooltip="Reload"
              ><ArrowClockwiseIcon size={14} /></HeaderActionButton>
              {screen.tabs?.open && <HeaderActionButton
                className="flex h-5 min-w-5 items-center justify-center rounded transition-colors hover:bg-current/10"
                onClick={(e) => { e.stopPropagation(); runTabCommand(id, 'open'); }}
                ariaLabel="New tab"
                tooltip="New tab"
              ><PlusIcon size={14} /></HeaderActionButton>}
            </div>}

            {/* --key indicator for non-default keys only — the key name inline,
                small + quiet (hover reveals `--key <name>`), never a prefix on the
                persisted title. Raw --session surfaces show none. */}
            {chrome.key && chrome.key !== 'default' && (
              <span
                className="min-w-0 max-w-16 truncate text-xs text-current/70"
                title={`--key ${chrome.key}`}
              >{chrome.key}</span>
            )}

            {editingUrl ? (
              /* Inline URL editor (like renaming a terminal tab): pre-filled with
                 the full URL + all selected, Enter navigates, Escape/blur cancels
                 (browser-omnibox style). Fills the URL+chip+spacer span. */
              <InlineEditInput
                data-url-input-for={id}
                className="min-w-0 flex-1 border-none bg-transparent p-0 font-medium text-inherit outline-none"
                initialValue={urlSeed}
                blurAction="cancel"
                onSubmit={submitUrl}
                onCancel={() => setEditingUrl(false)}
              />
            ) : (
              <>
                {/* Dev-server connection chip — in front of the URL when the port
                    maps to a single pane; click focuses that terminal. The full
                    label shows by default (no fixed cap); it truncates only once
                    the URL path, whose flex basis is zero, has none left.
                    Absent ⇒ no chip + full host+path. */}
                {devServer && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); actions.onFocusPane(devServer.paneId); }}
                    aria-label={`Focus ${devServer.label} — serves this localhost port`}
                    title={`localhost served by ${devServer.label}${port != null ? ` (:${port})` : ''} — click to focus`}
                    className="flex h-5 min-w-0 items-center gap-1 rounded px-1.5 text-xs transition-colors hover:bg-current/10"
                  >
                    <span className="min-w-0 truncate">{devServer.label}</span>
                    {port != null && <span className="min-w-0 truncate text-current/70">:{port}</span>}
                  </button>
                )}

                {/* URL is the path only when a chip fronts it (domain is in the
                    chip), else the full host+path. Click to edit/navigate; HTML
                    <title> / full URL → tooltip. Inline it grows from a zero
                    basis up to its text, so it gives up all its width before the
                    chip shrinks at all. */}
                <span
                  className={clsx(placement === 'popover' ? 'basis-full' : 'max-w-max grow basis-0', 'min-w-0 cursor-text truncate font-medium underline-offset-2 hover:underline')}
                  title={chrome.title ?? (chrome.url || undefined)}
                  onMouseDown={(e) => e.stopPropagation()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); editUrl(chrome.url); } }}
                  onClick={(e) => { e.stopPropagation(); editUrl(chrome.url); }}
                >{urlText || title || id}</span>

                {/* Takes the space the URL leaves, keeping the layout buttons
                    right-aligned; an auto margin, so it never competes with the
                    URL for width. */}
                {placement !== 'popover' && <div className="ml-auto" />}
              </>
            )}
          </>
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium">{title ?? id}</span>
        )}

        {(placement === 'popover' || placement === 'full') && <SplitButtons surfaceId={id} />}
      </>
    );
  };

  const minimizeKillFocus = {
    onFocus: () => { minimizeKillFocused.current = true; },
    onBlur: () => { minimizeKillFocused.current = false; },
  };
  // Preserve the 4px separation with inline chrome; collapsed controls align right.
  const paneActions = (
    <PaneActionGroup
      surfaceId={id} zoomed={zoomed} activeHeader={isActiveHeader}
      className={inline ? 'ml-1' : 'ml-auto'}
      showMinimizeKill={inlineMinimizeKill}
      beforeAct={closeMenu}
      minimizeKillFocus={minimizeKillFocus}
    />
  );

  return (
    <div
      ref={headerRef}
      data-pane-header-for={id}
      className={paneHeader({ state: isActiveHeader ? 'active' : 'inactive', class: inline ? undefined : 'gap-0.5 px-1' })}
      onMouseDown={() => actions.onClickPanel(id)}
      // A tab chord in the URL editor or the portaled popover, which the body
      // never hears; cancelled, so macOS's menu skips it. Captured, as the
      // editor stops its keys; a screencast's window listener has already run
      // one aimed at the rest of the header.
      onKeyDownCapture={(e) => {
        if (e.defaultPrevented || !dispatchTabChord(id, e)) return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onContextMenu={(e) => {
        // The whole header opens the browser context, as `?` does; the URL editor keeps
        // its own menu, and the portaled controls popover is not the header.
        if (!headerRef.current?.contains(e.target as Node) || (e.target as HTMLElement).closest('input')) return;
        e.preventDefault();
        e.stopPropagation();
        context.open(id, { origin: { x: e.clientX, y: e.clientY } });
      }}
    >
      {inline ? renderBrowserControls(inline) : (
        <button ref={overflowRef} type="button" aria-label={overflowLabel}
          aria-haspopup="dialog" aria-expanded={popoverOpen}
          title={overflowLabel}
          className={`${chromeButton()} shrink-0`}
          /* A press on the trigger toggles; it must not dismiss first and then reopen. */
          onPointerDown={event => event.stopPropagation()}
          onMouseDown={event => event.stopPropagation()}
          onClick={event => { event.stopPropagation(); if (menuOpen) closeMenu(); else setMenuOpen(true); }}>
          <DotsThreeIcon size={14} />
        </button>
      )}
      {paneActions}
      {popoverOpen && <BrowserHeaderPopover anchorRef={overflowRef} onClose={closeMenu}>
        {renderBrowserControls('popover')}
        {!inlineMinimizeKill && <MinimizeKillButtons surfaceId={id} beforeAct={closeMenu} />}
      </BrowserHeaderPopover>}
      {urlRefusal && (
        <AnchoredWarning
          data-url-refusal-for={id}
          anchorRect={urlRefusal.rect}
          title="Can’t open this address"
          message={`Browser panes open http:// and https:// pages only, not “${urlRefusal.value}”.`}
          onClose={closeUrlRefusal}
        />
      )}
    </div>
  );
}

/** Gap between the trigger's bottom edge and the popover. */
const POPOVER_GAP_PX = 4;

function BrowserHeaderPopover({ anchorRef, onClose, children }: {
  anchorRef: RefObject<HTMLElement | null>;
  onClose: (restoreFocus?: boolean) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<CSSProperties>({ position: 'fixed' });
  useDialogKeyboardOwner(true);
  usePopoverFocusTrap(ref, onClose);
  useDismissOverlay(onClose, ref);
  useLayoutEffect(() => {
    const element = ref.current!;
    const positionPopover = () => {
      const anchor = anchorRef.current!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      setPosition(clampOverlayPosition({ left: anchor.left, top: anchor.bottom + POPOVER_GAP_PX, width: rect.width, height: rect.height }));
    };
    positionPopover();
    const observer = new ResizeObserver(positionPopover);
    observer.observe(element, { box: 'border-box' });
    // Content resizing (URL editing or connection labels) changes only
    // geometry. Moving focus again would cancel the URL editor on its blur,
    // as would this first focus when the popover opens with the editor in it.
    if (!element.contains(document.activeElement)) element.querySelector<HTMLElement>(POPOVER_FOCUSABLE_SELECTOR)?.focus();
    return () => observer.disconnect();
  }, [anchorRef]);
  return createPortal(
    <div ref={ref} role="dialog" aria-label="Browser controls"
      style={{ ...position, maxWidth: `calc(100vw - ${OVERLAY_VIEWPORT_MARGIN_PX * 2}px)` }}
      className={`${POPUP_SURFACE_CLASS} ${OVERLAY_MAX_HEIGHT.popover} flex w-80 flex-wrap items-center gap-2 overflow-auto p-2 text-sm`}
      /* Presses inside survive the dismissal contract and never start a pane drag. */
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
      onClickCapture={event => {
        // Only real buttons dismiss: the URL is a `role="button"` span whose
        // click opens the editor here, inside the popover.
        if (!(event.target as Element).closest('button')) return;
        // Native clicks can drain microtasks between capture and bubble. Wait
        // a task so the action runs before its target unmounts; a new modal
        // keeps any focus it acquired in the action handler.
        setTimeout(() => {
          const focusStillOurs = document.activeElement === document.body || !!ref.current?.contains(document.activeElement);
          onClose(focusStillOurs);
        }, 0);
      }}>
      {children}
    </div>, document.body,
  );
}
