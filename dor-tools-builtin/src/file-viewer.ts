import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { localRealpath } from './local-path.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { promisify } from 'node:util';
import { DEHYDRATE_ENV, dehydrateSequence, openSequence, stateSequence, TOOL_SAVE_REQUEST, toolSaveReply, type ToolOpen } from 'dor-tools-lib/osc';
import { editableImageType, fileViewerFormat, type FileFormat } from './file-viewer-format.js';
import { announceViewer, contentType, HttpError, isInsideRoot, openRegularFile, pathSegments, readBody, readJsonBody, reply, startCapabilityViewer } from './viewer-server.js';
import { editorPages, HOST_SAVE_ROUTE } from './host-save.js';
import { EDITOR_CSP } from './editor-page.js';
import { editorKind, editorRoutes, imagesRoute, readReading, storePath, TEXT_BOUND, type Reading } from './editor-routes.js';
import { openImage } from './markdown-images.js';
import { readUpTo } from './editable-file.js';
import { editorStore } from './editor-store.js';
import { viewerAsset } from './viewer-assets.js';
import { IMAGE_CSP, isAbsoluteLocalPath } from './image-format.js';
import { EDITABILITY_HEAD, imageEditability } from './image-editability.js';

const ASSET_LIMIT = 256;
const CHUNK = 64 * 1024;
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'self'; base-uri 'self'; form-action 'none'";
type Resource = { file: FileHandle; mime: string };
/** A bound on the grant itself: fatal even when reached through an optional asset. */
class ViewerLimitError extends Error {}

async function textSize(file: FileHandle): Promise<number> {
  const { size } = await file.stat();
  if (size > TEXT_BOUND.limit) throw new ViewerLimitError('text preview exceeds 8 MiB; configure a Tool for this file');
  return size;
}

/** The first `EDITABILITY_HEAD` bytes of `file`, which is `size` long. */
async function head(file: FileHandle, size: number): Promise<Uint8Array> {
  const bytes = Buffer.allocUnsafe(Math.min(size, EDITABILITY_HEAD));
  const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
  return bytes.subarray(0, bytesRead);
}

async function readText(file: FileHandle): Promise<string> {
  const size = await textSize(file);
  const bytes = await readUpTo(file, size);
  if (bytes.length > size) throw new Error('file changed while preparing preview; open it again');
  return bytes.toString('utf8');
}

/** Static local dependencies only. No directory browsing, arbitrary fetch API,
 * or external URL loading. Relative CSS dependencies are followed recursively. */
function references(text: string, html: boolean): string[] {
  const refs: string[] = [];
  if (html) {
    for (const tag of text.matchAll(/<(?:img|script|link|source|video|audio|iframe|embed|object)\b[^>]*>/gi)) {
      for (const attr of tag[0].matchAll(/\b(?:src|href|poster|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
        refs.push(attr[1] ?? attr[2] ?? attr[3]);
      }
    }
  }
  for (const match of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|@import\s+["']([^"']+)["']/gi)) {
    refs.push(match[1] ?? match[2] ?? match[3] ?? match[4]);
  }
  return refs;
}

/** `resource`'s bytes, honoring one byte range and HEAD. */
async function stream(req: IncomingMessage, res: ServerResponse, resource: Resource): Promise<void> {
  const size = (await resource.file.stat()).size;
  let start = 0;
  let end = size - 1;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) { res.setHeader('Content-Range', `bytes */${size}`); throw new HttpError(416); }
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start < 0 || start >= size) {
      res.setHeader('Content-Range', `bytes */${size}`); throw new HttpError(416);
    }
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  res.writeHead(range ? 206 : 200, { 'Content-Type': resource.mime, 'Content-Length': Math.max(0, end - start + 1), 'Accept-Ranges': 'bytes' });
  if (req.method === 'HEAD' || size === 0) { res.end(); return; }
  // Positional reads let simultaneous range requests share a descriptor,
  // and a disconnected response must not destroy the grant's shared handle.
  // Each chunk is a fresh buffer because res.write queues it without copying.
  for (let offset = start; offset <= end && !res.destroyed;) {
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK, end - offset + 1));
    const { bytesRead } = await resource.file.read(chunk, 0, chunk.length, offset);
    if (!bytesRead) { res.destroy(); return; }
    offset += bytesRead;
    if (!res.write(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead)) && !res.destroyed) await new Promise<void>(done => {
      const complete = () => { res.off('drain', complete); res.off('close', complete); done(); };
      res.once('drain', complete);
      res.once('close', complete);
    });
  }
  res.end();
}

/** One Tool process owns one file grant and its file descriptors. Restarting
 * creates a fresh capability; only the file argument is persisted by Dormouse.
 *
 * `formatOf` is the handler's (`BuiltinHandler.format`): `builtin:code`'s
 * serves every textual format as source. */
export async function startFileViewer(input: string, { onDirty = () => {}, onOpen = () => {}, formatOf = fileViewerFormat, reading }: { onDirty?: (dirty: boolean) => void; onOpen?: (open: ToolOpen) => void; formatOf?: (path: string) => FileFormat | null; reading?: Reading } = {}): Promise<{ port: number; path: string; save?: string; target: string; editable: boolean; close(): Promise<void> }> {
  const { path: target } = await localRealpath(input);
  const format = formatOf(target);
  if (!format) throw new Error('unsupported file format; configure a user Tool association');
  // Source reaches Monaco as inert JSON; none of its references load.
  const inspectDependencies = !format.text;
  const root = dirname(target);
  const resources = new Map<string, Resource>();
  const scanned = new Set<string>();
  const closeFiles = async () => { await Promise.all([...resources.values()].map(r => r.file.close())); };

  async function register(path: string, required: boolean): Promise<Resource | undefined> {
    try {
      const route = `file/${relative(root, path).split(sep).join('/')}`;
      if (resources.has(route)) return resources.get(route);
      // Never `realpath`: a reference's link to a share would reach it first.
      const { path: canonical } = await localRealpath(path);
      if (!isInsideRoot(root, canonical)) return;
      if (resources.size >= ASSET_LIMIT) throw new ViewerLimitError('local preview exceeds 256 referenced files');
      // The opened file takes the handler's format: under `builtin:code` an
      // HTML or SVG source streams as text, never as markup on the editor origin.
      const type = path === target ? format : fileViewerFormat(canonical);
      if (!type) return;
      const file = await openRegularFile(canonical);
      const resource = { file, mime: type.mime };
      resources.set(route, resource); // the grant owns the descriptor from here
      const html = type.mime.startsWith('text/html');
      if (inspectDependencies && (html || type.mime.startsWith('text/css')) && !scanned.has(canonical)) {
        scanned.add(canonical);
        // Inspection is optional: large or changing HTML/CSS can still stream.
        const contents = await readText(file).catch(() => '');
        for (const ref of references(contents, html)) {
          if (!ref || ref.startsWith('/') || ref.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(ref) || ref.includes('\\')) continue;
          let local: string;
          try { local = decodeURIComponent(ref.split(/[?#]/, 1)[0]); } catch { continue; }
          const asset = resolve(dirname(path), local);
          if (!isInsideRoot(root, asset)) continue;
          await register(asset, false);
        }
      }
      return resource;
    } catch (error) {
      if (required || error instanceof ViewerLimitError) throw error;
      return; // A missing/broken relative asset stays unavailable; never broaden the grant.
    }
  }

  try {
    const main = await register(target, true);
    if (!main) throw new Error('not a supported regular file');
    // Fails oversized text before announcing; a PNG or JPEG the editor leaves
    // view-only streams (docs/specs/dor-tools-builtin.md -> Image editor).
    const size = format.text ? await textSize(main.file) : (await main.file.stat()).size;
    const kind = editorKind(format, editableImageType(target) ? imageEditability(size, await head(main.file, size)) : null);
    const editable = !!kind;
    const pages = editorPages(onDirty);
    const store = editorStore(root);
    const editor = kind && editorRoutes({ kind, file: storePath(target), name: basename(target), store, pages, reading,
      openLink: (link, disposition) => {
        // On POSIX a drive's `C:/…` is no absolute path, and must not resolve as a relative one.
        if (isAbsoluteLocalPath(link.path) && !isAbsolute(link.path)) throw new Error('Not a path on this computer.');
        const open = { path: link.path ? resolve(root, link.path) : target, preview: false, disposition, fragment: link.fragment };
        if (open.path === target && disposition === 'current' && link.fragment) return false;
        openSequence(open); // Bound and validate before handing even a test callback the request.
        onOpen(open);
        return true;
      },
    });
    const viewer = await startCapabilityViewer({ csp: editable ? EDITOR_CSP : CSP, post: editable, hostSave: editable, chunked: true, unavailable: 'File preview unavailable', release: closeFiles,
      route: async (req, res, prefix) => {
        let route: string;
        const url = new URL(req.url!, 'http://localhost');
        try { route = decodeURIComponent(url.pathname.slice(prefix.length)); }
        catch { throw new HttpError(400); }
        // A granted file's exact key cannot traverse, whatever its name holds.
        if (!resources.has(route) && !pathSegments(route)) throw new HttpError(403);
        // Exactly the path the guard admits without an Origin.
        if (req.method === 'POST' && req.url === `${prefix}${HOST_SAVE_ROUTE}`) {
          if ((await readJsonBody(req, 1024) as { v?: unknown } | null)?.v !== TOOL_SAVE_REQUEST.v) throw new HttpError(400);
          reply(res, 200, toolSaveReply(await pages.request()), 'application/json');
          return;
        }
        const closed = new AbortController();
        res.on('close', () => closed.abort());
        const answer = await editor?.({ method: req.method!, route, query: url.searchParams, contentType: contentType(req), body: bound => readBody(req, bound.limit, bound.message), closed: closed.signal });
        if (answer) {
          for (const [name, value] of Object.entries(answer.headers ?? {})) res.setHeader(name, value);
          reply(res, 200, answer.body, answer.type);
          return;
        }
        if (editable && route.startsWith('assets/')) {
          const asset = await viewerAsset(route.slice('assets/'.length));
          reply(res, 200, asset.bytes, asset.mime);
          return;
        }
        const resource = resources.get(route);
        if (resource) { await stream(req, res, resource); return; }
        const segments = await imagesRoute(kind, route, store);
        if (!segments) throw new HttpError(404);
        const image = await openImage(root, segments);
        try {
          res.setHeader('Content-Security-Policy', IMAGE_CSP);
          await stream(req, res, image);
        } finally { await image.file.close(); }
      },
    });
    return { port: viewer.port, path: `${viewer.prefix}${editable ? 'view' : `file/${encodeURIComponent(basename(target))}`}`, save: editable ? `${viewer.prefix}${HOST_SAVE_ROUTE}` : undefined, target, editable, close: viewer.close };
  } catch (error) { await closeFiles(); throw error; }
}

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

/** What `dor tool --rehydrate` prints: how this package's own entry, run as a
 * user Tool, asks. None without a `dor`, or on any failure. */
export async function rehydrateFromDor(): Promise<string | null> {
  const command = rehydrateCommand(process.env, process.platform === 'win32');
  if (!command) return null;
  try {
    const { stdout } = await promisify(execFile)(command.file, command.args, { env: command.env, windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024 });
    return stdout;
  } catch { return null; }
}

/** The `dor __view-file <file>` entry, and `__view-code`'s: starts the viewer, which outlives the
 * call, and returns its title and OSC 367 announcement for the caller to print.
 * It is safe to stop: a Markdown document's reading position is its payload,
 * read back from `DORMOUSE_DEHYDRATE` after a reap, else from `ask` (`dor tool
 * --rehydrate`) after a navigation; any other file is its whole state. */
export async function runFileViewer(file: string, formatOf: (path: string) => FileFormat | null, ask?: () => Promise<string | null>): Promise<string> {
  const reading = formatOf(file)?.markdown ? readReading(process.env[DEHYDRATE_ENV] || await ask?.().catch(() => null) || undefined) : undefined;
  const viewer = await startFileViewer(file, { formatOf, reading, onDirty: dirty => { process.stdout.write(stateSequence({ dirty })); }, onOpen: open => { process.stdout.write(openSequence(open)); } });
  // An editor reports its own state once loaded; a view of anything else
  // cannot change, so it is clean from the start (docs/specs/dor-tools-builtin.md).
  // Every view writes a payload as it stops, so a navigation never waits for
  // one; `false` restores nothing.
  return announceViewer(viewer, viewer.target, { dehydrate: () => dehydrateSequence(reading?.position ?? false) })
    + (viewer.editable ? '' : stateSequence({ dirty: false }));
}
