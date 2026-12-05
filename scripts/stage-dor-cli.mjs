import { chmod, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = dirname(scriptPath);
const repoRoot = resolve(scriptDir, '..');

export async function stageDorCli(targetPath) {
  if (!targetPath) {
    throw new Error('usage: node scripts/stage-dor-cli.mjs <target-dir>');
  }

  const sourceRoot = resolve(repoRoot, 'dor');
  const targetRoot = resolve(repoRoot, targetPath);

  await rm(targetRoot, { recursive: true, force: true });
  await mkdir(targetRoot, { recursive: true });
  await cp(resolve(sourceRoot, 'bin'), resolve(targetRoot, 'bin'), { recursive: true });
  // Only the esbuild bundle and the builtin runtime it loads; the rest of
  // `dor/dist` is tsc output that dor's own tests import.
  await cp(resolve(sourceRoot, 'dist', 'dor.js'), resolve(targetRoot, 'dist', 'dor.js'));
  await cp(resolve(sourceRoot, 'dist', 'builtin'), resolve(targetRoot, 'dist', 'builtin'), { recursive: true });
  // The staged tree carries its own package.json: it lands inside a host's
  // package (vscode-ext, standalone/sidecar) that declares no `type`, whose
  // metadata would otherwise have Node load the ESM `dist/dor.js` as CommonJS.
  await writeFile(
    resolve(targetRoot, 'package.json'),
    `${JSON.stringify({
      name: 'dor',
      private: true,
      type: 'module',
      bin: {
        dor: './dist/dor.js',
      },
    }, null, 2)}\n`,
  );

  if (process.platform !== 'win32') {
    for (const name of ['dor', 'dor-tool-relay']) await chmod(resolve(targetRoot, 'bin', name), 0o755);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await stageDorCli(process.argv[2]);
}
