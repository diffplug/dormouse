import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The staged launchers, run exactly as a terminal runs `dor`. DORMOUSE_CLI_JS
// points at a stub that exits with a chosen code, so each case asserts the
// launcher hands the CLI's exit status back to the shell.
const binDir = fileURLToPath(new URL('../bin/', import.meta.url));
const isWindows = process.platform === 'win32';

async function withStubCli(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dor launcher-'));
  const cliJs = join(dir, 'cli.mjs');
  await writeFile(cliJs, 'process.exit(Number(process.argv[2]));\n');
  try {
    return await run(cliJs);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runLauncher(cliJs, code, options = {}) {
  const env = { ...process.env, DORMOUSE_NODE: process.execPath, DORMOUSE_CLI_JS: cliJs, ...options.env };
  if (isWindows) {
    // Node refuses to spawn a .cmd directly; go through cmd.exe as a shell does.
    return spawnSync('cmd.exe', ['/d', '/s', '/c', `""${join(binDir, 'dor.cmd')}" ${code}"`], {
      env,
      cwd: options.cwd,
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync('sh', [join(binDir, 'dor'), String(code)], { env });
}

for (const code of [0, 7]) {
  test(`${isWindows ? 'dor.cmd' : 'dor'} propagates the CLI exit code ${code}`, async () => {
    await withStubCli((cliJs) => {
      const result = runLauncher(cliJs, code);
      assert.equal(result.error, undefined);
      assert.equal(result.status, code, String(result.stderr));
    });
  });
}

for (const inheritedPwd of ['C:\\stale\\parent', undefined]) {
  test('dor.cmd supplies the caller directory despite ' + (inheritedPwd ? 'stale' : 'missing') + ' PWD', { skip: !isWindows }, async () => {
    await withStubCli(async (cliJs) => {
      await writeFile(cliJs, 'console.log(JSON.stringify({cwd: process.cwd(), pwd: process.env.PWD}));\n');
      const cwd = dirname(cliJs);
      const result = runLauncher(cliJs, 0, { cwd, env: { PWD: inheritedPwd } });
      assert.equal(result.status, 0, String(result.stderr));
      const actual = JSON.parse(String(result.stdout));
      assert.equal(actual.pwd.toLowerCase(), actual.cwd.toLowerCase());
    });
  });
}

test('dor __run-tool becomes its command, with the key its launch redeems in that command\'s environment alone', { skip: isWindows }, async () => {
  await withStubCli(async (cliJs) => {
    // `__tool-key` redeems `good` alone; the CLI's other verbs never run here.
    await writeFile(cliJs, "if (process.argv[3] === 'good') process.stdout.write('Kx7_-Kx7_-Kx7_-Kx7_-Kx'); else process.exit(1);\n");
    const env = { ...process.env, DORMOUSE_NODE: process.execPath, DORMOUSE_CLI_JS: cliJs, DOR_TOOL_KEY: 'stale' };
    const report = 'echo "$$ ${DOR_TOOL_KEY-none} ${ELECTRON_RUN_AS_NODE-none}"; exit 7';
    for (const [launch, key] of [['good', 'Kx7_-Kx7_-Kx7_-Kx7_-Kx'], ['spent', 'none']]) {
      const child = spawn(join(binDir, 'dor'), ['__run-tool', launch, '--', 'sh', '-c', report], { env });
      let stdout = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      const [status] = await once(child, 'close');
      // The same process: the shell's job control and signals reach the command.
      assert.deepEqual([status, stdout.trim()], [7, `${child.pid} ${key} none`]);
    }
  });
});
