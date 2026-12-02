/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { handleDualTap } from './handle-dual-tap';
import type { WallKeyboardCtx } from './types';

function makeCtx(mode: 'command' | 'passthrough'): {
  ctx: WallKeyboardCtx;
  enterCommandMode: ReturnType<typeof vi.fn>;
} {
  const enterCommandMode = vi.fn();
  const ctx = {
    modeRef: { current: mode },
    enterCommandMode,
  } as unknown as WallKeyboardCtx;
  return { ctx, enterCommandMode };
}

function keydown(key: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { key });
}

describe('handleDualTap', () => {
  it('exits passthrough on a completed gesture', () => {
    const { ctx, enterCommandMode } = makeCtx('passthrough');
    expect(handleDualTap(keydown('Meta'), ctx, false)).toBe(true);
    expect(enterCommandMode).not.toHaveBeenCalled();
    expect(handleDualTap(keydown('Meta'), ctx, true)).toBe(true);
    expect(enterCommandMode).toHaveBeenCalledTimes(1);
  });

  it('consumes Meta and Alt but ignores other keys', () => {
    const { ctx } = makeCtx('passthrough');
    expect(handleDualTap(keydown('Meta'), ctx, false)).toBe(true);
    expect(handleDualTap(keydown('Alt'), ctx, false)).toBe(true);
    expect(handleDualTap(keydown('AltGraph'), ctx, false)).toBe(true);
    expect(handleDualTap(keydown('Shift'), ctx, false)).toBe(false);
    expect(handleDualTap(keydown('a'), ctx, false)).toBe(false);
    expect(handleDualTap(keydown('Enter'), ctx, false)).toBe(false);
  });

  it('does not call exit when already in command mode', () => {
    const { ctx, enterCommandMode } = makeCtx('command');
    expect(handleDualTap(keydown('Meta'), ctx, true)).toBe(true);
    expect(enterCommandMode).not.toHaveBeenCalled();
  });
});
