/** {@link SkillFiles} on this machine's disk, for `dor` and both hosts. */
import { mkdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { SkillFiles } from './agent-skills.js';

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

export const LOCAL_FILES: SkillFiles = {
  read(file) {
    try {
      return readFileSync(file, 'utf8');
    } catch (error) {
      if (code(error) === 'ENOENT') return null;
      throw error;
    }
  },
  write(file, text) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  },
  remove(file) {
    try {
      if (statSync(file).isDirectory()) rmdirSync(file);
      else unlinkSync(file);
    } catch (error) {
      // Absent, or a directory something else still uses.
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(code(error) ?? '')) throw error;
    }
  },
  isDirectory(file) {
    try {
      return statSync(file).isDirectory();
    } catch {
      return false;
    }
  },
  resolve: (base, relative) => path.resolve(base, relative),
};
