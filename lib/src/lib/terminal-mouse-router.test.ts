import { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachTerminalMouseRouter, TERMINAL_TAP_EVENT } from './terminal-mouse-router';
import {
  __resetMouseSelectionForTests,
  beginDrag,
  endDrag,
  extendSelectionToToken,
  getMouseSelectionState,
  setMouseReporting,
  setOverride,
} from './mouse-selection';
import type { TerminalOverlayDims } from './terminal-store';
import { fakeXterm } from './copy-text-fixtures';

class ListenerHost {
  private readonly listeners = new Map<string, Array<(ev: MouseEvent | PointerEvent) => void>>();

  addEventListener(type: string, listener: (ev: MouseEvent | PointerEvent) => void): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (ev: MouseEvent | PointerEvent) => void): void {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(type, listeners.filter((l) => l !== listener));
  }

  emit(type: string, ev: FakeMouseEvent | FakePointerEvent): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(ev);
    }
  }
}

class FakeElement extends ListenerHost {
  setPointerCapture = vi.fn();
  releasePointerCapture = vi.fn();
  querySelector = vi.fn();
  dispatchEvent = vi.fn();
  readonly classes = new Set<string>();
  classList = { contains: (name: string) => this.classes.has(name) };

  getBoundingClientRect(): Pick<DOMRect, 'left' | 'top'> {
    return { left: 0, top: 0 };
  }
}

type FakeMouseEvent = MouseEvent & {
  preventDefault: ReturnType<typeof vi.fn>;
  stopPropagation: ReturnType<typeof vi.fn>;
  stopImmediatePropagation: ReturnType<typeof vi.fn>;
};

type FakePointerEvent = PointerEvent & FakeMouseEvent;

function mouseEvent(overrides: Partial<MouseEvent> = {}): FakeMouseEvent {
  return {
    button: 0,
    clientX: 5,
    clientY: 5,
    altKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  } as FakeMouseEvent;
}

function pointerEvent(overrides: Partial<PointerEvent> = {}): FakePointerEvent {
  return {
    ...mouseEvent(overrides),
    pointerId: 1,
    pointerType: 'touch',
    isPrimary: true,
    ...overrides,
  } as FakePointerEvent;
}

const dims: TerminalOverlayDims = {
  cols: 80,
  rows: 24,
  viewportY: 0,
  baseY: 0,
  elementLeft: 0,
  elementTop: 0,
  elementWidth: 800,
  elementHeight: 240,
  cellWidth: 10,
  cellHeight: 10,
  gridLeft: 0,
  gridTop: 0,
};

/** `rows` are the buffer's text, for presses that read it. */
function createHarness(windowHost: ListenerHost, rows?: readonly string[], shiftClaimsMouse = false) {
  const element = new FakeElement();
  const screen = new FakeElement();
  element.querySelector.mockReturnValue(screen);
  const terminal = {
    cols: 80,
    clearSelection: vi.fn(),
    hasSelection: vi.fn(() => false),
    focus: vi.fn(),
    buffer: rows ? fakeXterm(rows).buffer : {
      active: {
        getLine: vi.fn(() => ({ length: 0, translateToString: () => '' })),
      },
    },
  };
  const cleanup = attachTerminalMouseRouter({
    id: 't1',
    terminal: terminal as never,
    element: element as never,
    getOverlayDims: () => dims,
    shiftClaimsMouse,
  });
  return { cleanup, element, screen, terminal, windowHost };
}

let windowHost: ListenerHost;

beforeEach(() => {
  windowHost = new ListenerHost();
  vi.stubGlobal('window', windowHost);
});

afterEach(() => {
  vi.unstubAllGlobals();
  __resetMouseSelectionForTests();
});

describe('terminal-mouse-router: override suppression', () => {
  it('suppresses temporary override mousedown before xterm can handle it', () => {
    const { cleanup, element, terminal } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');
    setOverride('t1', 'temporary');

    const ev = mouseEvent();
    element.emit('mousedown', ev);

    expect(ev.preventDefault).toHaveBeenCalledOnce();
    expect(ev.stopPropagation).toHaveBeenCalledOnce();
    expect(ev.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(terminal.focus).toHaveBeenCalledOnce();
    cleanup();
  });

  it.each([
    ['the pressed link, with no hover', 5, true],
    ['a different cell', 245, false],
  ] as const)('claims a reporting program’s link press and releases on %s', async (_, clientX, activates) => {
    const activate = vi.fn();
    const terminal = new Terminal({ linkHandler: { activate } });
    const uri = 'https://github.com/diffplug/dormouse';
    await new Promise<void>(done => terminal.write(`\x1b[?1003h\x1b]8;;${uri}\x07Dormouse on GitHub\x1b]8;;\x07`, done));
    const element = new FakeElement();
    const screen = new FakeElement();
    element.querySelector.mockReturnValue(screen);
    const cleanup = attachTerminalMouseRouter({ id: 't1', terminal, element: element as never, getOverlayDims: () => dims, shiftClaimsMouse: true });
    setMouseReporting('t1', 'any');

    const down = mouseEvent({ detail: 1 });
    element.emit('mousedown', down);
    screen.emit('mousedown', down);
    expect(down.stopPropagation).toHaveBeenCalledOnce();
    expect(activate).not.toHaveBeenCalled();

    const up = mouseEvent({ clientX, composedPath: () => [screen as unknown as HTMLElement] });
    windowHost.emit('mouseup', up);
    expect(up.stopPropagation).toHaveBeenCalledOnce();
    if (activates) expect(activate).toHaveBeenCalledExactlyOnceWith(up, uri, { start: { x: 1, y: 1 }, end: { x: 18, y: 1 } });
    else expect(activate).not.toHaveBeenCalled();
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
    terminal.dispose();
  });

  it('does not suppress live-region mouse events while reporting is active without an override', () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');

    const ev = mouseEvent();
    element.emit('mousedown', ev);

    expect(ev.preventDefault).not.toHaveBeenCalled();
    expect(ev.stopPropagation).not.toHaveBeenCalled();
    expect(ev.stopImmediatePropagation).not.toHaveBeenCalled();
    cleanup();
  });

  it('shadows a drag the program owns without touching its events (spec §3.8)', () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');

    const events = [mouseEvent({ clientX: 5, clientY: 5 }), mouseEvent({ clientX: 45, clientY: 25, buttons: 1 }), mouseEvent({ clientX: 45, clientY: 25 })];
    element.emit('mousedown', events[0]);
    windowHost.emit('mousemove', events[1]);
    windowHost.emit('mouseup', events[2]);

    for (const ev of events) expect(ev.preventDefault).not.toHaveBeenCalled();
    // x=45 sits mid-cell 4: its nearest boundary is the gap before it (§3.1).
    expect(getMouseSelectionState('t1').selection).toMatchObject({
      startRow: 0, startCol: 0, endRow: 2, endCol: 3, dragging: false, owner: 'program',
    });
    expect(getMouseSelectionState('t1').copyEditor).toBeNull();
    cleanup();
  });

  // Cells are 10px wide: a pointer at x selects up to the gap nearest x.
  const mouseDrag = (from: [number, number], to: [number, number]) => {
    const { cleanup, element } = createHarness(windowHost);
    element.emit('mousedown', mouseEvent({ clientX: from[0], clientY: from[1] }));
    windowHost.emit('mousemove', mouseEvent({ clientX: to[0], clientY: to[1], buttons: 1 }));
    windowHost.emit('mouseup', mouseEvent({ clientX: to[0], clientY: to[1] }));
    const sel = getMouseSelectionState('t1').selection;
    cleanup();
    return sel;
  };

  it('ends a drag released just past a character before the next one, either way (§3.1)', () => {
    // From the gap before cell 2 to just right of cell 5's right edge.
    expect(mouseDrag([19, 5], [61, 25])).toMatchObject({ startRow: 0, startCol: 2, endRow: 2, endCol: 5 });
    // The same span dragged upward: the earlier edge is the head now.
    expect(mouseDrag([61, 25], [19, 5])).toMatchObject({ startRow: 2, startCol: 5, endRow: 0, endCol: 2 });
  });

  it('shadows nothing for a program click that never crosses the drag threshold', () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');
    element.emit('mousedown', mouseEvent());
    windowHost.emit('mousemove', mouseEvent({ clientX: 6, buttons: 1 }));
    windowHost.emit('mouseup', mouseEvent({ clientX: 6 }));
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
  });

  it('clears the selection xterm.js made from a click that moved under the drag threshold', () => {
    const { cleanup, element, terminal } = createHarness(windowHost);
    element.emit('mousedown', mouseEvent());
    windowHost.emit('mousemove', mouseEvent({ clientX: 7, buttons: 1 }));
    // The unconsumed press reached xterm.js, which selected across the midpoint.
    terminal.hasSelection.mockReturnValue(true);
    windowHost.emit('mouseup', mouseEvent({ clientX: 7 }));
    expect(terminal.clearSelection).toHaveBeenCalledOnce();
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
  });

  it('suppresses pre-drag movement and clears temporary override after the paired mouseup', async () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');
    setOverride('t1', 'temporary');

    element.emit('mousedown', mouseEvent());

    const move = mouseEvent({ clientX: 6 });
    windowHost.emit('mousemove', move);
    expect(move.preventDefault).toHaveBeenCalledOnce();
    expect(getMouseSelectionState('t1').override).toBe('temporary');

    const up = mouseEvent();
    windowHost.emit('mouseup', up);
    expect(up.preventDefault).toHaveBeenCalledOnce();

    await Promise.resolve();
    expect(getMouseSelectionState('t1').override).toBe('off');
    cleanup();
  });

  it('keeps a temporary override across a right-click', async () => {
    // A right-click is not the paired primary click §2 ends the override on, and
    // the context menu is swallowed while an override is active — so ending it
    // here would cost the override and give the user nothing for it.
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');
    setOverride('t1', 'temporary');

    element.emit('mousedown', mouseEvent({ button: 2 }));
    element.emit('contextmenu', mouseEvent({ button: 2 }));
    windowHost.emit('mouseup', mouseEvent({ button: 2 }));

    await Promise.resolve();
    expect(getMouseSelectionState('t1').override).toBe('temporary');
    expect(getMouseSelectionState('t1').selection).toBeNull();

    // The next primary click still ends it.
    element.emit('mousedown', mouseEvent());
    windowHost.emit('mouseup', mouseEvent());
    await Promise.resolve();
    expect(getMouseSelectionState('t1').override).toBe('off');
    cleanup();
  });

  it('suppresses sticky override mousemove without clearing the override on mouseup', async () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');
    setOverride('t1', 'permanent');

    const move = mouseEvent();
    element.emit('mousemove', move);
    expect(move.preventDefault).toHaveBeenCalledOnce();

    element.emit('mousedown', mouseEvent());
    windowHost.emit('mouseup', mouseEvent());

    await Promise.resolve();
    expect(getMouseSelectionState('t1').override).toBe('permanent');
    cleanup();
  });

  it('suppresses wheel while an override is active', () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');
    setOverride('t1', 'permanent');

    const wheel = mouseEvent();
    element.emit('wheel', wheel);

    expect(wheel.preventDefault).toHaveBeenCalledOnce();
    expect(wheel.stopPropagation).toHaveBeenCalledOnce();
    expect(wheel.stopImmediatePropagation).toHaveBeenCalledOnce();
    cleanup();
  });

  it('selects text from a touch pointer drag using the terminal selection path', () => {
    const { cleanup, element, terminal } = createHarness(windowHost);

    const down = pointerEvent({ clientX: 5, clientY: 5 });
    element.emit('pointerdown', down);
    expect(down.preventDefault).toHaveBeenCalledOnce();
    expect(down.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(element.setPointerCapture).toHaveBeenCalledWith(1);
    expect(terminal.focus).toHaveBeenCalledOnce();

    const move = pointerEvent({ clientX: 25, clientY: 15 });
    windowHost.emit('pointermove', move);
    expect(move.preventDefault).toHaveBeenCalledOnce();
    expect(terminal.clearSelection).toHaveBeenCalledOnce();

    const dragging = getMouseSelectionState('t1').selection;
    expect(dragging).toMatchObject({
      startRow: 0,
      startCol: 0,
      endRow: 1,
      endCol: 1,
      dragging: true,
    });

    const up = pointerEvent({ clientX: 25, clientY: 15 });
    windowHost.emit('pointerup', up);
    expect(up.preventDefault).toHaveBeenCalledOnce();
    expect(element.releasePointerCapture).toHaveBeenCalledWith(1);

    expect(getMouseSelectionState('t1').selection).toMatchObject({
      startRow: 0,
      startCol: 0,
      endRow: 1,
      endCol: 1,
      dragging: false,
    });
    // Mouse-up opens the copy editor over what was dragged (spec §4).
    expect(getMouseSelectionState('t1').copyEditor).toMatchObject({ scope: 0, format: 'auto' });
    cleanup();
  });

  it('keeps a drag anchored to its text as scrollback trims shift the rows, and ends it once its row is trimmed away', () => {
    const { cleanup, element, terminal } = createHarness(windowHost);
    const marker = { line: 0, isDisposed: false, dispose: vi.fn() };
    Object.assign(terminal.buffer.active, { type: 'normal', baseY: 0, cursorY: 0 });
    Object.assign(terminal, { registerMarker: vi.fn((offset: number) => { marker.line = offset; return marker; }) });

    element.emit('mousedown', mouseEvent({ clientX: 5, clientY: 35 }));
    windowHost.emit('mousemove', mouseEvent({ clientX: 25, clientY: 55, buttons: 1 }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ startRow: 3, endRow: 5, dragging: true });

    // Two lines of output trim two rows off the top.
    marker.line = 1;
    windowHost.emit('mousemove', mouseEvent({ clientX: 25, clientY: 65, buttons: 1 }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ startRow: 1, endRow: 6, dragging: true });

    marker.isDisposed = true;
    windowHost.emit('mousemove', mouseEvent({ clientX: 25, clientY: 75, buttons: 1 }));
    expect(getMouseSelectionState('t1').selection).toBeNull();
    windowHost.emit('mouseup', mouseEvent({ clientX: 25, clientY: 75 }));
    expect(getMouseSelectionState('t1').copyEditor).toBeNull();
    cleanup();
  });

  it('starts a block selection from a double-tap-then-drag on touch', () => {
    const { cleanup, element } = createHarness(windowHost);

    // First tap: a quick press and release with no drag — leaves no selection.
    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointerup', pointerEvent({ clientX: 5, clientY: 5 }));
    expect(getMouseSelectionState('t1').selection).toBeNull();

    // Second tap immediately after, in the same spot, then drag → block shape.
    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));

    expect(getMouseSelectionState('t1').selection).toMatchObject({
      shape: 'block',
      dragging: true,
    });
    // A hardware keyboard event must not unlatch the touch gesture's shape.
    windowHost.emit('keydown', mouseEvent({ altKey: false }));
    expect(getMouseSelectionState('t1').selection?.shape).toBe('block');
    cleanup();
  });

  it.each([false, true])('keeps token extension through unrelated keys and mouse-up (Alt=%s)', (altKey) => {
    const { cleanup, element } = createHarness(windowHost);
    element.emit('mousedown', mouseEvent({ altKey }));
    windowHost.emit('mousemove', mouseEvent({ clientX: 25, clientY: 15, buttons: 1, altKey }));
    windowHost.emit('keydown', mouseEvent({ altKey }));
    extendSelectionToToken('t1', {
      kind: 'url', text: 'https://a.co', start: { row: 1, col: 0 }, end: { row: 1, col: 10 },
    });
    const extended = getMouseSelectionState('t1').selection;
    // Releasing e, or pressing/releasing another key, keeps the extended edge.
    windowHost.emit('keyup', mouseEvent({ altKey }));
    windowHost.emit('keydown', mouseEvent({ altKey }));
    windowHost.emit('keyup', mouseEvent({ altKey }));
    expect(getMouseSelectionState('t1').selection).toEqual(extended);
    windowHost.emit('mouseup', mouseEvent({ clientX: 25, clientY: 15, altKey }));
    expect(getMouseSelectionState('t1').selection).toEqual({ ...extended, dragging: false });
    cleanup();
  });

  it('recomputes pointer boundaries only when Alt changes the drag shape', () => {
    const { cleanup, element } = createHarness(windowHost);
    element.emit('mousedown', mouseEvent({ clientX: 19, clientY: 5 }));
    windowHost.emit('mousemove', mouseEvent({ clientX: 61, clientY: 25, buttons: 1 }));
    windowHost.emit('keydown', mouseEvent({ altKey: true }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ shape: 'block', startCol: 2, endCol: 5 });
    windowHost.emit('keyup', mouseEvent({ altKey: false }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ shape: 'linewise', startCol: 2, endCol: 5 });
    cleanup();
  });

  it('announces a touch press it owns that ends as a tap, and never a drag', () => {
    const { cleanup, element } = createHarness(windowHost);
    const taps = () => element.dispatchEvent.mock.calls
      .map(([event]) => event as CustomEvent)
      .filter((event) => event.type === TERMINAL_TAP_EVENT)
      .map((event) => [event.bubbles, event.detail]);

    element.emit('pointerdown', pointerEvent({ pointerId: 3, clientX: 5, clientY: 5 }));
    windowHost.emit('pointerup', pointerEvent({ pointerId: 3, clientX: 6, clientY: 5 }));
    expect(taps()).toEqual([[true, { pointerId: 3 }]]);

    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));
    windowHost.emit('pointerup', pointerEvent({ clientX: 25, clientY: 15 }));
    // Released away with no move reported between.
    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointerup', pointerEvent({ clientX: 25, clientY: 15 }));
    expect(taps()).toHaveLength(1);
    cleanup();
  });

  it('clears a finalized selection as soon as a new touch starts, before movement', () => {
    const { cleanup, element } = createHarness(windowHost);
    beginDrag('t1', { row: 0, col: 0, altKey: false });
    endDrag('t1');
    element.emit('pointerdown', pointerEvent());
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
  });

  it('keeps a single touch drag linewise when the taps are too far apart in time', () => {
    let now = 1000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { cleanup, element } = createHarness(windowHost);

    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointerup', pointerEvent({ clientX: 5, clientY: 5 }));

    now += 1000; // well beyond the double-tap window
    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));

    expect(getMouseSelectionState('t1').selection).toMatchObject({
      shape: 'linewise',
      dragging: true,
    });
    nowSpy.mockRestore();
    cleanup();
  });

  it('does not treat two quick consecutive drags as a double-tap', () => {
    const { cleanup, element } = createHarness(windowHost);

    // First interaction is a DRAG (not a tap), so it must not arm block mode.
    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));
    windowHost.emit('pointerup', pointerEvent({ clientX: 25, clientY: 15 }));

    // A second drag right after, nearby, stays linewise.
    element.emit('pointerdown', pointerEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));

    expect(getMouseSelectionState('t1').selection).toMatchObject({
      shape: 'linewise',
      dragging: true,
    });
    cleanup();
  });

  it('suppresses compatibility mouse events after a touch selection starts', () => {
    const { cleanup, element } = createHarness(windowHost);

    element.emit('pointerdown', pointerEvent());
    const mouseDown = mouseEvent();
    element.emit('mousedown', mouseDown);

    expect(mouseDown.preventDefault).toHaveBeenCalledOnce();
    expect(mouseDown.stopImmediatePropagation).toHaveBeenCalledOnce();
    cleanup();
  });

  it('does not select from non-primary touch pointers', () => {
    const { cleanup, element } = createHarness(windowHost);

    const down = pointerEvent({ isPrimary: false });
    element.emit('pointerdown', down);
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));

    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
  });

  it('does not steal touch pointer drags from a mouse-reporting TUI without override', () => {
    const { cleanup, element } = createHarness(windowHost);
    setMouseReporting('t1', 'vt200');

    const down = pointerEvent();
    element.emit('pointerdown', down);
    windowHost.emit('pointermove', pointerEvent({ clientX: 25, clientY: 15 }));

    expect(down.preventDefault).not.toHaveBeenCalled();
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
  });

  function mousePointer(overrides: Partial<PointerEvent> = {}): FakePointerEvent {
    return pointerEvent({ pointerType: 'mouse', ...overrides });
  }

  // Drives a left-button mouse press into an active selection drag (pendingDrag
  // and screen capture created on press; drag begins once movement crosses threshold).
  function startMouseDrag(element: FakeElement) {
    element.emit('pointerdown', mousePointer({ clientX: 5, clientY: 5 }));
    element.emit('mousedown', mouseEvent({ clientX: 5, clientY: 5 }));
    windowHost.emit('mousemove', mouseEvent({ clientX: 25, clientY: 15 }));
  }

  it('captures a plain click on xterm’s screen without suppressing its hyperlink events', () => {
    const { cleanup, element, screen } = createHarness(windowHost);
    const down = mouseEvent();
    const up = mouseEvent();

    element.emit('pointerdown', mousePointer());
    element.emit('mousedown', down);
    windowHost.emit('mousemove', mouseEvent({ clientX: 6, buttons: 1 }));
    windowHost.emit('pointerup', mousePointer({ clientX: 6 }));
    windowHost.emit('mouseup', up);

    expect(element.setPointerCapture).not.toHaveBeenCalled();
    expect(element.querySelector).toHaveBeenCalledWith('.xterm-screen');
    expect(screen.setPointerCapture).toHaveBeenCalledWith(1);
    expect(screen.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(down.stopPropagation).not.toHaveBeenCalled();
    expect(up.stopPropagation).not.toHaveBeenCalled();
    expect(getMouseSelectionState('t1').selection).toBeNull();
    cleanup();
  });

  it('captures before the first move so a drag can begin outside the iframe', () => {
    const { cleanup, element, screen } = createHarness(windowHost);

    element.emit('pointerdown', mousePointer({ clientY: 2 }));
    element.emit('mousedown', mouseEvent({ clientY: 2 }));
    expect(screen.setPointerCapture).toHaveBeenCalledWith(1);
    expect(getMouseSelectionState('t1').selection).toBeNull();

    windowHost.emit('mousemove', mouseEvent({ clientY: -20, buttons: 1 }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: true });
    cleanup();
  });

  it('does not capture the mouse pointer for non-left buttons', () => {
    const { cleanup, element, screen } = createHarness(windowHost);

    element.emit('pointerdown', mousePointer({ button: 2, clientX: 5, clientY: 5 }));
    element.emit('mousedown', mouseEvent({ button: 2, clientX: 5, clientY: 5 }));
    windowHost.emit('mousemove', mouseEvent({ button: 2, clientX: 25, clientY: 15 }));

    expect(element.setPointerCapture).not.toHaveBeenCalled();
    expect(screen.setPointerCapture).not.toHaveBeenCalled();
    cleanup();
  });

  it('finalizes a mouse drag from a captured pointerup when the button is released outside the iframe', () => {
    vi.useFakeTimers();
    const { cleanup, element, screen } = createHarness(windowHost);

    startMouseDrag(element);
    expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: true });

    // Released outside the iframe: only the captured pointerup reaches us, never
    // the compatibility mouseup. The deferred finalize ends the drag in place.
    windowHost.emit('pointerup', mousePointer({ clientX: 500, clientY: 500 }));
    expect(screen.releasePointerCapture).toHaveBeenCalledWith(1);
    expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: true });

    vi.runAllTimers();
    expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: false });

    vi.useRealTimers();
    cleanup();
  });

  it('does not finish a replacement drag after the old router detaches', () => {
    vi.useFakeTimers();
    const old = createHarness(windowHost);
    startMouseDrag(old.element);
    windowHost.emit('pointerup', mousePointer({ clientX: 500, clientY: 500 }));
    old.cleanup();
    const next = createHarness(windowHost);
    try {
      startMouseDrag(next.element);
      vi.runAllTimers();
      expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: true });
    } finally {
      next.cleanup();
      vi.useRealTimers();
    }
  });

  it('lets the inside mouseup finalize and no-ops the deferred pointerup finalize', () => {
    vi.useFakeTimers();
    const { cleanup, element } = createHarness(windowHost);

    startMouseDrag(element);

    // Released inside: pointerup is followed by the compatibility mouseup, which
    // finalizes through the normal path and cancels the deferred finalize.
    windowHost.emit('pointerup', mousePointer({ clientX: 25, clientY: 15 }));
    windowHost.emit('mouseup', mouseEvent({ clientX: 25, clientY: 15 }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: false });

    // The deferred finalize must be a harmless no-op now.
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(getMouseSelectionState('t1').selection).toMatchObject({ dragging: false });

    vi.useRealTimers();
    cleanup();
  });
});

describe('terminal-mouse-router: multi-click', () => {
  const ROWS = ['$ cat --oneline', 'second row'];

  /** One press and release at column 8 of row 0, the press dispatched as the
   *  DOM does: the wrapper's capture, then the screen's bubble. */
  function click(h: ReturnType<typeof createHarness>, detail: number, over: Partial<MouseEvent> = {}) {
    const down = mouseEvent({ clientX: 85, clientY: 5, detail, ...over });
    h.element.emit('mousedown', down);
    h.screen.emit('mousedown', down);
    windowHost.emit('mouseup', mouseEvent({ clientX: 85, clientY: 5, detail, ...over }));
    return down;
  }

  it('selects the double-clicked word as the terminal’s own selection, its editor open, xterm’s selection never reached', () => {
    const h = createHarness(windowHost, ROWS);
    expect(click(h, 1).stopPropagation).not.toHaveBeenCalled();
    const down = click(h, 2);
    // Column 8 is in "--oneline", columns 6 to 14.
    expect(getMouseSelectionState('t1').selection).toMatchObject({ startRow: 0, startCol: 6, endRow: 0, endCol: 14, dragging: false, shape: 'linewise' });
    expect(getMouseSelectionState('t1').selection?.owner).toBeUndefined();
    expect(getMouseSelectionState('t1').copyEditor?.scopes[0].span).toEqual({ start: { row: 0, col: 6 }, end: { row: 0, col: 14 }, block: false });
    // Stopped at the screen, after xterm's linkifier there saw it.
    expect(down.preventDefault).toHaveBeenCalledOnce();
    expect(down.stopPropagation).toHaveBeenCalledOnce();
    expect(down.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(h.terminal.focus).toHaveBeenCalled();
    h.cleanup();
  });

  it('selects the triple-clicked line', () => {
    const h = createHarness(windowHost, ROWS);
    click(h, 1);
    click(h, 2);
    click(h, 3);
    expect(getMouseSelectionState('t1').selection).toMatchObject({ startRow: 0, startCol: 0, endRow: 0, endCol: 14, dragging: false });
    expect(getMouseSelectionState('t1').copyEditor).not.toBeNull();
    h.cleanup();
  });

  it('leaves a double-clicked link to the link, xterm still kept from selecting it', () => {
    const h = createHarness(windowHost, ROWS);
    h.screen.classes.add('xterm-cursor-pointer');
    const down = click(h, 2);
    expect(getMouseSelectionState('t1').selection).toBeNull();
    expect(down.stopPropagation).toHaveBeenCalledOnce();
    h.cleanup();
  });

  it('keeps a Shift-click from xterm’s selection without selecting', () => {
    const h = createHarness(windowHost, ROWS);
    click(h, 1);
    const down = click(h, 1, { shiftKey: true });
    expect(down.stopPropagation).toHaveBeenCalledOnce();
    expect(getMouseSelectionState('t1').selection).toBeNull();
    h.cleanup();
  });

  it('drags from a double-click’s press as from any other', () => {
    const h = createHarness(windowHost, ROWS);
    const down = mouseEvent({ clientX: 85, clientY: 5, detail: 2 });
    h.element.emit('mousedown', down);
    h.screen.emit('mousedown', down);
    windowHost.emit('mousemove', mouseEvent({ clientX: 41, clientY: 15, buttons: 1 }));
    windowHost.emit('mouseup', mouseEvent({ clientX: 41, clientY: 15 }));
    expect(getMouseSelectionState('t1').selection).toMatchObject({ startRow: 0, startCol: 8, endRow: 1, endCol: 3, dragging: false });
    h.cleanup();
  });

  it('leaves a program’s double-click to the program', () => {
    const h = createHarness(windowHost, ROWS);
    setMouseReporting('t1', 'vt200');
    const down = click(h, 2);
    expect(getMouseSelectionState('t1').selection).toBeNull();
    expect(down.stopPropagation).not.toHaveBeenCalled();
    expect(down.preventDefault).not.toHaveBeenCalled();
    h.cleanup();
  });
});

describe('terminal-mouse-router: Shift over a reporting program (§6.1)', () => {
  /** A Shift-held press, move, and release, every event kept for inspection. */
  function shiftGesture(shiftClaimsMouse: boolean, to: [number, number]) {
    const h = createHarness(windowHost, undefined, shiftClaimsMouse);
    setMouseReporting('t1', 'vt200');
    const events = [
      mouseEvent({ clientX: 5, clientY: 5, shiftKey: true }),
      mouseEvent({ clientX: to[0], clientY: to[1], shiftKey: true, buttons: 1 }),
      mouseEvent({ clientX: to[0], clientY: to[1], shiftKey: true }),
    ];
    h.element.emit('mousedown', events[0]);
    windowHost.emit('mousemove', events[1]);
    windowHost.emit('mouseup', events[2]);
    return { h, events };
  }

  it('makes a Shift-drag the terminal’s own selection, its editor open, none of it reaching xterm', () => {
    const { h, events } = shiftGesture(true, [45, 25]);
    expect(getMouseSelectionState('t1').selection).toMatchObject({ startRow: 0, startCol: 0, endRow: 2, endCol: 3, dragging: false });
    expect(getMouseSelectionState('t1').selection?.owner).toBeUndefined();
    expect(getMouseSelectionState('t1').copyEditor).not.toBeNull();
    for (const ev of events) expect(ev.stopImmediatePropagation).toHaveBeenCalled();
    h.cleanup();
  });

  it('keeps a Shift-click from the program and from xterm alike', () => {
    const { h, events } = shiftGesture(true, [6, 5]);
    expect(getMouseSelectionState('t1').selection).toBeNull();
    for (const ev of events) expect(ev.stopImmediatePropagation).toHaveBeenCalled();
    h.cleanup();
  });

  it('leaves a Shift-drag to the program where Shift does not claim the mouse (macOS)', () => {
    const { h, events } = shiftGesture(false, [45, 25]);
    expect(getMouseSelectionState('t1').selection).toMatchObject({ owner: 'program' });
    for (const ev of events) expect(ev.preventDefault).not.toHaveBeenCalled();
    h.cleanup();
  });
});
