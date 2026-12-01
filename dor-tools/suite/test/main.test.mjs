import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, test } from 'node:test';
import { parseToolAnnounce } from '@dor-tools/api/osc';

// `dist/main.js`, which the package's `dormouse.yml` runs as a user Tool.
const main = fileURLToPath(new URL('../dist/main.js', import.meta.url));
let base;
beforeEach(async () => { base = await realpath(await mkdtemp(join(tmpdir(), 'dor-builtin-main-'))); });
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

/** Runs `main` with `args` under `env` (no `dor` on `PATH` unless it names
 * one); resolves with its output once it announces. */
async function announce(args, env = {}) {
  const child = spawn(process.execPath, [main, ...args], { env: { ...process.env, PATH: join(base, 'no-bin'), DORMOUSE_DEHYDRATE: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  let output = '';
  const serve = await new Promise((resolve, reject) => {
    child.once('exit', code => reject(new Error(`exited early: ${code}`)));
    setTimeout(() => reject(new Error(`no announcement: ${JSON.stringify(output)}`)), 5_000).unref();
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /\x1b\]367;(serve;[^\x07]*)\x07/.exec(output);
      if (match) resolve(parseToolAnnounce(match[1]));
    });
  }).catch(error => { child.kill(); throw error; });
  return { child, exited, serve, output: () => output };
}

for (const [kind, name, make] of [
  ['file', 'notes.md', path => writeFile(path, '# Notes\n')],
  ['code', 'page.html', path => writeFile(path, '<p>hi</p>\n')],
  ['folder', 'docs', path => mkdir(path)],
]) {
  test(`${kind} titles and announces its viewer, serves it, and exits on SIGINT`, { timeout: 20_000 }, async () => {
    const target = join(base, name);
    await make(target);
    const { child, exited, serve, output } = await announce([kind, target]);
    try {
      assert.ok(output().startsWith(`\x1b]2;${name}\x07`));
      assert.equal((await fetch(`http://127.0.0.1:${serve.port}${serve.path}`)).status, 200);
      child.kill('SIGINT');
      assert.deepEqual(await Promise.race([exited, delay(5_000, 'still running', { ref: false })]), [0, null]);
    } finally { child.kill(); }
  });
}

test('wrong arguments print a usage line and exit non-zero', () => {
  for (const args of [[], ['file'], ['viewer', base], ['folder', base, 'extra']]) {
    const result = spawnSync(process.execPath, [main, ...args], { encoding: 'utf8', timeout: 5_000 });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage: node dist\/main\.js <file\|code\|folder> <target>\n$/);
  }
});

test('a Markdown file asks the dor on PATH for its state, and opens without one', { timeout: 20_000, skip: process.platform === 'win32' }, async () => {
  const target = join(base, 'notes.md');
  await writeFile(target, '# Notes\n');
  const bin = join(base, 'bin');
  await mkdir(bin);
  // Records how it was asked, and answers as `dor tool --rehydrate` does.
  await writeFile(join(bin, 'dor'), `#!/bin/sh\nprintf '%s' "$*" > "$0.args"\nprintf '%s\\n' '{"v":1,"fragment":"setup"}'\n`);
  await chmod(join(bin, 'dor'), 0o755);
  const reading = async ({ port, path }) => (await (await fetch(`http://127.0.0.1:${port}${path.replace(/view$/, 'source')}`)).json()).reading;
  for (const [env, expected] of [[{ PATH: bin }, { fragment: 'setup' }], [{}, {}]]) {
    const { child, exited, serve } = await announce(['file', target], env);
    try {
      assert.deepEqual(await reading(serve), expected);
      child.kill('SIGINT');
      await exited;
    } finally { child.kill(); }
  }
  assert.equal(await readFile(join(bin, 'dor.args'), 'utf8'), 'tool --rehydrate');
});

test('on Windows, the ask runs the Node and script the env names, as Node, and nothing without them', async () => {
  const { rehydrateCommand } = await import('../dist/file-viewer.js');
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
  const { rehydrateCommand } = await import('../dist/file-viewer.js');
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
