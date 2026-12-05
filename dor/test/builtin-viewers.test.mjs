import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { stageDorCli } from '../../scripts/stage-dor-cli.mjs';
import { fakeHost } from '../../dor-tools/scaffold/test/fake-host.mjs';

// The `dor __view-*` private entries that run @dor-tools/suite's viewers
// (docs/specs/dor-tools-suite.md); the viewers themselves are tested there.
// One staged CLI, outside the workspace, serves every test that leaves it intact.
let staged;
let cli;
let base;
let root;
async function stage(dir) {
  await stageDorCli(dir);
  return join(dir, 'dist', 'dor.js');
}
before(async () => {
  staged = await mkdtemp(join(tmpdir(), 'dor-builtin-cli-'));
  cli = await stage(staged);
});
after(async () => { await rm(staged, { recursive: true, force: true }); });
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'dor-builtin-')));
  root = join(base, 'root');
  await mkdir(root);
});
let hosts = [];
afterEach(async () => {
  await Promise.all(hosts.map(host => host.close()));
  hosts = [];
  await rm(base, { recursive: true, force: true });
});

function call(viewer, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: viewer.port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
function post(viewer, action, body) {
  return call(viewer, `${viewer.path}${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${viewer.port}` },
    body: JSON.stringify(body),
  });
}
/** A viewer under a host of its own, once it has sent its `serve`; its title
 *  is the line it prints once the host took that. */
async function spawnViewer(verb, target, extra = []) {
  const host = await fakeHost();
  hosts.push(host);
  const child = spawn(process.execPath, [cli, verb, target, ...extra], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...withoutControl(), ...host.env }, cwd: root });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const exited = new Promise((_, reject) => child.once('exit', code => reject(new Error(`viewer exited early: ${code}`))));
  const viewer = await Promise.race([host.message(message => message.verb === 'serve'), exited]);
  for (let tries = 0; !output.includes('\x1b]2;') && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 20));
  return { child, viewer, host, output, read: () => output };
}
function withoutControl() {
  const env = { ...process.env };
  for (const key of ['DORMOUSE_CONTROL_SOCKET', 'DORMOUSE_CONTROL_TOKEN', 'DORMOUSE_SURFACE_ID', 'DOR_TOOL_SOCKET', 'DOR_TOOL_TOKEN', 'DOR_TOOL_SESSION', 'DOR_TOOL_RELAY']) delete env[key];
  return env;
}
async function terminates(child, viewer) {
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await exited;
  await assert.rejects(call(viewer, viewer.path));
}

test('the file entry titles itself, announces its port and path, serves the staged editor, then exits on termination', { timeout: 10_000 }, async () => {
  const file = join(root, 'cli.txt');
  await writeFile(file, 'cli preview');
  const { child, viewer, output } = await spawnViewer('__view-file', file);
  try {
    assert.ok(output.includes('\x1b]2;cli.txt\x07'), JSON.stringify(output));
    assert.equal((await call(viewer, viewer.path)).status, 200);
    // The separately staged runtime reads its assets beside itself.
    const prefix = viewer.path.replace(/view$/, '');
    for (const name of ['editor.js', 'editor.css', 'editor.worker.js', 'markdown.js', 'markdown.css']) {
      assert.equal((await call(viewer, `${prefix}assets/${name}`)).status, 200, name);
    }
    await terminates(child, viewer);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
});

// Unknown is not clean (docs/specs/dor-tool.md -> Unsaved changes): a view
// that cannot change says so itself, while an editor reports once it loads.
test('the file entry reports a read-only view clean at once, and leaves an editor to report itself', { timeout: 10_000 }, async () => {
  const gif = join(root, 'pixel.gif');
  await writeFile(gif, 'GIF89a');
  // PNG and JPEG open in the image editor, unless past its 32 MiB bound.
  const png = join(root, 'pixel.png');
  await writeFile(png, Buffer.from('89504e470d0a1a0a', 'hex'));
  const huge = join(root, 'huge.png');
  await writeFile(huge, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32 * 1024 * 1024 - 7)]));
  const text = join(root, 'notes.txt');
  await writeFile(text, 'notes');
  for (const [file, reports] of [[gif, true], [png, false], [huge, true], [text, false]]) {
    const { child, host } = await spawnViewer('__view-file', file);
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      const states = host.messages().filter(message => message.verb === 'state');
      assert.deepEqual(states.map(({ dirty }) => dirty), reports ? [false] : [], file);
    } finally {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
});

test('ordinary staged CLI commands work without the builtin runtime', async () => {
  // This must remain independent of both workspace packages and viewer code.
  const cli = await stage(join(base, 'dor-cli'));
  await rm(join(base, 'dor-cli', 'dist', 'builtin'), { recursive: true });
  const result = spawnSync(process.execPath, [cli, 'version'], { env: withoutControl(), cwd: root, timeout: 10_000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, String(result.stderr));
  assert.match(String(result.stdout), /^dor /m);
  const viewer = spawnSync(process.execPath, [cli, '__view-file', join(root, 'missing.txt')], { env: withoutControl(), cwd: root, timeout: 10_000 });
  assert.equal(viewer.status, 1);
  assert.match(String(viewer.stderr), /runtime\.js/);
});

test('the folder entry titles itself, announces its port and path, then exits on termination', { timeout: 10_000 }, async () => {
  await writeFile(join(root, 'a.txt'), 'a');
  const { child, viewer, output } = await spawnViewer('__view-folder', root);
  try {
    assert.ok(output.includes('\x1b]2;root\x07'), JSON.stringify(output));
    assert.equal(viewer.v, 1);
    assert.deepEqual(JSON.parse((await call(viewer, `${viewer.path}list?dir=`)).body).entries, [{ name: 'a.txt', kind: 'file', ignored: false }]);
    await terminates(child, viewer);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
});

test('the folder entry selects and activates with open messages under its serve\'s run, in the order the page sends them', { timeout: 10_000 }, async () => {
  await writeFile(join(root, 'a.txt'), 'a');
  const { child, viewer, host } = await spawnViewer('__view-folder', root);
  try {
    assert.deepEqual(JSON.parse((await post(viewer, 'select', { path: 'a.txt' })).body), { ok: true, status: 'sent' });
    assert.deepEqual(JSON.parse((await post(viewer, 'activate', { path: 'a.txt' })).body), { ok: true, status: 'sent' });
    const file = join(root, 'a.txt');
    const opens = host.messages().filter(message => message.verb === 'open');
    assert.deepEqual(opens, [
      { v: 1, run: viewer.run, verb: 'open', path: file, place: 'preview', trusted: true },
      { v: 1, run: viewer.run, verb: 'open', path: file, place: 'new', trusted: true },
    ]);
    assert.deepEqual(host.requests.map(request => [request.surfaceId, request.method]), [['session-1', 'tool.message'], ['session-1', 'tool.message'], ['session-1', 'tool.message']]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
});

test('the error entry titles itself after its target and serves the escaped message', { timeout: 10_000 }, async () => {
  const { child, viewer, output } = await spawnViewer('__view-error', join(root, 'report.pdf'), ['no Tool matches <report.pdf>']);
  try {
    assert.ok(output.includes('\x1b]2;report.pdf\x07'), JSON.stringify(output));
    const page = await call(viewer, viewer.path);
    assert.equal(page.status, 200);
    assert.match(page.body, /Can't show report\.pdf/);
    assert.match(page.body, /no Tool matches &lt;report\.pdf&gt;/);
    assert.equal((await call(viewer, `${viewer.path}anything`)).status, 404);
    await terminates(child, viewer);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  }
});
