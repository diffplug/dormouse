/**
 * Resolve an external binary within the caller's absolute PATH entries so
 * callers spawn that absolute path rather than the bare name. Shared by `dor`
 * and the `lib` host; see docs/specs/dor-cli.md → "Spawning External Binaries".
 */
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import path from 'node:path';

/** The environment the walk reads: `PATH`, and `PATHEXT` on Windows. */
export interface BinaryEnv {
  readonly [key: string]: string | undefined;
}

/**
 * `env[name]` for an upper-case `name`, matched case-insensitively on Windows.
 * There `process.env` stores `PATH` as `Path` and ignores case, but a copy such
 * as `{ ...process.env, X }` keeps the stored spelling, so `copy.PATH` is
 * undefined.
 */
export function envValue(env: BinaryEnv, name: string, isWindows: boolean): string | undefined {
  if (!isWindows || env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

// Preserve npm's historical fallback order (which@2, also cross-spawn 8).
// cmd.exe orders .COM before .EXE and .BAT before .CMD.
const WINDOWS_BIN_EXTS = ['.EXE', '.CMD', '.BAT', '.COM'];

/**
 * Skip directories and non-executable files so an earlier PATH entry
 * cannot mask a working install. On Windows the extension determines
 * executability, so a regular file suffices here.
 */
export function isExecutableFile(candidate: string, isWindows: boolean): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (isWindows) return true;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether `candidate` is a directory that exists. */
export function isDirectory(candidate: string): boolean {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Keep the Windows extension order stable across cross-spawn versions.
 * An empty PATHEXT takes the fallback, and a dotted name is tried as-is
 * before appending extensions.
 */
export function binaryCandidateNames(binary: string, env: BinaryEnv, isWindows: boolean): string[] {
  if (!isWindows) return [binary];
  // A trailing separator in PATHEXT also tries the unsuffixed name.
  const exts = (envValue(env, 'PATHEXT', true) || WINDOWS_BIN_EXTS.join(';')).split(';');
  if (binary.includes('.')) exts.unshift('');
  return exts.map((ext) => `${binary}${ext}`);
}

/** Whether `binary` is a path (it names a directory) rather than a bare name. */
function isExplicitPath(binary: string): boolean {
  return binary.includes('/') || binary.includes('\\');
}

/** Whether `candidate` names the same file whatever the caller's cwd is. */
function isAbsolutePath(candidate: string, isWindows: boolean): boolean {
  return isWindows ? path.win32.isAbsolute(candidate) : path.posix.isAbsolute(candidate);
}

/**
 * The absolute path `binary` resolves to on `env.PATH`, or undefined when no
 * `PATH` directory holds it. An absolute explicit path comes back verbatim,
 * unchecked. Never a relative one: the caller spawns the answer from whatever
 * cwd it runs in, often the folder the user opened, so a relative explicit path
 * and every relative `PATH` entry (`.`, `bin`, `node_modules\.bin`) are skipped.
 */
export function resolveBinaryPath(binary: string, env: BinaryEnv, isWindows = process.platform === 'win32'): string | undefined {
  if (isExplicitPath(binary)) return isAbsolutePath(binary, isWindows) ? binary : undefined;
  const pathVar = envValue(env, 'PATH', isWindows);
  if (!pathVar) return undefined;
  const names = binaryCandidateNames(binary, env, isWindows);
  for (const entry of pathVar.split(isWindows ? ';' : ':')) {
    // Drop one pair of quotes around an entry, as cmd.exe does.
    const dir = isWindows && /^".*"$/.test(entry) ? entry.slice(1, -1) : entry;
    if (!dir || !isAbsolutePath(dir, isWindows)) continue;
    for (const name of names) {
      const candidate = `${dir}${isWindows ? '\\' : '/'}${name}`;
      if (isExecutableFile(candidate, isWindows)) return candidate;
    }
  }
  return undefined;
}

/**
 * Whether the binary can be proven absent without spawning it, given the path
 * `resolveBinaryPath` already produced for it. Every "not found" answer ends the
 * call here rather than at the spawn, because the spawn's own fallback is the
 * bare name and cross-spawn resolves that against the cwd first on Windows.
 */
export function browserBinaryIsMissing(
  binary: string, env: BinaryEnv, resolvedPath: string | undefined, isWindows = process.platform === 'win32',
): boolean {
  // Explicit path (e.g. a DORMOUSE_AGENT_BROWSER_BIN override): resolveBinaryPath
  // hands an absolute one back verbatim without touching disk, so check it (and
  // Windows launcher extensions) directly. A relative one it refused.
  if (isExplicitPath(binary)) {
    return resolvedPath === undefined || !existsCandidate(binary, isWindows);
  }
  // Bare name: resolvedPath is the PATH walk's result. With no PATH to search
  // there is nowhere the binary could legitimately be, and falling through to
  // the spawn would hand cross-spawn a bare name, which searches the
  // cwd first on Windows, the one thing spawning the resolved path exists to
  // prevent. So an absent PATH is "missing", not "ambiguous".
  if (!envValue(env, 'PATH', isWindows)) return true;
  return resolvedPath === undefined;
}

function existsCandidate(path: string, isWindows: boolean): boolean {
  if (existsSync(path)) return true;
  if (!isWindows) return false;
  return WINDOWS_BIN_EXTS.some((ext) => existsSync(`${path}${ext}`));
}
