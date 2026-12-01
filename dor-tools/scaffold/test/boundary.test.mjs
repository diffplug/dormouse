import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// docs/specs/dor-tools-scaffold.md -> Package: MIT, built on `@dor-tools/api`
// and Node alone, with `shared` and `page` safe for a browser.
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const src = new URL('../src/', import.meta.url);

/** The specifiers `name`, a file in `src`, imports or re-exports. */
function imports(name) {
  const text = readFileSync(new URL(name, src), 'utf8');
  assert.doesNotMatch(text, /\bimport\s*\(|\brequire\s*\(/, `${name} loads a module dynamically`);
  return [...text.matchAll(/(?:^|\n)\s*(?:(?:import|export)\b[^'"]*?from\s*|import\s*)['"]([^'"]+)['"]/g)].map(([, specifier]) => specifier);
}

test('declares only @dor-tools/api as a runtime dependency, and the MIT license', () => {
  assert.deepEqual(pkg.dependencies, { '@dor-tools/api': 'workspace:*' });
  for (const field of ['peerDependencies', 'optionalDependencies', 'bundleDependencies']) {
    assert.equal(pkg[field], undefined, field);
  }
  assert.equal(pkg.license, 'MIT');
  assert.match(readFileSync(new URL('../../LICENSE', import.meta.url), 'utf8'), /^MIT License/);
});

test('its source imports only its own modules, @dor-tools/api, and Node built-ins', () => {
  for (const name of readdirSync(src)) {
    for (const specifier of imports(name)) {
      assert.match(specifier, /^(?:\.\/[\w-]+\.js|@dor-tools\/api\/[\w-]+|node:[\w/]+)$/, `${name} imports ${specifier}`);
    }
  }
});

test('nothing reachable from the shared or page entry imports a node: module', () => {
  const reached = new Set();
  const pending = ['shared.ts', 'page.ts'];
  while (pending.length) {
    const name = pending.pop();
    if (reached.has(name)) continue;
    reached.add(name);
    for (const specifier of imports(name)) {
      assert.doesNotMatch(specifier, /^node:/, `${name} imports ${specifier}`);
      if (specifier.startsWith('./')) pending.push(specifier.slice(2).replace(/\.js$/, '.ts'));
    }
  }
  assert.ok(reached.has('host-save.ts') && reached.has('http.ts'), [...reached].join(', '));
});
