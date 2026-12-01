import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, win32 } from 'node:path';
import { promisify } from 'node:util';

function runnable(file: string): boolean {
  try { accessSync(file, constants.X_OK); return statSync(file).isFile(); } catch { return false; }
}

/** How `rehydrateFromDor` runs `dor tool --rehydrate`, or null where it cannot.
 * On Windows, as the `dor` launcher does: the Node and script the env names, by
 * their absolute paths, never a bare name, which Windows looks up in the
 * working directory first; `ELECTRON_RUN_AS_NODE` makes VS Code's Electron run
 * as Node. Elsewhere, the `dor` launcher on `PATH`, which also translates
 * paths under WSL, found only in an absolute `PATH` directory: a relative or
 * empty entry is the working directory, where an opened folder could plant one. */
export function rehydrateCommand(env: NodeJS.ProcessEnv, windows: boolean): { file: string; args: string[]; env: NodeJS.ProcessEnv } | null {
  const args = ['tool', '--rehydrate'];
  if (!windows) {
    const file = (env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'dor')).find(runnable);
    return file ? { file, args, env } : null;
  }
  const { DORMOUSE_NODE: node, DORMOUSE_CLI_JS: cli } = env;
  if (!node || !cli || !win32.isAbsolute(node)) return null;
  return { file: node, args: [cli, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
}

/** What `dor tool --rehydrate` prints: how a Tool run outside a `dor` entry
 * asks. None without a `dor`, or on any failure. */
export async function rehydrateFromDor(): Promise<string | null> {
  const command = rehydrateCommand(process.env, process.platform === 'win32');
  if (!command) return null;
  try {
    const { stdout } = await promisify(execFile)(command.file, command.args, { env: command.env, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 });
    return stdout;
  } catch { return null; }
}
