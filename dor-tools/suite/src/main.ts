// `node dist/main.js <file|code|folder> <target>`: a built-in Tool run from
// this package as a user Tool (its `dormouse.yml`), doing what
// `dor __view-file|__view-code|__view-folder <target>` does for the bundled one,
// asking for its state through the `dor` on `PATH`.
import { builtinHandler } from './file-viewer-format.js';
import { rehydrateFromDor, runFileViewer, runFolderViewer } from './runtime.js';

const [kind, target, ...rest] = process.argv.slice(2);
const builtin = builtinHandler('kind', kind);
if (!builtin || target === undefined || rest.length) {
  process.stderr.write('usage: node dist/main.js <file|code|folder> <target>\n');
  process.exitCode = 2;
} else {
  try {
    process.stdout.write(builtin.opens === 'folder' ? await runFolderViewer(target) : await runFileViewer(target, builtin.format, rehydrateFromDor));
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
