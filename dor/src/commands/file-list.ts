/**
 * The files `dor open` with no path offers (`docs/specs/dor-tool.md` ->
 * Choosing a file), streamed in batches so the picker never waits on a large
 * tree: git's view of `cwd` when it is in a work tree, otherwise a concurrent
 * walk that hands each work tree it reaches to git.
 */
import { lstatSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { UNTRUSTED_REPO_GIT_ARGS, localGitRepository, resolveBinaryPath, spawnAndCapture, untrustedGitEnv } from 'dor-lib-common';
import { localRealpathSync } from 'dor-lib-common/local-path';

const FILE_LIST_LIMIT = 200_000;
const GIT_TIMEOUT_MS = 15_000;
const WALK_CONCURRENCY = 16;
const SKIPPED_DIRECTORIES = new Set(['node_modules']);

export interface FileListOptions {
  /** Receives `/`-separated paths relative to `cwd`, batch by batch. */
  onFiles(paths: string[]): void;
  /** The home directory, whose macOS `Library` the walk skips. */
  home?: string;
  /** Stops the walk; files already found may still arrive from git runs in flight. */
  signal?: AbortSignal;
}

/** Resolves when the listing ends; `truncated` when the limit cut it short. */
export async function listFiles(cwd: string, { onFiles, home, signal }: FileListOptions): Promise<{ truncated: boolean }> {
  // PATH-resolved, never the bare name, which Windows also searches for in the
  // cwd (docs/specs/dor-cli.md -> "Spawning External Binaries").
  const git = resolveBinaryPath('git', process.env);
  let count = 0;
  let truncated = false;
  const emit = (paths: string[]) => {
    if (truncated || signal?.aborted || paths.length === 0) return;
    if (paths.length > FILE_LIST_LIMIT - count) {
      paths = paths.slice(0, FILE_LIST_LIMIT - count);
      truncated = true;
    }
    count += paths.length;
    onFiles(paths);
  };

  const own = git ? await gitFiles(git, cwd, signal) : null;
  if (own) {
    emit(own);
    return { truncated };
  }
  // macOS app data: most of a home tree, and reading inside it can raise the
  // system's prompts for access to other apps' data.
  const library = process.platform === 'darwin' && home ? join(home, 'Library') : undefined;
  const queue = [''];
  let head = 0;

  /** One directory: a work tree goes to git whole, else its files are listed
   *  and its directories queued, dot-entries and `node_modules` skipped. */
  const visit = async (directory: string) => {
    const absolute = join(cwd, directory);
    const entries = await readdir(absolute, { withFileTypes: true }).catch(() => []);
    // `.git` is a directory in a clone and a file in a worktree or submodule.
    const repo = git && directory && !signal?.aborted && entries.some(entry => entry.name === '.git') ? await gitFiles(git, absolute, signal) : null;
    if (repo) {
      emit(repo.map(path => `${directory}/${path}`));
      return;
    }
    entries.sort((a, b) => byPath(a.name, b.name));
    const files: string[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name) && join(cwd, path) !== library) queue.push(path);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        files.push(path);
      }
    }
    emit(files);
  };

  // Breadth-first with bounded concurrency, so shallow files come first.
  let active = 0;
  await new Promise<void>((resolve) => {
    const pump = () => {
      const stopped = truncated || signal?.aborted;
      while (!stopped && active < WALK_CONCURRENCY && head < queue.length) {
        active++;
        void visit(queue[head++]).finally(() => { active--; pump(); });
      }
      if (active === 0 && (stopped || head === queue.length)) resolve();
    };
    pump();
  });
  return { truncated };
}

/** Code-unit order, as git sorts its index. */
const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Tracked and untracked-but-not-ignored files under `cwd`, less deleted ones;
 *  dot-folders included. Null outside a work tree `localGitRepository` accepts. */
async function gitFiles(git: string, cwd: string, signal?: AbortSignal): Promise<string[] | null> {
  const repository = await localGitRepository(cwd);
  if (!repository) return null;
  const listed = await spawnAndCapture(git, [...UNTRUSTED_REPO_GIT_ARGS, 'ls-files', '-z', '-t', '--cached', '--others', '--deleted', '--exclude-standard'], {
    cwd, env: untrustedGitEnv(repository), timeoutMs: GIT_TIMEOUT_MS, signal, maxOutputBytes: 256 * 1024 * 1024,
  });
  if (!listed.ok || listed.exitCode !== 0) return null;
  // Each entry is `<tag> <path>`; a deleted file is listed again tagged `R`,
  // and an unmerged one once per stage. A skip-worktree file, tagged `S`, is
  // never reported deleted: a sparse checkout leaves it off disk, while one
  // skipped by `update-index --skip-worktree` stays. It asks whether anything
  // is at the path without following a link there or in a folder above it,
  // which in an untrusted repository may point at a network share.
  const folders = new Map<string, string | null>();
  const folder = (dir: string): string | null => {
    if (!folders.has(dir)) {
      const up = dirname(dir);
      let real: string | null = null;
      // A folder under a missing one is missing too, with no walk of its own.
      if (dir === '.' || up === '.' || folder(up) !== null) {
        try { real = localRealpathSync(join(cwd, dir)).path; } catch { /* missing or not local */ }
      }
      folders.set(dir, real);
    }
    return folders.get(dir)!;
  };
  const onDisk = (path: string) => {
    const dir = folder(dirname(path));
    try { return dir !== null && !!lstatSync(join(dir, basename(path))); } catch { return false; }
  };
  // A deleted record wins even when git also lists the path as cached.
  const files = new Set<string>();
  const gone = new Set<string>();
  for (const entry of listed.stdout.split('\0')) {
    if (!entry) continue;
    const path = entry.slice(2);
    if (entry.startsWith('R ') || (entry.startsWith('S ') && !onDisk(path))) gone.add(path);
    else files.add(path);
  }
  for (const path of gone) files.delete(path);
  return [...files].sort(byPath);
}
