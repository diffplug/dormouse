// A reap and rehydrate on a real PTY (docs/specs/dor-tool.md -> Reaping): the
// PTY core's spawn, the shipped shell integration, and a real Tool process. The
// renderer half — when to stop, which payload counts, and handing it back in
// the page's first URL — is pinned by lib/src/components/wall/tool-reaper.test.ts
// and use-tool-serving.test.tsx; this pins what only a real shell shows: Ctrl+C
// reaching a Tool through the line discipline, its payload written before the
// prompt returns, and a Tool with no page restarting from its arguments, since
// nothing but a page load hands a state back.
// CommonJS to match its siblings.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync, existsSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { create } = require('./pty-core');

function findShell(name) {
  if (process.platform === 'win32') return null;
  const which = spawnSync('which', [name], { encoding: 'utf8' });
  const resolved = which.status === 0 ? which.stdout.split('\n')[0].trim() : '';
  return resolved && existsSync(resolved) ? resolved : [`/bin/${name}`, `/usr/bin/${name}`].find((p) => existsSync(p)) ?? null;
}
const BASH = findShell('bash');
const ZSH = findShell('zsh');

// The Tool, which serves no page: declares itself safe to stop, prints that it
// started, and on Ctrl+C tells its state, the stops its own run has seen. It
// tells the host on its terminal, under its run's key, as a Tool must.
const TOOL = `
const tty = require('node:fs').openSync('/dev/tty', 'w');
const tell = (body) => require('node:fs').writeSync(tty, '\\x1b]367;' + body + ';' + process.env.DOR_TOOL_KEY + '\\x1b\\\\');
const state = { stops: 0 };
// The handler goes in before STARTED: the test sends Ctrl+C as soon as it reads it.
process.on('SIGINT', () => {
  state.stops += 1;
  tell('dehydrate;' + JSON.stringify({ v: 1, state }));
  process.exit(0);
});
tell('serve;{"dehydrate":true,"v":1}');
process.stdout.write('STARTED\\n');
setInterval(() => {}, 1000);
`;
const KEY = 'Kx7_-Kx7_-Kx7_-Kx7_-Kx';

function session(shell = BASH) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dormouse-reap-'));
  writeFileSync(path.join(home, 'tool.js'), TOOL);
  let output = '';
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
      mgr.spawn('tool', {
        shell, args: ['-i'], cwd: home,
        // A bare home: the developer's profile stays out of the shell.
        env: { HOME: home, PATH: process.env.PATH, TERM: 'xterm-256color', skip_global_compinit: '1' },
      });
      await waitFor(mark, (seen) => prompts(seen) >= 1, 'first prompt');
    },
    /** Type the Tool's command and wait for it to start. */
    async run() {
      const mark = output.length;
      mgr.write('tool', `DOR_TOOL_KEY=${KEY} node tool.js\r`);
      await waitFor(mark, (s) => /STARTED\r?\n/.test(s), 'Tool start');
    },
    /** Ctrl+C, the graceful-stop signal; the payload the Tool left, once the prompt is back. */
    async stop() {
      const mark = output.length;
      mgr.write('tool', '\x03');
      const seen = await waitFor(mark, (s) => prompts(s) >= 1, 'prompt after Ctrl+C');
      return new RegExp(`\x1b\\]367;dehydrate;([^\x1b]*);${KEY}\x1b\\\\`).exec(seen)?.[1] ?? null;
    },
    /** Kill the shell and wait for it to exit: a dying shell writes its
     *  history into the bare home. A SIGHUP that lands as bash redraws its
     *  prompt is occasionally lost, so the wait is bounded; the shell left
     *  alive holds the test process open, which package.json's
     *  `--test-force-exit` ends. */
    async kill() {
      if (mgr.shellOf('tool') === undefined) return;
      let timer;
      const exited = new Promise((resolve) => { onExit = resolve; timer = setTimeout(resolve, 3_000); });
      mgr.kill('tool');
      await exited;
      clearTimeout(timer);
      onExit = null;
    },
    async close() {
      await this.kill();
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}

for (const [name, shell] of [['bash', BASH], ['zsh', ZSH]]) test(`${name}: a Tool with no page stops on Ctrl+C with its payload, and its rehydrate starts from its args`, { skip: !shell && `needs ${name}`, timeout: 60_000 }, async () => {
  const s = session(shell);
  try {
    await s.spawn();
    await s.run();
    assert.equal(await s.stop(), JSON.stringify({ v: 1, state: { stops: 1 } }));
    await s.kill();

    // The rehydrate: a fresh shell, the same command, and no state handed back.
    await s.spawn();
    await s.run();
    assert.equal(await s.stop(), JSON.stringify({ v: 1, state: { stops: 1 } }));
  } finally {
    await s.close();
  }
});
