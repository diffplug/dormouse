// Pins the rule `scripts/workspace-sources.mjs` states: bundlers and type
// checkers read the internal packages from source, and only
// `scripts/build-workspace-deps.mjs` builds their `dist`.

import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import YAML from 'yaml';
import { readRepoFile, repoRoot, SHIPPED_DIRS, trackedFiles } from './lint-kit.mjs';
import { workspaceDeps, workspacePackages } from './workspace-packages.mjs';
import { WORKSPACE_SOURCES } from './workspace-sources.mjs';

const BASE = 'tsconfig.workspace-sources.json';
/** esbuild callers that bundle no workspace package from this checkout's source, and why. */
const NO_WORKSPACE_BUNDLE = {
  'hosted/server/tests/boundary.test.ts': 'its own build keeps every package external; its Worker bundles come from bundle.ts',
  'hosted/scripts/desktop-builds.mjs': "it aliases each package to a release tag's source, never this checkout's",
};
const packages = [...workspacePackages().values()];

/** The workspace package `file` belongs to: the one with the longest matching dir. */
function owner(file) {
  return packages.filter(({ dir }) => file.startsWith(`${dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
}
/** Exempt from the source map: it builds with nothing from outside itself. */
const STANDALONE = 'dor-tools/';
const hasWorkspaceDeps = (file) => !file.startsWith(STANDALONE) && workspaceDeps(owner(file)?.manifest ?? {}).length > 0;

/** tsconfig is JSONC: drop comments outside strings, then trailing commas. */
function readJsonc(file) {
  const stripped = readRepoFile(file).replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m.startsWith('"') ? m : ''));
  return JSON.parse(stripped.replace(/,(\s*[}\]])/g, '$1'));
}
/**
 * The tsconfig `paths` that point every internal package at its source, for a
 * config in `configDir` (tsc resolves them relative to the config that declares
 * them). A bare name maps to the directory, which resolves to its `index.ts`.
 */
function workspaceSourcePaths(configDir) {
  const paths = {};
  for (const [name, dir] of Object.entries(WORKSPACE_SOURCES)) {
    const relative = path.relative(configDir, path.join(repoRoot, dir)).split(path.sep).join('/');
    const target = relative.startsWith('..') ? relative : `./${relative}`;
    paths[name] = [target];
    paths[`${name}/*`] = [`${target}/*`];
  }
  return paths;
}
const isWorkspaceKey = (key) => Object.keys(WORKSPACE_SOURCES).some((name) => key === name || key.startsWith(`${name}/`));

test('the source map covers every workspace package another one imports as a dist', () => {
  const missing = packages.filter(({ manifest }) => manifest.exports && !(manifest.name in WORKSPACE_SOURCES));
  assert.deepEqual(missing.map(({ manifest }) => manifest.name), []);
});

test('every Vite, vitest, Storybook, and esbuild config takes its aliases from workspaceSourceAliases()', () => {
  const configs = trackedFiles().filter((f) =>
    /(^|\/)(vite|vitest)[^/]*\.config\.(ts|mts|js|mjs)$|(^|\/)\.storybook\/main\.ts$/.test(f)
    || (/\.(mjs|ts)$/.test(f) && /from ['"]esbuild['"]/.test(readRepoFile(f))));
  assert.ok(configs.length > 10, `found only ${configs.length} configs`);
  const offenders = configs.filter((file) => {
    if (file in NO_WORKSPACE_BUNDLE) return false;
    const text = readRepoFile(file);
    // A config built on a sibling config (mergeConfig, a spread) inherits its aliases.
    const extendsSibling = /from ['"]\.\/(vite|vitest)[^'"]*\.config(\.[mc]?ts)?['"]/.test(text);
    return hasWorkspaceDeps(file) && !text.includes('workspaceSourceAliases()') && !extendsSibling;
  });
  assert.deepEqual(offenders, []);
});

test(`every tsconfig that type-checks a package with workspace deps extends ${BASE}, or maps the same paths itself`, () => {
  assert.deepEqual(readJsonc(BASE).compilerOptions.paths, workspaceSourcePaths(repoRoot));
  for (const file of trackedFiles().filter((f) => /(^|\/)tsconfig[^/]*\.json$/.test(f) && f !== BASE)) {
    const config = readJsonc(file);
    const options = config.compilerOptions ?? {};
    // An emitting config builds a `dist` and reads its upstreams' `dist`
    // (`scripts/build-workspace-deps.mjs`); only a check-only one reads source.
    if (!options.paths && !(options.noEmit && hasWorkspaceDeps(file))) continue;
    if (options.paths) {
      // Its own `paths` replace the base's, so it must carry them all.
      const own = Object.fromEntries(Object.entries(options.paths).filter(([key]) => isWorkspaceKey(key)));
      assert.deepEqual(own, workspaceSourcePaths(path.join(repoRoot, path.dirname(file))), file);
    } else {
      assert.equal(path.join(path.dirname(file), config.extends ?? ''), BASE, `${file} must extend ${BASE}`);
    }
  }
});

test('no package.json script builds an internal package dist by name; build-workspace-deps derives the set', () => {
  const distPackages = packages.filter(({ manifest }) => manifest.exports).map(({ manifest }) => manifest.name);
  const offenders = [];
  for (const { dir, manifest } of [...packages, { dir: '.', manifest: JSON.parse(readRepoFile('package.json')) }]) {
    if (dir.startsWith(STANDALONE)) continue;
    for (const [script, command] of Object.entries(manifest.scripts ?? {})) {
      for (const name of distPackages) {
        if (new RegExp(`(--filter|-F)[ =]${name}(\\s|$).*\\bbuild\\b`).test(command)) offenders.push(`${dir}: ${script} builds ${name}`);
      }
    }
  }
  assert.deepEqual(offenders, [], 'call `node ../scripts/build-workspace-deps.mjs` instead');
});

/**
 * A lockfile's `link:` paths are relative to the importer that declares them,
 * not to the file, so each is resolved from its importer's directory.
 */
function lockfileLinksOutside(file) {
  const outside = [];
  for (const doc of YAML.parseAllDocuments(readRepoFile(file))) {
    for (const [importer, sections] of Object.entries(doc.toJS()?.importers ?? {})) {
      for (const deps of Object.values(sections ?? {})) {
        for (const [name, { version } = {}] of Object.entries(deps ?? {})) {
          if (typeof version !== 'string' || !/^(?:link|file):/.test(version)) continue;
          const target = path.posix.join(path.posix.dirname(file), importer, version.replace(/^(?:link|file):/, ''));
          if (!target.startsWith(STANDALONE)) outside.push(`${file}: ${importer} links ${name} to ${target}`);
        }
      }
    }
  }
  return outside;
}

test(`nothing under ${STANDALONE} reaches outside it`, () => {
  const offenders = [];
  for (const file of trackedFiles().filter((f) => f.startsWith(STANDALONE))) {
    if (path.posix.basename(file) === 'pnpm-lock.yaml') {
      offenders.push(...lockfileLinksOutside(file));
      continue;
    }
    // More `..` than the file sits below the folder climbs out of it.
    const depth = file.split('/').length - 2;
    for (const [climb] of readRepoFile(file).matchAll(/(?<![\w.])\.\.(?:[/\\]\.\.)*(?![\w.])/g)) {
      if (climb.split('..').length - 1 > depth) offenders.push(`${file}: ${climb}`);
    }
  }
  const inside = packages.filter(({ dir }) => dir.startsWith(STANDALONE));
  for (const { dir, manifest } of inside) {
    offenders.push(...workspaceDeps(manifest).filter((name) => !inside.some((p) => p.manifest.name === name)).map((name) => `${dir}: depends on ${name}`));
  }
  assert.deepEqual(offenders, []);
});

// pnpm skips `pre<name>` (and `post<name>`) when the body of `<name>` contains
// that hook's name anywhere, a guard against a script that calls its own hook.
// A path is enough to trip it: `rm -rf dist/node-pty/prebuilds` in a `build`
// script silently drops `prebuild`, and with it the workspace `dist` builds.
test('no script body contains the name of its own pre or post hook', () => {
  const manifests = [{ dir: '.', manifest: JSON.parse(readRepoFile('package.json')) }, ...packages];
  const skipped = manifests.flatMap(({ dir, manifest }) =>
    Object.entries(manifest.scripts ?? {}).flatMap(([name, body]) =>
      [`pre${name}`, `post${name}`]
        .filter((hook) => manifest.scripts[hook] && body.includes(hook))
        .map((hook) => `${dir}/package.json: "${name}" contains "${hook}", so pnpm never runs that hook`),
    ),
  );
  assert.deepEqual(skipped, []);
});

test('every internal package source is in the shipped scope the network lints scan', () => {
  const unscanned = Object.values(WORKSPACE_SOURCES).filter((dir) => !SHIPPED_DIRS.some((shipped) => `${dir}/`.startsWith(shipped)));
  assert.deepEqual(unscanned, []);
});

test('every package whose tests run in jsdom declares jsdom', () => {
  // vitest loads jsdom as an optional peer, so a package that omits it passes
  // only while a sibling happens to declare it.
  const missing = new Set();
  for (const file of trackedFiles().filter((f) => /\.(?:[cm]?[jt]sx?)$/.test(f))) {
    const text = readRepoFile(file);
    if (!/@vitest-environment jsdom|environment:\s*['"]jsdom['"]/.test(text)) continue;
    const pkg = owner(file);
    const { devDependencies = {}, dependencies = {} } = pkg?.manifest ?? {};
    if (pkg && !('jsdom' in devDependencies || 'jsdom' in dependencies)) missing.add(pkg.dir);
  }
  assert.deepEqual([...missing], []);
});

test('every package with TypeScript importing a node: builtin declares @types/node', () => {
  // Typings that arrive through another package's reference follow its `*`
  // range, not the runtime-aligned one this repository pins.
  const missing = new Set();
  for (const file of trackedFiles().filter((f) => /\.(?:[cm]?tsx?)$/.test(f))) {
    if (!/from\s+['"]node:/.test(readRepoFile(file))) continue;
    const pkg = owner(file);
    if (pkg && !('@types/node' in (pkg.manifest.devDependencies ?? {}) || '@types/node' in (pkg.manifest.dependencies ?? {}))) missing.add(pkg.dir);
  }
  assert.deepEqual([...missing], []);
});

test('no workspace manifest declares an install lifecycle script', () => {
  // pnpm runs a project's own lifecycle scripts in the platform shell, which is
  // cmd.exe on Windows, so a POSIX one-liner there fails `pnpm install`.
  const offenders = [];
  for (const { dir, manifest } of [...packages, { dir: '.', manifest: JSON.parse(readRepoFile('package.json')) }]) {
    for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
      if (manifest.scripts?.[script] !== undefined) offenders.push(`${dir}: ${script}`);
    }
  }
  assert.deepEqual(offenders, []);
});
