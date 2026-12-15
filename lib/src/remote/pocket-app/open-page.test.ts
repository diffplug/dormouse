/** @vitest-environment jsdom */
/**
 * The open page (`open-page.ts`) opens only a page the worker handed
 * off, so a link to it carrying a URL of its own opens nothing.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { handOffPushedPage } from './pushed-page';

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

it('hands the HTTPS page to Safari once', async () => {
  const nonce = await handOffPushedPage('https://example.com/a?b=1');
  const link = await openPage(nonce);
  expect(link.hidden).toBe(false);
  expect(link.getAttribute('href')).toBe('x-safari-https://example.com/a?b=1');

  vi.resetModules();
  document.body.innerHTML = '<a id="open" hidden>Open in Safari</a>';
  expect((await openPage(nonce)).hidden).toBe(true);
});

it('never constructs a Safari scheme for an HTTP handoff from an older worker', async () => {
  const link = await openPage(await handOffPushedPage('http://192.168.1.5:5173/'));
  expect(link.getAttribute('href')).toBeNull();
});

it('opens nothing for a URL in its address', async () => {
  await handOffPushedPage('https://example.com/pending');
  for (const hash of ['https://example.com/', encodeURIComponent('https://example.com/'), '']) {
    vi.resetModules();
    const link = await openPage(hash);
    expect(link.hidden).toBe(true);
    expect(link.getAttribute('href')).toBeNull();
  }
});
