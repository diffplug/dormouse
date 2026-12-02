/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import type { LeaderGesture } from '../../../lib/dual-tap';
import { handleDualTap } from './handle-dual-tap';
import type { WallKeyboardCtx } from './types';

const ALT: LeaderGesture = { first: 'AltLeft', second: 'AltRight' };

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

function keydown(code: string): KeyboardEvent {
  return new KeyboardEvent('keydown', { code });
}

describe('handleDualTap', () => {
  it('exits passthrough on a completed gesture', () => {
    const { ctx, enterCommandMode } = makeCtx('passthrough');
    expect(handleDualTap(keydown('AltLeft'), ctx, false, ALT)).toBe(true);
    expect(enterCommandMode).not.toHaveBeenCalled();
    expect(handleDualTap(keydown('AltRight'), ctx, true, ALT)).toBe(true);
    expect(enterCommandMode).toHaveBeenCalledTimes(1);
  });

  it("consumes the gesture's keys but ignores other keys", () => {
    const { ctx } = makeCtx('passthrough');
    expect(handleDualTap(keydown('AltLeft'), ctx, false, ALT)).toBe(true);
    expect(handleDualTap(keydown('AltRight'), ctx, false, ALT)).toBe(true);
    expect(handleDualTap(keydown('MetaLeft'), ctx, false, ALT)).toBe(false);
    expect(handleDualTap(keydown('KeyA'), ctx, false, ALT)).toBe(false);
  });

  it('does not call exit when already in command mode', () => {
    const { ctx, enterCommandMode } = makeCtx('command');
    expect(handleDualTap(keydown('AltRight'), ctx, true, ALT)).toBe(true);
    expect(enterCommandMode).not.toHaveBeenCalled();
  });
});
