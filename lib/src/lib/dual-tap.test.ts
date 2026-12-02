import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LeaderGesture } from './dual-tap';
import { dualTap, newDualTapState } from './dual-tap';

/** [KeyboardEvent.code, ms since the previous key]. */
type Press = [string, number];

const ALT: LeaderGesture = { first: 'AltLeft', second: 'AltRight' };
const META: LeaderGesture = { first: 'MetaLeft', second: 'MetaRight' };
const CTRL_ALT: LeaderGesture = { first: 'ControlLeft', second: 'AltRight' };
const SHIFT_BACKWARDS: LeaderGesture = { first: 'ShiftRight', second: 'ShiftLeft' };

// The iframe shim runs the function from its source text, so it must work with
// nothing but the built-ins in scope.
const fromSource = runInNewContext(`(${dualTap})`, { Date }) as typeof dualTap;

describe.each([
  ['dualTap', dualTap],
  ['dualTap from its source', fromSource],
])('%s', (_, tap) => {
  let now = 0;
  beforeEach(() => {
    now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function leaders(gesture: LeaderGesture, presses: Press[]): number {
    const state = newDualTapState();
    let count = 0;
    for (const [code, ms] of presses) {
      now += ms;
      if (tap(gesture, state, { code })) count++;
    }
    return count;
  }

  it.each<[string, LeaderGesture, Press[], number]>([
    ['left-then-right Alt', ALT, [['AltLeft', 0], ['AltRight', 100]], 1],
    ['left-then-right Meta', META, [['MetaLeft', 0], ['MetaRight', 200]], 1],
    ['a gesture set right-then-left', SHIFT_BACKWARDS, [['ShiftRight', 0], ['ShiftLeft', 100]], 1],
    ['keys the gesture does not name', ALT, [['MetaLeft', 0], ['MetaRight', 100]], 0],
    ['the second press at 500ms (exclusive)', ALT, [['AltLeft', 0], ['AltRight', 500]], 0],
    ['second-then-first', ALT, [['AltRight', 0], ['AltLeft', 100]], 0],
    ['another modifier between the taps', ALT, [['AltLeft', 0], ['MetaLeft', 50], ['AltRight', 50]], 0],
    ['another key between the taps', ALT, [['AltLeft', 0], ['KeyB', 50], ['Space', 50], ['AltRight', 50]], 0],
    ['a third press after a completed gesture', ALT, [['AltLeft', 0], ['AltRight', 100], ['AltRight', 100]], 1],
    ['left Alt, then AltGr with its left Control', ALT, [['AltLeft', 0], ['ControlLeft', 100], ['AltRight', 0]], 1],
    ['AltGr after 500ms, timed from the left Alt', ALT, [['AltLeft', 0], ['ControlLeft', 450], ['AltRight', 50]], 0],
    ['left Control with no first key before it', ALT, [['ControlLeft', 0], ['AltRight', 100]], 0],
    ['two left Controls after the first key', ALT, [['AltLeft', 0], ['ControlLeft', 50], ['ControlLeft', 10], ['AltRight', 10]], 0],
    ['a right Control after the first key', ALT, [['AltLeft', 0], ['ControlRight', 50], ['AltRight', 50]], 0],
    ['left Control when the second key is not AltRight', META, [['MetaLeft', 0], ['ControlLeft', 50], ['MetaRight', 50]], 0],
    ['left Control as the first key', CTRL_ALT, [['ControlLeft', 0], ['AltRight', 100]], 1],
  ])('%s → %i leader', (_, gesture, presses, want) => {
    expect(leaders(gesture, presses)).toBe(want);
  });
});
