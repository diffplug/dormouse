import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forgetRehydrateParam, rehydrateParam } from '../dist/shared.js';

test('a request URL\'s rehydrate parameter comes back decoded, beside any other query, and nothing without one', async () => {
  const held = '{"v":1,"state":{"top":1.5,"q":"a b&c+d/é"},"fragment":"set up"}';
  assert.equal(rehydrateParam(`/cap/view?rehydrate=${encodeURIComponent(held)}`), held);
  assert.equal(rehydrateParam(`/cap/view?x=1&rehydrate=${encodeURIComponent(held)}#top`), held);
  for (const url of ['/cap/view', '/cap/view?x=1', '/cap/view#rehydrate=1']) assert.equal(rehydrateParam(url), undefined, url);
});

test('a page forgets the rehydrate parameter from its address, keeping the rest as spelled', async () => {
  const replaced = [];
  globalThis.history = { state: { kept: true }, replaceState: (state, _title, url) => { replaced.push([state, url]); } };
  try {
    for (const [href, expected] of [
      ['http://127.0.0.1:1/cap/view?a=%20b&rehydrate=%7B%7D#h', 'http://127.0.0.1:1/cap/view?a=%20b#h'],
      ['http://127.0.0.1:1/cap/view?rehydrate=%7B%7D', 'http://127.0.0.1:1/cap/view'],
      ['http://127.0.0.1:1/cap/view?a=1', null],
    ]) {
      replaced.length = 0;
      globalThis.location = { href };
      forgetRehydrateParam();
      assert.deepEqual(replaced, expected === null ? [] : [[{ kept: true }, expected]], href);
    }
  } finally { delete globalThis.history; delete globalThis.location; }
});
