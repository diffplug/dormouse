/**
 * @vitest-environment jsdom
 *
 * `dor list`'s layout expression and sizes, and `dor arrange`, answered by a
 * mounted Wall (`docs/specs/dor-cli.md` -> "Current Implemented Commands").
 */
import { act } from 'react';
import { type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { SURFACE_CONTROL_METHODS } from 'dor/protocol';
import { Wall } from '../Wall';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import * as terminalRegistry from '../../lib/terminal-registry';
import { resetSurfaceIdPool } from '../../lib/surface-ids';
import { mountWallHarness, type WallHarness } from './wall-test-utils';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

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
  it('reports the panes as a layout expression and each laid-out terminal\'s grid', async () => {
    vi.spyOn(terminalRegistry, 'getTerminalInstance').mockImplementation((id) => ({ cols: id === 'surface:a' ? 120 : 80, rows: 40 }) as Terminal);
    await act(async () => root.render(<Wall initialPaneIds={['surface:a', 'surface:b']} initialDoors={[{ id: 'surface:d', title: 'D' }]} initialMode="command" />));
    await harness.flush();

    const listed = await list();
    expect(listed.layout).toMatch(/^surface:a 50% [|/] surface:b 50%$/);
    expect(listed.surfaces.map(({ id, view, size }) => [id, view, size])).toEqual([
      ['surface:a', 'paned', { cols: 120, rows: 40 }],
      ['surface:b', 'paned', { cols: 80, rows: 40 }],
      ['surface:d', 'minimized', undefined],
    ]);
  });
});
