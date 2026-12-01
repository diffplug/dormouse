import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { editorPages, pageId } from '../dist/host-save.js';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());
const open = () => new AbortController().signal;
/** Whether `promise` has settled, after pending callbacks run. */
async function settled(promise) {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  await setImmediate();
  return done;
}

test('several pages: clean only when every page asked ends clean, else the first error', async () => {
  const saves = editorPages(() => {});
  const pages = [saves.poll({}, open()), saves.poll({}, open())];
  const reply = saves.request();
  assert.deepEqual(await Promise.all(pages), [{ save: 1 }, { save: 2 }]);
  const reporting = saves.poll({ saved: 1, dirty: false }, open());
  assert.equal(await settled(reply), false);
  saves.poll({ saved: 1, dirty: false }, open()); // the same outcome again, after a failed poll
  assert.equal(await settled(reply), false, 'a repeated outcome is not another page');
  saves.poll({ saved: 2, dirty: true, error: 'The file changed on disk.' }, open());
  assert.deepEqual(await reply, { dirty: true, error: 'The file changed on disk.' });
  assert.equal(await settled(reporting), false, 'the reporting poll waits for the next request');

  // A page that connects during a request is asked too, and a newer edit is not clean.
  const later = editorPages(() => {});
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
  const saves = editorPages(() => {});
  const gone = new AbortController();
  saves.poll({}, gone.signal);
  gone.abort();
  saves.poll({}, AbortSignal.abort()); // a page that left before its poll was read
  const reply = saves.request();
  mock.timers.tick(999);
  assert.equal(await settled(reply), false);
  mock.timers.tick(1);
  assert.deepEqual(await reply, { dirty: true, error: 'The editor is not connected.' });

  const late = saves.request();
  await setImmediate();
  assert.deepEqual(await saves.poll({}, open()), { save: 1 });
  saves.poll({ saved: 1, dirty: false }, open());
  assert.deepEqual(await late, { dirty: false });
});

test('a page that never answers fails the request before the host\'s deadline', async () => {
  const saves = editorPages(() => {});
  saves.poll({}, open());
  const reply = saves.request();
  mock.timers.tick(9_999);
  assert.equal(await settled(reply), false);
  mock.timers.tick(1);
  assert.deepEqual(await reply, { dirty: true, error: 'The editor did not finish saving in time.' });

  // Its outcome, arriving during the next request after a retried poll,
  // answers nothing: that request asks the page afresh.
  const next = saves.request();
  assert.deepEqual(await saves.poll({ saved: 1, dirty: false }, open()), { save: 2 });
  assert.equal(await settled(next), false, 'the late outcome does not count for the new ask');
  saves.poll({ saved: 2, dirty: true, error: 'Disk full' }, open());
  assert.deepEqual(await next, { dirty: true, error: 'Disk full' });
});

test('the Tool is dirty while any page last reported dirty, heard on the first report, each change, and each dirty report', () => {
  const states = [];
  const pages = editorPages(dirty => states.push(dirty));
  const a = pageId(), b = pageId();
  pages.report(a, false);
  pages.report(a, false);
  assert.deepEqual(states, [false], 'the first report, clean, is heard once');
  pages.report(a, true);
  pages.report(b, false); // b loads the same document
  assert.deepEqual(states, [false, true], 'a still holds edits');
  // The host recorded the Tool clean after a save that b, gone without leaving, never answered.
  pages.report(b, true);
  pages.report(a, false);
  pages.report(a, true);
  assert.deepEqual(states, [false, true, true, true], 'a\'s new edits are heard though the Tool never read clean');
  pages.report(a, false);
  pages.report(b, false);
  assert.deepEqual(states, [false, true, true, true, false]);
});

test('a report with a bad page id or a non-boolean state is refused', () => {
  const pages = editorPages(() => {});
  for (const id of [undefined, 7, 'short', 'A'.repeat(32), 'a'.repeat(33)]) assert.throws(() => pages.report(id, true), { status: 400 });
  for (const dirty of [undefined, 'yes', 1]) assert.throws(() => pages.report(pageId(), dirty), { status: 400 });
});
