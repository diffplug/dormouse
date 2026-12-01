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
