import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import YAML from 'yaml';

// Tauri's CLI refuses `tauri build` and `tauri dev` ("Found version mismatched
// Tauri packages") unless each JS binding shares a major.minor with its crate.
// CI runs neither, so without this test a split bump merges green and fails
// the next release build.

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const PACKAGE_JSON = 'standalone/package.json';

const real = () => ({
  pkg: read(PACKAGE_JSON),
  lock: read('pnpm-lock.yaml'),
  cargoLock: read('standalone/src-tauri/Cargo.lock'),
});

// The crate each binding is checked against, as the CLI pairs them.
const crateFor = (name) => (name === '@tauri-apps/api' ? 'tauri' : name.replace(/^@tauri-apps\/plugin-/, 'tauri-plugin-'));
const isBinding = (name) => name === '@tauri-apps/api' || name.startsWith('@tauri-apps/plugin-');
const majorMinor = (version) => version.split('.').slice(0, 2).join('.');

function check(files) {
  const failures = [];
  const pkg = JSON.parse(files.pkg);
  // pnpm writes its own environment as a leading lock document; the workspace's follows it.
  const importer = YAML.parseAllDocuments(files.lock).map((doc) => doc.toJS()?.importers?.standalone).find(Boolean);
  if (!importer) return ['pnpm-lock.yaml has no standalone importer'];
  const installed = { ...importer.devDependencies, ...importer.dependencies };
  const crates = new Map([...files.cargoLock.matchAll(/^\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"/gm)].map((m) => [m[1], m[2]]));

  const bindings = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter(isBinding);
  if (!bindings.includes('@tauri-apps/api')) failures.push(`${PACKAGE_JSON} declares no @tauri-apps/api`);
  for (const name of bindings) {
    const crate = crateFor(name);
    const npmVersion = installed[name]?.version;
    const crateVersion = crates.get(crate);
    if (!npmVersion) failures.push(`${name} is not installed for standalone in pnpm-lock.yaml`);
    else if (!crateVersion) failures.push(`${crate}, the crate ${name} binds, is not in Cargo.lock`);
    else if (majorMinor(npmVersion) !== majorMinor(crateVersion)) {
      failures.push(`${name}@${npmVersion} and ${crate}@${crateVersion} differ in major.minor`);
    }
  }
  // The pane webviews depend on wry (and on Windows webview2-com) directly and
  // must build on the copy tauri-runtime-wry links, whose WKWebView subclass
  // the app patches and whose WebView2 interfaces its views hand out.
  for (const name of ['wry', 'webview2-com']) {
    const copies = [...files.cargoLock.matchAll(new RegExp(`^\\[\\[package\\]\\]\\nname = "${name}"\\n`, 'gm'))].length;
    if (copies !== 1) failures.push(`Cargo.lock holds ${copies} copies of ${name}; the pane webviews must use tauri-runtime-wry's`);
  }
  return failures;
}

test('each Tauri JS binding is installed on its crate major.minor', () => {
  assert.deepEqual(check(real()), []);
});

const edit = (key, mutate) => (files) => ({ ...files, [key]: mutate(files[key]) });
const planted = [
  ['a binding a minor ahead of its crate', edit('cargoLock', (t) => t.replace(/(name = "tauri-plugin-shell"\nversion = ")(\d+)\.(\d+)/, (_, p, ma, mi) => `${p}${ma}.${Number(mi) + 1}`)), 'differ in major.minor'],
  ['a second wry', edit('cargoLock', (t) => t.replace(/\[\[package\]\]\nname = "wry"\n/, (m) => `${m}version = "0.58.0"\n\n${m}`)), 'copies of wry'],
  ['a second webview2-com', edit('cargoLock', (t) => t.replace(/\[\[package\]\]\nname = "webview2-com"\n/, (m) => `${m}version = "0.40.0"\n\n${m}`)), 'copies of webview2-com'],
];
for (const [name, plant, expected] of planted) {
  test(`rejects ${name}`, () => {
    const failures = check(plant(real()));
    assert.ok(failures.some((f) => f.includes(expected)), `expected a failure containing "${expected}", got ${JSON.stringify(failures)}`);
  });
}
