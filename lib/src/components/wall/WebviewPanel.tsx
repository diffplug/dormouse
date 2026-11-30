/**
 * The `webview` renderer (`docs/specs/webview-pane.md`): a native view the host
 * keeps per Surface id and places over this panel's placeholder. The view is
 * not in the DOM and paints above it, so the placeholder only marks where it
 * goes and shows why it is absent.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { modalActionButton, PaneMessage, TERMINAL_BOTTOM_RADIUS_CLASS, TextInput } from '../design';
import { getPlatform } from '../../lib/platform';
import type { PaneWebviewEvent, PaneWebviewPage } from '../../lib/platform/types';
import { rectsEqual } from '../../lib/rect-tween';
import { registerSurfaceFocusHandle } from '../../lib/terminal-registry';
import { isSeenObserved } from '../../lib/surface-sight';
import { usePaneWebviewsOccluded } from '../../lib/pane-webview-occlusion';
import { setPaneWebviewFocus } from '../../lib/window-focus';
import { isComposingKey } from '../../lib/dom';
import type { PaneProps } from './pane-props';
import { usePaneChrome } from './use-pane-chrome';
import { useSurfaceSight } from './use-surface-visibility';
import { LayoutFramesContext, PaneWriteContext, PassthroughPaneIdContext, WallActionsContext } from './wall-context';
import { subscribePaneMotion } from './pane-motion';
import type { ChromeActions } from './agent-browser-screen';
import { offeredRenderModes } from './browser-automation';
import { browserSurfaceUrl, tabDisplayTitle } from './browser-url';
import { isToolParams, toolScopeFromParams } from './browser-surface';
import { NewTabPrompt, useUndrivenScreen } from './IframePanel';

/** How long a pane's rect must hold still before its page is worth a still. */
const STILL_AFTER_MOVE_MS = 300;

type Status = { kind: 'opening' } | { kind: 'open' } | { kind: 'error'; error: string };
type PageDialog = Extract<PaneWebviewEvent, { kind: 'dialog' }>;

/** What a pane says of a download its host refused. */
export const DOWNLOAD_REFUSED = {
  asker: 'This page tried to download a file.',
  dialog: { dialog: 'alert', message: 'A webview pane downloads nothing.' },
} as const;

/** The app's CSP admits no `data:` image, so a still is decoded for a canvas. */
async function decodeStill(url: string | null): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
    return await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  } catch {
    return null;
  }
}

function Still({ image }: { image: ImageBitmap }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => { ref.current!.getContext('2d')?.drawImage(image, 0, 0); }, [image]);
  return (
    <canvas
      ref={ref}
      width={image.width}
      height={image.height}
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full object-cover object-left-top"
    />
  );
}

export function WebviewPanel({ id, params, parked, onReady }: PaneProps & {
  /** Once a page has loaded. */
  onReady?: () => void;
}) {
  // BrowserPanel mounts this panel only on a host that has pane webviews.
  const host = getPlatform().paneWebview!;
  const actions = useContext(WallActionsContext);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const passthroughPaneId = useContext(PassthroughPaneIdContext);
  const paneWrite = useContext(PaneWriteContext);
  const paneWriteRef = useRef(paneWrite);
  paneWriteRef.current = paneWrite;
  const subscribeLayoutFrames = useContext(LayoutFramesContext);
  const elRef = useRef<HTMLDivElement>(null);
  usePaneChrome(id, elRef);

  const rawUrl = typeof params?.url === 'string' ? params.url : '';
  const url = browserSurfaceUrl(rawUrl);
  const urlRef = useRef(url);
  urlRef.current = url;
  const [status, setStatus] = useState<Status>({ kind: 'opening' });
  const statusRef = useRef(status);
  statusRef.current = status;
  // Bumped to open again after a failure.
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<{ url: string; title: string | null }>(() => ({ url: url ?? rawUrl, title: null }));
  const [pendingOpenUrl, setPendingOpenUrl] = useState<string | null>(null);
  // The page waits on its alert, confirm, or prompt until it is answered, so
  // every way out of this panel answers it: no, by default.
  const [dialog, setDialog] = useState<PageDialog | null>(null);
  const dialogRef = useRef<PageDialog | null>(null);
  // The host refuses every download, which the page shows no sign of.
  const [downloadRefused, setDownloadRefused] = useState(false);
  const answer = useCallback((accept: boolean, text?: string) => {
    if (!dialogRef.current) return;
    dialogRef.current = null;
    setDialog(null);
    host.answer(id, accept, text);
  }, [host, id]);
  useEffect(() => () => answer(false), [answer]);
  // The app document's focus parks on the placeholder, and a press on the
  // prompt's backdrop lands there too; either way it belongs in the prompt.
  const dialogFocusRef = useRef<HTMLElement | null>(null);
  const setDialogFocus = useCallback((element: HTMLElement | null) => { dialogFocusRef.current = element; }, []);
  // A URL-bar entry made while the view is opening, which the host would drop.
  const pendingNavRef = useRef<string | null>(null);
  // A still of the page the placeholder shows while the view is hidden. Hiding
  // never waits for one, so it is taken while the view is shown, as the user
  // leaves the page: before any overlay can open. It never outlives its page.
  const [still, setStill] = useState<ImageBitmap | null>(null);
  const pageUrlRef = useRef(page.url);
  const shownRef = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const takeStill = useCallback(() => {
    if (!shownRef.current) return;
    const at = pageUrlRef.current;
    void host.snapshot(id).then(decodeStill).then((image) => { if (image && pageUrlRef.current === at) setStill(image); });
  }, [host, id]);

  // Unlike the iframe's, every URL the host reports is persisted: the page
  // cannot forge it.
  const showPage = useCallback((next: PaneWebviewPage) => {
    if (!next.url) return;
    if (next.url !== pageUrlRef.current) setStill(null);
    pageUrlRef.current = next.url;
    setPage({ url: next.url, title: next.title || null });
    paneWriteRef.current.setTitle(id, tabDisplayTitle(next));
    const committed = browserSurfaceUrl(next.url);
    if (committed && committed !== urlRef.current) paneWriteRef.current.updateParams(id, { url: committed });
  }, [id]);

  // A view left with no page at all is closed, so that Reload opens a new one
  // rather than adopting it. The host reports no focus change for a view it
  // removes, so a view that held the keyboard gives it up here.
  const fail = useCallback((error: string) => {
    answer(false);
    host.close(id);
    setPaneWebviewFocus(id, false);
    setStill(null);
    setStatus({ kind: 'error', error });
  }, [host, id, answer]);
  const settle = useCallback((next: PaneWebviewPage) => {
    if (next.url || next.loading) {
      showPage(next);
      // A page nobody points at or types in still needs a still to hide behind.
      if (!next.loading) {
        takeStill();
        onReadyRef.current?.();
      }
    } else fail('Couldn’t open the page — it did not load.');
  }, [showPage, takeStill, fail]);
  // What the host last reported while the view was opening: it can be newer
  // than the page `open` answers with, and is not reported again.
  const reportedRef = useRef<PaneWebviewPage | null>(null);

  // Opens the view, or adopts the one this Surface already has: it outlives
  // the panel, and only `closeBrowserSurface` destroys it.
  const hasUrl = url !== null;
  useEffect(() => {
    if (!hasUrl) return;
    let live = true;
    reportedRef.current = null;
    setStatus({ kind: 'opening' });
    void host.open(id, urlRef.current!).then((result) => {
      if (!live) return;
      // A failed open drops the entry, which no later open should take.
      const entry = pendingNavRef.current;
      pendingNavRef.current = null;
      if (!result.ok) {
        setStatus({ kind: 'error', error: `Couldn’t open the page — ${result.error}.` });
        return;
      }
      // Read by the event listener before the next render.
      statusRef.current = { kind: 'open' };
      setStatus(statusRef.current);
      if (entry) {
        showPage(result.page);
        host.navigate(id, entry);
      } else settle(reportedRef.current ?? result.page);
    });
    return () => { live = false; };
  }, [host, id, hasUrl, attempt, showPage, settle]);

  useEffect(() => {
    const unsubscribe = host.onEvent((event) => {
      if (event.id !== id) return;
      switch (event.kind) {
        case 'page':
          if (statusRef.current.kind === 'open') settle(event);
          else reportedRef.current = event;
          break;
        case 'pointerdown': actionsRef.current.onClickPanel(id); break;
        case 'pointerleave': takeStill(); break;
        case 'leader': actionsRef.current.onFrameLeader(); break;
        case 'focus':
          setPaneWebviewFocus(id, event.focused);
          if (!event.focused) takeStill();
          break;
        case 'open-window': {
          // Its prompt hides every pane webview, so only a page on screen may raise it.
          const next = shownRef.current ? browserSurfaceUrl(event.url) : null;
          if (next) setPendingOpenUrl(next);
          break;
        }
        case 'dialog':
          // This one's hides its own view; a page off screen is answered no.
          if (shownRef.current) {
            dialogRef.current = event;
            setDialog(event);
          } else host.answer(id, false);
          break;
        case 'download-refused':
          if (shownRef.current) setDownloadRefused(true);
          break;
        case 'crashed': fail('The page crashed.'); break;
        case 'closed': fail('The page closed itself.'); break;
      }
    });
    // An unmounted panel's view is hidden, and a hidden view never holds focus.
    return () => { unsubscribe(); setPaneWebviewFocus(id, false); };
  }, [host, id, settle, takeStill, fail]);

  // Shown only while its pane is in sight and no overlay is open, following
  // the placeholder's laid-out rect. Its page's own prompt draws inside this
  // pane alone, so it hides this view and no other pane's.
  const seen = isSeenObserved(useSurfaceSight(parked, id));
  const occluded = usePaneWebviewsOccluded();
  const shown = seen && !occluded && !dialog && !downloadRefused && status.kind === 'open' && url !== null;
  shownRef.current = shown;
  // The view has the keyboard only while it is shown and its pane is the one
  // in passthrough. Selection can leave without a press in the app webview (a
  // header chip, `dor`), and nothing else would take the keyboard back.
  const keyboard = shown && passthroughPaneId === id;
  const keyboardRef = useRef(keyboard);
  keyboardRef.current = keyboard;
  // The app document's focus parks on the placeholder first, so when the
  // keyboard comes back to the app webview it lands on this pane.
  const takeKeyboard = useCallback(() => {
    elRef.current?.focus({ preventScroll: true });
    host.focus(id);
  }, [host, id]);
  useEffect(() => {
    if (!keyboard) return;
    takeKeyboard();
    return () => host.blur(id);
  }, [host, keyboard, takeKeyboard]);

  useLayoutEffect(() => {
    if (!shown) return;
    let placed: DOMRect | null = null;
    // A still taken at another size shows the page laid out for that size.
    let resettled: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      const box = elRef.current!.getBoundingClientRect();
      if (placed && rectsEqual(placed, box)) return;
      placed = box;
      host.place(id, { x: box.x, y: box.y, width: box.width, height: box.height });
      clearTimeout(resettled);
      resettled = setTimeout(takeStill, STILL_AFTER_MOVE_MS);
    };
    follow();
    const unsubscribe = subscribePaneMotion(elRef.current, follow, subscribeLayoutFrames);
    return () => {
      unsubscribe();
      clearTimeout(resettled);
      host.place(id, null);
    };
  }, [host, id, shown, takeStill, subscribeLayoutFrames]);

  useEffect(() => {
    if (status.kind !== 'open') return;
    return registerSurfaceFocusHandle(id, {
      // The Wall defers its focus calls by a frame, and one for a pane that
      // has since lost passthrough would take the keyboard from its successor.
      focus: () => { if (keyboardRef.current) takeKeyboard(); },
      blur: () => host.blur(id),
    });
  }, [host, id, status.kind, takeKeyboard]);

  // With no view to navigate, a URL-bar entry is where one opens.
  const chromeActions = useMemo<ChromeActions>(() => ({
    navigate(next) {
      answer(false);
      if (statusRef.current.kind === 'open') host.navigate(id, next);
      else if (statusRef.current.kind === 'opening' && urlRef.current !== null) pendingNavRef.current = next;
      else {
        paneWriteRef.current.updateParams(id, { url: next });
        setAttempt((n) => n + 1);
      }
    },
    back() {
      answer(false);
      if (statusRef.current.kind === 'open') host.history(id, 'back');
    },
    forward() {
      answer(false);
      if (statusRef.current.kind === 'open') host.history(id, 'forward');
    },
    reload() {
      answer(false);
      if (statusRef.current.kind === 'open') host.history(id, 'reload');
      else setAttempt((n) => n + 1);
    },
  }), [host, id, answer]);
  const isTool = isToolParams(params);
  const builtin = toolScopeFromParams(params) === 'builtin';
  const renderModes = useMemo(() => offeredRenderModes(isTool ? { builtin } : null, null), [isTool, builtin]);
  useUndrivenScreen(id, 'webview', renderModes, page.url, page.title, chromeActions);

  // A Tool announcing another port or path in the same run re-points its view
  // (`useToolServing`), which `url` alone cannot show: the view writes every
  // page it reports there.
  const announced = `${params?.toolAnnouncedPort}${params?.toolAnnouncedPath}`;
  const announcedRef = useRef(announced);
  useEffect(() => {
    if (announcedRef.current === announced) return;
    announcedRef.current = announced;
    if (urlRef.current) chromeActions.navigate(urlRef.current);
  }, [announced, chromeActions]);

  return (
    <div
      ref={elRef}
      // Focusable so the focus handle can park the app document's focus here.
      tabIndex={-1}
      className={`relative h-full w-full overflow-hidden bg-terminal-bg outline-none ${TERMINAL_BOTTOM_RADIUS_CLASS}`}
      onMouseDown={() => actions.onClickPanel(id)}
      onFocus={(e) => { if (e.target === e.currentTarget) dialogFocusRef.current?.focus(); }}
    >
      {!rawUrl ? (
        <PaneMessage className="text-muted">No URL was provided.</PaneMessage>
      ) : url === null ? (
        <PaneMessage className="text-muted" contentClassName="flex flex-col gap-2">
          <div>Can’t open this URL — a webview opens http:// and https:// pages only.</div>
          <div className="text-xs text-muted/80">Enter an http:// or https:// address in the URL bar above.</div>
        </PaneMessage>
      ) : status.kind === 'error' ? (
        <PaneMessage className="text-muted">{status.error}</PaneMessage>
      ) : still && !shown && status.kind === 'open' ? (
        <Still image={still} />
      ) : null}
      {pendingOpenUrl && seen && (
        <NewTabPrompt
          url={pendingOpenUrl}
          refusal={null}
          onOpen={() => {
            setPendingOpenUrl(null);
            actions.onOpenBrowserPane?.(id, pendingOpenUrl);
          }}
          onCancel={() => setPendingOpenUrl(null)}
        />
      )}
      {dialog && seen ? (
        <PageDialogPrompt
          asker={`${dialog.origin || 'This page'} says:`}
          dialog={dialog}
          focusTarget={passthroughPaneId === id ? setDialogFocus : undefined}
          onAnswer={answer}
        />
      ) : downloadRefused && seen && (
        <PageDialogPrompt
          {...DOWNLOAD_REFUSED}
          focusTarget={passthroughPaneId === id ? setDialogFocus : undefined}
          onAnswer={() => setDownloadRefused(false)}
        />
      )}
    </div>
  );
}

/** A page's alert, confirm, or prompt, asked in its pane. Its text is the
 *  page's: plain, attributed, and scrolling within the prompt. */
export function PageDialogPrompt({ asker, dialog, focusTarget, onAnswer }: {
  /** Who is speaking: the page's origin, or Dormouse about the page. */
  asker: string;
  dialog: Pick<PageDialog, 'dialog' | 'message' | 'text'>;
  /** Takes the element the keyboard belongs on; given only while its pane is
   *  the one in passthrough, where the keyboard was the page's already. */
  focusTarget?: (element: HTMLElement | null) => void;
  onAnswer: (accept: boolean, text?: string) => void;
}) {
  const [text, setText] = useState(dialog.text ?? '');
  const accept = () => onAnswer(true, dialog.dialog === 'prompt' ? text : undefined);
  return (
    <div
      role="alertdialog"
      aria-label={asker}
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-terminal-bg/95 px-6 py-4"
      onKeyDown={(e) => {
        if (isComposingKey(e.nativeEvent)) return;
        // A focused button answers Enter itself: on Cancel it must not accept.
        if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) accept();
        else if (e.key === 'Escape') onAnswer(false);
        else return;
        e.preventDefault();
      }}
    >
      <div className="flex min-h-0 w-full max-w-sm flex-col gap-1 text-sm">
        <div className="break-all text-muted">{asker}</div>
        <div className="min-h-0 overflow-auto whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{dialog.message}</div>
      </div>
      {dialog.dialog === 'prompt' && (
        <TextInput ref={focusTarget} value={text} onChange={setText} autoFocus={!!focusTarget} aria-label={asker} className="max-w-sm" />
      )}
      <div className="flex gap-2">
        <button type="button" ref={dialog.dialog === 'prompt' ? undefined : focusTarget} autoFocus={!!focusTarget && dialog.dialog !== 'prompt'} onClick={accept} className={modalActionButton({ tone: 'primary' })}>
          OK
        </button>
        {dialog.dialog !== 'alert' && (
          <button type="button" onClick={() => onAnswer(false)} className={modalActionButton({ tone: 'secondary' })}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
