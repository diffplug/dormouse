#!/usr/bin/env node
/**
 * Fails when an installed package is deprecated by its registry or does not
 * support the pinned Node.js version or this platform, through
 * `pnpm audit deprecations` and `pnpm audit engines`.
 *
 * `pnpm audit deprecations` has no ignore list, and a deprecated package that
 * only a dependency can drop would hold it red forever. ALLOWED_DEPRECATIONS
 * names those, each with why it stays and what removes it. An entry the audit
 * no longer reports fails too, so the list cannot outlive its reason.
 *
 *   node scripts/pnpm-audit-health.mjs
 */
import { spawnSync } from 'node:child_process';

/** `name@version` → why it stays. */
const ALLOWED_DEPRECATIONS = new Map([
  [
    '@secretlint/secretlint-rule-preset-recommend@10.2.2',
    'Pulled in by @vscode/vsce and ovsx (VS Code extension publishing, never shipped). Goes when vsce moves to secretlint 14.',
  ],
  [
    'node-domexception@1.0.0',
    'Pulled in by wrangler -> cloudflare -> formdata-node (Hosted deploy tooling, never shipped). Goes when formdata-node drops it.',
  ],
]);

function audit(kind) {
  const result = spawnSync('pnpm', ['audit', kind, '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  try {
    return JSON.parse(result.stdout);
  } catch {
    console.error(`pnpm audit ${kind} printed no JSON (exit ${result.status}):\n${result.stdout}${result.stderr}`);
    process.exit(1);
  }
}

const problems = [];

const deprecated = audit('deprecations');
const reported = new Set();
for (const pkg of deprecated) {
  const key = `${pkg.name}@${pkg.version}`;
  reported.add(key);
  if (!ALLOWED_DEPRECATIONS.has(key)) {
    problems.push(`${key} is deprecated (via ${pkg.via.join(' > ')}): ${pkg.deprecated}`);
  }
}
for (const key of ALLOWED_DEPRECATIONS.keys()) {
  if (!reported.has(key)) {
    problems.push(`${key} is no longer reported deprecated: remove it from ALLOWED_DEPRECATIONS in scripts/pnpm-audit-health.mjs`);
  }
}

for (const pkg of audit('engines')) {
  problems.push(`unsupported engine or platform: ${JSON.stringify(pkg)}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  process.exit(1);
}
console.log(`pnpm audit: no unexpected deprecations (${ALLOWED_DEPRECATIONS.size} allowed), no unsupported engines`);
