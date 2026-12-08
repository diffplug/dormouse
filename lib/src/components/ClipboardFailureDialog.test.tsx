/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipboardFailureGlobal } from './ClipboardFailureDialog';
import { beginClipboardAttempt, dismissClipboardFailure, reportClipboardFailure } from '../lib/clipboard-failure';
import { chromeKeyboardHeld, resetChromeKeyboardLeases } from './wall/chrome-keyboard-lease';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  dismissClipboardFailure();
  resetChromeKeyboardLeases();
});

describe('ClipboardFailureGlobal', () => {
  // Its Enter must reach the focused button, not the Wall behind it.
  it('holds the chrome keyboard lease while the dialog is open', () => {
    act(() => root.render(<ClipboardFailureGlobal />));
    expect(chromeKeyboardHeld()).toBe(false);
    act(() => reportClipboardFailure(beginClipboardAttempt(5)));
    expect(document.querySelector('#clipboard-failure-title')).not.toBeNull();
    expect(chromeKeyboardHeld()).toBe(true);
    act(() => dismissClipboardFailure());
    expect(chromeKeyboardHeld()).toBe(false);
  });

  // A dev server or LAN address over plain http:// is a known cause, not a bug report.
  it('points a page served over http:// at https:// instead of asking for a report', () => {
    act(() => root.render(<ClipboardFailureGlobal />));
    vi.stubGlobal('isSecureContext', false);
    try {
      act(() => reportClipboardFailure(beginClipboardAttempt(5)));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(document.body.textContent).toContain('Open it over https://');
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.querySelector('a[href*="issues"]')).toBeNull();
  });
});
