/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installLocalStorageStub } from '../lib/local-storage-test-utils';
import { CommandModeGestureSettings } from './CommandModeGestureSettings';
import { stubResizeObserver } from './wall/wall-test-utils';
import { _resetCommandModeGestureForTesting, getCommandModeGestureSetting, getLeaderGesture } from '../lib/command-mode-gesture';
import { useWallKeyboard } from './wall/use-wall-keyboard';
import type { WallKeyboardCtx } from './wall/keyboard/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  installLocalStorageStub();
  stubResizeObserver(400);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<CommandModeGestureSettings />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  _resetCommandModeGestureForTesting();
  vi.unstubAllGlobals();
});

const trigger = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label^="${name}:"]`)!;
const rows = () => [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
const key = async (init: KeyboardEventInit) => {
  // Down and up: a keyed choice acts on its release.
  await act(async () => { const target = document.activeElement!; for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });
};

it('uses the default until a key is picked by its number, then offers the default back', async () => {
  const useDefault = () => [...container.querySelectorAll('button')].find((button) => button.textContent?.startsWith('Use the default'));
  expect(container.textContent).toContain('Using the default');
  expect(useDefault()).toBeUndefined();
  expect([trigger('First key').textContent, trigger('Second key').textContent]).toEqual(['Left Alt', 'Right Alt / AltGr']);
  await act(async () => trigger('First key').click());
  expect(document.activeElement?.textContent).toMatch(/^Left Alt/);
  await key({ key: '5' });
  expect(getCommandModeGestureSetting().useDefault).toBe(false);
  expect(getLeaderGesture()).toEqual({ first: 'ControlLeft', second: 'AltRight' });
  expect(container.textContent).not.toContain('Using the default');
  useDefault()!.focus();
  await act(async () => useDefault()!.click());
  expect(getCommandModeGestureSetting().useDefault).toBe(true);
  // The button pressed is gone, so focus does not fall to the page.
  expect(document.activeElement).toBe(trigger('First key'));
  expect(getLeaderGesture()).toEqual({ first: 'AltLeft', second: 'AltRight' });
  expect(container.textContent).toContain('Using the default');
  // A key picked from the default keeps the default's other key, not an earlier custom one.
  await act(async () => trigger('Second key').click());
  await key({ key: '6' });
  expect(getLeaderGesture()).toEqual({ first: 'AltLeft', second: 'ControlRight' });
});

it('offers neither key the one the other already holds, which keeps its number', async () => {
  const disabled = async (name: string) => {
    await act(async () => trigger(name).click());
    const inert = rows().filter((row) => row.getAttribute('aria-disabled') === 'true').map((row) => row.getAttribute('aria-keyshortcuts'));
    await key({ key: 'Escape' });
    return inert;
  };
  expect(await disabled('First key')).toEqual(['4']);
  expect(await disabled('Second key')).toEqual(['3']);
});

// The real order of window listeners: the test's, added as its module loads,
// then the Wall's, added as it mounts.
it('judges the gesture in force while the Wall behind it never sees a key', async () => {
  const enterCommandMode = vi.fn();
  function Wall() {
    useWallKeyboard({
      activeRef: { current: true }, modeRef: { current: 'passthrough' }, clearInterrupt: () => {}, enterCommandMode,
    } as unknown as WallKeyboardCtx);
    return null;
  }
  const wall = createRoot(document.createElement('div'));
  await act(async () => wall.render(<Wall />));
  const reached: string[] = [];
  const terminal = (e: KeyboardEvent) => reached.push(e.code);
  window.addEventListener('keydown', terminal);
  const tap = (code: string, name = code.replace(/Left|Right/, '')) => key({ key: name, code });
  const tries = () => [...document.querySelectorAll('[role="dialog"] li')].map((item) => item.textContent);
  try {
    const test = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Click here to test')!;
    await act(async () => test.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Tap Left Alt, then Right Alt / AltGr.');
    await tap('AltLeft');
    await tap('AltRight');
    await tap('AltLeft');
    await tap('AltRight');
    await tap('ShiftLeft');
    expect(tries()).toEqual(['3That was Left Shift. Start with Left Alt.', '2Good', '1Good']);
    expect(enterCommandMode).not.toHaveBeenCalled();
    expect(reached).toEqual([]);
    // Enter would press the focused close button.
    let pressed = true;
    await act(async () => { pressed = document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); });
    expect(pressed).toBe(false);
    await key({ key: 'Escape', code: 'Escape' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(test);
    // Closed, the gesture is the Wall's again.
    await tap('AltLeft');
    await tap('AltRight');
    expect(enterCommandMode).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener('keydown', terminal);
    act(() => wall.unmount());
  }
});
