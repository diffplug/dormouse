import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { load } from './bundle.mjs';

// A framed page's globals: the host is the parent window, and the viewer's
// `state` route answers every report.
const listeners = {}, posted = [];
const parent = { postMessage: message => posted.push(message) };
globalThis.window = { parent, addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); } };
globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
const { documentSession } = await load('../viewer/document-session.ts');
beforeEach(() => {
  for (const key of Object.keys(listeners)) delete listeners[key];
  posted.length = 0;
});

const send = data => {
  for (const fn of listeners.message) fn({ source: parent, origin: 'http://host', data: { dorTool: 1, connection: 'c', ...data } });
};
/** What `find` returns once it returns something, failing as `what` if it never does. */
async function until(find, what) {
  for (let i = 0; i < 100; i++) {
    const found = find();
    if (found) return found;
    await setImmediate();
  }
  assert.fail(what);
}
const reply = (kind = 'saved') => until(() => posted.find(m => m.kind === kind), `host ${kind} request did not answer`);
function session(save, position, read, afterApply) {
  const held = { text: '' }, errors = [], writes = [];
  const doc = documentSession({
    snapshot: () => ({ content: held.text, mark: held.text }),
    holds: mark => mark === held.text,
    apply(text) { held.text = text; afterApply?.(); },
  }, { report() {}, fail: error => errors.push(error) }, {
    load: () => read ? read() : Promise.resolve({ content: 'original', version: 'v1', name: 'doc.md' }),
    save: async (text, version) => { writes.push([text, version]); return save ? save() : { version: 'v2' }; },
  }, position);
  const edit = text => { held.text = text; doc.changed(); };
  return { doc, errors, writes, edit, held };
}

test('host save and keyboard save write the page document at its current revision', async () => {
  const { doc, writes, edit } = session();
  send({ kind: 'connect' });
  assert.equal(posted.length, 0, 'loading is not reported clean');
  await doc.load();
  edit('first edit');
  assert.equal(posted.at(-1).dirty, true, 'dirty state reaches the host immediately');
  send({ kind: 'save', request: 'r' });
  assert.equal((await reply()).dirty, false);
  assert.deepEqual(writes, [['first edit', 'v1']]);

  edit('second edit');
  let prevented = false;
  for (const fn of listeners.keydown) fn({ ctrlKey: true, key: 's', preventDefault() { prevented = true; } });
  await doc.write(); // joins the keyboard's in-flight save
  assert.equal(prevented, true);
  assert.deepEqual(writes, [['first edit', 'v1'], ['second edit', 'v2']]);
  assert.equal(doc.dirty(), false);
});

test('edits made during a host save remain dirty so navigation cannot discard them', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { doc, edit } = session(() => pending);
  await doc.load();
  edit('saved edit');
  send({ kind: 'connect' });
  send({ kind: 'save', request: 'r' });
  edit('newer edit');
  finish({ version: 'v2' });
  assert.equal((await reply()).dirty, true);
  assert.equal(doc.dirty(), true);
});

test('a failed host save reports its error and leaves the document dirty', async () => {
  const { doc, edit, errors } = session(() => { throw new Error('file changed on disk'); });
  await doc.load();
  edit('unsaved');
  send({ kind: 'connect' });
  send({ kind: 'save', request: 'r' });
  assert.deepEqual(await reply(), { dorTool: 1, connection: 'c', kind: 'saved', request: 'r', dirty: true, error: 'file changed on disk' });
  assert.equal(errors.at(-1), 'file changed on disk');
});

test('the host can restore and read the document position through the same session', async () => {
  let position = { mode: 'rich-text', top: 0 };
  const { doc } = session(undefined, { read: () => position, apply: value => { position = value; } });
  await doc.load();
  send({ kind: 'connect' });
  send({ kind: 'view-apply', request: 'position', position: { mode: 'source', top: 320 } });
  assert.deepEqual((await reply('view')).position, { mode: 'source', top: 320 });
});

for (const saveWhileLoading of [false, true]) {
  test('reload preserves edits made while disk is being read' + (saveWhileLoading ? ', even if saved' : ''), async () => {
    const gate = Promise.withResolvers();
    let reads = 0;
    const { doc, edit, held, errors, writes } = session(undefined, undefined, () => ++reads === 1
      ? Promise.resolve({ content: 'original', version: 'v1', name: 'doc.md' }) : gate.promise);
    await doc.load();
    const reloading = doc.reload();
    edit('new edit');
    if (saveWhileLoading) await doc.write();
    gate.resolve({ content: 'old disk snapshot', version: 'v1', name: 'doc.md' });
    await reloading;
    assert.equal(held.text, 'new edit');
    assert.equal(doc.dirty(), !saveWhileLoading);
    assert.match(errors.at(-1), /changed.*reload/i);
    edit('later edit');
    await doc.write();
    assert.deepEqual(writes.at(-1), ['later edit', saveWhileLoading ? 'v2' : 'v1']);
  });
}

test('repeated reloads share one read instead of applying stale responses out of order', async () => {
  const gate = Promise.withResolvers();
  let reads = 0;
  const { doc, held } = session(undefined, undefined, () => ++reads === 1
    ? Promise.resolve({ content: 'original', version: 'v1', name: 'doc.md' }) : gate.promise);
  await doc.load();
  const first = doc.reload();
  const second = doc.reload();
  assert.equal(reads, 2);
  gate.resolve({ content: 'fresh', version: 'fresh-version', name: 'doc.md' });
  await Promise.all([first, second]);
  assert.equal(held.text, 'fresh');
  assert.equal(doc.dirty(), false);
});

for (const answer of ['cancel', 'discard']) {
  test('concurrent dirty reloads share one discard prompt: ' + answer, async () => {
    let close;
    let shown = 0;
    const dialog = { returnValue: '', addEventListener: (_name, fn) => { close = fn; }, showModal: () => { shown++; } };
    globalThis.document = { getElementById: () => dialog, querySelector: () => null };
    const { doc, edit, held } = session();
    await doc.load();
    edit('unsaved');
    const first = doc.reload(), second = doc.reload();
    assert.equal(shown, 1);
    dialog.returnValue = answer;
    close();
    await Promise.all([first, second]);
    assert.equal(held.text, answer === 'discard' ? 'original' : 'unsaved');
    assert.equal(doc.dirty(), answer === 'cancel');
  });
}

test('edits immediately after applying a reload are never rebased as saved', async () => {
  let applies = 0;
  const { doc, edit, held } = session(undefined, undefined, undefined, () => {
    if (++applies > 1) queueMicrotask(() => edit('edit after reload'));
  });
  await doc.load();
  await doc.reload();
  assert.equal(held.text, 'edit after reload');
  assert.equal(doc.dirty(), true);
});

test('a document whose first load fails reports clean, since it holds no edit', async () => {
  const { requests, restore } = recordRequests();
  try {
    const { doc, errors } = session(undefined, undefined, () => Promise.reject(new Error('This editor supports UTF-8 text.')));
    await doc.load();
    for (let i = 0; i < 10; i++) await setImmediate();
    assert.deepEqual(errors, ['This editor supports UTF-8 text.']);
    assert.deepEqual(requests.map(([url, body]) => [url, body.dirty]), [['state', false]]);
  } finally { restore(); }
});

/** Each request's URL, body, and `keepalive`, answered as the default `fetch` answers. */
function recordRequests() {
  const requests = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { requests.push([url, init?.body && JSON.parse(init.body), init?.keepalive]); return fetch(url, init); };
  return { requests, restore: () => { globalThis.fetch = fetch; } };
}
const settle = async () => { for (let i = 0; i < 10; i++) await setImmediate(); };

test('a page names itself in each report, tells its viewer as it goes, and returns from the back/forward cache as a new page', async () => {
  const { requests, restore } = recordRequests();
  try {
    const { doc, edit } = session();
    await doc.load();
    edit('unsaved');
    await settle();
    const [[, loaded], [, edited]] = requests;
    assert.match(loaded.page, /^[0-9a-f]{32}$/);
    assert.deepEqual([loaded, edited], [{ page: loaded.page, dirty: false }, { page: loaded.page, dirty: true }]);
    for (const fn of listeners.pagehide) fn({ persisted: true });
    assert.deepEqual(requests.at(-1), ['state', { page: loaded.page, left: true }, true], 'sent at once, outliving the page');
    for (const fn of listeners.pageshow) fn({ persisted: false });
    await settle();
    assert.equal(requests.length, 3, 'a first show is no return');
    for (const fn of listeners.pageshow) fn({ persisted: true });
    await settle();
    const [url, restored, keepalive] = requests.at(-1);
    assert.deepEqual([url, restored.dirty, keepalive], ['state', true, false]);
    assert.match(restored.page, /^[0-9a-f]{32}$/);
    assert.notEqual(restored.page, loaded.page);
  } finally { restore(); }
});

test('a state report is retried until it lands, one at a time, carrying the page\'s latest state', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reports = [], fetch = globalThis.fetch;
  globalThis.fetch = (url, init) => url !== 'state' ? fetch(url, init) : new Promise((answer, fail) => reports.push({
    dirty: JSON.parse(init.body).dirty, answer: () => answer({ ok: true, json: async () => ({}) }), fail: () => fail(new TypeError('Failed to fetch')),
  }));
  try {
    const { doc, edit, errors } = session();
    await doc.load();
    let reported = false;
    void doc.reported().then(() => { reported = true; });
    (await until(() => reports[0], 'the first report was not sent')).fail();
    edit('unsaved');
    edit('original'); // undone before the retry: back to clean
    edit('unsaved again');
    await settle();
    assert.equal(reports.length, 1, 'nothing more while one is under way');
    t.mock.timers.tick(1000);
    const retried = await until(() => reports[1], 'the failed report was not retried');
    assert.equal(retried.dirty, true, 'the retry carries the latest state');
    retried.answer();
    await settle();
    assert.equal(reported, true);
    assert.equal(reports.length, 2, 'what landed is what the page holds');
    assert.deepEqual(errors, [], 'a failure that recovers is no document error');
  } finally { globalThis.fetch = fetch; }
});

/** A page served by a viewer that answers host saves, or (`marked: false`)
 * one that does not, as the playground serves it; `polls` holds each poll,
 * which stays open until the test answers it. Call `restore` once the page's
 * last poll is open. */
async function hostSavePage(marked, save) {
  const polls = [], requests = [];
  const fetch = globalThis.fetch, document = globalThis.document;
  globalThis.document = { querySelector: selector => marked && selector === 'meta[name="dor-host-save"]' ? {} : null };
  globalThis.fetch = (url, init) => {
    requests.push(url);
    if (url !== 'save-poll') return fetch(url, init);
    return new Promise((answer, fail) => polls.push({ body: JSON.parse(init.body), answer: value => answer({ ok: true, json: async () => value }), fail: () => fail(new TypeError('Failed to fetch')) }));
  };
  const restore = () => { globalThis.fetch = fetch; globalThis.document = document; };
  const page = session(save);
  await page.doc.load();
  return { ...page, polls, requests, restore };
}
const nextPoll = (polls, count) => until(() => polls[count - 1], `poll ${count} was not sent`);
/** A poll's outcome, without the page it names. */
const outcome = ({ body: { page, ...rest } }) => rest;

test('a page its viewer marks saves when its poll asks, and its next poll reports the outcome', async () => {
  const { edit, writes, polls, restore } = await hostSavePage(true);
  edit('unsaved');
  const { page } = (await nextPoll(polls, 1)).body;
  assert.deepEqual((await nextPoll(polls, 1)).body, { page }, 'each poll names its page');
  assert.match(page, /^[0-9a-f]{32}$/);
  polls[0].answer({ save: 7 });
  assert.deepEqual((await nextPoll(polls, 2)).body, { page, saved: 7, dirty: false });
  assert.deepEqual(writes, [['unsaved', 'v1']]);
  restore();
});

test('a failed page save reports its error and dirty state to the viewer', async () => {
  const { edit, polls, restore } = await hostSavePage(true, () => { throw new Error('The file changed on disk.'); });
  edit('unsaved');
  (await nextPoll(polls, 1)).answer({ save: 1 });
  assert.deepEqual(outcome(await nextPoll(polls, 2)), { saved: 1, error: 'The file changed on disk.', dirty: true });
  restore();
});

test('a page its viewer does not mark never polls', async () => {
  const { requests, restore } = await hostSavePage(false);
  for (let i = 0; i < 10; i++) await setImmediate();
  restore();
  assert.equal(requests.includes('save-poll'), false);
});

/** Fails `polls[count - 1]` and checks the page polls again `delay` ms later, not sooner. */
async function retriedAfter(t, polls, count, delay) {
  polls[count - 1].fail();
  for (let i = 0; i < 10; i++) await setImmediate();
  t.mock.timers.tick(delay - 1);
  for (let i = 0; i < 10; i++) await setImmediate();
  assert.equal(polls.length, count, `no retry before ${delay} ms`);
  t.mock.timers.tick(1);
  return nextPoll(polls, count + 1);
}

test('a failed poll is retried after a delay that doubles to 10 s and resets on success', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { polls, restore } = await hostSavePage(true);
  await nextPoll(polls, 1);
  let count = 1;
  for (const delay of [1000, 2000, 4000, 8000, 10000, 10000]) await retriedAfter(t, polls, count++, delay);
  polls[count - 1].answer({});
  await nextPoll(polls, ++count);
  await retriedAfter(t, polls, count, 1000);
  restore();
});

test('an outcome the page owes survives a failed poll', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { edit, polls, restore } = await hostSavePage(true);
  edit('unsaved');
  (await nextPoll(polls, 1)).answer({ save: 3 });
  const owed = (await nextPoll(polls, 2)).body;
  assert.deepEqual(outcome({ body: owed }), { saved: 3, dirty: false });
  assert.deepEqual((await retriedAfter(t, polls, 2, 1000)).body, owed);
  polls[2].answer({});
  assert.deepEqual(outcome(await nextPoll(polls, 4)), {}, 'delivered once, then dropped');
  restore();
});
