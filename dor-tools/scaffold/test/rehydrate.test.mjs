import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { rehydrateCommand } from '../dist/rehydrate.js';

let base;
beforeEach(async () => { base = await realpath(await mkdtemp(join(tmpdir(), 'dor-rehydrate-'))); });
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

test('on Windows, the ask runs the Node and script the env names, as Node, and nothing without them', async () => {
  const env = { DORMOUSE_NODE: 'C:\\Code\\Code.exe', DORMOUSE_CLI_JS: 'C:\\dor\\dist\\dor.js', PATH: 'C:\\bin' };
  const command = rehydrateCommand(env, true);
  assert.equal(command.file, 'C:\\Code\\Code.exe');
  assert.deepEqual(command.args, ['C:\\dor\\dist\\dor.js', 'tool', '--rehydrate']);
  assert.deepEqual(command.env, { ...env, ELECTRON_RUN_AS_NODE: '1' });
  for (const missing of [{ DORMOUSE_NODE: '' }, { DORMOUSE_CLI_JS: undefined }, { DORMOUSE_NODE: 'node' }]) {
    assert.equal(rehydrateCommand({ ...env, ...missing }, true), null, JSON.stringify(missing));
  }
});

test('elsewhere, the ask finds dor only in an absolute PATH directory, never the working directory', { skip: process.platform === 'win32' }, async () => {
  const [planted, bin] = [join(base, 'planted'), join(base, 'real')];
  for (const dir of [planted, bin]) {
    await mkdir(dir);
    await writeFile(join(dir, 'dor'), '#!/bin/sh\n');
    await chmod(join(dir, 'dor'), 0o755);
  }
  await mkdir(join(base, 'empty'));
  await mkdir(join(base, 'folder', 'dor'), { recursive: true }); // A directory named `dor` is no launcher.
  // A relative entry that would reach the planted one from here, and an empty entry, both skipped.
  const env = { PATH: [relative(process.cwd(), planted), '', '.', join(base, 'empty'), join(base, 'folder'), bin].join(':') };
  assert.deepEqual(rehydrateCommand(env, false), { file: join(bin, 'dor'), args: ['tool', '--rehydrate'], env });
  assert.equal(rehydrateCommand({ PATH: `${relative(process.cwd(), planted)}:` }, false), null);
  assert.equal(rehydrateCommand({}, false), null);
});

test('a request URL\'s rehydrate parameter comes back decoded, beside any other query, and nothing without one', async () => {
  const { rehydrateParam } = await import('../dist/shared.js');
  const held = '{"v":1,"state":{"top":1.5,"q":"a b&c+d/é"},"fragment":"set up"}';
  assert.equal(rehydrateParam(`/cap/view?rehydrate=${encodeURIComponent(held)}`), held);
  assert.equal(rehydrateParam(`/cap/view?x=1&rehydrate=${encodeURIComponent(held)}#top`), held);
  for (const url of ['/cap/view', '/cap/view?x=1', '/cap/view#rehydrate=1']) assert.equal(rehydrateParam(url), undefined, url);
});

test('a page forgets the rehydrate parameter from its address, keeping the rest as spelled', async () => {
  const { forgetRehydrateParam } = await import('../dist/shared.js');
  const replaced = [];
  globalThis.history = { state: { kept: true }, replaceState: (state, _title, url) => { replaced.push([state, url]); } };
  try {
    for (const [href, expected] of [
      ['http://127.0.0.1:1/cap/view?a=%20b&rehydrate=%7B%7D#h', 'http://127.0.0.1:1/cap/view?a=%20b#h'],
      ['http://127.0.0.1:1/cap/view?rehydrate=%7B%7D', 'http://127.0.0.1:1/cap/view'],
      ['http://127.0.0.1:1/cap/view?a=1', null],
    ]) {
      replaced.length = 0;
      globalThis.location = { href };
      forgetRehydrateParam();
      assert.deepEqual(replaced, expected === null ? [] : [[{ kept: true }, expected]], href);
    }
  } finally { delete globalThis.history; delete globalThis.location; }
});
