// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { handleInterrupt } from './handle-interrupt';
import type { WallKeyboardCtx } from './types';

function context(selectedType: 'pane' | 'door' | 'workspace' = 'pane') {
  return {
    selectedIdRef: { current: 'a' },
    selectedTypeRef: { current: selectedType },
    pressInterrupt: vi.fn(),
    clearInterrupt: vi.fn(),
  } as unknown as WallKeyboardCtx;
}

const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { cancelable: true, ...init });
const ctrlC = { key: 'c', code: 'KeyC', ctrlKey: true };

describe('handleInterrupt', () => {
  it('charges the selected pane on Ctrl+C, whatever the layout prints', () => {
    for (const init of [ctrlC, { ...ctrlC, key: 'с' }]) {
      const ctx = context();
      const event = key(init);
      expect(handleInterrupt(event, ctx)).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(ctx.pressInterrupt).toHaveBeenCalledWith('a');
    }
  });

  it.each([
    { ...ctrlC, shiftKey: true }, { ...ctrlC, altKey: true }, { ...ctrlC, metaKey: true },
    { key: 'c', code: 'KeyC', metaKey: true, ctrlKey: false },
  ])('leaves %j alone and drops the charge', init => {
    const ctx = context();
    const event = key(init);
    expect(handleInterrupt(event, ctx)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(ctx.pressInterrupt).not.toHaveBeenCalled();
    expect(ctx.clearInterrupt).toHaveBeenCalledOnce();
  });

  it('keeps the charge across the bare Ctrl of the next press', () => {
    const ctx = context();
    expect(handleInterrupt(key({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), ctx)).toBe(false);
    expect(ctx.clearInterrupt).not.toHaveBeenCalled();
  });

  it.each(['door', 'workspace'] as const)('consumes Ctrl+C on a %s without charging', type => {
    const ctx = context(type);
    expect(handleInterrupt(key(ctrlC), ctx)).toBe(true);
    expect(ctx.pressInterrupt).not.toHaveBeenCalled();
  });
});
