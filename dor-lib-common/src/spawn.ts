/// <reference path="./cross-spawn.d.ts" />
import spawn from 'cross-spawn';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import path from 'node:path';
import { isUncOrDevicePath } from './browser-providers.js';
import { cmdShimTarget } from './cmd-shim.js';
import { envValue } from './resolve-binary.js';

export interface SpawnCaptureSuccess {
  readonly ok: true;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface SpawnCaptureFailure {
  readonly ok: false;
  /** Spawn-level failure — the process never ran (e.g. ENOENT). */
  readonly error: { readonly code?: string; readonly message: string };
}

export type SpawnCaptureResult = SpawnCaptureSuccess | SpawnCaptureFailure;

/** The `error.code` of a spawn that `timeoutMs` ended. */
export const SPAWN_TIMEOUT_CODE = 'ETIMEDOUT';

/**
 * How a timed-out child is ended, or null for a plain SIGKILL of the child.
 * Windows ends the whole tree: cross-spawn runs a `.cmd` shim through
 * `cmd.exe`, so the child is the shell and the real CLI is its descendant,
 * which killing the shell would leave running. `taskkill` is named by its
 * absolute path for the same reason every other spawn is (a bare name is
 * searched in the cwd first). Takes `isWindows` so both branches are testable
 * off Windows.
 */
export function treeKillCommand(
  pid: number,
  env: { readonly [key: string]: string | undefined },
  isWindows: boolean,
): { binary: string; args: string[] } | null {
  if (!isWindows) return null;
  return { binary: windowsSystemPath(env, 'System32', 'taskkill.exe'), args: ['/PID', String(pid), '/T', '/F'] };
}

/**
 * The absolute path of a program Windows ships, under `%SystemRoot%` read in
 * any case, as Windows reads its environment. Never a bare name, which Windows
 * looks up in the working directory before `PATH`.
 */
export function windowsSystemPath(env: { readonly [key: string]: string | undefined }, ...segments: string[]): string {
  return path.win32.join(envValue(env, 'SYSTEMROOT', true) || 'C:\\Windows', ...segments);
}

/**
 * `cmd.exe` by its absolute path: `ComSpec` when it is a drive path, else
 * under `%SystemRoot%`. Never the bare name, which Windows looks up in the
 * working directory before `PATH`.
 */
export function windowsCommandShell(env: { readonly [key: string]: string | undefined }): string {
  const comspec = envValue(env, 'COMSPEC', true);
  if (comspec && /^[A-Za-z]:[\\/]/.test(comspec)) return comspec;
  return windowsSystemPath(env, 'System32', 'cmd.exe');
}

/**
 * `start()` with `env.comspec` holding `windowsCommandShell` on Windows.
 * cross-spawn runs a `.cmd`/`.bat` through `process.env.comspec || 'cmd.exe'`,
 * read while `spawn` builds the command, so a host without an absolute
 * `ComSpec` would otherwise start `cmd.exe` by bare name in the child's cwd.
 * `process.env` ignores case there, so this is `ComSpec` itself.
 */
export function withCommandShell<T>(start: () => T, env: { [key: string]: string | undefined } = process.env, isWindows = process.platform === 'win32'): T {
  if (!isWindows) return start();
  const saved = env.comspec;
  const shell = windowsCommandShell(env);
  if (saved === shell) return start();
  env.comspec = shell;
  try {
    return start();
  } finally {
    if (saved === undefined) delete env.comspec;
    else env.comspec = saved;
  }
}

/**
 * cross-spawn's `spawn` under `withCommandShell`. cmd.exe cannot start in a UNC
 * cwd (a WSL caller's), so there a `.cmd` shim runs its own target instead.
 * Throws as `spawn` does on invalid argv.
 */
function spawnExternal(binary: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  const shim = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(binary) && isUncOrDevicePath(options.cwd?.toString() ?? process.cwd())
    ? cmdShimTarget(binary, options.env ?? process.env)
    : undefined;
  return withCommandShell(() => spawn(shim?.binary ?? binary, shim ? [...shim.args, ...args] : args, options));
}

/**
 * Run an external binary in the caller's terminal, its stdio the caller's, and
 * resolve its exit code. Never rejects: a binary that cannot start reports to
 * stderr and resolves 1.
 */
export function runInTerminal(binary: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const failed = (error: Error) => {
      process.stderr.write(`dor: ${binary}: ${error.message}\n`);
      resolve(1);
    };
    try {
      spawnExternal(binary, args, { stdio: 'inherit', env })
        .on('error', failed)
        .on('exit', (code) => resolve(code ?? 1));
    } catch (error) {
      failed(error as Error);
    }
  });
}

// Grace window for 'close' to win after 'exit' before we resolve anyway. Long
// enough that a normal command's stdio drains (its output is written before the
// process exits), short enough that the daemon-holds-the-pipe case (see below)
// doesn't feel like a hang.
const CLOSE_GRACE_MS = 250;

/**
 * Spawn an external binary and capture its stdout/stderr — the single home for
 * the hard-won Windows recipe `dor` and the agent-browser host both need.
 *
 *  - cross-spawn resolves PATHEXT and routes `.cmd`/`.bat` through cmd.exe; Node's
 *    own spawn ENOENTs on a bare name and (>=22) EINVALs on a `.cmd` by full path.
 *  - windowsHide stops a console window flashing and stealing focus per spawn.
 *  - resolve on 'exit' (not 'close') with a grace + an exit-time output snapshot:
 *    `agent-browser open` leaves a daemon that on Windows inherits our stdio
 *    pipes, so 'close' never fires (waiting on it alone hangs forever) and the
 *    daemon's post-exit scribbles would otherwise leak into the captured output.
 *
 * Never throws: a spawn-level failure resolves as `{ ok: false, error }`.
 *
 * `timeoutMs` bounds the whole call: past it the child is killed (its tree on
 * Windows, `treeKillCommand`) and the call resolves `{ ok: false }` with
 * `SPAWN_TIMEOUT_CODE`, without waiting for the kill. Past `maxOutputBytes` of
 * combined stdout/stderr it is killed the same way and resolves `{ ok: false }`
 * with `ENOBUFS` and none of the output, which may hold secrets. An aborted
 * `signal` kills it the same way and resolves `{ ok: false }` with `ABORT_ERR`.
 *
 * `input` is written to the child's stdin, which is then closed; without it
 * stdin is ignored unless `stdin: inherit` forwards the caller's stream.
 *
 * Explicit cmd.exe /s /c callers must set windowsVerbatimArguments: Node's
 * default MSVCRT escaping inserts backslashes that cmd.exe does not decode.
 */
export function spawnAndCapture(
  binary: string,
  args: readonly string[],
  options: { cwd?: string; timeoutMs?: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv; maxOutputBytes?: number; windowsVerbatimArguments?: boolean; input?: string; stdin?: 'inherit' } = {},
): Promise<SpawnCaptureResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawnExternal(binary, args, { stdio: [options.input === undefined ? (options.stdin ?? 'ignore') : 'pipe', 'pipe', 'pipe'], windowsHide: true, cwd: options.cwd, env: options.env, windowsVerbatimArguments: options.windowsVerbatimArguments });
    } catch (error) {
      // Invalid argv (for example a NUL in an eval string) throws before a child
      // exists; preserve the same result contract as an asynchronous ENOENT.
      const cause = error as NodeJS.ErrnoException;
      resolve({ ok: false, error: { code: cause.code, message: cause.message } });
      return;
    }
    if (options.input !== undefined) {
      // A child that exits without reading all its input fails our write with
      // EPIPE; its exit status is the answer, and an unheard stream error would
      // throw out of this never-throwing call.
      child.stdin?.on('error', () => {});
      child.stdin?.end(options.input);
    }
    let stdout = '';
    let stderr = '';
    // Latch on the first terminal event so the error-vs-exit/close race can't
    // double-resolve; clearTimeout drops the grace timer once we've settled.
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    const settle = (apply: () => void): void => {
      if (settled) return;
      settled = true;
      if (graceTimer !== undefined) clearTimeout(graceTimer);
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      options.signal?.removeEventListener('abort', abort);
      // Capture is over. In the grace fallback a daemon still owns the write
      // ends: leaving our readers open retains both the caller's event loop and
      // the data listeners that keep accumulating ignored output.
      child.stdout?.destroy();
      child.stderr?.destroy();
      apply();
    };
    const killChild = () => {
      const killer = child.pid === undefined ? null : treeKillCommand(child.pid, options.env ?? process.env, process.platform === 'win32');
      if (!killer) {
        child.kill('SIGKILL');
        return;
      }
      const taskkill = spawn(killer.binary, killer.args, { stdio: 'ignore', windowsHide: true });
      // Best effort: a failed tree kill still leaves the shell to end.
      taskkill.on('error', () => child.kill('SIGKILL'));
    };
    function abort(): void {
      settle(() => resolve({ ok: false, error: { code: 'ABORT_ERR', message: `${binary} was aborted` } }));
      killChild();
    }
    if (options.signal?.aborted) abort();
    else options.signal?.addEventListener('abort', abort);
    // Decode across pipe chunks so a split UTF-8 sequence stays one character.
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    let outputBudget = options.maxOutputBytes;
    const capture = (chunk: string, stderrChunk: boolean) => {
      if (settled) return;
      if (outputBudget !== undefined && (outputBudget -= Buffer.byteLength(chunk)) < 0) {
        settle(() => resolve({ ok: false, error: { code: 'ENOBUFS', message: 'Child output exceeded the capture limit' } }));
        killChild();
      } else if (stderrChunk) stderr += chunk;
      else stdout += chunk;
    };
    child.stdout?.on('data', (chunk: string) => capture(chunk, false));
    child.stderr?.on('data', (chunk: string) => capture(chunk, true));
    child.on('error', (error: NodeJS.ErrnoException) =>
      settle(() => resolve({ ok: false, error: { code: error.code, message: error.message } })));
    const finish = (code: number | null, out: string, err: string): void =>
      settle(() => resolve({ ok: true, exitCode: code ?? 1, stdout: out, stderr: err }));
    // 'close' is the clean path (process exited and stdio drained). Fall back to
    // 'exit' for the daemon-holds-the-pipe case where 'close' never fires; the
    // grace lets 'close' win first so a normal command's full output flushes, and
    // the exit-time snapshot keeps post-exit daemon noise out of the result.
    if (options.timeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        settle(() => resolve({
          ok: false,
          error: { code: SPAWN_TIMEOUT_CODE, message: `${binary} did not finish within ${options.timeoutMs} ms` },
        }));
        killChild();
      }, Math.max(0, options.timeoutMs));
    }
    child.on('close', (code: number | null) => finish(code, stdout, stderr));
    child.on('exit', (code: number | null) => {
      const out = stdout;
      const err = stderr;
      graceTimer = setTimeout(() => finish(code, out, err), CLOSE_GRACE_MS);
    });
  });
}
