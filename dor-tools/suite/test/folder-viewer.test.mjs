import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, test } from 'node:test';
import { folderDehydrateSequence, oscOpen, readFolderViewState, startFolderViewer } from '../dist/folder-viewer.js';
import { parseToolDehydrate, readDehydrated, TOOL_PAYLOAD_LIMIT } from '@dor-tools/api/osc';
import { folderViewerPage } from '../dist/folder-viewer-page.js';

const posixOnly = { skip: process.platform === 'win32' ? 'POSIX file names and symlinks' : false };
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";

let base;
let root;
let opened;
const viewers = [];
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'dor-folder-')));
  root = join(base, 'root');
  await mkdir(root);
  opened = [];
});
afterEach(async () => {
  await Promise.all(viewers.splice(0).map(v => v.close()));
  await rm(base, { recursive: true, force: true });
});

async function start(result = { ok: true, status: 'created' }, dir = root) {
  const viewer = await startFolderViewer(dir, { open: async (path, preview) => { opened.push({ path, preview }); return result; } });
  viewers.push(viewer);
  return viewer;
}
async function files(entries) {
  for (const [name, contents] of Object.entries(entries)) {
    if (contents === null) await mkdir(join(root, name), { recursive: true });
    else await writeFile(join(root, name), contents);
  }
}
function call(viewer, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: viewer.port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const own = viewer => `http://127.0.0.1:${viewer.port}`;
function post(viewer, action, body, headers = {}) {
  return call(viewer, `${viewer.path}${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: own(viewer), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
async function list(viewer, dir = '') {
  const response = await call(viewer, `${viewer.path}list?dir=${encodeURIComponent(dir)}`);
  return response.status === 200 ? { ...response, ...JSON.parse(response.body) } : response;
}
const entry = (name, kind, ignored = false) => ({ name, kind, ignored });

test('serves its page under the capability with the viewer policy, to its own Host and Origin only', async () => {
  const viewer = await start();
  const page = await call(viewer, viewer.path);
  assert.equal(page.status, 200);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['content-security-policy'], CSP);
  assert.equal(page.headers['x-dormouse-preserve-csp'], '1');
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.match(page.body, /role="tree"/);
  assert.equal((await list(viewer)).headers['content-security-policy'], CSP);

  const token = viewer.path.slice(1, -1);
  for (const path of ['/', '/list', `/${token.slice(1)}/`, `/${token}0/`, `/${token.slice(0, -1)}${token.at(-1) === '0' ? '1' : '0'}/list`]) {
    assert.equal((await call(viewer, path)).status, 403, path);
  }
  assert.equal((await call(viewer, viewer.path, { headers: { Host: `evil.test:${viewer.port}` } })).status, 403);
  assert.equal((await call(viewer, viewer.path, { headers: { Host: `LOCALHOST:${viewer.port}` } })).status, 200);
  assert.equal((await call(viewer, viewer.path, { headers: { Origin: 'https://evil.test' } })).status, 403);
  assert.equal((await call(viewer, viewer.path, { headers: { Origin: own(viewer) } })).status, 200);
  assert.equal((await call(viewer, viewer.path, { method: 'PUT', headers: { Origin: own(viewer) } })).status, 403);
  const second = await start();
  assert.notEqual(second.path, viewer.path);
  assert.equal((await call(second, viewer.path)).status, 403);
});

test('escapes the root folder name into the page', posixOnly, async () => {
  const odd = join(base, '<b>"x"&');
  await mkdir(odd);
  const viewer = await start(undefined, odd);
  const page = await call(viewer, viewer.path);
  assert.ok(!page.body.includes('<b>"x"'));
  assert.match(page.body, /<title>&lt;b&gt;&quot;x&quot;&amp;<\/title>/);
});

test('a POST needs its own Origin, JSON, and a bounded body', async () => {
  await files({ 'a.txt': 'a' });
  const viewer = await start();
  for (const origin of [undefined, 'null', 'https://evil.test', `http://127.0.0.1:${viewer.port + 1}`]) {
    const headers = { 'Content-Type': 'application/json', ...(origin === undefined ? {} : { Origin: origin }) };
    assert.equal((await call(viewer, `${viewer.path}select`, { method: 'POST', headers, body: '{"path":"a.txt"}' })).status, 403, String(origin));
  }
  assert.equal((await call(viewer, `${viewer.path}select`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: own(viewer), Host: `evil.test:${viewer.port}` }, body: '{"path":"a.txt"}' })).status, 403);
  assert.equal(opened.length, 0);

  assert.equal((await post(viewer, 'select', { path: 'a.txt' }, { Origin: `http://localhost:${viewer.port}` })).status, 200);
  assert.equal((await post(viewer, 'select', { path: 'a.txt' }, { 'Content-Type': 'application/json; charset=utf-8' })).status, 200);
  assert.equal(opened.length, 2);

  assert.equal((await post(viewer, 'select', { path: 'a.txt' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(viewer, 'select', '{"path":')).status, 400);
  assert.equal((await post(viewer, 'select', { file: 'a.txt' })).status, 400);
  const large = JSON.stringify({ path: 'a.txt', pad: 'x'.repeat(8 * 1024) });
  assert.equal((await post(viewer, 'select', large)).status, 413);
  assert.equal((await post(viewer, 'list', { path: 'a.txt' })).status, 404);
  assert.equal((await call(viewer, `${viewer.path}select`)).status, 404);
  assert.equal(opened.length, 2);
});

test('lists names and kinds only, directories first, dotfiles included, one directory at a time', async () => {
  await files({ 'b.txt': 'b', 'A.txt': 'a', '.env': 'e', '.config': null, sub: null, Zdir: null, 'sub/inner.txt': 'i', 'sub/deeper': null });
  const viewer = await start();
  const top = await list(viewer);
  assert.deepEqual(JSON.parse(top.body), {
    entries: [entry('.config', 'dir'), entry('sub', 'dir'), entry('Zdir', 'dir'), entry('.env', 'file'), entry('A.txt', 'file'), entry('b.txt', 'file')],
    truncated: false,
  });
  assert.equal(top.headers['content-type'], 'application/json');
  assert.deepEqual((await list(viewer, 'sub')).entries, [entry('deeper', 'dir'), entry('inner.txt', 'file')]);
  assert.deepEqual((await list(viewer, 'sub/deeper')).entries, []);
  assert.equal((await list(viewer, 'b.txt')).status, 404);
  assert.equal((await list(viewer, 'missing')).status, 404);
  assert.equal((await call(viewer, `${viewer.path}list`, { method: 'HEAD' })).body, '');
});

test('caps one directory at its first 5,000 entries in display order, directories first', async () => {
  const names = Array.from({ length: 5001 }, (_, i) => `f${i}`);
  await Promise.all(names.map(name => writeFile(join(root, name), '')));
  // Last by name, and wherever readdir puts them.
  await files({ zdir0: null, zdir1: null, zdir2: null });
  const listing = await list(await start());
  assert.deepEqual(listing.entries, [
    ...['zdir0', 'zdir1', 'zdir2'].map(name => entry(name, 'dir')),
    ...names.sort().slice(0, 4997).map(name => entry(name, 'file')),
  ]);
  assert.equal(listing.truncated, true);
});

test('refuses traversal spellings on list, select, and activate', async () => {
  await files({ sub: null, 'sub/a.txt': 'a' });
  await writeFile(join(base, 'outside.txt'), 'outside');
  const viewer = await start();
  for (const dir of ['..', '.', 'sub/..', '../root', 'sub/./a.txt', 'sub//a.txt', '/sub', 'sub/', 'sub\\a.txt', 'sub\u0001', 'sub\u009b', '../outside.txt']) {
    assert.equal((await list(viewer, dir)).status, 403, JSON.stringify(dir));
    for (const action of ['select', 'activate']) assert.equal((await post(viewer, action, { path: dir })).status, 403, `${action} ${JSON.stringify(dir)}`);
  }
  // Percent-encoded traversal decodes to the same refused spelling.
  assert.equal((await call(viewer, `${viewer.path}list?dir=%2e%2e`)).status, 403);
  assert.equal((await call(viewer, `${viewer.path}list?dir=sub%2f%2e%2e%2f%2e%2e`)).status, 403);
  assert.notEqual((await call(viewer, `${viewer.path}%2e%2e/list`)).status, 200);
  assert.equal(opened.length, 0);
});

test('a symlink leaving the root lists as other and can be neither listed nor opened', posixOnly, async () => {
  await mkdir(join(base, 'outside'));
  await writeFile(join(base, 'outside', 'secret.txt'), 'secret');
  await files({ sub: null, 'sub/a.txt': 'a' });
  await symlink(join(base, 'outside'), join(root, 'escape'));
  await symlink(join(base, 'outside', 'secret.txt'), join(root, 'leak.txt'));
  await symlink(join(root, 'sub'), join(root, 'inner'));
  await symlink(join(root, 'sub', 'a.txt'), join(root, 'alias.txt'));
  await symlink(join(root, 'missing'), join(root, 'broken'));
  const viewer = await start();
  assert.deepEqual((await list(viewer)).entries, [
    entry('inner', 'dir'), entry('sub', 'dir'), entry('alias.txt', 'file'), entry('broken', 'other'), entry('escape', 'other'), entry('leak.txt', 'other'),
  ]);
  assert.equal((await list(viewer, 'escape')).status, 403);
  assert.deepEqual((await list(viewer, 'inner')).entries, [entry('a.txt', 'file')]);
  for (const path of ['escape', 'escape/secret.txt', 'leak.txt']) assert.equal((await post(viewer, 'select', { path })).status, 403, path);
  assert.equal(opened.length, 0);
  assert.equal((await post(viewer, 'select', { path: 'alias.txt' })).status, 200);
  assert.deepEqual(opened, [{ path: join(root, 'sub', 'a.txt'), preview: true }]);
});

// POSIX reads `//<root>/…` as `<root>/…`, inside the root, so only the refusal
// keeps each link below from listing or opening.
test('a symlink to a share lists as other, and is never followed to list, open, or compact', posixOnly, async () => {
  await files({ sub: null, 'sub/a.txt': 'a', chain: null });
  await symlink(`/${join(root, 'sub')}`, join(root, 'share-dir'));
  await symlink(`/${join(root, 'sub', 'a.txt')}`, join(root, 'share-file'));
  await symlink(`/${join(root, 'sub')}`, join(root, 'chain', 'only'));
  const viewer = await start();
  assert.deepEqual((await list(viewer)).entries, [
    entry('chain', 'dir'), entry('sub', 'dir'), entry('share-dir', 'other'), entry('share-file', 'other'),
  ]);
  assert.deepEqual((await list(viewer, 'chain')).entries, [entry('only', 'other')]);
  for (const path of ['share-dir', 'share-dir/a.txt', 'chain/only']) assert.equal((await list(viewer, path)).status, 404, path);
  for (const path of ['share-dir', 'share-file', 'share-dir/a.txt']) assert.equal((await post(viewer, 'select', { path })).status, 404, path);
  assert.equal(opened.length, 0);
  await assert.rejects(startFolderViewer(join(root, 'share-dir'), { open: async () => ({ ok: true, status: 'sent' }) }));
});

test('flags entries its .gitignore ignores, a directory-only pattern only on a directory', async () => {
  // A tracked file is flagged too: git's index is never read. Nothing re-includes a file under an ignored directory.
  await files({ '.git': null, '.gitignore': 'build/\ndist/\n*.log\n', build: null, 'build/out.js': '', 'build/.gitignore': '!out.js\n', dist: 'a file, not a dir', 'a.log': '', 'kept.log': '', 'keep.txt': '', ':(glob)b.log': '' });
  const viewer = await start();
  assert.deepEqual((await list(viewer)).entries, [
    entry('.git', 'dir'), entry('build', 'dir', true),
    entry('.gitignore', 'file'), entry(':(glob)b.log', 'file', true), entry('a.log', 'file', true), entry('dist', 'file'), entry('keep.txt', 'file'), entry('kept.log', 'file', true),
  ]);
  assert.deepEqual((await list(viewer, 'build')).entries, [entry('.gitignore', 'file', true), entry('out.js', 'file', true)]);
});

test('reads .gitignore files from the repository root above the folder, each below its own directory', async () => {
  const repo = join(base, 'repo');
  root = join(repo, 'sub');
  await mkdir(join(repo, '.git'), { recursive: true });
  await mkdir(root);
  await writeFile(join(repo, '.gitignore'), '*.log\n/top.txt\n');
  await files({ 'a.log': '', 'keep.log': '', 'top.txt': '', inner: null, 'inner/.gitignore': '!keep.log\n', 'inner/keep.log': '', 'inner/other.log': '' });
  const viewer = await start();
  // `/top.txt` is anchored to the repository root, not to the folder.
  assert.deepEqual((await list(viewer)).entries, [entry('inner', 'dir'), entry('a.log', 'file', true), entry('keep.log', 'file', true), entry('top.txt', 'file')]);
  assert.deepEqual((await list(viewer, 'inner')).entries, [entry('.gitignore', 'file'), entry('keep.log', 'file'), entry('other.log', 'file', true)]);
});

test('without a .git above, starts from the folder\'s own .gitignore; a nested .git starts its own', async () => {
  await writeFile(join(base, '.gitignore'), '*.txt\n');
  await files({ '.gitignore': '*.log\n', 'a.log': '', 'b.txt': '', nested: null, 'nested/.git': null, 'nested/c.log': '' });
  const viewer = await start();
  assert.deepEqual((await list(viewer)).entries, [entry('nested', 'dir'), entry('.gitignore', 'file'), entry('a.log', 'file', true), entry('b.txt', 'file')]);
  assert.deepEqual((await list(viewer, 'nested')).entries, [entry('.git', 'dir'), entry('c.log', 'file')]);
});

test('reads no .gitignore through a link, past 64 KiB, or a pattern line past 1,024 characters', posixOnly, async () => {
  await writeFile(join(base, 'patterns'), '*.log\n');
  await symlink(join(base, 'patterns'), join(root, '.gitignore'));
  await files({ 'a.log': '', large: null, 'large/.gitignore': '*.log\n' + '#'.repeat(64 * 1024), 'large/a.log': '',
    long: null, 'long/.gitignore': `*.log${' '.repeat(1024)}\n*.tmp\n`, 'long/a.log': '', 'long/b.tmp': '',
    fits: null, 'fits/.gitignore': '*.log\n' + '#'.repeat(64 * 1024 - 6), 'fits/a.log': '' });
  const viewer = await start();
  assert.ok((await list(viewer)).entries.every(row => !row.ignored));
  assert.deepEqual((await list(viewer, 'large')).entries, [entry('.gitignore', 'file'), entry('a.log', 'file')]);
  assert.deepEqual((await list(viewer, 'long')).entries, [entry('.gitignore', 'file'), entry('a.log', 'file'), entry('b.tmp', 'file', true)]);
  assert.deepEqual((await list(viewer, 'fits')).entries, [entry('.gitignore', 'file'), entry('a.log', 'file', true)]);
});

test('each listing reads .gitignore afresh, so Refresh sees an edit', async () => {
  await files({ 'a.log': '' });
  const viewer = await start();
  assert.deepEqual((await list(viewer)).entries, [entry('a.log', 'file')]);
  await files({ '.gitignore': '*.log\n' });
  assert.deepEqual((await list(viewer)).entries, [entry('.gitignore', 'file'), entry('a.log', 'file', true)]);
});

test('select and activate hand open the canonical path and reply with its result', async () => {
  await files({ sub: null, 'sub/a.txt': 'a' });
  const viewer = await start();
  assert.deepEqual(JSON.parse((await post(viewer, 'select', { path: 'sub/a.txt' })).body), { ok: true, status: 'created' });
  assert.deepEqual(JSON.parse((await post(viewer, 'activate', { path: 'sub/a.txt' })).body), { ok: true, status: 'created' });
  assert.equal((await post(viewer, 'select', { path: 'sub' })).status, 200);
  assert.deepEqual(opened, [
    { path: join(root, 'sub', 'a.txt'), preview: true },
    { path: join(root, 'sub', 'a.txt'), preview: false },
    { path: join(root, 'sub'), preview: true },
  ]);
  assert.equal((await post(viewer, 'select', { path: 'missing.txt' })).status, 404);
  assert.equal((await post(viewer, 'select', { path: '' })).status, 400);

  const failing = await start({ ok: false, error: 'no Tool matches a.txt' });
  assert.deepEqual(JSON.parse((await post(failing, 'activate', { path: 'sub/a.txt' })).body), { ok: false, error: 'no Tool matches a.txt' });
});

test('compacts directory-only chains, counting hidden and ignored files as siblings', async () => {
  await files({ 'src/main/java': null, 'src/main/java/A.java': 'class A {}',
    'with-file/child': null, 'with-file/.hidden': '',
    'empty/leaf': null, 'branch/left': null, 'branch/right': null });
  const viewer = await start();
  const names = (await list(viewer)).entries.map(row => row.name);
  assert.deepEqual(names, ['branch', 'empty/leaf', 'src/main/java', 'with-file']);
  assert.deepEqual((await list(viewer, 'src/main/java')).entries, [entry('A.java', 'file')]);
  assert.equal((await post(viewer, 'select', { path: 'src/main/java/A.java' })).status, 200);
  assert.equal(opened[0].path, join(root, 'src/main/java/A.java'));
});

test('no route returns file contents', async () => {
  await files({ 'secret.txt': 'TOPSECRET', sub: null, 'sub/nested.txt': 'TOPSECRET' });
  const viewer = await start();
  const paths = ['file/secret.txt', 'secret.txt', 'view', 'sub/nested.txt', 'list/secret.txt', 'list?dir=secret.txt', 'list?dir=sub/nested.txt', '%2e%2e/root/secret.txt'];
  for (const path of paths) {
    for (const method of ['GET', 'HEAD']) {
      const response = await call(viewer, `${viewer.path}${path}`, { method });
      assert.notEqual(response.status, 200, `${method} ${path}`);
      assert.ok(!response.body.includes('TOPSECRET'), `${method} ${path}`);
    }
  }
  for (const action of ['select', 'activate']) assert.ok(!(await post(viewer, action, { path: 'secret.txt' })).body.includes('TOPSECRET'));
});

/** Runs the page's script against a stub DOM whose root lists the files
 * `names`, or whose directories list as `listings` maps them. Each select or
 * activate it sends waits in `posts` until the test settles it; view-state
 * reports land in `states`, and `saved` answers its restore. */
async function runPage(names, { listings = null, saved = null, listRequest = null, href = 'http://127.0.0.1:1/cap/' } = {}) {
  class Element {
    constructor() { this.children = []; this.style = {}; this.classList = { toggle() {} }; this.handlers = {}; this.attributes = {}; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute() {}
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text; }
    appendChild(child) { this.children.push(child); return child; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    scrollIntoView() {}
    closest() { return this; }
  }
  const elements = { tree: new Element(), show: new Element(), status: new Element(), refresh: new Element(), collapse: new Element() };
  const items = [];
  const created = [];
  const document = {
    getElementById: id => elements[id],
    createElement: tag => { const element = new Element(); created.push(element); if (tag === 'li') items.push(element); return element; },
  };
  const answer = body => ({ ok: true, text: async () => JSON.stringify(body) });
  const posts = [];
  const states = [];
  const listing = url => {
    const dir = decodeURIComponent(url.slice('list?dir='.length));
    return listings ? listings[dir] ?? [] : names.map(name => entry(name, 'file'));
  };
  const fetch = (url, init) => {
    if (url === 'state') {
      if (init) states.push(JSON.parse(init.body));
      return Promise.resolve(answer(init ? { ok: true } : saved));
    }
    return init
      ? new Promise((resolve, reject) => posts.push({ sent: `${url} ${JSON.parse(init.body).path}`, ok: () => resolve(answer({ ok: true, status: 'created' })), fail: () => reject(new Error('lost')) }))
      : Promise.resolve(listRequest ? listRequest(decodeURIComponent(url.slice(9)), listing(url)) : listing(url))
        .then(entries => answer({ entries, truncated: false }));
  };
  // The page's own inline script; the tooltip's loads from `assets/`.
  const replaced = [];
  const history = { state: null, replaceState: (_state, _title, url) => { replaced.push(url); } };
  runInNewContext(/<script>([\s\S]*?)<\/script>/.exec(folderViewerPage(root))[1], { document, fetch, setTimeout, clearTimeout, URL, location: { href }, history });
  await settle();
  const tree = elements.tree.handlers;
  return {
    replaced,
    items, created, elements, states,
    visibleNames: (group = elements.tree) => group.children.map(li => li.children[0].children.at(-1).textContent),
    posts, sent: () => posts.map(post => post.sent),
    click: (name, detail = 1) => tree.click({ target: items[names.indexOf(name)], detail }),
    dblclick: name => tree.dblclick({ target: items[names.indexOf(name)] }),
    key: key => tree.keydown({ key, preventDefault() {} }),
  };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('the page shows the other pages\' tooltips, which it serves beside it, never a native title', async () => {
  const page = folderViewerPage(root);
  assert.match(page, /<link rel="stylesheet" href="assets\/tooltip\.css">/);
  assert.match(page, /<script src="assets\/tooltip\.js"><\/script><\/body>/);
  assert.doesNotMatch(page, /\stitle=|\.title\s*=/);
  const viewer = await start();
  for (const [name, type] of [['tooltip.js', /javascript/], ['tooltip.css', /^text\/css/]]) {
    const asset = await call(viewer, `${viewer.path}assets/${name}`);
    assert.equal(asset.status, 200, name);
    assert.match(asset.headers['content-type'], type);
    assert.equal(asset.headers['content-security-policy'], CSP);
  }
  assert.match((await call(viewer, `${viewer.path}assets/tooltip.js`)).body, /dor-tip/);
  // Only what the build shipped, never a file of the folder.
  await files({ 'a.js': 'a' });
  for (const name of ['a.js', 'folder-viewer.js']) assert.equal((await call(viewer, `${viewer.path}assets/${name}`)).status, 404, name);
  assert.match(page, /id="refresh"[^>]* data-tip="Refresh"/);
  // A name or path is shown verbatim, never read as a hint's [k] shortcuts.
  assert.match(page, /id="root" data-tip-text="/);
  const { created } = await runPage(['report [draft].md']);
  assert.deepEqual(created.map(element => element.attributes['data-tip-text']).filter(Boolean), ['report [draft].md']);
  assert.ok(!created.some(element => 'data-tip' in element.attributes));
});

test('the page sends an activate only once every select in flight has settled', async () => {
  const page = await runPage(['a.txt', 'b.txt']);
  page.click('a.txt');
  page.click('b.txt'); page.click('b.txt', 2); page.dblclick('b.txt');
  await settle();
  assert.deepEqual(page.sent(), ['select a.txt', 'select b.txt']); // selects stay concurrent
  page.posts[1].fail();
  await settle();
  assert.deepEqual(page.sent(), ['select a.txt', 'select b.txt']);
  page.posts[0].ok();
  await settle();
  assert.deepEqual(page.sent(), ['select a.txt', 'select b.txt', 'activate b.txt']);
});

test('the page\'s Enter waits for a select in flight as a double-click does', async () => {
  const page = await runPage(['a.txt']);
  page.click('a.txt');
  page.key('Enter');
  await settle();
  assert.deepEqual(page.sent(), ['select a.txt']);
  page.posts[0].ok();
  await settle();
  assert.deepEqual(page.sent(), ['select a.txt', 'activate a.txt']);
});

test('writes each open as OSC 367, and answers an error for a path the host would refuse', async () => {
  const written = [];
  const open = oscOpen(text => written.push(text));
  assert.deepEqual(await open('/x/a.txt', true), { ok: true, status: 'sent' });
  assert.equal(written.length, 1);
  assert.match(written[0], /^\u001b]367;open;/);
  for (const path of ['/x/line\nbreak.txt', '\\\\server\\share\\a.txt', '/' + 'a'.repeat(2048)]) {
    const result = await open(path, false);
    assert.equal(result.ok, false, path);
    assert.match(result.error, /^Cannot open /);
  }
  assert.equal(written.length, 1);
});


test('answers a page-visible error when JSON escaping makes an open payload too large', async () => {
  const written = [];
  const open = oscOpen(text => written.push(text));
  for (const path of ['/' + '"'.repeat(2047), 'C:' + '\\'.repeat(2046)]) {
    const result = await open(path, false);
    assert.equal(result.ok, false);
    assert.match(result.error, /^Cannot open /);
  }
  assert.deepEqual(written, []);
});

test('restores the view it is handed, parents first, selecting without a preview', async () => {
  const listings = {
    '': [entry('src', 'dir'), entry('README.md', 'file')],
    src: [entry('lib', 'dir'), entry('main.ts', 'file')],
    'src/lib': [entry('a.ts', 'file')],
  };
  // Children before parents, and a folder that is gone: order and absence are the page's to handle.
  const saved = { expanded: ['src/lib', 'gone', 'src'], selected: 'src/lib/a.ts', showIgnored: false };
  const page = await runPage([], { listings, saved });
  for (let i = 0; i < 6; i++) await settle();
  const expanded = page.items.filter(item => item.attributes['aria-expanded'] === 'true');
  assert.equal(expanded.length, 2);
  const selected = page.items.filter(item => item.attributes['aria-selected'] === 'true');
  assert.equal(selected.length, 1);
  assert.equal(page.elements.show.attributes['aria-pressed'], 'false');
  // A restore is not a gesture: no preview opens.
  assert.deepEqual(page.sent(), []);
});

test('reports its view to its process as it changes', async () => {
  const listings = { '': [entry('src', 'dir')], src: [entry('a.ts', 'file')] };
  const page = await runPage(['src'], { listings });
  page.click('src');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(page.states.at(-1), { expanded: ['src'], selected: 'src', showIgnored: true });
});

test('keeps the view the page reports, as relative paths only, and serves it back', async () => {
  const viewer = await start();
  assert.equal((await call(viewer, `${viewer.path}state`)).body, 'null');
  const reported = { expanded: ['src', '../escape', '/abs', 'a\u0007b', 'src/lib'], selected: 'src/lib/a.ts', showIgnored: false };
  assert.equal((await post(viewer, 'state', reported)).status, 200);
  const kept = { expanded: ['src', 'src/lib'], selected: 'src/lib/a.ts', showIgnored: false };
  assert.deepEqual(viewer.viewState(), kept);
  assert.deepEqual(JSON.parse((await call(viewer, `${viewer.path}state`)).body), kept);
  // The same Origin and body rules as select and activate.
  assert.equal((await post(viewer, 'state', reported, { Origin: 'http://evil.test' })).status, 403);
});

test('the page forgets the state its first load was handed from its address, keeping the rest', async () => {
  const handed = await runPage(['a.txt'], { href: 'http://127.0.0.1:1/cap/?x=%20y&rehydrate=%7B%7D#top' });
  assert.deepEqual(handed.replaced, ['http://127.0.0.1:1/cap/?x=%20y#top']);
  assert.deepEqual((await runPage(['a.txt'], { href: 'http://127.0.0.1:1/cap/?x=1' })).replaced, []);
});

test('starts from the view a rehydrate hands it', async () => {
  const initial = readFolderViewState({ expanded: ['src'], selected: null, showIgnored: true });
  const viewer = await startFolderViewer(root, { open: async () => ({ ok: true, status: 'sent' }), initial });
  viewers.push(viewer);
  assert.deepEqual(JSON.parse((await call(viewer, `${viewer.path}state`)).body), initial);
});

test('its dehydrate payload round-trips, dropping expansions until it fits the host bound', () => {
  const state = { expanded: ['src', 'src/lib'], selected: 'README.md', showIgnored: false };
  const content = sequence => /^\u001b]367;(.*)\u0007$/s.exec(sequence)[1];
  assert.deepEqual(readFolderViewState(readDehydrated(parseToolDehydrate(content(folderDehydrateSequence(state))).payload)), state);
  const many = { ...state, expanded: Array.from({ length: 256 }, (_, i) => `dir-${i}/${'x'.repeat(40)}`) };
  const sequence = folderDehydrateSequence(many);
  assert.ok(sequence.length <= TOOL_PAYLOAD_LIMIT + 32);
  const restored = readDehydrated(parseToolDehydrate(content(sequence)).payload);
  assert.ok(restored.expanded.length > 0 && restored.expanded.length < 256);
  assert.deepEqual(restored.expanded, many.expanded.slice(0, restored.expanded.length));
});

/** `dor __view-folder` as a real process: what it prints, until it exits. */
function viewerProcess(dir, env = {}) {
  const runtime = pathToFileURL(join(import.meta.dirname, '../dist/runtime.js')).href;
  const script = `const { runFolderViewer } = await import(${JSON.stringify(runtime)}); process.stdout.write(await runFolderViewer(${JSON.stringify(dir)}));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, DORMOUSE_DEHYDRATE: '', ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => child.on('exit', resolve));
  const announced = new Promise((resolve, reject) => {
    const check = () => {
      const serve = /\u001b]367;serve;([^\u0007]*)\u0007/.exec(output);
      if (serve) { child.stdout.off('data', check); resolve(JSON.parse(serve[1])); }
    };
    child.stdout.on('data', check);
    child.on('exit', () => reject(new Error(`exited before announcing: ${output}`)));
  });
  return { child, exited, announced, output: () => output };
}

test('a real viewer declares itself safe to stop, writes its view on Ctrl+C, and reopens from it', { skip: process.platform === 'win32' ? 'SIGINT cannot be sent to a Windows child' : false }, async () => {
  await files({ src: null, 'src/lib': null, 'src/lib/a.ts': '' });
  const first = viewerProcess(root);
  const serve = await first.announced;
  assert.equal(serve.dehydrate, true);
  const viewer = { port: serve.port, path: serve.path };
  const view = { expanded: ['src', 'src/lib'], selected: 'src/lib/a.ts', showIgnored: false };
  assert.equal((await post(viewer, 'state', view)).status, 200);
  first.child.kill('SIGINT');
  await first.exited;
  const payload = /\u001b]367;dehydrate;([^\u0007]*)\u0007/.exec(first.output())?.[1];
  assert.ok(payload, first.output());
  assert.deepEqual(readDehydrated(payload), view);

  // Rehydrated: the view its page's first request was handed; anything else
  // it cannot read starts collapsed, and so does a later request's.
  const handed = (path, held) => `${path}?rehydrate=${encodeURIComponent(held)}`;
  for (const [first, expected] of [[handed, view], [path => handed(path, 'garbage'), null], [path => `${path}?rehydrate=`, null], [path => path, null]]) {
    const next = viewerProcess(root, { DORMOUSE_DEHYDRATE: payload });
    try {
      const announced = await next.announced;
      const page = { port: announced.port, path: announced.path };
      assert.equal((await call(page, first(announced.path, payload))).status, 200);
      assert.equal((await call(page, handed(announced.path, payload))).status, 200);
      const state = await call(page, `${announced.path}state`);
      assert.deepEqual(JSON.parse(state.body), expected);
    } finally {
      next.child.kill('SIGINT');
      await next.exited;
    }
  }
});

for (const staleResult of ['listing', 'error']) {
  test('a newer folder refresh wins over an older ' + staleResult, async () => {
    const pending = [];
    let defer = false;
    const page = await runPage(['initial.txt'], { listRequest: (_dir, entries) => defer
      ? new Promise((resolve, reject) => pending.push({ resolve, reject })) : entries });
    defer = true;
    page.elements.refresh.handlers.click();
    page.elements.refresh.handlers.click();
    pending[1].resolve([entry('new.txt', 'file')]);
    await settle();
    if (staleResult === 'error') pending[0].reject(new Error('old failure'));
    else pending[0].resolve([entry('old.txt', 'file')]);
    await settle();
    assert.deepEqual(page.visibleNames(), ['new.txt']);
    assert.equal(page.elements.status.textContent, '');
  });
}

test('refresh supersedes an expanded folder listing still in flight', async () => {
  const pending = [];
  const listings = { '': [entry('src', 'dir')], src: [] };
  const page = await runPage(['src'], { listings, listRequest: (dir, entries) => dir === 'src'
    ? new Promise(resolve => pending.push(resolve)) : entries });
  page.click('src');
  page.elements.refresh.handlers.click();
  assert.equal(pending.length, 2, 'refresh reads expanded folders even during their first load');
  pending[1]([entry('new.ts', 'file')]);
  await settle();
  pending[0]([entry('old.ts', 'file')]);
  await settle();
  assert.deepEqual(page.visibleNames(page.elements.tree.children[0].children[1]), ['new.ts']);
});
