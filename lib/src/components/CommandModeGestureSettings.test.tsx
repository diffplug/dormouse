/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installLocalStorageStub } from '../lib/test-local-storage';
import { CommandModeGestureSettings } from './CommandModeGestureSettings';
import { stubResizeObserver } from './wall/wall-test-utils';
import { _resetCommandModeGestureForTesting, getCommandModeGestureSetting, getLeaderGesture } from '../lib/command-mode-gesture';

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
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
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
  await act(async () => useDefault()!.click());
  expect(getCommandModeGestureSetting().useDefault).toBe(true);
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
