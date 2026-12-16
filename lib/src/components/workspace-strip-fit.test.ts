import { describe, expect, it } from 'vitest';
import { fitWorkspaceTabs } from './workspace-strip-fit';

const ids = ['a', 'b', 'c', 'd', 'e'];
const widths = new Map(ids.map((id) => [id, 100]));
const fit = (room: number, pinned: string[] = [], moreWidth = 50) =>
  fitWorkspaceTabs({ ids, widths, room, gap: 10, moreWidth, pinned: new Set(pinned) });

describe('fitWorkspaceTabs', () => {
  it('hides nothing when every tab fits, without reserving the control', () => {
    expect(fit(550)).toEqual([]);
  });

  it('reserves the control once anything overflows', () => {
    // 449 would hold four tabs alone; beside the control's 60 it holds three.
    expect(fit(449)).toEqual(['d', 'e']);
  });

  it('swaps a pinned tab past the cut into the last place', () => {
    expect(fit(449, ['e'])).toEqual(['c', 'd']);
  });

  it('leaves a pinned tab that already fits where it is', () => {
    expect(fit(449, ['b'])).toEqual(['d', 'e']);
  });

  it('keeps two pinned tabs, pushing out unpinned ones only', () => {
    expect(fit(300, ['a', 'e'])).toEqual(['b', 'c', 'd']);
  });

  it('pushes out an unpinned tab ahead of a pinned one it would otherwise stop at', () => {
    // The prefix ends on c, itself pinned: b goes to make e's room.
    expect(fit(449, ['c', 'e'])).toEqual(['b', 'd']);
  });

  it('shows a pinned tab wider than the room', () => {
    expect(fit(80, ['c'])).toEqual(['a', 'b', 'd', 'e']);
  });
});
