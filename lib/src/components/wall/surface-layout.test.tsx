/**
 * @vitest-environment jsdom
 *
 * `dor list`'s layout expression and sizes, and `dor arrange`, answered by a
 * mounted Wall (`docs/specs/dor-cli.md` -> "dor arrange").
 */
import { act } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { Wall } from '../Wall';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import * as terminalRegistry from '../../lib/terminal-registry';
import type { Terminal as MockTerminal } from '../../lib/xterm-test-mock';
import { resetSurfaceIdPool } from '../../lib/surface-ids';
import { mountWallHarness, type WallHarness } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@xterm/xterm', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-fit', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-image', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-serialize', () => import('../../lib/xterm-test-mock'));
vi.mock('@xterm/addon-unicode-graphemes', () => import('../../lib/xterm-test-mock'));
vi.mock('../TerminalPane', async () => ({ TerminalPane: (await import('./wall-test-utils')).StubTerminalPane }));

let harness: WallHarness;
let root: Root;

beforeEach(() => {
  resetSurfaceIdPool();
  setPlatform(new FakePtyAdapter());
  harness = mountWallHarness();
  ({ root } = harness);
});

afterEach(() => {
  harness.dispose();
  terminalRegistry.disposeAllSessions();
  vi.restoreAllMocks();
});

type Response = { ok: boolean; error?: string; result?: Record<string, unknown> };

async function control(method: string, params: Record<string, unknown> = {}): Promise<Response> {
  let response: Response | undefined;
  await act(async () => {
    window.dispatchEvent(new CustomEvent('dormouse:control-request', {
      detail: { method, params, respond: (r: Response) => { response = r; } },
    }));
  });
  await harness.flush();
  return response!;
}

async function list(): Promise<{ layout?: string; surfaces: Array<{ id: string; view: string; size?: unknown }> }> {
  return (await control(SURFACE_CONTROL_METHODS.list)).result as never;
}

describe('dor list', () => {
  /** A terminal's xterm, measured to a 10x20 cell or not at all. */
  const xterm = (id: string, measured: boolean): MockTerminal => {
    const terminal = terminalRegistry.getOrCreateTerminal(id).terminal as unknown as MockTerminal;
    if (measured) terminal.dimensions = { css: { cell: { width: 10, height: 20 } } };
    return terminal;
  };

  it('reports the panes as a layout expression and the sizes the committed layout settles at, before any fit', async () => {
    // A 1007x637 wall: a 7px gutter leaves 1000 across and 630 down a column.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1007, 637));
    await act(async () => root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'split', dir: 'row', children: [
          { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
          { node: { kind: 'leaf', id: 'surface:web' }, weight: 0.5 },
        ] } },
        leafMeta: {
          'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
          'surface:web': { component: 'browser', tabComponent: 'surface', title: 'example.com', params: { surfaceType: 'browser', renderMode: 'iframe', url: 'https://example.com' } },
        },
      }}
      initialDoors={[{ id: 'surface:d', title: 'D' }]}
      initialMode="command"
    />));
    await harness.flush();
    // Never refit (the stub pane has no xterm to fit), so each is at its default 80x24.
    xterm('surface:a', true);
    xterm('surface:d', false);

    await control(SURFACE_CONTROL_METHODS.arrange, { layout: 'surface:a 60% | (surface:web / surface:d)' });
    const listed = await list();
    expect(listed.layout).toBe('surface:a 60% | (surface:web 50% / surface:d 50%) 40%');
    // Each body is its leaf less the 30px header; a terminal's grid also loses
    // the 14px scrollbar: a is 600x607, web and d are 400x285.
    expect(listed.surfaces.map(({ id, view, size }) => [id, view, size])).toEqual([
      ['surface:a', 'paned', { cols: 58, rows: 30 }],
      // Restored from its Door, never rendered: it measures by a's cell.
      ['surface:d', 'paned', { cols: 38, rows: 14 }],
      ['surface:web', 'paned', { width: 400, height: 285 }],
    ]);
  });
});

describe('dor arrange', () => {
  /** a, b, c in a row (a focused, in command mode) and a terminal Door d. */
  async function mount() {
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b', 'surface:c']} initialDoors={[{ id: 'surface:d', title: 'D' }]} initialMode="command" />));
    await harness.flush();
    expect((await list()).layout).toBe('surface:a 50% | surface:b 25% | surface:c 25%');
  }
  const arrange = (layout: string, minimizeOthers = false) => control(SURFACE_CONTROL_METHODS.arrange, { layout, minimizeOthers });
  const views = async () => Object.fromEntries((await list()).surfaces.map((surface) => [surface.id, surface.view]));
  const focusedId = async () => (await list()).surfaces.find((surface) => (surface as { focused?: boolean }).focused)?.id;

  it('restores a named Door into its place, keeping the rest as one block', async () => {
    await mount();
    expect(await arrange('rest / surface:d 30%')).toEqual({ ok: true, result: {
      status: 'arranged', layout: '(surface:a 50% | surface:b 25% | surface:c 25%) 70% / surface:d 30%', minimized: [], restored: ['surface:d'],
    } });
    expect(await views()).toEqual({ 'surface:a': 'paned', 'surface:b': 'paned', 'surface:c': 'paned', 'surface:d': 'paned' });
    expect(await focusedId()).toBe('surface:a');
  });

  it('reorders and resizes named panes, rest standing for the others and dropping out when there are none', async () => {
    await mount();
    expect((await arrange('surface:c | rest')).result?.layout).toBe('surface:c 50% | surface:a 33% | surface:b 17%');
    // An empty rest drops out after the shares are read: its siblings divide its part.
    expect((await arrange('surface:b 20% | (surface:a / surface:c) | rest')).result?.layout).toBe('surface:b 33% | (surface:a 50% / surface:c 50%) 67%');
    expect((await arrange('surface:b 20% | (surface:a / surface:c)')).result?.layout).toBe('surface:b 20% | (surface:a 50% / surface:c 50%) 80%');
  });

  it('minimizes the panes it does not name with --minimize-others, leaving focus where it was', async () => {
    await mount();
    expect(await arrange('surface:a / surface:d', true)).toEqual({ ok: true, result: {
      status: 'arranged', layout: 'surface:a 50% / surface:d 50%', minimized: ['surface:b', 'surface:c'], restored: ['surface:d'],
    } });
    expect(await views()).toEqual({ 'surface:a': 'paned', 'surface:b': 'minimized', 'surface:c': 'minimized', 'surface:d': 'paned' });
    expect(await focusedId()).toBe('surface:a');
    // A minimized pane restores where the arrange put it, and back again.
    expect((await arrange('surface:b | rest')).result).toMatchObject({ layout: 'surface:b 50% | (surface:a 50% / surface:d 50%) 50%', restored: ['surface:b'] });
  });

  it('parks a browser it minimizes, keeping its DOM, and unparks it when restored', async () => {
    await act(async () => root.render(<Wall
      restoredLathLayout={{
        version: 1,
        tree: { root: { kind: 'split', dir: 'row', children: [
          { node: { kind: 'leaf', id: 'surface:a' }, weight: 0.5 },
          { node: { kind: 'leaf', id: 'surface:web' }, weight: 0.5 },
        ] } },
        leafMeta: {
          'surface:a': { component: 'terminal', tabComponent: 'terminal', title: 'shell' },
          'surface:web': { component: 'browser', tabComponent: 'surface', title: 'example.com', params: { surfaceType: 'browser', renderMode: 'iframe', url: 'https://example.com' } },
        },
      }}
      initialMode="command"
    />));
    await harness.flush();
    const leaf = () => harness.container.querySelector('[data-lath-leaf="surface:web"]');
    const mounted = leaf();
    expect((await arrange('surface:a', true)).result).toMatchObject({ minimized: ['surface:web'] });
    expect(leaf()).toBe(mounted);
    expect(leaf()?.hasAttribute('data-lath-parked')).toBe(true);
    expect((await arrange('rest | surface:web')).result).toMatchObject({ restored: ['surface:web'] });
    expect(leaf()).toBe(mounted);
    expect(leaf()?.hasAttribute('data-lath-parked')).toBe(false);
  });

  it('refuses, changing nothing, an unplaced pane, the focused Surface, a duplicate, an unknown handle, and rest with --minimize-others', async () => {
    await mount();
    const before = await list();
    const refusals: Array<[string, boolean, string]> = [
      ['surface:a | surface:b', false, 'surface:c is not placed: name it, add rest, or pass --minimize-others'],
      ['surface:a', false, 'surface:b, surface:c are not placed: name them, add rest, or pass --minimize-others'],
      ['surface:b | surface:c', true, 'surface:a is focused and would be minimized; name it in the layout'],
      ['surface:a | surface:focused | rest', false, "surface:a is named twice, as 'surface:a' and 'surface:focused'"],
      ['surface:a | surface:a | rest', false, 'surface:a is named twice'],
      ['surface:zz | rest', false, "surface 'surface:zz' was not found"],
      ['surface:a | rest', true, 'rest keeps the Surfaces you did not name and --minimize-others minimizes them: use one'],
      ['surface:a | surface:b / rest', false, "invalid layout: cannot mix '|' and '/' at one level; parenthesize one side, e.g. 'a | (b / c)' at column 23, found '/'"],
    ];
    for (const [layout, minimizeOthers, error] of refusals) {
      expect(await arrange(layout, minimizeOthers), layout).toEqual({ ok: false, error });
    }
    expect(await list()).toEqual(before);
  });
});
