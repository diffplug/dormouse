import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../dist/cli.js';

const layout = 'surface:1 50% | (surface:3 60% / surface:4 40%) 50%';

test('arrange sends the expression and prints the layout, then what it minimized and restored', async () => {
  let received;
  const client = { arrangeSurfaces: async (request) => { received = request; return { status: 'arranged', layout, minimized: ['surface:9', 'surface:10'], restored: ['surface:4'] }; } };
  const result = await runCli(['arrange', 'surface:1 | (surface:3 60% / surface:4)', '--minimize-others', '--workspace', 'workspace:2'], { client });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(received, { layout: 'surface:1 | (surface:3 60% / surface:4)', minimizeOthers: true, workspace: 'workspace:2' });
  assert.equal(result.stdout, `arranged  ${layout}\nminimized surface:9 surface:10\nrestored  surface:4\n`);
});

test('arrange prints only the layout when nothing was minimized or restored, and JSON with one key each', async () => {
  const client = { arrangeSurfaces: async () => ({ status: 'arranged', layout, minimized: [], restored: [] }) };
  assert.equal((await runCli(['arrange', 'rest | surface:5'], { client })).stdout, `arranged  ${layout}\n`);
  const json = await runCli(['arrange', 'rest | surface:5', '--json'], { client });
  assert.deepEqual(JSON.parse(json.stdout), { status: 'arranged', layout, minimized: [], restored: [] });
});

test('arrange refuses a malformed expression before contacting the host', async () => {
  const client = { arrangeSurfaces: () => { throw new Error('host should not be contacted'); } };
  const result = await runCli(['arrange', 'a | b / c'], { client });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /cannot mix '\|' and '\/' at one level.* at column 7/);
  const json = await runCli(['arrange', 'a 50%', '--json'], { client });
  assert.equal(json.exitCode, 1);
  assert.equal(JSON.parse(json.stdout).error.code, 'INVALID_ARGUMENT');
  assert.match(JSON.parse(json.stdout).error.message, /a share needs a sibling/);
});

test('arrange passes a host refusal through', async () => {
  const client = { arrangeSurfaces: async () => { throw new Error('surface:9 is not placed: name it, add rest, or pass --minimize-others'); } };
  const result = await runCli(['arrange', 'surface:1'], { client });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /surface:9 is not placed/);
});
