// Runs every workspace package's `test` except Hosted's and the lib's, which
// the root runs separately. `pnpm -r` runs packages that do not depend on each
// other concurrently, and a `dist` rebuilt while a sibling imports it reads as
// a truncated module (#2183). Two kinds of test rebuild the shared dists:
//
// - The `@dor-tools/*` tests build themselves, and `@dor-tools/suite`'s
//   `prebuild` rebuilds `api` and `scaffold` too. Those scripts live in the
//   `dor-tools` submodule, so they run first, alone: pnpm orders them by
//   dependency, so none rebuilds a dist another is reading.
// - The rest call `scripts/build-workspace-deps.mjs` from a `pre*` script
//   (`standalone`, `dor`). By now every dist they would build exists, so the
//   variable that script honors for nested calls makes those calls no-ops.
//   The packages that export a dist outside `dor-tools` (`dor-lib-common`,
//   `remote-lib-common`) still build in their own `test`, which pnpm finishes
//   before any dependent's starts.

import { spawnSync } from 'node:child_process';
import { workspaceRoot } from './workspace-packages.mjs';

const DOR_TOOLS = '@dor-tools/*';

function pnpm(args, env = {}) {
  const result = spawnSync('pnpm', args, {
    cwd: workspaceRoot,
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

pnpm(['-r', '--filter', DOR_TOOLS, 'run', 'test']);
pnpm(
  ['-r', '--filter', '!dormouse-hosted', '--filter', '!dormouse-lib', '--filter', `!${DOR_TOOLS}`, 'run', 'test'],
  { DORMOUSE_BUILDING_WORKSPACE_DEPS: '1' },
);
