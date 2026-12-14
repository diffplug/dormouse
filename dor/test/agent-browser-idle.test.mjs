import test from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from '../dist/cli.js';

// A command's own spawn and the probes around it can each be the one that
// starts the daemon, so every one of them carries the setting.
async function spawnEnvs(provider, env) {
  const envs = [];
  const exec = async (_binary, args, _cwd, spawnEnv) => {
    envs.push(spawnEnv);
    return { exitCode: 0, stdout: args.includes('eval') ? '2\n' : '', stderr: '' };
  };
  const { exitCode, stderr } = await runCli([provider, 'open', 'http://localhost:5173'], {
    env: { PWD: process.cwd(), ...env },
    client: {
      resolveBrowser: async () => ({
        binding: { session: 'dormouse_1_default' }, fresh: true,
        initialViewport: { mode: 'fixed', width: 390, height: 844 }, launchViewport: { width: 390, height: 844 },
      }),
      browserSurface: async () => ({}),
    },
    execAgentBrowser: exec,
    execPlaywright: exec,
  });
  assert.equal(exitCode, 0, stderr);
  return envs;
}

test('every agent-browser spawn bounds orphan lifetime unless the user overrides it', async () => {
  for (const [env, given] of [
    [{}, '3600000'],
    [{ AGENT_BROWSER_IDLE_TIMEOUT_MS: '' }, '3600000'],
    [{ AGENT_BROWSER_IDLE_TIMEOUT_MS: '0' }, '0'],
    [{ AGENT_BROWSER_IDLE_TIMEOUT_MS: '60000' }, '60000'],
  ]) {
    const envs = await spawnEnvs('agent-browser', env);
    assert.ok(envs.length > 2);
    assert.deepEqual([...new Set(envs.map((spawn) => spawn?.AGENT_BROWSER_IDLE_TIMEOUT_MS))], [given]);
  }
});

test('playwright is never given the agent-browser setting', async () => {
  assert.ok((await spawnEnvs('playwright', {})).every((spawn) => spawn?.AGENT_BROWSER_IDLE_TIMEOUT_MS === undefined));
});
