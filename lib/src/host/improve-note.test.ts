import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureImproveNote, IMPROVE_NOTE_TEMPLATE } from './improve-note';

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'dor-improve-note-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

it('creates the dated note, and its folders, from the template', async () => {
  const path = await ensureImproveNote('2026-12-09', home);
  expect(path).toBe(join(home, 'Documents', 'Dormouse notes', '2026-12-09.md'));
  expect(await readFile(path, 'utf8')).toBe(IMPROVE_NOTE_TEMPLATE);
});

it('reopens a note already written that day', async () => {
  const path = await ensureImproveNote('2026-12-09', home);
  await writeFile(path, 'mine');
  expect(await ensureImproveNote('2026-12-09', home)).toBe(path);
  expect(await readFile(path, 'utf8')).toBe('mine');
});

it('takes only a date for the file name', async () => {
  await expect(ensureImproveNote('../../.zshrc', home)).rejects.toThrow('not a date');
});
