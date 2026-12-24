// Runs VSCE and node-pg-migrate through the glob and minimatch `overrides` in
// pnpm-workspace.yaml, juice and svgo through the css-what ones, and mjml's
// cheerio through the parse5 ones, without Docker or Postgres.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const hosted = createRequire(new URL('../hosted/package.json', import.meta.url));
const extension = createRequire(new URL('../vscode-ext/package.json', import.meta.url));
const mjmlCore = createRequire(createRequire(hosted.resolve('mjml')).resolve('mjml-core'));
const htmlnano = createRequire(mjmlCore.resolve('htmlnano'));

async function fixture(t, files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dormouse-dependency-overrides-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return dir;
}

// These run the consumers, not just glob/minimatch in isolation: the overrides
// cross their declared major ranges. Fixtures need neither Docker nor Postgres.
test('VSCE preserves ignore patterns, negations, and dotfiles when listing package contents', async t => {
  const dir = await fixture(t, {
    'package.json': JSON.stringify({ name: 'override-fixture', version: '1.0.0', publisher: 'test', engines: { vscode: '^1.92.0' } }),
    '.vscodeignore': 'src/**\nassets/**\n!assets/keep.txt\n**/*.map\n',
    'src/private.ts': 'private', 'assets/keep.txt': 'keep', 'assets/drop.txt': 'drop',
    'dist/extension.js': 'module.exports = {}', 'dist/extension.js.map': '{}', '.included': 'dotfile',
  });
  const { listFiles, PackageManager } = extension('@vscode/vsce');
  const files = await listFiles({ cwd: dir, packageManager: PackageManager.None });
  assert.deepEqual(files.map(f => f.replaceAll('\\', '/')).sort(),
    ['.included', 'assets/keep.txt', 'dist/extension.js', 'package.json']);
});

test('node-pg-migrate discovers nested migrations in order and excludes ignored paths', async t => {
  const dir = await fixture(t, {
    'nested/002-second.sql': 'SELECT 2;', '001-first.sql': 'SELECT 1;',
    'ignored/003-private.sql': 'SELECT 3;', 'notes.txt': 'not a migration',
  });
  const { getMigrationFilePaths } = await import(pathToFileURL(hosted.resolve('node-pg-migrate/migration')).href);
  const files = await getMigrationFilePaths(path.join(dir, '**/*.sql').replaceAll('\\', '/'), {
    useGlob: true, ignorePattern: '**/ignored/**',
  });
  assert.deepEqual(files, [path.join(dir, '001-first.sql'), path.join(dir, 'nested/002-second.sql')]);
});

// css-what 8 is ESM-only; these reach it through CommonJS css-select and
// cheerio-select, the path mjml takes for inline styles and minified SVG.
test('juice inlines attribute, child, and :not selectors', () => {
  const juice = mjmlCore('juice');
  assert.equal(
    juice('<style>p[data-x="a"] > span:not(.b){color:red}</style><p data-x="a"><span>hi</span><span class="b">no</span></p>'),
    '<p data-x="a"><span style="color: red;">hi</span><span class="b">no</span></p>');
});

test('svgo inlines a style rule onto only the elements its selector matches', async () => {
  const { optimize } = await import(pathToFileURL(htmlnano.resolve('svgo')).href);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><style>rect[id="a"]:not(.b){fill:red}</style>'
    + '<rect id="a" width="1" height="1"/><rect class="b" width="1" height="1"/></svg>';
  assert.equal(optimize(svg).data,
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1H0z" style="fill:red"/><path d="M0 0h1v1H0z" class="b"/></svg>');
});

// parse5 8 is ESM-only; mjml-core's CommonJS cheerio and its ^7 adapters load it.
test('mjml-core\'s cheerio parses, edits, and serializes an HTML document', () => {
  const $ = mjmlCore('cheerio').load('<p class="a">hi \u{1F600}<b>there</b>');
  $('p.a b').attr('style', 'color:red');
  assert.equal($.html(), '<html><head></head><body><p class="a">hi \u{1F600}<b style="color:red">there</b></p></body></html>');
});
