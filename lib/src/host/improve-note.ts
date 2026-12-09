import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** What a new note starts with: the two questions Improve Dormouse asks. */
export const IMPROVE_NOTE_TEMPLATE = `# What I'd change in Dormouse

## What isn't working


## What I wish were different

`;

/**
 * The Improve Dormouse note for `date` (YYYY-MM-DD), `~/Documents/Dormouse
 * notes/<date>.md`, created from the template unless it exists: a second
 * New note the same day reopens the first. Its absolute path.
 */
export async function ensureImproveNote(date: string, home = homedir()): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`not a date: ${date}`);
  // The dialog shows this folder as `improveNotePath` (`ImproveDormouseModal.tsx`).
  const directory = join(home, 'Documents', 'Dormouse notes');
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${date}.md`);
  try {
    await writeFile(path, IMPROVE_NOTE_TEMPLATE, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return path;
}
