import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { cleanEnv, devWorkspace, runner, writeShims } from './dev-fixture.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));

// Real Vite/configuration, with only the expensive native CLI replaced. Its
// child stands in for Cargo/the app to verify that teardown owns the whole tree.
async function fixture(t) {
  const { root, standalone, bin } = await devWorkspace('native-dev-test');
  await mkdir(path.join(standalone, 'src-tauri'));
  await Promise.all([
    ...['tauri.mjs', 'dev-standalone.mjs', 'dev-run.mjs', 'clean-dev-sidecar.mjs'].map(file =>
      copyFile(path.join(scripts, file), path.join(standalone, 'scripts', file))),
    copyFile(path.resolve(scripts, '../src-tauri/tauri.conf.json'), path.join(standalone, 'src-tauri/tauri.conf.json')),
  ]);
  // Windows kill('SIGTERM') bypasses JS handlers. Deliver the same shutdown
  // event over IPC there; POSIX tests continue exercising the actual signal.
  const signals = path.join(bin, 'signals.mjs');
  await writeFile(signals, "process.on('message', signal => process.emit(signal));");
  const cli = path.join(bin, 'cli.cjs');
  await writeFile(cli, `
    const args = process.argv.slice(2);
    // \`pnpm run stage:dev\`, which tauri.mjs runs ahead of a dev run.
    if (args[0] === 'run') {
      console.log('STAGE ' + args[1]);
      process.exit(0);
    }
    console.log('CLI_ARGS ' + JSON.stringify(args));
    console.log('NODE_OVERRIDES ' + JSON.stringify({
      DORMOUSE_NODE_BINARY: process.env.DORMOUSE_NODE_BINARY,
      NODE_BINARY: process.env.NODE_BINARY,
    }));
    const node = require('node:child_process').execFileSync('node', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim();
    console.log('PATH_NODE ' + node);
    if (args[2] !== 'dev') process.exit(0);
    const config = JSON.parse(args[args.lastIndexOf('--config') + 1]);
    console.log('NATIVE_CONFIG ' + JSON.stringify(config));
    console.log('NATIVE_LOG ' + process.env.DORMOUSE_LOG_FILE);
    fetch(config.build.devUrl).then(response => {
      if (!response.ok) process.exit(3);
      if (process.env.TEST_NATIVE_EXIT) process.exit(Number(process.env.TEST_NATIVE_EXIT));
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      console.log('APP_PID ' + child.pid);
      setInterval(() => {}, 1000);
      console.log('NATIVE_READY');
    });
  `);
  await writeShims(bin, cli, ['pnpm']);
  const runs = [];
  t.after(async () => {
    await Promise.all(runs.map(run => run.stop()));
    await rm(root, { recursive: true, force: true });
  });
  return {
    root,
    start(args = ['dev'], overrides = {}) {
      const child = spawn(process.execPath, ['--import', pathToFileURL(signals).href, path.join(standalone, 'scripts/tauri.mjs'), ...args], {
        cwd: standalone, env: { ...cleanEnv(bin), NODE_BINARY: undefined, ...overrides }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      // Object.assign, not a spread: `runner`'s `output`/`closed` are getters
      // over live state, and spreading would snapshot them once.
      const run = Object.assign(runner(child, 'Native dev'), {
        async ready() {
          await this.wait(/NATIVE_READY/);
          this.config = JSON.parse((await this.wait(/NATIVE_CONFIG (.+)/))[1]);
          this.url = this.config.build.devUrl;
          this.logFile = (await this.wait(/NATIVE_LOG (.+)/))[1];
          this.appPid = Number((await this.wait(/APP_PID (\d+)/))[1]);
          this.args = JSON.parse((await this.wait(/CLI_ARGS (.+)/))[1]);
          return this;
        },
        async stop(signal = 'SIGTERM') {
          if (!this.closed) {
            if (process.platform === 'win32' && child.connected) child.send(signal, () => {});
            else child.kill(signal);
          }
          const timer = setTimeout(() => child.kill('SIGKILL'), 6000);
          try { return await this.exited; } finally { clearTimeout(timer); }
        },
      });
      runs.push(run);
      return run;
    },
  };
}

async function assertStopped(run) {
  await assert.rejects(fetch(run.url, { signal: AbortSignal.timeout(1000) }));
  await assert.rejects(async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      process.kill(run.appPid, 0);
      await delay(25);
    }
  }, { code: 'ESRCH' });
}

test('parallel native dev runs isolate listeners, app data and logs, and stop only their own children', { timeout: 60000 }, async t => {
  const [a, b] = await Promise.all([fixture(t), fixture(t)]);
  const [one, two, custom] = await Promise.all([
    a.start(['dev', '--no-watch', '--', '--locked', '--', 'app-arg'], {
      TAURI_DEV_HOST: '192.0.2.1', VITE_DORMOUSE_BROWSER_DEV_HOST: 'must-not-enable-browser-mode',
    }).ready(),
    b.start().ready(),
    b.start(['dev'], { DORMOUSE_LOG_FILE: path.join(b.root, 'custom.log') }).ready(),
  ]);
  assert.equal(custom.logFile, path.join(b.root, 'custom.log'));
  // A dev run stages a dev build (docs/specs/relay.md → "Relay origin").
  assert.match(custom.output, /STAGE stage:dev\r?\n/);
  await custom.stop();
  assert.notEqual(one.url, two.url);
  assert.notEqual(one.config.identifier, two.config.identifier);
  assert.notEqual(one.logFile, two.logFile);
  assert.match(one.config.identifier, /^sh\.dormouse\.standalone\.dev\.w[a-f0-9]{16}$/);
  assert.deepEqual(one.args.slice(-4), ['--', '--locked', '--', 'app-arg']);
  for (const run of [one, two]) {
    assert.equal((await run.wait(/PATH_NODE (.+)/))[1].trim(), process.execPath);
    assert.deepEqual(JSON.parse((await run.wait(/NODE_OVERRIDES (.+)/))[1]), {});
    assert.equal(run.config.build.beforeDevCommand, null);
    // Native mode, even though run `one` inherited the browser-dev host var.
    const js = await (await fetch(`${run.url}/app.js`)).text();
    assert.match(js, /"VITE_DORMOUSE_BROWSER_DEV_HOST": undefined/);
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(run.url.replace('http:', 'ws:'), 'vite-ping');
      const timer = setTimeout(() => { ws.close(); reject(new Error('HMR did not connect')); }, 5000);
      ws.addEventListener('open', () => { clearTimeout(timer); ws.close(); resolve(); });
      ws.addEventListener('error', event => { clearTimeout(timer); reject(event); });
    });
  }
  assert.equal((await one.stop()).code, 0);
  await assertStopped(one);
  assert.equal((await fetch(two.url)).status, 200);
  process.kill(two.appPid, 0);
  const restarted = await a.start().ready();
  assert.equal(restarted.config.identifier, one.config.identifier);
  assert.equal(restarted.logFile, one.logFile);
  // A terminal/pane hangup must also reap the detached native process tree.
  assert.equal((await restarted.stop('SIGHUP')).code, 0);
  await assertStopped(restarted);
  assert.equal((await fetch(two.url)).status, 200);
  process.kill(two.appPid, 0);
});

test('a port freed between a probe and the bind does not fail the run', { timeout: 60000 }, async t => {
  // Loaded into the run's processes: once a plain net.Server on 127.0.0.1
  // closes (a free-port probe), another listener takes its port before
  // anything else can bind, as a parallel run may.
  const a = await fixture(t);
  const squat = path.join(a.root, 'squat.mjs');
  await writeFile(squat, `
    import http from 'node:http';
    import net from 'node:net';
    const close = net.Server.prototype.close;
    let done = false;
    net.Server.prototype.close = function (callback) {
      const address = this.address();
      if (done || this instanceof http.Server || address?.address !== '127.0.0.1') return close.call(this, callback);
      done = true;
      return close.call(this, (...args) => {
        net.createServer().unref().listen(address.port, '127.0.0.1', () => console.log('SQUAT ' + address.port));
        callback?.(...args);
      });
    };
  `);
  const run = await a.start(['dev'], { NODE_OPTIONS: `--import ${pathToFileURL(squat).href}` }).ready();
  assert.equal((await fetch(run.url)).status, 200);
  // A config edit restarts Vite, which must rebind the port the app loaded.
  await appendFile(path.join(a.root, 'standalone/vite.config.ts'), '\n');
  await run.wait(/server restarted/);
  assert.equal((await fetch(run.url)).status, 200);
  await run.stop();
});

test('the dev server bakes the webview under the dev rule', { timeout: 60000 }, async t => {
  // A dev build may count a loopback origin as Hosted; `vite build` may not
  // (docs/specs/relay.md → "Relay origin").
  const a = await fixture(t);
  const run = await a.start(['dev'], {
    DORMOUSE_RELAY_ORIGIN: 'http://localhost:8787', DORMOUSE_RELAY_IS_HOSTED: '1',
  }).ready();
  const env = await (await fetch(`${run.url}/@vite/env`)).text();
  assert.match(env, /"__DORMOUSE_RELAY_ORIGIN__":\s*"http:\/\/localhost:8787"/);
  assert.match(env, /"__DORMOUSE_RELAY_MODE__":\s*"hosted"/);
  await run.stop();
});

test('an occupied explicit port fails without touching its owner; native failures close Vite', { timeout: 60000 }, async t => {
  const [a, b] = await Promise.all([fixture(t), fixture(t)]);
  const one = await a.start().ready();
  const port = new URL(one.url).port;
  const collision = b.start(['dev'], { DORMOUSE_BROWSER_DEV_VITE_PORT: port });
  assert.equal((await collision.exited).code, 1);
  assert.match(collision.output, /already in use/);
  assert.doesNotMatch(collision.output, /CLI_ARGS/);
  assert.equal((await fetch(one.url)).status, 200);
  await one.stop();
  const failed = b.start(['dev'], { DORMOUSE_BROWSER_DEV_VITE_PORT: port, TEST_NATIVE_EXIT: '7' });
  assert.equal((await failed.exited).code, 7);
  await assert.rejects(fetch(one.url));
});

test('non-dev Tauri commands retain their arguments and production configuration', async t => {
  const a = await fixture(t);
  const run = a.start(['build', '--debug'], { TAURI_SIGNING_PRIVATE_KEY: 'test-key' });
  assert.equal((await run.exited).code, 0);
  assert.equal((await run.wait(/PATH_NODE (.+)/))[1].trim(), process.execPath);
  assert.deepEqual(JSON.parse((await run.wait(/NODE_OVERRIDES (.+)/))[1]), {});
  assert.deepEqual(JSON.parse((await run.wait(/CLI_ARGS (.+)/))[1]), ['exec', 'tauri', 'build', '--debug']);
  // `beforeBuildCommand` stages a release build; staging here too would bake twice.
  assert.doesNotMatch(run.output, /STAGE/);
  assert.doesNotMatch(run.output, /app URL|NATIVE_CONFIG/);
});

test('Tauri leaves explicit runtime overrides for the Rust build script', async t => {
  const a = await fixture(t);
  for (const overrides of [
    { NODE_BINARY: path.join(a.root, 'foreign node') },
    { NODE_BINARY: path.join(a.root, 'fallback node'), DORMOUSE_NODE_BINARY: path.join(a.root, 'preferred node') },
  ]) {
    const run = a.start(['build'], { TAURI_SIGNING_PRIVATE_KEY: 'test-key', ...overrides });
    assert.equal((await run.exited).code, 0);
    assert.deepEqual(JSON.parse((await run.wait(/NODE_OVERRIDES (.+)/))[1]), overrides);
  }
});

test('a cross build receives no implicit runtime override', async t => {
  const a = await fixture(t);
  const run = a.start(['build', '--target', 'aarch64-unknown-linux-gnu'], { TAURI_SIGNING_PRIVATE_KEY: 'test-key' });
  assert.equal((await run.exited).code, 0);
  assert.deepEqual(JSON.parse((await run.wait(/NODE_OVERRIDES (.+)/))[1]), {});
  assert.deepEqual(JSON.parse((await run.wait(/CLI_ARGS (.+)/))[1]), ['exec', 'tauri', 'build', '--target', 'aarch64-unknown-linux-gnu']);
});

test('a self-host build overlays no updater endpoint and no updater artifacts', async t => {
  const a = await fixture(t);
  const run = a.start(['build', '--debug'], { DORMOUSE_RELAY_ORIGIN: 'https://relay.example.ts.net' });
  assert.equal((await run.exited).code, 0);
  const args = JSON.parse((await run.wait(/CLI_ARGS (.+)/))[1]);
  assert.deepEqual(args.slice(0, 4).concat(args.slice(5)), ['exec', 'tauri', 'build', '--config', '--debug']);
  // Tauri merges `--config` as a JSON merge patch, so the empty list replaces
  // tauri.conf.json's endpoints outright (docs/specs/standalone.md → "Build and
  // development").
  assert.deepEqual(JSON.parse(args[4]), {
    bundle: { createUpdaterArtifacts: false },
    plugins: { updater: { endpoints: [] } },
  });

  const refused = a.start(['build'], { DORMOUSE_RELAY_IS_HOSTED: '1' });
  assert.notEqual((await refused.exited).code, 0);
  assert.match(refused.output, /DORMOUSE_RELAY_IS_HOSTED is for dev builds only/);
  assert.doesNotMatch(refused.output, /CLI_ARGS/);
});

test('a build that signs updater artifacts refuses to start without the signing key', async t => {
  const a = await fixture(t);
  const refused = a.start(['build', '--debug', '--', '--config', '{"bundle":{"createUpdaterArtifacts":false}}']);
  assert.equal((await refused.exited).code, 1);
  assert.match(refused.output, /TAURI_SIGNING_PRIVATE_KEY is not set/);
  assert.doesNotMatch(refused.output, /CLI_ARGS/);

  const configFile = path.join(a.root, 'no-updater.json');
  await writeFile(configFile, '{"bundle":{"createUpdaterArtifacts":false}}');
  for (const args of [
    ['build', '--config', '{"bundle":{"createUpdaterArtifacts":false}}'],
    ['build', '-c', configFile],
    ['build', '--no-bundle'],
  ]) {
    const run = a.start(args);
    assert.equal((await run.exited).code, 0, args.join(' '));
    assert.match(run.output, /CLI_ARGS/);
  }
});
