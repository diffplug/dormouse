import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dualTap, newDualTapState } from './dual-tap';

/** [key, location, ms since the previous key]; location 1 = left, 2 = right. */
type Press = [string, number, number];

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

  function leaders(presses: Press[]): number {
    const state = newDualTapState();
    let count = 0;
    for (const [key, location, ms] of presses) {
      now += ms;
      if (tap(state, { key, location })) count++;
    }
    return count;
  }

  it.each<[string, Press[], number]>([
    ['left-then-right Meta', [['Meta', 1, 0], ['Meta', 2, 200]], 1],
    ['left-then-right Alt', [['Alt', 1, 0], ['Alt', 2, 100]], 1],
    ['left-then-right Shift', [['Shift', 1, 0], ['Shift', 2, 100]], 0],
    ['the right press at 500ms (exclusive)', [['Meta', 1, 0], ['Meta', 2, 500]], 0],
    ['right-then-left', [['Meta', 2, 0], ['Meta', 1, 100]], 0],
    ['left Meta then right Alt', [['Meta', 1, 0], ['Alt', 2, 100]], 0],
    ['the other modifier between the taps', [['Alt', 1, 0], ['Meta', 1, 50], ['Alt', 2, 50]], 0],
    ['another key between the taps', [['Alt', 1, 0], ['b', 0, 50], [' ', 0, 50], ['Alt', 2, 50]], 0],
    ['left Alt, then AltGr with its left Control', [['Alt', 1, 0], ['Control', 1, 100], ['AltGraph', 2, 0]], 1],
    ['left Alt, then AltGr alone', [['Alt', 1, 0], ['AltGraph', 2, 100]], 1],
    ['AltGr after 500ms, timed from the left Alt', [['Alt', 1, 0], ['Control', 1, 450], ['AltGraph', 2, 50]], 0],
    ['left Control with no left Alt before it', [['Control', 1, 0], ['AltGraph', 2, 100]], 0],
    ['left Control after a left Meta', [['Meta', 1, 0], ['Control', 1, 50], ['Meta', 2, 50]], 0],
    ['two left Controls after a left Alt', [['Alt', 1, 0], ['Control', 1, 50], ['Control', 1, 10], ['Alt', 2, 10]], 0],
    ['a right Control after a left Alt', [['Alt', 1, 0], ['Control', 2, 50], ['Alt', 2, 50]], 0],
    ['a third right press after a completed gesture', [['Meta', 1, 0], ['Meta', 2, 100], ['Meta', 2, 100]], 1],
  ])('%s → %i leader', (_, presses, want) => {
    expect(leaders(presses)).toBe(want);
  });
});
