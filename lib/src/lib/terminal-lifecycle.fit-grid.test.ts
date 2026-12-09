// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `fitGrid` is FitAddon's arithmetic applied to a box no element has yet. */

vi.mock('@xterm/xterm', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-fit', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-unicode-graphemes', () => import('./xterm-test-mock'));

import { setPlatform } from './platform';
import { FakePtyAdapter } from './platform/fake-adapter';
import { disposeAllSessions, fitGrid, getOrCreateTerminal } from './terminal-registry';
import type { TerminalWebglRenderer } from './terminal-webgl';
import type { Terminal as MockTerminal } from './xterm-test-mock';

function terminal(id: string, cell?: { width: number; height: number }, options: Record<string, unknown> = {}): MockTerminal {
  const t = getOrCreateTerminal(id).terminal as unknown as MockTerminal;
  t.dimensions = cell && { css: { cell } };
  t.options = options;
  return t;
}

beforeEach(() => setPlatform(new FakePtyAdapter()));
afterEach(() => disposeAllSessions());

describe('fitGrid', () => {
  it('floors whole pixels, less the scrollbar, to cells, with a 2x1 minimum', () => {
    terminal('a', { width: 7.5, height: 17 });
    // parseInt drops the fraction: (400 - 14) / 7.5 = 51.47, 307 / 17 = 18.06.
    expect(fitGrid('a', { width: 400.9, height: 307.9 })).toEqual({ cols: 51, rows: 18 });
    expect(fitGrid('a', { width: 20, height: 10 })).toEqual({ cols: 2, rows: 1 });
    expect(fitGrid('a', { width: -5, height: -5 })).toEqual({ cols: 2, rows: 1 });
  });

  it('reserves no scrollbar without scrollback or when hidden, and a set width otherwise', () => {
    terminal('a', { width: 10, height: 20 }, { scrollback: 0 });
    terminal('b', { width: 10, height: 20 }, { scrollbar: { showScrollbar: false } });
    terminal('c', { width: 10, height: 20 }, { scrollbar: { width: 30 } });
    expect(fitGrid('a', { width: 409, height: 100 })).toEqual({ cols: 40, rows: 5 });
    expect(fitGrid('b', { width: 409, height: 100 })).toEqual({ cols: 40, rows: 5 });
    expect(fitGrid('c', { width: 409, height: 100 })).toEqual({ cols: 37, rows: 5 });
  });

  it('borrows another terminal\'s cell before it has one, and is null when none does', () => {
    terminal('fresh');
    expect(fitGrid('fresh', { width: 414, height: 200 })).toBeNull();
    terminal('shown', { width: 10, height: 20 });
    expect(fitGrid('fresh', { width: 414, height: 200 })).toEqual({ cols: 40, rows: 10 });
    expect(fitGrid('missing', { width: 414, height: 200 })).toBeNull();
  });

  it('takes a GPU terminal\'s cell until its own mount has tried the GPU renderer', () => {
    terminal('dom', { width: 8, height: 20 });
    terminal('gpu', { width: 7, height: 20 });
    const renderer = (state: { gpu: boolean; decided: boolean }) => ({ ...state, unmount() {} }) as unknown as TerminalWebglRenderer;
    getOrCreateTerminal('gpu').webglRenderer = renderer({ gpu: true, decided: true });
    // (574 - 14) / 7 = 80, not the 70 its own DOM-measured cell gives.
    expect(fitGrid('dom', { width: 574, height: 200 })).toEqual({ cols: 80, rows: 10 });
    getOrCreateTerminal('dom').webglRenderer = renderer({ gpu: false, decided: true });
    expect(fitGrid('dom', { width: 574, height: 200 })).toEqual({ cols: 70, rows: 10 });
  });
});
