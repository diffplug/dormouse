import { describe, expect, it } from 'vitest';
import { INTERRUPT_PRESSES, INTERRUPT_WINDOW_MS, pressInterrupt } from './interrupt-charge';

function press(times: number, id = 'a', step = 100) {
  let charge = null;
  let fire = false;
  for (let i = 0; i < times; i++) ({ charge, fire } = pressInterrupt(charge, id, i * step));
  return { charge, fire };
}

describe('pressInterrupt', () => {
  it('fires on the last press and leaves no charge', () => {
    expect(press(INTERRUPT_PRESSES - 1)).toEqual({ charge: { id: 'a', count: INTERRUPT_PRESSES - 1, at: (INTERRUPT_PRESSES - 2) * 100 }, fire: false });
    expect(press(INTERRUPT_PRESSES)).toEqual({ charge: null, fire: true });
  });

  it('starts over after the window lapses', () => {
    const { charge } = pressInterrupt(null, 'a', 0);
    expect(pressInterrupt(charge, 'a', INTERRUPT_WINDOW_MS).charge?.count).toBe(2);
    expect(pressInterrupt(charge, 'a', INTERRUPT_WINDOW_MS + 1).charge?.count).toBe(1);
  });

  it('starts over on another Surface', () => {
    const { charge } = pressInterrupt(null, 'a', 0);
    expect(pressInterrupt(charge, 'b', 1).charge).toEqual({ id: 'b', count: 1, at: 1 });
  });
});
