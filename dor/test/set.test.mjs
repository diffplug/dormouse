import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../dist/cli.js';
import { spansWorkspaces } from '../dist/protocol.js';

const answer = (surfaces) => ({ status: 'set', surfaces });

test('set sends each property as dor list names it and prints one line per Surface', async () => {
  let received;
  const result = await runCli(['set', 'surface:3', 'surface:4', '--view', 'minimized', '--todo', 'off', '--ringing', 'off', '--preview', 'off', '--workspace', 'workspace:2'], {
    client: { setSurface: async (request) => { received = request; return answer([
      { surfaceId: 'surface:3', view: 'minimized', todo: false, ringing: false, preview: false },
      { surfaceId: 'surface:4', view: 'minimized', todo: false, ringing: false, preview: false },
    ]); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(received, { surfaces: ['surface:3', 'surface:4'], focus: false, view: 'minimized', todo: false, ringing: false, preview: false, workspace: 'workspace:2' });
  assert.equal(result.stdout, 'set surface:3  view=minimized  todo=off  ringing=off  preview=off\nset surface:4  view=minimized  todo=off  ringing=off  preview=off\n');
  assert.equal(spansWorkspaces('surface.set'), false);
});

test('set --view zoomed --focus --title prints focus and the title in JSON', async () => {
  let received;
  const result = await runCli(['set', 'surface:5', '--view', 'zoomed', '--focus', '--title', 'deploy watcher', '--todo', 'on', '--json'], {
    client: { setSurface: async (request) => { received = request; return answer([{ surfaceId: 'surface:5', view: 'zoomed', title: 'deploy watcher', todo: true, focused: true }]); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(received, { surfaces: ['surface:5'], focus: true, view: 'zoomed', title: 'deploy watcher', todo: true });
  assert.deepEqual(JSON.parse(result.stdout), { status: 'set', surfaces: [{ surface_id: 'surface:5', view: 'zoomed', title: 'deploy watcher', todo: true, focused: true }] });
});

test('set refuses a request shape before contacting the host', async () => {
  const cases = [
    [['surface:3'], /requires --focus or a property/],
    [['surface:3', '--view', 'zoomed'], /--view zoomed requires --focus/],
    [['surface:3', '--view', 'minimized', '--focus'], /mutually exclusive/],
    [['surface:3', 'surface:4', '--focus'], /exactly one surface/],
    [['surface:3', 'surface:4', '--title', 'x'], /exactly one surface/],
    [['surface:3', '--view', 'hidden'], /hidden/],
    [['surface:3', '--ringing', 'on'], /on/],
    [['surface:3', '--preview', 'on'], /on/],
    [['--view', 'minimized'], /./],
  ];
  for (const [args, message] of cases) {
    let contacted = false;
    const result = await runCli(['set', ...args], { client: { setSurface: async () => { contacted = true; return answer([]); } } });
    assert.equal(result.exitCode, 1, args.join(' '));
    assert.equal(contacted, false, args.join(' '));
    assert.match(result.stderr, message, args.join(' '));
  }
});
