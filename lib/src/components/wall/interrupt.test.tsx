/**
 * @vitest-environment jsdom
 *
 * The interrupt gesture (`docs/specs/layout.md` -> "Interrupt gesture"):
 * command-mode Ctrl+C, twice, interrupts a terminal, turns a Tool into
 * its interrupted terminal, and replaces a browser with a fresh terminal.
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Wall } from '../Wall';
import type { WallEvent } from './wall-types';
import { setPlatform } from '../../lib/platform';
import { FakePtyAdapter } from '../../lib/platform/fake-adapter';
import { _reopenRecordsForTesting, _resetReopenStackForTesting } from '../../lib/reopen-stack';
import { DEFAULT_WORKSPACE_ID } from '../../lib/session-types';
import { mountWallHarness, type WallHarness } from './wall-test-utils';
import { getWallHandle } from './wall-handles';
import { getActivity, toggleSessionTodo } from '../../lib/terminal-registry';
import { pendingShellOpts } from '../../lib/terminal-store';
import { resetSurfaceIdPool } from '../../lib/surface-ids';
import { reopenClosed } from './reopen';
import { INTERRUPT_PRESSES, INTERRUPT_WINDOW_MS } from '../InterruptCharge';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../TerminalPane', () => ({
  TerminalPane: ({ id }: { id: string }) => <div data-testid="terminal-pane" data-session-id={id} />,
}));

let harness: WallHarness;
let fake: FakePtyAdapter;

beforeEach(() => {
  resetSurfaceIdPool();
  fake = new FakePtyAdapter();
  setPlatform(fake);
  harness = mountWallHarness();
  _resetReopenStackForTesting();
});

afterEach(() => {
  harness.dispose();
  vi.restoreAllMocks();
  _resetReopenStackForTesting();
});

const TOOL_PARAMS = { surfaceType: 'tool', command: 'pnpm storybook', cwd: '/repo', toolName: 'storybook', toolRender: 'iframe', toolPort: 'announced' };
const WEB_PARAMS = { surfaceType: 'browser', renderMode: 'iframe', url: 'http://localhost:5173/docs', cwd: '/repo/docs' };

/** One Surface alone, selected in command mode. */
async function renderAlone(meta: { component: string; tabComponent: string; params?: Record<string, unknown> }, onEvent?: (event: WallEvent) => void): Promise<void> {
  await act(async () => harness.root.render(<Wall
    restoredLathLayout={{
      version: 1,
      tree: { root: { kind: 'leaf', id: 'surface:x' } },
      leafMeta: { 'surface:x': { ...meta, title: 'x' } },
    }}
    initialMode="command"
    onEvent={onEvent}
  />));
  await harness.flush();
}

async function ctrlC(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await harness.flush();
  }
}

const leafIds = (): string[] => Array.from(harness.container.querySelectorAll<HTMLElement>('[data-lath-leaf]')).map(el => el.dataset.lathLeaf!);
const leafMeta = (id: string) => (getWallHandle(DEFAULT_WORKSPACE_ID)!.serializeNow().lathLayout as { leafMeta: Record<string, { component: string; params?: Record<string, unknown> }> }).leafMeta[id];
const charge = (): string | null => document.querySelector<HTMLElement>('[data-interrupt-charge]')?.dataset.interruptCharge ?? null;

describe('the interrupt gesture', () => {
  it('interrupts a terminal once, on the last press, and enters it', async () => {
    const onEvent = vi.fn();
    await renderAlone({ component: 'terminal', tabComponent: 'terminal' }, onEvent);
    const write = vi.spyOn(fake, 'writePty');

    await ctrlC(INTERRUPT_PRESSES - 1);
    expect(charge()).toBe(String(INTERRUPT_PRESSES - 1));
    expect(write).not.toHaveBeenCalled();

    await ctrlC();
    expect(write.mock.calls.filter(([, data]) => data === '\x03')).toEqual([['surface:x', '\x03', { userInput: true }]]);
    expect(charge()).toBeNull();
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'modeChange', mode: 'passthrough' });
  });

  it('fires nothing when the presses lapse', async () => {
    await renderAlone({ component: 'terminal', tabComponent: 'terminal' });
    const write = vi.spyOn(fake, 'writePty');

    await ctrlC(INTERRUPT_PRESSES - 1);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, INTERRUPT_WINDOW_MS + 50)); });
    expect(charge()).toBeNull();
    await ctrlC();
    expect(charge()).toBe('1');
    expect(write).not.toHaveBeenCalled();
  });

  it('drops the charge on any other key', async () => {
    await renderAlone({ component: 'terminal', tabComponent: 'terminal' });
    await ctrlC(INTERRUPT_PRESSES - 1);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(charge()).toBeNull();
  });

  it('drops the charge when a click moves into the pane', async () => {
    await renderAlone({ component: 'terminal', tabComponent: 'terminal' });
    await ctrlC(INTERRUPT_PRESSES - 1);
    await act(async () => { harness.container.querySelector('[data-session-id="surface:x"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    await harness.flush();
    expect(charge()).toBeNull();
  });

  it('turns a Tool into its terminal, same id, then interrupts it', async () => {
    await renderAlone({ component: 'tool', tabComponent: 'tool', params: TOOL_PARAMS });
    const write = vi.spyOn(fake, 'writePty');

    await ctrlC(INTERRUPT_PRESSES);
    expect(leafIds()).toEqual(['surface:x']);
    expect(leafMeta('surface:x').component).toBe('terminal');
    expect(write).toHaveBeenCalledWith('surface:x', '\x03', { userInput: true });
  });

  it('replaces a browser with a fresh terminal in its cwd, and Reopen brings the page back', async () => {
    await renderAlone({ component: 'browser', tabComponent: 'surface', params: WEB_PARAMS });
    toggleSessionTodo('surface:x');

    await ctrlC(INTERRUPT_PRESSES);
    await harness.flush();
    const [terminal] = leafIds();
    expect(terminal).not.toBe('surface:x');
    expect(leafMeta(terminal).component).toBe('terminal');
    expect(getActivity('surface:x').todo).toBe(false);
    // The mocked pane never spawns; its staged options are what it would spawn with.
    expect(pendingShellOpts.get(terminal)).toMatchObject({ cwd: '/repo/docs' });
    expect(_reopenRecordsForTesting()).toHaveLength(1);

    await act(async () => { await reopenClosed({ gesture: false }); });
    await harness.flush();
    const reopened = leafIds().find(id => id !== terminal);
    expect(reopened && leafMeta(reopened).params).toMatchObject({ url: WEB_PARAMS.url });
  });
});
