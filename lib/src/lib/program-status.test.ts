import { describe, expect, it } from 'vitest';
import {
  attentionRecord,
  blockedRecord,
  createProgramRecords,
  hasErrorRecord,
  normalizeProgramAttention,
  programApp,
  programStatusPhrase,
  programSummary,
  workingProgress,
  type ProgramRecord,
} from './program-status';

function record(fields: Partial<ProgramRecord> & Pick<ProgramRecord, 'state'>): ProgramRecord {
  return { id: '', kind: null, progress: null, app: null, title: null, msg: null, ...fields };
}

const set = (fields: Partial<ProgramRecord> & Pick<ProgramRecord, 'state'>) => ({ op: 'set', record: record(fields) }) as const;
const ids = (records: readonly ProgramRecord[]) => records.map((r) => r.id);

describe('createProgramRecords', () => {
  it('replaces a record whole', () => {
    const store = createProgramRecords();
    expect(store.apply(set({ state: 'blocked', kind: 'permission', app: 'claude', msg: 'approve Bash' }))).toBe(true);
    expect(store.apply(set({ state: 'working' }))).toBe(true);
    expect(store.list()).toEqual([record({ state: 'working' })]);
  });

  it('treats an identical report as a no-op, keeping the list identity', () => {
    const store = createProgramRecords();
    store.apply(set({ state: 'working', app: 'codex' }));
    const before = store.list();
    expect(store.apply(set({ state: 'working', app: 'codex' }))).toBe(false);
    expect(store.list()).toBe(before);
  });

  it('clears a record and its subtree, and nothing that only shares a prefix', () => {
    const store = createProgramRecords();
    for (const id of ['', 'build', 'build/test', 'build/test/unit', 'builder']) store.apply(set({ id, state: 'working' }));
    expect(store.apply({ op: 'clear', id: 'build' })).toBe(true);
    expect(ids(store.list())).toEqual(['', 'builder']);
    expect(store.apply({ op: 'clear', id: 'missing' })).toBe(false);
    expect(store.apply({ op: 'clearAll' })).toBe(true);
    expect(store.list()).toEqual([]);
  });

  it('lists in first-report order with the root first', () => {
    const store = createProgramRecords();
    store.apply(set({ id: 'a', state: 'working' }));
    store.apply(set({ id: 'b', state: 'working' }));
    store.apply(set({ state: 'idle' }));
    store.apply(set({ id: 'a', state: 'done' }));
    expect(ids(store.list())).toEqual(['', 'a', 'b']);
  });

  it('evicts the least recently reported record at the cap', () => {
    const store = createProgramRecords(3);
    store.apply(set({ id: 'a', state: 'working' }));
    store.apply(set({ id: 'b', state: 'working' }));
    store.apply(set({ id: 'c', state: 'working' }));
    // An identical repeat still counts as a report.
    store.apply(set({ id: 'a', state: 'working' }));
    store.apply(set({ id: 'd', state: 'working' }));
    expect(ids(store.list())).toEqual(['a', 'c', 'd']);
  });

  it('drops working, blocked and idle at a finish, keeping done and error', () => {
    const store = createProgramRecords();
    for (const [id, state] of [['', 'idle'], ['w', 'working'], ['b', 'blocked'], ['d', 'done'], ['e', 'error']] as const) {
      store.apply(set({ id, state }));
    }
    expect(store.dropAtFinish()).toBe(true);
    expect(ids(store.list())).toEqual(['d', 'e']);
    expect(store.dropAtFinish()).toBe(false);
  });

  it('drops every record at a command start or reset', () => {
    const store = createProgramRecords();
    store.apply(set({ state: 'done' }));
    store.apply(set({ id: 'x', state: 'error' }));
    expect(store.dropAll()).toBe(true);
    expect(store.list()).toEqual([]);
    expect(store.dropAll()).toBe(false);
  });
});

describe('program status reads', () => {
  const records = [
    record({ state: 'done' }),
    record({ id: 'a', state: 'error' }),
    record({ id: 'b', state: 'working' }),
    record({ id: 'c', state: 'working', progress: 40 }),
    record({ id: 'd', state: 'blocked', kind: 'question' }),
  ];

  it('picks the most urgent attention record: blocked, then error, then done', () => {
    expect(attentionRecord(records)?.id).toBe('d');
    expect(attentionRecord(records.filter((r) => r.state !== 'blocked'))?.id).toBe('a');
    expect(attentionRecord(records.filter((r) => r.state === 'done' || r.state === 'working'))?.id).toBe('');
    expect(attentionRecord(records.filter((r) => r.state === 'working'))).toBeNull();
    expect(blockedRecord(records)?.id).toBe('d');
    expect(blockedRecord(records.slice(0, 4))).toBeNull();
  });

  it('answers error and working', () => {
    expect(hasErrorRecord(records)).toBe(true);
    expect(hasErrorRecord(records.slice(2))).toBe(false);
    expect(workingProgress(records)).toEqual({ progress: 40 });
    expect(workingProgress(records.slice(0, 3))).toEqual({ progress: null });
    expect(workingProgress(records.slice(0, 2))).toBeNull();
  });

  it('takes a record\'s app, else its nearest ancestor\'s that has one', () => {
    const tree = [
      record({ state: 'working', app: 'claude' }),
      record({ id: 'a', state: 'working' }),
      record({ id: 'a/b', state: 'working', app: 'bash' }),
      record({ id: 'a/b/c', state: 'working' }),
      record({ id: 'x/y', state: 'working' }),
    ];
    expect(tree.map((r) => programApp(tree, r))).toEqual(['claude', 'claude', 'bash', 'bash', 'claude']);
    expect(programApp(tree.slice(1, 2), tree[1])).toBeNull();
  });

  it('names each status with its fixed phrase', () => {
    expect(programStatusPhrase({ state: 'blocked', kind: 'permission' })).toBe('Needs permission');
    expect(programStatusPhrase({ state: 'blocked', kind: 'question' })).toBe('Has a question');
    expect(programStatusPhrase({ state: 'blocked', kind: 'auth' })).toBe('Needs sign-in');
    expect(programStatusPhrase({ state: 'blocked', kind: null })).toBe('Blocked');
    expect(programStatusPhrase({ state: 'done', kind: null })).toBe('Finished');
    expect(programStatusPhrase({ state: 'error', kind: null })).toBe('Failed');
  });
});

describe('programSummary', () => {
  it('names the blocked record, else an error, else a done one, else working with its progress', () => {
    const blocked = record({ id: 'b', state: 'blocked', kind: 'question' });
    const error = record({ id: 'e', state: 'error' });
    const done = record({ id: 'd', state: 'done' });
    expect(programSummary([done, error, blocked], 'blocked', null)).toEqual({ state: 'blocked', kind: 'question', progress: null });
    expect(programSummary([done, error], null, null)).toEqual({ state: 'error', kind: null, progress: null });
    expect(programSummary([done, record({ id: 'w', state: 'working' })], 'working', 40)).toEqual({ state: 'done', kind: null, progress: null });
    expect(programSummary([], 'working', 75)).toEqual({ state: 'working', kind: null, progress: 75 });
    expect(programSummary([record({ state: 'idle' })], null, null)).toBeNull();
  });
});

describe('normalizeProgramAttention', () => {
  it('reads only an attention state, and a kind only beside blocked', () => {
    expect(normalizeProgramAttention({ state: 'blocked', kind: 'auth' })).toEqual({ state: 'blocked', kind: 'auth' });
    expect(normalizeProgramAttention({ state: 'done' })).toEqual({ state: 'done', kind: null });
    for (const value of [null, 'done', { state: 'working', kind: null }, { state: 'done', kind: 'auth' }, { state: 'blocked', kind: 'other' }]) {
      expect(normalizeProgramAttention(value), JSON.stringify(value)).toBeNull();
    }
  });
});
