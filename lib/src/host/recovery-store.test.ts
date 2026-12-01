import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecoveryStore, RECOVERY_MAX_AGE_MS } from './recovery-store';

/**
 * Runs once, right after the store's next read of a recovery record lands —
 * where another host sharing the directory can persist a fresh one.
 */
const afterRecordRead = vi.hoisted(() => ({ hook: null as null | (() => void) }));
/** The next `failures` renames throw `code`, as a held Windows destination does. */
const heldRename = vi.hoisted(() => ({ code: 'EPERM', failures: 0, calls: 0 }));
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((...args: Parameters<typeof real.readFileSync>) => {
    const result = real.readFileSync(...args);
    const { hook } = afterRecordRead;
    if (hook && String(args[0]).includes('recovery.json')) {
      afterRecordRead.hook = null;
      hook();
    }
    return result;
  }) as typeof real.readFileSync;
  const renameSync = ((...args: Parameters<typeof real.renameSync>) => {
    heldRename.calls += 1;
    if (heldRename.failures > 0) {
      heldRename.failures -= 1;
      throw Object.assign(new Error(heldRename.code), { code: heldRename.code });
    }
    return real.renameSync(...args);
  }) as typeof real.renameSync;
  return { ...real, readFileSync, renameSync, default: { ...real, readFileSync, renameSync } };
});

let dir: string;
const messages: string[] = [];
const log = {
  info: (message: string) => messages.push(`info ${message}`),
  error: (message: string) => messages.push(`error ${message}`),
};

const file = () => join(dir, 'recovery.json');
const read = () => JSON.parse(fs.readFileSync(file(), 'utf8')) as { createdAt: number; commands: Record<string, string> };
const write = (payload: unknown) => fs.writeFileSync(file(), JSON.stringify(payload), 'utf8');

beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'dormouse-recovery-'));
  messages.length = 0;
  afterRecordRead.hook = null;
  Object.assign(heldRename, { code: 'EPERM', failures: 0, calls: 0 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('recovery store', () => {
  describe('capture', () => {
    it('replaces the previous record on the first beginCapture and merges after', () => {
      write({ createdAt: Date.now(), commands: { old: 'claude --continue' } });

      const store = createRecoveryStore(dir, { log });
      store.beginCapture();
      // The stale record is gone before anything can be detected, so a teardown
      // that captures nothing cannot carry it forward.
      expect(fs.existsSync(file())).toBe(false);

      store.record('a', 'claude --resume A');
      expect(read().commands).toEqual({ a: 'claude --resume A' });

      // A second capture in the same process (another window) merges.
      store.beginCapture();
      store.record('b', 'codex resume B');
      expect(read().commands).toEqual({ a: 'claude --resume A', b: 'codex resume B' });
    });

    it('writes the record and its directory owner-only', () => {
      const store = createRecoveryStore(dir, { log });
      store.beginCapture();
      store.record('a', 'claude --continue');
      const mode = (path: string) => fs.statSync(path).mode & 0o777;
      expect(mode(file())).toBe(0o600);
      // The temp sibling is renamed over the target, so nothing torn is left.
      expect(fs.readdirSync(dir)).toEqual(['recovery.json']);
    });

    it('does not throw when the record cannot be written', () => {
      // A file where the state directory should be: `mkdirSync` cannot make it.
      const blocked = join(dir, 'blocked');
      fs.writeFileSync(blocked, 'not a directory', 'utf8');
      const store = createRecoveryStore(blocked, { log });
      store.beginCapture();
      expect(() => store.record('a', 'claude --continue')).not.toThrow();
      expect(messages.some((message) => message.startsWith('error [recovery] write failed'))).toBe(true);
      // Nothing was captured, so nothing can be claimed either.
      expect(store.take(['a'])).toEqual({});
    });

    it('leaves no temp behind when the rename onto the record fails', () => {
      // A directory where the record should be: the temp is written, the rename
      // over it cannot succeed. A fixed `recovery.json.tmp` would sit there for
      // the next run — and for any other host sharing this directory — to rename
      // over the record half-written.
      const store = createRecoveryStore(dir, { log });
      store.beginCapture();
      fs.mkdirSync(file());
      expect(() => store.record('a', 'claude --continue')).not.toThrow();

      expect(messages.some((message) => message.startsWith('error [recovery] write failed'))).toBe(true);
      expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    });

    it('lands the record through a Windows destination held for a moment', () => {
      vi.stubGlobal('process', { ...process, platform: 'win32' });
      for (const code of ['EPERM', 'EBUSY']) {
        const store = createRecoveryStore(dir, { log });
        store.beginCapture();
        Object.assign(heldRename, { code, failures: 2, calls: 0 });
        store.record('a', `claude --resume ${code}`);
        expect(heldRename.calls).toBe(3);
        expect(read().commands).toEqual({ a: `claude --resume ${code}` });
      }
      expect(messages.some((message) => message.startsWith('error [recovery] write failed'))).toBe(false);
    });

    it('does not retry a rename failure off Windows', () => {
      vi.stubGlobal('process', { ...process, platform: 'linux' });
      const store = createRecoveryStore(dir, { log });
      store.beginCapture();
      Object.assign(heldRename, { failures: 1, calls: 0 });
      store.record('a', 'claude --continue');
      expect(heldRename.calls).toBe(1);
      expect(messages.some((message) => message.startsWith('error [recovery] write failed'))).toBe(true);
    });
  });

  describe('take', () => {
    it('unlinks on the first call and hands out each id exactly once', () => {
      write({ createdAt: Date.now(), commands: { a: 'claude --resume A', b: 'codex resume B' } });
      const store = createRecoveryStore(dir, { log });

      expect(store.take(['a'])).toEqual({ a: 'claude --resume A' });
      // The durable copy is gone before anything can act on it, so a failed start
      // cannot replay it.
      expect(fs.existsSync(file())).toBe(false);

      // A second container claims its share of the same read; the first id is
      // spent.
      expect(store.take(['a', 'b'])).toEqual({ b: 'codex resume B' });
      expect(store.take(['b'])).toEqual({});
    });

    it('never removes a record another host writes while this one claims', () => {
      // Two hosts can share the directory (VS Code windows with no folder fall
      // back to global storage), and one's teardown can persist while another's
      // cold start reads.
      write({ createdAt: Date.now(), commands: { a: 'claude --resume A' } });
      afterRecordRead.hook = () => write({ createdAt: Date.now(), commands: { b: 'codex resume B' } });

      expect(createRecoveryStore(dir, { log }).take(['a', 'b'])).toEqual({ a: 'claude --resume A' });
      expect(createRecoveryStore(dir, { log }).take(['a', 'b'])).toEqual({ b: 'codex resume B' });
      expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('returns nothing when there is no record', () => {
      expect(createRecoveryStore(dir, { log }).take(['a'])).toEqual({});
    });

    it('is destructive even on a record it cannot parse', () => {
      fs.writeFileSync(file(), '{ torn', 'utf8');
      const store = createRecoveryStore(dir, { log });
      expect(store.take(['a'])).toEqual({});
      expect(fs.existsSync(file())).toBe(false);
    });

    it('discards a record past its expiry, having removed it', () => {
      write({ createdAt: Date.now() - RECOVERY_MAX_AGE_MS - 1, commands: { a: 'claude --continue' } });
      const store = createRecoveryStore(dir, { log });
      expect(store.take(['a'])).toEqual({});
      expect(fs.existsSync(file())).toBe(false);
    });

    it('discards a record whose createdAt is not a number', () => {
      // `Date.now() - '2026-10-07'` is NaN, which the age bound never rejects.
      write({ createdAt: '2026-10-07', commands: { a: 'claude --continue' } });
      const store = createRecoveryStore(dir, { log });
      expect(store.take(['a'])).toEqual({});
      expect(fs.existsSync(file())).toBe(false);
    });

    it('discards a record whose createdAt is not finite', () => {
      // JSON has no Infinity literal, but an out-of-range number parses to one,
      // whose age is -Infinity.
      fs.writeFileSync(file(), '{"createdAt":1e999,"commands":{"a":"claude --continue"}}', 'utf8');
      const store = createRecoveryStore(dir, { log });
      expect(store.take(['a'])).toEqual({});
      expect(fs.existsSync(file())).toBe(false);
    });

    it('drops a non-string entry rather than handing it on', () => {
      write({ createdAt: Date.now(), commands: { a: 'claude --continue', b: { evil: true } } });
      const store = createRecoveryStore(dir, { log });
      expect(store.take(['a', 'b'])).toEqual({ a: 'claude --continue' });
    });

    it('cannot be tricked by an id that names an Object prototype member', () => {
      write({ createdAt: Date.now(), commands: { constructor: 'claude --continue' } });
      const store = createRecoveryStore(dir, { log });
      // A plain literal would answer `toString` with an inherited function.
      expect(store.take(['toString'])).toEqual({});
      expect(store.take(['constructor'])).toEqual({ constructor: 'claude --continue' });
    });
  });

  describe('report', () => {
    it('persists a live report at once, for a cold start after a crash', () => {
      createRecoveryStore(dir, { log }).report('a', 'claude --resume A');
      expect(createRecoveryStore(dir, { log }).take(['a'])).toEqual({ a: 'claude --resume A' });
    });

    it('never overwrites the previous run’s record before it is claimed', () => {
      write({ createdAt: Date.now(), commands: { old: 'codex resume O' } });
      const store = createRecoveryStore(dir, { log });
      store.report('a', 'claude --resume A');
      expect(read().commands).toEqual({ a: 'claude --resume A' });
      expect(store.take(['old'])).toEqual({ old: 'codex resume O' });
    });

    it('removes the record when the last report clears', () => {
      const store = createRecoveryStore(dir, { log });
      store.report('a', 'claude --resume A');
      store.report('a', null);
      expect(fs.existsSync(file())).toBe(false);
    });

    it('keeps every report through beginCapture, for a Window whose capture never comes', () => {
      const store = createRecoveryStore(dir, { log });
      store.report('a', 'claude --resume A');
      store.report('later', 'codex resume L');
      store.beginCapture();
      expect(read().commands).toEqual({ a: 'claude --resume A', later: 'codex resume L' });
      store.record('a', 'claude --resume A');
      // The exit that follows the teardown's kill clears only the report.
      store.report('a', null);
      expect(read().commands).toEqual({ a: 'claude --resume A', later: 'codex resume L' });
    });
  });

  describe('without a state directory', () => {
    it('keeps the record in memory and says so once', () => {
      const store = createRecoveryStore(undefined, { log });
      expect(store.persistent).toBe(false);
      expect(messages.filter((message) => message.includes('no state directory'))).toHaveLength(1);

      store.beginCapture();
      store.record('a', 'claude --continue');
      expect(store.take(['a'])).toEqual({ a: 'claude --continue' });
      expect(store.take(['a'])).toEqual({});
    });
  });
});
