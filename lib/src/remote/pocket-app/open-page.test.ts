/** @vitest-environment jsdom */
/**
 * The open page (`open-page.ts`) hands Safari only a page the worker handed
 * off, so a link to it carrying a URL of its own opens nothing.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { handOffPushedPage } from '../client/pocket-db';

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.resetModules();
  document.body.innerHTML = '<a id="open" hidden>Open in Safari</a>';
});

afterEach(() => vi.unstubAllGlobals());

/** Load the page at `/open/#<hash>`; answers its link once it has settled. */
async function openPage(hash: string): Promise<HTMLAnchorElement> {
  history.replaceState(null, '', `/open/#${hash}`);
  await (await import('./open-page')).opening;
  expect(location.hash).toBe('');
  return document.getElementById('open') as HTMLAnchorElement;
}

it('hands Safari the page the worker handed off, once', async () => {
  const nonce = await handOffPushedPage('http://192.168.1.5:5173/a?b=1');
  const link = await openPage(nonce);
  expect(link.hidden).toBe(false);
  expect(link.getAttribute('href')).toBe('x-safari-http://192.168.1.5:5173/a?b=1');

  vi.resetModules();
  document.body.innerHTML = '<a id="open" hidden>Open in Safari</a>';
  expect((await openPage(nonce)).hidden).toBe(true);
});

it('opens nothing for a URL in its address', async () => {
  await handOffPushedPage('http://192.168.1.5:5173/');
  for (const hash of ['https://example.com/', encodeURIComponent('https://example.com/'), '']) {
    vi.resetModules();
    const link = await openPage(hash);
    expect(link.hidden).toBe(true);
    expect(link.getAttribute('href')).toBeNull();
  }
});
