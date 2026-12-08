/**
 * The URL a push may open (docs/specs/dor-browser.md -> Push to phone), checked
 * by the Burrow before sealing and by the Pocket worker before opening it.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MAX_PUSH_URL_LENGTH, pushUrl } from '../dist/index.js';

test('accepts an http(s) URL, serialized', () => {
  assert.equal(pushUrl('http://192.168.1.5:5173/app'), 'http://192.168.1.5:5173/app');
  assert.equal(pushUrl('HTTPS://Example.com'), 'https://example.com/');
});

test('refuses every other scheme, a non-URL, and a non-string', () => {
  for (const value of ['javascript:alert(1)', 'file:///etc/hosts', 'data:text/html,x', 'not a url', 42, null]) {
    assert.equal(pushUrl(value), null, String(value));
  }
});

test('refuses a URL longer than the seal leaves room for', () => {
  const prefix = 'https://example.com/';
  assert.equal(pushUrl(prefix + 'a'.repeat(MAX_PUSH_URL_LENGTH - prefix.length)), prefix + 'a'.repeat(MAX_PUSH_URL_LENGTH - prefix.length));
  assert.equal(pushUrl(prefix + 'a'.repeat(MAX_PUSH_URL_LENGTH - prefix.length + 1)), null);
});
