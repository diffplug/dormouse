/**
 * @vitest-environment jsdom
 */
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MobileTerminalUi, paneMouseOverride, type MobileTerminalSessionItem, type MobileTerminalTouchMode, type MobileTerminalUiProps } from './MobileTerminalUi';
import { setNativeFieldValue } from '../lib/dom';
import { pointerEvent, PortalAnchoredButton } from './wall/wall-test-utils';
import * as registry from '../lib/terminal-registry';
import * as activity from '../lib/session-activity-store';
import * as gestureMenu from '../lib/mobile-gesture-menu';
import { getMouseSelectionState, setSelection } from '../lib/mouse-selection';
import { beginClipboardAttempt, dismissClipboardFailure, reportClipboardFailure } from '../lib/clipboard-failure';
import type { Terminal } from '@xterm/xterm';

const EPISODE = { id: 'episode-1', startedAt: Date.now() };

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function renderMobileTerminal({
  touchMode,
  onMouseEvent,
}: {
  touchMode: MobileTerminalTouchMode;
  onMouseEvent: (event: MouseEvent) => void;
}): { terminal: HTMLDivElement; setTouchMode: (mode: MobileTerminalTouchMode) => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);

  const renderWith = (mode: MobileTerminalTouchMode) => {
    act(() => {
      root.render(
        <StrictMode>
          <MobileTerminalUi
            activeTouchMode={mode}
            cursorTouchAvailable
            terminal={<div data-testid="terminal" />}
          />
        </StrictMode>,
      );
    });
  };

  renderWith(touchMode);

  const terminal = container.querySelector<HTMLDivElement>('[data-testid="terminal"]');
  if (!terminal) throw new Error('missing terminal test node');
  terminal.addEventListener('mousedown', onMouseEvent);
  terminal.addEventListener('mousemove', onMouseEvent);
  terminal.addEventListener('mouseup', onMouseEvent);

  return { terminal, setTouchMode: renderWith };
}

let roots: Root[] = [];
let setPointerCapture: ReturnType<typeof vi.fn>;
let releasePointerCapture: ReturnType<typeof vi.fn>;

function mockElementFromPoint(element: Element): void {
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: vi.fn(() => element),
  });
}

beforeEach(() => {
  setPointerCapture = vi.fn();
  releasePointerCapture = vi.fn();
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: vi.fn(() => null),
  });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: setPointerCapture,
  });
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
    configurable: true,
    value: releasePointerCapture,
  });
});

afterEach(() => {
  for (const root of roots) {
    act(() => root.unmount());
  }
  roots = [];
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'elementFromPoint');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** One mount of the whole composition, shared by every suite below. */
function renderUi(props: Partial<MobileTerminalUiProps> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const renderWith = (nextProps: Partial<MobileTerminalUiProps>) => act(() => root.render(
    <StrictMode>
      <MobileTerminalUi terminal={<div data-testid="terminal" />} {...nextProps} />
    </StrictMode>,
  ));
  renderWith(props);
  // A name less the hint of the key that presses it.
  const button = (name: string) => [...container.querySelectorAll('button')]
    .find((b) => (b.getAttribute('aria-label') ?? b.textContent)?.replace(/^\[[^\]]+\] /, '') === name) ?? null;
  return {
    container,
    terminal: container.querySelector<HTMLDivElement>('[data-testid="terminal"]')!,
    typeButton: button('Type')!,
    button,
    field: () => container.querySelector<HTMLTextAreaElement | HTMLInputElement>('[data-mobile-composer] textarea, [data-mobile-composer] input:not([type="checkbox"])'),
    passwordBox: () => container.querySelector<HTMLInputElement>('[data-mobile-composer] input[type="checkbox"]'),
    renderWith,
  };
}

function keydown(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => target.dispatchEvent(event));
  return event;
}

describe('MobileTerminalUi composer', () => {
  it('opens and focuses its field inside the Type tap, so iOS raises its keyboard', () => {
    const { typeButton, field } = renderUi();
    expect(field()).toBeNull();
    act(() => typeButton.click());
    expect(document.activeElement).toBe(field());
    expect(typeButton.getAttribute('aria-pressed')).toBe('true');
  });

  it('sends the text through the paste path, then Enter, and closes', async () => {
    const order: string[] = [];
    const onPaste = vi.fn(async (text?: string) => { order.push(`paste ${text}`); });
    const onSendInput = vi.fn((data: string) => { order.push(JSON.stringify(data)); });
    const { typeButton, field, button } = renderUi({ onPaste, onSendInput });
    act(() => typeButton.click());
    act(() => setNativeFieldValue(field()!, 'git status\ngit log'));
    await act(async () => button('Send')!.click());
    expect(order).toEqual(['paste git status\ngit log', '"\\r"']);
    expect(field()).toBeNull();
  });

  it('types a password raw, never as a paste, and forgets the checkbox once sent', async () => {
    const onPaste = vi.fn();
    const onSendInput = vi.fn();
    const { typeButton, field, passwordBox, button } = renderUi({ onPaste, onSendInput });
    act(() => typeButton.click());
    act(() => setNativeFieldValue(field()!, 'hunter2'));
    act(() => passwordBox()!.click());
    // The text survives the swap into a masked field, which takes focus.
    expect(field()).toMatchObject({ type: 'password', value: 'hunter2' });
    expect(document.activeElement).toBe(field());
    await act(async () => button('Send')!.click());
    expect(onSendInput.mock.calls).toEqual([['hunter2'], ['\r']]);
    expect(onPaste).not.toHaveBeenCalled();
    act(() => typeButton.click());
    expect(passwordBox()!.checked).toBe(false);
  });

  it('sends a password on Enter', () => {
    const onSendInput = vi.fn();
    const { typeButton, field, passwordBox } = renderUi({ onSendInput });
    act(() => typeButton.click());
    act(() => passwordBox()!.click());
    act(() => setNativeFieldValue(field()!, 'pw'));
    keydown(field()!, { key: 'Enter' });
    expect(onSendInput.mock.calls).toEqual([['pw'], ['\r']]);
  });

  it('cancels on Esc and sends on Ctrl+Enter or Command+Enter, a plain Enter left to the text', () => {
    const onSendInput = vi.fn();
    const { typeButton, field, passwordBox } = renderUi({ onSendInput });
    act(() => typeButton.click());
    act(() => setNativeFieldValue(field()!, 'ls'));
    expect(keydown(field()!, { key: 'Enter' }).defaultPrevented).toBe(false);
    keydown(field()!, { key: 'Escape' });
    expect(field()).toBeNull();
    act(() => typeButton.click());
    keydown(field()!, { key: 'Enter', ctrlKey: true });
    act(() => typeButton.click());
    act(() => setNativeFieldValue(field()!, 'pwd'));
    keydown(field()!, { key: 'Enter', metaKey: true });
    // A password's own Enter sends it once.
    act(() => typeButton.click());
    act(() => passwordBox()!.click());
    act(() => setNativeFieldValue(field()!, 'pw'));
    keydown(field()!, { key: 'Enter', metaKey: true });
    expect(onSendInput.mock.calls).toEqual([['ls'], ['\r'], ['pwd'], ['\r'], ['pw'], ['\r']]);
  });

  it('keeps the text across Cancel, and offers no Send while empty', () => {
    const onSendInput = vi.fn();
    const { typeButton, field, button } = renderUi({ onSendInput });
    act(() => typeButton.click());
    expect(button('Send')!.disabled).toBe(true);
    act(() => setNativeFieldValue(field()!, 'rm -rf build'));
    act(() => button('Cancel')!.click());
    expect(field()).toBeNull();
    expect(onSendInput).not.toHaveBeenCalled();
    act(() => typeButton.click());
    expect(field()!.value).toBe('rm -rf build');
  });

  it('starts empty after a Send, and never keeps a password across Cancel', async () => {
    const { typeButton, field, passwordBox, button } = renderUi({ onSendInput: vi.fn() });
    act(() => typeButton.click());
    act(() => setNativeFieldValue(field()!, 'ls'));
    await act(async () => button('Send')!.click());
    act(() => typeButton.click());
    expect(field()!.value).toBe('');

    act(() => setNativeFieldValue(field()!, 'hunter2'));
    act(() => passwordBox()!.click());
    act(() => button('Cancel')!.click());
    act(() => typeButton.click());
    expect(field()).toMatchObject({ type: 'textarea', value: '' });
  });

  it('closes when the consumer opens the Sessions screen', () => {
    const { typeButton, field, renderWith } = renderUi({ activeView: 'terminal' });
    act(() => typeButton.click());
    renderWith({ activeView: 'sessions' });
    renderWith({ activeView: 'terminal' });
    expect(field()).toBeNull();
  });

  it('pans the terminal above the OS keyboard instead of resizing it', () => {
    const listeners = new Map<string, () => void>();
    const viewport = {
      offsetTop: 0,
      height: 800,
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
    vi.stubGlobal('visualViewport', viewport);
    const { typeButton, terminal } = renderUi();
    const host = terminal.parentElement!.parentElement!;
    Object.defineProperty(host, 'offsetTop', { configurable: true, value: 0 });
    Object.defineProperty(host, 'offsetHeight', { configurable: true, value: 760 });
    act(() => typeButton.click());
    expect(host.style.transform).toBe('');
    viewport.height = 460;
    act(() => listeners.get('resize')!());
    expect(host.style.transform).toBe('translateY(-300px)');
    vi.unstubAllGlobals();
  });
});

function nativePaste(target: EventTarget, text: string): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } });
  act(() => target.dispatchEvent(event));
  return event;
}

describe('MobileTerminalUi physical keyboard', () => {
  it('routes a native paste through paste handling without typing or rereading it', () => {
    const onPaste = vi.fn();
    const onSendInput = vi.fn();
    renderUi({ onPaste, onSendInput });
    expect(nativePaste(document.body, 'first\nsecond').defaultPrevented).toBe(true);
    expect(onPaste).toHaveBeenCalledExactlyOnceWith('first\nsecond');
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it('leaves a native paste to the open composer', () => {
    const onPaste = vi.fn();
    const { typeButton, field } = renderUi({ onPaste });
    act(() => typeButton.click());
    expect(nativePaste(field()!, 'typed').defaultPrevented).toBe(false);
    expect(nativePaste(document.body, 'behind the box').defaultPrevented).toBe(false);
    expect(onPaste).not.toHaveBeenCalled();
  });

  it('leaves a native paste to a field inside the terminal area', () => {
    const onPaste = vi.fn();
    const { container } = renderUi({ onPaste, terminal: <input data-testid="rename" /> });
    expect(nativePaste(container.querySelector('[data-testid="rename"]')!, 'renamed').defaultPrevented).toBe(false);
    expect(onPaste).not.toHaveBeenCalled();
  });

  it('pastes nothing while the Sessions screen covers the terminal', () => {
    const onPaste = vi.fn();
    renderUi({ onPaste, defaultView: 'sessions' });
    expect(nativePaste(document.body, 'behind the list').defaultPrevented).toBe(false);
    expect(onPaste).not.toHaveBeenCalled();
  });

  it('leaves keys, touches, and the screen to a shown browser', () => {
    const onSendInput = vi.fn();
    const { container, terminal, button } = renderUi({ browserShown: true, onSendInput });
    expect(button('Type')).toBeNull();
    expect(button('Gestures')).toBeNull();
    expect(keydown(document.body, { key: 'a' }).defaultPrevented).toBe(false);
    expect(container.querySelector('.touch-none')).toBeNull();
    const press = pointerEvent('pointerdown');
    act(() => void terminal.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(false);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it('types into the terminal while nothing is focused', () => {
    const onSendInput = vi.fn();
    renderUi({ onSendInput });
    const sent = ['a', 'Enter', 'ArrowUp', 'Tab', '😀'].map((key) => keydown(document.body, { key }).defaultPrevented);
    keydown(document.body, { key: 'c', ctrlKey: true });
    expect(sent).toEqual([true, true, true, true, true]);
    expect(onSendInput.mock.calls).toEqual([['a'], ['\r'], ['\x1b[A'], ['\t'], ['😀'], ['\x03']]);
  });

  it('gives an open copy editor its own keys first', () => {
    const onSendInput = vi.fn();
    renderUi({ onSendInput, sessions: [{ id: 'copying', title: 'shell', active: true, episode: null }] });
    const selection = { startRow: 0, startCol: 0, endRow: 0, endCol: 4, shape: 'linewise' as const, dragging: false };
    act(() => setSelection('copying', selection, { buffer: {} as never, scopes: [], scope: 0, format: 'auto', overrides: {} }));
    expect(keydown(document.body, { key: 'f' }).defaultPrevented).toBe(true);
    expect(getMouseSelectionState('copying').copyEditor?.format).not.toBe('auto');
    keydown(document.body, { key: 'Escape' });
    expect(getMouseSelectionState('copying').selection).toBeNull();
    keydown(document.body, { key: 'f' });
    expect(onSendInput.mock.calls).toEqual([['f']]);
  });

  it('leaves keys and pastes to the page while inert', () => {
    const onSendInput = vi.fn();
    const onPaste = vi.fn();
    const { container } = renderUi({ onSendInput, onPaste });
    container.setAttribute('inert', '');
    expect(keydown(document.body, { key: ' ' }).defaultPrevented).toBe(false);
    expect(nativePaste(document.body, 'page text').defaultPrevented).toBe(false);
    expect(onSendInput).not.toHaveBeenCalled();
    expect(onPaste).not.toHaveBeenCalled();
  });

  it('sends the arrows, Home and End in their application form while the program set DECCKM', () => {
    const onSendInput = vi.fn();
    const modes = { applicationCursorKeysMode: true };
    vi.spyOn(registry, 'getTerminalInstance').mockReturnValue({ modes } as unknown as Terminal);
    renderUi({ onSendInput, sessions: [{ id: 'pane-a', title: 'htop', active: true, episode: null }] });
    for (const key of ['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft', 'Home', 'End', 'PageUp']) keydown(document.body, { key });
    modes.applicationCursorKeysMode = false;
    keydown(document.body, { key: 'ArrowUp' });
    expect(onSendInput.mock.calls).toEqual([
      ['\x1bOA'], ['\x1bOB'], ['\x1bOC'], ['\x1bOD'], ['\x1bOH'], ['\x1bOF'], ['\x1b[5~'], ['\x1b[A'],
    ]);
  });

  it('sends Shift+Enter in its kitty form only while the program has kitty flags pushed', () => {
    const onSendInput = vi.fn();
    const kittyKeyboard = { flags: 1 };
    vi.spyOn(registry, 'getTerminalInstance').mockReturnValue({ modes: {}, _core: { coreService: { kittyKeyboard } } } as unknown as Terminal);
    renderUi({ onSendInput, sessions: [{ id: 'pane-a', title: 'claude', active: true, episode: null }] });
    keydown(document.body, { key: 'Enter', shiftKey: true });
    kittyKeyboard.flags = 0;
    keydown(document.body, { key: 'Enter', shiftKey: true });
    expect(onSendInput.mock.calls).toEqual([['\x1b[13;2u'], ['\r']]);
  });

  it('leaves named keys, Command chords, and IME composition to the page', () => {
    const onSendInput = vi.fn();
    renderUi({ onSendInput });
    for (const init of [
      { key: 'Shift' }, { key: 'F1' }, { key: 'v', metaKey: true }, { key: 'v', ctrlKey: true }, { key: 'V', ctrlKey: true, shiftKey: true },
      { key: 'a', isComposing: true }, { key: 'a', keyCode: 229 },
    ]) {
      expect(keydown(document.body, init).defaultPrevented).toBe(false);
    }
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it('leaves keys to a focused control or field, the composer included', () => {
    const onSendInput = vi.fn();
    const { typeButton, field } = renderUi({ onSendInput });
    keydown(typeButton, { key: 'Enter' });
    act(() => typeButton.click());
    keydown(field()!, { key: 'a' });
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it('types nothing while the Sessions screen covers the terminal', () => {
    const onSendInput = vi.fn();
    renderUi({ onSendInput, defaultView: 'sessions' });
    keydown(document.body, { key: 'a' });
    expect(onSendInput).not.toHaveBeenCalled();
  });

  // iOS lets a page read the clipboard only from a tap, and a rose option is
  // picked by a drag, so the confirmation's button is that tap.
  it('pastes from the rose only through its confirmation\'s button', () => {
    const onPaste = vi.fn();
    const { container, terminal } = renderUi({ onPaste });
    vi.spyOn(gestureMenu, 'finishMobileGesture').mockReturnValue({
      state: gestureMenu.MOBILE_GESTURE_IDLE_STATE,
      action: { kind: 'paste' },
    });
    act(() => {
      terminal.dispatchEvent(pointerEvent('pointerdown'));
      terminal.dispatchEvent(pointerEvent('pointerup'));
    });
    expect(onPaste).not.toHaveBeenCalled();
    act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'Paste')!.click());
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  // A key answers it on the release of a press made while it shows, so a held
  // key's repeats never do; every other key does nothing, and none is typed.
  it('answers Paste\'s confirmation with Esc and Enter alone, typing nothing', () => {
    const onSendInput = vi.fn();
    const onPaste = vi.fn();
    const { container, terminal } = renderUi({ onSendInput, onPaste });
    vi.spyOn(gestureMenu, 'finishMobileGesture').mockReturnValue({
      state: gestureMenu.MOBILE_GESTURE_IDLE_STATE,
      action: { kind: 'paste' },
    });
    const ask = () => act(() => {
      terminal.dispatchEvent(pointerEvent('pointerdown'));
      terminal.dispatchEvent(pointerEvent('pointerup'));
    });
    const press = (init: KeyboardEventInit, target: EventTarget = document.body) => {
      keydown(target, init);
      act(() => target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, ...init, repeat: false })));
    };
    const open = () => container.querySelector('[role="dialog"]') !== null;
    ask();
    for (const init of [{ key: 'c', ctrlKey: true }, { key: 'a' }, { key: '1' }, { key: 'Enter', shiftKey: true }, { key: 'Enter', isComposing: true }, { key: 'Enter', repeat: true }]) press(init);
    // A focused button answers Enter itself.
    press({ key: 'Enter' }, container.querySelector('[role="dialog"] button')!);
    expect(open()).toBe(true);
    press({ key: 'Enter' });
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(open()).toBe(false);
    ask();
    press({ key: 'Escape' });
    expect(open()).toBe(false);
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it('takes a press outside Paste\'s confirmation as its cancel alone', () => {
    const onPaste = vi.fn();
    const { container, terminal } = renderUi({ onPaste });
    const begin = vi.spyOn(gestureMenu, 'beginMobileGesture');
    vi.spyOn(gestureMenu, 'finishMobileGesture').mockReturnValue({
      state: gestureMenu.MOBILE_GESTURE_IDLE_STATE,
      action: { kind: 'paste' },
    });
    act(() => {
      terminal.dispatchEvent(pointerEvent('pointerdown'));
      terminal.dispatchEvent(pointerEvent('pointerup'));
    });
    const outside = container.querySelector('[role="dialog"]')!.parentElement!;
    act(() => {
      outside.dispatchEvent(pointerEvent('pointerdown', { pointerId: 8 }));
      outside.dispatchEvent(pointerEvent('pointerup', { pointerId: 8 }));
    });
    expect(begin).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(onPaste).not.toHaveBeenCalled();
  });

  it('mounts a fresh rose for a press during the last one\'s exit', () => {
    const onSendInput = vi.fn();
    const { container, terminal } = renderUi({ onSendInput });
    const rose = () => container.querySelector('svg')?.parentElement;
    act(() => {
      terminal.dispatchEvent(pointerEvent('pointerdown'));
      terminal.dispatchEvent(pointerEvent('pointermove', { clientX: 10 + gestureMenu.RADIUS_SELECT + 1 }));
      terminal.dispatchEvent(pointerEvent('pointerup', { clientX: 10 + gestureMenu.RADIUS_SELECT + 1 }));
    });
    expect(onSendInput).toHaveBeenCalledTimes(1);
    const exiting = rose();
    expect(exiting).toBeTruthy();
    act(() => { terminal.dispatchEvent(pointerEvent('pointerdown', { pointerId: 8 })); });
    expect(rose()).toBeTruthy();
    expect(rose()).not.toBe(exiting);
  });

  it('opens no rose while the composer covers the top of the panned terminal', () => {
    const onSendInput = vi.fn();
    const { terminal, typeButton, field } = renderUi({ onSendInput });
    const begin = vi.spyOn(gestureMenu, 'beginMobileGesture');
    vi.spyOn(gestureMenu, 'finishMobileGesture').mockReturnValue({
      state: gestureMenu.MOBILE_GESTURE_IDLE_STATE,
      action: { kind: 'input', input: 'ctrlC' },
    });
    act(() => typeButton.click());
    act(() => {
      terminal.dispatchEvent(pointerEvent('pointerdown'));
      terminal.dispatchEvent(pointerEvent('pointerup'));
    });
    expect(begin).not.toHaveBeenCalled();
    expect(field()).not.toBeNull();
    expect(onSendInput).not.toHaveBeenCalled();
  });

  // Pocket moves to another Session when the active one closes on the computer.
  it('drops Paste\'s confirmation and closes the composer when the active Session changes under them', () => {
    const onSendInput = vi.fn();
    vi.spyOn(activity, 'acknowledgeSession').mockImplementation(() => {});
    const sessionsOn = (id: string) => ({ onSendInput, sessions: [{ id, title: id, active: true, episode: null }] });
    const { container, terminal, typeButton, field, renderWith } = renderUi(sessionsOn('pane-a'));
    vi.spyOn(gestureMenu, 'finishMobileGesture').mockReturnValue({
      state: gestureMenu.MOBILE_GESTURE_IDLE_STATE,
      action: { kind: 'paste' },
    });
    act(() => {
      terminal.dispatchEvent(pointerEvent('pointerdown'));
      terminal.dispatchEvent(pointerEvent('pointerup'));
    });
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    renderWith(sessionsOn('pane-b'));
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    act(() => typeButton.click());
    expect(field()).not.toBeNull();
    renderWith(sessionsOn('pane-c'));
    expect(field()).toBeNull();
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it('forgets a kept draft when the active Session changes, open or cancelled', () => {
    vi.spyOn(activity, 'acknowledgeSession').mockImplementation(() => {});
    const sessionsOn = (id: string) => ({ onSendInput: vi.fn(), sessions: [{ id, title: id, active: true, episode: null }] });
    const { typeButton, field, button, renderWith } = renderUi(sessionsOn('pane-a'));
    act(() => typeButton.click());
    act(() => setNativeFieldValue(field()!, 'rm -rf build'));
    act(() => button('Cancel')!.click());
    renderWith(sessionsOn('pane-b'));
    act(() => typeButton.click());
    expect(field()!.value).toBe('');

    act(() => setNativeFieldValue(field()!, 'git push'));
    renderWith(sessionsOn('pane-c'));
    act(() => typeButton.click());
    expect(field()!.value).toBe('');
  });
});

describe('MobileTerminalUi keyboard focus invariant', () => {
  it('makes a text input the terminal mounts later a non-keyboard target', async () => {
    const { terminal } = renderUi();
    const textarea = document.createElement('textarea');
    await act(async () => { terminal.appendChild(textarea); });
    expect([textarea.inputMode, textarea.autocomplete, textarea.readOnly, textarea.tabIndex]).toEqual(['none', 'off', true, -1]);
  });

  it('blurs a focused pane input on a touch, and again across the window Wall can restore focus in', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    const { terminal } = renderUi();
    const textarea = terminal.appendChild(document.createElement('textarea'));
    textarea.focus();
    act(() => terminal.dispatchEvent(pointerEvent('pointerdown')));
    expect(document.activeElement).not.toBe(textarea);
    for (const ms of [16, 50, 150]) {
      textarea.focus();
      act(() => vi.advanceTimersByTime(ms));
      expect(document.activeElement, `after ${ms} ms more`).not.toBe(textarea);
    }
  });
});

describe('MobileTerminalUi controls inside the host', () => {
  // `MobileWall`'s header sits inside the host; a press on its buttons is not pane content.
  it.each<MobileTerminalTouchMode>(['gestures', 'cursor'])('leaves a header button its own press in %s mode', (mode) => {
    const acknowledge = vi.spyOn(activity, 'acknowledgeSession');
    const { button: control } = renderUi({
      activeTouchMode: mode,
      cursorTouchAvailable: true,
      sessions: [{ id: 'pane-a', title: 'shell', active: true, episode: null }],
      terminal: <header><button type="button">Kill</button></header>,
    });
    const button = control('Kill')!;
    const down = pointerEvent('pointerdown');
    act(() => {
      button.dispatchEvent(down);
      button.dispatchEvent(pointerEvent('pointerup'));
    });
    expect(down.defaultPrevented).toBe(false);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  // A cancelled touchstart or touchend gets no click from the browser.
  it('leaves a header button its touch start and end in Mouse mode, but cancels the pane\'s', () => {
    const { button: control, container } = renderUi({
      activeTouchMode: 'cursor',
      cursorTouchAvailable: true,
      terminal: <div><header><button type="button">Kill</button></header><div data-testid="pane" /></div>,
    });
    const button = control('Kill')!;
    const pane = container.querySelector('[data-testid="pane"]')!;
    for (const type of ['touchstart', 'touchend']) {
      const onButton = new Event(type, { bubbles: true, cancelable: true });
      const onPane = new Event(type, { bubbles: true, cancelable: true });
      act(() => {
        button.dispatchEvent(onButton);
        pane.dispatchEvent(onPane);
      });
      expect(onButton.defaultPrevented, type).toBe(false);
      expect(onPane.defaultPrevented, type).toBe(true);
    }
  });
});

describe('MobileTerminalUi Sessions screen', () => {
  const SESSIONS: MobileTerminalSessionItem[] = [
    { id: 'a', title: 'server', active: true, episode: null },
    { id: 'b', title: 'tests', episode: null },
  ];

  it('selects a row and returns to the terminal', () => {
    const onSessionSelect = vi.fn();
    const onViewChange = vi.fn();
    const { container } = renderUi({ defaultView: 'sessions', sessions: SESSIONS, onSessionSelect, onViewChange });
    const row = [...container.querySelectorAll('button')].find((b) => b.textContent === 'tests')!;
    act(() => row.click());
    expect(onSessionSelect).toHaveBeenCalledExactlyOnceWith('b');
    expect(onViewChange).toHaveBeenCalledExactlyOnceWith('terminal');
    expect(container.querySelector('section[aria-label="Sessions"]')).toBeNull();
  });

  it('returns to the terminal from Back without selecting', () => {
    const onSessionSelect = vi.fn();
    const { container, button } = renderUi({ defaultView: 'sessions', sessions: SESSIONS, onSessionSelect });
    act(() => button('Back to terminal')!.click());
    expect(onSessionSelect).not.toHaveBeenCalled();
    expect(container.querySelector('section[aria-label="Sessions"]')).toBeNull();
  });

  it('goes back a screen on Esc', () => {
    const { container, button } = renderUi({ defaultView: 'sessions', sessions: SESSIONS, settings: <p data-testid="settings" /> });
    const screen = () => container.querySelector('section[aria-label="Sessions"], section[aria-label="Settings"]')?.getAttribute('aria-label');
    act(() => button('Settings')!.click());
    expect(keydown(document.body, { key: 'Escape' }).defaultPrevented).toBe(true);
    expect(screen()).toBe('Sessions');
  });

  it('closes on Esc', () => {
    const onSessionSelect = vi.fn();
    const { container } = renderUi({ defaultView: 'sessions', sessions: SESSIONS, onSessionSelect });
    keydown(document.body, { key: 'Escape' });
    expect(container.querySelector('section[aria-label="Sessions"]')).toBeNull();
    expect(onSessionSelect).not.toHaveBeenCalled();
  });

  it('leaves Esc to a field, and to the page while inert', () => {
    const { container } = renderUi({ defaultView: 'sessions', sessions: SESSIONS });
    const field = document.body.appendChild(document.createElement('input'));
    keydown(field, { key: 'Escape' });
    container.setAttribute('inert', '');
    keydown(document.body, { key: 'Escape' });
    expect(container.querySelector('section[aria-label="Sessions"]')).not.toBeNull();
  });

  it('opens Settings behind its button only when given one, and backs out to the list', () => {
    const { button, renderWith, container } = renderUi({ defaultView: 'sessions', sessions: SESSIONS });
    expect(button('Settings')).toBeNull();
    renderWith({ defaultView: 'sessions', sessions: SESSIONS, settings: <p data-testid="settings" /> });
    act(() => button('Settings')!.click());
    expect(container.querySelector('[data-testid="settings"]')).not.toBeNull();
    act(() => button('Back to sessions')!.click());
    expect(container.querySelector('[data-testid="settings"]')).toBeNull();
    expect(container.querySelector('section[aria-label="Sessions"]')).not.toBeNull();
  });
});

describe('MobileTerminalUi touch modes', () => {
  it('sends primary touch pointers as left-button mouse events in Mouse mode', () => {
    const received: string[] = [];
    const { terminal } = renderMobileTerminal({
      touchMode: 'cursor',
      onMouseEvent: (event) => {
        received.push(`${event.type}:${event.button}:${event.buttons}:${event.clientX}:${event.clientY}`);
      },
    });
    mockElementFromPoint(terminal);

    const down = pointerEvent('pointerdown');
    const move = pointerEvent('pointermove', { clientX: 18, clientY: 20 });
    const up = pointerEvent('pointerup', { clientX: 18, clientY: 20 });

    terminal.dispatchEvent(down);
    terminal.dispatchEvent(move);
    terminal.dispatchEvent(up);

    expect(down.defaultPrevented).toBe(true);
    expect(move.defaultPrevented).toBe(true);
    expect(up.defaultPrevented).toBe(true);
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
    expect(received).toEqual([
      'mousedown:0:1:10:12',
      'mousemove:0:1:18:20',
      'mouseup:0:0:18:20',
    ]);
  });

  it('keeps synthesizing the full mouse sequence after switching into Mouse mode at runtime', () => {
    const received: string[] = [];
    const { terminal, setTouchMode } = renderMobileTerminal({
      touchMode: 'gestures',
      onMouseEvent: (event) => {
        received.push(`${event.type}:${event.button}:${event.buttons}:${event.clientX}:${event.clientY}`);
      },
    });
    mockElementFromPoint(terminal);

    // User switches Gestures -> Mouse after the handlers were first created.
    setTouchMode('cursor');

    terminal.dispatchEvent(pointerEvent('pointerdown'));
    terminal.dispatchEvent(pointerEvent('pointermove', { clientX: 18, clientY: 20 }));
    terminal.dispatchEvent(pointerEvent('pointerup', { clientX: 18, clientY: 20 }));

    expect(received).toEqual([
      'mousedown:0:1:10:12',
      'mousemove:0:1:18:20',
      'mouseup:0:0:18:20',
    ]);
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it('sends a mouse release when a Mouse mode touch is cancelled', () => {
    const received: string[] = [];
    const { terminal } = renderMobileTerminal({
      touchMode: 'cursor',
      onMouseEvent: (event) => {
        received.push(`${event.type}:${event.buttons}`);
      },
    });
    mockElementFromPoint(terminal);

    terminal.dispatchEvent(pointerEvent('pointerdown'));
    const cancel = pointerEvent('pointercancel');
    terminal.dispatchEvent(cancel);

    expect(cancel.defaultPrevented).toBe(true);
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
    expect(received).toEqual(['mousedown:1', 'mouseup:0']);
  });

  it('releases a tracked mouse press even after leaving Mouse mode', () => {
    const received: string[] = [];
    const { terminal, setTouchMode } = renderMobileTerminal({
      touchMode: 'cursor',
      onMouseEvent: (event) => received.push(event.type),
    });
    mockElementFromPoint(terminal);
    terminal.dispatchEvent(pointerEvent('pointerdown'));
    setTouchMode('gestures');
    terminal.dispatchEvent(pointerEvent('pointerup'));
    expect(received).toEqual(['mousedown', 'mouseup']);
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it('targets mouse release at the final pointer position without requiring a last move', () => {
    const { terminal } = renderMobileTerminal({ touchMode: 'cursor', onMouseEvent: () => {} });
    const other = document.createElement('div');
    terminal.appendChild(other);
    const mouseup = vi.fn();
    other.addEventListener('mouseup', mouseup);
    mockElementFromPoint(terminal);
    terminal.dispatchEvent(pointerEvent('pointerdown'));
    mockElementFromPoint(other);
    terminal.dispatchEvent(pointerEvent('pointerup', { clientX: 25 }));
    expect(mouseup).toHaveBeenCalledOnce();
  });

  it('suppresses native touch events in Mouse mode', () => {
    const documentTouchMove = vi.fn();
    document.addEventListener('touchmove', documentTouchMove);
    try {
      const { terminal } = renderMobileTerminal({
        touchMode: 'cursor',
        onMouseEvent: () => {},
      });

      const touchMove = new Event('touchmove', { bubbles: true, cancelable: true });
      terminal.dispatchEvent(touchMove);

      expect(touchMove.defaultPrevented).toBe(true);
      expect(documentTouchMove).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('touchmove', documentTouchMove);
    }
  });

  it('does not synthesize mouse events for touch pointers in Select mode', () => {
    const received: string[] = [];
    const { terminal } = renderMobileTerminal({
      touchMode: 'selection',
      onMouseEvent: (event) => {
        received.push(event.type);
      },
    });
    mockElementFromPoint(terminal);

    terminal.dispatchEvent(pointerEvent('pointerdown'));
    terminal.dispatchEvent(pointerEvent('pointermove'));
    terminal.dispatchEvent(pointerEvent('pointerup'));

    expect(received).toEqual([]);
  });
});

describe('MobileTerminalUi portaled descendants', () => {
  // The copy editor portals to document.body: its presses reach the host's
  // capture handlers only through React, and are not pane content.
  it.each<MobileTerminalTouchMode>(['gestures', 'cursor', 'selection'])('leaves a press in one alone in %s mode', (mode) => {
    const acknowledge = vi.spyOn(activity, 'acknowledgeSession');
    const { typeButton, field } = renderUi({
      activeTouchMode: mode,
      cursorTouchAvailable: true,
      sessions: [{ id: 'pane-a', title: 'shell', active: true, episode: null }],
      terminal: <div data-testid="terminal"><PortalAnchoredButton /></div>,
    });
    act(() => typeButton.click());
    const input = field();
    const editor = document.querySelector<HTMLButtonElement>('[data-portaled]')!;
    const down = pointerEvent('pointerdown');
    act(() => {
      editor.dispatchEvent(down);
      editor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      editor.dispatchEvent(pointerEvent('pointerup'));
    });
    expect(down.defaultPrevented).toBe(false);
    expect(setPointerCapture).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  const withEditor = (mode: MobileTerminalTouchMode, sessions: MobileTerminalSessionItem[] = []) => {
    const ui = renderUi({
      activeTouchMode: mode,
      sessions,
      terminal: <div data-testid="terminal"><PortalAnchoredButton /></div>,
    });
    return { ...ui, editor: document.querySelector<HTMLButtonElement>('[data-portaled]')! };
  };

  it('never lets a press in one finish an earlier host press on its pointer', () => {
    const acknowledge = vi.spyOn(activity, 'acknowledgeSession');
    const { terminal, editor } = withEditor('selection', [{ id: 'pane-a', title: 'shell', active: true, episode: null }]);
    // A host press whose release went elsewhere, then the same pointer on the editor.
    act(() => { terminal.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'mouse', pointerId: 1 })); });
    act(() => {
      editor.dispatchEvent(pointerEvent('pointerdown', { pointerType: 'mouse', pointerId: 1 }));
      editor.dispatchEvent(pointerEvent('pointermove', { pointerType: 'mouse', pointerId: 1 }));
      editor.dispatchEvent(pointerEvent('pointerup', { pointerType: 'mouse', pointerId: 1 }));
    });
    expect(acknowledge).not.toHaveBeenCalled();
  });

  it('keeps the release of a press the host took, though it lands in one', () => {
    const { terminal, editor } = withEditor('gestures');
    act(() => { terminal.dispatchEvent(pointerEvent('pointerdown')); });
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    const up = pointerEvent('pointerup');
    act(() => { editor.dispatchEvent(up); });
    expect(up.defaultPrevented).toBe(true);
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
  });
});

describe('MobileTerminalUi session list', () => {
  const renderSessions = (sessions: MobileTerminalSessionItem[]) =>
    renderUi({ activeView: 'sessions', sessions }).container;

  const inset = (container: HTMLElement, title: string): string | null =>
    [...container.querySelectorAll('button')]
      .find((b) => b.textContent?.includes(title))!
      .querySelector('[data-alert-ring-inset]')
      ?.getAttribute('data-alert-ring-inset') ?? null;

  /** A ringing row wears the alarm inset, as the header bar does. */
  it('wears the alarm inset only on a ringing row, on its own ground', () => {
    const container = renderSessions([
      { id: 'a', title: 'ringing-active', active: true, status: 'ALERT_RINGING', episode: EPISODE },
      { id: 'b', title: 'ringing-idle', status: 'ALERT_RINGING', episode: EPISODE },
      { id: 'c', title: 'quiet', status: 'IDLE', episode: null },
    ]);

    expect(inset(container, 'ringing-active')).toBe('header-active');
    expect(inset(container, 'ringing-idle')).toBe('door');
    expect(inset(container, 'quiet')).toBeNull();
  });

  /** Each section's label, then its rows' titles. */
  const sections = (container: HTMLElement) =>
    [...container.querySelectorAll('section:has(> h3)')].map((section) => [
      section.querySelector('h3')?.textContent,
      ...[...section.querySelectorAll('button')].map((row) => row.textContent),
    ]);

  it('lists rows under their group, each group where its first row falls', () => {
    const api = { id: 'workspace:1', label: 'api' };
    const web = { id: 'workspace:2', label: 'web' };
    const container = renderSessions([
      { id: 'a', title: 'server', group: web, episode: null },
      { id: 'b', title: 'tests', group: api, episode: null },
      { id: 'c', title: 'vite', group: web, episode: null },
    ]);
    expect(sections(container)).toEqual([['web', 'server', 'vite'], ['api', 'tests']]);
  });

  it('lists rows with no group beside labelled ones without a label of their own', () => {
    const api = { id: 'workspace:1', label: 'api' };
    const container = renderSessions([
      { id: 'a', title: 'server', group: api, episode: null },
      { id: 'b', title: 'loose', episode: null },
    ]);
    expect([...container.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['api']);
    expect([...container.querySelectorAll('button')].map((row) => row.textContent)).toContain('loose');
  });

  it('shows no group label when every row shares one', () => {
    const only = { id: 'workspace:1', label: 'api' };
    const container = renderSessions([
      { id: 'a', title: 'server', group: only, episode: null },
      { id: 'b', title: 'tests', group: only, episode: null },
    ]);
    expect(container.querySelector('h3')).toBeNull();
    expect([...container.querySelectorAll('button')].map((row) => row.textContent)).toContain('tests');
  });
});

describe('paneMouseOverride', () => {
  it('overrides a reporting pane only in Select mode', () => {
    expect(paneMouseOverride('selection', 'vt200')).toBe('permanent');
    expect(paneMouseOverride('selection', 'any')).toBe('permanent');
  });

  it('leaves a pane that reports nothing alone, Select mode included', () => {
    expect(paneMouseOverride('selection', 'none')).toBe('off');
  });

  it('never overrides outside Select mode', () => {
    for (const mode of ['gestures', 'cursor'] as const) {
      for (const reporting of ['none', 'x10', 'vt200', 'drag', 'any'] as const) {
        expect(paneMouseOverride(mode, reporting)).toBe('off');
      }
    }
  });
});

describe('MobileTerminalUi edge scroll', () => {
  function startClock() {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    // React treats a zero native timestamp as missing and substitutes Date.now.
    vi.advanceTimersByTime(1);
  }

  function setup(capturing = false) {
    const onSendInput = vi.fn();
    const onGestureInput = vi.fn();
    const onGestureScroll = vi.fn();
    const scrollLines = vi.fn();
    const props: Partial<MobileTerminalUiProps> = {
      onSendInput, onGestureInput, onGestureScroll,
      sessions: [{ id: 'scroll-test', title: 'terminal', active: true, episode: null }],
    };
    const ui = renderUi(props);
    const host = ui.terminal.parentElement!.parentElement!;
    vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 390, bottom: 500, width: 390, height: 500 } as DOMRect);
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    ui.terminal.appendChild(screen);
    vi.spyOn(screen, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 32, right: 370, bottom: 500, width: 370, height: 468 } as DOMRect);
    const viewport = { viewportY: 100, baseY: 200 };
    vi.spyOn(registry, 'getTerminalInstance').mockReturnValue({
      element: ui.terminal, modes: { mouseTrackingMode: capturing ? 'any' : 'none' }, scrollLines,
      buffer: { active: viewport },
    } as unknown as Terminal);
    const pointer = (type: string, x: number, y: number, overrides: Partial<PointerEvent> = {}) => act(() => {
      ui.terminal.dispatchEvent(pointerEvent(type, { clientX: x, clientY: y, ...overrides }));
    });
    return { ...ui, props, onSendInput, onGestureInput, onGestureScroll, scrollLines, pointer, viewport };
  }

  function flick(pointer: ReturnType<typeof setup>['pointer'], end = 'pointerup', pointerType = 'touch') {
    pointer('pointerdown', 10, 200, { timeStamp: performance.now(), pointerType });
    act(() => vi.advanceTimersByTime(40));
    pointer('pointermove', 10, 164, { timeStamp: performance.now(), pointerType });
    pointer(end, 10, 164, { timeStamp: performance.now(), pointerType });
  }

  it('coasts after a flick, reports its lines, and settles without sending keys', () => {
    startClock();
    const { pointer, scrollLines, onGestureScroll, onSendInput } = setup();
    flick(pointer);
    expect(scrollLines.mock.calls).toEqual([[2]]);
    act(() => vi.advanceTimersByTime(500));
    expect(scrollLines.mock.calls.length).toBeGreaterThan(2);
    expect(scrollLines.mock.calls.every(([lines]) => lines > 0)).toBe(true);
    expect(onGestureScroll.mock.calls).toEqual(scrollLines.mock.calls);
    act(() => vi.advanceTimersByTime(4000));
    const settled = scrollLines.mock.calls.length;
    act(() => vi.advanceTimersByTime(1000));
    expect(scrollLines).toHaveBeenCalledTimes(settled);
    expect(onSendInput).not.toHaveBeenCalled();
  });

  it.each(['pointercancel', 'mouse', 'pause'])('does not coast after %s', (stop) => {
    startClock();
    const { pointer, scrollLines } = setup();
    if (stop === 'pause') {
      pointer('pointerdown', 10, 200, { timeStamp: performance.now() });
      act(() => vi.advanceTimersByTime(40));
      pointer('pointermove', 10, 164, { timeStamp: performance.now() });
      act(() => vi.advanceTimersByTime(100));
      pointer('pointerup', 10, 164, { timeStamp: performance.now() });
    } else {
      flick(pointer, stop === 'pointercancel' ? stop : 'pointerup', stop === 'mouse' ? 'mouse' : 'touch');
    }
    act(() => vi.advanceTimersByTime(1000));
    expect(scrollLines.mock.calls).toEqual([[2]]);
  });

  it.each(['touch', 'second finger', 'session', 'mode', 'browser', 'unmount', 'hidden', 'boundary', 'missing terminal'])('stops a running coast on %s', (stop) => {
    startClock();
    const { pointer, scrollLines, props, renderWith, viewport } = setup();
    flick(pointer);
    act(() => vi.advanceTimersByTime(150));
    expect(scrollLines.mock.calls.length).toBeGreaterThan(1);
    if (stop === 'touch') pointer('pointerdown', 100, 200);
    if (stop === 'second finger') pointer('pointerdown', 100, 200, { pointerId: 8, isPrimary: false });
    if (stop === 'session') renderWith({ ...props, sessions: [{ id: 'other', title: 'other', active: true, episode: null }] });
    if (stop === 'mode') renderWith({ ...props, activeTouchMode: 'selection' });
    if (stop === 'browser') renderWith({ ...props, browserShown: true });
    if (stop === 'unmount') act(() => roots.pop()!.unmount());
    if (stop === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      act(() => document.dispatchEvent(new Event('visibilitychange')));
    }
    if (stop === 'boundary') viewport.viewportY = 200;
    if (stop === 'missing terminal') vi.mocked(registry.getTerminalInstance).mockReturnValue(null);
    const stopped = scrollLines.mock.calls.length;
    act(() => vi.advanceTimersByTime(1000));
    expect(scrollLines).toHaveBeenCalledTimes(stopped);
  });

  it('coasts through capturing-TUI wheels with clamped coordinates', () => {
    startClock();
    const { pointer, terminal, scrollLines } = setup(true);
    const wheels: WheelEvent[] = [];
    terminal.addEventListener('wheel', (event) => wheels.push(event));
    flick(pointer);
    act(() => vi.advanceTimersByTime(300));
    expect(wheels.length).toBeGreaterThan(2);
    expect(wheels.every((event) => event.deltaY === 1 && event.clientX === 10 && event.clientY === 164)).toBe(true);
    expect(scrollLines).not.toHaveBeenCalled();
  });

  it.each([10, 380])('scrolls history in both directions from x=%i and keeps an edge drag out of the compass', (edgeX) => {
    const { pointer, scrollLines, onSendInput, onGestureScroll } = setup();
    pointer('pointerdown', edgeX, 100);
    pointer('pointermove', edgeX, 90);
    expect(scrollLines).not.toHaveBeenCalled();
    pointer('pointermove', edgeX, 64);
    // Crossing into the compass region does not change the owner of this drag.
    pointer('pointermove', 100, 118);
    expect(scrollLines.mock.calls).toEqual([[2], [-3]]);
    expect(onGestureScroll.mock.calls).toEqual([[2], [-3]]);
    expect(onSendInput).not.toHaveBeenCalled();
    pointer('pointerup', 100, 118);
    pointer('pointermove', 100, 200);
    expect(scrollLines).toHaveBeenCalledTimes(2);
  });

  it('keeps a live edge drag owned by the first finger when a second finger presses', () => {
    const { pointer, scrollLines, onSendInput } = setup();
    pointer('pointerdown', 10, 200);
    pointer('pointermove', 10, 164);
    pointer('pointerdown', 100, 200, { pointerId: 8, isPrimary: false });
    pointer('pointermove', 100, 100, { pointerId: 8, isPrimary: false });
    pointer('pointerup', 100, 100, { pointerId: 8, isPrimary: false });
    pointer('pointermove', 10, 146);
    expect(scrollLines.mock.calls).toEqual([[2], [1]]);
    expect(onSendInput).not.toHaveBeenCalled();
    pointer('pointercancel', 10, 146);
  });

  it.each([[0, 1], [380, 369]])('routes synthesized wheels from x=%i into the capturing terminal at x=%i', (edgeX, cellX) => {
    const { pointer, terminal, scrollLines, onSendInput } = setup(true);
    const wheels: WheelEvent[] = [];
    terminal.addEventListener('wheel', (event) => wheels.push(event));
    terminal.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 10 }));
    expect(wheels).toHaveLength(0);
    pointer('pointerdown', edgeX, 100);
    pointer('pointermove', edgeX, 64);
    pointer('pointermove', edgeX, 100);
    expect(wheels.map((event) => [event.deltaY, event.deltaMode, event.clientX])).toEqual([
      [1, 1, cellX], [1, 1, cellX], [-1, 1, cellX], [-1, 1, cellX],
    ]);
    expect(scrollLines).not.toHaveBeenCalled();
    expect(onSendInput).not.toHaveBeenCalled();
    pointer('pointercancel', edgeX, 100);
    pointer('pointermove', edgeX, 200);
    expect(wheels).toHaveLength(4);
  });

  it('cancels a compass gesture when Pocket falls back to another Session', () => {
    const { pointer, props, renderWith, onSendInput, onGestureInput } = setup();
    pointer('pointerdown', 100, 200);
    renderWith({ ...props, sessions: [{ id: 'other', title: 'other', active: true, episode: null }] });
    pointer('pointermove', 380, 200);
    pointer('pointerup', 380, 200);
    expect(onGestureInput).not.toHaveBeenCalled();
    expect(onSendInput).not.toHaveBeenCalled();
    pointer('pointerdown', 100, 200);
    pointer('pointerup', 380, 200);
    expect(onSendInput).toHaveBeenCalledExactlyOnceWith('\x1b[C');
  });

  it('keeps a drag starting away from the edge in the compass, reporting the gesture before sending it', () => {
    const { pointer, scrollLines, onSendInput, onGestureInput } = setup();
    pointer('pointerdown', 100, 200);
    pointer('pointermove', 380, 200);
    pointer('pointerup', 380, 200);
    expect(scrollLines).not.toHaveBeenCalled();
    expect(onSendInput).toHaveBeenCalledWith('\x1b[C');
    expect(onGestureInput).toHaveBeenCalledWith('right', '\x1b[C');
    expect(onGestureInput.mock.invocationCallOrder[0]).toBeLessThan(onSendInput.mock.invocationCallOrder[0]);
  });

  it('sends a compass arrow in its application form while the program set DECCKM', () => {
    const { pointer, onSendInput, onGestureInput } = setup();
    const terminal = registry.getTerminalInstance('scroll-test')!;
    (terminal.modes as { applicationCursorKeysMode: boolean }).applicationCursorKeysMode = true;
    pointer('pointerdown', 100, 200);
    pointer('pointermove', 380, 200);
    pointer('pointerup', 380, 200);
    expect(onSendInput.mock.calls).toEqual([['\x1bOC']]);
    expect(onGestureInput).toHaveBeenCalledWith('right', '\x1bOC');
  });

  it.each<Partial<MobileTerminalUiProps>>([
    { browserShown: true },
    { activeTouchMode: 'selection' },
    { sessions: [{ id: 'other', title: 'other', active: true, episode: null }] },
  ])('cancels an edge drag when its context changes: %j', (change) => {
    const { pointer, props, renderWith, scrollLines } = setup();
    pointer('pointerdown', 380, 100);
    pointer('pointermove', 380, 64);
    expect(scrollLines).toHaveBeenCalledTimes(1);
    renderWith({ ...props, ...change });
    // Returning to the original context must not resurrect the old drag.
    renderWith(props);
    pointer('pointermove', 380, 20);
    expect(scrollLines).toHaveBeenCalledTimes(1);
  });
});

describe('MobileTerminalUi clipboard failure', () => {
  // Pocket, the one-time phone page, and the Pocket playground mount no `App`,
  // yet they are where the browser's clipboard write, and its refusals, remain.
  it('opens the clipboard-failure report', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderUi();
    expect(document.getElementById('clipboard-failure-title')).toBeNull();
    try {
      act(() => reportClipboardFailure(beginClipboardAttempt(4)));
      expect(document.getElementById('clipboard-failure-title')?.textContent).toBe('Copy failed');
    } finally {
      act(() => dismissClipboardFailure());
    }
  });

  it('heads the Sessions screen, and only that, with the consumer\'s header', () => {
    const header = <p>Studio iMac</p>;
    const { renderWith } = renderUi({ activeView: 'terminal', sessionsHeader: header });
    expect(document.body.textContent).not.toContain('Studio iMac');
    renderWith({ activeView: 'sessions', sessionsHeader: header });
    expect(document.body.textContent).toContain('Studio iMac');
  });
});
