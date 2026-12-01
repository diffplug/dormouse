/**
 * Where a Node-resident host keeps the agent resume invocations it captured
 * while tearing down, and how a cold start claims them exactly once
 * (docs/compatible-agents.md -> "Recovery record").
 *
 * The record is single-use, rebuilt-invocation-only, and never a buffer: only
 * what `detectResumeCommand` recognized is written, so no transcript reaches
 * disk. It is deliberately NOT part of the persisted session — a webview that
 * could save it back would replay a stale invocation on a later restore
 * (docs/compatible-agents.md -> "Cold restore").
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { noCommands, silent, type RecoveryLog } from './recovery-capture';

const FILE_NAME = 'recovery.json';

/** How long a record stays offerable. One cold start consumes it; this only
 *  bounds a host that never comes back. */
export const RECOVERY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface PersistedRecovery {
  createdAt: number;
  /** Surface id -> canonical agent resume invocation. */
  commands: Record<string, string>;
}

/** `renameSync`, retried while Windows reports the destination held (a virus
 *  scanner, a reader, a pending deletion): ten 10ms waits, still synchronous,
 *  like the write it finishes. Throws the last failure. */
function renameRetryingSync(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      const retryable = process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY');
      if (attempt >= 11 || !retryable) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

export interface RecoveryStore {
  /**
   * A teardown is about to capture. The FIRST call of a process replaces
   * whatever the last run left; later calls merge, because a Window captures
   * separately and the second must not wipe the first.
   */
  beginCapture(): void;
  /** Merge one detected invocation and persist immediately. */
  record(id: string, command: string): void;
  /**
   * A live `OSC 7577` record changed: a command to keep, or null to drop it.
   * Persisted immediately, so a host that dies without a teardown still leaves
   * it for the next cold start; the first `beginCapture` drops every report.
   */
  report(id: string, command: string | null): void;
  /** Claim the commands belonging to `paneIds`, removing each as it is handed out. */
  take(paneIds: Iterable<string>): Record<string, string>;
  /** Whether a write survives this process. `false` is the no-directory store. */
  readonly persistent: boolean;
}

/**
 * The record under `dir`, or a memory-only store when no directory was given.
 *
 * Owner-only on Unix and temp-then-rename, because a kill during the write must not
 * leave a torn record for the next start to parse — the same durability shape as
 * the standalone session snapshot.
 */
export function createRecoveryStore(dir?: string, opts: { log?: RecoveryLog } = {}): RecoveryStore {
  const log = opts.log ?? silent;
  const file = dir ? path.join(dir, FILE_NAME) : null;
  if (!file) {
    log.error('[recovery] no state directory; agent recovery will not survive this process');
  }

  // What this process captured at teardown, and what its programs reported live
  // (`OSC 7577`). Together, the memory-only store's whole content; a capture
  // wins over a report for the same id.
  let captured: Record<string, string> = noCommands();
  const reported: Record<string, string> = noCommands();
  let clearedThisProcess = false;
  // What is left of the previous run's record, once read. `null` until this
  // process first takes or writes.
  let unclaimed: Record<string, string> | null = null;

  const current = (): Record<string, string> => Object.assign(noCommands(), reported, captured);

  // The previous run's record moves into memory before this process first
  // writes the name, so a live report never overwrites what a cold start has
  // yet to claim.
  const claimPrevious = (): Record<string, string> => {
    unclaimed ??= file ? readAndClearRecord(file, log) : current();
    return unclaimed;
  };

  const persist = (): void => {
    if (!file) return;
    claimPrevious();
    const commands = current();
    if (Object.keys(commands).length === 0) {
      try {
        fs.rmSync(file, { force: true });
      } catch (err) {
        log.error(`[recovery] could not clear the record: ${String(err)}`);
      }
      return;
    }
    const payload: PersistedRecovery = { createdAt: Date.now(), commands };
    // Per-write name, never a fixed `${file}.tmp`: two hosts sharing this
    // directory would otherwise rename each other's half-written temp over the
    // record. The `finally` is what keeps a failed write from leaving one behind.
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      // Unix mode applies before bytes are written and survives the rename.
      // Windows permissions come from the containing directory.
      fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      renameRetryingSync(tmp, file);
    } catch (err) {
      log.error(`[recovery] write failed: ${String(err)}`);
    } finally {
      try { fs.rmSync(tmp, { force: true }); } catch { /* the rename already took it */ }
    }
  };

  return {
    persistent: file !== null,

    beginCapture(): void {
      if (clearedThisProcess) return;
      clearedThisProcess = true;
      // Clear before anything can return early. A record is only ever consumed by
      // a cold start that actually restores, so a teardown that captures nothing
      // must not leave the last one sitting there — otherwise a run that restores
      // nothing carries the record forward and a much later restore auto-runs a
      // week-old invocation unprompted. `record` re-creates it the moment
      // anything is detected. Live reports go too: the capture hands each one
      // whose owner still runs back through `record`, and one whose owner exited
      // without clearing must not outlive the teardown.
      captured = noCommands();
      for (const id of Object.keys(reported)) delete reported[id];
      persist();
    },

    record(id: string, command: string): void {
      captured[id] = command;
      // Persist on every change rather than once at the end. The write is a few
      // hundred bytes and costs well under a millisecond, and the shutdown budget
      // can end the capture at any instant.
      persist();
    },

    report(id: string, command: string | null): void {
      if (command === null) {
        if (!(id in reported)) return;
        delete reported[id];
      } else {
        if (reported[id] === command) return;
        reported[id] = command;
      }
      persist();
    },

    take(paneIds: Iterable<string>): Record<string, string> {
      const remaining = claimPrevious();
      const claimed: Record<string, string> = noCommands();
      for (const id of paneIds) {
        const command = remaining[id];
        if (command === undefined) continue;
        claimed[id] = command;
        // Entries leave the map as they are claimed, so no id is ever handed out
        // twice — a second container claiming its share sees only the remainder.
        delete remaining[id];
      }
      log.info(`[recovery] handing ${Object.keys(claimed).length} command(s) to a cold restore`
        + ` (${Object.keys(remaining).length} unclaimed)`);
      return claimed;
    },
  };
}

/**
 * Read the record and remove it. Destructive on the first call of a process, so
 * the durable copy is gone before anything can act on it and a failed start
 * cannot replay it.
 */
function readAndClearRecord(file: string, log: RecoveryLog): Record<string, string> {
  // Claimed by renaming it onto a name of our own before reading, never read and
  // then unlinked by name: a host sharing this directory can rename a fresh
  // record in between, which that unlink would destroy unread, and two
  // concurrent unlinks of one path can both report success (APFS does), handing
  // one record to two cold starts. Exactly one rename wins.
  const claim = `${file}.${randomUUID()}.claim`;
  try {
    fs.renameSync(file, claim);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return noCommands();
    // If it cannot be removed, do not use it — better to lose one recovery than
    // to re-run an agent on every start from a record we cannot clear.
    log.error('[recovery] could not clear record; ignoring it');
    return noCommands();
  }

  let recovery: PersistedRecovery | null = null;
  try {
    recovery = JSON.parse(fs.readFileSync(claim, 'utf8')) as PersistedRecovery;
  } catch (err) {
    // Destructive even on a parse failure: the claim already took it off the
    // record's name, so a record that cannot be understood is not retried.
    log.error(`[recovery] unreadable record; discarding: ${String(err)}`);
  }
  // A claim left behind is inert: nothing reads anything but the record's name.
  try { fs.rmSync(claim, { force: true }); } catch { /* best effort */ }
  if (!recovery) return noCommands();

  // A non-numeric date gives a NaN age and an infinite one -Infinity; both
  // pass the bound below.
  const createdAt: unknown = recovery.createdAt;
  if (!Number.isFinite(createdAt)) {
    log.info(`[recovery] discarding record with createdAt ${String(createdAt)}`);
    return noCommands();
  }
  const age = Date.now() - (createdAt as number);
  if (age > RECOVERY_MAX_AGE_MS) {
    log.info(`[recovery] discarding record ${Math.round(age / 86_400_000)}d old`);
    return noCommands();
  }

  // Shape-guard every entry. This file is plain JSON on disk and its values end up
  // typed into a shell, so a torn or hand-edited record must fail as one dropped
  // entry rather than as something later code has to survive.
  const raw: unknown = recovery.commands;
  const commands: Record<string, string> = noCommands();
  if (raw && typeof raw === 'object') {
    for (const [id, command] of Object.entries(raw)) {
      if (typeof command !== 'string') {
        log.error(`[recovery] dropping ${id}: expected a string, got ${typeof command}`);
        continue;
      }
      commands[id] = command;
    }
  }
  log.info(`[recovery] read ${Object.keys(commands).length} command(s) from the record`);
  return commands;
}
