/**
 * OSC 7577, the Program Resume Protocol rev 0.5
 * (superlogical.com/rex/docs/build/program-resume): a program reports, signed
 * with its PTY's `OSC7577_TOKEN`, the command that resumes it.
 *
 * Host-side only. The token never leaves the process that owns the PTY and the
 * PTY's own environment, so the renderer's replay parse, which sees the same
 * sequences, can never verify one. Only a report naming a registered agent's
 * resume invocation (`normalizeResumeCommand`) becomes a record; any other
 * program is treated as no record at all (docs/compatible-agents.md ->
 * "Program resume reports").
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { normalizeResumeCommand } from '../lib/resume-patterns';
import { decodeReportText, OSC7501_KEY_RE, OSC7501_VALUE_RE, OSC7577_BODY_LIMIT } from '../lib/terminal-protocol';
import type { RecoveryLog } from './recovery-capture';

/** Every token a terminal may issue. Mirrored as `RESUME_TOKEN_RE` in
 *  `standalone/sidecar/pty-core.js`, pinned by `mirrored-constants.test.ts`. */
export const RESUME_TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;

/** A fresh secret a host issues one PTY spawn — its resume token, its shell's
 *  nonce: 24 random bytes as 32 base64url characters, within `RESUME_TOKEN_RE`. */
export function issueHostToken(): string {
  return randomBytes(24).toString('base64url');
}
/** How far a report's `time` may sit from this clock, in seconds. */
const CLOCK_WINDOW_S = 60;
const ARGV_LIMIT = 64;
const NUMBER_RE = /^[1-9][0-9]{0,15}$/;
const MAC_RE = /^[0-9a-f]{64}$/;
/** The keys this terminal implements, for a report's `need`. */
const IMPLEMENTED = new Set(['pid', 'time', 'argv', 'cwd', 'clear', 'need', 'mac']);

type ResumeReport =
  /** No record changes: a bad or missing mac, a stale or skewed time, a truncation. */
  | { kind: 'ignored' }
  /** Signed and current but malformed: the owner's record goes. */
  | { kind: 'rejected'; pid: number }
  | { kind: 'clear'; pid: number; time: number }
  | { kind: 'set'; pid: number; time: number; argv: string[] };

/**
 * One report body (what follows `7577;`), verified against `token` before any
 * other key is read. `nowS` is this clock in Unix seconds.
 */
export function parseResumeReport(body: string, token: string, nowS: number): ResumeReport {
  const ignored: ResumeReport = { kind: 'ignored' };
  if (body.length > OSC7577_BODY_LIMIT) return ignored;
  const macAt = body.lastIndexOf(':mac=');
  if (macAt === -1) return ignored;
  const signed = body.slice(0, macAt);
  const mac = body.slice(macAt + ':mac='.length);
  if (!MAC_RE.test(mac)) return ignored;
  const expected = createHash('sha256').update(`${signed}:${token}`, 'utf8').digest();
  if (!timingSafeEqual(expected, Buffer.from(mac, 'hex'))) return ignored;

  const pairs = new Map<string, string>();
  let malformed = false;
  for (const part of signed.split(':')) {
    const separator = part.indexOf('=');
    const key = separator === -1 ? '' : part.slice(0, separator);
    const value = separator === -1 ? '' : part.slice(separator + 1);
    if (!OSC7501_KEY_RE.test(key) || !OSC7501_VALUE_RE.test(value) || pairs.has(key) || key === 'mac') {
      malformed = true;
      continue;
    }
    pairs.set(key, value);
  }

  const time = numberOf(pairs.get('time'));
  if (time === null || Math.abs(nowS - time) > CLOCK_WINDOW_S) return ignored;
  const pid = numberOf(pairs.get('pid'));
  if (pid === null) return ignored;
  const rejected: ResumeReport = { kind: 'rejected', pid };
  if (malformed) return rejected;

  const need = pairs.get('need');
  if (need !== undefined && need.split(',').some((key) => !IMPLEMENTED.has(key))) return rejected;
  const cwd = pairs.get('cwd');
  if (cwd !== undefined) {
    const decoded = decodeReportText(cwd);
    if (decoded === null || !isAbsolutePath(decoded)) return rejected;
  }
  const clear = pairs.get('clear');
  const rawArgv = pairs.get('argv');
  if ((clear === undefined) === (rawArgv === undefined)) return rejected;
  if (clear !== undefined) return clear === '1' ? { kind: 'clear', pid, time } : rejected;

  const elements = rawArgv!.split(',');
  if (elements.length > ARGV_LIMIT) return rejected;
  const argv: string[] = [];
  for (const element of elements) {
    const decoded = decodeReportText(element);
    if (decoded === null) return rejected;
    argv.push(decoded);
  }
  const program = argv[0];
  if (program === '' || program.startsWith('-')) return rejected;
  if (/[\\/]/.test(program) && !isAbsolutePath(program)) return rejected;
  return { kind: 'set', pid, time, argv };
}

/**
 * The registered agent invocation `argv` runs, canonical, or null for any other
 * command — extra flags included, since dropping one could widen what the
 * resumed agent may do. An absolute program path resolves by its file name, as
 * a scraped exit hint does.
 */
export function agentResumeCommand(argv: readonly string[]): string | null {
  const [program, ...args] = argv;
  if (program === undefined) return null;
  const name = program.split(/[\\/]/).pop()!.replace(/\.(?:exe|cmd)$/i, '');
  const words = [name, ...args];
  if (words.some((word) => word === '' || /\s/.test(word))) return null;
  return normalizeResumeCommand(words.join(' '));
}

function numberOf(value: string | undefined): number | null {
  return value !== undefined && NUMBER_RE.test(value) ? Number(value) : null;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

export interface ProgramResumeOptions {
  /** A record's command changed: a string to keep, null to drop. */
  onChange(id: string, command: string | null): void;
  now?(): number;
  /** Whether `pid` still runs. Defaults to a signal-0 probe. */
  isAlive?(pid: number): boolean;
  log?: Pick<RecoveryLog, 'info'>;
}

/** One PTY generation's token and the record its reports keep. */
interface Generation {
  token: string;
  /** The owner of the kept record, and its command. */
  record: { pid: number; command: string } | null;
  /** The last accepted report time per pid, bounded: the spec orders reports per pid. */
  times: Map<number, number>;
}

/** Most pids a generation remembers a last report time for. */
const TIMES_LIMIT = 16;

export interface ProgramResume {
  /** A new PTY generation is spawning under `id`: its fresh token, for the
   *  spawn's `resumeToken`. Whatever the previous generation reported is gone. */
  spawned(id: string): string;
  /** One `OSC 7577` body from `id`'s output. */
  report(id: string, body: string): void;
  /** `id`'s PTY exited or was closed: its record goes. */
  forget(id: string): void;
  /** `id`'s recorded agent command while its owner still runs, else null,
   *  dropping a record whose owner has exited. */
  command(id: string): string | null;
}

export function createProgramResume(options: ProgramResumeOptions): ProgramResume {
  const now = (): number => options.now?.() ?? Date.now();
  const isAlive = options.isAlive ?? processIsAlive;
  const generations = new Map<string, Generation>();

  const drop = (id: string, generation: Generation): void => {
    if (!generation.record) return;
    generation.record = null;
    options.onChange(id, null);
  };

  return {
    spawned(id) {
      const previous = generations.get(id);
      if (previous) drop(id, previous);
      const token = issueHostToken();
      generations.set(id, { token, record: null, times: new Map() });
      return token;
    },

    report(id, body) {
      const generation = generations.get(id);
      if (!generation) return;
      const report = parseResumeReport(body, generation.token, Math.floor(now() / 1000));
      if (report.kind === 'ignored') return;
      if (report.kind === 'rejected') {
        options.log?.info(`[program-resume] ${id}: rejected a report from pid ${report.pid}`);
      } else {
        const last = generation.times.get(report.pid);
        if (last !== undefined && report.time < last) return;
        generation.times.delete(report.pid);
        generation.times.set(report.pid, report.time);
        if (generation.times.size > TIMES_LIMIT) generation.times.delete(generation.times.keys().next().value!);
      }

      // What the pane keeps now: an agent command from a running owner, or
      // nothing. A clear, a rejection, or another program drops only the
      // owner's own record; a scraped exit hint may still supply one.
      const command = report.kind === 'set' ? agentResumeCommand(report.argv) : null;
      const owns = generation.record?.pid === report.pid;
      if (command !== null && owns && generation.record!.command === command) return;
      if (command === null || !isAlive(report.pid)) {
        if (owns) drop(id, generation);
        return;
      }
      generation.record = { pid: report.pid, command };
      options.log?.info(`[program-resume] ${id} -> ${command}`);
      options.onChange(id, command);
    },

    forget(id) {
      const generation = generations.get(id);
      if (!generation) return;
      drop(id, generation);
      generations.delete(id);
    },

    command(id) {
      const generation = generations.get(id);
      const record = generation?.record;
      if (!record) return null;
      if (isAlive(record.pid)) return record.command;
      // Exited without clearing, while its PTY lives on: never resumed.
      drop(id, generation!);
      return null;
    },
  };
}

/** Signal 0 probes without delivering. EPERM means another user's process,
 *  whose report is never kept. */
function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
