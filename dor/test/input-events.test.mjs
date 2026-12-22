import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeInputEvents, validateInputEvents } from '../dist/input-events.js';

test('cursor keys use the terminal mode while literal text and other keys stay unchanged', () => {
  const events = [{ text: '\x1b[A' }, { key: 'up' }, { key: 'tab' }];
  assert.equal(validateInputEvents(events).ok, true);
  assert.deepEqual(encodeInputEvents(events, true), [{ kind: 'text', data: '\x1b[A' }, { kind: 'key', data: '\x1bOA' }, { kind: 'key', data: '\t' }]);
  assert.equal(encodeInputEvents(events, false)[1].data, '\x1b[A');
});

test('validation rejects the whole batch for any malformed event', () => {
  for (const events of [
    'enter', [], [null], ['enter'], [[]], [{}], [{ text: 'a', key: 'enter' }], [{ text: 1 }], [{ key: 1 }], [{ data: 'a' }],
    [{ text: 'ok' }, { key: 'f13' }],
  ]) {
    assert.equal(validateInputEvents(events).ok, false, JSON.stringify(events));
  }
  assert.deepEqual(validateInputEvents([{ text: '' }, { key: ' Ctrl-C ' }]), { ok: true, value: [{ text: '' }, { key: ' Ctrl-C ' }] });
});
