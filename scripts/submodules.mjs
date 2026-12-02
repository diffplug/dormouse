#!/usr/bin/env node
// The git submodules `.gitmodules` declares (today `dor-tools/`), and the check
// that each is checked out. A fresh clone or worktree leaves a submodule as an
// empty directory, and `pnpm install --frozen-lockfile` still succeeds there,
// linking the workspace packages inside it to nothing. Everything that lists
// or bundles this repository's files calls the check first, so an
// uninitialised submodule stops it with the fix instead of letting a lint pass
// on files it never saw: `trackedFiles` in `scripts/lint-kit.mjs`,
// `workspacePackages` (every package's `prebuild`/`pretest`),
// `workspaceSourceAliases` (every Vite, vitest, Storybook, and esbuild
// config), and the root `prebuild`, which runs this file.
//
// Node built-ins only, and no `git`: a tree with no `.git` (an archive) is
// checked out when its files are there.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Each submodule's path, relative to `root`, as `.gitmodules` declares it. */
export function submodulePaths(root = ROOT) {
  const file = path.join(root, '.gitmodules');
  if (!existsSync(file)) return [];
  return [...readFileSync(file, 'utf8').matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]);
}

/**
 * Throw unless every submodule under `root` holds its files. Empty, or holding
 * only what a build leaves behind (`node_modules`), is not checked out.
 */
export function assertSubmodulesCheckedOut(root = ROOT) {
  const missing = submodulePaths(root).filter((dir) => {
    const abs = path.join(root, dir);
    return !existsSync(abs) || !readdirSync(abs).some((name) => name !== '.git' && name !== 'node_modules');
  });
  if (missing.length === 0) return;
  throw new Error(
    `${missing.map((dir) => `${dir}/`).join(', ')} ${missing.length === 1 ? 'is a git submodule' : 'are git submodules'} not checked out here, so nothing can read ${missing.length === 1 ? 'its' : 'their'} files.\n`
    + 'Run, from the repository root:\n\n  git submodule update --init\n',
  );
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    assertSubmodulesCheckedOut();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
