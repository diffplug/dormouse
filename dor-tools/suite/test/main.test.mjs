import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('a Markdown file takes its state from its page, never from the dor on PATH', { timeout: 20_000, skip: process.platform === 'win32' }, async () => {
  const target = join(base, 'notes.md');
  await writeFile(target, '# Notes\n');
  const bin = join(base, 'bin');
  await mkdir(bin);
  // Records whether it was asked.
  await writeFile(join(bin, 'dor'), `#!/bin/sh\nprintf '%s' "$*" > "$0.args"\nprintf '%s\\n' '{"v":1,"fragment":"asked"}'\n`);
  await chmod(join(bin, 'dor'), 0o755);
  const url = ({ port, path }, route) => `http://127.0.0.1:${port}${path.replace(/view$/, route)}`;
  for (const [query, expected] of [[`?rehydrate=${encodeURIComponent('{"v":1,"fragment":"setup"}')}`, { fragment: 'setup' }], ['', {}]]) {
    const { child, exited, serve } = await announce(['file', target], { PATH: bin });
    try {
      assert.equal((await fetch(url(serve, `view${query}`))).status, 200);
      assert.deepEqual((await (await fetch(url(serve, 'source'))).json()).reading, expected);
      child.kill('SIGINT');
      await exited;
    } finally { child.kill(); }
  }
  await assert.rejects(readFile(join(bin, 'dor.args'), 'utf8'), { code: 'ENOENT' });
});
