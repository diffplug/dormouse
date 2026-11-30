import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectToolFrame } from '../dist/frame.js';

/** A frame's window: its parent records posts, and `deliver` plays a message event. */
function scope() {
  const window = new EventTarget();
  const posted = [];
  window.parent = { postMessage: (message, origin) => posted.push({ message, origin }) };
  window.deliver = (data, { origin = 'http://host.test', source = window.parent } = {}) =>
    window.dispatchEvent(Object.assign(new Event('message'), { data, origin, source }));
  return { window, posted };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const view = (position = { top: 1 }) => ({ read: () => position, apply: async value => { position = value; } });

test('answers a connect at its origin, and only from its parent', () => {
  const { window, posted } = scope();
  connectToolFrame(view(), window);
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'c1' }, { source: {} });
  assert.deepEqual(posted, []);
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'c1' });
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'c2' }, { origin: 'http://other.test' });
  assert.deepEqual(posted, [
    { message: { dorTool: 1, connection: 'c1', kind: 'ready' }, origin: 'http://host.test' },
    { message: { dorTool: 1, connection: 'c2', kind: 'ready' }, origin: 'http://other.test' },
  ]);
});

test('reads and applies a position only for the current connection and origin', async () => {
  const { window, posted } = scope();
  connectToolFrame(view({ mode: 'source', top: 123 }), window);
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'c' });
  window.deliver({ dorTool: 1, kind: 'view-read', connection: 'old', request: '1' });
  window.deliver({ dorTool: 1, kind: 'view-read', connection: 'c', request: '1' }, { origin: 'http://elsewhere.test' });
  await settle();
  assert.equal(posted.length, 1);
  window.deliver({ dorTool: 1, kind: 'view-apply', connection: 'c', request: '2', position: { top: 7 } });
  await settle();
  assert.deepEqual(posted.at(-1).message, { dorTool: 1, kind: 'view', connection: 'c', request: '2', position: { top: 7 } });
});

test('a stale application cannot answer a replacement connection, nor one after the stop', async () => {
  const { window, posted } = scope();
  let finish;
  let position = { top: 3 };
  const stop = connectToolFrame({ read: () => position, apply: value => new Promise(resolve => { position = value; finish = resolve; }) }, window);
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'old' });
  window.deliver({ dorTool: 1, kind: 'view-apply', connection: 'old', request: '1', position: { top: 7 } });
  await settle();
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'old' });
  finish(); await settle();
  assert.equal(posted.filter(p => p.message.kind === 'view').length, 0);
  window.deliver({ dorTool: 1, kind: 'view-apply', connection: 'old', request: '2', position: { top: 9 } });
  await settle();
  stop();
  finish(); await settle();
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'new' });
  assert.equal(posted.filter(p => p.message.kind === 'view').length, 0);
});

test('reading-position exceptions answer the request instead of escaping the channel', async () => {
  const { window, posted } = scope();
  connectToolFrame({ read: () => { throw new Error('Not ready'); }, apply: async () => {} }, window);
  window.deliver({ dorTool: 1, kind: 'connect', connection: 'c' });
  window.deliver({ dorTool: 1, kind: 'view-read', connection: 'c', request: '1' });
  await settle();
  assert.deepEqual(posted.at(-1).message, { dorTool: 1, kind: 'view', connection: 'c', request: '1', error: 'Not ready' });
});
