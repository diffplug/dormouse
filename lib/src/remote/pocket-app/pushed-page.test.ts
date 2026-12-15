// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

import { openPushedPages } from './pushed-page';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['http://100.64.0.1:5173/rsi/?a=1#b', 'http://100.64.0.1:5173/rsi/?a=1#b'],
  ['https://example.com/', 'x-safari-https://example.com/'],
  ['javascript:alert(1)', ''],
])('handles a pushed page in a running Pocket (%s)', (pushedPage, expected) => {
  const serviceWorker = new EventTarget();
  const location = { href: '' };
  vi.stubGlobal('navigator', { serviceWorker });
  vi.stubGlobal('window', { location });

  openPushedPages();
  serviceWorker.dispatchEvent(new MessageEvent('message', { data: { pushedPage } }));
  expect(location.href).toBe(expected);
});
