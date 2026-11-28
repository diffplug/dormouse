/**
 * OSC 7501 program status records: the per-Session store and the pure reads UI
 * makes of it. The wire grammar is `parseOsc7501` in `terminal-protocol.ts`.
 */

export type ProgramState = 'idle' | 'working' | 'done' | 'blocked' | 'error';
export type BlockedKind = 'permission' | 'question' | 'auth';
export interface ProgramRecord {
  /** The id path; `''` is the root. */
  id: string;
  state: ProgramState;
  kind: BlockedKind | null;
  progress: number | null;
  app: string | null;
  title: string | null;
  msg: string | null;
}
export type ProgramPhase = 'blocked' | 'working' | null;

/** The states that ask for the user, most urgent first. */
export type ProgramAttentionState = 'blocked' | 'error' | 'done';
export interface ProgramAttention {
  state: ProgramAttentionState;
  kind: BlockedKind | null;
}

/** What one valid OSC 7501 report asks of the store. */
export type ProgramReport =
  | { op: 'set'; record: ProgramRecord }
  /** `state=clear` with an id: that record and every record beneath it. */
  | { op: 'clear'; id: string }
  /** `state=clear` with no id. */
  | { op: 'clearAll' };

export interface ProgramRecords {
  /** Whether the report changed any record. */
  apply(report: ProgramReport): boolean;
  /** A prompt, command finish, or PTY exit: drops `working`, `blocked`, and `idle`. */
  dropAtFinish(): boolean;
  /** A command start or RIS: drops every record. */
  dropAll(): boolean;
  /** Every record in the order first reported, the root first. Stable identity until a change. */
  list(): readonly ProgramRecord[];
}

/** The fewest records the published spec lets a terminal keep. */
export const PROGRAM_RECORD_CAP = 64;

const ATTENTION_ORDER: readonly ProgramAttentionState[] = ['blocked', 'error', 'done'];

export function createProgramRecords(cap = PROGRAM_RECORD_CAP): ProgramRecords {
  // Map order is first-report order; `reportedAt` orders eviction.
  const records = new Map<string, { record: ProgramRecord; reportedAt: number }>();
  let clock = 0;
  let listed: readonly ProgramRecord[] | null = null;

  const removeWhere = (drop: (record: ProgramRecord) => boolean): boolean => {
    let changed = false;
    for (const [id, entry] of records) {
      if (!drop(entry.record)) continue;
      records.delete(id);
      changed = true;
    }
    if (changed) listed = null;
    return changed;
  };

  const set = (record: ProgramRecord): boolean => {
    const standing = records.get(record.id);
    clock += 1;
    if (standing) {
      // A repeat still counts as reported: it keeps a live program from eviction.
      standing.reportedAt = clock;
      if (sameRecord(standing.record, record)) return false;
      standing.record = record;
    } else {
      if (records.size >= cap) evictLeastRecent(records);
      records.set(record.id, { record, reportedAt: clock });
    }
    listed = null;
    return true;
  };

  return {
    apply(report) {
      switch (report.op) {
        case 'set':
          return set(report.record);
        case 'clear': {
          const prefix = `${report.id}/`;
          return removeWhere((record) => record.id === report.id || record.id.startsWith(prefix));
        }
        case 'clearAll':
          return removeWhere(() => true);
      }
    },
    dropAtFinish: () => removeWhere((record) => record.state !== 'done' && record.state !== 'error'),
    dropAll: () => removeWhere(() => true),
    list() {
      if (listed) return listed;
      const all = [...records.values()].map((entry) => entry.record);
      const root = all.findIndex((record) => record.id === '');
      if (root > 0) all.unshift(...all.splice(root, 1));
      listed = Object.freeze(all);
      return listed;
    },
  };
}

function evictLeastRecent(records: Map<string, { reportedAt: number }>): void {
  let oldest: string | null = null;
  let oldestAt = Number.POSITIVE_INFINITY;
  for (const [id, entry] of records) {
    if (entry.reportedAt < oldestAt) {
      oldest = id;
      oldestAt = entry.reportedAt;
    }
  }
  if (oldest !== null) records.delete(oldest);
}

function sameRecord(a: ProgramRecord, b: ProgramRecord): boolean {
  return a.state === b.state && a.kind === b.kind && a.progress === b.progress
    && a.app === b.app && a.title === b.title && a.msg === b.msg;
}

/** The most urgent record asking for the user: blocked, then error, then done; the first listed within a state. */
export function attentionRecord(records: readonly ProgramRecord[]): ProgramRecord | null {
  for (const state of ATTENTION_ORDER) {
    const record = records.find((candidate) => candidate.state === state);
    if (record) return record;
  }
  return null;
}

/** `record`'s `app`, else its nearest ancestor's that has one; the root is every record's ancestor. */
export function programApp(records: readonly ProgramRecord[], record: ProgramRecord): string | null {
  let { id, app } = record;
  while (app === null && id !== '') {
    id = id.slice(0, Math.max(0, id.lastIndexOf('/')));
    app = records.find((candidate) => candidate.id === id)?.app ?? null;
  }
  return app;
}

export function blockedRecord(records: readonly ProgramRecord[]): ProgramRecord | null {
  return records.find((record) => record.state === 'blocked') ?? null;
}

export function hasErrorRecord(records: readonly ProgramRecord[]): boolean {
  return records.some((record) => record.state === 'error');
}

/** `null` when no record is working; else the first percentage a working record gave. */
export function workingProgress(records: readonly ProgramRecord[]): { progress: number | null } | null {
  let working = false;
  for (const record of records) {
    if (record.state !== 'working') continue;
    if (record.progress !== null) return { progress: record.progress };
    working = true;
  }
  return working ? { progress: null } : null;
}

/** The one status `dor list` shows for a Session: its blocked record, else
 *  an error, else a done one, else `working` with its percentage; null with none of those. */
export interface ProgramSummary {
  state: ProgramAttentionState | 'working';
  kind: BlockedKind | null;
  progress: number | null;
}

export function programSummary(records: readonly ProgramRecord[], phase: ProgramPhase, progress: number | null): ProgramSummary | null {
  const record = attentionRecord(records);
  if (record) return { state: record.state as ProgramAttentionState, kind: record.kind, progress: null };
  return phase === 'working' ? { state: 'working', kind: null, progress } : null;
}

const BLOCKED_KINDS: readonly BlockedKind[] = ['permission', 'question', 'auth'];

/** `value` as an attention status, or null when it is not one: the shape a persisted `OSC 7501` notification must carry. */
export function normalizeProgramAttention(value: unknown): ProgramAttention | null {
  if (!value || typeof value !== 'object') return null;
  const { state, kind } = value as Record<string, unknown>;
  if (!(ATTENTION_ORDER as readonly unknown[]).includes(state)) return null;
  if (kind === null || kind === undefined) return { state: state as ProgramAttentionState, kind: null };
  if (state !== 'blocked' || !(BLOCKED_KINDS as readonly unknown[]).includes(kind)) return null;
  return { state, kind: kind as BlockedKind };
}

export function isAttentionState(state: ProgramState): state is ProgramAttentionState {
  return (ATTENTION_ORDER as readonly string[]).includes(state);
}

/** The fixed English phrase UI shows for an attention status; a program's own text never replaces it. */
export function programStatusPhrase(status: ProgramAttention): string {
  if (status.state === 'done') return 'Finished';
  if (status.state === 'error') return 'Failed';
  switch (status.kind) {
    case 'permission': return 'Needs permission';
    case 'question': return 'Has a question';
    case 'auth': return 'Needs sign-in';
    default: return 'Blocked';
  }
}
