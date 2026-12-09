/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installLocalStorageStub } from './local-storage-test-utils';
import {
  _resetCommandModeGestureForTesting,
  defaultLeaderGesture,
  formatLeaderGesture,
  getCommandModeGestureSetting,
  getLeaderGesture,
  setCommandModeGestureSetting,
  subscribeToCommandModeGesture,
} from './command-mode-gesture';

beforeEach(installLocalStorageStub);
afterEach(() => { _resetCommandModeGestureForTesting(); vi.unstubAllGlobals(); });

it('defaults to LCmd → RCmd on macOS and LAlt → RAlt elsewhere', () => {
  expect(defaultLeaderGesture(true)).toEqual({ first: 'MetaLeft', second: 'MetaRight' });
  expect(defaultLeaderGesture(false)).toEqual({ first: 'AltLeft', second: 'AltRight' });
  const custom = { first: 'ShiftLeft', second: 'ShiftRight' } as const;
  setCommandModeGestureSetting({ useDefault: true, custom });
  expect(getLeaderGesture()).toEqual(defaultLeaderGesture());
  setCommandModeGestureSetting({ useDefault: false, custom });
  expect(getLeaderGesture()).toEqual(custom);
});

it('keeps a custom gesture of two different modifier keys, and refuses any other', () => {
  const seen: unknown[] = [];
  subscribeToCommandModeGesture(() => seen.push(getLeaderGesture()));
  const custom = { first: 'ControlRight', second: 'ShiftLeft' } as const;
  setCommandModeGestureSetting({ useDefault: false, custom });
  expect(getLeaderGesture()).toEqual(custom);
  setCommandModeGestureSetting({ useDefault: false, custom: { first: 'ShiftLeft', second: 'ShiftLeft' } });
  setCommandModeGestureSetting({ useDefault: false, custom: { first: 'KeyA', second: 'ShiftLeft' } } as never);
  expect(getLeaderGesture()).toEqual(custom);
  expect(seen).toEqual([custom]);
  expect(JSON.parse(localStorage.getItem('dormouse.commandModeGesture')!)).toEqual({ useDefault: false, custom });
});

it("takes another window's change from its storage event", () => {
  const custom = { first: 'MetaRight', second: 'MetaLeft' } as const;
  localStorage.setItem('dormouse.commandModeGesture', JSON.stringify({ useDefault: false, custom }));
  window.dispatchEvent(new StorageEvent('storage', { key: 'dormouse.commandModeGesture' }));
  expect(getCommandModeGestureSetting()).toEqual({ useDefault: false, custom });
  // A stored value that is not a setting reads as the default.
  localStorage.setItem('dormouse.commandModeGesture', '{"useDefault":"no"}');
  window.dispatchEvent(new StorageEvent('storage', { key: 'dormouse.commandModeGesture' }));
  expect(getCommandModeGestureSetting().useDefault).toBe(true);
});

it('names a gesture by its keys, short', () => {
  expect(formatLeaderGesture({ first: 'ControlLeft', second: 'ShiftRight' })).toBe('LCtrl → RShift');
});
