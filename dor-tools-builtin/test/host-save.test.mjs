import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { editorPages, pageId } from '../dist/host-save.js';

beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
afterEach(() => mock.timers.reset());
const open = () => new AbortController().signal;
const A = pageId(), B = pageId(), C = pageId();
/** A viewer's pages, with each `onDirty` it heard. */
function viewer() {
  const states = [];
  return { pages: editorPages(dirty => states.push(dirty)), states };
}
/** Whether `promise` has settled, after pending callbacks run. */
async function settled(promise) {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  await setImmediate();
  return done;
}
/** `promise`'s value, failing at once rather than waiting when it is still pending. */
async function now(promise) {
  assert.equal(await settled(promise), true, 'still pending');
  return promise;
}

test('the Tool is dirty while any page is: one page saving leaves another\'s edits reported', () => {
  const { pages, states } = viewer();
  pages.report(A, false);
  assert.deepEqual(states, [false], 'the first report, clean, is heard');
  pages.report(B, false);
  pages.report(A, true);
  pages.report(B, true);
  pages.report(B, false); // B saves
  assert.deepEqual(states, [false, true], 'A still holds edits');
  pages.report(A, false);
  assert.deepEqual(states, [false, true, false]);
});

test('with no page dirty or polling a host save is clean at once', async () => {
  const { pages } = viewer();
  pages.report(A, false);
  assert.deepEqual(await now(pages.request()), { dirty: false });
});

test('a polling page is asked though its dirty report never arrived, and the reply is its outcome', async () => {
  const { pages, states } = viewer();
  const poll = pages.poll({ page: A }, open());
  const reply = pages.request();
  assert.deepEqual(await now(poll), { save: 1 });
  pages.poll({ page: A, saved: 1, dirty: true, error: 'Disk full' }, open());
  assert.deepEqual(await now(reply), { dirty: true, error: 'Disk full' });
  assert.deepEqual(states, [], 'an outcome is no state report');

  // A page that starts polling during a request is asked too.
  pages.report(B, true);
  const second = pages.request();
  assert.deepEqual(await now(pages.poll({ page: C }, open())), { save: 3 });
  assert.deepEqual(await now(pages.poll({ page: B }, open())), { save: 2 });
  pages.poll({ page: B, saved: 2, dirty: false }, open());
  pages.poll({ page: C, saved: 3, dirty: false }, open());
  assert.deepEqual(await now(second), { dirty: false });
});

test('a host save asks every dirty page, waiting for one between polls, and is clean only when each ends clean', async () => {
  const { pages } = viewer();
  pages.report(A, true);
  pages.report(B, true);
  const polling = pages.poll({ page: A }, open());
  const reply = pages.request();
  assert.deepEqual(await now(polling), { save: 1 });
  mock.timers.tick(5_000); // B is between polls
  assert.deepEqual(await now(pages.poll({ page: B }, open())), { save: 2 }, 'asked as it polls');
  pages.poll({ page: A, saved: 1, dirty: false }, open());
  assert.equal(await settled(reply), false, 'B has not answered');
  pages.poll({ page: A, saved: 1, dirty: false }, open()); // the same outcome again, after a failed poll
  pages.poll({ page: B, saved: 2, dirty: true, error: 'The file changed on disk.' }, open());
  assert.deepEqual(await now(reply), { dirty: true, error: 'The file changed on disk.' });
});

test('a page whose answer was lost is asked again as it polls, and one turning dirty mid-request is asked too', async () => {
  const { pages } = viewer();
  pages.report(A, true);
  const lost = pages.poll({ page: A }, open());
  const reply = pages.request();
  assert.deepEqual(await now(lost), { save: 1 });
  assert.deepEqual(await now(pages.poll({ page: A }, open())), { save: 1 }, 'the same ask, its outcome still owed');
  pages.report(B, true);
  assert.deepEqual(await now(pages.poll({ page: B }, open())), { save: 2 });
  pages.poll({ page: A, saved: 1, dirty: false }, open());
  assert.equal(await settled(reply), false);
  pages.report(B, false); // B saved on its own: it owes nothing
  assert.deepEqual(await now(reply), { dirty: false });
});

test('a dirty page gone silent keeps the Tool dirty, and a host save ends dirty at its deadline', async () => {
  const { pages, states } = viewer();
  pages.report(A, true);
  pages.report(B, false);
  const gone = new AbortController();
  pages.poll({ page: A }, gone.signal);
  gone.abort(); // its tunnel dropped
  mock.timers.tick(60_000);
  assert.deepEqual(states, [true]);
  const reply = pages.request();
  mock.timers.tick(9_999);
  assert.equal(await settled(reply), false);
  mock.timers.tick(1);
  assert.deepEqual(await now(reply), { dirty: true, error: 'The editor did not finish saving in time.' });
  assert.deepEqual(states, [true]);

  // Its outcome, arriving during the next request after a retried poll,
  // answers nothing: that request asks the page afresh.
  const next = pages.request();
  assert.deepEqual(await now(pages.poll({ page: A, saved: 1, dirty: false }, open())), { save: 2 });
  assert.equal(await settled(next), false, 'the late outcome does not count for the new ask');
  pages.poll({ page: A, saved: 2, dirty: true, error: 'Disk full' }, open());
  assert.deepEqual(await now(next), { dirty: true, error: 'Disk full' });
});

test('a page that leaves takes its edits with it, its late reports count for nothing, and its reload reads clean', async () => {
  const { pages, states } = viewer();
  pages.report(A, true);
  const asked = pages.request();
  pages.report(A, 'left'); // discarded: the frame reloads without saving
  assert.deepEqual(await now(asked), { dirty: false }, 'a page that left answers no ask');
  pages.report(A, true); // a report it sent before leaving, arriving late
  assert.deepEqual(states, [true, false]);
  pages.report(B, false); // the reloaded page
  assert.deepEqual(await now(pages.request()), { dirty: false });
  pages.report(C, true); // restored from the back/forward cache as a new page
  assert.deepEqual(states, [true, false, true]);
});

test('page ids are checked, and one viewer tracks a bounded number of pages', async () => {
  const { pages } = viewer();
  for (const id of [undefined, 7, 'short', A.toUpperCase(), `${A}0`]) {
    assert.throws(() => pages.report(id, true), { status: 400 });
    assert.throws(() => pages.poll({ page: id }, open()), { status: 400 });
  }
  assert.throws(() => pages.report(A, 'yes'), { status: 400 });
  for (let i = 0; i < 64; i++) pages.report(pageId(), true);
  assert.throws(() => pages.report(A, true), { status: 429 });
  assert.throws(() => pages.poll({ page: A }, open()), { status: 429 });
});
