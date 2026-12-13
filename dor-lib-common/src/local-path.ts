/**
 * Resolving a path someone else named without following links to a share.
 *
 * `realpath` cannot do this: it reaches each link's target while resolving it
 * (the native one opens it, the JS one `stat`s it), so a local symlink or
 * junction to `\\host\share` would reach that host, which on Windows can offer
 * it the user's credentials, before its result could be checked. This
 * resolves one component at a time with `lstat` and `readlink`, which never
 * follow a link, and refuses a share or device path, as the input or as a
 * link's target, before anything follows it.
 */
import { lstatSync, readlinkSync, realpathSync, type Stats } from 'node:fs';
import { lstat, readlink, realpath } from 'node:fs/promises';
import nodePath from 'node:path';
import { isUncOrDevicePath } from './browser-providers.js';

/** Links followed before giving up, as `ELOOP` does. */
const MAX_LINKS = 40;

/** The filesystem calls resolution makes; a test seam. */
export interface LocalPathFs {
  lstat(path: string): Promise<Stats>;
  readlink(path: string): Promise<string>;
  /** Run only on a path with no link left on it, for its stored spelling. */
  realpath?(path: string): Promise<string>;
}

export type LocalPathModule = Pick<typeof nodePath, 'dirname' | 'isAbsolute' | 'join' | 'parse' | 'resolve' | 'sep'>;

export interface LocalPathOptions {
  fs?: LocalPathFs;
  /** `path.win32` lets a test resolve with Windows semantics anywhere. */
  path?: LocalPathModule;
}

/** An existing path, link-free, and its own `lstat`. */
export interface LocalPath {
  path: string;
  stats: Stats;
}

/** Carries no path, which may hold controls. */
export class NonLocalPathError extends Error {
  readonly code = 'ENONLOCAL';
  constructor() {
    super('not a path on this machine');
  }
}

const NODE_FS: LocalPathFs = { lstat, readlink, realpath };

/** One filesystem call the walk asks its driver for, answered with its result:
 *  `realpath` with the walked path itself when it fails or there is none. */
type WalkStep = ['lstat' | 'readlink' | 'realpath', string];

/** The resolution, written once for the async and sync drivers below. */
function* walkLocal(input: string, path: LocalPathModule): Generator<WalkStep, LocalPath, unknown> {
  if (!path.isAbsolute(input) || isUncOrDevicePath(input)) throw new NonLocalPathError();
  // The input's own `..` is resolved lexically first, as `realpath` does.
  const start = path.resolve(input);
  if (isUncOrDevicePath(start)) throw new NonLocalPathError();
  const startRoot = path.parse(start).root;
  let current = startRoot;
  let pending = components(start.slice(current.length), path.sep);
  let stats: Stats | undefined;
  let links = 0;
  while (pending.length > 0) {
    const name = pending.shift()!;
    if (name === '..') {
      // A link target's `..`, after the links before it: `current` is link-free.
      current = path.dirname(current);
      stats = undefined;
      continue;
    }
    const next = path.join(current, name);
    const entry = (yield ['lstat', next]) as Stats;
    if (!entry.isSymbolicLink()) {
      current = next;
      stats = entry;
      continue;
    }
    if (++links > MAX_LINKS) throw Object.assign(new Error('too many symbolic links'), { code: 'ELOOP' });
    const target = (yield ['readlink', next]) as string;
    if (isUncOrDevicePath(target)) throw new NonLocalPathError();
    // Even lstat on another drive can reach a mapped share. Resolve only
    // the root, keeping the target's `..` for the walk. A drive-relative
    // target such as Z:dir would depend on that drive's working directory.
    const root = path.parse(target).root;
    if (root) {
      if (!path.isAbsolute(target) || path.resolve(startRoot, root).toLowerCase() !== startRoot.toLowerCase()) throw new NonLocalPathError();
      current = startRoot;
    }
    pending = [...components(target.slice(root.length), path.sep), ...pending];
    stats = undefined;
  }
  stats ??= (yield ['lstat', current]) as Stats;
  // Native realpath supplies stored case and long names, and can reveal
  // that the input drive itself maps to a share.
  const stored = (yield ['realpath', current]) as string;
  if (isUncOrDevicePath(stored)) throw new NonLocalPathError();
  return { path: stored, stats };
}

/**
 * The canonical, link-free spelling of the existing absolute `input`.
 * Rejects share and device paths and cross-drive links with
 * `NonLocalPathError`, and missing components as `lstat` does.
 * The input drive itself is accessed before its mapping is known.
 */
export async function localRealpath(input: string, { fs = NODE_FS, path = nodePath }: LocalPathOptions = {}): Promise<LocalPath> {
  const walk = walkLocal(input, path);
  for (let step = walk.next(); ; ) {
    if (step.done) return step.value;
    const [call, target] = step.value;
    step = walk.next(call === 'lstat' ? await fs.lstat(target)
      : call === 'readlink' ? await fs.readlink(target)
        : fs.realpath ? await fs.realpath(target).catch(() => target) : target);
  }
}

/** `localRealpath` for a synchronous caller, on this machine's filesystem. */
export function localRealpathSync(input: string): LocalPath {
  const walk = walkLocal(input, nodePath);
  for (let step = walk.next(); ; ) {
    if (step.done) return step.value;
    const [call, target] = step.value;
    step = walk.next(call === 'lstat' ? lstatSync(target) : call === 'readlink' ? readlinkSync(target) : realpathOr(target));
  }
}

function realpathOr(target: string): string {
  try { return realpathSync.native(target); } catch { return target; }
}

/** `localRealpath`, or null where nothing exists; a refusal still rejects. */
export async function localRealpathIfExists(input: string, options?: LocalPathOptions): Promise<LocalPath | null> {
  try {
    return await localRealpath(input, options);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/** The canonical path of an existing local directory, or null: the terminal
 *  context directory actions and Workspace auto-naming take it from a
 *  terminal-reported cwd, which any program names. */
export async function canonicalLocalDirectory(input: unknown, options?: LocalPathOptions): Promise<string | null> {
  if (typeof input !== 'string') return null;
  try {
    const local = await localRealpath(input, options);
    return local.stats.isDirectory() ? local.path : null;
  } catch {
    return null;
  }
}

/** `rest`'s names, `..` kept; Windows also takes `/` as a separator. */
function components(rest: string, sep: string): string[] {
  return rest.split(sep === '\\' ? /[\\/]/ : sep).filter(name => name !== '' && name !== '.');
}
