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

/** The environment variable a reporting program reads its token from. */
export const RESUME_TOKEN_ENV = 'OSC7577_TOKEN';
/** How far a report's `time` may sit from this clock, in seconds. */
export const RESUME_CLOCK_WINDOW_S = 60;
/** The longest report body read, `7577;` excluded. */
export const RESUME_BODY_LIMIT = 4096;
const ARGV_LIMIT = 64;

const KEY_RE = /^[a-z]+$/;
const VALUE_RE = /^[A-Za-z0-9_.,+/=-]*$/;
const NUMBER_RE = /^[1-9][0-9]{0,15}$/;
const MAC_RE = /^[0-9a-f]{64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
// U+0000–U+001F, U+007F, U+0080–U+009F.
const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/;
/** The keys this terminal implements, for a report's `need`. */
const IMPLEMENTED = new Set(['pid', 'time', 'argv', 'cwd', 'clear', 'need', 'mac']);
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });

export type ResumeReport =
  /** No record changes: a bad or missing mac, a stale or skewed time, a truncation. */
  | { kind: 'ignored' }
  /** Signed and current but malformed: the owner's record goes. */
  | { kind: 'rejected'; pid: number }
  | { kind: 'clear'; pid: number; time: number }
  | { kind: 'set'; pid: number; time: number; argv: string[] };

/** A fresh token: 32 base64url characters from 24 random bytes. */
export function createResumeToken(): string {
  return randomBytes(24).toString('base64url');
}

/** Whether `token` is one a terminal could have issued: 22–64 of `[A-Za-z0-9_-]`. */
export function isResumeToken(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]{22,64}$/.test(token);
}

/**
 * One report body (what follows `7577;`), verified against `token` before any
 * other key is read. `nowS` is this clock in Unix seconds.
 */
export function parseResumeReport(body: string, token: string, nowS: number): ResumeReport {
  const ignored: ResumeReport = { kind: 'ignored' };
  if (body.length > RESUME_BODY_LIMIT) return ignored;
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
    if (!KEY_RE.test(key) || !VALUE_RE.test(value) || pairs.has(key) || key === 'mac') {
      malformed = true;
      continue;
    }
    pairs.set(key, value);
  }

  const time = numberOf(pairs.get('time'));
  if (time === null || Math.abs(nowS - time) > RESUME_CLOCK_WINDOW_S) return ignored;
  const pid = numberOf(pairs.get('pid'));
  if (pid === null) return ignored;
  const rejected: ResumeReport = { kind: 'rejected', pid };
  if (malformed) return rejected;

  const need = pairs.get('need');
  if (need !== undefined && need.split(',').some((key) => !IMPLEMENTED.has(key))) return rejected;
  const cwd = pairs.get('cwd');
  if (cwd !== undefined) {
    const decoded = decodeText(cwd);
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
    const decoded = decodeText(element);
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

/** Standard base64, padding optional, decoded as strict UTF-8 without controls. */
function decodeText(encoded: string): string | null {
  if (!BASE64_RE.test(encoded)) return null;
  const unpadded = encoded.replace(/=+$/, '');
  if (unpadded.length % 4 === 1) return null;
  if (encoded.length !== unpadded.length && encoded.length % 4 !== 0) return null;
  let text: string;
  try {
    text = STRICT_UTF8.decode(Buffer.from(unpadded, 'base64'));
  } catch {
    return null;
  }
  return CONTROL_RE.test(text) ? null : text;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

export interface ProgramResumeLog {
  info(message: string): void;
}

export interface ProgramResumeOptions {
  /** A record's command changed: a string to keep, null to drop. */
  onChange(id: string, command: string | null): void;
  now?(): number;
  /** Whether `pid` still runs. Defaults to a signal-0 probe. */
  isAlive?(pid: number): boolean;
  log?: ProgramResumeLog;
}

/** One PTY generation's token and the record its reports keep. */
interface Generation {
  token: string;
  /** The owner of the kept record, and its command. */
  record: { pid: number; command: string } | null;
  /** The last accepted report time per pid, bounded. */
  times: Map<number, number>;
}

/** Most pids a generation remembers a last report time for. */
const TIMES_LIMIT = 16;

export interface ProgramResume {
  /** A new PTY generation is spawning under `id`: its fresh token, for the
   *  child environment. Whatever the previous generation reported is gone. */
  spawned(id: string): string;
  /** One `OSC 7577` body from `id`'s output. */
  report(id: string, body: string): void;
  /** `id`'s PTY exited or was closed: its record goes. */
  forget(id: string): void;
  /** `id`'s recorded agent command while its owner still runs, else null. */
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
      const token = createResumeToken();
      generations.set(id, { token, record: null, times: new Map() });
      return token;
    },

    report(id, body) {
      const generation = generations.get(id);
      if (!generation) return;
      const report = parseResumeReport(body, generation.token, Math.floor(now() / 1000));
      if (report.kind === 'ignored') return;
      const owns = generation.record?.pid === report.pid;
      if (report.kind === 'rejected') {
        options.log?.info(`[program-resume] ${id}: rejected a report from pid ${report.pid}`);
        if (owns) drop(id, generation);
        return;
      }
      const last = generation.times.get(report.pid);
      if (last !== undefined && report.time < last) return;
      generation.times.delete(report.pid);
      generation.times.set(report.pid, report.time);
      if (generation.times.size > TIMES_LIMIT) generation.times.delete(generation.times.keys().next().value!);

      if (report.kind === 'clear') {
        if (owns) drop(id, generation);
        return;
      }
      const command = isAlive(report.pid) ? agentResumeCommand(report.argv) : null;
      if (command === null) {
        // Not an agent this terminal resumes: the pane has no record, and a
        // scraped exit hint may still supply one at shutdown.
        if (owns) drop(id, generation);
        return;
      }
      if (owns && generation.record!.command === command) return;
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
      const record = generations.get(id)?.record;
      return record && isAlive(record.pid) ? record.command : null;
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
