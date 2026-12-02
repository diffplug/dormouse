import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../dist/cli.js';

function launch({ fresh, version }) {
  const calls = [];
  const options = {
    env: { PWD: process.cwd() },
    client: {
      resolveBrowser: async () => ({ binding: { session: 'dormouse.1.default' }, fresh }),
      browserSurface: async () => ({}),
    },
    execAgentBrowser: async (_binary, args) => {
      calls.push(args);
      return { exitCode: 0, stdout: args[0] === '--version' ? `agent-browser ${version}\n` : '', stderr: '' };
    },
  };
  return { calls, result: runCli(['agent-browser', 'snapshot'], options) };
}

test('a fresh browser on an agent-browser below the floor warns and still runs', async () => {
  const { result } = launch({ fresh: true, version: '0.26.0' });
  const { exitCode, stderr } = await result;
  assert.equal(exitCode, 0);
  assert.match(stderr, /^Warning: agent-browser 0\.26\.0 is older than 0\.27\.0, .*agent-browser upgrade\n/);
});

test('an agent-browser at or above the floor prints no warning', async () => {
  for (const version of ['0.27.0', '0.27.3', '0.45.0', '1.0.0']) {
    const { stderr } = await launch({ fresh: true, version }).result;
    assert.equal(stderr, '', version);
  }
});

test('a reused browser never asks the version', async () => {
  const { calls, result } = launch({ fresh: false, version: '0.26.0' });
  assert.equal((await result).stderr, '');
  assert.ok(!calls.some((args) => args.includes('--version')));
});
