// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `fitGrid` is FitAddon's arithmetic applied to a box no element has yet. */

vi.mock('@xterm/xterm', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-fit', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('./xterm-test-mock'));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { constructor() { throw new Error('refused'); } } }));
vi.mock('@xterm/addon-unicode-graphemes', () => import('./xterm-test-mock'));

import { setPlatform } from './platform';
import { FakePtyAdapter } from './platform/fake-adapter';
import { disposeAllSessions, fitGrid, getOrCreateTerminal, mountElement, mountRenderer, refitSession } from './terminal-registry';
import type { Terminal as MockTerminal } from './xterm-test-mock';

function terminal(id: string, cell?: { width: number; height: number }, options: Record<string, unknown> = {}): MockTerminal {
  const t = getOrCreateTerminal(id).terminal as unknown as MockTerminal;
  t.dimensions = cell && { css: { cell }, device: { cell } };
  t.options = options;
  return t;
}

beforeEach(() => setPlatform(new FakePtyAdapter()));
afterEach(() => disposeAllSessions());

describe('fitGrid', () => {
  it('floors whole pixels, less the scrollbar, to cells, with a 2x1 minimum', () => {
    terminal('a', { width: 7, height: 17 });
    // parseInt drops the fraction: (400 - 14) / 7 = 55.14, 307 / 17 = 18.06.
    expect(fitGrid('a', { width: 400.9, height: 307.9 })).toEqual({ cols: 55, rows: 18 });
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
});

describe('refitSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  /** A mounted terminal on a 2x display, and its resizes. */
  function mounted() {
    vi.stubGlobal('devicePixelRatio', 2);
    const t = terminal('a');
    // As the DOM renderer measures them; the GPU renderer floors 15.66 to 15 device pixels.
    t.dimensions = { css: { cell: { width: 7.83, height: 17 } }, device: { cell: { width: 15.66, height: 34 } } };
    const container = document.body.appendChild(document.createElement('div'));
    mountElement('a', container);
    Object.assign(getOrCreateTerminal('a').element.style, { width: '707.5px', height: '340px' });
    return { container, resize: vi.spyOn(t, 'resize') };
  }

  it('fits ahead of the GPU renderer on its cell, and on the DOM cell once a mount falls back', () => {
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const { container, resize } = mounted();
    refitSession('a');
    expect(resize).toHaveBeenLastCalledWith(92, 20); // 693 / 7.5

    mountRenderer('a', container, () => refitSession('a'));
    expect(resize).toHaveBeenLastCalledWith(88, 20); // 693 / 7.83
    mountRenderer('a', container, () => refitSession('a'));
    expect(resize).toHaveBeenCalledTimes(2);
  });

  it('fits once, on the DOM cell, where WebGL cannot run', () => {
    const { container, resize } = mounted();
    refitSession('a');
    mountRenderer('a', container, () => refitSession('a'));
    expect(resize.mock.calls).toEqual([[88, 20]]);
  });

  it('leaves a detached terminal its grid', () => {
    const { container, resize } = mounted();
    container.remove();
    refitSession('a');
    expect(resize).not.toHaveBeenCalled();
  });
});
