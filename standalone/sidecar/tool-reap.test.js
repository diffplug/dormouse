// A reap and rehydrate on a real PTY (docs/specs/dor-tool.md -> Reaping): the
// PTY core's spawn, the shipped shell integration, and a real Tool process. The
// renderer half — when to stop, which payload counts, and handing it back in
// the page's first URL — is pinned by lib/src/components/wall/tool-reaper.test.ts
// and use-tool-serving.test.tsx; this pins what only a real shell shows: the
// Tool channel's names reaching the Tool from the host's control socket, Ctrl+C
// reaching it through the line discipline, its payload taken before the prompt
// returns, and a Tool with no page restarting from its arguments, since
// nothing but a page load hands a state back.
// CommonJS to match its siblings.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync, existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { create } = require('./pty-core');
const { createDorControlServer } = require('./dor-control-server');

function findShell(name) {
  if (process.platform === 'win32') return null;
  const which = spawnSync('which', [name], { encoding: 'utf8' });
  const resolved = which.status === 0 ? which.stdout.split('\n')[0].trim() : '';
  return resolved && existsSync(resolved) ? resolved : [`/bin/${name}`, `/usr/bin/${name}`].find((p) => existsSync(p)) ?? null;
}
const BASH = findShell('bash');
const ZSH = findShell('zsh');

// The Tool, which serves no page: declares itself safe to stop, prints that it
// started, and on Ctrl+C sends its state, the stops its own run has seen, and
// exits once the host took it.
const SCAFFOLD = pathToFileURL(path.join(__dirname, '../../dor-tools/scaffold/dist/server.js')).href;
const TOOL = `
import { toolHost } from ${JSON.stringify(SCAFFOLD)};
const host = toolHost();
const state = { stops: 0 };
// The handler goes in before STARTED: the test sends Ctrl+C as soon as it reads it.
process.on('SIGINT', async () => {
  state.stops += 1;
  await host.dehydrate(state);
  process.exit(0);
});
await host.serve({ dehydrate: true });
process.stdout.write('STARTED\\n');
setInterval(() => {}, 1000);
`;

// The host's end of the channel: the control server both hosts run, taking
// every Tool message, noting how much PTY output had arrived when it did.
function fakeHost(outputLength) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dormouse-host-'));
  const token = crypto.randomBytes(24).toString('hex');
  const messages = [];
  const server = createDorControlServer({
    socketPath: path.join(dir, 'h.sock'),
    token,
    send(event, data) {
      if (event !== 'dor:controlRequest' || data.method !== 'tool.message') return;
      messages.push({ ...data, at: outputLength() });
      server.respond({ requestId: data.requestId, ok: true });
    },
  });
  return {
    ready: server.ready,
    // What a host hands pty-core, which derives the Tool's names from it.
    env: { DORMOUSE_CONTROL_SOCKET: server.socketPath, DORMOUSE_CONTROL_TOKEN: token },
    messages,
    close: () => { server.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

function session(shell = BASH) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dormouse-reap-'));
  writeFileSync(path.join(home, 'tool.mjs'), TOOL);
  let output = '';
  const host = fakeHost(() => output.length);
  const waiters = new Set();
  let onExit = null;
  const mgr = create((event, data) => {
    if (data.id !== 'tool') return;
    if (event === 'exit') onExit?.();
    if (event !== 'data') return;
    output += data.data;
    for (const waiter of waiters) waiter();
  }, require('node-pty'));
  /** Resolves once `predicate(output since mark)` holds. */
  const waitFor = (mark, predicate, what) => new Promise((resolve, reject) => {
    const check = () => {
      const seen = output.slice(mark);
      if (!predicate(seen)) return false;
      waiters.delete(check);
      clearTimeout(timer);
      resolve(seen);
      return true;
    };
    const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`no ${what}; tail: ${JSON.stringify(output.slice(-400))}`)); }, 15_000);
    waiters.add(check);
    check();
  });
  const prompts = (seen) => (seen.match(/\x1b\]633;A\x07[\s\S]*?\x1b\]633;B\x07/g) || []).length;
  return {
    home,
    mark: () => output.length,
    /** A fresh integrated shell under the Tool's id, as a rehydrate spawns it. */
    async spawn() {
      const mark = output.length;
      await host.ready;
      mgr.spawn('tool', {
        shell, args: ['-i'], cwd: home,
        // A bare home: the developer's profile stays out of the shell.
        env: { HOME: home, PATH: process.env.PATH, TERM: 'xterm-256color', skip_global_compinit: '1', ...host.env },
      });
      await waitFor(mark, (seen) => prompts(seen) >= 1, 'first prompt');
    },
    /** Type the Tool's command and wait for it to start. */
    async run() {
      const mark = output.length;
      mgr.write('tool', `node tool.mjs\r`);
      await waitFor(mark, (s) => /STARTED\r?\n/.test(s), 'Tool start');
    },
    /** Every message the host took, as `params`, with the Session each named. */
    messages: () => host.messages.map(({ surfaceId, method, params }) => ({ surfaceId, method, params })),
    /** Ctrl+C, the graceful-stop signal; the state the Tool sent, once the
     *  prompt is back, and whether the host had it before that prompt. */
    async stop() {
      const mark = output.length;
      const before = host.messages.length;
      mgr.write('tool', '\x03');
      await waitFor(mark, (s) => prompts(s) >= 1, 'prompt after Ctrl+C');
      const sent = host.messages.slice(before).find((message) => message.params.verb === 'dehydrate');
      return sent && { state: sent.params.state, beforePrompt: prompts(output.slice(mark, sent.at)) === 0 };
    },
    /** Kill the shell and wait for it to exit: a dying shell writes its
     *  history into the bare home. A SIGHUP that lands as bash redraws its
     *  prompt is occasionally lost, so the wait is bounded; the shell left
     *  alive holds the test process open, which package.json's
     *  `--test-force-exit` ends. */
    async kill() {
      if (!mgr.hasPty('tool')) return;
      let timer;
      const exited = new Promise((resolve) => { onExit = resolve; timer = setTimeout(resolve, 3_000); });
      mgr.kill('tool');
      await exited;
      clearTimeout(timer);
      onExit = null;
    },
    async close() {
      await this.kill();
      host.close();
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

for (const [name, shell] of [['bash', BASH], ['zsh', ZSH]]) test(`${name}: a Tool with no page stops on Ctrl+C with its payload, and its rehydrate starts from its args`, { skip: !shell && `needs ${name}`, timeout: 60_000 }, async () => {
  const s = session(shell);
  try {
    await s.spawn();
    await s.run();
    assert.deepEqual(await s.stop(), { state: { stops: 1 }, beforePrompt: true });
    const [serve] = s.messages();
    assert.deepEqual({ ...serve, params: { ...serve.params, run: 'run' } }, { surfaceId: 'tool', method: 'tool.message', params: { v: 1, run: 'run', verb: 'serve', dehydrate: true } });
    await s.kill();

    // The rehydrate: a fresh shell, the same command, and no state handed back.
    await s.spawn();
    await s.run();
    assert.deepEqual(await s.stop(), { state: { stops: 1 }, beforePrompt: true });
  } finally {
    await s.close();
  }
});
