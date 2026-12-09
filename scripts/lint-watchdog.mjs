/**
 * `node scripts/lint-watchdog.mjs <lint> <ms>`: run one lint for a self-test
 * (`runLint` in `scripts/lint-kit.mjs`), passing its output and exit status
 * through. A lint still running after `ms` has each of its threads' kernel
 * state written to stderr, is killed, and exits 124.
 *
 * The one stalled run that showed its output had printed its whole report and called
 * `process.exit` (#2047), so they hung in teardown. Which thread was waiting,
 * and on what, is what tells the candidates apart, and only the stuck process
 * can show it; this is its direct parent, so `/proc` lets it read the syscall.
 */

import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/** `timeout(1)`'s status; `runLint` reads it as this watchdog's kill. */
const WATCHDOG_EXIT = 124;

const [lint, ms] = process.argv.slice(2);
const child = spawn(process.execPath, [lint], { stdio: ['ignore', 'inherit', 'inherit'] });
let timedOut = false;

const timer = setTimeout(() => {
  timedOut = true;
  process.stderr.write(`\nlint-watchdog: still running after ${ms} ms; its threads (id, name, state, wchan, syscall):\n${threads(child.pid)}`);
  child.kill('SIGKILL');
}, Number(ms));

child.on('exit', (code, signal) => {
  clearTimeout(timer);
  process.exit(timedOut ? WATCHDOG_EXIT : (code ?? (signal ? 1 : 0)));
});

/** One line per thread: id, name, state, the kernel function it sleeps in, and its syscall. */
function threads(pid) {
  const proc = (path) => {
    try {
      return readFileSync(path, 'utf8').trim();
    } catch (error) {
      return `(${error.code})`;
    }
  };
  let tids;
  try {
    tids = readdirSync(`/proc/${pid}/task`);
  } catch (error) {
    return `  (no /proc/${pid}/task: ${error.code})\n`;
  }
  return tids
    .map((tid) => {
      const dir = `/proc/${pid}/task/${tid}`;
      // The state follows the parenthesized name, which may hold spaces.
      const state = proc(`${dir}/stat`).replace(/^.*\)\s+/, '').split(' ')[0];
      return `  ${tid} ${proc(`${dir}/comm`)} state=${state} wchan=${proc(`${dir}/wchan`)} syscall=${proc(`${dir}/syscall`)}\n`;
    })
    .join('');
}
