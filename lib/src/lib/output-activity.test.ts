import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OutputActivity } from './output-activity';

describe('OutputActivity', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function create() {
    const changes: boolean[] = [];
    const activity = new OutputActivity({ onChange: (busy) => changes.push(busy) });
    return { activity, changes };
  }

  /** Painting output every `every` ms for `ms`, as a working agent's spinner sends. */
  function paintFor(activity: OutputActivity, ms: number, every = 100) {
    for (let t = 0; t <= ms; t += every) {
      activity.output();
      vi.advanceTimersByTime(every);
    }
  }

  it('turns on once output has kept coming, and stays on through it', () => {
    const { activity, changes } = create();
    paintFor(activity, 900);
    expect(activity.busy).toBe(false);
    paintFor(activity, 5_000, 500);
    expect(activity.busy).toBe(true);
    expect(changes).toEqual([true]);
  });

  it('turns off after silence', () => {
    const { activity, changes } = create();
    paintFor(activity, 2_000);
    expect(activity.busy).toBe(true);
    vi.advanceTimersByTime(1_800);
    expect(activity.busy).toBe(true);
    vi.advanceTimersByTime(200);
    expect(activity.busy).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('never turns on from a single repaint or a resize burst', () => {
    const { activity, changes } = create();
    activity.output();
    vi.advanceTimersByTime(5_000);
    for (let i = 0; i < 4; i++) {
      activity.output();
      vi.advanceTimersByTime(100);
    }
    vi.advanceTimersByTime(5_000);
    expect(changes).toEqual([]);
  });

  it('never turns on from an idle program repainting about once a second', () => {
    const { activity, changes } = create();
    paintFor(activity, 10_000, 1_000);
    expect(changes).toEqual([]);
  });

  it('counts a run anew after silence', () => {
    const { activity, changes } = create();
    activity.output();
    vi.advanceTimersByTime(2_100);
    activity.output();
    expect(changes).toEqual([]);
  });

  it('reports a quiet stretch its late timer missed before counting the next chunk', () => {
    const { activity, changes } = create();
    paintFor(activity, 2_000);
    // The clock moves past the quiet period without the timer firing.
    vi.setSystemTime(Date.now() + 2_500);
    activity.output();
    expect(activity.busy).toBe(false);
    expect(changes).toEqual([true, false]);
    paintFor(activity, 1_000);
    expect(changes).toEqual([true, false, true]);
  });

  it('reset turns it off without publishing', () => {
    const { activity, changes } = create();
    paintFor(activity, 2_000);
    activity.reset();
    expect(activity.busy).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(changes).toEqual([true]);
    activity.output();
    vi.advanceTimersByTime(500);
    activity.output();
    expect(activity.busy).toBe(false);
  });

  it('publishes nothing once disposed', () => {
    const { activity, changes } = create();
    paintFor(activity, 2_000);
    activity.dispose();
    vi.advanceTimersByTime(5_000);
    paintFor(activity, 2_000);
    expect(changes).toEqual([true]);
  });
});
