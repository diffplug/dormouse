/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TerminalPane } from './TerminalPane';
import { focusSession } from '../lib/terminal-registry';
import { LathHost } from './wall/LathHost';
import { createLathWallEngine, terminalLeafMeta, type LathWallEngine } from './wall/lath-wall-engine';
import { createLathWallStore, type LathWallStore } from './wall/lath-wall-store';
import { leaf, split, tree } from '../lib/lath/test-util';
import { PANE_HEADER_HEIGHT_PX } from './design';
import { WorkspaceActiveContext, WorkspaceShownContext, WorkspaceVisibleContext } from './wall/wall-context';
import { clearSizeHold, getSizeHolds, holdSize, releaseSizeHold } from '../lib/size-hold-store';
import { setPlatform, type PlatformAdapter } from '../lib/platform';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const registry = vi.hoisted(() => ({
  entries: new Map<string, { cols: number; rows: number; container?: HTMLElement; onFallback?: () => void }>(),
  resizes: [] as Array<{ id: string; cols: number; rows: number }>,
  fits: vi.fn(),
  /** Renderer acquisitions and grid transitions, in order. */
  events: [] as string[],
  /** True while the test's animation-frame callbacks run. */
  inFrame: false,
  /** Fits and renderer acquisitions made inside an animation-frame callback. */
  framed: [] as string[],
}));
vi.mock('../lib/terminal-registry', () => ({
  UNNAMED_PANEL_TITLE: 'Terminal',
  getOrCreateTerminal: (id: string) => {
    if (!registry.entries.has(id)) registry.entries.set(id, { cols: 80, rows: 30 });
  },
  mountElement: (id: string, container: HTMLElement) => {
    registry.entries.get(id)!.container = container;
  },
  unmountElement: (id: string) => { registry.entries.get(id)!.container = undefined; },
  mountRenderer: (id: string, container: HTMLElement, onFallback: () => void) => {
    const entry = registry.entries.get(id)!;
    entry.onFallback = onFallback;
    if (registry.inFrame) registry.framed.push(`renderer ${id}`);
    if (entry.container === container) registry.events.push(`renderer ${id} ${entry.cols}x${entry.rows}`);
  },
  focusSession: vi.fn(),
  refitSession: (id: string) => {
    registry.fits(id);
    if (registry.inFrame) registry.framed.push(`fit ${id}`);
    const entry = registry.entries.get(id)!;
    const rect = entry.container!.getBoundingClientRect();
    const cols = Math.max(2, Math.floor(rect.width / 10));
    const rows = Math.max(1, Math.floor(rect.height / 20));
    // Match xterm's unchanged-grid no-op; the assertions cover the sizes that
    // reach fitting, while this records the PTY-visible grid transitions.
    if (entry.cols === cols && entry.rows === rows) return;
    entry.cols = cols;
    entry.rows = rows;
    registry.resizes.push({ id, cols, rows });
    registry.events.push(`resize ${id} ${cols}x${rows}`);
  },
}));
vi.mock('./wall/AlertRingIndicator', () => ({ AlertRingIndicator: () => null }));
vi.mock('./SelectionOverlay', () => ({ SelectionOverlay: () => null }));
vi.mock('./CopyEditor', () => ({ CopyEditor: () => null }));
vi.mock('./wall/MouseOverrideBanner', () => ({ MouseOverrideBanner: () => null }));

let root: Root;
let container: HTMLElement;
let store: LathWallStore;
let engine: LathWallEngine;
let hostWidth: number;
let rafs: Map<number, FrameRequestCallback>;
let nextRaf: number;
let observers: Set<{ callback: ResizeObserverCallback; elements: Map<Element, { width: number; height: number } | null> }>;

beforeEach(() => {
  vi.useFakeTimers();
  registry.entries.clear();
  registry.resizes.length = 0;
  registry.fits.mockClear();
  registry.events.length = 0;
  registry.framed.length = 0;
  hostWidth = 800;
  rafs = new Map();
  nextRaf = 0;
  observers = new Set();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafs.set(++nextRaf, cb);
    return nextRaf;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => rafs.delete(id));
  vi.stubGlobal('ResizeObserver', class {
    elements = new Map<Element, { width: number; height: number } | null>();
    constructor(readonly callback: ResizeObserverCallback) { observers.add(this); }
    observe(el: Element) { this.elements.set(el, null); }
    disconnect() { observers.delete(this); }
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const pane = this.closest<HTMLElement>('[data-lath-leaf]');
    const width = pane ? parseFloat(pane.style.width) : hostWidth;
    const height = pane ? Math.max(0, parseFloat(pane.style.height) - PANE_HEADER_HEIGHT_PX) : 600;
    return { x: 0, y: 0, width, height, top: 0, left: 0, right: width, bottom: height, toJSON() {} } as DOMRect;
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  store = createLathWallStore();
  store.seed(tree(split('row', [leaf('a'), 0.5], [leaf('b'), 0.5])), [
    ['a', terminalLeafMeta()], ['b', terminalLeafMeta()],
  ]);
  engine = createLathWallEngine(store, { durationMs: 440 });
});
afterEach(() => {
  for (const id of ['a', 'b', 'standalone']) clearSizeHold(id);
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function notifyResize() {
  act(() => {
    for (const observer of [...observers]) {
      const entries: ResizeObserverEntry[] = [];
      for (const [target, previous] of observer.elements) {
        const contentRect = target.getBoundingClientRect();
        if (previous?.width === contentRect.width && previous.height === contentRect.height) continue;
        observer.elements.set(target, { width: contentRect.width, height: contentRect.height });
        entries.push({ target, contentRect } as ResizeObserverEntry);
      }
      if (entries.length) observer.callback(entries, observer as unknown as ResizeObserver);
    }
  });
}
function frame(ms = 16) {
  act(() => {
    vi.advanceTimersByTime(ms);
    const callbacks = [...rafs.values()];
    rafs.clear();
    registry.inFrame = true;
    try {
      for (const cb of callbacks) cb(performance.now());
    } finally {
      registry.inFrame = false;
    }
  });
  notifyResize();
}
function settle() {
  for (let i = 0; i < 30; i++) frame();
  act(() => vi.advanceTimersByTime(200));
}
const paneComponents = {
  bodies: { terminal: ({ id }: { id: string }) => <TerminalPane id={id} /> },
  tabs: { terminal: () => null },
};
function render(shown: boolean, visible: boolean | null = null, active = shown) {
  act(() => root.render(<WorkspaceShownContext.Provider value={shown}><WorkspaceActiveContext.Provider value={active}><WorkspaceVisibleContext.Provider value={visible}><LathHost lath={engine}
    onCommitResize={(path, boundary, delta) => { store.resizeBoundary(path, boundary, delta); }}
    componentsOverride={paneComponents}
  /></WorkspaceVisibleContext.Provider></WorkspaceActiveContext.Provider></WorkspaceShownContext.Provider>));
}
function mount(shown = true) {
  render(shown);
  settle();
  registry.resizes.length = 0;
  registry.fits.mockClear();
}
function pointer(target: EventTarget, type: string, x: number) {
  act(() => target.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0, clientX: x, clientY: 100 })));
}
function sashDrag() {
  pointer(container.querySelector('[data-lath-sash]')!, 'pointerdown', 400);
  pointer(window, 'pointermove', 500);
  frame();
}

describe('terminal fitting follows settled layout, not animated geometry', () => {
  it('reattaches the same terminal at the same size without a PTY resize', () => {
    mount();
    const terminal = registry.entries.get('b');
    let token: ReturnType<LathWallStore['doorLeaf']>['token'];
    act(() => { token = store.doorLeaf('b').token; });
    settle();
    registry.resizes.length = 0;
    registry.fits.mockClear();
    act(() => { store.restoreLeaf(terminalLeafMeta(), token!); });
    for (let i = 0; i < 20; i++) frame();
    expect(registry.fits).not.toHaveBeenCalled();
    settle();
    expect(registry.entries.get('b')).toBe(terminal);
    expect(registry.resizes.filter(e => e.id === 'b')).toEqual([]);
  });

  it('reattaches at a changed size with one final grid transition', () => {
    mount();
    let token: ReturnType<LathWallStore['doorLeaf']>['token'];
    act(() => { token = store.doorLeaf('b').token; });
    settle();
    hostWidth = 1200;
    notifyResize();
    settle();
    registry.resizes.length = 0;
    registry.fits.mockClear();
    act(() => { store.restoreLeaf(terminalLeafMeta(), token!); });
    for (let i = 0; i < 20; i++) frame();
    expect(registry.fits).not.toHaveBeenCalled();
    settle();
    expect(registry.resizes.filter(e => e.id === 'b')).toEqual([{ id: 'b', cols: 59, rows: 28 }]);
  });

  it('does not fit a delayed or interrupted zoom until its final frame is painted', () => {
    mount();
    act(() => store.setZoomed('b'));
    frame(100);
    // A long gap without a painted frame is not animation settlement.
    act(() => vi.advanceTimersByTime(1000));
    notifyResize();
    act(() => vi.advanceTimersByTime(200));
    expect(registry.fits).not.toHaveBeenCalled();
    act(() => store.setZoomed(null));
    for (let i = 0; i < 20; i++) frame();
    expect(registry.fits).not.toHaveBeenCalled();
    settle();
    expect(registry.resizes).toEqual([]);
  });

  it('fits a completed zoom once', () => {
    mount();
    act(() => store.setZoomed('b'));
    settle();
    expect(registry.resizes).toEqual([{ id: 'b', cols: 77, rows: 27 }]);
  });

  it('ignores stalled sash previews and cancellation', () => {
    mount();
    sashDrag();
    act(() => vi.advanceTimersByTime(1000));
    expect(registry.fits).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    settle();
    expect(registry.resizes).toEqual([]);
  });

  it('fits the committed sash size once', () => {
    mount();
    sashDrag();
    expect(registry.fits).not.toHaveBeenCalled();
    pointer(window, 'pointerup', 500);
    settle();
    expect(registry.resizes).toEqual([
      { id: 'a', cols: 49, rows: 28 }, { id: 'b', cols: 29, rows: 28 },
    ]);
  });

  it('fits the final sash commit when pointerup beats the last preview frame', () => {
    mount();
    sashDrag();
    pointer(window, 'pointermove', 600);
    pointer(window, 'pointerup', 600);
    settle();
    expect(registry.resizes).toEqual([
      { id: 'a', cols: 59, rows: 28 }, { id: 'b', cols: 19, rows: 28 },
    ]);
  });

  it('does not fit dying panes or run delayed fitting after unmount', () => {
    mount();
    act(() => engine.markDying('b', { shrinkTowardBottomRight: true }));
    settle();
    expect(registry.resizes.filter(e => e.id === 'b')).toEqual([]);
    notifyResize();
    registry.fits.mockClear();
    act(() => root.render(null));
    settle();
    expect(registry.fits).not.toHaveBeenCalled();
  });

  it('still fits a terminal outside Lath and coalesces container resizes', () => {
    act(() => root.render(<TerminalPane id="standalone" />));
    settle();
    registry.resizes.length = 0;
    hostWidth = 900;
    notifyResize();
    act(() => vi.advanceTimersByTime(100));
    hostWidth = 1000;
    notifyResize();
    act(() => vi.advanceTimersByTime(150));
    expect(registry.resizes).toEqual([{ id: 'standalone', cols: 100, rows: 30 }]);
  });
});

describe('a mounted terminal acquires its GPU renderer on its settled grid', () => {
  it('keeps an entering pane off the GPU until its first fit, then mounts at the fitted grid', () => {
    mount();
    registry.events.length = 0;
    act(() => { store.addLeaf('c', terminalLeafMeta(), { refId: 'b', edge: 'right' }); });
    for (let i = 0; i < 20; i++) frame();
    // Mid-entrance: the pane is still at the default grid, so a canvas created now
    // would be resized by the settle fit.
    expect(registry.events.filter(e => e.includes(' c '))).toEqual([]);
    settle();
    const ownEvents = registry.events.filter(e => e.includes(' c '));
    expect(ownEvents[0]).toMatch(/^resize c /);
    expect(ownEvents[1]).toBe(`renderer c ${ownEvents[0].split(' ')[2]}`);
  });

  it('fits an entering pane and acquires its renderer outside any animation-frame callback', () => {
    mount();
    registry.events.length = 0;
    act(() => { store.addLeaf('c', terminalLeafMeta(), { refId: 'b', edge: 'right' }); });
    settle();
    expect(registry.framed).toEqual([]);
    expect(registry.events.some(e => e.startsWith('renderer c '))).toBe(true);
  });

  it('mounts a held pane’s renderer without fitting it', () => {
    mount();
    holdSize('b', { holder: 'session-a', label: 'iPhone', lease: '1', serviceId: 'service-1', cols: 51, rows: 14 });
    render(false);
    settle();
    registry.events.length = 0;
    render(true);
    settle();
    expect(registry.fits).not.toHaveBeenCalledWith('b');
    expect(registry.events).toContain('renderer b 39x28');
  });

  it('fits again when its mount falls back to the DOM renderer, unless held', () => {
    mount();
    const { onFallback } = registry.entries.get('b')!;
    registry.fits.mockClear();
    act(() => onFallback!());
    expect(registry.fits.mock.calls).toEqual([['b']]);
    holdSize('b', { holder: 'session-a', label: 'iPhone', lease: '1', serviceId: 'service-1', cols: 51, rows: 14 });
    act(() => onFallback!());
    expect(registry.fits).toHaveBeenCalledOnce();
  });
});

describe('a hidden Workspace minimizes its terminals', () => {
  it('keeps terminal elements attached during an inactive Workspace fade', () => {
    mount();
    const original = registry.entries.get('a')!.container;
    render(false, true);
    settle();
    expect(registry.entries.get('a')!.container).toBe(original);
    expect(registry.resizes).toEqual([]);
    render(false, false);
    settle();
    expect(registry.entries.get('a')!.container).toBeUndefined();
    expect(registry.entries.get('b')!.container).toBeUndefined();
  });

  it('detaches every terminal and fits nothing, even when the host resizes', () => {
    mount();
    expect(registry.entries.get('a')!.container).toBeDefined();
    render(false);
    settle();
    expect(registry.entries.get('a')!.container).toBeUndefined();
    expect(registry.entries.get('b')!.container).toBeUndefined();
    registry.fits.mockClear();
    hostWidth = 1200;
    notifyResize();
    settle();
    expect(registry.fits).not.toHaveBeenCalled();
    expect(registry.resizes).toEqual([]);
  });

  it('reattaches on activation with no PTY resize at the same grid', () => {
    mount();
    const terminal = registry.entries.get('b');
    render(false);
    settle();
    render(true);
    settle();
    expect(registry.entries.get('b')).toBe(terminal);
    expect(registry.entries.get('b')!.container).toBeDefined();
    expect(registry.resizes).toEqual([]);
  });

  it('sends exactly one grid transition per terminal after a resize while hidden', () => {
    mount();
    render(false);
    settle();
    hostWidth = 1200;
    notifyResize();
    settle();
    expect(registry.resizes).toEqual([]);
    render(true);
    settle();
    expect(registry.resizes).toEqual([
      { id: 'a', cols: 59, rows: 28 }, { id: 'b', cols: 59, rows: 28 },
    ]);
  });

  it('keeps a shown Workspace\'s terminals attached while another Wall holds the keyboard', () => {
    render(true, null, false);
    settle();
    expect(registry.entries.get('a')!.container).toBeDefined();
    expect(registry.entries.get('b')!.container).toBeDefined();
  });

  it('creates a Session mounted into a hidden Workspace without attaching it', () => {
    mount(false);
    expect(registry.entries.has('a')).toBe(true);
    expect(registry.entries.get('a')!.container).toBeUndefined();
    expect(registry.fits).not.toHaveBeenCalled();
    render(true);
    settle();
    expect(registry.entries.get('a')!.container).toBeDefined();
    // The first fit of any Session, hidden-born or not: one transition per terminal.
    expect(registry.resizes.map(e => e.id).sort()).toEqual(['a', 'b']);
  });
});

// A retiring Tool iframe may still own the Surface focus handle this commit.
it('targets xterm when the terminal becomes focused again', () => {
  act(() => root.render(<TerminalPane id="tool" isFocused={false} />));
  vi.mocked(focusSession).mockClear();
  act(() => root.render(<TerminalPane id="tool" isFocused />));
  expect(focusSession).toHaveBeenCalledWith('tool', true, 'terminal');
});

describe('a pane a remote session holds', () => {
  const PHONE = { holder: 'session-a', label: 'iPhone', lease: '1', serviceId: 'service-1', cols: 51, rows: 14 };

  /** The phone's attach, as the responder applies it: the hold, then the phone's grid. */
  function holdAtPhoneSize(id: string) {
    act(() => holdSize(id, PHONE));
    Object.assign(registry.entries.get(id)!, { cols: 51, rows: 14 });
  }

  function strip(): HTMLElement | null {
    return container.querySelector<HTMLElement>('[role="status"]');
  }

  it('keeps the phone’s size through box resizes and layout settles', () => {
    mount();
    holdAtPhoneSize('b');
    hostWidth = 1200;
    notifyResize();
    settle();
    expect(registry.fits).not.toHaveBeenCalledWith('b');
    // Its neighbour is still its own box's.
    expect(registry.resizes).toEqual([{ id: 'a', cols: 59, rows: 28 }]);
  });

  it('keeps the phone’s size across a remount', () => {
    mount();
    holdAtPhoneSize('b');
    render(false);
    settle();
    render(true);
    settle();
    expect(registry.fits).not.toHaveBeenCalledWith('b');
    expect(registry.entries.get('b')).toMatchObject({ cols: 51, rows: 14 });
  });

  it('re-fits to its own box the moment the hold goes, and not while a later holder keeps it', () => {
    mount();
    holdAtPhoneSize('b');
    // A later holder took it: the earlier session's release frees only its own.
    const later = { holder: 'session-b', label: 'Pixel', lease: '1', serviceId: 'service-1', cols: 40, rows: 20 };
    act(() => holdSize('b', later));
    act(() => void releaseSizeHold('b', PHONE));
    expect(registry.fits).not.toHaveBeenCalledWith('b');

    act(() => void releaseSizeHold('b', later));
    expect(registry.resizes).toEqual([{ id: 'b', cols: 39, rows: 28 }]);
  });

  it('stays held for an earlier session still attached when a later one lets go', () => {
    mount();
    holdAtPhoneSize('b');
    const later = { holder: 'session-b', label: 'Pixel', lease: '1', serviceId: 'service-1', cols: 40, rows: 20 };
    act(() => holdSize('b', later));
    act(() => void releaseSizeHold('b', later));
    expect(registry.fits).not.toHaveBeenCalledWith('b');
    expect(strip()!.textContent).toContain('Sized for iPhone');

    act(() => void releaseSizeHold('b', PHONE));
    expect(registry.resizes).toEqual([{ id: 'b', cols: 39, rows: 28 }]);
  });

  it('shows a strip naming the holder, only while held', () => {
    mount();
    expect(strip()).toBeNull();
    holdAtPhoneSize('b');
    expect(strip()!.textContent).toContain('Sized for iPhone');
    expect(strip()!.querySelector('button')!.getAttribute('aria-label')).toBe(
      'Disconnect iPhone and resize this pane',
    );
    act(() => void releaseSizeHold('b', PHONE));
    expect(strip()).toBeNull();
  });

  it('names the newest holder and counts the rest', () => {
    mount();
    holdAtPhoneSize('b');
    act(() => holdSize('b', { holder: 'session-b', label: 'Pixel', lease: '1', serviceId: 'service-1', cols: 40, rows: 20 }));
    expect(strip()!.textContent).toContain('Sized for Pixel +1');
    expect(strip()!.querySelector('button')!.getAttribute('aria-label')).toBe(
      'Disconnect iPhone, Pixel and resize this pane',
    );
    // A resize makes its session the newest again: the pane is at its size.
    act(() => holdSize('b', PHONE));
    expect(strip()!.textContent).toContain('Sized for iPhone +1');
  });

  it('renders the label as text, never markup', () => {
    mount();
    act(() => holdSize('b', { ...PHONE, label: '<img src=x onerror=alert(1)>' }));
    expect(strip()!.querySelector('img')).toBeNull();
    expect(strip()!.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('takes the pane back: ends its holder at the Burrow, then re-fits', async () => {
    const commands: Array<{ cmd: string; params: unknown }> = [];
    // Only the Burrow link: Take back reaches for nothing else.
    setPlatform({
      burrow: {
        command: async (cmd: string, params?: unknown) => {
          commands.push({ cmd, params });
          return { ended: true };
        },
        respond: () => {},
        notify: () => {},
        on: () => () => {},
      },
    } as unknown as PlatformAdapter);
    mount();
    holdAtPhoneSize('b');

    await act(async () => {
      strip()!.querySelector('button')!.click();
    });
    expect(commands).toEqual([{ cmd: 'takeBack', params: { holder: 'session-a' } }]);
    expect(getSizeHolds('b')).toEqual([]);
    expect(strip()).toBeNull();
    expect(registry.resizes).toEqual([{ id: 'b', cols: 39, rows: 28 }]);
  });

  it('takes the pane back from every session holding it, then re-fits', async () => {
    const commands: Array<{ cmd: string; params: unknown }> = [];
    setPlatform({
      burrow: {
        command: async (cmd: string, params?: unknown) => {
          commands.push({ cmd, params });
          return { ended: true };
        },
        respond: () => {},
        notify: () => {},
        on: () => () => {},
      },
    } as unknown as PlatformAdapter);
    mount();
    holdAtPhoneSize('b');
    act(() => holdSize('b', { holder: 'session-b', label: 'Pixel', lease: '1', serviceId: 'service-1', cols: 40, rows: 20 }));

    await act(async () => {
      strip()!.querySelector('button')!.click();
    });
    expect(commands).toEqual([
      { cmd: 'takeBack', params: { holder: 'session-a' } },
      { cmd: 'takeBack', params: { holder: 'session-b' } },
    ]);
    expect(getSizeHolds('b')).toEqual([]);
    expect(strip()).toBeNull();
    expect(registry.resizes).toEqual([{ id: 'b', cols: 39, rows: 28 }]);
  });
});
