import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { parseToolAnnounce } from '@dor-tools/api/osc';
import { startFileViewer } from '../dist/file-viewer.js';
import { startFolderViewer } from '../dist/folder-viewer.js';
import { toolAnnouncement } from '@dor-tools/scaffold/shared';
import { builtinHandler, fileViewerFormat, viewerTitle } from '../dist/file-viewer-format.js';

let root;
const viewers = [];
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'dor-viewer-'))); });
afterEach(async () => {
  await Promise.all(viewers.splice(0).map(v => v.close()));
  await rm(root, { recursive: true, force: true });
});
async function start(name, contents) {
  const file = join(root, name);
  await writeFile(file, contents);
  const viewer = await startFileViewer(file);
  viewers.push(viewer);
  return viewer;
}
async function get(viewer, path = viewer.path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: viewer.port, path, headers, method }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end();
  });
}
/** An editor page's id, as `pageId` mints them. */
const PAGE = '0123456789abcdef0123456789abcdef';
const asset = (viewer, path) => viewer.path.replace(/\/file\/.*$/, `/file/${path}`);

/** POSTs `data` to an editor's `route`, or to `route` itself when it is a path. */
async function post(viewer, route, data, origin = `http://127.0.0.1:${viewer.port}`) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: viewer.port, path: route.startsWith('/') ? route : viewer.path.replace(/view$/, route), method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(JSON.stringify(data));
  });
}

test('editor saves require same-origin POST and a matching revision, and serve only shipped assets', async () => {
  const viewer = await start('edit.ts', 'export const a = 1;\n');
  const source = JSON.parse((await get(viewer, viewer.path.replace(/view$/, 'source'))).body);
  const data = { text: 'export const a = 2;\n', version: source.version, path: '../unrelated' };
  for (const origin of ['', 'null', 'https://elsewhere.test']) {
    assert.equal((await post(viewer, 'save', data, origin)).status, 403);
  }
  assert.equal((await post(viewer, 'save', data)).status, 200);
  assert.equal(await readFile(join(root, 'edit.ts'), 'utf8'), data.text);
  assert.equal((await post(viewer, 'save', { ...data, text: 'stale' })).status, 409);
  assert.equal((await post(viewer, 'anything', data)).status, 404);
  const prefix = viewer.path.replace(/view$/, '');
  for (const name of ['editor.js', 'editor.css', 'editor.worker.js']) {
    assert.equal((await get(viewer, prefix + 'assets/' + name)).status, 200);
  }
  assert.equal((await get(viewer, prefix + 'assets/package.json')).status, 404);
  const html = await start('active.html', '<h1>Preview</h1>');
  assert.equal((await post(html, 'save', data)).status, 403);
});

test('an editable viewer announces save; a view-only file and the folder viewer refuse it', async () => {
  const text = await start('notes.txt', 'text\n');
  assert.equal(parseToolAnnounce(toolAnnouncement(text, viewerTitle(text.target)).split('\x1b]367;')[1].slice(0, -1)).save, text.path.replace(/view$/, 'host-save'));
  const html = await start('page.html', '<h1>hi</h1>');
  assert.equal(html.save, undefined);
  assert.equal((await post(html, html.path.replace(/file\/.*$/, 'host-save'), { v: 1 }, '')).status, 403);
  const folder = await startFolderViewer(root, { open: async () => ({ ok: true, status: 'sent' }) });
  viewers.push(folder);
  assert.equal((await post(folder, `${folder.path}host-save`, { v: 1 }, '')).status, 403);
});

test('the host\'s save request reaches the page through its poll, and only the host and the page can reach either', async () => {
  const viewer = await start('notes.txt', 'text\n');
  const poll = post(viewer, 'save-poll', {});
  await setImmediate();
  const host = post(viewer, 'host-save', { v: 1 }, '');
  assert.deepEqual(JSON.parse((await poll).body), { save: 1 });
  // The reporting poll stays open until the viewer closes.
  post(viewer, 'save-poll', { saved: 1, dirty: false }).catch(() => {});
  assert.deepEqual(await host, { status: 200, body: '{"v":1,"dirty":false}' });
  for (const origin of ['', 'null', 'https://elsewhere.test']) {
    assert.equal((await post(viewer, 'save-poll', {}, origin)).status, 403, `poll with Origin ${origin}`);
    assert.equal((await post(viewer, 'state', { page: PAGE, dirty: false }, origin)).status, 403, `state with Origin ${origin}`);
  }
  for (const origin of [`http://127.0.0.1:${viewer.port}`, 'null', 'https://elsewhere.test']) {
    assert.equal((await post(viewer, 'host-save', { v: 1 }, origin)).status, 403, `host save with Origin ${origin}`);
  }
  assert.equal((await post(viewer, viewer.save.replace(/^\/[0-9a-f]{8}/, '/00000000'), { v: 1 }, '')).status, 403);
  assert.equal((await post(viewer, '/host-save', { v: 1 }, '')).status, 403);
  assert.equal((await post(viewer, `${viewer.save}?page`, { v: 1 })).status, 404, 'only the exact path is the host\'s');
  assert.equal((await post(viewer, 'host-save', { v: 2 }, '')).status, 400);
});

const code = builtinHandler('tool', 'builtin:code');

test('builtin:code opens Markdown, HTML, and SVG as source in Monaco, and refuses binary formats', async () => {
  for (const [name, text] of [['doc.md', '# hi'], ['page.html', '<script>bad()</script>'], ['icon.svg', '<svg/>']]) {
    const file = join(root, name);
    await writeFile(file, text);
    const viewer = await startFileViewer(file, { formatOf: code.format });
    viewers.push(viewer);
    const page = await get(viewer);
    assert.match(page.body, /assets\/editor\.js/);
    assert.ok(!page.body.includes('bad()'));
    assert.equal(JSON.parse((await get(viewer, viewer.path.replace(/view$/, 'source'))).body).text, text);
    // The retained raw grant streams the source as text, not runnable markup.
    const raw = await get(viewer, viewer.path.replace(/view$/, `file/${name}`));
    assert.equal(raw.status, 200);
    assert.match(raw.headers['content-type'], /^text\/plain/);
    // The Markdown editor's image routes belong to builtin:file.
    assert.equal((await get(viewer, viewer.path.replace(/view$/, 'images/a.png'))).status, 404);
  }
  await writeFile(join(root, 'a.png'), 'png');
  await assert.rejects(startFileViewer(join(root, 'a.png'), { formatOf: code.format }), /unsupported/);
});

test('builtin:code is an alternative only where it differs from builtin:file', () => {
  assert.deepEqual(['a.md', 'a.html', 'a.svg', 'a.ts', 'a.png', 'a.pdf'].map(code.offered), [true, true, true, false, false, false]);
  assert.equal(code.format('a.png'), null);
  assert.deepEqual(['a.md', 'a.ts', 'a.html', 'a.png', 'a.mp4'].map(builtinHandler('tool', 'builtin:file').describe),
    ['Markdown editor', 'code editor', 'HTML preview', 'image viewer and editor', 'media player']);
  assert.equal(builtinHandler('tool', 'builtin:file').describe('a.gif'), 'image viewer');
});

test('known formats override source-name heuristics, PDFs never preview, and prototype keys are not formats', () => {
  for (const [name, mime] of [['readme.png', 'image/png'], ['LICENSE.html', 'text/html; charset=utf-8']]) {
    assert.deepEqual(fileViewerFormat(name), { mime, text: false });
  }
  for (const name of ['report.pdf', 'README.pdf', 'LICENSE.PDF']) assert.equal(fileViewerFormat(name), null, name);
  for (const name of ['README', 'Dockerfile.dev', 'notes.mdx', '.gitignore']) {
    assert.deepEqual(fileViewerFormat(name), { mime: 'text/plain; charset=utf-8', text: true });
  }
  for (const name of ['README.md', 'guide.MARKDOWN']) {
    assert.deepEqual(fileViewerFormat(name), { mime: 'text/plain; charset=utf-8', text: true, markdown: true });
  }
  assert.deepEqual(fileViewerFormat('README.css'), { mime: 'text/css; charset=utf-8', text: true });
  assert.equal(fileViewerFormat('file.constructor'), null);
});

test('builtin:file opens no font, which an HTML document it previews may still load', async () => {
  const file = builtinHandler('tool', 'builtin:file');
  for (const name of ['a.woff', 'a.woff2', 'a.ttf', 'a.otf']) {
    assert.equal(file.format(name), null, name);
    assert.equal(file.offered(name), false, name);
  }
  await writeFile(join(root, 'a.woff2'), 'font');
  const viewer = await start('page.html', '<style>@font-face { font-family: x; src: url(a.woff2) }</style>');
  assert.equal((await get(viewer, asset(viewer, 'a.woff2'))).status, 200);
});

test('keeps text out of the editor HTML and requires the per-run token on every method', async () => {
  const viewer = await start('README', '<script>bad()</script> & hello');
  const good = await get(viewer);
  assert.equal(good.status, 200);
  assert.ok(!good.body.includes('bad()'));
  assert.match(good.body, /assets\/editor.js/);
  const source = await get(viewer, viewer.path.replace(/view$/, 'source'));
  assert.equal(JSON.parse(source.body).text, '<script>bad()</script> & hello');
  assert.equal(good.headers['referrer-policy'], 'no-referrer');
  assert.equal(good.headers['cache-control'], 'no-store');
  for (const path of ['/', '/wrong/view', viewer.path.replace(/\/[a-f0-9]{64}\//, '/')]) {
    assert.equal((await get(viewer, path)).status, 403);
  }
  assert.equal((await get(viewer, viewer.path, { Host: `evil.test:${viewer.port}` })).status, 403);
  assert.equal((await get(viewer, viewer.path, { Host: `LOCALHOST:${viewer.port}` })).status, 200);
  const prefix = viewer.path.split('/')[1];
  for (const token of [prefix.slice(1), prefix + '0', `${prefix[0] === '0' ? '1' : '0'}${prefix.slice(1)}`, `${prefix.slice(0, -1)}${prefix.at(-1) === '0' ? '1' : '0'}`]) {
    assert.equal((await get(viewer, viewer.path.replace(prefix, token))).status, 403);
  }
  assert.equal((await get(viewer, viewer.path, { Origin: 'https://evil.test' })).status, 403);
  assert.equal((await get(viewer, viewer.path, {}, 'POST')).status, 403);
  assert.equal((await get(viewer, viewer.path, {}, 'HEAD')).body, '');
  const second = await startFileViewer(join(root, 'README'));
  viewers.push(second);
  assert.notEqual(second.path, viewer.path);
  assert.equal((await get(second, viewer.path)).status, 403);
});

test('serves only the HTML document and its bounded relative dependency graph', async () => {
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'assets', 'style.css'), '@import "more.css"; body { background: url(pic.svg) }');
  await writeFile(join(root, 'assets', 'more.css'), 'body { color: red }');
  await writeFile(join(root, 'assets', 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(root, 'unreferenced.txt'), 'private sibling');
  const viewer = await start('LICENSE.html', '<link href="assets/style.css" rel="stylesheet"><h1>Preview</h1>');
  const response = await get(viewer);
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(response.body, /<h1>Preview<\/h1>/);
  for (const path of ['assets/style.css', 'assets/more.css', 'assets/pic.svg']) assert.equal((await get(viewer, asset(viewer, path))).status, 200);
  assert.equal((await get(viewer, asset(viewer, 'unreferenced.txt'))).status, 404);
  assert.notEqual((await get(viewer, asset(viewer, '%2e%2e/unreferenced.txt'))).status, 200);
  assert.equal((await get(viewer, asset(viewer, '%E0%A4%A'))).status, 400);
  assert.equal((await get(viewer, asset(viewer, 'assets/style.css'))).status, 200); // repeated streams retain the grant
});

test('serves a view-only file whose name holds a backslash', { skip: process.platform === 'win32' }, async () => {
  const viewer = await start('a\\b.html', '<p>hi</p>');
  const page = await get(viewer);
  assert.equal(page.status, 200);
  assert.equal(page.body, '<p>hi</p>');
});

test('rejects parent-directory references and symlinks escaping the document directory', { skip: process.platform === 'win32' }, async () => {
  await mkdir(join(root, 'page'));
  await writeFile(join(root, 'secret.txt'), 'secret');
  await symlink(join(root, 'secret.txt'), join(root, 'page', 'linked.txt'));
  const viewer = await start('page/index.html', '<iframe src="../secret.txt"></iframe><iframe src="linked.txt"></iframe>');
  assert.equal((await get(viewer, asset(viewer, 'linked.txt'))).status, 404);
  assert.notEqual((await get(viewer, asset(viewer, '../secret.txt'))).status, 200);
});

test('never follows a referenced symlink to a share', { skip: process.platform === 'win32' }, async () => {
  // POSIX reads `//<root>/pic.svg` as `<root>/pic.svg`, inside the grant, so
  // only the refusal keeps it from being served.
  await writeFile(join(root, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await symlink(`/${join(root, 'pic.svg')}`, join(root, 'linked.svg'));
  const viewer = await start('index.html', '<img src="linked.svg"><img src="pic.svg">');
  assert.equal((await get(viewer, asset(viewer, 'pic.svg'))).status, 200);
  assert.equal((await get(viewer, asset(viewer, 'linked.svg'))).status, 404);
  await assert.rejects(startFileViewer(join(root, 'linked.svg')));
});

test('supports byte ranges and HEAD for media presentation', async () => {
  const viewer = await start('sample.wav', 'RIFF example bytes');
  assert.equal((await get(viewer)).headers['content-type'], 'audio/wav');
  const range = await get(viewer, viewer.path, { Range: 'bytes=0-3' });
  assert.equal(range.status, 206);
  assert.equal(range.body, 'RIFF');
  assert.equal((await get(viewer, viewer.path, { Range: 'bytes=-5' })).body, 'bytes');
  assert.equal((await get(viewer, viewer.path, { Range: 'bytes=999-1000' })).status, 416);
  assert.equal((await get(viewer, viewer.path, { Range: 'bytes=0-1,4-6' })).status, 416);
  assert.equal((await get(viewer, viewer.path, {}, 'HEAD')).body, '');
});

test('fails unsupported formats and oversized text before starting a viewer', async () => {
  await writeFile(join(root, 'unknown.bin'), 'binary');
  await assert.rejects(startFileViewer(join(root, 'unknown.bin')), /unsupported/);
  await writeFile(join(root, 'large.txt'), Buffer.alloc(8 * 1024 * 1024 + 1));
  await assert.rejects(startFileViewer(join(root, 'large.txt')), /8 MiB/);
});

test('streams oversized HTML and referenced CSS without scanning their dependencies', async () => {
  const large = ' '.repeat(8 * 1024 * 1024 + 1);
  await writeFile(join(root, 'hidden.svg'), '<svg/>');
  const html = await start('large.html', `<img src="hidden.svg">${large}`);
  const htmlResponse = await get(html);
  assert.equal(htmlResponse.status, 200);
  assert.equal(htmlResponse.body.length, large.length + '<img src="hidden.svg">'.length);
  assert.equal((await get(html, asset(html, 'hidden.svg'))).status, 404);

  await writeFile(join(root, 'large.css'), `body { background: url(hidden.svg) }${large}`);
  const withCss = await start('index.html', '<link href="large.css" rel="stylesheet">');
  const cssResponse = await get(withCss, asset(withCss, 'large.css'));
  assert.equal(cssResponse.status, 200);
  assert.ok(cssResponse.body.length > 8 * 1024 * 1024);
  assert.equal((await get(withCss, asset(withCss, 'hidden.svg'))).status, 404);
  await assert.rejects(startFileViewer(join(root, 'large.css')), /8 MiB/); // a direct CSS text preview stays capped
});

test('previews CSS source without granting dependencies but still bounds HTML-referenced CSS', async () => {
  const names = Array.from({ length: 256 }, (_, i) => `image${i}.svg`);
  await Promise.all(names.map(name => writeFile(join(root, name), '<svg/>')));
  const css = names.map(name => `body { background: url("${name}") }`).join('\n');
  const viewer = await start('source.css', css);
  const response = await get(viewer);
  assert.equal(response.status, 200);
  assert.equal(JSON.parse((await get(viewer, viewer.path.replace(/view$/, 'source'))).body).text, css);
  const prefix = viewer.path.slice(0, -'view'.length);
  assert.equal((await get(viewer, `${prefix}file/image0.svg`)).status, 404);
  assert.equal((await get(viewer, `${prefix}file/source.css`)).status, 200);

  // The same CSS is an active stylesheet when reached through HTML. Its
  // dependencies still count against that viewer's grant and abort the open.
  await writeFile(join(root, 'index.html'), '<link rel="stylesheet" href="source.css">');
  await assert.rejects(startFileViewer(join(root, 'index.html')), /256 referenced files/);
});

test('bounds the asset graph and keeps a grant on the opened file after path replacement', async () => {
  const viewer = await start('original.txt', 'original content');
  await rm(join(root, 'original.txt'));
  await writeFile(join(root, 'original.txt'), 'replacement content');
  assert.match((await get(viewer, viewer.path.replace(/view$/, 'file/original.txt'))).body, /original content/);
  assert.equal(JSON.parse((await get(viewer, viewer.path.replace(/view$/, 'source'))).body).text, 'replacement content');
  const names = Array.from({ length: 256 }, (_, i) => `style${i}.css`);
  await Promise.all(names.map(name => writeFile(join(root, name), '')));
  const html = join(root, 'many.html');
  await writeFile(html, names.map(name => `<link href="${name}" rel="stylesheet">`).join(''));
  await assert.rejects(startFileViewer(html), /256 referenced files/);
});

test('titles a viewer with its target\'s basename, controls stripped', () => {
  assert.equal(viewerTitle(join(root, 'README.md')), 'README.md');
  // Either separator on every platform: a preview slot switch names its target
  // with it in the renderer.
  for (const [target, title] of [['/repo/docs/', 'docs'], ['C:\\repo\\b.md', 'b.md'], ['/', '/'], ['C:\\', 'C:\\']]) {
    assert.equal(viewerTitle(target), title);
  }
  // C0 (BEL, ESC), DEL, and C1 (NEL, CSI, ST) could end or open a sequence.
  assert.equal(viewerTitle(join(root, 'a\x07\x1b]2;x\x7f\u0085\u009b\u009cb.txt')), 'a]2;xb.txt');
});


test('editor saves atomically while its retained raw grant still reads the original file', async () => {
  const viewer = await start('save.ts', 'original');
  const sourcePath = viewer.path.replace(/view$/, 'source');
  const first = JSON.parse((await get(viewer, sourcePath)).body);
  const saved = await post(viewer, 'save', { text: 'edited', version: first.version });
  assert.equal(saved.status, 200, saved.body);
  const next = JSON.parse((await get(viewer, sourcePath)).body);
  assert.equal(next.text, 'edited');
  assert.equal(next.version, JSON.parse(saved.body).version);
  const raw = await get(viewer, viewer.path.replace(/view$/, 'file/save.ts'));
  assert.equal(raw.status, 200);
  assert.equal(raw.body, 'original');
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de', 'hex');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
async function postBytes(viewer, route, bytes, type, origin = `http://127.0.0.1:${viewer.port}`) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: viewer.port, path: viewer.path.replace(/view$/, route), method: 'POST',
      headers: { 'Content-Type': type, ...(origin ? { Origin: origin } : {}) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(bytes);
  });
}

test('a PNG or JPEG opens in the image editor, which saves its bytes over the file at their revision', async () => {
  const states = [];
  await writeFile(join(root, 'shot.png'), PNG);
  const viewer = await startFileViewer(join(root, 'shot.png'), { onDirty: dirty => states.push(dirty) });
  viewers.push(viewer);
  // An editor reports its own state, so the entry does not report it clean.
  assert.equal(viewer.editable, true);
  const page = await get(viewer);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(page.body, /<div id="root">.*assets\/image\.js/s);
  assert.match(page.body, /assets\/image\.css/);
  assert.match(page.headers['content-security-policy'], /frame-src 'none'/);
  const source = await new Promise((resolve, reject) => request({ host: '127.0.0.1', port: viewer.port, path: viewer.path.replace(/view$/, 'source') }, res => {
    const chunks = []; res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject).end());
  assert.equal(source.headers['content-type'], 'image/png');
  assert.ok(source.body.equals(PNG));
  const version = source.headers['x-dor-version'];
  const edited = Buffer.concat([PNG, Buffer.from('edited')]);
  for (const origin of ['', 'null', 'https://elsewhere.test']) assert.equal((await postBytes(viewer, `save?version=${version}`, edited, 'image/png', origin)).status, 403);
  assert.equal((await postBytes(viewer, 'save', edited, 'image/png')).status, 400);
  assert.equal((await postBytes(viewer, `save?version=${version}`, JPEG, 'image/png')).status, 415);
  assert.equal((await postBytes(viewer, `save?version=${version}`, edited, 'image/jpeg')).status, 415);
  const saved = await postBytes(viewer, `save?version=${version}`, edited, 'image/png');
  assert.equal(saved.status, 200, saved.body);
  assert.ok((await readFile(join(root, 'shot.png'))).equals(edited));
  assert.equal((await get(viewer, viewer.path.replace(/view$/, 'source'))).headers['x-dor-version'], JSON.parse(saved.body).version);
  assert.equal((await postBytes(viewer, `save?version=${version}`, edited, 'image/png')).status, 409);
  assert.equal((await post(viewer, 'state', { dirty: true })).status, 400, 'a report names its page');
  assert.equal((await post(viewer, 'state', { page: PAGE, dirty: true })).status, 200);
  assert.deepEqual(states, [true]);
  // The raw resource keeps its grant on the bytes it opened.
  const raw = await get(viewer, viewer.path.replace(/view$/, 'file/shot.png'));
  assert.equal(raw.headers['content-type'], 'image/png');
  assert.equal(raw.body, PNG.toString());
  const photo = await start('photo.jpg', JPEG);
  assert.equal(photo.editable, true);
  assert.equal((await postBytes(photo, `save?version=${(await get(photo, photo.path.replace(/view$/, 'source'))).headers['x-dor-version']}`, PNG, 'image/jpeg')).status, 415);
});

test('other image formats stay view-only', async () => {
  for (const name of ['anim.gif', 'photo.webp', 'pic.avif', 'favicon.ico', 'icon.svg']) {
    const viewer = await start(name, 'image');
    assert.equal(viewer.editable, false, name);
    assert.match(viewer.path, /\/file\/[^/]+$/);
    assert.equal((await get(viewer)).body, 'image');
    const post = await postBytes({ ...viewer, path: viewer.path.replace(/file\/[^/]+$/, 'view') }, 'save?version=x', PNG, 'image/png');
    assert.equal(post.status, 403, name);
  }
});

test('a PNG or JPEG past the image bound opens view-only, streamed whole, and one at the bound in the editor', async () => {
  const BOUND = 32 * 1024 * 1024;
  const atBound = await start('at-bound.png', Buffer.concat([PNG, Buffer.alloc(BOUND - PNG.length)]));
  assert.equal(atBound.editable, true);
  assert.match(atBound.path, /\/view$/);
  assert.equal((await get(atBound, atBound.path.replace(/view$/, 'source'))).status, 200);
  for (const [name, signature] of [['big.png', PNG], ['big.jpg', JPEG]]) {
    const viewer = await start(name, Buffer.concat([signature, Buffer.alloc(BOUND + 1 - signature.length)]));
    // Not editable is what the `dor __view-file` entry reports clean as it starts.
    assert.equal(viewer.editable, false, name);
    assert.match(viewer.path, new RegExp(`/file/${name.replace('.', '\\.')}$`));
    const head = await get(viewer, viewer.path, {}, 'HEAD');
    assert.equal(head.status, 200, name);
    assert.equal(head.headers['content-length'], String(BOUND + 1));
    const view = { ...viewer, path: viewer.path.replace(/file\/[^/]+$/, 'view') };
    assert.equal((await get(view)).status, 404, name);
    assert.equal((await postBytes(view, 'save?version=x', PNG, 'image/png')).status, 403, name);
  }
});

test('a PNG or JPEG whose header declares more pixels than the editor takes opens view-only, streamed', async () => {
  const png = Buffer.from(PNG);
  png.writeUInt32BE(9000, 16);
  png.writeUInt32BE(9000, 20);
  // A JPEG's frame header may sit behind other segments.
  const app1 = Buffer.alloc(4 + 60000);
  app1.set([0xff, 0xe1, 60002 >> 8, 60002 & 255]);
  const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, 9000 >> 8, 9000 & 255, 9000 >> 8, 9000 & 255, 1, 1, 0x11, 0]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sof, Buffer.from([0xff, 0xd9])]);
  for (const [name, bytes] of [['wide.png', png], ['wide.jpg', jpeg]]) {
    const viewer = await start(name, bytes);
    assert.equal(viewer.editable, false, name);
    assert.match(viewer.path, new RegExp(`/file/${name.replace('.', '\\.')}$`));
    assert.equal((await get(viewer, viewer.path, {}, 'HEAD')).headers['content-length'], String(bytes.length), name);
  }
});

/** Runs `runFileViewer` on `file` in a child, as `dor __view-file` does,
 * with `env`; resolves once it announces. */
async function runViewer(file, { env = {} } = {}) {
  const dist = name => JSON.stringify(pathToFileURL(join(import.meta.dirname, '../dist', name)).href);
  const script = `const { runFileViewer } = await import(${dist('runtime.js')}); const { fileViewerFormat } = await import(${dist('file-viewer-format.js')});`
    + ` process.stdout.write(await runFileViewer(${JSON.stringify(file)}, fileViewerFormat));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, DORMOUSE_DEHYDRATE: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const run = { child, output: '', exited: once(child, 'exit') };
  child.stdout.on('data', chunk => { run.output += chunk; });
  while (!/\u001b]367;serve;[^\u0007]*\u0007/.test(run.output) && child.exitCode === null) await new Promise(resolve => setTimeout(resolve, 20));
  run.serve = parseToolAnnounce(/\u001b]367;(serve;[^\u0007]*)\u0007/.exec(run.output)?.[1]);
  return run;
}
const payloadOf = output => /\u001b]367;dehydrate;([^\u0007]*)\u0007/.exec(output)?.[1];

test('a real file viewer declares itself safe to stop, and writes a payload holding nothing on the way out', { timeout: 10_000 }, async () => {
  const file = join(root, 'notes.txt');
  await writeFile(file, 'notes');
  const run = await runViewer(file);
  try {
    run.child.kill();
    await run.exited;
    assert.equal(run.serve.dehydrate, true, run.output);
    // Written at once, so a navigation away does not wait for one.
    assert.deepEqual(JSON.parse(payloadOf(run.output)), { v: 1, state: false });
  } finally { run.child.kill(); }
});

/** The page's first load as a host opens it, `rehydrate` carrying `held`. */
const handed = (path, held) => `${path}${path.includes('?') ? '&' : '?'}rehydrate=${encodeURIComponent(held)}`;

test('a Markdown viewer takes its position and heading from its first page request, and writes the last position the page reported as its payload', { timeout: 10_000 }, async () => {
  const file = join(root, 'notes.md');
  await writeFile(file, '# Notes\n');
  const reading = async ({ port, path }) => JSON.parse((await get({ port }, path.replace(/view$/, 'source'))).body).reading;
  // The environment no longer reaches the built-in viewers.
  const navigated = await runViewer(file, { env: { DORMOUSE_DEHYDRATE: '{"v":1,"state":{"mode":"source","top":999}}' } });
  let payload;
  try {
    const viewer = { port: navigated.serve.port };
    assert.equal((await get(viewer, handed(navigated.serve.path, '{"v":1,"state":{"mode":"source","top":12},"fragment":"setup"}'))).status, 200);
    assert.deepEqual(await reading(navigated.serve), { position: { mode: 'source', top: 12 }, fragment: 'setup' });
    // Only the first request hands anything: a reload carrying the parameter again changes nothing.
    assert.equal((await get(viewer, handed(navigated.serve.path, '{"v":1,"fragment":"elsewhere"}'))).status, 200);
    assert.deepEqual(await reading(navigated.serve), { position: { mode: 'source', top: 12 }, fragment: 'setup' });
    assert.equal((await post({ port: navigated.serve.port, path: navigated.serve.path }, 'position', { mode: 'rich-text', top: 300 })).status, 200);
    navigated.child.kill('SIGINT');
    await navigated.exited;
    payload = payloadOf(navigated.output);
    assert.deepEqual(JSON.parse(payload), { v: 1, state: { mode: 'rich-text', top: 300 } });
  } finally { navigated.child.kill(); }
  // After a reap the payload comes back the same way, beside the page's own query.
  const reaped = await runViewer(file);
  try {
    assert.equal((await get({ port: reaped.serve.port }, handed(`${reaped.serve.path}?x=1`, payload))).status, 200);
    assert.deepEqual(await reading(reaped.serve), { position: { mode: 'rich-text', top: 300 } });
  } finally { reaped.child.kill(); }
  // A first load without it opens at the top.
  const plain = await runViewer(file);
  try {
    assert.equal((await get({ port: plain.serve.port }, plain.serve.path)).status, 200);
    assert.deepEqual(await reading(plain.serve), {});
  } finally { plain.child.kill(); }
});

test('a Markdown viewer keeps only a bounded position its own page reports', async () => {
  const file = join(root, 'notes.md');
  await writeFile(file, '# Notes\n');
  const reading = { fragment: 'setup' };
  const viewer = await startFileViewer(file, { reading });
  viewers.push(viewer);
  for (const origin of ['', 'null', 'https://elsewhere.test']) {
    assert.equal((await post(viewer, 'position', { mode: 'source', top: 1 }, origin)).status, 403);
  }
  for (const bad of [{ mode: 'diff', top: 1 }, { mode: 'source', top: -1 }, { mode: 'source', top: '1' }, { mode: 'source' }, null]) {
    assert.equal((await post(viewer, 'position', bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(reading, { fragment: 'setup' });
  assert.equal((await post(viewer, 'position', { mode: 'source', top: 240, extra: 1 })).status, 200);
  assert.deepEqual(reading, { fragment: 'setup', position: { mode: 'source', top: 240 } });
  const text = await start('notes.txt', 'text\n');
  assert.equal((await post(text, 'position', { mode: 'source', top: 1 })).status, 404);
});
