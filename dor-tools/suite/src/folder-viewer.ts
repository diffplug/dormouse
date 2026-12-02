import type { Dirent } from 'node:fs';
import { lstat, opendir } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { dirname, join, relative, sep } from 'node:path';
import ignore from 'ignore';
import { dehydrateSequence, openSequence, readRehydrateParam, REHYDRATE_PARAM, validToolOpenPath } from '@dor-tools/api/osc';
import { byDisplayOrder, FOLDER_BODY_LIMIT, FOLDER_CSP, folderViewerPage } from './folder-viewer-page.js';
import { viewerAsset } from './viewer-assets.js';
import { readUpTo } from './editable-file.js';
import { announceTool, isInsideRoot, localRealpath, openRegularFile, readJsonBody, reply, resolveInside, startToolServer } from '@dor-tools/scaffold/server';
import { HttpError, pathSegments } from '@dor-tools/scaffold/shared';
import { viewerTitle } from './file-viewer-format.js';

/** Entries one listing returns. */
const ENTRY_LIMIT = 5000;
/** Names one listing reads to choose them: a bound on its memory. */
const READ_LIMIT = 100_000;
/** Bytes one `.gitignore` may hold to be read, and characters one pattern line. */
const GITIGNORE_LIMIT = 64 * 1024;
const PATTERN_LIMIT = 1024;
/** Directories searched upward for the repository's `.git`. */
const REPOSITORY_DEPTH = 32;
/** As `git init` sets `core.ignorecase` on these platforms' default filesystems. */
const IGNORECASE = process.platform === 'darwin' || process.platform === 'win32';

export type FolderEntryKind = 'dir' | 'file' | 'other';
export interface FolderEntry { name: string; kind: FolderEntryKind; ignored: boolean }
export type FolderOpenResult = { ok: true; status: string } | { ok: false; error: string };
/** Opens a canonical path inside the root: `preview` for select, pinned for activate. */
export type FolderOpen = (path: string, preview: boolean) => Promise<FolderOpenResult>;

/** The pattern lines of `dir`'s `.gitignore`, or none: only a regular file,
 * never through a link, within the bounds. */
async function gitignoreLines(dir: string): Promise<string[]> {
  const path = join(dir, '.gitignore');
  try {
    if (!(await lstat(path)).isFile()) return [];
    const file = await openRegularFile(path);
    try {
      const bytes = await readUpTo(file, GITIGNORE_LIMIT);
      return bytes.length > GITIGNORE_LIMIT ? [] : bytes.toString('utf8').split(/\r?\n/).filter(line => line.length <= PATTERN_LIMIT);
    } finally { await file.close(); }
  } catch { return []; }
}

/** The `entries` of the canonical `dir` that its `.gitignore` files ignore,
 * read afresh from the repository root (the nearest directory at or above
 * `dir` holding a `.git` entry, found by `lstat` alone, else `root`) down to
 * `dir`. Each file's patterns are relative to its own directory, and the
 * deepest file with a rule for a path decides it, as git's do; a path under an
 * ignored directory is ignored. Only a flag leaves here, never a path or
 * pattern. Any failure answers none: ignore state only dims entries. */
async function gitignored(root: string, dir: string, entries: { name: string; dir: boolean }[]): Promise<Set<string>> {
  try {
    let base = root;
    for (let up = dir, depth = 0; depth < REPOSITORY_DEPTH; depth++, up = dirname(up)) {
      if (await lstat(join(up, '.git')).then(() => true, () => false)) { base = up; break; }
      if (dirname(up) === up) break;
    }
    const steps = relative(base, dir).split(sep).filter(Boolean);
    // levels[i] holds the rules of the directory `steps.slice(0, i)` names.
    const levels = await Promise.all(Array.from({ length: steps.length + 1 }, async (_, i) =>
      ignore({ ignorecase: IGNORECASE }).add(await gitignoreLines(join(base, ...steps.slice(0, i))))));
    const ignored = (segments: string[], isDir: boolean): boolean => {
      for (let i = segments.length - 1; i >= 0; i--) {
        const result = levels[i].test(segments.slice(i).join('/') + (isDir ? '/' : ''));
        if (result.ignored || result.unignored) return result.ignored;
      }
      return false;
    };
    if (steps.some((_, i) => ignored(steps.slice(0, i + 1), true))) return new Set(entries.map(entry => entry.name));
    return new Set(entries.filter(entry => ignored([...steps, entry.name], entry.dir)).map(entry => entry.name));
  } catch { return new Set(); }
}

/** What the page shows beyond the folder itself: the dehydrate payload this
 * viewer restores from (docs/specs/dor-tool.md -> Reaping). Paths are the
 * page's own, relative to the root; one a listing no longer has is skipped. */
export interface FolderViewState { expanded: string[]; selected: string | null; showIgnored: boolean }

/** Expanded directories one state keeps. */
const VIEW_EXPANDED_LIMIT = 256;
const VIEW_PATH_LIMIT = 1024;

const viewPath = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= VIEW_PATH_LIMIT && pathSegments(value, { strict: true }) !== null;

/** A page-reported or restored view state, or null: only relative paths survive. */
export function readFolderViewState(value: unknown): FolderViewState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return {
    expanded: Array.isArray(record.expanded) ? record.expanded.filter(viewPath).slice(0, VIEW_EXPANDED_LIMIT) : [],
    selected: viewPath(record.selected) ? record.selected : null,
    showIgnored: record.showIgnored !== false,
  };
}

/** The view state as a `dehydrate` sequence, dropping the last expansions
 * until it fits the host's bound: fidelity, never correctness. */
export function folderDehydrateSequence(state: FolderViewState): string {
  for (let keep = state.expanded.length; ; keep = Math.floor(keep / 2)) {
    try {
      return dehydrateSequence({ ...state, expanded: state.expanded.slice(0, keep) });
    } catch (error) {
      if (!(error instanceof RangeError) || keep === 0) throw error;
    }
  }
}

/** One Tool process lists one canonical root, a directory at a time, and never
 * serves file contents, only its page and the shipped tooltip (`assets/`):
 * select and activate hand a path to `open`. Its view starts from the state
 * the host handed its page's first request, and follows what the page reports. */
export async function startFolderViewer(
  input: string,
  { open }: { open: FolderOpen },
): Promise<{ port: number; path: string; root: string; viewState(): FolderViewState | null; close(): Promise<void> }> {
  let view: FolderViewState | null = null;
  /** Whether the page has been asked for: only its first request carries what the host handed this run. */
  let served = false;
  const { path: root, stats } = await localRealpath(input);
  if (!stats.isDirectory()) throw new Error('not a directory');
  const page = folderViewerPage(root);

  /** The canonical path the page-supplied POSIX path `rel` names: it must
   * exist, and be the root or inside it. Every path here resolves through
   * `localRealpath`, which refuses a link to a share or device path before
   * following it. */
  async function existingInside(rel: string): Promise<string> {
    const parts = rel === '' ? [] : pathSegments(rel, { strict: true });
    const path = parts && resolveInside(root, parts);
    if (!path) throw new HttpError(403, 'invalid path');
    let canonical: string;
    try { canonical = (await localRealpath(path)).path; } catch { throw new HttpError(404, 'no such entry'); }
    if (!isInsideRoot(root, canonical)) throw new HttpError(403, 'outside the folder');
    return canonical;
  }

  /** Follows a symlink for its kind, except one whose target leaves the root. */
  async function kindOf(dir: string, entry: Dirent): Promise<FolderEntryKind> {
    if (entry.isDirectory()) return 'dir';
    if (entry.isFile()) return 'file';
    if (!entry.isSymbolicLink()) return 'other';
    try {
      const target = await localRealpath(join(dir, entry.name));
      if (!isInsideRoot(root, target.path)) return 'other';
      return target.stats.isDirectory() ? 'dir' : target.stats.isFile() ? 'file' : 'other';
    } catch { return 'other'; }
  }

  async function list(rel: string): Promise<{ entries: FolderEntry[]; truncated: boolean }> {
    const dir = await existingInside(rel);
    const handle = await opendir(dir, { bufferSize: 512 }).catch(() => { throw new HttpError(404, 'not a directory'); });
    const dirents: Dirent[] = [];
    let truncated = false;
    for await (const entry of handle) {
      if (dirents.length === READ_LIMIT) { truncated = true; break; }
      dirents.push(entry);
    }
    // Sorted before the cap, on the kind readdir knows without a stat (a
    // symlink counts as a file here), so a cut listing keeps its head.
    const kept = dirents.map(entry => ({ entry, dir: entry.isDirectory(), folded: entry.name.toLowerCase() })).sort(byDisplayOrder);
    if (kept.length > ENTRY_LIMIT) { kept.length = ENTRY_LIMIT; truncated = true; }
    // A symlink is no directory to a directory-only pattern, as to git.
    const [kinds, ignored] = await Promise.all([
      Promise.all(kept.map(item => kindOf(dir, item.entry))), gitignored(root, dir, kept.map(item => ({ name: item.entry.name, dir: item.dir }))),
    ]);
    const keyed = kept.map((item, i) => ({ ...item, dir: kinds[i] === 'dir', kind: kinds[i] })).sort(byDisplayOrder);
    // Inspect at most two real entries per hop: ignored/hidden siblings still
    // stop compaction. Never follow a symlink as a compacted child, and bound
    // both depth and concurrent directory handles for huge/generated trees.
    async function compact(name: string, kind: FolderEntryKind): Promise<string> {
      if (kind !== 'dir') return name;
      let path = join(dir, name);
      let display = name;
      for (let depth = 0; depth < 32; depth++) {
        try {
          if (!isInsideRoot(root, (await localRealpath(path)).path)) break;
          const children: Dirent[] = [];
          for await (const child of await opendir(path)) {
            children.push(child);
            if (children.length === 2) break;
          }
          if (children.length !== 1 || !children[0].isDirectory()) break;
          display += '/' + children[0].name;
          path = join(path, children[0].name);
        } catch { break; }
      }
      return display;
    }
    // Sixteen workers share the queue, so one deep chain never idles the rest.
    const entries: FolderEntry[] = new Array(keyed.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(16, keyed.length) }, async () => {
      for (let i = next++; i < keyed.length; i = next++) {
        const { entry, kind } = keyed[i];
        entries[i] = { name: await compact(entry.name, kind), kind, ignored: ignored.has(entry.name) };
      }
    }));
    return { entries, truncated };
  }

  async function requestedPath(req: IncomingMessage): Promise<string> {
    const path = (await readJsonBody(req, FOLDER_BODY_LIMIT) as { path?: unknown } | null)?.path;
    if (typeof path !== 'string' || !path) throw new HttpError(400);
    return path;
  }

  const viewer = await startToolServer({ csp: FOLDER_CSP, post: true, unavailable: 'Folder viewer unavailable',
    route: async (req, res, prefix) => {
      const url = new URL(req.url!, 'http://localhost');
      const name = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : undefined;
      if (req.method === 'POST' && name === 'state') {
        view = readFolderViewState(await readJsonBody(req, FOLDER_BODY_LIMIT)) ?? view;
        reply(res, 200, '{"ok":true}', 'application/json');
      } else if (req.method === 'POST') {
        if (name !== 'select' && name !== 'activate') throw new HttpError(404);
        const target = await existingInside(await requestedPath(req));
        reply(res, 200, JSON.stringify(await open(target, name === 'select')), 'application/json');
      } else if (name === 'state') {
        reply(res, 200, JSON.stringify(view), 'application/json');
      } else if (name === '') {
        if (!served) view = readFolderViewState(readRehydrateParam(url.searchParams.get(REHYDRATE_PARAM))?.state) ?? view;
        served = true;
        reply(res, 200, page, 'text/html; charset=utf-8');
      } else if (name === 'list') {
        reply(res, 200, JSON.stringify(await list(url.searchParams.get('dir') ?? '')), 'application/json');
      } else if (name?.startsWith('assets/')) {
        const asset = await viewerAsset(name.slice('assets/'.length));
        reply(res, 200, asset.bytes, asset.mime);
      } else {
        throw new HttpError(404);
      }
    },
  });
  return { port: viewer.port, path: viewer.prefix, root, viewState: () => view, close: viewer.close };
}

/** The `dor __view-folder <dir>` entry: starts the viewer, which outlives the
 * call, and returns its title and OSC 367 announcement for the caller to print.
 * Select and activate write OSC 367 `open` to this Tool's terminal, in the
 * order the page sends them; the host answers nothing, showing a failure in
 * the preview slot. It is safe to stop: on Ctrl+C it writes its view as a
 * `dehydrate` payload, and a rehydrated run reopens as it was from the
 * `rehydrate` parameter of its page's first request; anything else starts
 * collapsed. */
export async function runFolderViewer(dir: string): Promise<string> {
  const viewer = await startFolderViewer(dir, { open: oscOpen(text => process.stdout.write(text)) });
  return announceTool(viewer, viewerTitle(viewer.root), {
    dehydrate: () => {
      const view = viewer.viewState();
      // With no view reported, it says it kept nothing, so a navigation never waits.
      return view ? folderDehydrateSequence(view) : dehydrateSequence();
    },
  });
}

/** Writes each open as an OSC 367 `open`. A path the host would refuse (a
 * control character, a UNC root, over the length limit) answers an error the
 * page shows, rather than throwing into a 500. */
export function oscOpen(write: (text: string) => void): FolderOpen {
  return async (path, preview) => {
    let sequence: string;
    try {
      if (!validToolOpenPath(path)) throw new RangeError('invalid Tool open path');
      // The user picked this path in the listing.
      sequence = openSequence({ path, place: preview ? 'preview' : 'new', trusted: true });
    } catch {
      // A field can fit its own bound while JSON escaping exceeds the host's
      // serialized payload cap. Report that refusal to the page without a write.
      return { ok: false, error: `Cannot open ${JSON.stringify(path)} from a Tool` };
    }
    write(sequence);
    return { ok: true, status: 'sent' };
  };
}
