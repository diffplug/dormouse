#!/usr/bin/env node
/**
 * Fails when the lockfile resolves a deprecated package, or an installed
 * package does not support the pinned Node.js version or this platform
 * (`pnpm audit engines`).
 *
 * Deprecations are read from the `deprecated:` field pnpm records in
 * `pnpm-lock.yaml` when it resolves a package, not from the registry
 * (`pnpm audit deprecations`): a version deprecated after it was resolved
 * would otherwise turn every open PR red with no change to its diff. The
 * PR that resolves a deprecated version is the one that fails.
 *
 * ALLOWED_DEPRECATIONS names deprecated packages only a dependency can drop,
 * each with what removes it. An entry the lockfile no longer marks deprecated
 * fails too, so the list cannot outlive its reason.
 *
 *   node scripts/pnpm-audit-health.mjs
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** `name@version` → why it stays. */
const ALLOWED_DEPRECATIONS = new Map([
  [
    '@secretlint/secretlint-rule-preset-recommend@10.2.2',
    'Pulled in by @vscode/vsce 4.1.1 (VS Code extension publishing, never shipped). vsce 4.1.2 drops it.',
  ],
  [
    'whatwg-encoding@3.1.1',
    'Pulled in by mjml 5.4.1 (hosted devDependency compiling the email shell, never shipped) through juice, cheerio, and encoding-sniffer 0.2.1. A cheerio on encoding-sniffer 1.x drops it.',
  ],
]);

const problems = [];

/** Each `packages:` entry carrying `deprecated:`, as `name@version` → message. */
function lockfileDeprecations() {
  const found = new Map();
  let key = null;
  for (const line of readFileSync('pnpm-lock.yaml', 'utf8').split(/\r?\n/)) {
    const entry = /^ {2}'?([^\s']+?)'?:$/.exec(line);
    if (entry) key = entry[1];
    else if (/^\S/.test(line)) key = null;
    const deprecated = /^ {4}deprecated: (.*)$/.exec(line);
    if (deprecated && key) found.set(key, deprecated[1]);
  }
  return found;
}

const deprecated = lockfileDeprecations();
for (const [key, message] of deprecated) {
  if (!ALLOWED_DEPRECATIONS.has(key)) {
    problems.push(`${key} is deprecated (pnpm why -r ${key.replace(/@[^@]+$/, '')}): ${message}`);
  }
}
for (const key of ALLOWED_DEPRECATIONS.keys()) {
  if (!deprecated.has(key)) {
    problems.push(`${key} is no longer a deprecated lockfile entry: remove it from ALLOWED_DEPRECATIONS in scripts/pnpm-audit-health.mjs`);
  }
}

// One command string: Windows needs the shell to find pnpm.cmd.
const engines = spawnSync('pnpm audit engines --json', { encoding: 'utf8', shell: true });
let unsupported;
try {
  unsupported = JSON.parse(engines.stdout);
} catch {
  console.error(`pnpm audit engines printed no JSON (exit ${engines.status}):\n${engines.stdout}${engines.stderr}`);
  process.exit(1);
}
for (const pkg of unsupported) {
  problems.push(`unsupported engine or platform: ${JSON.stringify(pkg)}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  process.exit(1);
}
console.log(`pnpm audit: no unexpected deprecations (${ALLOWED_DEPRECATIONS.size} allowed), no unsupported engines`);
