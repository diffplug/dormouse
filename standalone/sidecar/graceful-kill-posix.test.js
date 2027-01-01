const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { create } = require('./pty-core');

// The POSIX graceful stop on a real interactive bash under the pinned node-pty
// (docs/specs/transport.md -> Graceful shutdown): the hangup ends a shell at
// once, and a shell that ignores it is killed at the deadline.
const BASH = process.platform === 'win32' ? null
  : ['/bin/bash', '/usr/bin/bash'].find((candidate) => existsSync(candidate)) ?? null;

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const children = (pid) => {
  const found = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
  return found.stdout.split('\n').filter(Boolean).map(Number);
};
const until = async (predicate, what, ms = 10_000) => {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

/** An integrated interactive bash in a bare home, typing `line` once it is up;
 *  answers its pid. It, and each pid passed to `leaves`, is killed after the test. */
async function shell(t, line) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'dormouse-graceful-'));
  const events = [];
  let output = '';
  const mgr = create((event, data) => {
    events.push({ event, data });
    if (event === 'data') output += data.data;
  }, require('node-pty'));
  const pids = [];
  t.after(() => {
    for (const pid of pids) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    }
    mgr.killAll();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  mgr.spawn('sh', {
    shell: BASH, args: ['-i'], cwd: home,
    env: { HOME: home, PATH: process.env.PATH, TERM: 'xterm-256color' },
  });
  mgr.write('sh', `echo PID=$$; ${line}\r`);
  await until(() => /PID=(\d+)\r?\n/.test(output), 'the shell to print its pid');
  const pid = Number(/PID=(\d+)\r?\n/.exec(output)[1]);
  pids.push(pid);
  const stop = (timeout) => new Promise((resolve) => {
    const started = Date.now();
    const length = events.length;
    const check = setInterval(() => {
      if (!events.slice(length).some(({ event }) => event === 'gracefulKillDone')) return;
      clearInterval(check);
      resolve(Date.now() - started);
    }, 10);
    mgr.gracefulKill(['sh'], timeout, 'r');
  });
  // The prompt drawn after `line` returned: the shell is back in its reader,
  // where a hangup ends it. One sent while bash is still between the command
  // and that prompt is sometimes not acted on (bash 5.2 on Linux), which is
  // the deadline's job to cover and not what a test of the ordinary stop means.
  // `633;B` closes `PS1`, the last thing written before the reader starts;
  // `633;A` comes earlier, from inside `PROMPT_COMMAND`.
  const idle = () => until(() => /PID=\d+\r?\n[\s\S]*\x1b\]633;B/.test(output), 'the prompt after the command');
  return { mgr, events, pid, stop, idle, leaves: (more) => pids.push(...more) };
}

test('a graceful stop ends an interactive shell at once, not at the deadline', {
  skip: !BASH, timeout: 15_000,
}, async (t) => {
  const { mgr, events, pid, stop, idle } = await shell(t, 'true');
  await idle();
  const stopped = stop(2_000);
  // Readline waits in a pselect that blocks no signals, so a hangup landing
  // after its last signal check and before that wait is held until input
  // arrives. A keypress wakes it; the deadline covers that window in use.
  const nudge = setTimeout(() => { if (alive(pid)) mgr.write('sh', ' '); }, 250);
  const waited = await stopped;
  clearTimeout(nudge);
  const exit = events.find(({ event, data }) => event === 'exit' && data.id === 'sh');
  assert.ok(exit, 'the shell exits');
  assert.notEqual(exit.data.signal, os.constants.signals.SIGKILL, 'the hangup, not the deadline, ended it');
  assert.equal(mgr.shellOf('sh'), undefined);
  assert.ok(waited < 1_000, `acknowledged after ${waited} ms`);
  assert.equal(alive(pid), false);
});

test('a graceful stop kills a shell that ignores the hangup once the deadline passes', {
  skip: !BASH, timeout: 15_000,
}, async (t) => {
  const { mgr, events, pid, stop, leaves } = await shell(t, "trap '' HUP; sleep 600");
  await until(() => children(pid).length > 0, 'the foreground sleep');
  // The sleep inherits the ignored hangup and outlives its shell.
  leaves(children(pid));
  // The acknowledgement follows the killed shell's exit: on macOS the exit
  // comes 1 to 2 ms after the SIGKILL; on Linux the sleep still holds the PTY's
  // slave, so node-pty reports it only when its 200 ms fallback closes the
  // master (211 ms measured), within the stop's 500 ms wait for it.
  await stop(300);
  assert.ok(events.some(({ event, data }) => event === 'exit' && data.id === 'sh'), 'its exit reaches the host');
  assert.equal(mgr.shellOf('sh'), undefined);
  assert.equal(alive(pid), false);
});
