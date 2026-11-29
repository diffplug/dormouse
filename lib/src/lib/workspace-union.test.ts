import { describe, expect, it } from 'vitest';
import { computeWorkspaceUnion, nextTodoMember, type WorkspaceUnion } from './workspace-union';
import { DEFAULT_ACTIVITY_STATE, type ActivityState } from './session-activity-store';

function activity(entries: Record<string, Partial<ActivityState>>): Map<string, ActivityState> {
  return new Map(Object.entries(entries).map(([id, partial]) => [id, { ...DEFAULT_ACTIVITY_STATE, ...partial }]));
}

const episode = (id: string, startedAt: number) => ({ id, startedAt });

const EMPTY: WorkspaceUnion = { ringing: false, todo: false, phase: null, count: 0, ringingSince: null };

describe('computeWorkspaceUnion', () => {
  it('owes nothing for a working member, but shows its phase', () => {
    const union = computeWorkspaceUnion(['a', 'b'], activity({ a: {}, b: { phase: 'working' } }));
    expect(union).toEqual({ ...EMPTY, phase: 'working' });
  });

  it('is blocked over working, and counts a blocked member once', () => {
    const union = computeWorkspaceUnion(
      ['a', 'b', 'c'],
      activity({ a: { phase: 'working' }, b: { phase: 'blocked' }, c: { phase: 'blocked', todo: true } }),
    );
    expect(union).toEqual({ ...EMPTY, todo: true, phase: 'blocked', count: 2 });
    expect(computeWorkspaceUnion(['b', 'a'], activity({ a: { phase: 'working' }, b: { phase: 'blocked' } })).phase).toBe('blocked');
  });

  it('reports ringing when any terminal Session is ALERT_RINGING', () => {
    const union = computeWorkspaceUnion(['a', 'b'], activity({ a: {}, b: { status: 'ALERT_RINGING' } }));
    expect(union).toEqual({ ringing: true, todo: false, count: 1, phase: null, ringingSince: null });
  });

  it('reports todo for a flagged terminal Session', () => {
    const union = computeWorkspaceUnion(['a'], activity({ a: { todo: true } }));
    expect(union).toEqual({ ringing: false, todo: true, count: 1, phase: null, ringingSince: null });
  });

  it('counts a browser Surface TODO (no ring) — status stays IDLE', () => {
    const union = computeWorkspaceUnion(['web'], activity({ web: { status: 'IDLE', todo: true } }));
    expect(union).toEqual({ ringing: false, todo: true, count: 1, phase: null, ringingSince: null });
  });

  it('counts a surface that is both ringing and todo only once', () => {
    const union = computeWorkspaceUnion(['a'], activity({ a: { status: 'ALERT_RINGING', todo: true } }));
    expect(union).toEqual({ ringing: true, todo: true, count: 1, phase: null, ringingSince: null });
  });

  it('sums distinct surfaces owing attention', () => {
    const union = computeWorkspaceUnion(
      ['a', 'b', 'c', 'd'],
      activity({ a: { status: 'ALERT_RINGING' }, b: { todo: true }, c: { phase: 'working' }, d: {} }),
    );
    expect(union).toEqual({ ringing: true, todo: true, count: 2, phase: 'working', ringingSince: null });
  });

  it('ignores surface ids with no activity entry', () => {
    const union = computeWorkspaceUnion(['a', 'missing'], activity({ a: { todo: true } }));
    expect(union).toEqual({ ringing: false, todo: true, count: 1, phase: null, ringingSince: null });
  });

  it('starts ringing at the earliest ringing member, whatever the iteration order', () => {
    const union = computeWorkspaceUnion(
      ['a', 'b', 'c'],
      activity({
        b: { status: 'ALERT_RINGING', episode: episode('later', 2_000) },
        a: { status: 'ALERT_RINGING', episode: episode('first', 1_000) },
        c: { todo: true },
      }),
    );
    expect(union).toEqual({ ringing: true, todo: true, count: 3, phase: null, ringingSince: 1_000 });
  });

  it('ignores a quiet member\'s stale episode', () => {
    const union = computeWorkspaceUnion(
      ['a', 'b'],
      activity({
        a: { phase: 'working', episode: episode('stale', 1) },
        b: { status: 'ALERT_RINGING', episode: episode('live', 9) },
      }),
    );
    expect(union.ringingSince).toBe(9);
  });

  it('is empty for an empty surface set', () => {
    expect(computeWorkspaceUnion([], activity({ a: { todo: true } }))).toEqual(EMPTY);
  });
});

describe('nextTodoMember', () => {
  const order = ['a', 'b', 'c', 'd'];
  const todos = activity({ a: {}, b: { todo: true }, c: { status: 'ALERT_RINGING' }, d: { todo: true } });

  it('starts from the first member when nothing, or no member, is selected', () => {
    expect(nextTodoMember(order, null, todos)).toBe('b');
    expect(nextTodoMember(order, 'gone', todos)).toBe('b');
  });

  it('moves past the selection to the next TODO, skipping a ring without one, and wraps', () => {
    expect(nextTodoMember(order, 'a', todos)).toBe('b');
    expect(nextTodoMember(order, 'b', todos)).toBe('d');
    expect(nextTodoMember(order, 'd', todos)).toBe('b');
  });

  it('stays on the only TODO, and finds none when no member has one', () => {
    expect(nextTodoMember(order, 'b', activity({ b: { todo: true } }))).toBe('b');
    expect(nextTodoMember(order, 'b', activity({ c: { status: 'ALERT_RINGING' } }))).toBeNull();
    expect(nextTodoMember([], null, todos)).toBeNull();
  });

  it('enters another blocked member before any TODO, and a blocked selection last', () => {
    const states = activity({ a: { todo: true }, b: { phase: 'blocked' }, c: { todo: true } });
    expect(nextTodoMember(['a', 'b', 'c'], null, states)).toBe('b');
    expect(nextTodoMember(['a', 'b', 'c'], 'c', states)).toBe('b');
    expect(nextTodoMember(['a', 'b', 'c'], 'b', states)).toBe('c');
    expect(nextTodoMember(['a', 'b', 'c'], 'b', activity({ b: { phase: 'blocked' } }))).toBe('b');
  });
});

describe('nextTodoMember for the blocked mark', () => {
  const order = ['a', 'b', 'c', 'd'];
  const states = activity({ a: { todo: true }, b: { phase: 'blocked' }, c: { status: 'ALERT_RINGING' }, d: { phase: 'blocked', todo: true } });

  it('cycles the blocked members after the selection, wrapping, a TODO or a ring aside', () => {
    expect(nextTodoMember(order, null, states, 'blocked')).toBe('b');
    expect(nextTodoMember(order, 'gone', states, 'blocked')).toBe('b');
    expect(nextTodoMember(order, 'a', states, 'blocked')).toBe('b');
    expect(nextTodoMember(order, 'b', states, 'blocked')).toBe('d');
    expect(nextTodoMember(order, 'd', states, 'blocked')).toBe('b');
  });

  it('enters the only blocked member again, and finds none when no member is blocked', () => {
    expect(nextTodoMember(order, 'b', activity({ b: { phase: 'blocked' } }), 'blocked')).toBe('b');
    expect(nextTodoMember(order, 'a', activity({ a: { todo: true }, c: { status: 'ALERT_RINGING', phase: 'working' } }), 'blocked')).toBeNull();
    expect(nextTodoMember([], null, states, 'blocked')).toBeNull();
  });
});
