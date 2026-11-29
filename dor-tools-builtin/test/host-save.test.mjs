import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { parseToolAnnounce } from 'dor-tools-lib/osc';
import { startFileViewer } from '../dist/file-viewer.js';
import { startFolderViewer } from '../dist/folder-viewer.js';
import { hostSaves } from '../dist/host-save.js';
import { viewerAnnouncement } from '../dist/viewer-http.js';

const open = () => new AbortController().signal;
/** Whether `promise` has settled, after pending callbacks run. */
async function settled(promise) {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  await setImmediate();
  return done;
}

test('one page: asked to save, and its clean outcome answers the host', async () => {
  const saves = hostSaves({ holdMs: 50 });
  const asked = saves.poll(undefined, open());
  const reply = saves.request();
  assert.deepEqual(await asked, { save: 1 });
  assert.equal(await settled(reply), false);
  const next = saves.poll({ saved: 1, dirty: false }, open());
  assert.deepEqual(await reply, { dirty: false });
  assert.equal(await settled(next), false, 'the reporting poll waits for the next request');
});

test('several pages: clean only when every page asked ends clean, else the first error', async () => {
  const saves = hostSaves({ holdMs: 50 });
  const pages = [saves.poll({}, open()), saves.poll({}, open())];
  const reply = saves.request();
  assert.deepEqual(await Promise.all(pages), [{ save: 1 }, { save: 2 }]);
  saves.poll({ saved: 1, dirty: false }, open());
  assert.equal(await settled(reply), false);
  saves.poll({ saved: 1, dirty: false }, open()); // the same outcome again, after a failed poll
  assert.equal(await settled(reply), false, 'a repeated outcome is not another page');
  saves.poll({ saved: 2, dirty: true, error: 'The file changed on disk.' }, open());
  assert.deepEqual(await reply, { dirty: true, error: 'The file changed on disk.' });

  // A page that connects during a request is asked too, and a newer edit is not clean.
  const later = hostSaves({ holdMs: 50 });
  const waiting = later.poll({}, open());
  const second = later.request();
  assert.deepEqual(await waiting, { save: 1 });
  assert.deepEqual(await later.poll({}, open()), { save: 2 });
  later.poll({ saved: 1, dirty: false }, open());
  assert.equal(await settled(second), false);
  later.poll({ saved: 2, dirty: true }, open());
  assert.deepEqual(await second, { dirty: true });
});

test('no page connected is an error, after a page between polls had its chance', async () => {
  const saves = hostSaves({ holdMs: 50, graceMs: 20 });
  const gone = new AbortController();
  saves.poll({}, gone.signal);
  gone.abort();
  saves.poll({}, AbortSignal.abort()); // a page that left before its poll was read
  assert.deepEqual(await saves.request(), { dirty: true, error: 'The editor is not connected.' });

  const late = saves.request();
  await setImmediate();
  assert.deepEqual(await saves.poll({}, open()), { save: 1 });
  saves.poll({ saved: 1, dirty: false }, open());
  assert.deepEqual(await late, { dirty: false });
});

test('a page that never answers fails the request before the host\'s deadline', async () => {
  const saves = hostSaves({ holdMs: 50, roundMs: 20 });
  saves.poll({}, open());
  assert.deepEqual(await saves.request(), { dirty: true, error: 'The editor did not finish saving in time.' });

  // Its outcome, arriving after a retried poll, answers nothing: not the next
  // request, which asks the page afresh.
  const waiting = saves.poll({ saved: 1, dirty: false }, open());
  const next = saves.request();
  assert.deepEqual(await waiting, { save: 2 });
  assert.equal(await settled(next), false, 'the late outcome does not count for the new ask');
  saves.poll({ saved: 2, dirty: true, error: 'Disk full' }, open());
  assert.deepEqual(await next, { dirty: true, error: 'Disk full' });
});

let root;
const viewers = [];
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'dor-host-save-'))); });
afterEach(async () => {
  await Promise.all(viewers.splice(0).map(v => v.close()));
  await rm(root, { recursive: true, force: true });
});
async function start(name, contents = 'text\n') {
  await writeFile(join(root, name), contents);
  const viewer = await startFileViewer(join(root, name));
  viewers.push(viewer);
  return viewer;
}
function send(viewer, path, { method = 'POST', origin = `http://127.0.0.1:${viewer.port}`, body = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: viewer.port, path, method,
      headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? JSON.stringify(body) : undefined);
  });
}
const route = (viewer, name) => viewer.path.replace(/view$/, name);

test('an editable viewer announces save and marks its page; a view-only one does neither', async () => {
  const text = await start('notes.txt');
  assert.equal(parseToolAnnounce(viewerAnnouncement(text, text.target).split('\x1b]367;')[1].slice(0, -1)).save, route(text, 'host-save'));
  assert.match((await send(text, text.path, { method: 'GET', origin: '' })).body, /<head><meta name="dor-host-save">/);
  const html = await start('page.html', '<h1>hi</h1>');
  assert.equal(html.save, undefined);
  assert.equal(parseToolAnnounce(viewerAnnouncement(html, html.target).split('\x1b]367;')[1].slice(0, -1)).save, undefined);
  assert.equal((await send(html, html.path.replace(/file\/.*$/, 'host-save'), { origin: '', body: { v: 1 } })).status, 403);
  // The folder viewer's POSTs still require its own Origin, on this route too.
  const folder = await startFolderViewer(root, { open: async () => ({ ok: true, status: 'sent' }) });
  viewers.push(folder);
  assert.equal((await send(folder, `${folder.path}host-save`, { origin: '', body: { v: 1 } })).status, 403);
});

test('the host\'s request reaches the page through its poll, and only the host and the page can reach either', async () => {
  const viewer = await start('notes.txt');
  const poll = send(viewer, route(viewer, 'save-poll'));
  await setImmediate();
  const host = send(viewer, viewer.save, { origin: '', body: { v: 1 } });
  assert.deepEqual(JSON.parse((await poll).body), { save: 1 });
  // The reporting poll stays open until the viewer closes.
  send(viewer, route(viewer, 'save-poll'), { body: { saved: 1, dirty: false } }).catch(() => {});
  assert.deepEqual(await host, { status: 200, body: '{"v":1,"dirty":false}' });

  for (const origin of ['', 'null', 'https://elsewhere.test']) {
    assert.equal((await send(viewer, route(viewer, 'save-poll'), { origin })).status, 403, `poll with Origin ${origin}`);
  }
  for (const origin of [`http://127.0.0.1:${viewer.port}`, 'null', 'https://elsewhere.test']) {
    assert.equal((await send(viewer, viewer.save, { origin, body: { v: 1 } })).status, 403, `host save with Origin ${origin}`);
  }
  const forged = viewer.save.replace(/^\/[0-9a-f]{8}/, '/00000000');
  assert.equal((await send(viewer, forged, { origin: '', body: { v: 1 } })).status, 403);
  assert.equal((await send(viewer, '/host-save', { origin: '', body: { v: 1 } })).status, 403);
  assert.equal((await send(viewer, viewer.save, { origin: '', body: { v: 2 } })).status, 400);
});
