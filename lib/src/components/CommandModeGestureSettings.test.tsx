/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installLocalStorageStub } from '../lib/test-local-storage';
import { CommandModeGestureSettings } from './CommandModeGestureSettings';
import { _resetCommandModeGestureForTesting, getCommandModeGestureSetting, getLeaderGesture } from '../lib/command-mode-gesture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  installLocalStorageStub();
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

const select = (name: string) => container.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
async function choose(name: string, value: string) {
  await act(async () => {
    select(name).value = value;
    select(name).dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('shows the default greyed out until the switch is turned off, then sets the keys picked', async () => {
  expect(select('First key').disabled).toBe(true);
  expect([select('First key').value, select('Second key').value]).toEqual(['AltLeft', 'AltRight']);
  await act(async () => container.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(getCommandModeGestureSetting().useDefault).toBe(false);
  expect(select('First key').disabled).toBe(false);
  await choose('First key', 'ControlLeft');
  expect(getLeaderGesture()).toEqual({ first: 'ControlLeft', second: 'AltRight' });
});

it('offers neither key the one the other already holds', () => {
  const disabled = (name: string) => [...select(name).options].filter((option) => option.disabled).map((option) => option.value);
  expect(disabled('First key')).toEqual(['AltRight']);
  expect(disabled('Second key')).toEqual(['AltLeft']);
});
