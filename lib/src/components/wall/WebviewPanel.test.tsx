/**
 * @vitest-environment jsdom
 */
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { FakePtyAdapter, IS_MAC, setPlatform } from '../../lib/platform';
import { focusSession } from '../../lib/terminal-registry';
import { paneWebviewsOccluded, useOccludePaneWebviews } from '../../lib/pane-webview-occlusion';
import { isRealBlur } from '../../lib/window-focus';
import { setNativeFieldValue } from '../../lib/dom';
import { BrowserPanel } from './BrowserPanel';
import { browserDisplayModeFromParams } from './browser-surface';
import { getAgentBrowserScreenController } from './agent-browser-screen';
import { closeBrowserSurface } from './agent-browser-surface-controller';
import { CLOSE_TAB_CHORD, RELOAD_CHORD, runTabCommand, tabPositionChord } from './browser-tabs';
import { LayoutFramesContext, PaneWriteContext, PassthroughPaneIdContext, WallActionsContext, WorkspaceShownContext, type PaneWriteActions, type WallActions } from './wall-context';
import { installPaneWebview, stubWallActions } from './wall-test-utils';
import { forgetAllWebviewTabs } from './webview-tabs';
import { _reopenRecordsForTesting, _resetReopenStackForTesting } from '../../lib/reopen-stack';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ID = 'surface:web';
/** Its view: an untabbed Surface's is its first. */
const VIEW = `${ID}#1`;
const URL = 'https://example.com/';
const RECT = { x: 10, y: 40, width: 300, height: 200 };

let container: HTMLDivElement;
let root: Root;
let platform: FakePtyAdapter;
let pane: ReturnType<typeof installPaneWebview>;
let observers: Set<() => void>;
let layoutFrames: Set<(settled: boolean) => void>;
const subscribeLayoutFrames = (listener: (settled: boolean) => void) => {
  layoutFrames.add(listener);
  return () => layoutFrames.delete(listener);
};
let rect: typeof RECT;
let paneWrite: { updateParams: Mock<PaneWriteActions['updateParams']>; setTitle: Mock<PaneWriteActions['setTitle']> };

beforeEach(() => {
  platform = new FakePtyAdapter();
  setPlatform(platform);
  pane = installPaneWebview(platform);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  observers = new Set();
  layoutFrames = new Set();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { observers.add(this.callback); }
    disconnect() { observers.delete(this.callback); }
  });
  rect = RECT;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...rect, top: rect.y, left: rect.x, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => ({}) }));
  paneWrite = { updateParams: vi.fn<PaneWriteActions['updateParams']>(), setTitle: vi.fn<PaneWriteActions['setTitle']>() };
});

afterEach(() => {
  act(() => root.unmount());
  forgetAllWebviewTabs();
  _resetReopenStackForTesting();
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The pane may have moved: what a resize of it reports. */
function moved(): void {
  for (const callback of [...observers]) callback();
}

function Occluder() {
  useOccludePaneWebviews(true);
  return null;
}

interface Shown {
  params?: Record<string, unknown>;
  parked?: boolean;
  shown?: boolean;
  /** The pane in passthrough, if any. */
  passthrough?: string | null;
  actions?: WallActions;
  extra?: ReactNode;
}

async function show({ params = { surfaceType: 'browser', renderMode: 'webview', url: URL }, parked, shown = true, passthrough = null, actions = stubWallActions(), extra }: Shown = {}): Promise<void> {
  await act(async () => {
    root.render(
      <StrictMode>
        <WorkspaceShownContext.Provider value={shown}>
          <PassthroughPaneIdContext.Provider value={passthrough}>
            <PaneWriteContext.Provider value={paneWrite}>
              <WallActionsContext.Provider value={actions}>
                <LayoutFramesContext.Provider value={subscribeLayoutFrames}>
                  <BrowserPanel id={ID} title="example.com" params={params} parked={parked} />
                </LayoutFramesContext.Provider>
                {extra}
              </WallActionsContext.Provider>
            </PaneWriteContext.Provider>
          </PassthroughPaneIdContext.Provider>
        </WorkspaceShownContext.Provider>
      </StrictMode>,
    );
  });
}

const lastPlace = () => pane.of('place').at(-1);
const dialogEvent = (dialog: 'alert' | 'confirm' | 'prompt', text?: string) =>
  ({ id: VIEW, kind: 'dialog' as const, dialog, message: '<b>Sure?</b>', origin: 'example.com', text });
const prompt = () => container.querySelector('[role="alertdialog"]');
/** The strip's tabs by label, the active one starred; empty with one tab. */
const strip = () => [...container.querySelectorAll<HTMLElement>('[data-tab-id]')]
  .map((tab) => `${tab.querySelector('span')!.textContent}${tab.getAttribute('aria-selected') === 'true' ? '*' : ''}`);
const key = (target: Element, key: string) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });

describe('WebviewPanel', () => {
  it('renders a webview Surface with the iframe renderer on a host without pane webviews, keeping its mode', async () => {
    await show();
    expect(container.querySelector('iframe')).toBeNull();
    // StrictMode mounts twice: the second open adopts the first's view.
    expect(new Set(pane.of('open').map((call) => call.join()))).toEqual(new Set([['open', VIEW, URL].join()]));

    act(() => root.unmount());
    root = createRoot(container);
    delete platform.paneWebview;
    await show();
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe(URL);
    expect(paneWrite.updateParams.mock.calls.some(([, patch]) => 'renderMode' in patch)).toBe(false);
    // Its Door says what the pane shows, not what is stored.
    const stored = { surfaceType: 'browser', renderMode: 'webview', url: URL };
    expect(browserDisplayModeFromParams(stored)).toBe(browserDisplayModeFromParams({ ...stored, renderMode: 'iframe' }));
    installPaneWebview(platform);
    expect(browserDisplayModeFromParams(stored)).not.toBe(browserDisplayModeFromParams({ ...stored, renderMode: 'iframe' }));
  });

  it('opens or adopts the view on mount, hides it on unmount, and destroys it only through closeBrowserSurface', async () => {
    await show();
    moved();
    expect(lastPlace()).toEqual(['place', VIEW, RECT]);

    act(() => root.unmount());
    root = createRoot(container);
    expect(lastPlace()).toEqual(['place', VIEW, null]);
    expect(pane.of('close')).toEqual([]);

    await closeBrowserSurface(ID, { surfaceType: 'browser', renderMode: 'iframe', url: URL });
    expect(pane.of('close')).toEqual([]);
    await closeBrowserSurface(ID, { surfaceType: 'browser', renderMode: 'webview', url: URL });
    expect(pane.of('close')).toEqual([['close', VIEW]]);
  });

  it('places the view on its pane\'s rect as it moves, only while in sight and no overlay is open', async () => {
    await show();
    moved();
    expect(lastPlace()).toEqual(['place', VIEW, RECT]);
    const placed = pane.of('place').length;
    moved();
    expect(pane.of('place')).toHaveLength(placed);
    rect = { ...RECT, x: 50 };
    moved();
    expect(lastPlace()).toEqual(['place', VIEW, { ...RECT, x: 50 }]);

    // A layout animation moves a pane without resizing it.
    rect = { ...RECT, x: 60 };
    for (const listener of [...layoutFrames]) listener(false);
    expect(lastPlace()).toEqual(['place', VIEW, { ...RECT, x: 60 }]);
    rect = { ...RECT, x: 50 };
    moved();

    await show({ extra: <Occluder /> });
    expect(lastPlace()).toEqual(['place', VIEW, null]);
    await show();
    expect(lastPlace()).toEqual(['place', VIEW, { ...RECT, x: 50 }]);

    await show({ parked: true });
    expect(lastPlace()).toEqual(['place', VIEW, null]);
    await show();
    await show({ shown: false });
    expect(lastPlace()).toEqual(['place', VIEW, null]);
  });

  it('shows the page the host reports in the chrome and title, and persists every http(s) URL it commits', async () => {
    await show();
    act(() => pane.emit({ id: VIEW, kind: 'page', url: 'https://example.com/next', title: 'Next', canGoBack: true, canGoForward: false, loading: false }));
    expect(getAgentBrowserScreenController(ID)?.chrome()).toMatchObject({ url: 'https://example.com/next', title: 'Next' });
    expect(paneWrite.setTitle).toHaveBeenLastCalledWith(ID, 'Next');
    const persisted = expect.objectContaining({ url: 'https://example.com/next' });
    expect(paneWrite.updateParams).toHaveBeenLastCalledWith(ID, persisted);

    act(() => pane.emit({ id: VIEW, kind: 'page', url: 'about:blank', title: '', canGoBack: true, canGoForward: false, loading: false }));
    act(() => pane.emit({ id: 'surface:other#1', kind: 'page', url: 'https://other.test/', title: 'Other', canGoBack: false, canGoForward: false, loading: false }));
    expect(paneWrite.updateParams).toHaveBeenLastCalledWith(ID, persisted);
    expect(getAgentBrowserScreenController(ID)?.chrome().url).toBe('about:blank');
  });

  it('enters its pane on a press and leaves passthrough on the leader, for its own view only', async () => {
    const actions = stubWallActions();
    await show({ actions });
    act(() => pane.emit({ id: 'surface:other', kind: 'pointerdown' }));
    act(() => pane.emit({ id: 'surface:other', kind: 'leader' }));
    expect(actions.onClickPanel).not.toHaveBeenCalled();
    expect(actions.onFrameLeader).not.toHaveBeenCalled();

    act(() => pane.emit({ id: VIEW, kind: 'pointerdown' }));
    expect(actions.onClickPanel).toHaveBeenCalledExactlyOnceWith(ID);
    act(() => pane.emit({ id: VIEW, kind: 'leader' }));
    expect(actions.onFrameLeader).toHaveBeenCalledOnce();
  });

  it('opens a new-window target from a page on screen as a new active tab, without asking', async () => {
    const onOpenBrowserPane = vi.fn();
    await show({ actions: stubWallActions({ onOpenBrowserPane }) });
    moved();
    act(() => pane.emit({ id: VIEW, kind: 'open-window', url: 'javascript:alert(1)' }));
    expect(strip()).toEqual([]);

    act(() => pane.emit({ id: VIEW, kind: 'open-window', url: 'https://example.com/popup' }));
    expect(container.textContent).not.toContain('wants to open a new tab');
    expect(onOpenBrowserPane).not.toHaveBeenCalled();
    expect(strip()).toEqual(['example.com', 'example.com/popup*']);
    expect(pane.of('open').at(-1)).toEqual(['open', `${ID}#2`, 'https://example.com/popup']);
  });

  it('ignores a new-window request from a page off screen: a parked or occluded pane, or a background tab', async () => {
    await show({ parked: true });
    moved();
    act(() => pane.emit({ id: VIEW, kind: 'open-window', url: 'https://example.com/parked' }));
    await show({ extra: <Occluder /> });
    moved();
    act(() => pane.emit({ id: VIEW, kind: 'open-window', url: 'https://example.com/occluded' }));
    await show();
    expect(strip()).toEqual([]);

    moved();
    act(() => pane.emit({ id: VIEW, kind: 'open-window', url: 'https://example.com/popup' }));
    expect(strip()).toEqual(['example.com', 'example.com/popup*']);
    act(() => pane.emit({ id: VIEW, kind: 'open-window', url: 'https://example.com/background' }));
    expect(strip()).toEqual(['example.com', 'example.com/popup*']);
  });

  it('asks a page\'s dialog in its pane as the page\'s plain text, hiding the view, and answers what the user chose', async () => {
    await show({ passthrough: ID });
    moved();
    const button = (label: string) => [...prompt()!.querySelectorAll('button')].find((b) => b.textContent === label);
    act(() => pane.emit(dialogEvent('confirm')));
    expect(prompt()!.textContent).toContain('example.com says:<b>Sure?</b>');
    expect(prompt()!.querySelector('b')).toBeNull();
    // Its own view hides; another pane's is left showing.
    expect(lastPlace()).toEqual(['place', VIEW, null]);
    expect(paneWebviewsOccluded()).toBe(false);
    // Focus parked on the placeholder, by the keyboard's return or a press on
    // the backdrop, belongs in the prompt.
    act(() => prompt()!.parentElement!.focus());
    expect(document.activeElement).toBe(button('OK'));
    // Enter on a focused Cancel is that button's, never an OK.
    key(button('Cancel')!, 'Enter');
    expect(pane.of('answer')).toEqual([]);
    act(() => button('Cancel')!.click());
    expect(pane.of('answer')).toEqual([['answer', VIEW, false, undefined]]);
    expect(prompt()).toBeNull();
    expect(lastPlace()).toEqual(['place', VIEW, RECT]);

    act(() => pane.emit(dialogEvent('prompt', 'default')));
    const input = prompt()!.querySelector('input')!;
    expect(input.value).toBe('default');
    expect(document.activeElement).toBe(input);
    act(() => setNativeFieldValue(input, 'typed'));
    key(input, 'Enter');
    expect(pane.of('answer').at(-1)).toEqual(['answer', VIEW, true, 'typed']);

    act(() => pane.emit(dialogEvent('alert')));
    expect(button('Cancel')).toBeUndefined();
    key(document.activeElement!, 'Escape');
    expect(pane.of('answer').at(-1)).toEqual(['answer', VIEW, false, undefined]);
    expect(prompt()).toBeNull();
  });

  it.each([
    ['crashed', 'The page crashed.'],
    ['closed', 'The page closed itself.'],
  ] as const)('closes a view whose page %s, says so, and opens a new one on Reload', async (kind, copy) => {
    await show();
    act(() => pane.emit({ id: VIEW, kind }));
    expect(pane.of('close')).toEqual([['close', VIEW]]);
    expect(container.textContent).toContain(copy);
    const opens = pane.of('open').length;
    await act(async () => getAgentBrowserScreenController(ID)!.chromeActions.reload());
    expect(pane.of('open')).toHaveLength(opens + 1);
  });

  it('gives up the keyboard when a view that held it crashes, though the panel stays', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await show();
    act(() => pane.emit({ id: VIEW, kind: 'focus', focused: true }));
    expect(isRealBlur()).toBe(false);
    act(() => pane.emit({ id: VIEW, kind: 'crashed' }));
    expect(container.textContent).toContain('The page crashed.');
    expect(isRealBlur()).toBe(true);
  });

  it('says so when the host refuses a page\'s download, only for a page on screen', async () => {
    await show({ parked: true });
    act(() => pane.emit({ id: VIEW, kind: 'download-refused' }));
    await show();
    expect(prompt()).toBeNull();

    moved();
    act(() => pane.emit({ id: VIEW, kind: 'download-refused' }));
    expect(prompt()!.textContent).toContain('tried to download a file');
    expect(lastPlace()).toEqual(['place', VIEW, null]);
    act(() => prompt()!.querySelector('button')!.click());
    expect(prompt()).toBeNull();
    expect(pane.of('answer')).toEqual([]);
  });

  it('answers no at once to a dialog from a page off screen, and takes no keyboard from another pane', async () => {
    await show({ parked: true });
    act(() => pane.emit(dialogEvent('confirm')));
    expect(pane.of('answer')).toEqual([['answer', VIEW, false, undefined]]);
    await show();
    expect(prompt()).toBeNull();

    act(() => pane.emit(dialogEvent('prompt')));
    expect(prompt()).not.toBeNull();
    expect(document.activeElement).not.toBe(prompt()!.querySelector('input'));
    // Still asked, but shown only while its pane is in sight.
    await show({ parked: true });
    expect(prompt()).toBeNull();
    await show();
    expect(prompt()).not.toBeNull();
    expect(pane.of('answer')).toHaveLength(1);
  });

  it('answers a pending dialog no before the header navigates, and when the panel unmounts or its view closes', async () => {
    await show();
    const ask = () => act(() => pane.emit(dialogEvent('confirm')));
    const chrome = () => getAgentBrowserScreenController(ID)!.chromeActions;
    const answered = () => pane.calls.filter(([verb]) => verb === 'answer' || verb === 'navigate' || verb === 'history' || verb === 'close');
    for (const leave of [() => chrome().navigate('https://example.com/typed'), () => chrome().back(), () => chrome().forward(), () => chrome().reload()]) {
      ask();
      act(leave);
    }
    expect(answered()).toEqual([
      ['answer', VIEW, false, undefined], ['navigate', VIEW, 'https://example.com/typed'],
      ['answer', VIEW, false, undefined], ['history', VIEW, 'back'],
      ['answer', VIEW, false, undefined], ['history', VIEW, 'forward'],
      ['answer', VIEW, false, undefined], ['history', VIEW, 'reload'],
    ]);

    ask();
    act(() => root.unmount());
    root = createRoot(container);
    expect(answered().at(-1)).toEqual(['answer', VIEW, false, undefined]);

    await show();
    ask();
    act(() => pane.emit({ id: VIEW, kind: 'page', url: '', title: '', canGoBack: false, canGoForward: false, loading: false }));
    expect(answered().slice(-2)).toEqual([['answer', VIEW, false, undefined], ['close', VIEW]]);
    expect(prompt()).toBeNull();
  });

  it('drives the view from the header', async () => {
    const onSwapRenderMode = vi.fn();
    await show({ actions: stubWallActions({ onSwapRenderMode }) });
    const screen = getAgentBrowserScreenController(ID)!;
    expect(screen.snapshot().renderMode).toBe('webview');
    screen.chromeActions.navigate('https://example.com/typed');
    screen.chromeActions.back();
    screen.chromeActions.reload();
    expect(pane.calls.filter(([verb]) => verb !== 'open' && verb !== 'place')).toEqual([
      ['navigate', VIEW, 'https://example.com/typed'],
      ['history', VIEW, 'back'],
      ['history', VIEW, 'reload'],
    ]);

    screen.actions.setRenderMode?.('webview');
    screen.actions.setRenderMode?.('iframe');
    expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith(ID, 'iframe');
  });

  it('gives its view the keyboard only while its pane is the one in passthrough', async () => {
    // The keyboard calls in order, each naming this pane.
    const keyboard = () => pane.calls.filter(([verb]) => verb === 'focus' || verb === 'blur');
    await show();
    expect(keyboard()).toEqual([]);
    // A focus the Wall deferred from before this pane lost passthrough.
    focusSession(ID, true);
    expect(keyboard()).toEqual([]);

    await show({ passthrough: ID });
    expect(keyboard().at(-1)).toEqual(['focus', VIEW]);
    const taken = keyboard().length;
    focusSession(ID, true);
    expect(keyboard().slice(taken)).toEqual([['focus', VIEW]]);

    // Passthrough moved to another pane with no press in the app webview.
    await show({ passthrough: 'surface:other' });
    expect(keyboard().at(-1)).toEqual(['blur', VIEW]);
    await show({ passthrough: ID, extra: <Occluder /> });
    expect(keyboard().at(-1)).toEqual(['blur', VIEW]);
    const released = keyboard().length;
    focusSession(ID, false);
    expect(keyboard().slice(released)).toEqual([['blur', VIEW]]);
  });

  it('closes a view whose first load failed, and says so', async () => {
    await show();
    act(() => pane.emit({ id: VIEW, kind: 'page', url: '', title: '', canGoBack: false, canGoForward: false, loading: true }));
    expect(pane.of('close')).toEqual([]);
    act(() => pane.emit({ id: VIEW, kind: 'page', url: '', title: '', canGoBack: false, canGoForward: false, loading: false }));
    expect(pane.of('close')).toEqual([['close', VIEW]]);
    expect(container.textContent).toContain('Couldn’t open the page — it did not load.');
    expect(getAgentBrowserScreenController(ID)!.chrome().url).toBe(URL);
  });

  it('closes a view whose load failed before its open was answered', async () => {
    let answer!: (result: Awaited<ReturnType<typeof pane.host.open>>) => void;
    vi.mocked(pane.host.open).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await show();
    act(() => pane.emit({ id: VIEW, kind: 'page', url: '', title: '', canGoBack: false, canGoForward: false, loading: false }));
    expect(pane.of('close')).toEqual([]);
    await act(async () => answer({ ok: true, page: { url: URL, title: '', canGoBack: false, canGoForward: false, loading: true } }));
    expect(pane.of('close')).toEqual([['close', VIEW]]);
    expect(container.textContent).toContain('it did not load');
  });

  it('retakes the still once its pane has stopped moving, since the page lays out for its size', async () => {
    vi.useFakeTimers();
    try {
      await show();
      moved();
      await act(async () => { vi.advanceTimersByTime(1000); });
      const before = pane.of('snapshot').length;
      rect = { ...RECT, width: 500 };
      moved();
      await act(async () => { vi.advanceTimersByTime(100); });
      rect = { ...RECT, width: 520 };
      moved();
      await act(async () => { vi.advanceTimersByTime(250); });
      expect(pane.of('snapshot').length).toBe(before);
      await act(async () => { vi.advanceTimersByTime(100); });
      expect(pane.of('snapshot').length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a still when a page finishes loading, so a pane nobody touched has one to hide behind', async () => {
    await show();
    moved();
    const before = pane.of('snapshot').length;
    act(() => pane.emit({ id: VIEW, kind: 'page', url: URL, title: 'Loading', canGoBack: false, canGoForward: false, loading: true }));
    expect(pane.of('snapshot').length).toBe(before);
    act(() => pane.emit({ id: VIEW, kind: 'page', url: URL, title: 'Loaded', canGoBack: false, canGoForward: false, loading: false }));
    expect(pane.of('snapshot').length).toBe(before + 1);
  });

  it('opens the view where a URL-bar entry names, when it had none', async () => {
    await show({ params: { surfaceType: 'browser', renderMode: 'webview' } });
    expect(container.textContent).toContain('No URL was provided.');
    act(() => getAgentBrowserScreenController(ID)!.chromeActions.navigate(URL));
    expect(paneWrite.updateParams).toHaveBeenCalledWith(ID, expect.objectContaining({ url: URL }));
    expect(pane.of('navigate')).toEqual([]);
    expect(pane.of('open')).toEqual([['open', VIEW, URL]]);
  });

  it('takes a URL-bar entry made while the view is still opening once it has opened', async () => {
    let opened = (_: { ok: true; page: { url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean } }) => {};
    vi.mocked(pane.host.open).mockImplementation(() => new Promise((resolve) => { opened = resolve; }));
    await show();
    getAgentBrowserScreenController(ID)!.chromeActions.navigate('https://example.com/typed');
    expect(pane.of('navigate')).toEqual([]);
    await act(async () => { opened({ ok: true, page: { url: URL, title: '', canGoBack: false, canGoForward: false, loading: false } }); });
    expect(pane.of('navigate')).toEqual([['navigate', VIEW, 'https://example.com/typed']]);
  });

  it('opens no view for a URL that is not http(s), and says why an open failed', async () => {
    await show({ params: { surfaceType: 'browser', renderMode: 'webview', url: 'javascript:alert(1)' } });
    expect(container.textContent).toContain('http:// and https:// pages only');
    expect(pane.of('open')).toEqual([]);

    // A Surface's tabs are made from its params the first time it shows.
    act(() => root.unmount());
    forgetAllWebviewTabs();
    root = createRoot(container);
    vi.mocked(pane.host.open).mockResolvedValue({ ok: false, error: 'no window' });
    await show();
    expect(container.textContent).toContain('Couldn’t open the page — no window.');
    moved();
    expect(pane.of('place')).toEqual([]);
  });

  describe('the still that stands in for a hidden view', () => {
    const still = () => container.querySelector('canvas');
    // A decoded still is as wide as its JPEG's bytes, so its canvas names it.
    beforeEach(() => {
      vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => ({ width: blob.size, height: 1, close: vi.fn() })));
      return () => vi.unstubAllGlobals();
    });
    const page = (url: string) => ({ id: VIEW, kind: 'page' as const, url, title: '', canGoBack: false, canGoForward: false, loading: false });
    /** A snapshot answer the test releases. */
    function deferSnapshot(): (image: string | null) => Promise<void> {
      let answer = (_: string | null) => {};
      vi.mocked(pane.host.snapshot).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
      return async (image) => { await act(async () => answer(image)); };
    }

    it('shows the latest snapshot while the view is hidden, never while it is shown', async () => {
      await show();
      moved();
      await act(async () => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      expect(pane.of('snapshot')).toEqual([['snapshot', VIEW]]);
      expect(still()).toBeNull();

      await show({ extra: <Occluder /> });
      expect(createImageBitmap).toHaveBeenCalledOnce();
      expect(still()?.getAttribute('aria-hidden')).toBe('true');
      expect(still()?.className).toContain('pointer-events-none');

      await show();
      expect(lastPlace()).toEqual(['place', VIEW, RECT]);
      expect(still()).toBeNull();
    });

    it('hides the view at once, without waiting for a snapshot', async () => {
      const answer = deferSnapshot();
      await show();
      moved();
      act(() => pane.emit({ id: VIEW, kind: 'focus', focused: false }));
      expect(pane.host.snapshot).toHaveBeenCalledExactlyOnceWith(VIEW);

      await show({ extra: <Occluder /> });
      expect(lastPlace()).toEqual(['place', VIEW, null]);
      expect(still()).toBeNull();
      await answer(`data:image/jpeg;base64,${btoa('late')}`);
      expect(still()?.width).toBe('late'.length);
    });

    it('snapshots as the pointer leaves the view or the view loses the keyboard, only while it is shown', async () => {
      await show({ extra: <Occluder /> });
      act(() => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      act(() => pane.emit({ id: VIEW, kind: 'focus', focused: false }));
      expect(pane.of('snapshot')).toEqual([]);

      await show();
      moved();
      act(() => pane.emit({ id: 'surface:other', kind: 'pointerleave' }));
      act(() => pane.emit({ id: VIEW, kind: 'focus', focused: true }));
      expect(pane.of('snapshot')).toEqual([]);
      await act(async () => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      expect(pane.of('snapshot')).toHaveLength(1);
      await act(async () => pane.emit({ id: VIEW, kind: 'focus', focused: false }));
      expect(pane.of('snapshot')).toHaveLength(2);
    });

    it('drops the still when the page moves to another URL, even one snapshotted before it moved', async () => {
      await show();
      moved();
      await act(async () => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      await show({ extra: <Occluder /> });
      act(() => pane.emit({ ...page(URL), title: 'Retitled' }));
      expect(still()).not.toBeNull();
      act(() => pane.emit(page('https://example.com/next')));
      expect(still()).toBeNull();

      const answer = deferSnapshot();
      await show();
      act(() => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      // Still loading, so the new page asks for no still of its own yet.
      act(() => pane.emit({ ...page('https://example.com/later'), loading: true }));
      await answer(`data:image/jpeg;base64,${btoa('next')}`);
      await show({ extra: <Occluder /> });
      expect(still()).toBeNull();
    });

    it('rejects a late still from a closed view even after reopening the same URL', async () => {
      const answer = deferSnapshot();
      await show();
      moved();
      act(() => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      act(() => pane.emit({ ...page(''), loading: false }));
      await act(async () => getAgentBrowserScreenController(ID)!.chromeActions.reload());
      await show({ extra: <Occluder /> });
      await answer(`data:image/jpeg;base64,${btoa('stale')}`);
      expect(still()).toBeNull();
    });

    it('drops the still when the view closes', async () => {
      await show();
      moved();
      await act(async () => pane.emit({ id: VIEW, kind: 'pointerleave' }));
      act(() => pane.emit({ ...page(''), loading: false }));
      expect(pane.of('close')).toEqual([['close', VIEW]]);
      await act(async () => getAgentBrowserScreenController(ID)!.chromeActions.reload());
      await show({ extra: <Occluder /> });
      expect(container.textContent).not.toContain('Couldn’t open');
      expect(still()).toBeNull();
    });
  });

  describe('tabs', () => {
    const [A, B, C] = ['https://a.test/', 'https://b.test/', 'https://c.test/'];
    const tabbed = { surfaceType: 'browser', renderMode: 'webview', url: B, tabs: [A, B, C], activeTab: 1 };
    const tabsOf = () => getAgentBrowserScreenController(ID)!.tabs!;
    const views = (verb: string) => pane.of(verb).map(([, id]) => id);

    it('opens only the active tab\'s view, each other one when first selected, and shows only the active one', async () => {
      await show({ params: tabbed });
      moved();
      expect(strip()).toEqual(['a.test', 'b.test*', 'c.test']);
      expect(new Set(pane.of('open').map((call) => call.join()))).toEqual(new Set([['open', `${ID}#2`, B].join()]));
      expect(lastPlace()).toEqual(['place', `${ID}#2`, RECT]);

      await act(async () => tabsOf().select(`${ID}#1`));
      moved();
      expect(pane.of('open').at(-1)).toEqual(['open', `${ID}#1`, A]);
      expect(views('place').slice(-2)).toEqual([`${ID}#2`, `${ID}#1`]);
      expect(pane.of('place').at(-2)).toEqual(['place', `${ID}#2`, null]);
      expect(lastPlace()).toEqual(['place', `${ID}#1`, RECT]);
      expect(views('open')).not.toContain(`${ID}#3`);

      // Back to a tab whose view is open places it at once, asking the host nothing.
      const opens = pane.of('open').length;
      await act(async () => tabsOf().select(`${ID}#2`));
      expect(pane.of('open')).toHaveLength(opens);
      expect(lastPlace()).toEqual(['place', `${ID}#2`, RECT]);
    });

    it('keeps every tab, and shows the active one\'s open view at once, when its panel mounts again', async () => {
      await show({ params: tabbed });
      await act(async () => tabsOf().select(`${ID}#3`));
      act(() => root.unmount());
      root = createRoot(container);
      const opens = pane.of('open').length;
      await show({ params: tabbed });
      expect(strip()).toEqual(['a.test', 'b.test', 'c.test*']);
      expect(pane.of('open')).toHaveLength(opens);
      expect(lastPlace()).toEqual(['place', `${ID}#3`, RECT]);
    });

    it('keeps a still for the active tab alone, releasing the one a tab switch leaves', async () => {
      const close = vi.fn();
      vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => ({ width: blob.size, height: 1, close })));
      await show({ params: tabbed });
      moved();
      await act(async () => pane.emit({ id: `${ID}#2`, kind: 'pointerleave' }));
      expect(tabsOf().snapshot()[1]).toMatchObject({ still: expect.anything() });
      await act(async () => tabsOf().select(`${ID}#1`));
      expect(close).toHaveBeenCalledOnce();
      await show({ params: tabbed, extra: <Occluder /> });
      await act(async () => tabsOf().select(`${ID}#2`));
      expect(container.querySelector('canvas')).toBeNull();
    });

    it('registers its tabs on the screen, whose new tab opens blank and active with no view until an address is entered', async () => {
      await show({ passthrough: ID });
      moved();
      await act(async () => runTabCommand(ID, 'open'));
      expect(strip()).toEqual(['example.com', 'New tab*']);
      expect(lastPlace()).toEqual(['place', VIEW, null]);
      // Nothing to say of a blank page.
      expect(container.querySelector('[data-tab-strip]')!.nextElementSibling!.textContent).toBe('');
      expect(views('open')).not.toContain(`${ID}#2`);
      // A blank tab holds no keyboard, which the header's URL editor takes.
      expect(pane.of('focus').map(([, id]) => id)).not.toContain(`${ID}#2`);

      await act(async () => getAgentBrowserScreenController(ID)!.chromeActions.navigate(A));
      expect(pane.of('open').at(-1)).toEqual(['open', `${ID}#2`, A]);
      expect(paneWrite.updateParams).toHaveBeenLastCalledWith(ID, { url: A, tabs: [URL, A], activeTab: 1, views: [1, 2] });
    });

    it('closes a tab and its view from its strip, opening the view of the tab that takes over', async () => {
      await show({ params: tabbed });
      await act(async () => {
        const tab = [...container.querySelectorAll('[data-tab-id]')].find((candidate) => candidate.textContent?.startsWith('b.test'))!;
        tab.querySelector<HTMLButtonElement>('[aria-label="Close tab"]')!.click();
      });
      expect(pane.of('close')).toEqual([['close', `${ID}#2`]]);
      expect(strip()).toEqual(['a.test', 'c.test*']);
      expect(pane.of('open').at(-1)).toEqual(['open', `${ID}#3`, C]);
      // Reopen brings it back, a new tab on a new view at the strip's end.
      expect(_reopenRecordsForTesting()).toEqual([{ kind: 'tab', closedAt: expect.any(Number), surfaceId: ID, url: B }]);
      await act(async () => tabsOf().open!(B));
      expect(strip()).toEqual(['a.test', 'c.test', 'b.test*']);
      expect(pane.of('open').at(-1)).toEqual(['open', `${ID}#4`, B]);
    });

    it('drags a tab to a new place, keeping the active tab and every view, and a click without a drag selects', async () => {
      // Each tab 100px wide, in strip order.
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
        const x = this.dataset.tabId ? 100 * [...this.parentElement!.children].indexOf(this) : rect.x;
        return { ...rect, x, left: x, width: this.dataset.tabId ? 100 : rect.width, top: rect.y, right: 0, bottom: 0, toJSON: () => ({}) };
      });
      const chip = (label: string) => [...container.querySelectorAll<HTMLElement>('[data-tab-id]')].find((tab) => tab.textContent?.startsWith(label))!;
      const pointer = (target: Element, type: string, clientX: number) => act(async () => {
        target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX }));
        // A release's click follows in the same task, as a browser sends it.
        if (type === 'pointerup') target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX }));
      });
      await show({ params: tabbed });
      const opens = pane.of('open').length;

      // Past a few pixels a press drags, passing one tab centre per move.
      await pointer(chip('a.test'), 'pointerdown', 50);
      await pointer(chip('a.test'), 'pointermove', 52);
      expect(strip()).toEqual(['a.test', 'b.test*', 'c.test']);
      await pointer(chip('a.test'), 'pointermove', 260);
      await pointer(chip('a.test'), 'pointermove', 260);
      await pointer(chip('a.test'), 'pointerup', 260);
      expect(strip()).toEqual(['b.test*', 'c.test', 'a.test']);
      expect(paneWrite.updateParams).toHaveBeenLastCalledWith(ID, { url: B, tabs: [B, C, A], activeTab: 0, views: [2, 3, 1] });
      expect(pane.of('open')).toHaveLength(opens);
      expect(pane.of('close')).toEqual([]);

      // The × drags nothing; a press that stays put is a click.
      await pointer(chip('c.test').querySelector('button')!, 'pointerdown', 150);
      await pointer(chip('c.test'), 'pointermove', 260);
      expect(strip()).toEqual(['b.test*', 'c.test', 'a.test']);
      await pointer(chip('c.test'), 'pointerdown', 150);
      await pointer(chip('c.test'), 'pointermove', 151);
      await pointer(chip('c.test'), 'pointerup', 151);
      expect(strip()).toEqual(['b.test', 'c.test*', 'a.test']);
    });

    it('runs a tab chord the app webview hears while its pane is in passthrough', async () => {
      const chord = (code: string, key: string) => act(async () => {
        container.querySelector('[tabindex="-1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...(IS_MAC ? { metaKey: true } : { ctrlKey: true }) }));
      });
      await show({ params: tabbed });
      await chord('KeyT', 't');
      expect(strip()).toEqual(['a.test', 'b.test*', 'c.test']);

      await show({ params: tabbed, passthrough: ID });
      await chord('Digit1', '1');
      expect(strip()).toEqual(['a.test*', 'b.test', 'c.test']);
      await chord('KeyW', 'w');
      expect(strip()).toEqual(['b.test*', 'c.test']);
    });

    it('runs the tab chord the host reports from a view, as the Surface\'s own and no other\'s', async () => {
      await show({ params: tabbed, passthrough: ID });
      act(() => pane.emit({ id: `${ID}#2`, kind: 'tab-key', command: 'next' }));
      expect(strip()).toEqual(['a.test', 'b.test', 'c.test*']);
      // A background tab's view still names its Surface.
      act(() => pane.emit({ id: `${ID}#1`, kind: 'tab-key', command: 1 }));
      expect(strip()).toEqual(['a.test*', 'b.test', 'c.test']);
      act(() => pane.emit({ id: 'surface:other#1', kind: 'tab-key', command: 'last' }));
      expect(strip()).toEqual(['a.test*', 'b.test', 'c.test']);
      await act(async () => pane.emit({ id: `${ID}#1`, kind: 'tab-key', command: 'close' }));
      expect(pane.of('close')).toEqual([['close', `${ID}#1`]]);
      expect(strip()).toEqual(['b.test*', 'c.test']);
      // A page chord drives the active tab's view, whichever view heard it.
      act(() => pane.emit({ id: `${ID}#3`, kind: 'tab-key', command: 'back' }));
      expect(pane.of('history')).toEqual([['history', `${ID}#2`, 'back']]);
      await act(async () => pane.emit({ id: `${ID}#2`, kind: 'tab-key', command: 'open' }));
      expect(strip()).toEqual(['b.test', 'c.test', 'New tab*']);
    });

    describe('menu', () => {
      const chip = (label: string) => [...container.querySelectorAll<HTMLElement>('[data-tab-id]')].find((tab) => tab.textContent?.startsWith(label))!;
      /** A right press then its context menu event, as a browser sends them. */
      const menuOn = async (tab: HTMLElement) => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 });
        await act(async () => {
          tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }));
          tab.dispatchEvent(event);
        });
        return event;
      };
      const row = (key: string) => document.querySelector<HTMLElement>(`[data-tab-menu-item="${key}"]`)!;
      const choose = (key: string) => act(async () => row(key).click());

      it('opens on a right-click over the page\'s view, selecting nothing and leaving the pane be, until Escape or its Workspace hides', async () => {
        const actions = stubWallActions();
        await show({ params: tabbed, actions });
        expect((await menuOn(chip('a.test'))).defaultPrevented).toBe(true);
        expect([...document.querySelectorAll('[data-tab-menu-item]')].map((item) => item.textContent))
          .toEqual([`Reload${RELOAD_CHORD}[1]`, 'Duplicate[2]', `Close${CLOSE_TAB_CHORD}[3]`, 'Close other tabs[4]', 'Close tabs to the right[5]']);
        expect(strip()).toEqual(['a.test', 'b.test*', 'c.test']);
        expect(chip('c.test').title).toBe(`https://c.test/\n${tabPositionChord(2, 3)}`);
        await act(async () => { row('reload').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); });
        expect(actions.onClickPanel).not.toHaveBeenCalled();
        expect(paneWebviewsOccluded()).toBe(true);
        await key(row('reload'), 'Escape');
        expect(document.querySelector('[data-tab-menu-for]')).toBeNull();
        expect(paneWebviewsOccluded()).toBe(false);
        await menuOn(chip('a.test'));
        await show({ params: tabbed, actions, shown: false });
        await show({ params: tabbed, actions });
        expect(document.querySelector('[data-tab-menu-for]')).toBeNull();
      });

      it('reloads a background tab\'s open view without selecting it, nothing for one never opened, and the active tab as its header does', async () => {
        await show({ params: tabbed });
        await act(async () => tabsOf().select(`${ID}#1`));
        await act(async () => tabsOf().select(`${ID}#2`));
        await menuOn(chip('a.test'));
        await choose('reload');
        expect(pane.of('history')).toEqual([['history', `${ID}#1`, 'reload']]);
        expect(strip()).toEqual(['a.test', 'b.test*', 'c.test']);
        await menuOn(chip('c.test'));
        await choose('reload');
        expect(pane.of('history')).toHaveLength(1);
        await menuOn(chip('b.test'));
        await choose('reload');
        expect(pane.of('history').at(-1)).toEqual(['history', `${ID}#2`, 'reload']);
      });

      it('duplicates a tab right after it, active; and closes the others or those to its right, right to left, for Reopen', async () => {
        await show({ params: tabbed });
        await menuOn(chip('a.test'));
        await choose('duplicate');
        expect(strip()).toEqual(['a.test', 'a.test*', 'b.test', 'c.test']);
        expect(pane.of('open').at(-1)).toEqual(['open', `${ID}#4`, A]);

        await menuOn(chip('c.test'));
        expect(row('close-right').getAttribute('aria-description')).toBe('No tabs to the right');
        await choose('close-right');
        expect(pane.of('close')).toEqual([]);

        await menuOn(container.querySelectorAll<HTMLElement>('[data-tab-id]')[1]);
        await choose('close-right');
        expect(pane.of('close')).toEqual([['close', `${ID}#3`], ['close', `${ID}#2`]]);
        expect(strip()).toEqual(['a.test', 'a.test*']);
        expect(_reopenRecordsForTesting().map((record) => record.kind === 'tab' && record.url)).toEqual([B, C]);

        await menuOn(chip('a.test'));
        await choose('close-others');
        expect(pane.of('close').at(-1)).toEqual(['close', `${ID}#4`]);
        expect(strip()).toEqual([]);
      });

      it('closes the tab it was opened on, and duplicates no blank tab', async () => {
        await show({ params: tabbed });
        await act(async () => runTabCommand(ID, 'open'));
        await menuOn(chip('New tab'));
        expect(row('duplicate').getAttribute('aria-description')).toBe('This tab has no page to duplicate');
        await choose('duplicate');
        expect(strip()).toEqual(['a.test', 'b.test', 'c.test', 'New tab*']);
        await menuOn(chip('b.test'));
        await choose('close');
        expect(strip()).toEqual(['a.test', 'c.test', 'New tab*']);
        expect(pane.of('close')).toEqual([['close', `${ID}#2`]]);
      });
    });

    it('asks before a swap to the iframe would close its other tabs, and carries them to a provider without asking', async () => {
      const onSwapRenderMode = vi.fn();
      await show({ params: tabbed, actions: stubWallActions({ onSwapRenderMode }) });
      moved();
      act(() => getAgentBrowserScreenController(ID)!.actions.setRenderMode?.('iframe'));
      expect(onSwapRenderMode).not.toHaveBeenCalled();
      expect(document.activeElement?.textContent).toBe('[1] Continue and close 2 other tabs');
      expect(paneWebviewsOccluded()).toBe(true);
      await act(async () => (document.activeElement as HTMLButtonElement).click());
      expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith(ID, 'iframe');

      onSwapRenderMode.mockClear();
      Object.assign(platform, { browser: vi.fn(), browserProviders: ['agent-browser'] });
      act(() => root.unmount());
      root = createRoot(container);
      await show({ params: tabbed, actions: stubWallActions({ onSwapRenderMode }) });
      act(() => getAgentBrowserScreenController(ID)!.actions.setRenderMode?.('agent-browser-screencast'));
      expect(onSwapRenderMode).toHaveBeenCalledExactlyOnceWith(ID, 'agent-browser-screencast');
    });
  });

  it('is no real blur while its view holds the keyboard, until that ends or the panel goes', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    await show();
    act(() => pane.emit({ id: VIEW, kind: 'focus', focused: true }));
    expect(isRealBlur()).toBe(false);
    act(() => pane.emit({ id: VIEW, kind: 'focus', focused: false }));
    expect(isRealBlur()).toBe(true);

    act(() => pane.emit({ id: VIEW, kind: 'focus', focused: true }));
    act(() => root.unmount());
    root = createRoot(container);
    expect(isRealBlur()).toBe(true);
  });
});
