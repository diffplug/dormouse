// `tellDorHost`: a dev script's OSC 367 reaches its terminal under its run's
// key, and never its standard output, which a pipe or a log may keep.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const KEY = 'Kx7_-Kx7_-Kx7_-Kx7_-Kx';
const TELL = `import { tellDorHost } from ${JSON.stringify(new URL('./tell-dor-host.mjs', import.meta.url).href)};
tellDorHost('serve', { v: 1, port: 4242 });
process.stdout.write('stdout ran\\n');`;

function hasScript() {
  const stdio = ['ignore', 'pipe', 'pipe'];
  return spawnSync('script', ['-q', '/dev/null', 'true'], { stdio }).status === 0 || spawnSync('script', ['-q', '-c', 'true', '/dev/null'], { stdio }).status === 0;
}

test('a dev script tells its host on its terminal, never its standard output', { skip: process.platform === 'win32' || !hasScript() }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tell-dor-host-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'tell.mjs'), TELL);
  // `script` gives the command a terminal of its own and copies what reaches it.
  const command = `${JSON.stringify(process.execPath)} tell.mjs > out.txt`;
  const args = process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', command] : ['-q', '-c', command, '/dev/null'];
  const terminal = execFileSync('script', args, { cwd: dir, env: { ...process.env, DOR_TOOL_KEY: KEY }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(terminal.includes(`\x1b]367;serve;{"v":1,"port":4242};${KEY}\x1b\\`), JSON.stringify(terminal));
  assert.equal(readFileSync(join(dir, 'out.txt'), 'utf8'), 'stdout ran\n');
});

test('a dev script outside a Tool run, or with no terminal, writes nothing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tell-dor-host-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'tell.mjs'), TELL);
  for (const env of [{ DOR_TOOL_KEY: KEY }, {}]) {
    // Detached: a session of its own, with no controlling terminal.
    const run = spawnSync(process.execPath, ['tell.mjs'], { cwd: dir, env: { PATH: process.env.PATH, ...env }, detached: true, encoding: 'utf8' });
    assert.deepEqual([run.status, run.stdout, run.stderr], [0, 'stdout ran\n', ''], JSON.stringify(env));
  }
});
